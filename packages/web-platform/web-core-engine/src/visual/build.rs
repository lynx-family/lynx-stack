// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The visual order's builder: one walk over the laid-out boxes that can have
//! changed, which records what bounds an `auto` box on the screen.
//!
//! The walk iterates the flattened box-tree children (the same
//! `display: contents` dissolution layout used) by `(Layout::order, flattened
//! index)` and enters the stacking contexts of one context after its other
//! boxes, by z level, so `auto` boxes are recorded back to front.
//!
//! Clip and scroll state is tracked as three [`FlowContext`]s: the current one
//! plus the two as seen from the nearest absolute- and fixed-containing-block
//! ancestors. A box keyed by computed position swaps the appropriate one in
//! as its own; that is the containing-block escape rule (CSS2 §11.1.1): boxes
//! are only clipped by, and only scroll with, ancestors in their
//! containing-block chain. Both escapes are the same rule, which is why one
//! struct carries both.
//!
//! In a 3D rendering context (CSS Transforms 2) an element with a used
//! `transform-style: preserve-3d` establishes one, or extends its box
//! parent's; its box children participate and compose their unflattened
//! matrices onto its accumulated matrix, which is flattened once, into the
//! plane the establisher was entered in. The establisher and every
//! participant whose matrix leaves its parent's plane own a plane, and the
//! groups of a participant's plane nest in the group the establisher was
//! entered under, not in the establisher's own.
//!
//! Outside a 3D rendering context, a stacking context with a projective
//! transform that moves gets a live track ([`super::curves`]): a `transform`
//! animation the planar track refuses for projectivity, or a projective local
//! matrix under the `perspective` of a box parent that is a scroll container
//! that can move, whose scroll node is the last node the root enters. It must
//! have no group effect, no `opacity` animation, and no sticky or anchored
//! node of its own.

use crate::layout_engine::style::containment::effective_containment;
use crate::layout_engine::style::{
  Contain, ContentVisibility, Overflow, PositionProperty, visibility,
};
use crate::layout_engine::tree::{Layout, LayoutTree};
use euclid::default::{Point2D, Rect, Size2D, Transform3D};
use rustc_hash::FxHashSet;
use stylo::computed_values::backface_visibility::T as BackfaceVisibility;
use stylo::computed_values::transform_style::T as TransformStyle;
use stylo::properties::ComputedValues;
use stylo::values::computed::transform::Transform as ComputedTransform;

use super::anchored::AnchoredSlot;
use super::curves::{CompositeCurve, TransformTrack};
use super::transform::{ContextMatrix, ParentPerspective, flatten, is_projective, leaves_plane};
use super::{
  AnimationSlot, AutoBox, ClipNode, Layer, LayerContent, ScrollSlot, Space, SpaceKind, StickySlot,
  VisualOrder, stacking,
};
use crate::layout::inline_flow::is_inline_box;
use crate::layout::{
  DisplayMode, StyleView, box_parent, establishes_absolute_containing_block,
  establishes_fixed_containing_block, skips_contents,
};
use crate::scroll;
use crate::style::curve_export::{ExportedComposite, OtherProperties};
use crate::tree::document::{Document, DocumentLayoutState, NodeId, NodeSlot, TreeArenas};
use crate::tree::node::Node;
use crate::tree::top_layer;

const MAX_MOVING_EXTENT_VIEWPORTS: f32 = 3.0;

pub(super) fn build(
  document: &Document,
  scratch: &mut BuildScratch,
  order: &mut VisualOrder,
  reached: &FxHashSet<NodeId>,
) {
  order.clear();
  scratch.clear();
  let (tree, state) = document.visual_parts();
  let mut builder = Builder {
    document,
    tree,
    state,
    reached,
    order,
    scratch,
    current_layer: None,
    context_layer: None,
  };
  let root = document.document_element();
  if let Some(style) = StyleView::try_of(root)
    && style.display_mode() != DisplayMode::None
  {
    let location = builder.rounded(root.id()).location;
    builder.build_root(root.id(), &style, Point2D::new(location.x, location.y));
  }
  builder.build_top_layer();
  order.resolve_auto_layers();
  order.bind_anchored(document);
}

#[derive(Debug, Default)]
pub(super) struct BuildScratch {
  ranked: Vec<RankedChild>,
  members: Vec<Member>,
}

impl BuildScratch {
  fn clear(&mut self) {
    self.ranked.clear();
    self.members.clear();
  }
}

#[derive(Debug, Clone, Copy)]
struct Participation<'a> {
  accumulated: &'a Transform3D<f32>,
  target: &'a Transform3D<f32>,
}

#[derive(Debug, Clone, Copy)]
struct RankedChild {
  order: u32,
  index: usize,
  slot: NodeSlot,
}

const fn ranks_children_as_items(mode: DisplayMode) -> bool {
  matches!(
    mode,
    DisplayMode::Flex | DisplayMode::Grid | DisplayMode::GridLanes
  )
}

#[derive(Debug, Clone, Copy)]
struct Cursor<'ctx> {
  node: NodeId,
  offset: Point2D<f32>,
  is_item_container: bool,
  ctx: &'ctx ClipContexts,
}

#[derive(Debug, Clone, Copy)]
struct Collection<'ctx> {
  world: &'ctx Transform3D<f32>,
  back_facing: Option<NodeId>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct FlowContext {
  clip: Option<usize>,
  space: Option<u32>,
  chain: Option<u32>,
}

#[derive(Debug, Clone, Copy, Default)]
struct ClipContexts {
  current: FlowContext,
  absolute: FlowContext,
  fixed: FlowContext,
}

#[derive(Debug, Clone, Copy)]
struct Member {
  level: i32,
  node: NodeId,
  offset: Point2D<f32>,
  clips: ClipContexts,
}

struct Builder<'doc, 'out> {
  document: &'doc Document,
  tree: &'doc TreeArenas,
  state: &'doc DocumentLayoutState,
  reached: &'doc FxHashSet<NodeId>,
  order: &'out mut VisualOrder,
  scratch: &'out mut BuildScratch,
  current_layer: Option<usize>,
  context_layer: Option<usize>,
}

impl<'doc> Builder<'doc, '_> {
  fn node(&self, id: NodeId) -> &'doc Node {
    self.tree.live(id)
  }

  fn rounded(&self, id: NodeId) -> &'doc Layout {
    &self.state.slot_at(self.tree.live_slot(id)).rounded
  }

  fn push_space(&mut self, parent: Option<u32>, kind: SpaceKind) -> u32 {
    push_index(&mut self.order.spaces, Space { parent, kind })
  }

  fn scrolls_perspective(&self, root: NodeId, space: Option<u32>) -> bool {
    let Some(SpaceKind::Scroll(slot)) = space.map(|space| self.order.spaces[space as usize].kind)
    else {
      return false;
    };
    let entry = &self.order.slots[slot as usize];
    box_parent(self.node(root)).map(Node::id) == Some(entry.node) && !entry.is_fixed_at_zero()
  }

  fn enter_anchored(
    &mut self,
    node: NodeId,
    style: &ComputedValues,
    parent_world: &Transform3D<f32>,
    space: Option<u32>,
    fixed: &mut FlowContext,
  ) -> Option<u32> {
    if self.state.anchored.is_empty()
      || !matches!(
        *style.get_box().get_position(),
        PositionProperty::Absolute | PositionProperty::Fixed
      )
    {
      return space;
    }
    let Some(slot) = AnchoredSlot::allocate(self.document, node, style, parent_world) else {
      return space;
    };
    let can_hide = slot.can_hide();
    let index = push_index(&mut self.order.anchored, slot);
    let anchored = self.push_space(space, SpaceKind::Anchored(index));
    if can_hide && !establishes_fixed_containing_block(self.node(node), style) {
      fixed.space = Some(self.push_space(fixed.space, SpaceKind::AnchoredVisibility));
    }
    Some(anchored)
  }

  fn allocate_scroll_slot(
    &mut self,
    node: NodeId,
    style: &ComputedValues,
    parent: Option<u32>,
    world: &Transform3D<f32>,
  ) -> Option<u32> {
    if !scroll::is_scroll_container(style) {
      return None;
    }
    let slot = self.tree.live_slot(node);
    let offset = self
      .state
      .scroll_offsets
      .get(&slot)
      .copied()
      .unwrap_or_default();
    let scroll_box = scroll::resolve(style, &self.state.slot_at(slot).rounded, offset)?;
    Some(push_index(
      &mut self.order.slots,
      ScrollSlot {
        node,
        parent,
        bounce: scroll_box.bounce,
        circular: scroll_box.circular,
        offset: scroll_box.offset,
        max_offset: scroll_box.max_offset(),
        viewport_axes: [
          euclid::vec2(world.m11, world.m12),
          euclid::vec2(world.m21, world.m22),
        ],
      },
    ))
  }

  fn allocate_sticky_slot(
    &mut self,
    node: NodeId,
    style: &ComputedValues,
    flow: FlowContext,
    parent_transform: &Transform3D<f32>,
  ) -> Option<u32> {
    if *style.get_box().get_position() != PositionProperty::Sticky {
      return None;
    }
    let mut scroll = [None; 2];
    let mut current = flow.chain;
    while let Some(index) = current {
      let entry = &self.order.slots[index as usize];
      let values = self
        .document
        .paint_style(entry.node)
        .expect("a recorded scroll container keeps its style through the build");
      if scroll[0].is_none() && values.get_overflow_x().is_scrollable() {
        scroll[0] = Some(entry.node);
      }
      if scroll[1].is_none() && values.get_overflow_y().is_scrollable() {
        scroll[1] = Some(entry.node);
      }
      current = entry.parent;
    }
    let axes = super::sticky::axes(self.document, node, scroll[0], scroll[1]);
    if axes.iter().all(|axis| axis.offset_bounds() == (0.0, 0.0)) {
      return None;
    }
    Some(push_index(
      &mut self.order.stickies,
      StickySlot {
        node,
        axes,
        parent_transform: *parent_transform,
      },
    ))
  }

  fn build_root(&mut self, node: NodeId, style: &StyleView<'doc>, offset: Point2D<f32>) {
    self.build_stacking_context(
      node,
      style,
      offset,
      &Transform3D::identity(),
      None,
      ClipContexts::default(),
      None,
    );
  }

  fn build_top_layer(&mut self) {
    for entry in self.tree.top_layer().entries() {
      if !top_layer::is_rendered(self.tree, self.state, entry.element()) {
        continue;
      }
      if top_layer::backdrop_generates_box(self.tree, entry.backdrop) {
        let style = StyleView::try_of(self.node(entry.backdrop))
          .expect("a backdrop that generates a box has a style");
        let location = self.rounded(entry.backdrop).location;
        self.build_root(entry.backdrop, &style, Point2D::new(location.x, location.y));
      }
      let style = StyleView::try_of(self.node(entry.element()))
        .expect("a rendered top-layer element has a style");
      let location = self.viewport_origin(entry.element());
      self.build_root(entry.element(), &style, location);
    }
  }

  fn viewport_origin(&self, id: NodeId) -> Point2D<f32> {
    let mut origin = Point2D::zero();
    let mut current = Some(self.node(id));
    while let Some(node) = current.filter(|node| node.is_element()) {
      let location = self.rounded(node.id()).location;
      origin.x += location.x;
      origin.y += location.y;
      current = node.flat_parent();
    }
    origin
  }

  #[expect(
    clippy::too_many_lines,
    reason = "one linear pass over a context's own box, then its members"
  )]
  fn build_stacking_context(
    &mut self,
    root: NodeId,
    style: &StyleView<'doc>,
    offset_in_parent: Point2D<f32>,
    parent_world: &Transform3D<f32>,
    parent_perspective: Option<ParentPerspective>,
    mut seed: ClipContexts,
    participation: Option<Participation<'_>>,
  ) {
    let node = self.node(root);
    let values = style.values();
    let box_style = values.get_box();
    let preserve = box_style.transform_style == TransformStyle::Preserve3d
      && stacking::used_preserve_3d(node, values);
    let layout = self.rounded(root);
    let size = Size2D::new(layout.size.width, layout.size.height);
    let untransformed = if node.animates_transform() {
      None
    } else {
      ContextMatrix::untransformed(values, size, offset_in_parent, parent_perspective)
    };
    let (context, unflattened) = if let Some(local) = untransformed {
      (None, local)
    } else {
      let context = ContextMatrix::of(values, size, offset_in_parent, parent_perspective);
      let unflattened = context.with_list_unflattened(&box_style.transform);
      (Some(context), unflattened)
    };
    let accumulated =
      participation.map_or(unflattened, |parent| unflattened.then(parent.accumulated));
    if box_style.backface_visibility == BackfaceVisibility::Hidden
      && accumulated.is_backface_visible()
    {
      return;
    }
    let local = if context.is_some() {
      flatten(unflattened)
    } else {
      unflattened
    };
    let (world, target, owner) = match participation {
      Some(parent) => (
        flatten(accumulated).then(parent.target),
        parent.target,
        leaves_plane(&unflattened),
      ),
      None => (local.then(parent_world), parent_world, preserve),
    };
    let in_context = preserve || participation.is_some();
    let plane = if in_context {
      owner && is_projective(&flatten(accumulated)) && world.is_invertible()
    } else {
      context.is_some() && is_projective(&local) && world.is_invertible()
    };

    let mut box_space = self.enter_anchored(
      root,
      values,
      parent_world,
      seed.current.space,
      &mut seed.fixed,
    );
    let own_sticky = self.allocate_sticky_slot(root, values, seed.current, parent_world);
    if let Some(index) = own_sticky {
      box_space = Some(self.push_space(box_space, SpaceKind::Sticky(index)));
    }
    let outer_layers = (self.current_layer, self.context_layer);
    if owner && participation.is_some() {
      self.current_layer = self.context_layer;
    } else if owner {
      self.context_layer = self.current_layer;
    }
    let live = (context.is_some()
      && (parent_perspective.is_some() || node.animates_transform())
      && !in_context
      && box_space == seed.current.space
      && !node.animates_opacity()
      && !stacking::needs_group_rendering(values)
      && world.is_invertible())
    .then(|| Live {
      scrolls_projective: parent_perspective.is_some()
        && is_projective(&local)
        && self.scrolls_perspective(root, seed.current.space),
    });
    let own_animation = self.allocate_animation_slot(
      node,
      context
        .as_ref()
        .filter(|_| !in_context)
        .map(|context| TrackInputs {
          context,
          world: &world,
          committed: &box_style.transform,
        }),
      live,
      Size2D::new(
        layout.size.width.max(layout.content_size.width),
        layout.size.height.max(layout.content_size.height),
      ),
      seed.current.clip,
    );
    let live_plane = own_animation.is_some_and(|index| {
      self.order.animations[index as usize]
        .transform
        .as_ref()
        .is_some_and(TransformTrack::is_live)
    });
    if let Some(index) = own_animation {
      box_space = Some(self.push_space(box_space, SpaceKind::Animation(index)));
    }
    let plane = plane || live_plane;
    let layer =
      (plane || node.animates_opacity() || stacking::needs_group_rendering(values)).then(|| {
        let start = self.order.content.len();
        self.order.layers.push(Layer {
          parent: self.current_layer,
          node: root,
          transform: world,
          size,
          space: box_space,
          clip: seed.current.clip,
          plane,
          content: start..start,
        });
        self.order.layers.len() - 1
      });
    self.current_layer = layer.or(self.current_layer);

    let own_slot = self.allocate_scroll_slot(root, values, seed.current.chain, &world);
    let own_scroll =
      own_slot.map(|slot| (slot, self.push_space(box_space, SpaceKind::Scroll(slot))));
    if *values.get_content_visibility() == ContentVisibility::Auto {
      self.order.auto_boxes.push(AutoBox {
        node: root,
        transform: world,
        size,
        clip: seed.current.clip,
        space: box_space,
        layer: self.current_layer,
      });
    }
    self.record_content(node, values, box_space);

    let mode = style.display_mode();
    if mode != DisplayMode::Leaf && !skips_contents(node, values) {
      let mut inner_seed = seed;
      inner_seed.current.space = box_space;
      let ctx = self.enter_element(root, values, &world, inner_seed, own_scroll);
      let member_base = self.scratch.members.len();
      self.collect(
        Cursor {
          node: root,
          offset: Point2D::zero(),
          is_item_container: ranks_children_as_items(mode),
          ctx: &ctx,
        },
        Collection {
          world: &world,
          back_facing: (preserve && accumulated.is_backface_visible()).then_some(root),
        },
      );
      let member_end = self.scratch.members.len();
      self.scratch.members[member_base..].sort_by_key(|member| member.level);
      let perspective = ParentPerspective::of(values, size);
      let children = preserve.then_some(Participation {
        accumulated: &accumulated,
        target,
      });
      for index in member_base..member_end {
        let member = self.scratch.members[index];
        let member_node = self.node(member.node);
        let member_style = StyleView::try_of(member_node)
          .expect("stacking members keep their style for the whole build");
        let box_child = box_parent(member_node).map(Node::id) == Some(root);
        self.build_stacking_context(
          member.node,
          &member_style,
          member.offset,
          &world,
          perspective.filter(|_| box_child),
          member.clips,
          children.filter(|_| box_child),
        );
      }
      self.scratch.members.truncate(member_base);
    }
    if let Some(layer) = layer {
      self.order.layers[layer].content.end = self.order.content.len();
    }
    (self.current_layer, self.context_layer) = outer_layers;
  }

  fn record_content(&mut self, node: &Node, style: &ComputedValues, space: Option<u32>) {
    if let Some(layer) = self.current_layer
      && matches!(*style.get_visibility(), visibility::T::Visible)
      && !is_inline_box(node)
    {
      self.order.content.push(LayerContent { layer, space });
    }
  }

  fn rank_children(&mut self, node: NodeId) -> usize {
    let base = self.scratch.ranked.len();
    let (tree, state) = (self.tree, self.state);
    for (index, (slot, _, _)) in tree.flattened_children(tree.live_slot(node)).enumerate() {
      let child = tree.at(slot);
      if child.is_generated_box() || self.reached.contains(&child.id()) {
        self.scratch.ranked.push(RankedChild {
          order: state.slot_at(slot).rounded.order,
          index,
          slot,
        });
      }
    }
    self.scratch.ranked[base..].sort_unstable_by_key(|child| (child.order, child.index));
    base
  }

  fn collect(&mut self, cursor: Cursor<'_>, collection: Collection<'_>) {
    let base = self.rank_children(cursor.node);
    for position in base..self.scratch.ranked.len() {
      self.collect_child(self.scratch.ranked[position].slot, cursor, collection);
    }
    self.scratch.ranked.truncate(base);
  }

  fn collect_child(
    &mut self,
    child_slot: NodeSlot,
    cursor: Cursor<'_>,
    collection: Collection<'_>,
  ) {
    let child = self.tree.at(child_slot);
    if !child.is_element()
      || self.state.slot_at(child_slot).is_hidden()
      || self.tree.top_layer().contains(child.id())
    {
      return;
    }
    let Some(view) = StyleView::try_of(child) else {
      return;
    };
    let mode = view.display_mode();
    if mode == DisplayMode::None {
      return;
    }
    let style = view.values();
    let location = self.rounded(child.id()).location;
    let offset = Point2D::new(cursor.offset.x + location.x, cursor.offset.y + location.y);
    let position = *style.get_box().get_position();
    let clips = member_clip_contexts(position, *cursor.ctx);
    let z_applies = stacking::z_index_applies(position, cursor.is_item_container);
    if stacking::establishes_stacking_context(child, style, z_applies) {
      self.scratch.members.push(Member {
        level: stacking::stack_level(style, z_applies),
        node: child.id(),
        offset,
        clips,
      });
      return;
    }
    if collection.back_facing == Some(cursor.node)
      && style.get_box().backface_visibility == BackfaceVisibility::Hidden
    {
      return;
    }
    self.collect_in_context(child, &view, mode, offset, clips, collection);
  }

  fn collect_in_context(
    &mut self,
    child: &'doc Node,
    view: &StyleView<'doc>,
    mode: DisplayMode,
    offset: Point2D<f32>,
    mut outer: ClipContexts,
    collection: Collection<'_>,
  ) {
    let (node, style) = (child.id(), view.values());
    outer.current.space = self.enter_anchored(
      node,
      style,
      collection.world,
      outer.current.space,
      &mut outer.fixed,
    );
    let world = Transform3D::translation(offset.x, offset.y, 0.0).then(collection.world);
    let space = outer.current.space;
    let own_slot = self.allocate_scroll_slot(node, style, outer.current.chain, &world);
    let own_scroll = own_slot.map(|slot| (slot, self.push_space(space, SpaceKind::Scroll(slot))));
    self.record_content(child, style, space);
    if mode != DisplayMode::Leaf && !skips_contents(child, style) {
      let inner = self.enter_element(node, style, &world, outer, own_scroll);
      self.collect(
        Cursor {
          node,
          offset,
          is_item_container: ranks_children_as_items(mode),
          ctx: &inner,
        },
        collection,
      );
    }
  }

  fn enter_element(
    &mut self,
    node: NodeId,
    style: &ComputedValues,
    transform: &Transform3D<f32>,
    ctx: ClipContexts,
    own_scroll: Option<(u32, u32)>,
  ) -> ClipContexts {
    let mut inner = ctx;
    let node_ref = self.node(node);
    let (x, y) = clipped_axes(node_ref, style);
    if x || y {
      self.order.clips.push(ClipNode {
        parent: inner.current.clip,
        transform: *transform,
        rect: clip_box(self.rounded(node), x, y),
        space: inner.current.space,
      });
      inner.current.clip = Some(self.order.clips.len() - 1);
    }
    if let Some((slot, space)) = own_scroll {
      inner.current.chain = Some(slot);
      inner.current.space = Some(space);
    }
    if establishes_absolute_containing_block(node_ref, style) {
      inner.absolute = inner.current;
    }
    if establishes_fixed_containing_block(node_ref, style) {
      inner.fixed = inner.current;
    }
    inner
  }

  fn allocate_animation_slot(
    &mut self,
    node: &Node,
    inputs: Option<TrackInputs<'_>>,
    live: Option<Live>,
    extent: Size2D<f32>,
    clip: Option<usize>,
  ) -> Option<u32> {
    let exported = (node.animates_opacity() || node.animates_transform())
      .then(|| {
        self
          .document
          .composite_export(node, OtherProperties::Refused)
      })
      .flatten();
    let transform = match exported {
      Some(ExportedComposite {
        transform: false, ..
      }) => None,
      exported => {
        let inputs = inputs?;
        let curve = exported.map(|exported| exported.curve);
        if curve.is_none() {
          live.filter(|live| live.scrolls_projective)?;
        }
        let enclosing = self
          .current_layer
          .map(|layer| self.order.layers[layer].space);
        if enclosing.is_some_and(|group| !self.order.movers_bounded(clip, group))
          || !self.moving_extent_fits(extent)
        {
          return None;
        }
        let track = inputs.track(curve.as_ref(), live.is_some())?;
        if enclosing.is_some() && !track.reach.is_bounded() {
          return None;
        }
        Some(track)
      }
    };
    Some(push_index(
      &mut self.order.animations,
      AnimationSlot { transform },
    ))
  }

  fn moving_extent_fits(&self, extent: Size2D<f32>) -> bool {
    let viewport = self.document.viewport_size();
    extent.width * extent.height <= MAX_MOVING_EXTENT_VIEWPORTS * viewport.width * viewport.height
  }
}

fn push_index<E>(table: &mut Vec<E>, entry: E) -> u32 {
  table.push(entry);
  u32::try_from(table.len() - 1).expect("one build cannot record 2^32 entries")
}

fn member_clip_contexts(position: PositionProperty, ctx: ClipContexts) -> ClipContexts {
  match position {
    PositionProperty::Absolute => ClipContexts {
      current: ctx.absolute,
      ..ctx
    },
    PositionProperty::Fixed => ClipContexts {
      current: ctx.fixed,
      ..ctx
    },
    _ => ctx,
  }
}

fn clipped_axes(node: &Node, style: &ComputedValues) -> (bool, bool) {
  if is_inline_box(node) {
    return (false, false);
  }
  if effective_containment(
    *style.get_contain(),
    *style.get_content_visibility(),
    skips_contents(node, style),
    *style.get_container_type(),
  )
  .intersects(Contain::PAINT)
  {
    return (true, true);
  }
  (
    !matches!(*style.get_overflow_x(), Overflow::Visible),
    !matches!(*style.get_overflow_y(), Overflow::Visible),
  )
}

fn clip_box(layout: &Layout, x: bool, y: bool) -> Rect<f32> {
  const UNBOUNDED: f32 = 1.0e7;
  let axis = |clipped: bool, start: f32, extent: f32| {
    if clipped {
      (start, extent.max(0.0))
    } else {
      (-UNBOUNDED, 2.0 * UNBOUNDED)
    }
  };
  let (left, width) = axis(
    x,
    layout.border.left,
    layout.size.width - layout.border.horizontal_sum(),
  );
  let (top, height) = axis(
    y,
    layout.border.top,
    layout.size.height - layout.border.vertical_sum(),
  );
  Rect::new(Point2D::new(left, top), Size2D::new(width, height))
}

struct TrackInputs<'a> {
  context: &'a ContextMatrix,
  world: &'a Transform3D<f32>,
  committed: &'a ComputedTransform,
}

impl TrackInputs<'_> {
  fn track(&self, curve: Option<&CompositeCurve>, live: bool) -> Option<TransformTrack> {
    if let Some(curve) = curve
      && !TransformTrack::projective(curve, self.context, self.world)
    {
      return TransformTrack::planar(curve, self.context, self.world, self.committed);
    }
    (live && self.world.cast::<f64>().is_invertible()).then(TransformTrack::live)
  }
}

#[derive(Clone, Copy)]
struct Live {
  scrolls_projective: bool,
}
