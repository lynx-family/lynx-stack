// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! CSS Flexible Box Layout Module Level 1 layout algorithm.
//!
//! Unlike a grid item (css-grid-1 §6.2), a flex item's `normal` cross
//! alignment is `stretch` with no exception for replaced content
//! (css-align-3 §6.2.4), and §9.8 makes that stretched cross size *definite*
//! in a single-line container — so `determine_flex_base_sizes` hands it to the
//! §9.2 measurement, and an item with an intrinsic ratio takes its main size
//! from it.

#![allow(clippy::cast_precision_loss)]

use smallvec::SmallVec;
use stylo::computed_values::{box_sizing, direction, flex_direction, flex_wrap};
use stylo::values::computed::{
  FlexBasis, LengthPercentage, MaxSize, PositionProperty, Size as StyleSize,
};
use stylo::values::specified::align::AlignFlags;

use super::single_axis::{
  BaseReversals, FlowAxes, flow_end, flow_start, flow_to_physical, measure_child, set_flow_end,
  set_flow_start,
};
use super::util::{
  Axis, BaselineSet, ItemGeometry, OrderedItem, PendingLayoutItem, ResolvedContainerBox,
  accumulate_scrollable_overflow, apply_border_box_ratio, apply_box_sizing,
  axis_has_intrinsic_style, axis_sizing_is_stable, clamp, clamp_axis,
  container_content_independence, debug_assert_tree_order, edges_depend_on_inline_basis,
  fit_content_size, is_scroll_container, mirror_ratio_definiteness, normalize_content_alignment,
  normalize_item_alignment_with_last_baseline, own_scrollable_overflow, padding_box_end,
  ratio_project, relative_offset, resolve_container_box, resolve_gap, resolve_gap_axis,
  resolve_insets, resolve_item_geometry, resolve_max_sizes, resolve_size, resolve_style_size,
  sort_and_assign_layout_order, store_committed_child, style_size_behaves_auto,
  style_size_depends_on_basis,
};
use super::{AbsoluteContainingBlock, compute_absolute_layout_in};
use crate::layout_engine::geometry::{Edges, Point, Size};
use crate::layout_engine::style::containment::contained_axes;
use crate::layout_engine::style::{Contain, CoreStyle, FlexboxStyle};
use crate::layout_engine::tree::{
  AvailableSpace, LayoutGoal, LayoutInput, LayoutOutput, LayoutTree, RequestedAxis, SizingMode,
};

type Axes = FlowAxes<BaseReversals>;

#[inline]
const fn direction_is_row(direction: flex_direction::T) -> bool {
  matches!(
    direction,
    flex_direction::T::Row | flex_direction::T::RowReverse
  )
}

#[inline]
const fn direction_is_reverse(direction: flex_direction::T) -> bool {
  matches!(
    direction,
    flex_direction::T::RowReverse | flex_direction::T::ColumnReverse
  )
}

fn flex_axes(
  direction: flex_direction::T,
  wrap: flex_wrap::T,
  inline_direction: direction::T,
) -> Axes {
  let is_row = direction_is_row(direction);
  let main = if is_row {
    Axis::Horizontal
  } else {
    Axis::Vertical
  };
  let rtl = inline_direction == direction::T::Rtl;
  let main_base_reverse = is_row && rtl;
  let main_reverse = main_base_reverse ^ direction_is_reverse(direction);
  let cross_base_reverse = !is_row && rtl;
  let cross_reverse = cross_base_reverse ^ wrap.contains(flex_wrap::T::WRAP_REVERSE);
  FlowAxes {
    main,
    cross: main.other(),
    main_reverse,
    cross_reverse,
    base: BaseReversals {
      main: main_base_reverse,
      cross: cross_base_reverse,
    },
  }
}

#[derive(Debug)]
#[expect(
  clippy::struct_excessive_bools,
  reason = "per-item layout facts the algorithm phases hand each other"
)]
struct FlexItem<N> {
  geometry: ItemGeometry,
  key: OrderedItem<N>,
  direction: direction::T,
  align_self: AlignFlags,
  relative_offset: Point<f32>,
  flex_grow: f32,
  flex_shrink: f32,
  flex_basis: f32,
  flex_basis_definite: bool,
  inner_flex_basis: f32,
  min_content_contribution: f32,
  max_content_contribution: f32,
  min_content_deferred: bool,
  resolved_min_main: f32,
  hypothetical_main: f32,
  target_main: f32,
  hypothetical_cross: f32,
  target_cross: f32,
  baseline: f32,
  measured_baseline: Option<f32>,
  last_baseline: f32,
  measured_last_baseline: Option<f32>,
  frozen: bool,
  violation: f32,
  main_position: f32,
  cross_position: f32,
  main_size_is_definite: bool,
  content_independent: Size<bool>,
  edges_stable: bool,
  cross_values_stable: bool,
}
super::util::impl_item_geometry!(FlexItem);

impl<N> PendingLayoutItem<N> for FlexItem<N> {
  #[inline]
  fn ordered(&self) -> &OrderedItem<N> {
    &self.key
  }

  #[inline]
  fn ordered_mut(&mut self) -> &mut OrderedItem<N> {
    &mut self.key
  }
}

#[derive(Debug, Clone, Copy)]
struct FlexLine {
  start: usize,
  end: usize,
  cross_size: f32,
  cross_position: f32,
}

type FlexLines = SmallVec<[FlexLine; 1]>;

fn alignment_distribution(
  value: AlignFlags,
  free_space: f32,
  count: usize,
  flow_reverse: bool,
  base_reverse: bool,
) -> (f32, f32) {
  if count == 0 {
    return (0.0, 0.0);
  }

  let value = if free_space < 0.0 {
    if value == AlignFlags::SPACE_BETWEEN || value == AlignFlags::STRETCH {
      AlignFlags::FLEX_START
    } else if value == AlignFlags::SPACE_AROUND || value == AlignFlags::SPACE_EVENLY {
      AlignFlags::START
    } else {
      value
    }
  } else {
    value
  };

  if value == AlignFlags::START {
    if flow_reverse == base_reverse {
      (0.0, 0.0)
    } else {
      (free_space, 0.0)
    }
  } else if value == AlignFlags::END {
    if flow_reverse == base_reverse {
      (free_space, 0.0)
    } else {
      (0.0, 0.0)
    }
  } else if value == AlignFlags::FLEX_END {
    (free_space, 0.0)
  } else if value == AlignFlags::CENTER {
    (free_space / 2.0, 0.0)
  } else if value == AlignFlags::SPACE_BETWEEN && count > 1 {
    (0.0, free_space / (count - 1) as f32)
  } else if value == AlignFlags::SPACE_AROUND {
    let between = free_space / count as f32;
    (between / 2.0, between)
  } else if value == AlignFlags::SPACE_EVENLY {
    let between = free_space / (count + 1) as f32;
    (between, between)
  } else {
    (0.0, 0.0)
  }
}

#[inline]
fn item_alignment_offset(
  value: AlignFlags,
  free_space: f32,
  flow_reverse: bool,
  base_reverse: bool,
  self_reverse: bool,
) -> f32 {
  let (start, end) = if flow_reverse == base_reverse {
    (0.0, free_space)
  } else {
    (free_space, 0.0)
  };
  if value == AlignFlags::START {
    start
  } else if value == AlignFlags::END {
    end
  } else if value == AlignFlags::BASELINE || value == AlignFlags::LAST_BASELINE {
    if free_space < 0.0 {
      start
    } else {
      let self_start_is_flow_start = flow_reverse == self_reverse;
      let wants_self_start = value == AlignFlags::BASELINE;
      if wants_self_start == self_start_is_flow_start {
        0.0
      } else {
        free_space
      }
    }
  } else if value == AlignFlags::FLEX_END {
    free_space
  } else if value == AlignFlags::CENTER {
    free_space / 2.0
  } else {
    0.0
  }
}

#[inline]
fn item_reverses_cross_axis(direction: direction::T, axes: Axes) -> bool {
  axes.cross == Axis::Horizontal && direction == direction::T::Rtl
}

#[inline]
fn flex_basis_behaves_auto(value: &FlexBasis) -> bool {
  match value {
    FlexBasis::Content => false,
    FlexBasis::Size(size) => style_size_behaves_auto(size),
  }
}

#[inline]
fn resolve_flex_basis(value: &FlexBasis, basis: Option<f32>) -> Option<f32> {
  match value {
    FlexBasis::Content => None,
    FlexBasis::Size(size) => resolve_style_size(size, basis),
  }
}

fn resolve_item<N, S>(
  style: &S,
  key: OrderedItem<N>,
  container_inner_size: Size<Option<f32>>,
  axes: Axes,
  rtl: bool,
  default_alignment: AlignFlags,
) -> FlexItem<N>
where
  S: FlexboxStyle,
{
  let flex_grow = style.flex_grow().0;
  let flex_shrink = style.flex_shrink().0;
  debug_assert!(
    flex_grow.is_finite() && flex_grow >= 0.0,
    "flex-grow must be finite and non-negative"
  );
  debug_assert!(
    flex_shrink.is_finite() && flex_shrink >= 0.0,
    "flex-shrink must be finite and non-negative"
  );
  let mut geometry = resolve_item_geometry(style, container_inner_size);
  if geometry.aspect_ratio.is_some() {
    let inset = geometry.box_floor();
    let own = |size| apply_box_sizing(size, geometry.box_sizing, inset);
    let preferred = own(resolve_size(style.size(), container_inner_size));
    geometry.min_size = own(resolve_size(style.min_size(), container_inner_size));
    geometry.max_size = own(resolve_max_sizes(style.max_size(), container_inner_size));
    let cross = axes.cross.size(preferred).map(|cross| {
      clamp_axis(
        cross,
        axes.cross.size(geometry.min_size),
        axes.cross.size(geometry.max_size),
        axes.cross.size(inset),
      )
    });
    geometry.preferred_size = if axes.main.size(preferred).is_none() && cross.is_some() {
      apply_border_box_ratio(
        axes.main.pack(None, cross),
        geometry.aspect_ratio,
        geometry.box_sizing,
        inset,
      )
    } else {
      preferred
    };
  }
  let direction = style.direction();
  let relative_offset = if style.position() == PositionProperty::Relative {
    relative_offset(
      resolve_insets(style.inset(), container_inner_size),
      direction,
    )
  } else {
    Point::ZERO
  };
  FlexItem {
    geometry,
    key,
    direction,
    relative_offset,
    align_self: normalize_item_alignment_with_last_baseline(
      style.align_self().0,
      axes.cross == Axis::Horizontal,
      rtl,
    )
    .unwrap_or(default_alignment),
    flex_grow,
    flex_shrink,
    flex_basis: 0.0,
    flex_basis_definite: false,
    inner_flex_basis: 0.0,
    min_content_contribution: 0.0,
    max_content_contribution: 0.0,
    min_content_deferred: false,
    resolved_min_main: 0.0,
    hypothetical_main: 0.0,
    target_main: 0.0,
    hypothetical_cross: 0.0,
    target_cross: 0.0,
    baseline: 0.0,
    measured_baseline: None,
    last_baseline: 0.0,
    measured_last_baseline: None,
    frozen: false,
    violation: 0.0,
    main_position: 0.0,
    cross_position: 0.0,
    main_size_is_definite: false,
    content_independent: Size::new(false, false),
    edges_stable: false,
    cross_values_stable: false,
  }
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
struct MainAxisProbe {
  main: f32,
  used_cross: Option<f32>,
}

struct MainAxisProbes<'tree, 'state, T>
where
  T: LayoutTree,
{
  tree: &'tree T,
  state: &'state mut T::State,
  node: T::NodeId,
  axes: Axes,
  known_dimensions: Size<Option<f32>>,
  definite_dimensions: Size<bool>,
  parent_size: Size<Option<f32>>,
  available_space: Size<AvailableSpace>,
  main_inset: f32,
  cross_inset: f32,
  cross_min: Option<f32>,
  cross_max: Option<f32>,
  aspect_ratio: Option<f32>,
  box_sizing: box_sizing::T,
  values: [MainAxisProbe; 3],
  measured: u8,
}

impl<'tree, 'state, T> MainAxisProbes<'tree, 'state, T>
where
  T: LayoutTree,
{
  fn for_item(
    tree: &'tree T,
    state: &'state mut T::State,
    item: &FlexItem<T::NodeId>,
    axes: Axes,
    container: ContainerInner,
    available_space: Size<AvailableSpace>,
    single_line: bool,
  ) -> Self {
    let container_inner_size = container.size;
    let inset_size = item.box_floor();
    let cross_inset = axes.cross.size(inset_size);
    let cross_min = axes.cross.size(item.min_size);
    let cross_max = axes.cross.size(item.max_size);
    let mut cross_is_stretched = false;
    let cross_preferred = axes
      .cross
      .size(item.preferred_size)
      .map(|cross| clamp_axis(cross, cross_min, cross_max, cross_inset))
      .or_else(|| {
        let stretches = single_line
          && item.align_self == AlignFlags::STRETCH
          && axes.cross.size(item.size_is_auto)
          && !item.margin_auto.flow_start(axes.cross, axes.cross_reverse)
          && !item.margin_auto.flow_end(axes.cross, axes.cross_reverse);
        stretches
          .then(|| axes.cross.size(container_inner_size))
          .flatten()
          .map(|cross| {
            cross_is_stretched = true;
            clamp_axis(
              cross - axes.cross.sum(item.margin),
              axes.cross.size(item.min_size),
              axes.cross.size(item.max_size),
              axes.cross.size(inset_size),
            )
          })
      });
    let mut known = Size::NONE;
    axes.cross.set_size(&mut known, cross_preferred);
    let child_basis = container.child_basis();
    let mut known_is_definite = Size::new(false, false);
    axes.cross.set_size(
      &mut known_is_definite,
      (cross_is_stretched && axes.cross.size(child_basis).is_some())
        || axes.cross.size(item.preferred_definite),
    );

    let mut available_space = available_space;
    if (cross_min.is_some() || cross_max.is_some())
      && let AvailableSpace::Definite(cross) = axes.cross.size(available_space)
    {
      let margin = axes.cross.sum(item.margin);
      axes.cross.set_size(
        &mut available_space,
        AvailableSpace::Definite(clamp(cross - margin, cross_min, cross_max) + margin),
      );
    }
    let contribution_parent_size = axes.main.pack(None, axes.cross.size(child_basis));
    Self {
      tree,
      state,
      node: item.key.node,
      axes,
      known_dimensions: known,
      definite_dimensions: known_is_definite,
      parent_size: contribution_parent_size,
      available_space,
      main_inset: axes.main.size(inset_size),
      cross_inset,
      cross_min,
      cross_max,
      aspect_ratio: item.aspect_ratio,
      box_sizing: item.box_sizing,
      values: [MainAxisProbe::default(); 3],
      measured: 0,
    }
  }
}

impl<T> MainAxisProbes<'_, '_, T>
where
  T: LayoutTree,
{
  #[expect(
    clippy::float_cmp,
    reason = "the clamp returns its input unless a limit applies"
  )]
  fn measure(&mut self, available_main: AvailableSpace) -> MainAxisProbe {
    let axes = self.axes;
    let cross_is_bounded = axes.cross.size(self.known_dimensions).is_none()
      && (self.aspect_ratio.is_some() || self.cross_min.is_some() || self.cross_max.is_some());
    if !cross_is_bounded {
      let size = self.measure_at(self.known_dimensions, available_main, axes.main.requested());
      return MainAxisProbe {
        main: axes.main.size(size),
        used_cross: None,
      };
    }
    let size = self.measure_at(self.known_dimensions, available_main, RequestedAxis::Both);
    let cross = axes.cross.size(size);
    let used_cross = clamp_axis(cross, self.cross_min, self.cross_max, self.cross_inset);
    let keeps_measured_main =
      used_cross == cross || (self.aspect_ratio.is_some() && axes.main == Axis::Horizontal);
    let size = if keeps_measured_main {
      size
    } else {
      let known = axes.main.pack(None, Some(used_cross));
      self.measure_at(known, available_main, axes.main.requested())
    };
    MainAxisProbe {
      main: axes.main.size(size),
      used_cross: Some(used_cross),
    }
  }

  fn measure_at(
    &mut self,
    known_dimensions: Size<Option<f32>>,
    available_main: AvailableSpace,
    requested: RequestedAxis,
  ) -> Size<f32> {
    let available_space = self
      .axes
      .main
      .pack(available_main, self.axes.cross.size(self.available_space));
    measure_child(
      self.tree,
      self.state,
      self.node,
      known_dimensions,
      self.definite_dimensions,
      self.parent_size,
      available_space,
      SizingMode::IgnoreSizeStyles,
      requested,
    )
    .size
  }

  fn main_from_cross(&self, ratio: f32, cross: f32) -> f32 {
    ratio_project(
      cross,
      ratio,
      self.axes.cross == Axis::Horizontal,
      self.box_sizing,
      self.cross_inset,
      self.main_inset,
    )
  }

  fn within_cross_limits(&self, content: f32) -> f32 {
    self.aspect_ratio.map_or(content, |ratio| {
      clamp(
        content,
        self
          .cross_min
          .map(|cross| self.main_from_cross(ratio, cross)),
        self
          .cross_max
          .map(|cross| self.main_from_cross(ratio, cross)),
      )
    })
  }

  fn automatic_main(&self, content: MainAxisProbe) -> f32 {
    match (self.aspect_ratio, content.used_cross) {
      (Some(ratio), Some(cross)) if self.axes.main == Axis::Vertical => {
        self.main_from_cross(ratio, cross)
      }
      _ => self.within_cross_limits(content.main),
    }
  }

  fn probe(&mut self, slot: usize, available_main: AvailableSpace) -> MainAxisProbe {
    #[cfg(debug_assertions)]
    {
      let expected = match slot {
        0 => AvailableSpace::MinContent,
        1 => AvailableSpace::MaxContent,
        2 => self.axes.main.size(self.available_space),
        _ => unreachable!("the main-axis probe cache has exactly three slots"),
      };
      debug_assert_eq!(
        available_main, expected,
        "a main-axis probe slot must not be reused for another constraint"
      );
    }
    let bit = 1_u8 << slot;
    if self.measured & bit != 0 {
      return self.values[slot];
    }
    let value = self.measure(available_main);
    self.values[slot] = value;
    self.measured |= bit;
    value
  }

  fn definite_cross(&self) -> Option<f32> {
    self
      .axes
      .cross
      .size(self.known_dimensions)
      .filter(|_| self.axes.cross.size(self.definite_dimensions))
  }

  fn min_content(&mut self) -> MainAxisProbe {
    self.probe(0, AvailableSpace::MinContent)
  }

  const fn has_min_content(&self) -> bool {
    self.measured & 1 != 0
  }

  fn max_content(&mut self) -> MainAxisProbe {
    self.probe(1, AvailableSpace::MaxContent)
  }

  fn available_content(&mut self) -> MainAxisProbe {
    let available_main = self.axes.main.size(self.available_space);
    if !available_main.is_definite() {
      return self.max_content();
    }
    self.probe(2, available_main)
  }

  fn fit_content(&mut self, limit: &LengthPercentage, percentage_basis: Option<f32>) -> f32 {
    let min_content = self.min_content().main;
    let max_content = self.max_content().main;
    fit_content_size(
      limit,
      Some(min_content),
      Some(max_content),
      percentage_basis,
      self.main_inset,
      self.box_sizing,
    )
  }

  fn resolve_size(&mut self, value: &StyleSize, percentage_basis: Option<f32>) -> Option<f32> {
    match value {
      StyleSize::MinContent => Some(self.min_content().main),
      StyleSize::MaxContent => Some(self.max_content().main),
      StyleSize::FitContentFunction(limit) => Some(self.fit_content(&limit.0, percentage_basis)),
      _ => None,
    }
  }

  fn resolve_max_size(&mut self, value: &MaxSize, percentage_basis: Option<f32>) -> Option<f32> {
    match value {
      MaxSize::MinContent => Some(self.min_content().main),
      MaxSize::MaxContent => Some(self.max_content().main),
      MaxSize::FitContentFunction(limit) => Some(self.fit_content(&limit.0, percentage_basis)),
      _ => None,
    }
  }
}

#[derive(Debug, Clone, Copy)]
struct ContainerInner {
  size: Size<Option<f32>>,
  height_is_definite: bool,
}

impl ContainerInner {
  const fn new(size: Size<Option<f32>>, height_is_definite: bool) -> Self {
    Self {
      size,
      height_is_definite,
    }
  }

  fn child_basis(self) -> Size<Option<f32>> {
    Size::new(
      self.size.width,
      self.size.height.filter(|_| self.height_is_definite),
    )
  }
}

#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
#[expect(
  clippy::too_many_lines,
  reason = "the flex-basis resolution steps read as one sequence"
)]
fn determine_flex_base_sizes<'tree, T>(
  tree: &'tree T,
  state: &mut T::State,
  items: &mut [FlexItem<T::NodeId>],
  axes: Axes,
  container: ContainerInner,
  available_space: Size<AvailableSpace>,
  flex_basis_percentage_basis: Option<f32>,
  container_main_is_definite: bool,
  needs_intrinsic_main_contributions: bool,
  single_line: bool,
  container_independent: Option<Size<bool>>,
) where
  T: LayoutTree + 'tree,
  T::Style<'tree>: FlexboxStyle,
{
  let container_main = axes.main.size(container.size);
  let available_main = axes.main.size(available_space);
  let needs_min_content_contribution = needs_intrinsic_main_contributions
    && match available_main {
      AvailableSpace::MinContent => true,
      AvailableSpace::MaxContent => false,
      AvailableSpace::Definite(_) => axes.main == Axis::Horizontal,
    };
  let needs_max_content_contribution =
    needs_intrinsic_main_contributions && available_main != AvailableSpace::MinContent;

  for item in items {
    let node = item.key.node;
    let style = tree.style(node);
    let raw_size = style.size();
    let raw_min_size = style.min_size();
    let raw_max_size = style.max_size();
    let raw_flex_basis = style.flex_basis();
    let inset_size = item.box_floor();
    let main_floor = axes.main.size(inset_size);
    let mut probes = MainAxisProbes::for_item(
      tree,
      &mut *state,
      item,
      axes,
      container,
      available_space,
      single_line,
    );

    if axes.main.size(item.preferred_size).is_none()
      && let Some(value) = probes.resolve_size(axes.main.size(raw_size), container_main)
    {
      axes.main.set_size(&mut item.preferred_size, Some(value));
    }
    if axes.main.size(item.min_size).is_none()
      && let Some(value) = probes.resolve_size(axes.main.size(raw_min_size), container_main)
    {
      axes.main.set_size(&mut item.min_size, Some(value));
    }
    if axes.main.size(item.max_size).is_none()
      && let Some(value) = probes.resolve_max_size(axes.main.size(raw_max_size), container_main)
    {
      axes.main.set_size(&mut item.max_size, Some(value));
    }

    let ratio_content = item
      .aspect_ratio
      .zip(probes.definite_cross())
      .map(|(ratio, cross)| {
        ratio_project(
          cross,
          ratio,
          axes.cross == Axis::Horizontal,
          item.box_sizing,
          axes.cross.size(inset_size),
          main_floor,
        )
      });

    let flex_basis_is_auto = flex_basis_behaves_auto(raw_flex_basis);
    let resolved_basis =
      resolve_flex_basis(raw_flex_basis, flex_basis_percentage_basis).map(|basis| {
        if item.box_sizing == box_sizing::T::ContentBox {
          basis + main_floor
        } else {
          basis
        }
      });

    let preferred_main = axes.main.size(item.preferred_size);
    let preferred_flex_basis = if flex_basis_is_auto {
      preferred_main
    } else {
      None
    };
    let definite_basis = resolved_basis.or(preferred_flex_basis);
    item.main_size_is_definite = container_main_is_definite || definite_basis.is_some();
    item.flex_basis_definite = definite_basis.is_some();
    item.flex_basis = if let Some(basis) = definite_basis {
      basis
    } else {
      let content_keyword = StyleSize::Auto;
      let content_basis: &StyleSize = match raw_flex_basis {
        FlexBasis::Content => &content_keyword,
        FlexBasis::Size(_) if flex_basis_is_auto => axes.main.size(raw_size),
        FlexBasis::Size(size) => size,
      };
      let unresolved_anchor;
      let content_basis = if matches!(
        content_basis,
        StyleSize::AnchorSizeFunction(_) | StyleSize::AnchorContainingCalcFunction(_)
      ) {
        unresolved_anchor = super::anchor::unresolvable_style_size(content_basis);
        &unresolved_anchor
      } else {
        content_basis
      };
      match content_basis {
        StyleSize::Auto if let Some(transferred) = ratio_content => transferred,
        StyleSize::MinContent => probes.min_content().main,
        StyleSize::MaxContent => probes.max_content().main,
        StyleSize::FitContentFunction(limit) => {
          probes.fit_content(&limit.0, flex_basis_percentage_basis)
        }
        StyleSize::LengthPercentage(lp) if lp.0.to_percentage().is_none() => {
          probes.max_content().main
        }
        StyleSize::Auto | StyleSize::LengthPercentage(_) => {
          let content = if available_main == AvailableSpace::MinContent {
            probes.min_content()
          } else {
            probes.max_content()
          };
          probes.automatic_main(content)
        }
        StyleSize::FitContent | StyleSize::Stretch | StyleSize::WebkitFillAvailable => {
          if available_main == AvailableSpace::MinContent {
            probes.min_content().main
          } else {
            probes.available_content().main
          }
        }
        StyleSize::AnchorSizeFunction(_) | StyleSize::AnchorContainingCalcFunction(_) => {
          unreachable!("substituted with the unresolvable form above")
        }
      }
    };

    item.inner_flex_basis = item.flex_basis - main_floor;

    let explicit_min = axes.main.size(item.min_size).or_else(|| {
      matches!(axes.main.size(raw_min_size), StyleSize::LengthPercentage(_)).then_some(0.0)
    });
    item.resolved_min_main = if let Some(minimum) = explicit_min {
      minimum.max(main_floor)
    } else if item.overflow.x.is_scrollable() || item.overflow.y.is_scrollable() {
      main_floor
    } else {
      let main_is_auto = style_size_behaves_auto(axes.main.size(raw_size));
      let cross_is_auto = style_size_behaves_auto(axes.cross.size(raw_size));
      let specified_suggestion = (!main_is_auto).then_some(preferred_main).flatten();
      let transferred_suggestion = (item.aspect_ratio.is_some() && !cross_is_auto)
        .then_some(preferred_main)
        .flatten();
      let content = probes.min_content().main;
      let mut content_suggestion = probes.within_cross_limits(content);
      if let Some(transferred) = transferred_suggestion {
        content_suggestion = content_suggestion.max(transferred);
      }
      if let Some(specified) = specified_suggestion {
        content_suggestion = content_suggestion.min(specified);
      }
      content_suggestion =
        content_suggestion.min(axes.main.size(item.max_size).unwrap_or(f32::INFINITY));
      content_suggestion.max(main_floor)
    };

    if let Some(container_independent) = container_independent {
      item.edges_stable = container_independent.width
        || !edges_depend_on_inline_basis(&style.margin(), &style.padding());
      let axis_values_stable =
        |axis: Axis| axis_sizing_is_stable(&style, axis, container_independent);
      let flex_basis_stable = axes.main.size(container_independent)
        || match raw_flex_basis {
          FlexBasis::Content => true,
          FlexBasis::Size(size) => !style_size_depends_on_basis(size),
        };
      let mut main_values_stable = axis_values_stable(axes.main) && flex_basis_stable;
      let mut cross_values_stable = axis_values_stable(axes.cross);
      if item.aspect_ratio.is_some() {
        let both = main_values_stable && cross_values_stable;
        main_values_stable = both;
        cross_values_stable = both;
      }
      item.cross_values_stable = cross_values_stable;
      let min_is_content_free = explicit_min.is_some()
        || item.overflow.x.is_scrollable()
        || item.overflow.y.is_scrollable();
      let main_independent = definite_basis.is_some()
        && min_is_content_free
        && !axis_has_intrinsic_style(item, axes.main)
        && main_values_stable
        && item.edges_stable;
      axes
        .main
        .set_size(&mut item.content_independent, main_independent);
    }

    item.hypothetical_main = clamp_axis(
      item.flex_basis,
      Some(item.resolved_min_main),
      axes.main.size(item.max_size),
      main_floor,
    );
    let content_free = (needs_min_content_contribution || needs_max_content_contribution)
      .then(|| content_free_main_contribution(item, axes))
      .flatten();
    let content_free = content_free.or_else(|| {
      ratio_content
        .filter(|_| needs_min_content_contribution || needs_max_content_contribution)
        .map(|transferred| main_contribution(item, axes, transferred))
    });
    item.max_content_contribution = if needs_max_content_contribution {
      content_free.unwrap_or_else(|| {
        let content = probes.max_content();
        main_contribution(item, axes, probes.automatic_main(content))
      })
    } else {
      0.0
    };
    item.min_content_deferred = needs_min_content_contribution
      && content_free.is_none()
      && available_main != AvailableSpace::MinContent
      && !probes.has_min_content();
    item.min_content_contribution = if !needs_min_content_contribution || item.min_content_deferred
    {
      0.0
    } else {
      content_free.unwrap_or_else(|| {
        let content = probes.min_content();
        main_contribution(item, axes, probes.automatic_main(content))
      })
    };
    item.target_main = item.hypothetical_main;
  }
}

#[inline]
fn item_outer_hypothetical_main<N>(item: &FlexItem<N>, axes: Axes) -> f32 {
  item.hypothetical_main + axes.main.sum(item.margin)
}

#[inline]
fn item_outer_target_main<N>(item: &FlexItem<N>, axes: Axes) -> f32 {
  item.target_main + axes.main.sum(item.margin)
}

fn collect_flex_lines<N>(
  items: &[FlexItem<N>],
  wrap: flex_wrap::T,
  available_main: AvailableSpace,
  gap: f32,
  axes: Axes,
) -> FlexLines {
  if wrap == flex_wrap::T::NOWRAP || available_main == AvailableSpace::MaxContent {
    return SmallVec::from_buf([FlexLine {
      start: 0,
      end: items.len(),
      cross_size: 0.0,
      cross_position: 0.0,
    }]);
  }
  if items.is_empty() {
    return SmallVec::new();
  }
  if available_main == AvailableSpace::MinContent {
    return (0..items.len())
      .map(|start| FlexLine {
        start,
        end: start + 1,
        cross_size: 0.0,
        cross_position: 0.0,
      })
      .collect();
  }

  let AvailableSpace::Definite(limit) = available_main else {
    unreachable!("intrinsic available-space variants handled above")
  };
  let mut lines = SmallVec::new();
  let mut start = 0;
  while start < items.len() {
    let mut end = start;
    let mut occupied = 0.0;
    let mut prior_participants = 0;
    while end < items.len() {
      let item_size = item_outer_hypothetical_main(&items[end], axes);
      let candidate_gap = if prior_participants == 0 { 0.0 } else { gap };
      let candidate = occupied + candidate_gap + item_size;
      if prior_participants > 0 && candidate > limit && !(item_size == 0.0 && candidate_gap == 0.0)
      {
        break;
      }
      occupied = candidate;
      prior_participants += 1;
      end += 1;
    }
    lines.push(FlexLine {
      start,
      end,
      cross_size: 0.0,
      cross_position: 0.0,
    });
    start = end;
  }
  lines
}

fn main_contribution<N>(item: &FlexItem<N>, axes: Axes, content: f32) -> f32 {
  let mut value = axes.main.size(item.preferred_size).unwrap_or(content);
  if item.flex_basis_definite && item.flex_grow == 0.0 {
    value = value.min(item.flex_basis);
  }
  if item.flex_basis_definite && item.flex_shrink == 0.0 {
    value = value.max(item.flex_basis);
  }
  clamp_axis(
    value,
    Some(item.resolved_min_main),
    axes.main.size(item.max_size),
    axes.main.size(item.box_floor()),
  ) + axes.main.sum(item.margin)
}

#[expect(
  clippy::float_cmp,
  reason = "the same arithmetic on the same values: only an exact match means constant"
)]
fn content_free_main_contribution<N>(item: &FlexItem<N>, axes: Axes) -> Option<f32> {
  let least = main_contribution(item, axes, 0.0);
  (least == main_contribution(item, axes, f32::INFINITY)).then_some(least)
}

fn resolve_deferred_min_content_contributions<'tree, T>(
  tree: &'tree T,
  state: &mut T::State,
  items: &mut [FlexItem<T::NodeId>],
  axes: Axes,
  container: ContainerInner,
  available_space: Size<AvailableSpace>,
  single_line: bool,
) where
  T: LayoutTree + 'tree,
  T::Style<'tree>: FlexboxStyle,
{
  for item in items.iter_mut().filter(|item| item.min_content_deferred) {
    let mut probes = MainAxisProbes::for_item(
      tree,
      &mut *state,
      item,
      axes,
      container,
      available_space,
      single_line,
    );
    let content = probes.min_content();
    item.min_content_contribution = main_contribution(item, axes, probes.automatic_main(content));
    item.min_content_deferred = false;
  }
}

fn intrinsic_main_size<N>(
  items: &[FlexItem<N>],
  gap: f32,
  single_line: bool,
  maximum: bool,
) -> f32 {
  debug_assert!(
    maximum || items.iter().all(|item| !item.min_content_deferred),
    "a deferred min-content contribution is measured before it is read"
  );
  if !maximum && !single_line {
    return items
      .iter()
      .map(|item| item.min_content_contribution)
      .max_by(f32::total_cmp)
      .unwrap_or(0.0);
  }
  let item_sum = items
    .iter()
    .map(|item| {
      if maximum {
        item.max_content_contribution
      } else {
        item.min_content_contribution
      }
    })
    .sum::<f32>();
  item_sum + gap * items.len().saturating_sub(1) as f32
}

#[allow(clippy::too_many_arguments)]
fn determine_auto_main_size<N>(
  items: &[FlexItem<N>],
  block_lines: Option<&[FlexLine]>,
  axes: Axes,
  gap: f32,
  single_line: bool,
  block_axis: bool,
  available_main: AvailableSpace,
  inset_main: f32,
  min_outer: Option<f32>,
  max_outer: Option<f32>,
) -> f32 {
  let content = match available_main {
    _ if block_axis => {
      let line_main = |line: &[FlexItem<N>]| {
        line
          .iter()
          .map(|item| item_outer_hypothetical_main(item, axes))
          .sum::<f32>()
          + gap * line.len().saturating_sub(1) as f32
      };
      block_lines.map_or_else(
        || line_main(items),
        |lines| {
          lines
            .iter()
            .map(|line| line_main(&items[line.start..line.end]))
            .fold(0.0, f32::max)
        },
      )
    }
    AvailableSpace::MaxContent => intrinsic_main_size(items, gap, single_line, true),
    AvailableSpace::MinContent => intrinsic_main_size(items, gap, single_line, false),
    AvailableSpace::Definite(available) => {
      let max_content = intrinsic_main_size(items, gap, single_line, true);
      if max_content <= available {
        max_content
      } else {
        let min_content = intrinsic_main_size(items, gap, single_line, false);
        max_content.min(min_content.max(available))
      }
    }
  };
  clamp_axis(content + inset_main, min_outer, max_outer, inset_main)
}

#[allow(clippy::too_many_lines)]
fn resolve_flexible_lengths<N>(
  items: &mut [FlexItem<N>],
  line: FlexLine,
  inner_main_size: f32,
  gap: f32,
  axes: Axes,
) {
  let line_items = &mut items[line.start..line.end];
  if line_items.is_empty() {
    return;
  }
  let total_gap = gap * line_items.len().saturating_sub(1) as f32;
  let hypothetical_sum = total_gap
    + line_items
      .iter()
      .map(|item| item_outer_hypothetical_main(item, axes))
      .sum::<f32>();
  let growing = hypothetical_sum < inner_main_size;
  let initial_delta = inner_main_size - hypothetical_sum;

  let mut initial_used_items = 0.0;
  for item in line_items.iter_mut() {
    item.frozen = false;
    item.violation = 0.0;
    item.target_main = item.flex_basis;
    let factor_is_zero = if growing {
      item.flex_grow == 0.0
    } else {
      item.flex_shrink == 0.0
    };
    let clamp_requires_freeze = if growing {
      item.flex_basis > item.hypothetical_main
    } else {
      item.flex_basis < item.hypothetical_main
    };
    if initial_delta.abs() <= f32::EPSILON || factor_is_zero || clamp_requires_freeze {
      item.target_main = item.hypothetical_main;
      item.frozen = true;
    }
    initial_used_items += item.target_main + axes.main.sum(item.margin);
  }
  let initial_free_space = inner_main_size - (total_gap + initial_used_items);

  for _ in 0..=line_items.len() {
    if line_items.iter().all(|item| item.frozen) {
      return;
    }

    let used = total_gap
      + line_items
        .iter()
        .map(|item| {
          let main = if item.frozen {
            item.target_main
          } else {
            item.flex_basis
          };
          main + axes.main.sum(item.margin)
        })
        .sum::<f32>();
    let mut remaining = inner_main_size - used;
    let factor_sum = line_items
      .iter()
      .filter(|item| !item.frozen)
      .map(|item| {
        f64::from(if growing {
          item.flex_grow
        } else {
          item.flex_shrink
        })
      })
      .sum::<f64>();
    if factor_sum < 1.0 {
      #[expect(
        clippy::cast_possible_truncation,
        reason = "a factor sum below one scales a finite free space down"
      )]
      let scaled = initial_free_space * factor_sum as f32;
      if scaled.abs() < remaining.abs() {
        remaining = scaled;
      }
    }

    if growing {
      if factor_sum > 0.0 {
        for item in line_items.iter_mut().filter(|item| !item.frozen) {
          let ratio = f64::from(item.flex_grow) / factor_sum;
          item.target_main = item.flex_basis + share(remaining, ratio);
        }
      }
    } else {
      let scaled_sum = line_items
        .iter()
        .filter(|item| !item.frozen)
        .map(|item| f64::from(item.flex_shrink) * f64::from(item.inner_flex_basis))
        .sum::<f64>();
      if scaled_sum > 0.0 {
        for item in line_items.iter_mut().filter(|item| !item.frozen) {
          let scaled = f64::from(item.flex_shrink) * f64::from(item.inner_flex_basis);
          item.target_main = item.flex_basis + share(remaining, scaled / scaled_sum);
        }
      }
    }

    let mut total_violation = 0.0;
    for item in line_items.iter_mut().filter(|item| !item.frozen) {
      let floor = axes.main.size(item.box_floor());
      let unclamped = item.target_main;
      item.target_main = clamp_axis(
        unclamped,
        Some(item.resolved_min_main),
        axes.main.size(item.max_size),
        floor,
      );
      item.violation = item.target_main - unclamped;
      total_violation += item.violation;
    }

    let mut froze_any = false;
    for item in line_items.iter_mut().filter(|item| !item.frozen) {
      let freeze = if total_violation > f32::EPSILON {
        item.violation > 0.0
      } else if total_violation < -f32::EPSILON {
        item.violation < 0.0
      } else {
        true
      };
      if freeze {
        item.frozen = true;
        froze_any = true;
      }
    }
    if !froze_any {
      for item in line_items.iter_mut() {
        item.frozen = true;
      }
      return;
    }
  }

  debug_assert!(false, "flex freeze loop exceeded the item-count bound");
}

#[inline]
#[expect(
  clippy::cast_possible_truncation,
  reason = "a ratio in [0, 1] of a finite f32 is a finite f32"
)]
fn share(remaining: f32, ratio: f64) -> f32 {
  (f64::from(remaining) * ratio) as f32
}

#[inline]
fn baseline_participation<N>(item: &FlexItem<N>, axes: Axes) -> Option<BaselineSet> {
  let set = BaselineSet::of_alignment(item.align_self)?;
  (axes.main == Axis::Horizontal
    && !item.margin_auto.flow_start(axes.cross, axes.cross_reverse)
    && !item.margin_auto.flow_end(axes.cross, axes.cross_reverse))
  .then_some(set)
}

fn exported_baseline_item<N>(
  items: &[FlexItem<N>],
  lines: &[FlexLine],
  axes: Axes,
  set: BaselineSet,
  baseline_aligned: bool,
) -> Option<(usize, usize, BaselineSet)> {
  let takes_logical_first = |reversed: bool| (set == BaselineSet::First) != reversed;
  let line_index = if takes_logical_first(axes.cross_reverse != axes.base.cross) {
    0
  } else {
    lines.len().checked_sub(1)?
  };
  let line = lines.get(line_index)?;
  let range = line.start..line.end;
  if range.is_empty() {
    return None;
  }
  if axes.main == Axis::Horizontal {
    let in_group = |group: BaselineSet| {
      let joins = |index: &usize| baseline_participation(&items[*index], axes) == Some(group);
      match set {
        BaselineSet::First => range.clone().find(joins),
        BaselineSet::Last => range.clone().rfind(joins),
      }
    };
    if baseline_aligned {
      for group in [set, set.other()] {
        if let Some(index) = in_group(group) {
          return Some((line_index, index, group));
        }
      }
    }
    let index = match set {
      BaselineSet::First => range.start,
      BaselineSet::Last => range.end - 1,
    };
    return Some((line_index, index, set));
  }
  let index = if takes_logical_first(axes.main_reverse != axes.base.main) {
    range.start
  } else {
    range.end - 1
  };
  Some((line_index, index, set))
}

#[allow(clippy::too_many_arguments)]
#[expect(
  clippy::too_many_lines,
  reason = "the hypothetical-cross resolution steps read as one sequence"
)]
fn determine_hypothetical_cross_sizes<T>(
  tree: &T,
  state: &mut T::State,
  items: &mut [FlexItem<T::NodeId>],
  lines: &[FlexLine],
  axes: Axes,
  wrap: flex_wrap::T,
  container: ContainerInner,
  available_space: Size<AvailableSpace>,
  container_independent: Option<Size<bool>>,
  first_baseline_requested: bool,
  last_baseline_requested: bool,
  baseline_aligned: bool,
) where
  T: LayoutTree,
{
  let exported_first = if first_baseline_requested || last_baseline_requested {
    exported_baseline_item(items, lines, axes, BaselineSet::First, baseline_aligned)
      .map(|(_, index, _)| index)
  } else {
    None
  };
  let exported_last = if last_baseline_requested {
    exported_baseline_item(items, lines, axes, BaselineSet::Last, baseline_aligned)
      .filter(|&(_, _, set)| set == BaselineSet::Last)
      .map(|(_, index, _)| index)
  } else {
    None
  };
  let nowrap_cross = (wrap == flex_wrap::T::NOWRAP)
    .then(|| axes.cross.size(container.size))
    .flatten();

  for line in lines {
    for (offset, item) in items[line.start..line.end].iter_mut().enumerate() {
      let item_index = line.start + offset;
      let inset_size = item.box_floor();
      let cross_floor = axes.cross.size(inset_size);
      let min_cross = axes.cross.size(item.min_size);
      let max_cross = axes.cross.size(item.max_size);
      let cross_start_auto = item.margin_auto.flow_start(axes.cross, axes.cross_reverse);
      let cross_end_auto = item.margin_auto.flow_end(axes.cross, axes.cross_reverse);
      let participation = baseline_participation(item, axes);
      let baseline_is_consumed = exported_first == Some(item_index)
        || exported_last == Some(item_index)
        || participation.is_some();
      let reads_last_baseline =
        exported_last == Some(item_index) || participation == Some(BaselineSet::Last);
      let reads_first_baseline = participation == Some(BaselineSet::First)
        || (first_baseline_requested && exported_first == Some(item_index));
      let stretched_cross = nowrap_cross.filter(|_| {
        item.align_self == AlignFlags::STRETCH
          && axes.cross.size(item.size_is_auto)
          && !cross_start_auto
          && !cross_end_auto
      });
      let resolved_cross = axes
        .cross
        .size(item.preferred_size)
        .map(|preferred| clamp_axis(preferred, min_cross, max_cross, cross_floor))
        .or_else(|| {
          stretched_cross.map(|line_cross| {
            clamp_axis(
              line_cross - axes.cross.sum(item.margin),
              min_cross,
              max_cross,
              cross_floor,
            )
          })
        });
      let cross_has_intrinsic_style = axis_has_intrinsic_style(item, axes.cross);

      if !baseline_is_consumed
        && !cross_has_intrinsic_style
        && let Some(cross) = resolved_cross
      {
        if let Some(container_independent) = container_independent {
          let imposed = item.edges_stable
            && if axes.cross.size(item.preferred_size).is_some() {
              axes.cross.size(item.preferred_definite) && item.cross_values_stable
            } else {
              axes.cross.size(container_independent)
            };
          axes.cross.set_size(&mut item.content_independent, imposed);
        }
        item.hypothetical_cross = cross;
        item.target_cross = cross;
        item.measured_baseline = None;
        item.baseline = cross;
        item.measured_last_baseline = None;
        item.last_baseline = cross;
        continue;
      }
      if container_independent.is_some() {
        let cross_from_style = !cross_has_intrinsic_style
          && axes.cross.size(item.preferred_size).is_some()
          && axes.cross.size(item.preferred_definite)
          && item.cross_values_stable
          && item.edges_stable;
        axes
          .cross
          .set_size(&mut item.content_independent, cross_from_style);
      }

      let mut known = axes
        .main
        .pack(Some(item.target_main), axes.cross.size(item.preferred_size));
      if axes.main == Axis::Vertical && item.size_is_auto.height && known.width.is_none() {
        known.width = item.aspect_ratio.map(|ratio| {
          let width = ratio_project(
            item.target_main,
            ratio,
            false,
            item.box_sizing,
            inset_size.height,
            inset_size.width,
          );
          clamp_axis(width, min_cross, max_cross, cross_floor)
        });
      }
      let mut known_is_definite = item.preferred_definite;
      axes
        .main
        .set_size(&mut known_is_definite, item.main_size_is_definite);
      let child_available = axes.main.pack(
        AvailableSpace::Definite(item.target_main),
        axes.cross.size(available_space),
      );
      let mut input = LayoutInput::measure(
        known,
        container.child_basis(),
        child_available,
        RequestedAxis::Both,
      )
      .reading_last_baseline(reads_last_baseline)
      .reading_first_baseline(reads_first_baseline);
      input.definite_dimensions = known_is_definite;
      let output = tree.compute_layout(state, item.key.node, input);
      item.hypothetical_cross = clamp_axis(
        axes.cross.size(output.size),
        min_cross,
        max_cross,
        cross_floor,
      );
      item.target_cross = item.hypothetical_cross;
      item.measured_baseline = output.first_baseline;
      item.measured_last_baseline = output.last_baseline;
      (item.baseline, item.last_baseline) = if axes.main == Axis::Horizontal {
        (
          output.first_baseline.unwrap_or(output.size.height),
          output.last_baseline.unwrap_or(output.size.height),
        )
      } else {
        (output.size.width, output.size.width)
      };
    }
  }
}

fn calculate_line_cross_sizes<N>(
  items: &[FlexItem<N>],
  lines: &mut [FlexLine],
  axes: Axes,
  wrap: flex_wrap::T,
  known_inner_cross: Option<f32>,
) {
  if wrap == flex_wrap::T::NOWRAP
    && let (Some(line), Some(cross_size)) = (lines.first_mut(), known_inner_cross)
  {
    line.cross_size = cross_size.max(0.0);
    return;
  }

  for line in lines {
    let mut largest_outer = 0.0_f32;
    let mut groups = [BaselineGroupExtent::default(); 2];
    for item in &items[line.start..line.end] {
      let outer_cross = item.hypothetical_cross + axes.cross.sum(item.margin);
      match baseline_participation(item, axes) {
        Some(set) => groups[set.index()].include(item, set, item.hypothetical_cross),
        None => largest_outer = largest_outer.max(outer_cross),
      }
    }
    let baseline_outer = groups
      .iter()
      .map(BaselineGroupExtent::outer)
      .fold(0.0_f32, f32::max);
    line.cross_size = largest_outer.max(baseline_outer).max(0.0);
  }
}

#[derive(Debug, Clone, Copy, Default)]
struct BaselineGroupExtent {
  before: f32,
  after: f32,
  occupied: bool,
}

impl BaselineGroupExtent {
  fn include<N>(&mut self, item: &FlexItem<N>, set: BaselineSet, cross: f32) {
    let baseline = match set {
      BaselineSet::First => item.baseline,
      BaselineSet::Last => item.last_baseline,
    };
    let before = item.margin.top + baseline;
    let after = cross + item.margin.top + item.margin.bottom - before;
    self.before = self.before.max(before);
    self.after = self.after.max(after);
    self.occupied = true;
  }

  fn outer(&self) -> f32 {
    if self.occupied {
      self.before + self.after
    } else {
      0.0
    }
  }

  fn shared_baseline(&self, flush_with_top: bool, line_cross: f32) -> f32 {
    if flush_with_top {
      self.before
    } else {
      line_cross - self.after
    }
  }
}

fn determine_auto_cross_size(
  lines: &[FlexLine],
  cross_gap: f32,
  inset_cross: f32,
  min_outer: Option<f32>,
  max_outer: Option<f32>,
  axes: Axes,
  cross_constraint: AvailableSpace,
) -> f32 {
  let lines_size = if axes.main == Axis::Vertical && cross_constraint == AvailableSpace::MinContent
  {
    lines
      .iter()
      .map(|line| line.cross_size)
      .max_by(f32::total_cmp)
      .unwrap_or(0.0)
  } else {
    lines.iter().map(|line| line.cross_size).sum::<f32>()
      + cross_gap * lines.len().saturating_sub(1) as f32
  };
  clamp_axis(lines_size + inset_cross, min_outer, max_outer, inset_cross)
}

fn stretch_lines(
  lines: &mut [FlexLine],
  wrap: flex_wrap::T,
  align_content: AlignFlags,
  inner_cross: f32,
  cross_gap: f32,
) {
  if wrap == flex_wrap::T::NOWRAP || align_content != AlignFlags::STRETCH || lines.is_empty() {
    return;
  }
  let used = lines.iter().map(|line| line.cross_size).sum::<f32>()
    + cross_gap * lines.len().saturating_sub(1) as f32;
  if used < inner_cross {
    let addition = (inner_cross - used) / lines.len() as f32;
    for line in lines {
      line.cross_size += addition;
    }
  }
}

#[inline]
fn item_stretches<N>(item: &FlexItem<N>, axes: Axes) -> bool {
  item.align_self == AlignFlags::STRETCH
    && axes.cross.size(item.size_is_auto)
    && !item.margin_auto.flow_start(axes.cross, axes.cross_reverse)
    && !item.margin_auto.flow_end(axes.cross, axes.cross_reverse)
}

fn determine_used_cross_sizes<N>(
  items: &mut [FlexItem<N>],
  lines: &[FlexLine],
  axes: Axes,
  line_cross_imposed: Option<bool>,
) {
  for line in lines {
    for item in &mut items[line.start..line.end] {
      let inset_size = item.box_floor();
      let cross_floor = axes.cross.size(inset_size);
      item.target_cross = if item_stretches(item, axes) {
        if let Some(line_cross_imposed) = line_cross_imposed {
          let imposed =
            line_cross_imposed && item.edges_stable && !axis_has_intrinsic_style(item, axes.cross);
          axes.cross.set_size(&mut item.content_independent, imposed);
        }
        clamp_axis(
          line.cross_size - axes.cross.sum(item.margin),
          axes.cross.size(item.min_size),
          axes.cross.size(item.max_size),
          cross_floor,
        )
      } else {
        item.hypothetical_cross
      };
    }
  }
}

fn distribute_main_axis<N>(
  items: &mut [FlexItem<N>],
  lines: &[FlexLine],
  axes: Axes,
  inner_main: f32,
  main_gap: f32,
  justify_content: AlignFlags,
) {
  for line in lines {
    let line_items = &mut items[line.start..line.end];
    let participant_count = line_items.len();
    let fixed_gap = main_gap * participant_count.saturating_sub(1) as f32;
    let used = fixed_gap
      + line_items
        .iter()
        .map(|item| item_outer_target_main(item, axes))
        .sum::<f32>();
    let free_space = inner_main - used;
    let auto_count = line_items
      .iter()
      .map(|item| {
        usize::from(item.margin_auto.flow_start(axes.main, axes.main_reverse))
          + usize::from(item.margin_auto.flow_end(axes.main, axes.main_reverse))
      })
      .sum::<usize>();

    let (leading, distributed_gap) = if free_space > 0.0 && auto_count > 0 {
      let share = free_space / auto_count as f32;
      for item in line_items.iter_mut() {
        if item.margin_auto.flow_start(axes.main, axes.main_reverse) {
          set_flow_start(&mut item.margin, axes.main, axes.main_reverse, share);
        }
        if item.margin_auto.flow_end(axes.main, axes.main_reverse) {
          set_flow_end(&mut item.margin, axes.main, axes.main_reverse, share);
        }
      }
      (0.0, 0.0)
    } else {
      if auto_count > 0 {
        for item in line_items.iter_mut() {
          if item.margin_auto.flow_start(axes.main, axes.main_reverse) {
            set_flow_start(&mut item.margin, axes.main, axes.main_reverse, 0.0);
          }
          if item.margin_auto.flow_end(axes.main, axes.main_reverse) {
            set_flow_end(&mut item.margin, axes.main, axes.main_reverse, 0.0);
          }
        }
      }
      alignment_distribution(
        justify_content,
        free_space,
        participant_count,
        axes.main_reverse,
        axes.base.main,
      )
    };

    let mut cursor = leading;
    let mut participant_index = 0;
    for item in line_items.iter_mut() {
      cursor += flow_start(item.margin, axes.main, axes.main_reverse);
      item.main_position = cursor;
      cursor += item.target_main + flow_end(item.margin, axes.main, axes.main_reverse);
      participant_index += 1;
      if participant_index < participant_count {
        cursor += main_gap + distributed_gap;
      }
    }
  }
}

fn align_lines(
  lines: &mut [FlexLine],
  axes: Axes,
  wrap: flex_wrap::T,
  align_content: AlignFlags,
  inner_cross: f32,
  cross_gap: f32,
) {
  let used = lines.iter().map(|line| line.cross_size).sum::<f32>()
    + cross_gap * lines.len().saturating_sub(1) as f32;
  let free_space = inner_cross - used;
  let effective_alignment = if wrap == flex_wrap::T::NOWRAP {
    AlignFlags::FLEX_START
  } else {
    align_content
  };
  let (leading, distributed_gap) = alignment_distribution(
    effective_alignment,
    free_space,
    lines.len(),
    axes.cross_reverse,
    axes.base.cross,
  );
  let mut cursor = leading;
  let line_count = lines.len();
  for (index, line) in lines.iter_mut().enumerate() {
    line.cross_position = cursor;
    cursor += line.cross_size;
    if index + 1 < line_count {
      cursor += cross_gap + distributed_gap;
    }
  }
}

fn align_items_cross_axis<N>(items: &mut [FlexItem<N>], lines: &[FlexLine], axes: Axes) {
  for line in lines {
    let mut groups = [BaselineGroupExtent::default(); 2];
    for item in &items[line.start..line.end] {
      if let Some(set) = baseline_participation(item, axes) {
        groups[set.index()].include(item, set, item.target_cross);
      }
    }
    let shared_baselines = BaselineSet::BOTH.map(|set| {
      let flush_with_top = (set == BaselineSet::First) != axes.cross_reverse;
      groups[set.index()].shared_baseline(flush_with_top, line.cross_size)
    });

    for item in &mut items[line.start..line.end] {
      let start_auto = item.margin_auto.flow_start(axes.cross, axes.cross_reverse);
      let end_auto = item.margin_auto.flow_end(axes.cross, axes.cross_reverse);
      let free = line.cross_size - item.target_cross - axes.cross.sum(item.margin);
      if start_auto || end_auto {
        if free >= 0.0 {
          let count = usize::from(start_auto) + usize::from(end_auto);
          let share = free / count as f32;
          if start_auto {
            set_flow_start(&mut item.margin, axes.cross, axes.cross_reverse, share);
          }
          if end_auto {
            set_flow_end(&mut item.margin, axes.cross, axes.cross_reverse, share);
          }
        } else {
          let logical_start_auto = item.margin_auto.flow_start(axes.cross, axes.base.cross);
          let logical_end_auto = item.margin_auto.flow_end(axes.cross, axes.base.cross);
          if logical_start_auto {
            set_flow_start(&mut item.margin, axes.cross, axes.base.cross, 0.0);
            if logical_end_auto {
              set_flow_end(&mut item.margin, axes.cross, axes.base.cross, free);
            }
          } else if logical_end_auto {
            set_flow_end(&mut item.margin, axes.cross, axes.base.cross, free);
          }
        }
        let physical_position = axes.cross.start(item.margin);
        item.cross_position = if axes.cross_reverse {
          line.cross_size - physical_position - item.target_cross
        } else {
          physical_position
        };
        continue;
      }

      if let Some(set) = baseline_participation(item, axes) {
        let baseline = match set {
          BaselineSet::First => item.baseline,
          BaselineSet::Last => item.last_baseline,
        };
        let physical_top = shared_baselines[set.index()] - baseline;
        item.cross_position = if axes.cross_reverse {
          line.cross_size - physical_top - item.target_cross
        } else {
          physical_top
        };
        continue;
      }

      let alignment_offset = item_alignment_offset(
        item.align_self,
        free,
        axes.cross_reverse,
        axes.base.cross,
        item_reverses_cross_axis(item.direction, axes),
      );
      item.cross_position =
        alignment_offset + flow_start(item.margin, axes.cross, axes.cross_reverse);
    }
  }
}

fn item_border_box_location<N>(
  item: &FlexItem<N>,
  line: FlexLine,
  axes: Axes,
  inner_size: Size<f32>,
  content_origin: Point<f32>,
) -> Point<f32> {
  let main = flow_to_physical(
    item.main_position,
    item.target_main,
    axes.main.size(inner_size),
    axes.main_reverse,
  ) + axes.main.point(content_origin);
  let cross_flow = line.cross_position + item.cross_position;
  let cross = flow_to_physical(
    cross_flow,
    item.target_cross,
    axes.cross.size(inner_size),
    axes.cross_reverse,
  ) + axes.cross.point(content_origin);
  let mut point = Point::ZERO;
  axes.main.set_point(&mut point, main);
  axes.cross.set_point(&mut point, cross);
  point
}

fn container_baselines<N>(
  items: &[FlexItem<N>],
  lines: &[FlexLine],
  axes: Axes,
  inner_size: Size<f32>,
  content_origin: Point<f32>,
  baseline_aligned: bool,
) -> [Option<f32>; 2] {
  BaselineSet::BOTH.map(|wanted| {
    let (line_index, index, set) =
      exported_baseline_item(items, lines, axes, wanted, baseline_aligned)?;
    let item = &items[index];
    let location =
      item_border_box_location(item, lines[line_index], axes, inner_size, content_origin);
    let measured = match set {
      BaselineSet::First => item.measured_baseline,
      BaselineSet::Last => item.measured_last_baseline,
    };
    Some(
      location.y
        + measured.unwrap_or_else(|| axes.main.pack(item.target_main, item.target_cross).height),
    )
  })
}

#[allow(clippy::too_many_arguments)]
fn perform_in_flow_layout<T>(
  tree: &T,
  state: &mut T::State,
  items: &mut [FlexItem<T::NodeId>],
  lines: &[FlexLine],
  axes: Axes,
  inner_size: Size<f32>,
  content_origin: Point<f32>,
  scroll_container: bool,
) -> Size<f32>
where
  T: LayoutTree,
{
  let parent_size = inner_size.map(Some);
  let mut content_size = Size::ZERO;

  for line in lines {
    for item in &mut items[line.start..line.end] {
      let target_size = axes.main.pack(item.target_main, item.target_cross);
      let mut input = LayoutInput::commit(
        target_size.map(Some),
        parent_size,
        target_size.map(AvailableSpace::Definite),
        item.content_independent,
      );
      axes
        .main
        .set_size(&mut input.definite_dimensions, item.main_size_is_definite);
      if axes.cross == Axis::Vertical {
        input.definite_dimensions.height =
          item.preferred_definite.height || item_stretches(item, axes);
      }
      input.sizing_mode = SizingMode::IgnoreSizeStyles;
      let output = tree.compute_layout(state, item.key.node, input);
      item.measured_baseline = output.first_baseline;
      item.measured_last_baseline = output.last_baseline;

      let mut location = item_border_box_location(item, *line, axes, inner_size, content_origin);
      location.x += item.relative_offset.x;
      location.y += item.relative_offset.y;

      store_committed_child(
        tree,
        state,
        item.key.node,
        item.key.layout_order,
        location,
        output,
        item,
        &mut content_size,
        scroll_container,
      );
    }
  }
  content_size
}

#[allow(clippy::too_many_arguments)]
fn static_position_for_absolute(
  margin: Edges<f32>,
  target_main: f32,
  target_cross: f32,
  align_self: AlignFlags,
  direction: direction::T,
  axes: Axes,
  inner_size: Size<f32>,
  content_origin: Point<f32>,
  justify_content: AlignFlags,
) -> Point<f32> {
  let free_main = axes.main.size(inner_size) - target_main - axes.main.sum(margin);
  let (leading_main, _) = alignment_distribution(
    justify_content,
    free_main,
    1,
    axes.main_reverse,
    axes.base.main,
  );
  let main_flow = leading_main + flow_start(margin, axes.main, axes.main_reverse);

  let free_cross = axes.cross.size(inner_size) - target_cross - axes.cross.sum(margin);
  let cross_alignment = item_alignment_offset(
    align_self,
    free_cross,
    axes.cross_reverse,
    axes.base.cross,
    item_reverses_cross_axis(direction, axes),
  );
  let cross_flow = cross_alignment + flow_start(margin, axes.cross, axes.cross_reverse);

  let main_border = flow_to_physical(
    main_flow,
    target_main,
    axes.main.size(inner_size),
    axes.main_reverse,
  ) + axes.main.point(content_origin);
  let cross_border = flow_to_physical(
    cross_flow,
    target_cross,
    axes.cross.size(inner_size),
    axes.cross_reverse,
  ) + axes.cross.point(content_origin);
  let mut border_origin = Point::ZERO;
  axes.main.set_point(&mut border_origin, main_border);
  axes.cross.set_point(&mut border_origin, cross_border);

  Point::new(border_origin.x - margin.left, border_origin.y - margin.top)
}

#[allow(clippy::too_many_arguments)]
#[inline(never)]
fn perform_absolute_children<'tree, T>(
  tree: &'tree T,
  state: &mut T::State,
  node: T::NodeId,
  absolute_items: &[OrderedItem<T::NodeId>],
  axes: Axes,
  rtl: bool,
  inner_size: Size<f32>,
  container_size: Size<f32>,
  padding: Edges<f32>,
  border: Edges<f32>,
  justify_content: AlignFlags,
  default_alignment: AlignFlags,
  scrollable: Option<Size<f32>>,
) -> Size<f32>
where
  T: LayoutTree + 'tree,
  T::Style<'tree>: FlexboxStyle,
{
  let content_origin = Point::new(border.left + padding.left, border.top + padding.top);
  let parent_size = inner_size.map(Some);
  let mut content_size = Size::ZERO;
  let padding_box_size = Size::new(
    (container_size.width - border.horizontal_sum()).max(0.0),
    (container_size.height - border.vertical_sum()).max(0.0),
  );

  debug_assert_tree_order(absolute_items.iter().map(|item| item.document_index));
  let mut hoisted = super::HoistedPass::new(padding_box_size, border, rtl, scrollable);
  for pending in absolute_items {
    hoisted.before(tree, state, node, pending.document_index);
    let style = tree.style(pending.node);
    let align_self = normalize_item_alignment_with_last_baseline(
      style.align_self().0,
      axes.cross == Axis::Horizontal,
      rtl,
    )
    .unwrap_or(default_alignment);
    let static_position = |size: Size<f32>, margin: Edges<f32>| {
      static_position_for_absolute(
        margin,
        axes.main.size(size),
        axes.cross.size(size),
        align_self,
        style.direction(),
        axes,
        inner_size,
        content_origin,
        justify_content,
      )
    };

    match style.position() {
      PositionProperty::Absolute => {
        let mut layout = compute_absolute_layout_in(
          tree,
          state,
          pending.node,
          AbsoluteContainingBlock::padding_box(padding_box_size, rtl).with_scrollable(scrollable),
          |size, margin| {
            let position = static_position(size, margin);
            Point::new(position.x - border.left, position.y - border.top)
          },
        );
        layout.order = pending.layout_order;
        layout.location.x += border.left;
        layout.location.y += border.top;
        accumulate_scrollable_overflow(
          &mut content_size,
          layout.location,
          layout.size,
          layout.content_size,
          style.overflow(),
          Size::ZERO,
        );
        tree.set_unrounded_layout(state, pending.node, layout);
        hoisted.inside(tree, state, node, pending.document_index);
      }
      PositionProperty::Fixed => {
        let static_axes = super::util::needs_static_position(tree, pending.node, &style);
        let position = if static_axes.width || static_axes.height {
          let geometry = resolve_item_geometry(&style, parent_size);
          let mut known = geometry.preferred_size;
          let available = inner_size.map(AvailableSpace::Definite);
          let output = measure_child(
            tree,
            state,
            pending.node,
            known,
            geometry.preferred_definite,
            parent_size,
            available,
            SizingMode::ApplySizeStyles,
            RequestedAxis::Both,
          );
          let inset_size = geometry.box_floor();
          known.width = Some(clamp_axis(
            output.size.width,
            geometry.min_size.width,
            geometry.max_size.width,
            inset_size.width,
          ));
          known.height = Some(clamp_axis(
            output.size.height,
            geometry.min_size.height,
            geometry.max_size.height,
            inset_size.height,
          ));
          static_position(known.unwrap_or(Size::ZERO), geometry.margin)
        } else {
          Point::ZERO
        };
        tree.set_static_position(state, pending.node, position);
      }
      PositionProperty::Static | PositionProperty::Relative | PositionProperty::Sticky => {}
    }
  }
  hoisted.rest(tree, state, node);
  content_size
}

#[allow(clippy::too_many_lines)]
#[inline(never)]
pub fn compute_flexbox_layout<'tree, T>(
  tree: &'tree T,
  state: &mut T::State,
  node: T::NodeId,
  input: LayoutInput,
) -> LayoutOutput
where
  T: LayoutTree + 'tree,
  T::Style<'tree>: FlexboxStyle,
{
  let style = tree.style(node);
  let containment = style.containment();
  let contained = contained_axes(containment, &style);
  let layout_contained = containment.contains(Contain::LAYOUT);
  let scroll_container = is_scroll_container(style.overflow());
  let flex_wrap = style.flex_wrap();
  let axes = flex_axes(style.flex_direction(), flex_wrap, style.direction());
  let rtl = style.direction() == direction::T::Rtl;
  let main_horizontal = axes.main == Axis::Horizontal;
  let cross_horizontal = axes.cross == Axis::Horizontal;
  let align_content =
    normalize_content_alignment(style.align_content().primary(), cross_horizontal, rtl)
      .unwrap_or(AlignFlags::STRETCH);
  let align_items =
    normalize_item_alignment_with_last_baseline(style.align_items().0, cross_horizontal, rtl)
      .unwrap_or(AlignFlags::STRETCH);
  let justify_content =
    normalize_content_alignment(style.justify_content().primary(), main_horizontal, rtl)
      .unwrap_or(AlignFlags::FLEX_START);
  let ResolvedContainerBox {
    preferred_definite: style_definite,
    aspect_ratio,
    box_sizing,
    padding,
    border,
    box_inset: container_inset_size,
    min: min_size,
    max: max_size,
    outer: mut outer_size,
    inner: mut inner_size,
    available_inner: mut inner_available_space,
    ratio_content_cap: _,
  } = resolve_container_box(&style, input);
  let mut outer_definite = Size::new(
    input.definite_dimensions.width || style_definite.width,
    input.definite_dimensions.height || style_definite.height,
  );
  mirror_ratio_definiteness(&mut outer_definite, aspect_ratio);
  if aspect_ratio.is_some()
    && input.sizing_mode != SizingMode::IgnoreSizeStyles
    && outer_size.width.is_some() != outer_size.height.is_some()
  {
    let ratio_outer =
      apply_border_box_ratio(outer_size, aspect_ratio, box_sizing, container_inset_size);
    for axis in [Axis::Horizontal, Axis::Vertical] {
      if axis.size(outer_size).is_none()
        && let Some(transferred) = axis.size(ratio_outer)
      {
        let outer = clamp_axis(
          transferred,
          axis.size(min_size),
          axis.size(max_size),
          axis.size(container_inset_size),
        );
        let inner = (outer - axis.size(container_inset_size)).max(0.0);
        axis.set_size(&mut outer_size, Some(outer));
        axis.set_size(&mut inner_size, Some(inner));
        axis.set_size(&mut inner_available_space, AvailableSpace::Definite(inner));
      }
    }
  }
  let container_independent = container_content_independence(input, style_definite);
  let last_baseline_requested = input.reads_last_baseline && !input.goal.commits();
  let first_baseline_requested = input.reads_first_baseline && !input.goal.commits();
  let item_inline_basis_was_indefinite = !outer_definite.width;
  let main_percentage_basis_was_indefinite = !axes.main.size(outer_definite);
  let gap_value = style.gap();
  let mut gap = resolve_gap(gap_value, inner_size);
  let percentage_basis = inner_size.zip_map(
    outer_definite,
    |size, definite| {
      if definite { size } else { None }
    },
  );
  let commits_layout = input.goal.commits();
  let children = tree.flattened_children(node);
  let mut items = Vec::with_capacity(children.capacity_hint());
  let mut absolute_items: SmallVec<[OrderedItem<T::NodeId>; 1]> = SmallVec::new();
  let mut hidden: SmallVec<[(usize, T::NodeId); 1]> = SmallVec::new();
  let mut has_nonzero_order = false;
  let mut baseline_aligned = false;
  for (document_index, (child, child_style, display)) in children.enumerate() {
    if display.is_none() {
      if commits_layout {
        hidden.push((document_index, child));
      }
      continue;
    }
    let css_order = child_style.order();
    let pending = OrderedItem {
      node: child,
      document_index,
      css_order,
      layout_order: if commits_layout {
        u32::try_from(document_index).unwrap_or(u32::MAX)
      } else {
        0
      },
    };
    if matches!(
      child_style.position(),
      PositionProperty::Absolute | PositionProperty::Fixed
    ) {
      if commits_layout {
        absolute_items.push(pending);
      }
      continue;
    }
    has_nonzero_order |= css_order != 0;
    let item = resolve_item(
      &child_style,
      pending,
      percentage_basis,
      axes,
      rtl,
      align_items,
    );
    baseline_aligned |= BaselineSet::of_alignment(item.align_self).is_some();
    items.push(item);
  }
  if commits_layout {
    sort_and_assign_layout_order(&mut items, &mut absolute_items);
  } else if has_nonzero_order {
    items.sort_unstable_by_key(|item| (item.key.css_order, item.key.document_index));
  }
  determine_flex_base_sizes(
    tree,
    state,
    &mut items,
    axes,
    ContainerInner::new(inner_size, outer_definite.height),
    inner_available_space,
    (!main_percentage_basis_was_indefinite)
      .then(|| axes.main.size(inner_size))
      .flatten(),
    !main_percentage_basis_was_indefinite,
    main_horizontal
      && axes.main.size(outer_size).is_none()
      && axes.main.size(contained.extents()).is_none(),
    flex_wrap == flex_wrap::T::NOWRAP,
    container_independent,
  );

  let main_gap = axes.main.size(gap);
  let line_available_main = axes.main.size(inner_size).map_or_else(
    || axes.main.size(inner_available_space),
    AvailableSpace::Definite,
  );
  let column_wrap_limit = (!main_horizontal
    && flex_wrap != flex_wrap::T::NOWRAP
    && axes.main.size(outer_size).is_none()
    && axes.main.size(contained.extents()).is_none())
  .then(|| axes.main.size(max_size))
  .flatten()
  .map(|max_outer| {
    let inset = axes.main.size(container_inset_size);
    (max_outer.max(axes.main.size(min_size).unwrap_or(0.0)) - inset).max(0.0)
  });
  let mut lines = collect_flex_lines(
    &items,
    flex_wrap,
    if let Some(limit) = column_wrap_limit {
      AvailableSpace::Definite(limit)
    } else if !main_horizontal && line_available_main == AvailableSpace::MinContent {
      AvailableSpace::MaxContent
    } else {
      line_available_main
    },
    main_gap,
    axes,
  );

  let contained_outer = |axis: Axis, inset: f32| {
    axis.size(contained.extents()).map(|extent| {
      clamp_axis(
        extent + inset,
        axis.size(min_size),
        axis.size(max_size),
        inset,
      )
    })
  };
  let inset_main = axes.main.size(container_inset_size);
  if axes.main.size(outer_size).is_none() {
    let contained_main = contained_outer(axes.main, inset_main);
    let outer_main = contained_main.unwrap_or_else(|| {
      let single_line = flex_wrap == flex_wrap::T::NOWRAP;
      let reads_min_content = match line_available_main {
        AvailableSpace::Definite(available) => {
          main_horizontal && intrinsic_main_size(&items, main_gap, single_line, true) > available
        }
        AvailableSpace::MinContent | AvailableSpace::MaxContent => false,
      };
      if reads_min_content {
        resolve_deferred_min_content_contributions(
          tree,
          state,
          &mut items,
          axes,
          ContainerInner::new(inner_size, outer_definite.height),
          inner_available_space,
          single_line,
        );
      }
      determine_auto_main_size(
        &items,
        column_wrap_limit.map(|_| lines.as_slice()),
        axes,
        main_gap,
        single_line,
        !main_horizontal,
        line_available_main,
        inset_main,
        axes.main.size(min_size),
        axes.main.size(max_size),
      )
    });
    axes.main.set_size(&mut outer_size, Some(outer_main));
    axes
      .main
      .set_size(&mut inner_size, Some((outer_main - inset_main).max(0.0)));
    let resolved_main_gap = resolve_gap_axis(axes.main.size(gap_value), axes.main.size(inner_size));
    axes.main.set_size(&mut gap, resolved_main_gap);
    if contained_main.is_none()
      && flex_wrap != flex_wrap::T::NOWRAP
      && line_available_main.is_definite()
    {
      lines = collect_flex_lines(
        &items,
        flex_wrap,
        AvailableSpace::Definite((outer_main - inset_main).max(0.0)),
        resolved_main_gap,
        axes,
      );
    }
  }
  let inner_main = axes.main.size(inner_size).unwrap_or(0.0);
  let mut main_gap = axes.main.size(gap);
  for line in lines.iter().copied() {
    resolve_flexible_lengths(&mut items, line, inner_main, main_gap, axes);
  }

  determine_hypothetical_cross_sizes(
    tree,
    state,
    &mut items,
    &lines,
    axes,
    flex_wrap,
    ContainerInner::new(inner_size, outer_definite.height),
    inner_available_space,
    container_independent,
    first_baseline_requested,
    last_baseline_requested,
    baseline_aligned,
  );
  calculate_line_cross_sizes(
    &items,
    &mut lines,
    axes,
    flex_wrap,
    axes.cross.size(inner_size),
  );

  let cross_was_definite = axes.cross.size(outer_size).is_some();
  let inset_cross = axes.cross.size(container_inset_size);
  if !cross_was_definite {
    let outer_cross = contained_outer(axes.cross, inset_cross).unwrap_or_else(|| {
      determine_auto_cross_size(
        &lines,
        axes.cross.size(gap),
        inset_cross,
        axes.cross.size(min_size),
        axes.cross.size(max_size),
        axes,
        axes.cross.size(inner_available_space),
      )
    });
    axes.cross.set_size(&mut outer_size, Some(outer_cross));
    axes
      .cross
      .set_size(&mut inner_size, Some((outer_cross - inset_cross).max(0.0)));
  }
  if matches!(input.goal, LayoutGoal::Measure(_))
    && !first_baseline_requested
    && !last_baseline_requested
  {
    let outer_size = outer_size.unwrap_or(Size::ZERO);
    return LayoutOutput::new(outer_size, padding_box_end(outer_size, border));
  }
  if cross_was_definite {
    let resolved_cross_gap =
      resolve_gap_axis(axes.cross.size(gap_value), axes.cross.size(inner_size));
    axes.cross.set_size(&mut gap, resolved_cross_gap);
  }
  let inner_cross = axes.cross.size(inner_size).unwrap_or(0.0);
  if item_inline_basis_was_indefinite {
    gap = resolve_gap(gap_value, inner_size);
    main_gap = axes.main.size(gap);
    let item_basis = Size::new(inner_size.width, percentage_basis.height);
    for item in &mut items {
      let key = item.key;
      *item = resolve_item(
        &tree.style(key.node),
        key,
        item_basis,
        axes,
        rtl,
        align_items,
      );
    }
    let final_available_space = Size::new(
      AvailableSpace::Definite(inner_size.width.unwrap_or(0.0)),
      AvailableSpace::Definite(inner_size.height.unwrap_or(0.0)),
    );
    determine_flex_base_sizes(
      tree,
      state,
      &mut items,
      axes,
      ContainerInner::new(inner_size, outer_definite.height),
      final_available_space,
      if main_percentage_basis_was_indefinite {
        None
      } else {
        axes.main.size(inner_size)
      },
      !main_percentage_basis_was_indefinite,
      false,
      flex_wrap == flex_wrap::T::NOWRAP,
      container_independent,
    );
    lines = collect_flex_lines(
      &items,
      flex_wrap,
      AvailableSpace::Definite(inner_main),
      main_gap,
      axes,
    );
    for line in lines.iter().copied() {
      resolve_flexible_lengths(&mut items, line, inner_main, main_gap, axes);
    }
    determine_hypothetical_cross_sizes(
      tree,
      state,
      &mut items,
      &lines,
      axes,
      flex_wrap,
      ContainerInner::new(inner_size, outer_definite.height),
      final_available_space,
      container_independent,
      first_baseline_requested,
      last_baseline_requested,
      baseline_aligned,
    );
    calculate_line_cross_sizes(&items, &mut lines, axes, flex_wrap, Some(inner_cross));
  }
  let cross_gap = axes.cross.size(gap);
  if flex_wrap == flex_wrap::T::NOWRAP
    && let Some(line) = lines.first_mut()
  {
    line.cross_size = inner_cross;
  }
  stretch_lines(&mut lines, flex_wrap, align_content, inner_cross, cross_gap);
  determine_used_cross_sizes(
    &mut items,
    &lines,
    axes,
    container_independent
      .map(|independent| flex_wrap == flex_wrap::T::NOWRAP && axes.cross.size(independent)),
  );
  distribute_main_axis(
    &mut items,
    &lines,
    axes,
    inner_main,
    main_gap,
    justify_content,
  );
  align_lines(
    &mut lines,
    axes,
    flex_wrap,
    align_content,
    inner_cross,
    cross_gap,
  );
  align_items_cross_axis(&mut items, &lines, axes);

  let outer_size = outer_size.unwrap_or(Size::ZERO);
  let inner_size = inner_size.unwrap_or(Size::ZERO);
  let content_origin = Point::new(border.left + padding.left, border.top + padding.top);
  if matches!(input.goal, LayoutGoal::Measure(_)) {
    let [first, last] = if layout_contained {
      [None, None]
    } else {
      container_baselines(
        &items,
        &lines,
        axes,
        inner_size,
        content_origin,
        baseline_aligned,
      )
    };
    return LayoutOutput::new(outer_size, padding_box_end(outer_size, border))
      .with_first_baseline(first)
      .with_last_baseline(last);
  }

  let mut content_size = perform_in_flow_layout(
    tree,
    state,
    &mut items,
    &lines,
    axes,
    inner_size,
    content_origin,
    scroll_container,
  );
  for (document_index, child) in hidden {
    let order = u32::try_from(document_index).unwrap_or(u32::MAX);
    super::hide_child_at_order(tree, state, child, order);
  }
  let absolute_content_size =
    if absolute_items.is_empty() && !tree.has_hoisted_children(state, node) {
      Size::ZERO
    } else {
      let scrollable =
        super::scrollable_containing_block(scroll_container, outer_size, border, content_size);
      perform_absolute_children(
        tree,
        state,
        node,
        &absolute_items,
        axes,
        rtl,
        inner_size,
        outer_size,
        padding,
        border,
        justify_content,
        align_items,
        scrollable,
      )
    };
  content_size = content_size.zip_map(absolute_content_size, f32::max);
  let content_size = own_scrollable_overflow(
    layout_contained,
    scroll_container,
    outer_size,
    border,
    content_size,
  );

  let [first, last] = if layout_contained {
    [None, None]
  } else {
    container_baselines(
      &items,
      &lines,
      axes,
      inner_size,
      content_origin,
      baseline_aligned,
    )
  };
  LayoutOutput::new(outer_size, content_size)
    .with_first_baseline(first)
    .with_last_baseline(last)
}

#[cfg(test)]
#[allow(clippy::float_cmp)]
mod tests {
  use core::cell::Cell;

  use stylo::values::computed::{Display, Overflow};

  use super::*;
  use crate::layout_engine::tree::LayoutSlot;

  #[derive(Debug)]
  struct TestStyle(Display, PositionProperty, i32);

  static TEST_STYLES: [TestStyle; 5] = [
    TestStyle(Display::Flex, PositionProperty::Static, 0),
    TestStyle(Display::Flex, PositionProperty::Static, 2),
    TestStyle(Display::Flex, PositionProperty::Absolute, 0),
    TestStyle(Display::None, PositionProperty::Static, 0),
    TestStyle(Display::Flex, PositionProperty::Static, -1),
  ];

  impl CoreStyle for TestStyle {
    fn display(&self) -> Display {
      self.0
    }

    fn position(&self) -> PositionProperty {
      self.1
    }

    fn order(&self) -> i32 {
      self.2
    }
  }

  impl FlexboxStyle for TestStyle {}

  std::thread_local! {
      static TEST_MEASURE_CALLS: Cell<usize> = const { Cell::new(0) };
      static TEST_CROSS_SIZE: Cell<f32> = const { Cell::new(0.0) };
      static TEST_CROSS_BASELINE: Cell<Option<f32>> = const { Cell::new(None) };
  }

  #[derive(Debug, Clone, Copy)]
  struct TestRef(usize);

  #[derive(Debug, Default)]
  struct TestTree;

  #[derive(Debug)]
  struct TestState {
    layouts: [LayoutSlot; 5],
  }

  impl Default for TestState {
    fn default() -> Self {
      Self {
        layouts: core::array::from_fn(|_| LayoutSlot::default()),
      }
    }
  }

  impl LayoutTree for TestTree {
    type NodeId = TestRef;
    type State = TestState;
    type Style<'tree> = &'static TestStyle;
    type ChildIter<'tree> = core::array::IntoIter<TestRef, 4>;

    fn children(&self, _node: TestRef) -> Self::ChildIter<'_> {
      [TestRef(1), TestRef(2), TestRef(3), TestRef(4)].into_iter()
    }

    fn style(&self, node: TestRef) -> &'static TestStyle {
      &TEST_STYLES[node.0]
    }

    fn layout<'state>(&self, state: &'state Self::State, node: TestRef) -> &'state LayoutSlot {
      &state.layouts[node.0]
    }

    fn layout_mut<'state>(
      &self,
      state: &'state mut Self::State,
      node: TestRef,
    ) -> &'state mut LayoutSlot {
      &mut state.layouts[node.0]
    }

    fn compute_layout(
      &self,
      _state: &mut Self::State,
      _node: TestRef,
      input: LayoutInput,
    ) -> LayoutOutput {
      TEST_MEASURE_CALLS.with(|calls| calls.set(calls.get() + 1));
      let width = match input.available_space.width {
        AvailableSpace::MinContent => 11.0,
        AvailableSpace::MaxContent => 23.0,
        AvailableSpace::Definite(value) => value,
      };
      let (height, baseline) = if input.goal == LayoutGoal::Measure(RequestedAxis::Both) {
        (TEST_CROSS_SIZE.get(), TEST_CROSS_BASELINE.get())
      } else {
        (0.0, None)
      };
      LayoutOutput::new(Size::new(width, height), Size::ZERO).with_first_baseline(baseline)
    }
  }

  fn item(main: f32, cross: f32) -> FlexItem<TestRef> {
    FlexItem {
      geometry: ItemGeometry {
        preferred_size: Size::NONE,
        min_size: Size::NONE,
        max_size: Size::NONE,
        margin: Edges::ZERO,
        padding: Edges::ZERO,
        border: Edges::ZERO,
        aspect_ratio: None,
        intrinsic: crate::layout_engine::compute::util::IntrinsicTags::default(),
        preferred_definite: Size::new(false, false),
        size_is_auto: Size::new(true, true),
        overflow: Point::new(Overflow::Visible, Overflow::Visible),
        box_sizing: box_sizing::T::ContentBox,
        margin_auto: crate::layout_engine::compute::util::EdgeMask::default(),
        basis_free: false,
      },
      key: OrderedItem {
        node: TestRef(0),
        document_index: 0,
        css_order: 0,
        layout_order: 0,
      },
      direction: direction::T::Ltr,
      align_self: AlignFlags::STRETCH,
      relative_offset: Point::ZERO,
      flex_grow: 0.0,
      flex_shrink: 1.0,
      flex_basis: main,
      flex_basis_definite: true,
      inner_flex_basis: main,
      min_content_contribution: main,
      max_content_contribution: main,
      min_content_deferred: false,
      resolved_min_main: 0.0,
      hypothetical_main: main,
      target_main: main,
      hypothetical_cross: cross,
      target_cross: cross,
      baseline: cross,
      measured_baseline: None,
      last_baseline: cross,
      measured_last_baseline: None,
      frozen: false,
      violation: 0.0,
      main_position: 0.0,
      cross_position: 0.0,
      main_size_is_definite: false,
      content_independent: Size::new(false, false),
      edges_stable: false,
      cross_values_stable: false,
    }
  }

  fn row_axes(wrap: flex_wrap::T) -> Axes {
    flex_axes(flex_direction::T::Row, wrap, direction::T::Ltr)
  }

  fn test_line(end: usize, cross_size: f32) -> FlexLine {
    FlexLine {
      start: 0,
      end,
      cross_size,
      cross_position: 0.0,
    }
  }

  fn align_one_cross(
    candidate: FlexItem<TestRef>,
    axes: Axes,
    line_cross_size: f32,
  ) -> FlexItem<TestRef> {
    let mut items = [candidate];
    align_items_cross_axis(&mut items, &[test_line(1, line_cross_size)], axes);
    items.into_iter().next().unwrap()
  }

  fn probes<'tree, 'state>(
    tree: &'tree TestTree,
    state: &'state mut TestState,
    available_main: AvailableSpace,
  ) -> MainAxisProbes<'tree, 'state, TestTree> {
    MainAxisProbes {
      tree,
      state,
      node: TestRef(0),
      axes: row_axes(flex_wrap::T::NOWRAP),
      known_dimensions: Size::NONE,
      definite_dimensions: Size::new(false, false),
      parent_size: Size::NONE,
      available_space: Size::new(available_main, AvailableSpace::MaxContent),
      main_inset: 0.0,
      cross_inset: 0.0,
      cross_min: None,
      cross_max: None,
      aspect_ratio: None,
      box_sizing: box_sizing::T::ContentBox,
      values: [MainAxisProbe::default(); 3],
      measured: 0,
    }
  }

  fn configure_measurement(cross: f32, baseline: Option<f32>) {
    TEST_MEASURE_CALLS.set(0);
    TEST_CROSS_SIZE.set(cross);
    TEST_CROSS_BASELINE.set(baseline);
  }

  fn measure_cross(items: &mut [FlexItem<TestRef>], wrap: flex_wrap::T, cross: f32) {
    cross_pass(items, wrap, cross, Some(Size::new(false, false)), false);
  }

  fn measure_cross_reading_first_baseline(
    items: &mut [FlexItem<TestRef>],
    wrap: flex_wrap::T,
    cross: f32,
  ) {
    cross_pass(items, wrap, cross, None, true);
  }

  fn cross_pass(
    items: &mut [FlexItem<TestRef>],
    wrap: flex_wrap::T,
    cross: f32,
    container_independent: Option<Size<bool>>,
    first_baseline_requested: bool,
  ) {
    let tree = TestTree;
    let mut state = TestState::default();
    determine_hypothetical_cross_sizes(
      &tree,
      &mut state,
      items,
      &[test_line(items.len(), 0.0)],
      row_axes(wrap),
      wrap,
      ContainerInner::new(Size::new(Some(100.0), Some(cross)), true),
      Size::new(
        AvailableSpace::Definite(100.0),
        AvailableSpace::Definite(cross),
      ),
      container_independent,
      first_baseline_requested,
      false,
      true,
    );
  }

  macro_rules! assert_dist {
    ($alignment:expr, $space:expr, $count:expr, $reversed:expr, $expected:expr) => {
      assert_eq!(
        alignment_distribution($alignment, $space, $count, $reversed, false),
        $expected
      );
    };
  }

  fn static_cross(alignment: AlignFlags, wrap: flex_wrap::T) -> Point<f32> {
    static_position_for_absolute(
      Edges::ZERO,
      20.0,
      10.0,
      alignment,
      direction::T::Ltr,
      row_axes(wrap),
      Size::new(100.0, 50.0),
      Point::new(5.0, 7.0),
      AlignFlags::FLEX_START,
    )
  }

  #[test]
  fn nowrap_line_uses_inline_storage() {
    let lines = collect_flex_lines(
      &[item(10.0, 5.0)],
      flex_wrap::T::NOWRAP,
      AvailableSpace::Definite(100.0),
      0.0,
      row_axes(flex_wrap::T::NOWRAP),
    );

    assert!(!lines.spilled());
    assert_eq!(lines.len(), 1);
  }

  #[test]
  fn main_axis_probes_are_lazy_memoized_and_reuse_max_content() {
    let tree = TestTree;
    let mut state = TestState::default();
    TEST_MEASURE_CALLS.set(0);
    let mut definite = probes(&tree, &mut state, AvailableSpace::Definite(37.0));
    assert_eq!(TEST_MEASURE_CALLS.get(), 0);
    assert_eq!(definite.min_content().main, 11.0);
    assert_eq!(definite.min_content().main, 11.0);
    assert_eq!(TEST_MEASURE_CALLS.get(), 1);
    assert_eq!(definite.max_content().main, 23.0);
    assert_eq!(definite.max_content().main, 23.0);
    assert_eq!(TEST_MEASURE_CALLS.get(), 2);
    assert_eq!(definite.available_content().main, 37.0);
    assert_eq!(definite.available_content().main, 37.0);
    assert_eq!(TEST_MEASURE_CALLS.get(), 3);

    TEST_MEASURE_CALLS.set(0);
    let mut intrinsic = probes(&tree, &mut state, AvailableSpace::MinContent);
    assert_eq!(intrinsic.available_content().main, 23.0);
    assert_eq!(intrinsic.available_content().main, 23.0);
    assert_eq!(TEST_MEASURE_CALLS.get(), 1);
  }

  #[test]
  fn flex_base_size_skips_unconsumed_intrinsic_probes() {
    let axes = row_axes(flex_wrap::T::NOWRAP);
    let mut items = [item(0.0, 0.0)];
    items[0].min_size.width = Some(0.0);
    let tree = TestTree;
    let mut state = TestState::default();

    TEST_MEASURE_CALLS.set(0);
    determine_flex_base_sizes(
      &tree,
      &mut state,
      &mut items,
      axes,
      ContainerInner::new(Size::new(Some(100.0), Some(20.0)), true),
      Size::new(
        AvailableSpace::Definite(37.0),
        AvailableSpace::Definite(20.0),
      ),
      Some(100.0),
      true,
      false,
      true,
      None,
    );

    assert_eq!(items[0].flex_basis, 23.0);
    assert_eq!(TEST_MEASURE_CALLS.get(), 1);

    let fit_content_base_sizes = |items: &mut [FlexItem<TestRef>], state: &mut TestState| {
      determine_flex_base_sizes(
        &tree,
        state,
        items,
        axes,
        ContainerInner::new(Size::new(None, Some(20.0)), true),
        Size::new(
          AvailableSpace::Definite(37.0),
          AvailableSpace::Definite(20.0),
        ),
        None,
        false,
        true,
        true,
        None,
      );
    };
    let mut items = [item(0.0, 0.0)];
    items[0].min_size.width = Some(0.0);
    let mut state = TestState::default();
    TEST_MEASURE_CALLS.set(0);
    fit_content_base_sizes(&mut items, &mut state);
    assert_eq!(items[0].max_content_contribution, 23.0);
    assert!(items[0].min_content_deferred);
    assert_eq!(TEST_MEASURE_CALLS.get(), 1);
    let auto_main = |items: &[FlexItem<TestRef>], available: f32| {
      determine_auto_main_size(
        items,
        None,
        row_axes(flex_wrap::T::NOWRAP),
        0.0,
        true,
        false,
        AvailableSpace::Definite(available),
        0.0,
        None,
        None,
      )
    };
    assert_eq!(auto_main(&items, 37.0), 23.0);
    assert_eq!(TEST_MEASURE_CALLS.get(), 1);
    resolve_deferred_min_content_contributions(
      &tree,
      &mut state,
      &mut items,
      axes,
      ContainerInner::new(Size::new(None, Some(20.0)), true),
      Size::new(
        AvailableSpace::Definite(20.0),
        AvailableSpace::Definite(20.0),
      ),
      true,
    );
    assert!(!items[0].min_content_deferred);
    assert_eq!(items[0].min_content_contribution, 11.0);
    assert_eq!(TEST_MEASURE_CALLS.get(), 2);
    assert_eq!(auto_main(&items, 20.0), 20.0);
    assert_eq!(auto_main(&items, 5.0), 11.0);

    let mut items = [item(0.0, 0.0)];
    items[0].min_size.width = Some(0.0);
    items[0].preferred_size.width = Some(10.0);
    let mut state = TestState::default();
    TEST_MEASURE_CALLS.set(0);
    fit_content_base_sizes(&mut items, &mut state);
    assert_eq!(
      [
        items[0].min_content_contribution,
        items[0].max_content_contribution
      ],
      [10.0, 10.0]
    );
    assert!(!items[0].min_content_deferred);
    assert_eq!(TEST_MEASURE_CALLS.get(), 0);
  }

  #[test]
  fn main_contribution_caps_and_floors_only_at_a_definite_flex_basis() {
    let axes = row_axes(flex_wrap::T::NOWRAP);
    let mut capped = item(15.0, 0.0);
    assert_eq!(
      [
        main_contribution(&capped, axes, 23.0),
        main_contribution(&capped, axes, 11.0)
      ],
      [15.0, 11.0]
    );
    assert_eq!(content_free_main_contribution(&capped, axes), None);
    capped.flex_shrink = 0.0;
    assert_eq!(content_free_main_contribution(&capped, axes), Some(15.0));

    capped.flex_basis_definite = false;
    assert_eq!(main_contribution(&capped, axes, 11.0), 11.0);
    capped.preferred_size.width = Some(10.0);
    assert_eq!(content_free_main_contribution(&capped, axes), Some(10.0));

    let mut growable = item(10.0, 0.0);
    growable.flex_grow = 1.0;
    growable.preferred_size.width = Some(10.0);
    assert_eq!(content_free_main_contribution(&growable, axes), Some(10.0));
  }

  #[test]
  fn block_axis_auto_main_size_is_one_line_under_any_constraint() {
    let mut items = vec![item(10.0, 5.0), item(20.0, 7.0)];
    items[0].margin.bottom = 3.0;
    items[0].min_content_contribution = 8.0;
    items[1].min_content_contribution = 15.0;
    items[0].max_content_contribution = 12.0;
    items[1].max_content_contribution = 24.0;
    let axes = flex_axes(
      flex_direction::T::Column,
      flex_wrap::T::WRAP,
      direction::T::Ltr,
    );
    for single_line in [false, true] {
      for available_main in [
        AvailableSpace::MinContent,
        AvailableSpace::MaxContent,
        AvailableSpace::Definite(10.0),
        AvailableSpace::Definite(100.0),
      ] {
        assert_eq!(
          determine_auto_main_size(
            &items,
            None,
            axes,
            2.0,
            single_line,
            true,
            available_main,
            1.0,
            None,
            None
          ),
          36.0,
          "{available_main:?}, single line {single_line}"
        );
      }
    }
  }

  #[test]
  fn content_flex_basis_ignores_a_definite_available_main_size() {
    let axes = row_axes(flex_wrap::T::NOWRAP);
    let tree = TestTree;

    for available in [11.0, 37.0, 400.0] {
      let mut items = [item(0.0, 0.0)];
      items[0].min_size.width = Some(0.0);
      let mut state = TestState::default();
      determine_flex_base_sizes(
        &tree,
        &mut state,
        &mut items,
        axes,
        ContainerInner::new(Size::new(Some(available), Some(20.0)), true),
        Size::new(
          AvailableSpace::Definite(available),
          AvailableSpace::Definite(20.0),
        ),
        Some(available),
        true,
        true,
        true,
        None,
      );

      assert_eq!(
        items[0].flex_basis, 23.0,
        "a content flex basis stays max-content under {available}px of available main space"
      );
    }
  }

  #[test]
  fn explicit_cross_elision_retains_alignment_and_exported_baselines() {
    let mut items = [item(10.0, 0.0), item(10.0, 0.0), item(10.0, 0.0)];
    for (item, cross) in items.iter_mut().zip([20.0, 22.0, 24.0]) {
      item.preferred_size.height = Some(cross);
      item.preferred_definite.height = true;
    }
    items[0].min_size.height = Some(21.0);
    items[1].align_self = AlignFlags::BASELINE;
    items[2].max_size.height = Some(23.0);

    configure_measurement(22.0, Some(7.0));
    measure_cross(&mut items, flex_wrap::T::WRAP, 50.0);

    assert_eq!(TEST_MEASURE_CALLS.get(), 1);
    assert_eq!(
      items.each_ref().map(|item| item.hypothetical_cross),
      [21.0, 22.0, 23.0]
    );
    assert_eq!(items[0].measured_baseline, None);
    assert_eq!(items[1].measured_baseline, Some(7.0));
    assert_eq!(items[1].baseline, 7.0);
    assert_eq!(items[2].measured_baseline, None);

    let fallback = || {
      let mut items = [item(10.0, 0.0), item(10.0, 0.0)];
      items[0].preferred_size.height = Some(18.0);
      items[1].preferred_size.height = Some(19.0);
      items
    };
    let mut committed = fallback();
    configure_measurement(18.0, Some(6.0));
    measure_cross(&mut committed, flex_wrap::T::WRAP, 50.0);
    assert_eq!(TEST_MEASURE_CALLS.get(), 0);
    assert_eq!(committed[0].measured_baseline, None);

    let mut read = fallback();
    configure_measurement(18.0, Some(6.0));
    measure_cross_reading_first_baseline(&mut read, flex_wrap::T::WRAP, 50.0);
    assert_eq!(TEST_MEASURE_CALLS.get(), 1);
    assert_eq!(read[0].measured_baseline, Some(6.0));
    assert_eq!(read[1].measured_baseline, None);
  }

  #[test]
  fn intrinsic_cross_constraints_keep_the_child_probe() {
    let mut items = [item(10.0, 0.0), item(10.0, 0.0), item(10.0, 0.0)];
    for item in &mut items {
      item.preferred_size.height = Some(10.0);
      item.preferred_definite.height = true;
    }
    items[1].intrinsic = crate::layout_engine::compute::util::IntrinsicTags::new(
      Size::new(&StyleSize::Auto, &StyleSize::Auto),
      Size::new(&StyleSize::Auto, &StyleSize::MinContent),
      Size::new(&MaxSize::none(), &MaxSize::none()),
    );
    items[2].intrinsic = crate::layout_engine::compute::util::IntrinsicTags::new(
      Size::new(&StyleSize::Auto, &StyleSize::Auto),
      Size::new(&StyleSize::Auto, &StyleSize::Auto),
      Size::new(&MaxSize::none(), &MaxSize::MaxContent),
    );

    configure_measurement(25.0, None);
    measure_cross(&mut items, flex_wrap::T::WRAP, 50.0);

    assert_eq!(TEST_MEASURE_CALLS.get(), 2);
    assert_eq!(
      items.each_ref().map(|item| item.hypothetical_cross),
      [10.0, 25.0, 25.0]
    );
  }

  #[test]
  fn definite_nowrap_stretch_elides_only_overwritten_cross_probes() {
    let axes = row_axes(flex_wrap::T::NOWRAP);
    let stretched = || {
      let mut items = [item(10.0, 0.0), item(10.0, 0.0), item(10.0, 0.0)];
      items[1].margin.top = 2.0;
      items[1].margin.bottom = 3.0;
      items[1].max_size.height = Some(30.0);
      items
    };
    let mut lines = [test_line(3, 0.0)];

    let mut committed = stretched();
    configure_measurement(13.0, Some(5.0));
    measure_cross(&mut committed, flex_wrap::T::NOWRAP, 40.0);
    assert_eq!(TEST_MEASURE_CALLS.get(), 0);
    assert_eq!(
      committed.each_ref().map(|item| item.hypothetical_cross),
      [40.0, 30.0, 40.0]
    );
    assert_eq!(committed[0].measured_baseline, None);

    let mut items = stretched();
    configure_measurement(13.0, Some(5.0));
    measure_cross_reading_first_baseline(&mut items, flex_wrap::T::NOWRAP, 40.0);
    assert_eq!(TEST_MEASURE_CALLS.get(), 1);
    assert_eq!(
      items.each_ref().map(|item| item.hypothetical_cross),
      [13.0, 30.0, 40.0]
    );
    assert_eq!(items[0].measured_baseline, Some(5.0));
    calculate_line_cross_sizes(&items, &mut lines, axes, flex_wrap::T::NOWRAP, Some(40.0));
    determine_used_cross_sizes(&mut items, &lines, axes, Some(true));
    assert_eq!(
      items.each_ref().map(|item| item.target_cross),
      [40.0, 30.0, 40.0]
    );
  }

  #[test]
  fn auto_cross_keeps_height_for_width_probes_when_lines_need_content_size() {
    let mut items = [item(10.0, 0.0), item(20.0, 0.0)];

    configure_measurement(17.0, None);
    measure_cross(&mut items, flex_wrap::T::WRAP, 40.0);

    assert_eq!(TEST_MEASURE_CALLS.get(), 2);
    assert_eq!(
      items.each_ref().map(|item| item.hypothetical_cross),
      [17.0, 17.0]
    );
  }

  #[test]
  fn physical_edge_helpers_cover_reversed_axes() {
    let mut edges = Edges::ZERO;
    set_flow_start(&mut edges, Axis::Horizontal, true, 1.0);
    set_flow_start(&mut edges, Axis::Vertical, true, 2.0);
    set_flow_end(&mut edges, Axis::Horizontal, true, 3.0);
    set_flow_end(&mut edges, Axis::Vertical, true, 4.0);
    assert_eq!(
      [edges.left, edges.right, edges.top, edges.bottom],
      [3.0, 1.0, 4.0, 2.0]
    );
  }

  #[test]
  fn alignment_distribution_covers_reverse_and_overflow_rules() {
    use AlignFlags as A;

    assert_dist!(A::START, 12.0, 2, false, (0.0, 0.0));
    assert_dist!(A::START, 12.0, 2, true, (12.0, 0.0));
    assert_dist!(A::END, 12.0, 2, false, (12.0, 0.0));
    assert_dist!(A::END, 12.0, 2, true, (0.0, 0.0));
    assert_dist!(A::FLEX_END, 12.0, 2, false, (12.0, 0.0));
    assert_dist!(A::CENTER, 12.0, 2, false, (6.0, 0.0));
    assert_dist!(A::SPACE_BETWEEN, 12.0, 3, false, (0.0, 6.0));
    assert_dist!(A::SPACE_AROUND, 12.0, 3, false, (2.0, 4.0));
    assert_dist!(A::SPACE_EVENLY, 12.0, 3, false, (3.0, 3.0));
    assert_dist!(A::SPACE_AROUND, -12.0, 3, false, (0.0, 0.0));
    assert_dist!(A::SPACE_EVENLY, -12.0, 3, true, (-12.0, 0.0));
    assert_dist!(A::CENTER, -12.0, 3, false, (-6.0, 0.0));
    assert_dist!(A::SPACE_BETWEEN, -12.0, 3, false, (0.0, 0.0));
    assert_dist!(A::CENTER, 12.0, 0, false, (0.0, 0.0));
  }

  #[test]
  fn relative_offsets_respect_direction_and_opposing_edges() {
    let opposing = Edges {
      left: Some(7.0),
      right: Some(11.0),
      top: None,
      bottom: Some(5.0),
    };
    assert_eq!(
      [
        relative_offset(opposing, direction::T::Ltr),
        relative_offset(opposing, direction::T::Rtl)
      ],
      [Point::new(7.0, -5.0), Point::new(-11.0, -5.0)]
    );
  }

  #[test]
  fn intrinsic_line_helpers_cover_empty_min_max_and_definite_constraints() {
    let axes = row_axes(flex_wrap::T::WRAP);
    assert!(
      collect_flex_lines::<TestRef>(
        &[],
        flex_wrap::T::WRAP,
        AvailableSpace::Definite(10.0),
        0.0,
        axes
      )
      .is_empty()
    );

    let mut items = vec![item(10.0, 5.0), item(20.0, 7.0)];
    items[0].min_content_contribution = 8.0;
    items[1].min_content_contribution = 15.0;
    items[0].max_content_contribution = 12.0;
    items[1].max_content_contribution = 24.0;
    let lines = collect_flex_lines(
      &items,
      flex_wrap::T::WRAP,
      AvailableSpace::MinContent,
      2.0,
      axes,
    );
    assert_eq!(lines.len(), 2);
    for (name, single_line, available_main, expected) in [
      ("min content, wrap", false, AvailableSpace::MinContent, 16.0),
      (
        "min content, nowrap",
        true,
        AvailableSpace::MinContent,
        26.0,
      ),
      ("max content", false, AvailableSpace::MaxContent, 39.0),
      (
        "definite above max",
        false,
        AvailableSpace::Definite(100.0),
        39.0,
      ),
      (
        "definite between",
        false,
        AvailableSpace::Definite(20.0),
        21.0,
      ),
      (
        "definite below min, wrap",
        false,
        AvailableSpace::Definite(10.0),
        16.0,
      ),
      (
        "definite below min, nowrap",
        true,
        AvailableSpace::Definite(10.0),
        26.0,
      ),
    ] {
      assert_eq!(
        determine_auto_main_size(
          &items,
          None,
          row_axes(flex_wrap::T::NOWRAP),
          2.0,
          single_line,
          false,
          available_main,
          1.0,
          None,
          None
        ),
        expected,
        "{name}"
      );
    }
    assert_eq!(
      determine_auto_main_size::<TestRef>(
        &[],
        None,
        row_axes(flex_wrap::T::NOWRAP),
        2.0,
        false,
        false,
        AvailableSpace::Definite(10.0),
        1.0,
        None,
        None
      ),
      1.0
    );
  }

  #[test]
  fn baseline_and_cross_alignment_cover_auto_margin_overflow_and_reversal() {
    let normal = row_axes(flex_wrap::T::WRAP);
    let reversed = row_axes(flex_wrap::T::WRAP_REVERSE);
    let mut baseline_items = vec![item(10.0, 20.0), item(10.0, 15.0)];
    baseline_items[0].align_self = AlignFlags::BASELINE;
    baseline_items[0].baseline = 12.0;
    baseline_items[0].margin = Edges {
      top: 2.0,
      bottom: 1.0,
      ..Edges::ZERO
    };
    baseline_items[1].align_self = AlignFlags::BASELINE;
    baseline_items[1].baseline = 5.0;
    baseline_items[1].margin = Edges {
      top: 1.0,
      bottom: 3.0,
      ..Edges::ZERO
    };
    let mut lines = [test_line(2, 0.0)];
    calculate_line_cross_sizes(
      &baseline_items,
      &mut lines,
      normal,
      flex_wrap::T::WRAP,
      None,
    );
    assert_eq!(lines[0].cross_size, 27.0);

    let mut positive_auto = item(10.0, 10.0);
    positive_auto.margin_auto = crate::layout_engine::compute::util::EdgeMask::from_edges(Edges {
      left: false,
      right: false,
      top: false,
      bottom: true,
    });
    let positive_auto = align_one_cross(positive_auto, normal, 20.0);
    assert_eq!(positive_auto.margin.bottom, 10.0);

    let mut overflowing_auto = item(10.0, 30.0);
    overflowing_auto.margin_auto =
      crate::layout_engine::compute::util::EdgeMask::from_edges(Edges {
        left: false,
        right: false,
        top: false,
        bottom: true,
      });
    let overflowing_auto = align_one_cross(overflowing_auto, reversed, 20.0);
    assert_eq!(overflowing_auto.margin.bottom, -10.0);

    let mut baseline = item(10.0, 20.0);
    baseline.align_self = AlignFlags::BASELINE;
    baseline.baseline = 8.0;
    let baseline = align_one_cross(baseline, reversed, 40.0);
    assert_eq!(baseline.cross_position, 0.0);

    let mut end = item(10.0, 20.0);
    end.align_self = AlignFlags::END;
    let normal_end = align_one_cross(end, normal, 40.0);
    assert_eq!(normal_end.cross_position, 20.0);

    let mut end = item(10.0, 20.0);
    end.align_self = AlignFlags::END;
    let reversed_end = align_one_cross(end, reversed, 40.0);
    assert_eq!(reversed_end.cross_position, 0.0);
  }

  #[test]
  fn absolute_static_cross_alignment_uses_logical_start_and_end() {
    let wrap = flex_wrap::T::WRAP;
    let wrap_reverse = flex_wrap::T::WRAP_REVERSE;

    let origin = Point::new(5.0, 7.0);
    let end = Point::new(5.0, 47.0);
    assert_eq!(static_cross(AlignFlags::START, wrap), origin);
    assert_eq!(static_cross(AlignFlags::START, wrap_reverse), origin);
    assert_eq!(static_cross(AlignFlags::END, wrap), end);
    assert_eq!(static_cross(AlignFlags::END, wrap_reverse), end);
    assert_eq!(static_cross(AlignFlags::FLEX_END, wrap), end);
  }
}
