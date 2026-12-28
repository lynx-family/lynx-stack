// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Protocol machinery entry points over a statically split tree and state.
//!
//! Each of the five container algorithms (flexbox, grid, grid-lanes, linear,
//! relative) enters through an `#[inline(never)]` function. A host's dispatch
//! over display types then compiles to five calls rather than one function
//! holding all five bodies, so a Wasm engine that compiles a function on its
//! first call, and optimizes it once it is hot, compiles and optimizes only
//! the algorithms a page lays out.
mod anchor;
mod anchor_area;
mod anchor_fallback;
mod flexbox;
mod grid;
mod leaf;
mod linear;
mod relative;
mod single_axis;
mod util;

pub use anchor::uses_anchor_positioning;
pub use flexbox::compute_flexbox_layout;
pub use grid::{compute_grid_lanes_layout, compute_grid_layout};
#[cfg(feature = "layout-test-utils")]
#[doc(hidden)]
pub use leaf::compute_leaf_layout_with_measurement_for_testing;
pub use leaf::{LeafMeasureInput, LeafMetrics, NaturalSize, compute_leaf_layout};

pub fn compute_text_block_layout<Style, Measure>(
  input: crate::layout_engine::tree::LayoutInput,
  style: &Style,
  measure: Measure,
) -> crate::layout_engine::tree::LayoutOutput
where
  Style: crate::layout_engine::style::CoreStyle,
  Measure: FnMut(LeafMeasureInput) -> LeafMetrics,
{
  let contained =
    crate::layout_engine::style::containment::contained_axes(style.containment(), style);
  leaf::compute_leaf_layout_with_measurement(input, style, contained, None, true, measure)
}

#[must_use]
pub fn used_margins<Style: CoreStyle>(style: &Style, inline_basis: Option<f32>) -> Edges<f32> {
  auto_edges_to_zero(resolve_margins(style.margin(), inline_basis))
}

#[must_use]
pub fn used_padding<Style: CoreStyle>(style: &Style, inline_basis: Option<f32>) -> Edges<f32> {
  resolve_padding(style.padding(), inline_basis)
}

#[must_use]
pub fn used_inset(value: &Inset, basis: Option<f32>) -> Option<f32> {
  self::util::resolve_inset(value, basis)
}

#[must_use]
pub fn used_border<Style: CoreStyle>(style: &Style) -> Edges<f32> {
  resolve_border(&style.border())
}

pub use linear::compute_linear_layout;
pub use relative::compute_relative_layout;
use stylo::computed_values::direction;
use stylo::values::computed::{Inset, Margin, Size as StyleSize};
use stylo::values::specified::align::AlignFlags;

use self::anchor::GeometryValues;
use self::util::{
  apply_box_sizing, auto_edges_to_zero, box_inset_size, clamp, clamp_axis, resolve_border,
  resolve_container_box, resolve_insets, resolve_length_percentage, resolve_margins,
  resolve_max_sizes, resolve_padding, resolve_quantitative_limits, resolve_quantitative_sizes,
  resolve_size, style_size_behaves_auto, used_aspect_ratio,
};
use crate::layout_engine::cache::InputReads;
use crate::layout_engine::geometry::{Edges, Point, Rect, Size};
use crate::layout_engine::invalidate::is_relayout_boundary;
use crate::layout_engine::style::CoreStyle;
use crate::layout_engine::style::containment::contain_intrinsic_length;
use crate::layout_engine::tree::{
  AvailableSpace, Layout, LayoutGoal, LayoutInput, LayoutOutput, LayoutTree, RequestedAxis,
  SizingMode,
};

pub fn compute_root_layout<T: LayoutTree>(
  tree: &T,
  state: &mut T::State,
  root: T::NodeId,
  available_space: Size<AvailableSpace>,
) {
  let parent_size = available_space.definite_values();
  let root_input = LayoutInput::commit(
    Size::NONE,
    parent_size,
    available_space,
    Size::new(true, true),
  );
  commit_independent_box(tree, state, root, root_input);
}

pub fn compute_inline_box_layout<T: LayoutTree>(
  tree: &T,
  state: &mut T::State,
  node: T::NodeId,
  known_dimensions: Size<Option<f32>>,
  parent_size: Size<Option<f32>>,
  available_space: Size<AvailableSpace>,
) -> LayoutOutput {
  commit_independent_box(
    tree,
    state,
    node,
    LayoutInput::commit(
      known_dimensions,
      parent_size,
      available_space,
      Size::new(false, false),
    ),
  )
}

#[must_use]
pub fn used_relative_offset<Style: CoreStyle>(
  style: &Style,
  basis: Size<Option<f32>>,
) -> Point<f32> {
  util::relative_offset(resolve_insets(style.inset(), basis), style.direction())
}

fn commit_independent_box<T: LayoutTree>(
  tree: &T,
  state: &mut T::State,
  root: T::NodeId,
  input: LayoutInput,
) -> LayoutOutput {
  let parent_size = input.parent_size;
  let available_space = input.available_space;
  let output = tree.compute_layout(state, root, input);

  let style = tree.style(root);
  let margin_value = style.margin();
  let optional_margin = resolve_margins(margin_value, parent_size.width);
  let hidden = style.display().is_none();
  let margin = resolve_root_margins(
    optional_margin,
    margin_value.map(Margin::is_auto),
    available_space.width,
    output.size.width,
  );
  let padding = resolve_padding(style.padding(), parent_size.width);
  let border = resolve_border(&style.border());

  if hidden {
    tree.set_unrounded_layout(state, root, Layout::default());
    return output;
  }

  let mut layout = Layout::with_order(0);
  layout.location = Point::new(margin.left, margin.top);
  layout.size = output.size;
  layout.content_size = output.content_size;
  layout.border = border;
  layout.padding = padding;
  layout.margin = margin;
  tree.set_unrounded_layout(state, root, layout);
  output
}

fn resolve_root_margins(
  optional: Edges<Option<f32>>,
  auto: Edges<bool>,
  available_width: AvailableSpace,
  box_width: f32,
) -> Edges<f32> {
  let mut margin = auto_edges_to_zero(optional);
  let AvailableSpace::Definite(available_width) = available_width else {
    return margin;
  };
  let auto_count = usize::from(auto.left) + usize::from(auto.right);
  if auto_count == 0 {
    return margin;
  }
  let remaining =
    (available_width - box_width - optional.left.unwrap_or(0.0) - optional.right.unwrap_or(0.0))
      .max(0.0);
  let share = if auto_count == 2 {
    remaining / 2.0
  } else {
    remaining
  };
  if auto.left {
    margin.left = share;
  }
  if auto.right {
    margin.right = share;
  }
  margin
}

pub fn compute_boundary_relayout<T: LayoutTree>(
  tree: &T,
  state: &mut T::State,
  node: T::NodeId,
  input: LayoutInput,
) -> LayoutOutput {
  debug_assert!(
    is_relayout_boundary(&tree.style(node)),
    "compute_boundary_relayout requires a relayout boundary \
         (contain: strict, or a skipped content-visibility box)"
  );
  tree.compute_layout(state, node, input)
}

pub fn compute_cached_layout<T, ComputeFn>(
  tree: &T,
  state: &mut T::State,
  node: T::NodeId,
  mut input: LayoutInput,
  compute_uncached: ComputeFn,
) -> LayoutOutput
where
  T: LayoutTree,
  ComputeFn: FnOnce(&T, &mut T::State, T::NodeId, LayoutInput) -> LayoutOutput,
{
  let cached = tree.layout(state, node);
  if let Some(output) = cached.cached_layout(input) {
    return output;
  }
  let reads = cached.recorded_reads().unwrap_or_else(|| InputReads {
    basis: tree.style(node).reads_percentage_basis(),
    definiteness: tree.reads_definiteness(node),
  });
  if !reads.basis {
    input.parent_size = Size::NONE;
  }
  if !reads.definiteness {
    input.definite_dimensions = Size::new(false, false);
  }

  let output = compute_uncached(tree, state, node, input);
  let slot = tree.layout_mut(state, node);
  slot.store_cached_layout_recording_reads(input, output, reads);
  if input.goal.commits() {
    slot.mark_subtree_dirty();
  }
  output
}

pub fn hide_subtree<T: LayoutTree>(tree: &T, state: &mut T::State, node: T::NodeId) {
  hide_subtree_at_order(tree, state, node, 0);
}

pub(super) fn hide_child_at_order<T: LayoutTree>(
  tree: &T,
  state: &mut T::State,
  node: T::NodeId,
  order: u32,
) {
  hide_subtree_at_order(tree, state, node, order);
}

fn hide_subtree_at_order<T: LayoutTree>(
  tree: &T,
  state: &mut T::State,
  node: T::NodeId,
  order: u32,
) {
  let box_less = tree.style(node).display().is_contents();
  let slot = tree.layout(state, node);
  if slot.is_hidden() && !slot.needs_rounding() && !box_less {
    tree.layout_mut(state, node).set_hidden_order(order);
    return;
  }
  tree.clear_layout_cache(state, node);
  if box_less {
    tree.layout_mut(state, node).mark_box_less();
  } else {
    tree.set_unrounded_layout(state, node, Layout::with_order(order));
    tree.layout_mut(state, node).mark_hidden();
  }

  for child in tree.children(node) {
    hide_subtree_at_order(tree, state, child, 0);
  }
}

pub fn hide_skipped_contents<T: LayoutTree>(
  tree: &T,
  state: &mut T::State,
  node: T::NodeId,
  input: LayoutInput,
) {
  if !input.goal.commits() {
    return;
  }
  for child in tree.children(node) {
    hide_subtree(tree, state, child);
  }
}

#[must_use]
pub fn compute_skipped_contents_size<S: CoreStyle>(style: &S, input: LayoutInput) -> LayoutOutput {
  let metrics = resolve_container_box(style, input);
  let intrinsic = Size::new(
    contain_intrinsic_length(&style.contain_intrinsic_width()),
    contain_intrinsic_length(&style.contain_intrinsic_height()),
  );
  let outer_size = Size::new(
    metrics.outer.width.unwrap_or_else(|| {
      clamp_axis(
        intrinsic.width.unwrap_or(0.0) + metrics.box_inset.width,
        metrics.min.width,
        metrics.max.width,
        metrics.box_inset.width,
      )
    }),
    metrics.outer.height.unwrap_or_else(|| {
      clamp_axis(
        intrinsic.height.unwrap_or(0.0) + metrics.box_inset.height,
        metrics.min.height,
        metrics.max.height,
        metrics.box_inset.height,
      )
    }),
  );

  LayoutOutput::new(
    outer_size,
    util::padding_box_end(outer_size, metrics.border),
  )
}

#[must_use = "the returned layout is in containing-block space; the host must convert and store it"]
pub fn compute_absolute_layout<T: LayoutTree>(
  tree: &T,
  state: &mut T::State,
  node: T::NodeId,
  containing_block: Size<f32>,
  containing_block_rtl: bool,
  static_position: Point<f32>,
) -> Layout {
  compute_absolute_layout_in(
    tree,
    state,
    node,
    AbsoluteContainingBlock::padding_box(containing_block, containing_block_rtl),
    move |_, _| static_position,
  )
}

pub fn compute_hoisted_layout<T: LayoutTree>(
  tree: &T,
  state: &mut T::State,
  containing_block: T::NodeId,
  node: T::NodeId,
) {
  let block = &tree.layout(state, containing_block).unrounded;
  let border = block.border;
  let size = Size::new(
    (block.size.width - border.horizontal_sum()).max(0.0),
    (block.size.height - border.vertical_sum()).max(0.0),
  );
  let rtl = tree.style(containing_block).direction() == direction::T::Rtl;
  lay_out_hoisted(
    tree,
    state,
    containing_block,
    node,
    &AbsoluteContainingBlock::padding_box(size, rtl),
    border,
  );
}

#[inline]
pub(super) fn scrollable_containing_block(
  scroll_container: bool,
  outer: Size<f32>,
  border: Edges<f32>,
  in_flow: Size<f32>,
) -> Option<Size<f32>> {
  if !scroll_container {
    return None;
  }
  let padding_box = Size::new(
    (outer.width - border.horizontal_sum()).max(0.0),
    (outer.height - border.vertical_sum()).max(0.0),
  );
  Some(Size::new(
    (in_flow.width - border.left).max(padding_box.width),
    (in_flow.height - border.top).max(padding_box.height),
  ))
}

pub fn compute_hoisted_children<T: LayoutTree>(
  tree: &T,
  state: &mut T::State,
  node: T::NodeId,
  padding_box_size: Size<f32>,
  border: Edges<f32>,
  rtl: bool,
) {
  HoistedPass::new(padding_box_size, border, rtl, None).rest(tree, state, node);
}

fn lay_out_hoisted<T: LayoutTree>(
  tree: &T,
  state: &mut T::State,
  containing_block_node: T::NodeId,
  node: T::NodeId,
  containing_block: &AbsoluteContainingBlock,
  border: Edges<f32>,
) {
  let offset = tree.hoisted_parent_offset(state, containing_block_node, node);
  let static_position = tree.layout(state, node).static_position;
  let origin = containing_block.origin;
  let static_in_block = Point::new(
    offset.x + static_position.x - border.left - origin.x,
    offset.y + static_position.y - border.top - origin.y,
  );
  let mut layout = compute_absolute_layout_in(tree, state, node, *containing_block, move |_, _| {
    static_in_block
  });
  layout.location = Point::new(
    layout.location.x + origin.x + border.left - offset.x,
    layout.location.y + origin.y + border.top - offset.y,
  );
  tree.set_hoisted_layout(state, containing_block_node, node, layout);
}

pub(super) struct HoistedPass {
  next: usize,
  containing_block: AbsoluteContainingBlock,
  border: Edges<f32>,
}

impl HoistedPass {
  #[inline]
  pub(super) const fn new(
    padding_box_size: Size<f32>,
    border: Edges<f32>,
    rtl: bool,
    scrollable: Option<Size<f32>>,
  ) -> Self {
    Self {
      next: 0,
      containing_block: AbsoluteContainingBlock::padding_box(padding_box_size, rtl)
        .with_scrollable(scrollable),
      border,
    }
  }

  #[inline]
  pub(super) fn before<T: LayoutTree>(
    &mut self,
    tree: &T,
    state: &mut T::State,
    node: T::NodeId,
    index: usize,
  ) {
    self.before_in(tree, state, node, index, &padding_box_block::<T>);
  }

  #[inline]
  pub(super) fn before_in<T: LayoutTree>(
    &mut self,
    tree: &T,
    state: &mut T::State,
    node: T::NodeId,
    index: usize,
    block: &impl Fn(T::NodeId, &AbsoluteContainingBlock) -> AbsoluteContainingBlock,
  ) {
    if index > self.next {
      self.lay_out(tree, state, node, self.next, index, block);
      self.next = index;
    }
  }

  #[inline]
  pub(super) fn inside<T: LayoutTree>(
    &mut self,
    tree: &T,
    state: &mut T::State,
    node: T::NodeId,
    index: usize,
  ) {
    self.inside_in(tree, state, node, index, &padding_box_block::<T>);
  }

  #[inline]
  pub(super) fn inside_in<T: LayoutTree>(
    &mut self,
    tree: &T,
    state: &mut T::State,
    node: T::NodeId,
    index: usize,
    block: &impl Fn(T::NodeId, &AbsoluteContainingBlock) -> AbsoluteContainingBlock,
  ) {
    self.lay_out(tree, state, node, index, index + 1, block);
    self.next = index + 1;
  }

  #[inline]
  pub(super) fn rest<T: LayoutTree>(&mut self, tree: &T, state: &mut T::State, node: T::NodeId) {
    self.rest_in(tree, state, node, &padding_box_block::<T>);
  }

  #[inline]
  pub(super) fn rest_in<T: LayoutTree>(
    &mut self,
    tree: &T,
    state: &mut T::State,
    node: T::NodeId,
    block: &impl Fn(T::NodeId, &AbsoluteContainingBlock) -> AbsoluteContainingBlock,
  ) {
    self.lay_out(tree, state, node, self.next, usize::MAX, block);
    self.next = usize::MAX;
  }

  #[inline]
  fn lay_out<T: LayoutTree>(
    &self,
    tree: &T,
    state: &mut T::State,
    node: T::NodeId,
    from: usize,
    to: usize,
    block: &impl Fn(T::NodeId, &AbsoluteContainingBlock) -> AbsoluteContainingBlock,
  ) {
    if !tree.has_hoisted_children(state, node) {
      return;
    }
    self.lay_out_listed(tree, state, node, from, to, block);
  }

  #[cold]
  #[inline(never)]
  fn lay_out_listed<T: LayoutTree>(
    &self,
    tree: &T,
    state: &mut T::State,
    node: T::NodeId,
    from: usize,
    to: usize,
    block: &impl Fn(T::NodeId, &AbsoluteContainingBlock) -> AbsoluteContainingBlock,
  ) {
    let mut revision = tree.hoisted_revision(state, node);
    let listed = |state: &T::State, done: usize| {
      tree
        .hoisted_children(state, node)
        .into_iter()
        .filter(|child| (from..to).contains(&child.via))
        .skip(done)
    };
    let mut hoisted = listed(state, 0);
    let mut done = 0;
    while let Some(child) = hoisted.next() {
      lay_out_hoisted(
        tree,
        state,
        node,
        child.node,
        &block(child.node, &self.containing_block),
        self.border,
      );
      done += 1;
      let current = tree.hoisted_revision(state, node);
      if current != revision {
        revision = current;
        hoisted = listed(state, done);
      }
    }
  }
}

#[inline]
fn padding_box_block<T: LayoutTree>(
  _: T::NodeId,
  padding_box: &AbsoluteContainingBlock,
) -> AbsoluteContainingBlock {
  *padding_box
}

#[derive(Debug, Clone, Copy)]
pub(super) struct AbsoluteContainingBlock {
  pub(super) origin: Point<f32>,
  pub(super) size: Size<f32>,
  pub(super) padding_box_size: Size<f32>,
  pub(super) is_padding_box: bool,
  pub(super) scrollable: Option<Size<f32>>,
  pub(super) rtl: bool,
  pub(super) honors_self_alignment: bool,
}

impl AbsoluteContainingBlock {
  #[inline]
  pub(super) const fn padding_box(size: Size<f32>, rtl: bool) -> Self {
    Self {
      origin: Point::ZERO,
      size,
      padding_box_size: size,
      is_padding_box: true,
      scrollable: None,
      rtl,
      honors_self_alignment: true,
    }
  }

  #[inline]
  pub(super) const fn with_scrollable(self, scrollable: Option<Size<f32>>) -> Self {
    Self { scrollable, ..self }
  }

  #[inline]
  pub(super) fn original(&self) -> Rect<f32> {
    Rect::new(
      Point::new(-self.origin.x, -self.origin.y),
      self.padding_box_size,
    )
  }

  #[inline]
  pub(super) const fn lynx_padding_box(size: Size<f32>, rtl: bool) -> Self {
    Self {
      honors_self_alignment: false,
      ..Self::padding_box(size, rtl)
    }
  }
}

pub(super) fn compute_absolute_layout_in<T, StaticPosition>(
  tree: &T,
  state: &mut T::State,
  node: T::NodeId,
  containing_block: AbsoluteContainingBlock,
  static_position: StaticPosition,
) -> Layout
where
  T: LayoutTree,
  StaticPosition: Fn(Size<f32>, Edges<f32>) -> Point<f32>,
{
  absolute_layout(
    tree,
    state,
    node,
    &containing_block,
    &static_position,
    LayoutGoal::Commit {
      content_independent: Size::new(true, true),
    },
  )
}

#[must_use]
pub(super) fn measure_absolute_layout<T: LayoutTree>(
  tree: &T,
  state: &mut T::State,
  node: T::NodeId,
  containing_block: AbsoluteContainingBlock,
  requested_axis: RequestedAxis,
) -> Layout {
  absolute_layout(
    tree,
    state,
    node,
    &containing_block,
    &|_, _| Point::ZERO,
    LayoutGoal::Measure(requested_axis),
  )
}

fn absolute_layout<T, StaticPosition>(
  tree: &T,
  state: &mut T::State,
  node: T::NodeId,
  containing_block: &AbsoluteContainingBlock,
  static_position: &StaticPosition,
  goal: LayoutGoal,
) -> Layout
where
  T: LayoutTree,
  StaticPosition: Fn(Size<f32>, Edges<f32>) -> Point<f32>,
{
  let size = containing_block.size;
  debug_assert!(
    size.width.is_finite() && size.height.is_finite() && size.width >= 0.0 && size.height >= 0.0,
    "containing-block sizes must be finite and non-negative"
  );
  let style = tree.style(node);
  let base_uses = anchor::uses_anchor_positioning(&style);
  let count = if style.has_position_try_fallbacks() {
    tree.position_option_count(node)
  } else {
    0
  };
  if base_uses || count > 1 {
    return anchor_fallback::anchored_absolute_layout(
      tree,
      state,
      node,
      &style,
      count,
      base_uses,
      containing_block,
      static_position,
      goal,
    );
  }
  place_without_anchors(
    tree,
    state,
    node,
    &style,
    &style,
    containing_block,
    static_position,
    goal,
  )
  .layout
}

#[allow(
  clippy::too_many_arguments,
  reason = "absolute_layout's inputs plus the style the values come from"
)]
pub(super) fn place_without_anchors<T, StaticPosition>(
  tree: &T,
  state: &mut T::State,
  node: T::NodeId,
  base: &impl CoreStyle,
  style: &impl CoreStyle,
  containing_block: &AbsoluteContainingBlock,
  static_position: &StaticPosition,
  goal: LayoutGoal,
) -> Placed
where
  T: LayoutTree,
  StaticPosition: Fn(Size<f32>, Edges<f32>) -> Point<f32>,
{
  let values = GeometryValues::of(style);
  let placement = AbsolutePlacement::plain(style, &values, containing_block);
  place_absolute(
    tree,
    state,
    node,
    base,
    &values,
    &placement,
    containing_block,
    static_position,
    goal,
  )
}

#[derive(Debug, Clone, Copy)]
pub(super) struct AxisAlignment {
  pub(super) flags: AlignFlags,
  pub(super) anchor_center: Option<f32>,
}

impl AxisAlignment {
  pub(super) const NORMAL: Self = Self {
    flags: AlignFlags::NORMAL,
    anchor_center: None,
  };

  #[inline]
  pub(super) fn of(flags: AlignFlags) -> Self {
    Self {
      flags: if flags.value() == AlignFlags::AUTO {
        AlignFlags::NORMAL
      } else {
        flags
      },
      anchor_center: None,
    }
  }

  #[inline]
  pub(super) fn is_normal(self) -> bool {
    self.flags.value() == AlignFlags::NORMAL
  }

  #[inline]
  fn stretches(self) -> bool {
    matches!(self.flags.value(), AlignFlags::NORMAL | AlignFlags::STRETCH)
  }
}

#[derive(Debug, Clone, Copy)]
pub(super) struct AbsolutePlacement {
  pub(super) area: Rect<f32>,
  pub(super) original: Rect<f32>,
  pub(super) align: Size<AxisAlignment>,
  pub(super) auto_inset: Edges<bool>,
  pub(super) sensitive: Size<bool>,
}

impl AbsolutePlacement {
  #[inline]
  fn plain(
    style: &impl CoreStyle,
    values: &GeometryValues<'_>,
    containing_block: &AbsoluteContainingBlock,
  ) -> Self {
    Self {
      area: Rect::new(Point::ZERO, containing_block.size),
      original: containing_block.original(),
      align: Size::new(
        anchor::authored_alignment(style.justify_self().0, containing_block),
        anchor::authored_alignment(style.align_self().0, containing_block),
      ),
      auto_inset: values.inset.map(|inset| matches!(inset, Inset::Auto)),
      sensitive: Size::new(false, false),
    }
  }
}

pub(super) struct Placed {
  pub(super) layout: Layout,
  pub(super) imcb: Rect<f32>,
  pub(super) margin_box: Rect<f32>,
  pub(super) negative_corrected: bool,
}

impl Placed {
  #[inline]
  pub(super) fn fits(&self) -> bool {
    !self.negative_corrected && self.imcb.contains_rect(&self.margin_box, 1.0 / 64.0)
  }
}

#[allow(
  clippy::too_many_arguments,
  reason = "the model's inputs; bundling them would only rename them"
)]
#[allow(
  clippy::too_many_lines,
  reason = "the four steps of the model in their order"
)]
#[inline]
fn place_absolute<T, StaticPosition>(
  tree: &T,
  state: &mut T::State,
  node: T::NodeId,
  style: &impl CoreStyle,
  values: &GeometryValues<'_>,
  placement: &AbsolutePlacement,
  containing_block: &AbsoluteContainingBlock,
  static_position: &StaticPosition,
  goal: LayoutGoal,
) -> Placed
where
  T: LayoutTree,
  StaticPosition: Fn(Size<f32>, Edges<f32>) -> Point<f32>,
{
  let area = placement.area;
  let containing = area.size;
  let parent_size = Size::new(Some(containing.width), Some(containing.height));
  let resolved_style = resolve_absolute_style(style, values, parent_size);
  let ResolvedAbsoluteStyle {
    insets,
    optional_margin,
    padding,
    border,
    preferred_available,
    direction,
    ..
  } = resolved_style;

  let fixed_margin = auto_edges_to_zero(optional_margin);
  let inset_modified_size = Size::new(
    (containing.width - insets.left.unwrap_or(0.0) - insets.right.unwrap_or(0.0)).max(0.0),
    (containing.height - insets.top.unwrap_or(0.0) - insets.bottom.unwrap_or(0.0)).max(0.0),
  );

  let mut known_dimensions = absolute_known_dimensions(
    &resolved_style,
    inset_modified_size,
    fixed_margin,
    Size::new(
      placement.align.width.stretches(),
      placement.align.height.stretches(),
    ),
  );
  let available_space = Size::new(
    preferred_available
      .width
      .unwrap_or(AvailableSpace::Definite(inset_modified_size.width)),
    preferred_available
      .height
      .unwrap_or(AvailableSpace::Definite(inset_modified_size.height)),
  );
  let goal = settle_anchored_axes(
    tree,
    state,
    node,
    style,
    values,
    placement.sensitive,
    AbsoluteSpace {
      parent_size,
      inset_modified_size,
      fixed_margin,
    },
    &mut known_dimensions,
    goal,
  );
  let child_input = LayoutInput::new(goal, known_dimensions, parent_size, available_space);
  let output = tree.compute_layout(state, node, child_input);

  let margin = resolve_absolute_margins(
    optional_margin,
    insets,
    inset_modified_size,
    output.size,
    containing_block.rtl,
  );
  let static_position = static_position(output.size, margin);
  debug_assert!(
    static_position.x.is_finite() && static_position.y.is_finite(),
    "static positions must be finite"
  );
  let static_position = Point::new(
    static_position.x - area.origin.x,
    static_position.y - area.origin.y,
  );
  let self_rtl = direction == direction::T::Rtl;
  let horizontal_imcb = inset_modified_axis(
    containing.width,
    (insets.left, insets.right),
    weaker_is_start(
      (placement.auto_inset.left, placement.auto_inset.right),
      containing_block.rtl,
    ),
    static_position.x,
  );
  let vertical_imcb = inset_modified_axis(
    containing.height,
    (insets.top, insets.bottom),
    weaker_is_start(
      (placement.auto_inset.top, placement.auto_inset.bottom),
      false,
    ),
    static_position.y,
  );
  let original = placement.original;
  let aligned = |alignment: AxisAlignment,
                 start_margin: Option<f32>,
                 end_margin: Option<f32>,
                 imcb: InsetModifiedAxis,
                 limit: (f32, f32),
                 horizontal: bool| {
    (!alignment.is_normal() && start_margin.is_some() && end_margin.is_some()).then_some(
      AlignedAxis {
        imcb_start: imcb.start,
        imcb_size: imcb.size,
        alignment,
        limit,
        containing_rtl: horizontal && containing_block.rtl,
        self_rtl: horizontal && self_rtl,
        horizontal,
      },
    )
  };
  let location = Point::new(
    absolute_axis_location(AbsoluteAxis {
      containing_size: containing.width,
      box_size: output.size.width,
      start_inset: insets.left,
      end_inset: insets.right,
      start_margin: margin.left,
      end_margin: margin.right,
      static_position: static_position.x,
      prefer_end: containing_block.rtl,
      aligned: aligned(
        placement.align.width,
        optional_margin.left,
        optional_margin.right,
        horizontal_imcb,
        (
          original.origin.x - area.origin.x,
          original.origin.x + original.size.width - area.origin.x,
        ),
        true,
      ),
    }),
    absolute_axis_location(AbsoluteAxis {
      containing_size: containing.height,
      box_size: output.size.height,
      start_inset: insets.top,
      end_inset: insets.bottom,
      start_margin: margin.top,
      end_margin: margin.bottom,
      static_position: static_position.y,
      prefer_end: false,
      aligned: aligned(
        placement.align.height,
        optional_margin.top,
        optional_margin.bottom,
        vertical_imcb,
        (
          original.origin.y - area.origin.y,
          original.origin.y + original.size.height - area.origin.y,
        ),
        false,
      ),
    }),
  );

  let mut layout = Layout::with_order(0);
  layout.location = Point::new(area.origin.x + location.x, area.origin.y + location.y);
  layout.size = output.size;
  layout.content_size = output.content_size;
  layout.border = border;
  layout.padding = padding;
  layout.margin = margin;
  Placed {
    imcb: Rect::new(
      Point::new(
        area.origin.x + horizontal_imcb.start,
        area.origin.y + vertical_imcb.start,
      ),
      Size::new(horizontal_imcb.size, vertical_imcb.size),
    ),
    margin_box: Rect::new(
      Point::new(
        layout.location.x - margin.left,
        layout.location.y - margin.top,
      ),
      Size::new(
        output.size.width + margin.horizontal_sum(),
        output.size.height + margin.vertical_sum(),
      ),
    ),
    negative_corrected: horizontal_imcb.negative_corrected || vertical_imcb.negative_corrected,
    layout,
  }
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct InsetModifiedAxis {
  start: f32,
  size: f32,
  negative_corrected: bool,
}

#[inline]
fn weaker_is_start(auto_insets: (bool, bool), rtl: bool) -> bool {
  match auto_insets {
    (true, false) => true,
    (false, true) => false,
    _ => rtl,
  }
}

#[inline]
fn inset_modified_axis(
  containing: f32,
  (start, end): (Option<f32>, Option<f32>),
  weaker_is_start: bool,
  static_position: f32,
) -> InsetModifiedAxis {
  let (start, end) = match (start, end) {
    (None, None) => (static_position, 0.0),
    (start, end) => (start.unwrap_or(0.0), end.unwrap_or(0.0)),
  };
  let size = containing - start - end;
  if size >= 0.0 {
    InsetModifiedAxis {
      start,
      size,
      negative_corrected: false,
    }
  } else {
    InsetModifiedAxis {
      start: if weaker_is_start {
        containing - end
      } else {
        start
      },
      size: 0.0,
      negative_corrected: true,
    }
  }
}

#[derive(Clone, Copy)]
struct ResolvedAbsoluteStyle {
  insets: Edges<Option<f32>>,
  optional_margin: Edges<Option<f32>>,
  padding: Edges<f32>,
  border: Edges<f32>,
  preferred_available: Size<Option<AvailableSpace>>,
  auto_size: Size<bool>,
  min_size: Size<Option<f32>>,
  max_size: Size<Option<f32>>,
  aspect_ratio: Option<f32>,
  direction: direction::T,
  padding_border_size: Size<f32>,
}

fn absolute_known_dimensions(
  style: &ResolvedAbsoluteStyle,
  inset_modified_size: Size<f32>,
  fixed_margin: Edges<f32>,
  stretch_alignment: Size<bool>,
) -> Size<Option<f32>> {
  let horizontal_stretch = style.auto_size.width
    && stretch_alignment.width
    && style.insets.left.is_some()
    && style.insets.right.is_some();
  let ratio_dependent_height =
    style.aspect_ratio.is_some() && horizontal_stretch && style.auto_size.height;
  Size::new(
    horizontal_stretch.then_some(
      clamp(
        inset_modified_size.width - fixed_margin.horizontal_sum(),
        style.min_size.width,
        style.max_size.width,
      )
      .max(style.padding_border_size.width),
    ),
    (style.auto_size.height
      && stretch_alignment.height
      && !ratio_dependent_height
      && style.insets.top.is_some()
      && style.insets.bottom.is_some())
    .then_some(
      clamp(
        inset_modified_size.height - fixed_margin.vertical_sum(),
        style.min_size.height,
        style.max_size.height,
      )
      .max(style.padding_border_size.height),
    ),
  )
}

#[allow(
  clippy::too_many_arguments,
  reason = "one step of absolute_layout, consuming its locals"
)]
fn settle_anchored_axes<T: LayoutTree>(
  tree: &T,
  state: &mut T::State,
  node: T::NodeId,
  style: &impl CoreStyle,
  values: &GeometryValues<'_>,
  sensitive: Size<bool>,
  space: AbsoluteSpace,
  known: &mut Size<Option<f32>>,
  mut goal: LayoutGoal,
) -> LayoutGoal {
  if !sensitive.width && !sensitive.height {
    return goal;
  }
  let parent_size = space.parent_size;
  let aspect_ratio = used_aspect_ratio(style.aspect_ratio());
  let box_sizing = style.box_sizing();
  let box_inset = box_inset_size(
    resolve_padding(style.padding(), parent_size.width),
    resolve_border(&style.border()),
  );
  let preferred = resolve_quantitative_sizes(
    values.size,
    parent_size,
    aspect_ratio,
    box_sizing,
    box_inset,
  );
  let (min, max) = resolve_quantitative_limits(
    values.min_size,
    values.max_size,
    values.size,
    parent_size,
    aspect_ratio,
    box_sizing,
    box_inset,
  );
  let clamp_width = |width| clamp_axis(width, min.width, max.width, box_inset.width);
  let clamp_height = |height| clamp_axis(height, min.height, max.height, box_inset.height);
  if sensitive.width && known.width.is_none() {
    known.width = preferred.width.map(clamp_width);
  }
  if sensitive.height && known.height.is_none() {
    known.height = preferred.height.map(clamp_height);
  }

  let mut measured = Size::new(false, false);
  let content_space = content_available_space(style, values, space);
  if sensitive.width && known.width.is_none() {
    let input = content_measure(
      Size::new(None, known.height),
      parent_size,
      content_space,
      RequestedAxis::Horizontal,
    );
    let width = tree.compute_layout(state, node, input).size.width;
    known.width = Some(clamp_width(width));
    measured.width = true;
  }
  if sensitive.height && known.height.is_none() {
    let width = known.width.unwrap_or_else(|| {
      let input = LayoutInput::measure(
        Size::NONE,
        parent_size,
        Size::new(
          AvailableSpace::Definite(space.inset_modified_size.width),
          AvailableSpace::MaxContent,
        ),
        RequestedAxis::Horizontal,
      );
      tree.compute_layout(state, node, input).size.width
    });
    let input = content_measure(
      Size::new(Some(width), None),
      parent_size,
      content_space,
      RequestedAxis::Vertical,
    );
    let height = tree.compute_layout(state, node, input).size.height;
    known.height = Some(clamp_height(height));
    measured.height = true;
  }
  if let LayoutGoal::Commit {
    content_independent,
  } = &mut goal
  {
    content_independent.width &= !measured.width;
    content_independent.height &= !measured.height;
  }
  goal
}

#[derive(Clone, Copy)]
struct AbsoluteSpace {
  parent_size: Size<Option<f32>>,
  inset_modified_size: Size<f32>,
  fixed_margin: Edges<f32>,
}

fn content_measure(
  known: Size<Option<f32>>,
  parent_size: Size<Option<f32>>,
  available: Size<AvailableSpace>,
  axis: RequestedAxis,
) -> LayoutInput {
  let mut input = LayoutInput::measure(known, parent_size, available, axis);
  input.sizing_mode = SizingMode::IgnoreSizeStyles;
  input
}

fn content_available_space(
  style: &impl CoreStyle,
  values: &GeometryValues<'_>,
  space: AbsoluteSpace,
) -> Size<AvailableSpace> {
  let unresolved = auto_edges_to_zero(resolve_margins(style.margin(), space.parent_size.width));
  let axis =
    |size: &StyleSize, basis: Option<f32>, inset_modified: f32, unresolved: f32, used: f32| {
      match absolute_preferred_available(size, basis)
        .unwrap_or(AvailableSpace::Definite(inset_modified))
      {
        AvailableSpace::Definite(space) => {
          AvailableSpace::Definite((space + unresolved - used).max(0.0))
        }
        intrinsic => intrinsic,
      }
    };
  Size::new(
    axis(
      values.size.width,
      space.parent_size.width,
      space.inset_modified_size.width,
      unresolved.horizontal_sum(),
      space.fixed_margin.horizontal_sum(),
    ),
    axis(
      values.size.height,
      space.parent_size.height,
      space.inset_modified_size.height,
      unresolved.vertical_sum(),
      space.fixed_margin.vertical_sum(),
    ),
  )
}

fn resolve_absolute_style(
  style: &impl CoreStyle,
  values: &GeometryValues<'_>,
  parent_size: Size<Option<f32>>,
) -> ResolvedAbsoluteStyle {
  let padding = resolve_padding(style.padding(), parent_size.width);
  let border = resolve_border(&style.border());
  let padding_border_size = Size::new(
    padding.horizontal_sum() + border.horizontal_sum(),
    padding.vertical_sum() + border.vertical_sum(),
  );
  let style_size = values.size;
  let preferred_available = Size::new(
    absolute_preferred_available(style_size.width, parent_size.width),
    absolute_preferred_available(style_size.height, parent_size.height),
  );
  let resolved_style_size = apply_box_sizing(
    resolve_size(style_size, parent_size),
    style.box_sizing(),
    padding_border_size,
  );
  let min_size = apply_box_sizing(
    resolve_size(values.min_size, parent_size),
    style.box_sizing(),
    padding_border_size,
  );
  let max_size = apply_box_sizing(
    resolve_max_sizes(values.max_size, parent_size),
    style.box_sizing(),
    padding_border_size,
  );

  ResolvedAbsoluteStyle {
    insets: resolve_insets(values.inset, parent_size),
    optional_margin: resolve_margins(values.margin, parent_size.width),
    padding,
    border,
    preferred_available,
    auto_size: Size::new(
      absolute_size_may_stretch(style_size.width) && resolved_style_size.width.is_none(),
      absolute_size_may_stretch(style_size.height) && resolved_style_size.height.is_none(),
    ),
    min_size,
    max_size,
    aspect_ratio: used_aspect_ratio(style.aspect_ratio()),
    direction: style.direction(),
    padding_border_size,
  }
}

#[inline]
fn absolute_size_may_stretch(value: &StyleSize) -> bool {
  !matches!(value, StyleSize::FitContent) && style_size_behaves_auto(value)
}

#[inline]
fn absolute_preferred_available(value: &StyleSize, basis: Option<f32>) -> Option<AvailableSpace> {
  match value {
    StyleSize::MinContent => Some(AvailableSpace::MinContent),
    StyleSize::MaxContent => Some(AvailableSpace::MaxContent),
    StyleSize::FitContentFunction(limit) => resolve_length_percentage(&limit.0, basis)
      .map(|limit| AvailableSpace::Definite(limit.max(0.0))),
    StyleSize::LengthPercentage(_)
    | StyleSize::Auto
    | StyleSize::FitContent
    | StyleSize::Stretch
    | StyleSize::WebkitFillAvailable => None,
    StyleSize::AnchorSizeFunction(_) | StyleSize::AnchorContainingCalcFunction(_) => {
      unresolvable_preferred_available(value, basis)
    }
  }
}

#[cold]
#[inline(never)]
fn unresolvable_preferred_available(
  value: &StyleSize,
  basis: Option<f32>,
) -> Option<AvailableSpace> {
  absolute_preferred_available(&self::anchor::unresolvable_style_size(value), basis)
}

#[doc(hidden)]
pub fn round_layout_subtree_with<T: LayoutTree>(
  tree: &T,
  state: &mut T::State,
  node: T::NodeId,
  scale: f32,
  parent_position: Point<f32>,
  rescale: bool,
  mut pre_node: impl FnMut(&T, &mut T::State, T::NodeId) -> bool,
) {
  debug_assert!(
    scale.is_finite() && scale > 0.0,
    "scale must be positive and finite"
  );
  debug_assert!(
    parent_position.x.is_finite() && parent_position.y.is_finite(),
    "accumulated parent position must be finite"
  );
  round_layout_inner(
    tree,
    state,
    node,
    scale,
    parent_position,
    &mut pre_node,
    true,
    rescale,
  );
}

#[inline]
fn css_round_to_integer(value: f32) -> f32 {
  debug_assert!(value.is_finite(), "CSS pixel coordinates must be finite");
  let lower = value.floor();
  if value - lower < 0.5 {
    lower
  } else {
    lower + 1.0
  }
}

fn resolve_absolute_margins(
  optional: Edges<Option<f32>>,
  insets: Edges<Option<f32>>,
  available: Size<f32>,
  size: Size<f32>,
  containing_rtl: bool,
) -> Edges<f32> {
  let mut margin = auto_edges_to_zero(optional);

  if insets.left.is_some() && insets.right.is_some() {
    let remaining =
      available.width - size.width - optional.left.unwrap_or(0.0) - optional.right.unwrap_or(0.0);
    match (optional.left.is_none(), optional.right.is_none()) {
      (true, true) if remaining < 0.0 && containing_rtl => {
        margin.left = remaining;
      }
      (true, true) if remaining < 0.0 => margin.right = remaining,
      (true, true) => {
        margin.left = remaining / 2.0;
        margin.right = remaining / 2.0;
      }
      (true, false) => margin.left = remaining,
      (false, true) => margin.right = remaining,
      (false, false) => {}
    }
  }

  if insets.top.is_some() && insets.bottom.is_some() {
    let remaining =
      available.height - size.height - optional.top.unwrap_or(0.0) - optional.bottom.unwrap_or(0.0);
    match (optional.top.is_none(), optional.bottom.is_none()) {
      (true, true) => {
        margin.top = remaining / 2.0;
        margin.bottom = remaining / 2.0;
      }
      (true, false) => margin.top = remaining,
      (false, true) => margin.bottom = remaining,
      (false, false) => {}
    }
  }

  margin
}

#[inline]
fn absolute_axis_location(axis: AbsoluteAxis) -> f32 {
  let AbsoluteAxis {
    containing_size,
    box_size,
    start_inset,
    end_inset,
    start_margin,
    end_margin,
    static_position,
    prefer_end,
    aligned,
  } = axis;
  match (start_inset, end_inset, aligned) {
    (None, None, _) => static_position + start_margin,
    (Some(_), Some(_), Some(aligned)) => {
      aligned_margin_box_start(aligned, box_size + start_margin + end_margin) + start_margin
    }
    (Some(_), Some(end), None) if prefer_end => containing_size - end - box_size - end_margin,
    (Some(start), _, _) => start + start_margin,
    (None, Some(end), _) => containing_size - end - box_size - end_margin,
  }
}

#[derive(Clone, Copy)]
struct AbsoluteAxis {
  containing_size: f32,
  box_size: f32,
  start_inset: Option<f32>,
  end_inset: Option<f32>,
  start_margin: f32,
  end_margin: f32,
  static_position: f32,
  prefer_end: bool,
  aligned: Option<AlignedAxis>,
}

#[derive(Debug, Clone, Copy)]
struct AlignedAxis {
  imcb_start: f32,
  imcb_size: f32,
  alignment: AxisAlignment,
  limit: (f32, f32),
  containing_rtl: bool,
  self_rtl: bool,
  horizontal: bool,
}

fn aligned_margin_box_start(axis: AlignedAxis, subject: f32) -> f32 {
  let AlignedAxis {
    imcb_start,
    imcb_size,
    alignment,
    limit,
    containing_rtl,
    self_rtl,
    horizontal,
  } = axis;
  let free = imcb_size - subject;
  let toward = |at_end: bool| imcb_start + if at_end { free } else { 0.0 };
  let desired = match alignment.anchor_center {
    Some(center) => center - subject / 2.0,
    None => match alignment.flags.value() {
      AlignFlags::CENTER => imcb_start + free / 2.0,
      AlignFlags::END | AlignFlags::FLEX_END => toward(!containing_rtl),
      AlignFlags::LEFT if horizontal => toward(false),
      AlignFlags::RIGHT if horizontal => toward(true),
      AlignFlags::SELF_START | AlignFlags::BASELINE => toward(self_rtl),
      AlignFlags::SELF_END | AlignFlags::LAST_BASELINE => toward(!self_rtl),
      _ => toward(containing_rtl),
    },
  };
  if alignment.flags.flags().contains(AlignFlags::UNSAFE) {
    return desired;
  }
  let imcb_end = imcb_start + imcb_size;
  if subject <= imcb_size {
    return clamp(desired, Some(imcb_start), Some(imcb_end - subject));
  }
  let (limit_start, limit_end) = (limit.0.min(imcb_start), limit.1.max(imcb_end));
  if subject <= limit_end - limit_start {
    let within_imcb = clamp(desired, Some(imcb_end - subject), Some(imcb_start));
    return clamp(within_imcb, Some(limit_start), Some(limit_end - subject));
  }
  if containing_rtl {
    limit_end - subject
  } else {
    limit_start
  }
}

fn rounded_layout(
  source: &Layout,
  scale: f32,
  parent_position: Point<f32>,
) -> (Layout, Point<f32>) {
  let position = Point::new(
    parent_position.x + source.location.x,
    parent_position.y + source.location.y,
  );
  let mut snap = |value: f32| {
    #[cfg(test)]
    tests::ROUND_SNAP_CALLS.with(|calls| calls.set(calls.get() + 1));
    css_round_to_integer(value * scale) / scale
  };
  macro_rules! snap_point {
    ($x:expr, $y:expr) => {
      Point::new($x, $y).map(&mut snap)
    };
  }
  let snapped_parent_position = parent_position.map(&mut snap);
  let snapped_position = position.map(&mut snap);
  let snapped_box_end = snap_point!(
    position.x + source.size.width,
    position.y + source.size.height
  );
  let snapped_content_end = snap_point!(
    position.x + source.content_size.width,
    position.y + source.content_size.height
  );
  let snapped_border_start = snap_point!(
    position.x + source.border.left,
    position.y + source.border.top
  );
  let snapped_border_end = snap_point!(
    position.x + source.size.width - source.border.right,
    position.y + source.size.height - source.border.bottom
  );
  let snapped_padding_start = snap_point!(
    position.x + source.border.left + source.padding.left,
    position.y + source.border.top + source.padding.top
  );
  let snapped_padding_end = snap_point!(
    position.x + source.size.width - source.border.right - source.padding.right,
    position.y + source.size.height - source.border.bottom - source.padding.bottom
  );
  let snapped_margin_start = snap_point!(
    position.x - source.margin.left,
    position.y - source.margin.top
  );
  let snapped_margin_end = snap_point!(
    position.x + source.size.width + source.margin.right,
    position.y + source.size.height + source.margin.bottom
  );
  let mut rounded = Layout::with_order(source.order);
  rounded.location = Point::new(
    snapped_position.x - snapped_parent_position.x,
    snapped_position.y - snapped_parent_position.y,
  );
  rounded.size = Size::new(
    snapped_box_end.x - snapped_position.x,
    snapped_box_end.y - snapped_position.y,
  );
  rounded.content_size = Size::new(
    snapped_content_end.x - snapped_position.x,
    snapped_content_end.y - snapped_position.y,
  );
  rounded.border.left = snapped_border_start.x - snapped_position.x;
  rounded.border.right = snapped_box_end.x - snapped_border_end.x;
  rounded.border.top = snapped_border_start.y - snapped_position.y;
  rounded.border.bottom = snapped_box_end.y - snapped_border_end.y;
  rounded.padding.left = snapped_padding_start.x - snapped_border_start.x;
  rounded.padding.right = snapped_border_end.x - snapped_padding_end.x;
  rounded.padding.top = snapped_padding_start.y - snapped_border_start.y;
  rounded.padding.bottom = snapped_border_end.y - snapped_padding_end.y;
  rounded.margin.left = snapped_position.x - snapped_margin_start.x;
  rounded.margin.right = snapped_margin_end.x - snapped_box_end.x;
  rounded.margin.top = snapped_position.y - snapped_margin_start.y;
  rounded.margin.bottom = snapped_margin_end.y - snapped_box_end.y;

  (rounded, position)
}

fn rounded_containing_block(
  bounds: Edges<f32>,
  scale: f32,
  parent_position: Point<f32>,
) -> Edges<f32> {
  let snap = |value: f32| css_round_to_integer(value * scale) / scale;
  let snapped_parent = parent_position.map(snap);
  Edges {
    left: snap(parent_position.x + bounds.left) - snapped_parent.x,
    right: snap(parent_position.x + bounds.right) - snapped_parent.x,
    top: snap(parent_position.y + bounds.top) - snapped_parent.y,
    bottom: snap(parent_position.y + bounds.bottom) - snapped_parent.y,
  }
}

#[allow(
  clippy::fn_params_excessive_bools,
  clippy::too_many_arguments,
  reason = "the extra parameters are propagation state of one recursion, not an API surface"
)]
fn round_layout_inner<T: LayoutTree>(
  tree: &T,
  state: &mut T::State,
  node: T::NodeId,
  scale: f32,
  parent_position: Point<f32>,
  pre_node: &mut impl FnMut(&T, &mut T::State, T::NodeId) -> bool,
  visit_pre_node: bool,
  ancestor_moved: bool,
) {
  if !ancestor_moved && !tree.layout(state, node).needs_rounding() {
    return;
  }
  let visit_pre_node = visit_pre_node && pre_node(tree, state, node);
  let (rounded, position) =
    rounded_layout(&tree.layout(state, node).unrounded, scale, parent_position);
  if let Some(bounds) = tree.sticky_containing_block(state, node) {
    tree.set_rounded_sticky_containing_block(
      state,
      node,
      rounded_containing_block(bounds, scale, parent_position),
    );
  }
  let slot = tree.layout_mut(state, node);
  let moved = ancestor_moved || slot.box_changed();
  slot.rounded = rounded;
  slot.clear_rounding_marks();
  tree.rounded_layout_committed(state, node);

  for child in tree.children(node) {
    round_layout_inner(
      tree,
      state,
      child,
      scale,
      position,
      pre_node,
      visit_pre_node,
      moved,
    );
  }
}

#[cfg(test)]
#[allow(clippy::float_cmp)]
mod tests {
  use core::cell::Cell;

  use stylo::values::computed::Display;

  use super::*;

  std::thread_local! {
      pub(super) static ROUND_SNAP_CALLS: Cell<usize> = const { Cell::new(0) };
  }

  fn edges<T>(left: T, right: T, top: T, bottom: T) -> Edges<T> {
    Edges {
      left,
      right,
      top,
      bottom,
    }
  }

  macro_rules! assert_cases {
        ($function:ident; $(
            $name:literal: ($($argument:expr),+ $(,)?) => $expected:expr;
        )+) => {
            $(assert_eq!($function($($argument),+), $expected, "{}", $name);)+
        };
    }

  #[derive(Debug)]
  struct RoundingStyle;

  impl CoreStyle for RoundingStyle {
    fn display(&self) -> Display {
      Display::Flex
    }
  }

  struct RoundingTree;

  impl LayoutTree for RoundingTree {
    type NodeId = ();
    type State = crate::layout_engine::tree::LayoutSlot;
    type Style<'tree> = &'static RoundingStyle;
    type ChildIter<'tree> = core::iter::Empty<()>;

    fn children(&self, (): ()) -> Self::ChildIter<'_> {
      core::iter::empty()
    }

    fn style(&self, (): ()) -> Self::Style<'_> {
      &RoundingStyle
    }

    fn layout<'state>(
      &self,
      state: &'state Self::State,
      (): (),
    ) -> &'state crate::layout_engine::tree::LayoutSlot {
      state
    }

    fn layout_mut<'state>(
      &self,
      state: &'state mut Self::State,
      (): (),
    ) -> &'state mut crate::layout_engine::tree::LayoutSlot {
      state
    }

    fn compute_layout(
      &self,
      _state: &mut Self::State,
      (): (),
      _input: LayoutInput,
    ) -> LayoutOutput {
      unreachable!("rounding does not compute box layouts")
    }
  }

  struct BranchTree;

  impl BranchTree {
    const CHILDREN: [&'static [usize]; 5] = [&[1, 3], &[2], &[], &[4], &[]];

    fn box_of(node: usize) -> Layout {
      let mut layout = Layout::with_order(0);
      #[allow(clippy::cast_precision_loss)]
      let index = node as f32;
      layout.location = Point::new(0.0, index * 10.0);
      layout.size = Size::new(50.0, 20.0);
      layout
    }

    fn commit_input() -> LayoutInput {
      LayoutInput::commit(
        Size::new(Some(50.0), Some(20.0)),
        Size::NONE,
        Size::new(
          AvailableSpace::Definite(50.0),
          AvailableSpace::Definite(20.0),
        ),
        Size::new(false, false),
      )
    }
  }

  impl LayoutTree for BranchTree {
    type NodeId = usize;
    type State = Vec<crate::layout_engine::tree::LayoutSlot>;
    type Style<'tree> = &'static RoundingStyle;
    type ChildIter<'tree> = core::iter::Copied<core::slice::Iter<'tree, usize>>;

    fn children(&self, node: usize) -> Self::ChildIter<'_> {
      Self::CHILDREN[node].iter().copied()
    }

    fn style(&self, _node: usize) -> Self::Style<'_> {
      &RoundingStyle
    }

    fn layout<'state>(
      &self,
      state: &'state Self::State,
      node: usize,
    ) -> &'state crate::layout_engine::tree::LayoutSlot {
      &state[node]
    }

    fn layout_mut<'state>(
      &self,
      state: &'state mut Self::State,
      node: usize,
    ) -> &'state mut crate::layout_engine::tree::LayoutSlot {
      &mut state[node]
    }

    fn compute_layout(
      &self,
      state: &mut Self::State,
      node: usize,
      input: LayoutInput,
    ) -> LayoutOutput {
      compute_cached_layout(self, state, node, input, |tree, state, node, _input| {
        for child in tree.children(node) {
          tree.compute_layout(state, child, Self::commit_input());
          tree.set_unrounded_layout(state, child, Self::box_of(child));
        }
        LayoutOutput::new(Size::new(50.0, 20.0), Size::new(50.0, 20.0))
      })
    }
  }

  fn run_branch_pass(tree: &BranchTree, state: &mut Vec<crate::layout_engine::tree::LayoutSlot>) {
    tree.compute_layout(state, 0, BranchTree::commit_input());
    tree.set_unrounded_layout(state, 0, BranchTree::box_of(0));
  }

  fn round_branches(
    tree: &BranchTree,
    state: &mut Vec<crate::layout_engine::tree::LayoutSlot>,
  ) -> Vec<usize> {
    let mut visited = Vec::new();
    round_layout_subtree_with(tree, state, 0, 1.0, Point::ZERO, false, |_, _, node| {
      visited.push(node);
      true
    });
    visited
  }

  #[test]
  fn the_rounding_tail_visits_only_the_dirty_spine_and_what_moved() {
    let tree = BranchTree;
    let mut state = (0..5)
      .map(|_| crate::layout_engine::tree::LayoutSlot::default())
      .collect();

    run_branch_pass(&tree, &mut state);
    assert_eq!(
      round_branches(&tree, &mut state),
      vec![0, 1, 2, 3, 4],
      "the first pass writes every box, so the tail owes every node",
    );

    run_branch_pass(&tree, &mut state);
    assert!(
      round_branches(&tree, &mut state).is_empty(),
      "a pass that rewrote nothing leaves the tail nothing to do",
    );

    for node in [2, 1, 0] {
      tree.clear_layout_cache(&mut state, node);
    }
    run_branch_pass(&tree, &mut state);
    assert_eq!(
      round_branches(&tree, &mut state),
      vec![0, 1, 2],
      "only the recomputed spine is walked; the untouched branch is skipped",
    );

    let mut moved = BranchTree::box_of(3);
    moved.location.y += 4.0;
    tree.layout_mut(&mut state, 0).mark_subtree_dirty();
    tree.set_unrounded_layout(&mut state, 3, moved);
    assert_eq!(
      round_branches(&tree, &mut state),
      vec![0, 3, 4],
      "the moved child pulls its subtree in; its unmoved sibling stays out",
    );
  }

  #[test]
  fn the_anchor_seam_defaults_mean_no_anchors() {
    use crate::layout_engine::tree::{AnchorOutcome, AnchorSpec};
    let tree = BranchTree;
    let mut state: Vec<crate::layout_engine::tree::LayoutSlot> = (0..5)
      .map(|_| crate::layout_engine::tree::LayoutSlot::default())
      .collect();
    let name = crate::layout_engine::style::TreeScoped::with_default_level(
      crate::layout_engine::style::DashedIdent(stylo::Atom::from("--a")),
    );
    assert_eq!(tree.anchor_rect(&state, 1, 0, AnchorSpec::Default), None);
    assert_eq!(
      tree.anchor_rect(&state, 1, 0, AnchorSpec::Named(&name)),
      None
    );
    assert!(!tree.anchor_scrolls_with_default(
      &state,
      1,
      0,
      &name,
      crate::layout_engine::style::PhysicalAxis::Vertical,
    ));
    assert_eq!(tree.position_option_count(1), 0);
    assert!(core::ptr::eq(
      tree.position_option_style(1, 0),
      tree.style(1)
    ));
    tree.set_anchor_outcome(
      &mut state,
      1,
      AnchorOutcome {
        chosen: 0,
        overflows: false,
        default_anchor_missing: false,
        compensates: Size::new(false, false),
        carried_edges: Edges::default(),
        imcb: Rect::new(Point::ZERO, Size::ZERO),
        margin_box: Rect::new(Point::ZERO, Size::ZERO),
      },
    );
    assert!(tree.hoisted_children(&state, 0).is_empty());
    assert_eq!(tree.hoisted_parent_offset(&state, 0, 1), Point::ZERO);
    let mut hoisted = Layout::with_order(0);
    hoisted.size = Size::new(3.0, 4.0);
    tree.set_hoisted_layout(&mut state, 0, 1, hoisted);
    assert_eq!(state[1].unrounded.size, Size::new(3.0, 4.0));
    compute_hoisted_children(&tree, &mut state, 0, Size::ZERO, Edges::ZERO, false);
  }

  #[test]
  fn hiding_an_already_hidden_subtree_costs_nothing() {
    let tree = BranchTree;
    let mut state: Vec<crate::layout_engine::tree::LayoutSlot> = (0..5)
      .map(|_| crate::layout_engine::tree::LayoutSlot::default())
      .collect();
    run_branch_pass(&tree, &mut state);
    let _ = round_branches(&tree, &mut state);

    tree.layout_mut(&mut state, 0).mark_subtree_dirty();
    hide_subtree(&tree, &mut state, 1);
    assert_eq!(
      round_branches(&tree, &mut state),
      vec![0, 1, 2],
      "hiding zeroes the subtree's boxes, which the tail has to pick up",
    );

    tree.layout_mut(&mut state, 0).mark_subtree_dirty();
    hide_subtree(&tree, &mut state, 1);
    assert_eq!(
      round_branches(&tree, &mut state),
      vec![0],
      "hiding an already-hidden subtree writes nothing the tail must chase",
    );

    tree.set_unrounded_layout(&mut state, 1, BranchTree::box_of(1));
    assert!(!tree.layout(&state, 1).is_hidden());
  }

  #[test]
  fn a_hidden_box_given_the_layout_it_had_is_a_changed_box() {
    let tree = BranchTree;
    let mut state: Vec<crate::layout_engine::tree::LayoutSlot> = (0..5)
      .map(|_| crate::layout_engine::tree::LayoutSlot::default())
      .collect();
    hide_subtree(&tree, &mut state, 1);
    tree.layout_mut(&mut state, 1).clear_rounding_marks();
    assert!(!tree.layout(&state, 1).box_changed());

    let same = tree.layout(&state, 1).unrounded.clone();
    tree.set_unrounded_layout(&mut state, 1, same.clone());
    assert!(tree.layout(&state, 1).box_changed());

    tree.layout_mut(&mut state, 1).clear_rounding_marks();
    tree.set_unrounded_layout(&mut state, 1, same);
    assert!(!tree.layout(&state, 1).box_changed());
  }

  #[test]
  fn rounding_reuses_twenty_unique_snaps_without_changing_bits() {
    let unrounded = Layout {
      order: 17,
      location: Point::new(0.37, -0.42),
      size: Size::new(20.18, 13.73),
      content_size: Size::new(24.91, 15.09),
      border: edges(1.13, 2.27, 0.77, 1.91),
      padding: edges(3.08, 0.66, 2.42, 1.36),
      margin: edges(4.17, -0.83, 1.27, 3.44),
    };
    let scale = 1.25;
    let parent_position = Point::new(-7.31, 5.19);
    let expected = Layout {
      order: 17,
      location: Point::ZERO,
      size: Size::new(20.8, 13.599_999),
      content_size: Size::new(24.8, 15.2),
      border: edges(1.599_999_9, 2.400_000_6, 0.799_999_7, 1.600_000_4),
      padding: edges(3.199_999_8, 0.800_000_2, 2.4, 1.599_999_4),
      margin: edges(4.0, -0.800_000_2, 1.600_000_1, 3.200_000_8),
    };
    let tree = RoundingTree;
    let mut state = crate::layout_engine::tree::LayoutSlot::default();
    state.unrounded = unrounded;

    ROUND_SNAP_CALLS.set(0);
    round_layout_subtree_with(
      &tree,
      &mut state,
      (),
      scale,
      parent_position,
      true,
      |_, _, ()| false,
    );
    let actual = &state.rounded;

    assert_eq!(ROUND_SNAP_CALLS.get(), 20);
    assert_eq!(actual.order, expected.order);
    macro_rules! assert_field_bits {
            ($($field:ident),+ $(,)?) => {
                $(assert_eq!(
                    actual.$field.map(f32::to_bits),
                    expected.$field.map(f32::to_bits),
                    stringify!($field),
                );)+
            };
        }
    assert_field_bits!(location, size, content_size, border, padding, margin);
  }

  #[test]
  fn grid_containing_block_edges_snap_in_the_box_parents_coordinates() {
    assert_eq!(
      rounded_containing_block(edges(1.1, 21.4, 2.1, 17.7), 2.0, Point::new(0.2, 0.3)),
      edges(1.5, 21.5, 2.0, 17.5)
    );
  }

  #[test]
  fn root_auto_margins_cover_indefinite_fixed_single_and_double_auto_cases() {
    let fixed = edges(Some(3.0), Some(7.0), Some(2.0), Some(4.0));
    let expected_fixed = edges(3.0, 7.0, 2.0, 4.0);
    let definite = AvailableSpace::Definite(100.0);
    assert_cases! { resolve_root_margins;
        "fixed indefinite":
            (fixed, Edges::uniform(false), AvailableSpace::MaxContent, 40.0) => expected_fixed;
        "fixed definite":
            (fixed, Edges::uniform(false), definite, 40.0) => expected_fixed;
        "both horizontal auto":
            (Edges::uniform(None), edges(true, true, false, false), definite, 40.0)
            => edges(30.0, 30.0, 0.0, 0.0);
        "right auto":
            (edges(Some(5.0), None, None, None), edges(false, true, false, false),
             definite, 40.0) => edges(5.0, 55.0, 0.0, 0.0);
    }
  }

  #[derive(Debug)]
  struct HostPlacedStyle {
    margin: Edges<stylo::values::computed::Margin>,
    padding: Edges<stylo::values::computed::NonNegativeLengthPercentage>,
    border: Edges<stylo::values::computed::BorderSideWidth>,
  }

  impl CoreStyle for HostPlacedStyle {
    fn display(&self) -> Display {
      Display::Flex
    }

    fn margin(&self) -> Edges<&stylo::values::computed::Margin> {
      self.margin.as_ref()
    }

    fn padding(&self) -> Edges<&stylo::values::computed::NonNegativeLengthPercentage> {
      self.padding.as_ref()
    }

    fn border(&self) -> Edges<stylo::values::computed::BorderSideWidth> {
      self.border.clone()
    }
  }

  #[test]
  fn host_placement_accessors_resolve_margins_padding_and_border() {
    use stylo::Zero;
    use stylo::values::computed::{
      Au, BorderSideWidth, Length, LengthPercentage, Margin, NonNegativeLengthPercentage,
      Percentage,
    };
    use stylo::values::generics::NonNegative;

    let px = |value: f32| LengthPercentage::new_length(Length::new(value));
    let style = HostPlacedStyle {
      margin: edges(
        Margin::LengthPercentage(px(10.0)),
        Margin::Auto,
        Margin::LengthPercentage(px(-4.0)),
        Margin::LengthPercentage(LengthPercentage::new_percent(Percentage(0.5))),
      ),
      padding: edges(
        NonNegative(px(6.0)),
        NonNegativeLengthPercentage::zero(),
        NonNegative(LengthPercentage::new_percent(Percentage(0.25))),
        NonNegativeLengthPercentage::zero(),
      ),
      border: edges(
        BorderSideWidth(Au::from_f32_px(4.0)),
        BorderSideWidth(Au::from_f32_px(1.0)),
        BorderSideWidth(Au::from_f32_px(2.0)),
        BorderSideWidth(Au::from_f32_px(3.0)),
      ),
    };

    assert_eq!(
      used_margins(&style, Some(40.0)),
      edges(10.0, 0.0, -4.0, 20.0),
      "auto is zero for a box placed against a line, a negative margin \
             survives, and every edge resolves against the inline basis",
    );
    assert_eq!(
      used_padding(&style, Some(40.0)),
      edges(6.0, 0.0, 10.0, 0.0),
      "a vertical padding percentage resolves against the width too",
    );
    assert_eq!(used_border(&style), edges(4.0, 1.0, 2.0, 3.0));
  }

  fn absolute_style() -> ResolvedAbsoluteStyle {
    ResolvedAbsoluteStyle {
      insets: Edges::uniform(Some(0.0)),
      optional_margin: Edges::uniform(None),
      padding: Edges::ZERO,
      border: Edges::ZERO,
      preferred_available: Size::new(None, None),
      auto_size: Size::new(true, true),
      min_size: Size::new(Some(20.0), Some(10.0)),
      max_size: Size::new(Some(90.0), Some(60.0)),
      aspect_ratio: None,
      direction: direction::T::Ltr,
      padding_border_size: Size::new(8.0, 6.0),
    }
  }

  #[test]
  fn absolute_known_dimensions_clamp_stretch_and_defer_ratio_height() {
    let style = absolute_style();
    let mut ratio = style;
    ratio.aspect_ratio = Some(2.0);
    let mut vertical_only = style;
    vertical_only.auto_size.width = false;
    let stretch = Size::new(true, true);
    assert_cases! { absolute_known_dimensions;
        "stretch clamp":
            (&style, Size::new(100.0, 80.0), Edges::uniform(5.0), stretch)
            => Size::new(Some(90.0), Some(60.0));
        "ratio defers height":
            (&ratio, Size::new(100.0, 80.0), Edges::uniform(5.0), stretch)
            => Size::new(Some(90.0), None);
        "vertical only clamps minimum":
            (&vertical_only, Size::new(100.0, 30.0), Edges::uniform(20.0), stretch)
            => Size::new(None, Some(10.0));
        "aligned axes fit their content":
            (&style, Size::new(100.0, 80.0), Edges::uniform(5.0), Size::new(false, true))
            => Size::new(None, Some(60.0));
    }
  }

  #[test]
  fn absolute_auto_margins_cover_positive_negative_and_one_sided_equations() {
    let insets = Edges::uniform(Some(0.0));
    let all_auto = Edges::uniform(None);
    let normal = Size::new(100.0, 80.0);
    let overflow = Size::new(40.0, 80.0);
    let box_size = Size::new(60.0, 40.0);
    assert_cases! { resolve_absolute_margins;
        "centered":
            (all_auto, insets, normal, box_size, false) => Edges::uniform(20.0);
        "ltr overflow":
            (all_auto, insets, overflow, box_size, false)
            => edges(0.0, -20.0, 20.0, 20.0);
        "rtl overflow":
            (all_auto, insets, overflow, box_size, true)
            => edges(-20.0, 0.0, 20.0, 20.0);
        "start edges auto":
            (edges(None, Some(3.0), None, Some(4.0)), insets, normal, box_size, false)
            => edges(37.0, 3.0, 36.0, 4.0);
        "end edges auto":
            (edges(Some(2.0), None, Some(5.0), None), insets, normal, box_size, false)
            => edges(2.0, 38.0, 5.0, 35.0);
    }
  }

  #[test]
  fn absolute_axis_location_covers_static_start_end_and_rtl_preference() {
    let base = AbsoluteAxis {
      containing_size: 100.0,
      box_size: 20.0,
      start_inset: None,
      end_inset: None,
      start_margin: 3.0,
      end_margin: 4.0,
      static_position: 11.0,
      prefer_end: false,
      aligned: None,
    };
    let mut start = base;
    start.start_inset = Some(7.0);
    let mut end = base;
    end.end_inset = Some(9.0);
    let mut prefer_end = start;
    prefer_end.end_inset = Some(9.0);
    prefer_end.prefer_end = true;
    assert_cases! { absolute_axis_location;
        "static position": (base) => 14.0;
        "start inset": (start) => 10.0;
        "end inset": (end) => 67.0;
        "prefer end with both insets": (prefer_end) => 67.0;
    }
  }

  fn start_aligned_axis(imcb_start: f32, imcb_size: f32, limit: (f32, f32)) -> AlignedAxis {
    AlignedAxis {
      imcb_start,
      imcb_size,
      alignment: AxisAlignment::of(AlignFlags::START),
      limit,
      containing_rtl: false,
      self_rtl: false,
      horizontal: true,
    }
  }

  #[test]
  fn a_fitting_subject_survives_bounds_inverted_by_rounding() {
    let (imcb_start, imcb_size, subject) = (0.1_f32, 100.0, 100.0);
    assert!(imcb_start + imcb_size - subject < imcb_start);
    let axis = start_aligned_axis(imcb_start, imcb_size, (imcb_start, imcb_start + imcb_size));
    assert_eq!(aligned_margin_box_start(axis, subject), imcb_start);
  }

  #[test]
  fn an_overflowing_subject_survives_inverted_imcb_bounds() {
    let (imcb_start, imcb_size, subject) = (1.999_999_9_f32, 0.01, 0.010_000_001);
    assert!(subject > imcb_size);
    assert!(imcb_start + imcb_size - subject > imcb_start);
    let axis = start_aligned_axis(imcb_start, imcb_size, (0.0, 10.0));
    assert_eq!(
      aligned_margin_box_start(axis, subject),
      imcb_start + imcb_size - subject
    );
  }

  #[test]
  fn an_overflowing_subject_survives_inverted_limit_bounds() {
    let (limit_start, limit_end, subject) = (1986.4_f32, 8127.4, 6141.0);
    assert!(subject <= limit_end - limit_start);
    assert!(limit_end - subject < limit_start);
    let axis = start_aligned_axis(limit_start, 690.42, (limit_start, limit_end));
    assert_eq!(aligned_margin_box_start(axis, subject), limit_start);
  }

  struct HoistedMockStyle;
  impl CoreStyle for HoistedMockStyle {
    fn position(&self) -> crate::layout_engine::style::PositionProperty {
      crate::layout_engine::style::PositionProperty::Fixed
    }
  }

  struct HoistedMockState {
    slots: Vec<crate::layout_engine::tree::LayoutSlot>,
    hoisted: Vec<crate::layout_engine::tree::HoistedChild<usize>>,
    revision: u64,
    spawn_nested: Option<(
      usize,
      usize,
      crate::layout_engine::tree::HoistedChild<usize>,
    )>,
  }

  struct HoistedMockTree {
    hoisted_calls: core::cell::Cell<usize>,
    laid_out_order: core::cell::RefCell<Vec<usize>>,
  }

  impl HoistedMockTree {
    fn new() -> Self {
      Self {
        hoisted_calls: core::cell::Cell::new(0),
        laid_out_order: core::cell::RefCell::new(Vec::new()),
      }
    }
  }

  impl LayoutTree for HoistedMockTree {
    type NodeId = usize;
    type State = HoistedMockState;
    type Style<'tree> = &'static HoistedMockStyle;
    type ChildIter<'tree> = core::iter::Empty<usize>;

    fn children(&self, _node: usize) -> Self::ChildIter<'_> {
      core::iter::empty()
    }

    fn style(&self, _node: usize) -> Self::Style<'_> {
      &HoistedMockStyle
    }

    fn layout<'state>(
      &self,
      state: &'state Self::State,
      node: usize,
    ) -> &'state crate::layout_engine::tree::LayoutSlot {
      &state.slots[node]
    }

    fn layout_mut<'state>(
      &self,
      state: &'state mut Self::State,
      node: usize,
    ) -> &'state mut crate::layout_engine::tree::LayoutSlot {
      &mut state.slots[node]
    }

    fn has_hoisted_children(&self, state: &Self::State, node: usize) -> bool {
      node == 0 && !state.hoisted.is_empty()
    }

    fn hoisted_children(
      &self,
      state: &Self::State,
      node: usize,
    ) -> smallvec::SmallVec<[crate::layout_engine::tree::HoistedChild<usize>; 2]> {
      self.hoisted_calls.set(self.hoisted_calls.get() + 1);
      if node == 0 {
        state.hoisted.iter().copied().collect()
      } else {
        smallvec::SmallVec::new()
      }
    }

    fn hoisted_revision(&self, state: &Self::State, _node: usize) -> u64 {
      state.revision
    }

    fn set_hoisted_layout(
      &self,
      state: &mut Self::State,
      _containing_block: usize,
      node: usize,
      layout: Layout,
    ) {
      self.laid_out_order.borrow_mut().push(node);
      state.slots[node].set_unrounded(layout);
      if let Some((trigger, insert_at, nested)) = state.spawn_nested
        && node == trigger
      {
        state.spawn_nested = None;
        state.hoisted.insert(insert_at, nested);
        state.revision += 1;
      }
    }

    fn compute_layout(
      &self,
      _state: &mut Self::State,
      _node: usize,
      _input: LayoutInput,
    ) -> LayoutOutput {
      LayoutOutput::new(Size::new(12.0, 8.0), Size::new(12.0, 8.0))
    }
  }

  #[test]
  fn hoisted_pass_hoists_collection_out_of_loop_and_handles_revision_updates() {
    let tree = HoistedMockTree::new();
    let mut state = HoistedMockState {
      slots: (0..6)
        .map(|_| crate::layout_engine::tree::LayoutSlot::default())
        .collect(),
      hoisted: vec![
        crate::layout_engine::tree::HoistedChild { node: 1, via: 1 },
        crate::layout_engine::tree::HoistedChild { node: 2, via: 1 },
        crate::layout_engine::tree::HoistedChild { node: 3, via: 3 },
        crate::layout_engine::tree::HoistedChild { node: 4, via: 5 },
      ],
      revision: 1,
      spawn_nested: None,
    };
    for (node, slot) in state.slots.iter_mut().enumerate().skip(1).take(4) {
      slot.static_position = Point::new(f32::from(u8::try_from(node).unwrap()) * 5.0, 3.0);
    }
    let mut pass = HoistedPass::new(Size::new(100.0, 100.0), Edges::ZERO, false, None);
    pass.rest(&tree, &mut state, 0);
    assert_eq!(*tree.laid_out_order.borrow(), vec![1, 2, 3, 4]);
    assert_eq!(
      tree.hoisted_calls.get(),
      1,
      "HoistedPass must collect hoisted_children once per lay_out_listed batch"
    );
    for (node, slot) in state.slots.iter().enumerate().skip(1).take(4) {
      assert_eq!(
        slot.unrounded.location,
        Point::new(f32::from(u8::try_from(node).unwrap()) * 5.0, 3.0)
      );
    }

    let tree = HoistedMockTree::new();
    let mut state = HoistedMockState {
      slots: (0..6)
        .map(|_| crate::layout_engine::tree::LayoutSlot::default())
        .collect(),
      hoisted: vec![
        crate::layout_engine::tree::HoistedChild { node: 1, via: 1 },
        crate::layout_engine::tree::HoistedChild { node: 2, via: 3 },
      ],
      revision: 1,
      spawn_nested: Some((
        1,
        1,
        crate::layout_engine::tree::HoistedChild { node: 5, via: 1 },
      )),
    };
    let mut pass = HoistedPass::new(Size::new(100.0, 100.0), Edges::ZERO, false, None);
    pass.rest(&tree, &mut state, 0);
    assert_eq!(*tree.laid_out_order.borrow(), vec![1, 5, 2]);
    assert_eq!(tree.hoisted_calls.get(), 2);
  }

  #[test]
  fn hoisted_pass_processes_nested_child_spawned_by_last_cached_entry() {
    let tree = HoistedMockTree::new();
    let mut state = HoistedMockState {
      slots: (0..6)
        .map(|_| crate::layout_engine::tree::LayoutSlot::default())
        .collect(),
      hoisted: vec![
        crate::layout_engine::tree::HoistedChild { node: 1, via: 1 },
        crate::layout_engine::tree::HoistedChild { node: 2, via: 3 },
      ],
      revision: 1,
      spawn_nested: Some((
        2,
        2,
        crate::layout_engine::tree::HoistedChild { node: 5, via: 4 },
      )),
    };
    let mut pass = HoistedPass::new(Size::new(100.0, 100.0), Edges::ZERO, false, None);
    pass.rest(&tree, &mut state, 0);
    assert_eq!(*tree.laid_out_order.borrow(), vec![1, 2, 5]);
    assert_eq!(tree.hoisted_calls.get(), 2);
  }
}
