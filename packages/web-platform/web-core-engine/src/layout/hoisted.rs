// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Out-of-flow boxes laid out by a containing block that is not their box
//! parent — an `absolute` box under a non-positioned parent, a `fixed` one
//! under a transformed ancestor — which `StyleView::position` lowers to
//! `fixed` so their parent's algorithm records only their static position.
//!
//! css-position-3 lays such a box out with its containing block, after that
//! block's in-flow content and in tree order with its other out-of-flow
//! boxes; css-anchor-position-1 §2.3's acceptable anchors are exactly what
//! that order has placed before a box. So `layout_engine` lays them out in the
//! containing block's own absolute pass, from the boxes this module lists.
//!
//! Reads re-derive each listed box's containing block and skip any box that
//! no longer escapes to the one asking, so a listing can go stale without
//! misplacing anything. A moved subtree keeps its caches and its parents
//! never record again, so moves re-lay the listed boxes inside it out
//! explicitly. In-place relayout of a subtree whose hoisted box escapes it
//! reaches no containing block above it, so the rounding tail places those
//! boxes with the same function the containing block's pass uses; the boxes
//! only the container's own pass can place (a default anchor under a scroll
//! container, a grid line under a grid container) fall back to the
//! whole-tree pass instead.

use crate::layout_engine::geometry::Point;
use crate::layout_engine::style::{CoreStyle, PositionProperty};
use crate::layout_engine::tree::{HoistedChild, Layout, LayoutTree};
use rustc_hash::FxHashSet;
use smallvec::SmallVec;

use super::anchors::{connected_chain, containing_block_generator, precedes};
use super::style::{DisplayMode, StyleView, box_parent, display_mode, resolve_position};
use crate::tree::document::{Document, DocumentLayoutState, NodeId, NodeSlot, TreeArenas};
use crate::tree::node::Node;

pub(crate) fn hoisting_block(node: &Node) -> Option<NodeSlot> {
  let style = node.layout_computed_style()?;
  let display = *style.get_display();
  if display.is_none() || display.is_contents() {
    return None;
  }
  if !node.flat_parent().is_some_and(Node::is_element)
    || resolve_position(node, style) != PositionProperty::Fixed
  {
    return None;
  }
  let block = containing_block_generator(node)?;
  let mut current = node.flat_parent();
  while let Some(ancestor) = current {
    if ancestor.id() == block.id() {
      return Some(block.id());
    }
    let style = StyleView::try_of(ancestor)?;
    match style.display_mode() {
      DisplayMode::None => return None,
      DisplayMode::Contents => {}
      DisplayMode::Text | DisplayMode::BlockFlow
        if super::paragraph::replaces_children(ancestor) =>
      {
        return None;
      }
      _ if ancestor.is_replaced() || style.skips_contents() => return None,
      _ => {}
    }
    current = ancestor.flat_parent();
  }
  None
}

pub(super) fn children_of(
  tree: &TreeArenas,
  state: &DocumentLayoutState,
  block: NodeSlot,
) -> SmallVec<[HoistedChild<NodeSlot>; 2]> {
  let Some(listed) = state.hoisted_to.get(&block) else {
    return SmallVec::new();
  };
  let mut found: SmallVec<[(NodeSlot, NodeSlot, super::anchors::Chain); 2]> = SmallVec::new();
  for &node in listed {
    let hoisted = tree.at(node);
    if hoisting_block(hoisted) != Some(block) {
      continue;
    }
    let Some(chain) = connected_chain(hoisted) else {
      continue;
    };
    let at = chain
      .iter()
      .position(|&id| id == block)
      .expect("`hoisting_block` found the block on the chain");
    let via = chain[..at]
      .iter()
      .rev()
      .copied()
      .find(|&id| {
        tree
          .get(id)
          .and_then(Node::layout_computed_style)
          .is_none_or(|style| !style.get_display().is_contents())
      })
      .expect("the hoisted box itself generates a box");
    found.push((node, via, chain));
  }
  found.sort_by(|(_, _, a), (_, _, b)| {
    if precedes(tree, a, b) {
      std::cmp::Ordering::Less
    } else {
      std::cmp::Ordering::Greater
    }
  });
  let mut children = SmallVec::with_capacity(found.len());
  let mut pending = found.iter().peekable();
  for (index, (child, ..)) in tree.flattened_children(block).enumerate() {
    while let Some(&&(node, via, _)) = pending.peek() {
      if via != child {
        break;
      }
      children.push(HoistedChild { node, via: index });
      pending.next();
    }
    if pending.peek().is_none() {
      break;
    }
  }
  children
}

pub(super) fn parent_offset(
  tree: &TreeArenas,
  state: &DocumentLayoutState,
  block: NodeSlot,
  node: NodeSlot,
) -> Point<f32> {
  let mut offset = Point::ZERO;
  let mut current = box_parent(tree.at(node));
  while let Some(ancestor) = current {
    if ancestor.id() == block {
      break;
    }
    let location = state.slot_at(ancestor.id()).unrounded.location;
    offset = Point::new(offset.x + location.x, offset.y + location.y);
    current = box_parent(ancestor);
  }
  offset
}

pub(super) fn commit(
  tree: &TreeArenas,
  state: &mut DocumentLayoutState,
  block: NodeSlot,
  node: NodeSlot,
  mut layout: Layout,
) {
  let hoisted = tree.at(node);
  let parent = hoisted
    .flat_parent_slot()
    .expect("a hoisted box has an element parent (`hoisting_block`)");
  let ordering_parent = box_parent(hoisted).map_or(parent, Node::slot);
  layout.order = super::host::sibling_paint_order(tree, ordering_parent, node);
  tree.layout_mut(state, node).set_unrounded(layout);
  if state.in_rounding_tail || !tree.layout(state, node).needs_rounding() {
    return;
  }
  let mut current = Some(parent);
  while let Some(ancestor) = current {
    if ancestor == block {
      break;
    }
    state.at_mut(ancestor).slot.mark_subtree_dirty();
    current = tree.at(ancestor).flat_parent_slot();
  }
}

pub(super) fn places_late(
  tree: &TreeArenas,
  node: NodeSlot,
  block: NodeSlot,
  relayed: &FxHashSet<NodeId>,
) -> bool {
  if relayed.is_empty() {
    return false;
  }
  let mut current = tree.at(node).flat_parent_slot();
  while let Some(ancestor) = current {
    if ancestor == block {
      return false;
    }
    if relayed.contains(&ancestor) {
      return true;
    }
    current = tree.at(ancestor).flat_parent_slot();
  }
  false
}

pub(super) fn escapes_past_late_placement(
  tree: &TreeArenas,
  state: &DocumentLayoutState,
  root: NodeSlot,
) -> bool {
  if state.hoisted_to.is_empty() {
    return false;
  }
  state.hoisted_to.iter().any(|(&block, listed)| {
    if block == root {
      return false;
    }
    let Some(block_node) = tree.get(block) else {
      return false;
    };
    let Some(block_style) = block_node.layout_computed_style() else {
      return false;
    };
    let scroll = crate::scroll::is_scroll_container(block_style);
    let grid = display_mode(block_node, *block_style.get_display()) == DisplayMode::Grid;
    (scroll || grid)
      && listed.iter().any(|&node| {
        tree.get(node).is_some_and(|hoisted| {
          ((scroll && super::anchors::may_have_default_anchor(tree, hoisted))
            || (grid && names_a_grid_line(hoisted)))
            && below_root_under_block(hoisted, block, root)
        })
      })
  })
}

fn names_a_grid_line(node: &Node) -> bool {
  node.layout_computed_style().is_some_and(|style| {
    let position = style.get_position();
    !(position.grid_row_start.is_auto()
      && position.grid_row_end.is_auto()
      && position.grid_column_start.is_auto()
      && position.grid_column_end.is_auto())
  })
}

fn below_root_under_block(node: &Node, block: NodeSlot, root: NodeSlot) -> bool {
  let mut current = node.flat_parent();
  while let Some(ancestor) = current {
    if ancestor.id() == block {
      return false;
    }
    if ancestor.id() == root {
      return true;
    }
    current = ancestor.flat_parent();
  }
  false
}

impl Document {
  pub(crate) fn invalidate_hoisted_under(&mut self, root: NodeId) {
    let inside: SmallVec<[NodeId; 4]> = {
      let tree = self.arenas();
      self
        .layout_state()
        .hoisted_to
        .values()
        .flatten()
        .copied()
        .filter(|&node| {
          let mut current = tree.get(node);
          while let Some(step) = current {
            if step.id() == root {
              return true;
            }
            current = step.flat_parent();
          }
          false
        })
        .collect()
    };
    for node in inside {
      self.invalidate_layout(node);
    }
  }
}
