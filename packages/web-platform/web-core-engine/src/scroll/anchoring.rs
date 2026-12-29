// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! css-scroll-anchoring-1: a layout change above what a scroll container
//! shows does not move what it shows. This is what keeps a `<list>` still
//! while its cells trade their `contain-intrinsic-size` placeholder for
//! their real size.
//!
//! Where the draft leaves a choice to the engine, this follows Blink, which
//! is what web-core's lists get from a browser. Only the block axis is
//! adjusted, as this engine lays out horizontal-tb only. A container that
//! snaps on the block axis is left unanchored: re-snapping keeps it on its
//! area.
//!
//! Not Blink, and not the draft: a `content-visibility: auto` box that
//! skips its contents is no candidate, nor is anything under it. Its size
//! is a placeholder and it shows nothing, so keeping its block-start in
//! place keeps nothing the user saw, and anchored to one, a page that builds
//! content as its placeholders turn relevant chases the next placeholder
//! down. The choice puts filling the screen after a long scroll ahead of
//! where that screen lands. An anchor whose
//! placeholder size this layout changed was chosen at that size, so keeping
//! its block-start is no promise about its contents: the adjustment stops
//! where its block-end meets the scrollport's top, and the anchor is
//! cleared.
//!
//! Not implemented: the suppression trigger "an element in the container
//! became or stopped being absolutely positioned", and §2.2's `scroll`
//! event.
//!
//! An adjustment moves the offset and, by the same distance, whatever holds or
//! moves the container: the document writes its own offset and gives the
//! page a `Shift` ([`super::motion`]). Each container keeps the sum of its
//! adjustments, in which a list compares its target.

use crate::layout_engine::style::PositionProperty;
use euclid::default::{Rect, Vector2D};
use smallvec::SmallVec;
use stylo::computed_values::overflow_anchor::T as OverflowAnchor;
use stylo::properties::ComputedValues;
use stylo::servo_arc::Arc;
use stylo::values::computed::{ContentVisibility, ScrollSnapAxis, ScrollSnapStrictness};

use super::snap::scroll_padding;
use super::{ScrollAction, ScrollBox, is_scroll_container};
use crate::layout::{DisplayMode, StyleView, box_parent};
use crate::tree::document::{Document, NodeId};

#[derive(Debug, Default)]
pub(crate) struct ScrollAnchor {
  node: Option<NodeId>,
  pub(super) shift: Vector2D<f32>,
}

impl ScrollAnchor {
  pub(crate) fn shift(&self) -> Vector2D<f32> {
    self.shift
  }
}

type AnchorPath = SmallVec<[(NodeId, Arc<ComputedValues>); 4]>;

pub(crate) struct AnchorBefore {
  scroller: NodeId,
  anchor: NodeId,
  offset: f32,
  rect: Rect<f32>,
  path: AnchorPath,
}

enum Candidate {
  Skip,
  Descend,
  Select,
  Constrain,
}

impl Document {
  pub(crate) fn select_scroll_anchors(&mut self) -> SmallVec<[AnchorBefore; 1]> {
    let mut before = SmallVec::new();
    if self.layout_state().scroll_offsets.is_empty() || !self.has_laid_out() || !self.layout_owed()
    {
      return before;
    }
    let scrollers: SmallVec<[NodeId; 4]> = self
      .layout_state()
      .scroll_offsets
      .iter()
      .filter(|(_, offset)| offset.y != 0.0)
      .map(|(&scroller, _)| scroller)
      .collect();
    for scroller in scrollers {
      match self.read_scroll_anchor(scroller) {
        Some(read) => before.push(read),
        None => self.clear_scroll_anchor(scroller),
      }
    }
    before
  }

  fn read_scroll_anchor(&mut self, scroller: NodeId) -> Option<AnchorBefore> {
    let style = self.paint_style(scroller)?;
    if style.get_box().overflow_anchor == OverflowAnchor::None {
      return None;
    }
    let scroll_box = self.scroll_box(scroller)?;
    if scroll_box.offset.y == 0.0
      || scroll_box.wrap_period().1.is_some()
      || snaps_on_block_axis(style)
    {
      return None;
    }
    let kept = self
      .layout_state()
      .scroll_anchors
      .get(&scroller)
      .and_then(|entry| entry.node)
      .filter(|&anchor| self.anchors_within(anchor, scroller) && !self.skips_auto_contents(anchor));
    let anchor = match kept {
      Some(anchor) => anchor,
      None => self.find_scroll_anchor(scroller, style, &scroll_box)?,
    };
    let rect = self.rect_in_scroll_container(anchor, scroller)?;
    let path = self.anchor_path(anchor, scroller)?;
    self
      .layout_state_mut()
      .scroll_anchors
      .entry(scroller)
      .or_default()
      .node = Some(anchor);
    Some(AnchorBefore {
      scroller,
      anchor,
      offset: scroll_box.offset.y,
      rect,
      path,
    })
  }

  pub(crate) fn adjust_scroll_anchors(&mut self, before: SmallVec<[AnchorBefore; 1]>) {
    for read in before {
      let AnchorBefore {
        scroller,
        anchor,
        offset,
        rect,
        path,
      } = read;
      let still = self
        .layout_state()
        .scroll_anchors
        .get(&scroller)
        .is_some_and(|entry| entry.node == Some(anchor));
      if !still {
        continue;
      }
      let after = self.rect_in_scroll_container(anchor, scroller);
      let (Some(after), Some(scroll_box)) = (after, self.scroll_box(scroller)) else {
        self.clear_scroll_anchor(scroller);
        continue;
      };
      if self.in_skipped_subtree(scroller) || self.anchor_path_changed(&path) {
        self.clear_scroll_anchor(scroller);
        continue;
      }
      let mut target = offset + (after.min_y() - rect.min_y());
      let resized = after.height().to_bits() != rect.height().to_bits();
      if resized && self.is_auto_content_visibility(anchor) {
        target = target.min(after.max_y());
        self.clear_scroll_anchor(scroller);
      }
      let target = scroll_box.admit(Vector2D::new(scroll_box.offset.x, target));
      let moved = target.y - offset;
      if moved == 0.0 {
        continue;
      }
      let slot = self.slot(scroller).expect("a scroll container is live");
      let state = self.layout_state_mut();
      state.scroll_offsets.insert(slot, target);
      state.output.note_relevance_moved(slot);
      state.scroll_motion.command(
        slot,
        ScrollAction::Shift {
          by: Vector2D::new(0.0, moved),
        },
      );
      state.scroll_motion.note_unannounced(slot);
      state.scroll_anchors.entry(scroller).or_default().shift.y += moved;
    }
  }

  fn find_scroll_anchor(
    &self,
    scroller: NodeId,
    style: &ComputedValues,
    scroll_box: &ScrollBox,
  ) -> Option<NodeId> {
    let port = scroll_box.scrollport;
    let left = scroll_padding(style.get_scroll_padding_left(), port.width);
    let right = scroll_padding(style.get_scroll_padding_right(), port.width);
    let top = scroll_padding(style.get_scroll_padding_top(), port.height);
    let bottom = scroll_padding(style.get_scroll_padding_bottom(), port.height);
    let visible = Rect::new(
      euclid::point2(scroll_box.offset.x + left, scroll_box.offset.y + top),
      euclid::size2(
        (port.width - left - right).max(0.0),
        (port.height - top - bottom).max(0.0),
      ),
    );
    let mut candidate = None;
    let mut pending: Vec<NodeId> = self
      .get(scroller)?
      .flat_children()
      .iter()
      .rev()
      .copied()
      .collect();
    while let Some(id) = pending.pop() {
      let examined = self.examine_anchor_candidate(id, scroller, &visible);
      match examined {
        Candidate::Skip => {}
        Candidate::Select => return Some(id),
        Candidate::Constrain if self.closes_anchor_walk(id) => return Some(id),
        Candidate::Constrain => {
          candidate = Some(id);
          pending.clear();
          pending.extend(self.get(id)?.flat_children().iter().rev());
        }
        Candidate::Descend => {
          pending.extend(self.get(id)?.flat_children().iter().rev());
        }
      }
    }
    candidate
  }

  fn examine_anchor_candidate(
    &self,
    id: NodeId,
    scroller: NodeId,
    visible: &Rect<f32>,
  ) -> Candidate {
    let Some(node) = self.get(id) else {
      return Candidate::Skip;
    };
    let Some(view) = StyleView::try_of(node) else {
      return Candidate::Skip;
    };
    let values = view.values();
    match view.display_mode() {
      DisplayMode::None => return Candidate::Skip,
      DisplayMode::Contents => return Candidate::Descend,
      _ => {}
    }
    if values.get_box().overflow_anchor == OverflowAnchor::None {
      return Candidate::Skip;
    }
    if self.skips_auto_contents(id) {
      return Candidate::Skip;
    }
    match *values.get_box().get_position() {
      PositionProperty::Fixed | PositionProperty::Sticky => return Candidate::Skip,
      PositionProperty::Absolute if self.nearest_scroll_container(id) != Some(scroller) => {
        return Candidate::Skip;
      }
      _ => {}
    }
    if crate::layout::inline_flow::is_inline_box(node) {
      return Candidate::Descend;
    }
    let Some(rect) = self.rect_in_scroll_container(id, scroller) else {
      return Candidate::Skip;
    };
    if rect.is_empty() || !rect.intersects(visible) {
      return Candidate::Skip;
    }
    if visible.contains_rect(&rect) {
      Candidate::Select
    } else {
      Candidate::Constrain
    }
  }

  fn closes_anchor_walk(&self, id: NodeId) -> bool {
    self.get(id).is_some_and(|node| {
      node.is_lynx_text()
        || node
          .layout_computed_style()
          .is_some_and(is_scroll_container)
    })
  }

  fn anchors_within(&self, anchor: NodeId, scroller: NodeId) -> bool {
    self.get(anchor).is_some()
      && self.nearest_scroll_container(anchor) == Some(scroller)
      && self
        .rect_in_scroll_container(anchor, scroller)
        .is_some_and(|rect| !rect.is_empty())
  }

  fn anchor_path(&self, anchor: NodeId, scroller: NodeId) -> Option<AnchorPath> {
    let mut path = SmallVec::new();
    let mut node = self.get(anchor)?;
    loop {
      path.push((node.id(), node.layout_computed_style_arc()?.clone()));
      if node.id() == scroller {
        return Some(path);
      }
      node = box_parent(node)?;
    }
  }

  fn anchor_path_changed(&self, path: &[(NodeId, Arc<ComputedValues>)]) -> bool {
    path.iter().any(|(id, old)| {
      let Some(new) = self
        .get(*id)
        .and_then(|node| node.layout_computed_style_arc())
      else {
        return true;
      };
      !Arc::ptr_eq(old, new) && triggers_suppression(old, new)
    })
  }

  fn skips_auto_contents(&self, id: NodeId) -> bool {
    self.get(id).is_some_and(|node| {
      node.layout_computed_style().is_some_and(|style| {
        *style.get_content_visibility() == ContentVisibility::Auto
          && crate::layout::skips_contents(node, style)
      })
    })
  }

  fn is_auto_content_visibility(&self, id: NodeId) -> bool {
    self
      .paint_style(id)
      .is_some_and(|style| *style.get_content_visibility() == ContentVisibility::Auto)
  }
}

impl Document {
  pub(crate) fn scroll_anchor_shift(&self, id: NodeId) -> Vector2D<f32> {
    self
      .slot(id)
      .and_then(|slot| self.layout_state().scroll_anchors.get(&slot))
      .map_or_else(Vector2D::zero, ScrollAnchor::shift)
  }

  pub(crate) fn clear_scroll_anchor(&mut self, id: NodeId) {
    if let Some(entry) = self.layout_state_mut().scroll_anchors.get_mut(&id) {
      entry.node = None;
    }
  }
}

fn snaps_on_block_axis(style: &ComputedValues) -> bool {
  let snap_type = style.get_scroll_snap_type();
  snap_type.strictness() != ScrollSnapStrictness::None
    && matches!(
      snap_type.axis(),
      ScrollSnapAxis::Y | ScrollSnapAxis::Block | ScrollSnapAxis::Both
    )
}

fn triggers_suppression(old: &ComputedValues, new: &ComputedValues) -> bool {
  let (old_box, new_box) = (old.get_box(), new.get_box());
  let (old_position, new_position) = (old.get_position(), new.get_position());
  old_box.get_position() != new_box.get_position()
    || old_box.transform != new_box.transform
    || old.get_margin() != new.get_margin()
    || old.get_padding() != new.get_padding()
    || old_position.top != new_position.top
    || old_position.right != new_position.right
    || old_position.bottom != new_position.bottom
    || old_position.left != new_position.left
    || old_position.width != new_position.width
    || old_position.height != new_position.height
    || old_position.min_width != new_position.min_width
    || old_position.min_height != new_position.min_height
    || old_position.max_width != new_position.max_width
    || old_position.max_height != new_position.max_height
}
