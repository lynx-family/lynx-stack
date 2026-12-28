// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Leaf layout for the engine's two closed content paths.

use stylo::computed_values::box_sizing;

use super::util::{
  apply_aspect_ratio, apply_box_sizing, auto_edges_to_zero, clamp, has_content_based_minimum,
  padding_box_end, ratio_project, resolve_border, resolve_margins, resolve_max_sizes,
  resolve_padding, resolve_size, subtract_available_space, used_aspect_ratio,
};
use crate::layout_engine::geometry::{Edges, Point, Size};
use crate::layout_engine::style::CoreStyle;
use crate::layout_engine::style::containment::{ContainedAxes, contained_axes};
use crate::layout_engine::tree::{
  AvailableSpace, LayoutGoal, LayoutInput, LayoutOutput, RequestedAxis, SizingMode,
};

pub fn compute_leaf_layout<Style: CoreStyle>(
  input: LayoutInput,
  style: &Style,
  natural_size: NaturalSize,
) -> LayoutOutput {
  let contained = contained_axes(style.containment(), style);
  let natural_aspect_ratio = if contained.any() {
    None
  } else {
    natural_size.aspect_ratio()
  };
  compute_leaf_layout_with_measurement(
    input,
    style,
    contained,
    natural_aspect_ratio,
    false,
    |measure_input| natural_size.measure(measure_input),
  )
}

#[allow(clippy::too_many_lines)]
#[expect(
  clippy::float_cmp,
  reason = "the clamp returns its input unless a limit applies"
)]
pub(crate) fn compute_leaf_layout_with_measurement<Style, Measure>(
  input: LayoutInput,
  style: &Style,
  contained: ContainedAxes,
  natural_aspect_ratio: Option<f32>,
  requires_known_measurement: bool,
  mut measure: Measure,
) -> LayoutOutput
where
  Style: CoreStyle,
  Measure: FnMut(LeafMeasureInput) -> LeafMetrics,
{
  let measurement_axis = match input.goal {
    LayoutGoal::Measure(axis) => Some(axis),
    LayoutGoal::Commit { .. } => None,
  };

  let LeafSizing {
    border,
    padding_border_size,
    content_origin,
    mut node_size,
    min_size,
    max_size,
    aspect_ratio,
    content_minimum_cap,
  } = resolve_leaf_sizing(
    input,
    style,
    natural_aspect_ratio,
    requires_known_measurement,
  );

  node_size = clamp_resolved_size(
    node_size,
    input.known_dimensions,
    min_size,
    max_size,
    padding_border_size,
  );

  let mut measure_contents = |known_dimensions, available_space, goal| {
    if let Some(contents) = contained.all() {
      return LeafMetrics::new(contents);
    }
    let mut measurement = measure(LeafMeasureInput::new(
      known_dimensions,
      available_space,
      goal,
    ));
    if let Some(width) = contained.width() {
      measurement.size.width = width;
    }
    if let Some(height) = contained.height() {
      measurement.size.height = height;
      measurement.first_baseline = None;
      measurement.last_baseline = None;
    }
    measurement
  };
  let baseline_requested = input.reads_first_baseline || input.reads_last_baseline;
  if let (Some(cap), Some(width), Some(height)) =
    (content_minimum_cap.width, node_size.width, node_size.height)
    && (measurement_axis != Some(RequestedAxis::Vertical) || baseline_requested)
  {
    let content_height = (height - padding_border_size.height).max(0.0);
    let contents = measure_contents(
      Size::new(None, Some(content_height)),
      Size::new(
        AvailableSpace::MinContent,
        AvailableSpace::Definite(content_height),
      ),
      LayoutGoal::Measure(RequestedAxis::Horizontal),
    );
    let minimum = contents.size.width.max(0.0) + padding_border_size.width;
    node_size.width = Some(width.max(minimum.min(cap)));
  }

  let answers_without_contents = match measurement_axis {
    Some(RequestedAxis::Horizontal) => !baseline_requested,
    Some(RequestedAxis::Vertical) => !baseline_requested && content_minimum_cap.height.is_none(),
    Some(RequestedAxis::Both) | None => false,
  };
  if (answers_without_contents || (!requires_known_measurement && !contained.any()))
    && node_size.width.is_some()
    && node_size.height.is_some()
  {
    let size = finalize_size(
      node_size.unwrap_or(Size::ZERO),
      input.known_dimensions,
      min_size,
      max_size,
      padding_border_size,
    );
    return LayoutOutput::new(
      size,
      padding_box_end(size.zip_map(padding_border_size, f32::max), border),
    );
  }

  let margin = auto_edges_to_zero(resolve_margins(style.margin(), input.parent_size.width));
  let mut measure_known_dimensions = Size::new(
    node_size
      .width
      .map(|width| (width - padding_border_size.width).max(0.0)),
    node_size
      .height
      .map(|height| (height - padding_border_size.height).max(0.0)),
  );
  if let Some(width) = contained.width() {
    measure_known_dimensions.width.get_or_insert(width);
  }
  if let Some(height) = contained.height() {
    measure_known_dimensions.height.get_or_insert(height);
  }
  let available_space = Size::new(
    measurement_available_space(
      measure_known_dimensions.width,
      input.available_space.width,
      margin.horizontal_sum(),
      padding_border_size.width,
      min_size.width,
      max_size.width,
    ),
    measurement_available_space(
      measure_known_dimensions.height,
      input.available_space.height,
      margin.vertical_sum(),
      padding_border_size.height,
      min_size.height,
      max_size.height,
    ),
  );

  let mut measurement = measure_contents(measure_known_dimensions, available_space, input.goal);
  let originally_indefinite = Size::new(node_size.width.is_none(), node_size.height.is_none());
  if requires_known_measurement
    && originally_indefinite.width
    && measurement_axis != Some(RequestedAxis::Horizontal)
  {
    let measured_width = measurement.size.width.max(0.0) + padding_border_size.width;
    let limited_width =
      clamp(measured_width, min_size.width, max_size.width).max(padding_border_size.width);
    if limited_width != measured_width {
      node_size.width = Some(limited_width);
      let content_width = limited_width - padding_border_size.width;
      measure_known_dimensions.width = Some(content_width);
      measurement = measure_contents(
        measure_known_dimensions,
        Size::new(
          AvailableSpace::Definite(content_width),
          available_space.height,
        ),
        input.goal,
      );
    }
  }
  let measured_content = measurement.size;
  debug_assert!(
    measured_content.width.is_finite() && measured_content.height.is_finite(),
    "leaf measurements must be finite"
  );

  let measured_border_box = Size::new(
    measured_content.width.max(0.0) + padding_border_size.width,
    measured_content.height.max(0.0) + padding_border_size.height,
  );
  node_size = clamp_resolved_size(
    node_size.or(measured_border_box.map(Some)),
    input.known_dimensions,
    min_size,
    max_size,
    padding_border_size,
  );
  node_size = apply_measured_aspect_ratio(
    node_size,
    originally_indefinite,
    aspect_ratio,
    padding_border_size,
  );

  let mut size = finalize_size(
    node_size.unwrap_or(measured_border_box),
    input.known_dimensions,
    min_size,
    max_size,
    padding_border_size,
  );
  if let Some(cap) = content_minimum_cap.height {
    size.height = size.height.max(measured_border_box.height.min(cap));
  }

  let content_size = padding_box_end(size.zip_map(measured_border_box, f32::max), border);
  let from_border_box =
    |baseline: Option<f32>| baseline.map(|baseline| content_origin.y + baseline);
  LayoutOutput::new(size, content_size)
    .with_first_baseline(from_border_box(measurement.first_baseline))
    .with_last_baseline(from_border_box(measurement.last_baseline))
}

#[cfg(feature = "layout-test-utils")]
#[doc(hidden)]
pub fn compute_leaf_layout_with_measurement_for_testing<Style, Measure>(
  input: LayoutInput,
  style: &Style,
  measure: Measure,
) -> LayoutOutput
where
  Style: CoreStyle,
  Measure: FnMut(LeafMeasureInput) -> LeafMetrics,
{
  compute_leaf_layout_with_measurement(
    input,
    style,
    contained_axes(style.containment(), style),
    None,
    true,
    measure,
  )
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
#[non_exhaustive]
pub struct LeafMeasureInput {
  pub known_dimensions: Size<Option<f32>>,
  pub available_space: Size<AvailableSpace>,
  pub goal: LayoutGoal,
}

impl LeafMeasureInput {
  #[must_use]
  pub(crate) const fn new(
    known_dimensions: Size<Option<f32>>,
    available_space: Size<AvailableSpace>,
    goal: LayoutGoal,
  ) -> Self {
    Self {
      known_dimensions,
      available_space,
      goal,
    }
  }
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
#[non_exhaustive]
pub struct NaturalSize {
  dimensions: Size<Option<f32>>,
  aspect_ratio: Option<f32>,
}

impl NaturalSize {
  pub const NONE: Self = Self {
    dimensions: Size::NONE,
    aspect_ratio: None,
  };

  #[must_use]
  pub(crate) fn new(dimensions: Size<Option<f32>>, aspect_ratio: Option<f32>) -> Self {
    Self {
      dimensions: dimensions.map(sanitize_dimension),
      aspect_ratio: sanitize_ratio(aspect_ratio),
    }
  }

  #[must_use]
  pub fn from_size(size: Size<f32>) -> Self {
    Self::new(
      Size::new(Some(size.width), Some(size.height)),
      ratio_from_dimensions(size.width, size.height),
    )
  }

  #[must_use]
  pub const fn dimensions(self) -> Size<Option<f32>> {
    self.dimensions
  }

  #[must_use]
  pub(crate) const fn aspect_ratio(self) -> Option<f32> {
    self.aspect_ratio
  }

  fn measure(self, input: LeafMeasureInput) -> LeafMetrics {
    let natural = self.dimensions();
    let ratio = self.aspect_ratio();
    let size = apply_aspect_ratio(input.known_dimensions, ratio)
      .or(apply_aspect_ratio(natural, ratio))
      .unwrap_or(Size::ZERO);
    LeafMetrics::new(size)
  }
}

impl From<Size<f32>> for NaturalSize {
  fn from(size: Size<f32>) -> Self {
    Self::from_size(size)
  }
}

fn sanitize_dimension(value: Option<f32>) -> Option<f32> {
  value.filter(|value| value.is_finite() && *value >= 0.0)
}

fn sanitize_ratio(value: Option<f32>) -> Option<f32> {
  value.filter(|value| value.is_finite() && *value > 0.0)
}

fn ratio_from_dimensions(width: f32, height: f32) -> Option<f32> {
  sanitize_ratio((height > 0.0).then_some(width / height))
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
#[non_exhaustive]
pub struct LeafMetrics {
  pub size: Size<f32>,
  pub first_baseline: Option<f32>,
  pub last_baseline: Option<f32>,
}

impl LeafMetrics {
  #[must_use]
  pub fn new(size: Size<f32>) -> Self {
    Self {
      size,
      first_baseline: None,
      last_baseline: None,
    }
  }

  #[must_use]
  pub fn with_first_baseline(mut self, first_baseline: Option<f32>) -> Self {
    self.first_baseline = first_baseline;
    self
  }

  #[must_use]
  pub fn with_last_baseline(mut self, last_baseline: Option<f32>) -> Self {
    self.last_baseline = last_baseline;
    self
  }
}

impl From<Size<f32>> for LeafMetrics {
  fn from(size: Size<f32>) -> Self {
    Self::new(size)
  }
}

fn apply_measured_aspect_ratio(
  mut size: Size<Option<f32>>,
  originally_indefinite: Size<bool>,
  aspect_ratio: PreferredAspectRatio,
  padding_border_size: Size<f32>,
) -> Size<Option<f32>> {
  let Some((ratio, sizing_box)) = aspect_ratio.components() else {
    return size;
  };
  if !originally_indefinite.width || !originally_indefinite.height || !ratio.is_finite() {
    return size;
  }

  let sizing_width = sizing_box_axis(
    size.width.unwrap_or(0.0),
    padding_border_size.width,
    sizing_box,
  );
  size.height = Some(border_box_axis(
    sizing_width / ratio,
    padding_border_size.height,
    sizing_box,
  ));
  size
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct PreferredAspectRatio(f32);

impl PreferredAspectRatio {
  const NONE: Self = Self(0.0);

  fn content_box(ratio: f32) -> Self {
    debug_assert!(ratio.is_finite() && ratio > 0.0);
    Self(ratio)
  }

  fn border_box(ratio: f32) -> Self {
    debug_assert!(ratio.is_finite() && ratio > 0.0);
    Self(-ratio)
  }

  #[inline]
  fn components(self) -> Option<(f32, box_sizing::T)> {
    if self.0 > 0.0 {
      Some((self.0, box_sizing::T::ContentBox))
    } else if self.0 < 0.0 {
      Some((-self.0, box_sizing::T::BorderBox))
    } else {
      None
    }
  }
}

struct LeafSizing {
  border: Edges<f32>,
  padding_border_size: Size<f32>,
  content_origin: Point<f32>,
  node_size: Size<Option<f32>>,
  min_size: Size<Option<f32>>,
  max_size: Size<Option<f32>>,
  aspect_ratio: PreferredAspectRatio,
  content_minimum_cap: Size<Option<f32>>,
}

#[inline(always)]
#[allow(
  clippy::inline_always,
  reason = "keeps the compact leaf sizing state in its caller on the measured hot path"
)]
fn resolve_leaf_sizing(
  input: LayoutInput,
  style: &impl CoreStyle,
  natural_aspect_ratio: Option<f32>,
  has_contents: bool,
) -> LeafSizing {
  let inline_basis = input.parent_size.width;
  let padding = resolve_padding(style.padding(), inline_basis);
  let border = resolve_border(&style.border());
  let padding_border_size = Size::new(
    padding.horizontal_sum() + border.horizontal_sum(),
    padding.vertical_sum() + border.vertical_sum(),
  );
  let content_origin = Point::new(border.left + padding.left, border.top + padding.top);
  let box_sizing = style.box_sizing();

  let (node_size, min_size, max_size, aspect_ratio, content_minimum_cap) = match input.sizing_mode {
    SizingMode::IgnoreSizeStyles => (
      input.known_dimensions,
      Size::NONE,
      Size::NONE,
      PreferredAspectRatio::NONE,
      Size::NONE,
    ),
    SizingMode::ApplySizeStyles => {
      let aspect_ratio = preferred_aspect_ratio(style, natural_aspect_ratio, box_sizing);

      let style_size = resolve_size(style.size(), input.parent_size);
      let mut min_size = apply_box_sizing(
        resolve_size(style.min_size(), input.parent_size),
        box_sizing,
        padding_border_size,
      );
      let mut max_size = apply_box_sizing(
        resolve_max_sizes(style.max_size(), input.parent_size),
        box_sizing,
        padding_border_size,
      );
      let preferred_size = input.known_dimensions.or(apply_box_sizing(
        style_size,
        box_sizing,
        padding_border_size,
      ));
      if let Some((ratio, sizing_box)) = aspect_ratio.components()
        && preferred_size.width.is_none()
        && preferred_size.height.is_none()
      {
        let own_width = (min_size.width, max_size.width);
        let transfer = |height: f32| {
          let width = ratio_project(
            height,
            ratio,
            false,
            sizing_box,
            padding_border_size.height,
            padding_border_size.width,
          );
          clamp(width, own_width.0, own_width.1)
        };
        min_size.width = min_size.height.map(transfer).or(min_size.width);
        max_size.width = max_size.height.map(transfer).or(max_size.width);
      }
      let has_ratio = has_contents && aspect_ratio.components().is_some();
      let content_minimum_cap = content_minimum_cap(style, has_ratio, preferred_size, max_size);
      let min_max_definite = min_size.zip_map(max_size, |min, max| match (min, max) {
        (Some(min), Some(max)) if max <= min => Some(min),
        _ => None,
      });
      let preferred_border_box = clamp_resolved_size(
        preferred_size.or(min_max_definite),
        input.known_dimensions,
        min_size,
        max_size,
        padding_border_size,
      );
      let ratio_applied_border_box =
        aspect_ratio
          .components()
          .map_or(preferred_border_box, |(ratio, sizing_box)| {
            let ratio_box =
              border_box_to_sizing_box(preferred_border_box, sizing_box, padding_border_size);
            apply_box_sizing(
              apply_aspect_ratio(ratio_box, Some(ratio)),
              sizing_box,
              padding_border_size,
            )
          });

      (
        input.known_dimensions.or(ratio_applied_border_box),
        min_size,
        max_size,
        aspect_ratio,
        content_minimum_cap,
      )
    }
  };

  LeafSizing {
    border,
    padding_border_size,
    content_origin,
    node_size,
    min_size,
    max_size,
    aspect_ratio,
    content_minimum_cap,
  }
}

fn content_minimum_cap(
  style: &impl CoreStyle,
  has_ratio: bool,
  preferred: Size<Option<f32>>,
  max: Size<Option<f32>>,
) -> Size<Option<f32>> {
  if !has_ratio {
    return Size::NONE;
  }
  let follows_ratio = Size::new(
    preferred.width.is_none() && preferred.height.is_some(),
    preferred.height.is_none(),
  );
  let has_minimum = has_content_based_minimum(style);
  let cap = |applies: bool, max: Option<f32>| applies.then(|| max.unwrap_or(f32::INFINITY));
  Size::new(
    cap(follows_ratio.width && has_minimum.width, max.width),
    cap(follows_ratio.height && has_minimum.height, max.height),
  )
}

fn preferred_aspect_ratio(
  style: &impl CoreStyle,
  natural_aspect_ratio: Option<f32>,
  box_sizing: box_sizing::T,
) -> PreferredAspectRatio {
  let specified = used_aspect_ratio(style);
  let is_auto = style.aspect_ratio().auto;
  let ratio = if is_auto {
    natural_aspect_ratio.or(specified)
  } else {
    specified
  };
  let Some(ratio) = ratio else {
    return PreferredAspectRatio::NONE;
  };
  if is_auto || box_sizing == box_sizing::T::ContentBox {
    PreferredAspectRatio::content_box(ratio)
  } else {
    PreferredAspectRatio::border_box(ratio)
  }
}

#[inline]
fn border_box_to_sizing_box(
  value: Size<Option<f32>>,
  box_sizing: box_sizing::T,
  padding_border_size: Size<f32>,
) -> Size<Option<f32>> {
  Size::new(
    value
      .width
      .map(|value| sizing_box_axis(value, padding_border_size.width, box_sizing)),
    value
      .height
      .map(|value| sizing_box_axis(value, padding_border_size.height, box_sizing)),
  )
}

#[inline]
fn sizing_box_axis(value: f32, padding_border: f32, box_sizing: box_sizing::T) -> f32 {
  if box_sizing == box_sizing::T::ContentBox {
    (value - padding_border).max(0.0)
  } else {
    value
  }
}

#[inline]
fn border_box_axis(value: f32, padding_border: f32, box_sizing: box_sizing::T) -> f32 {
  if box_sizing == box_sizing::T::ContentBox {
    value + padding_border
  } else {
    value
  }
}

fn clamp_resolved_size(
  value: Size<Option<f32>>,
  known_dimensions: Size<Option<f32>>,
  min_size: Size<Option<f32>>,
  max_size: Size<Option<f32>>,
  floor: Size<f32>,
) -> Size<Option<f32>> {
  Size::new(
    value.width.map(|value| {
      if known_dimensions.width.is_some() {
        value
      } else {
        clamp(value, min_size.width, max_size.width).max(floor.width)
      }
    }),
    value.height.map(|value| {
      if known_dimensions.height.is_some() {
        value
      } else {
        clamp(value, min_size.height, max_size.height).max(floor.height)
      }
    }),
  )
}

fn measurement_available_space(
  known_content_size: Option<f32>,
  available_space: AvailableSpace,
  margin: f32,
  content_box_inset: f32,
  min_size: Option<f32>,
  max_size: Option<f32>,
) -> AvailableSpace {
  if let Some(known) = known_content_size {
    return AvailableSpace::Definite(known);
  }

  let outer = subtract_available_space(available_space, margin);
  let constrained = match outer {
    AvailableSpace::Definite(value) => AvailableSpace::Definite(clamp(value, min_size, max_size)),
    intrinsic => intrinsic,
  };
  subtract_available_space(constrained, content_box_inset)
}

#[inline]
fn finalize_size(
  candidate: Size<f32>,
  known_dimensions: Size<Option<f32>>,
  min_size: Size<Option<f32>>,
  max_size: Size<Option<f32>>,
  padding_border_floor: Size<f32>,
) -> Size<f32> {
  Size::new(
    known_dimensions.width.unwrap_or_else(|| {
      clamp(candidate.width, min_size.width, max_size.width).max(padding_border_floor.width)
    }),
    known_dimensions.height.unwrap_or_else(|| {
      clamp(candidate.height, min_size.height, max_size.height).max(padding_border_floor.height)
    }),
  )
}

#[cfg(test)]
#[allow(clippy::float_cmp)]
mod tests {
  use stylo::values::computed::{
    AspectRatio, Contain, Display, Length, LengthPercentage, MaxSize, NonNegativeLengthPercentage,
    Size as StyleSize,
  };
  use stylo::values::generics::NonNegative;
  use stylo::values::generics::position::PreferredRatio;
  use stylo::values::generics::ratio::Ratio;

  use super::*;
  use crate::layout_engine::compute::compute_cached_layout;
  use crate::layout_engine::tree::{LayoutSlot, LayoutTree};

  #[derive(Default)]
  struct EmptyStyle;

  impl CoreStyle for EmptyStyle {
    fn display(&self) -> Display {
      Display::Flex
    }
  }

  struct RetainedArtifact {
    metrics: LeafMetrics,
    paint_data: Vec<u8>,
  }

  #[derive(Default)]
  struct ArtifactCache {
    committed: Option<RetainedArtifact>,
    probe: Option<RetainedArtifact>,
    shape_calls: usize,
  }

  struct CachingMeasurer<'a> {
    artifacts: &'a mut ArtifactCache,
  }

  impl CachingMeasurer<'_> {
    fn measure(&mut self, input: LeafMeasureInput) -> LeafMetrics {
      self.artifacts.shape_calls += 1;
      let (slot, paint_tag) = match input.goal {
        LayoutGoal::Commit { .. } => (&mut self.artifacts.committed, b'C'),
        LayoutGoal::Measure(_) => (&mut self.artifacts.probe, b'P'),
      };
      *slot = Some(RetainedArtifact {
        metrics: LeafMetrics::new(Size::new(40.0, 12.0)),
        paint_data: vec![paint_tag],
      });
      slot.as_ref().expect("artifact was just populated").metrics
    }
  }

  #[derive(Default)]
  struct LeafHostState {
    layout: LayoutSlot,
    artifacts: ArtifactCache,
  }

  impl LeafHostState {
    fn invalidate_content(&mut self) {
      self.layout.clear_layout_cache();
      self.artifacts.committed = None;
      self.artifacts.probe = None;
    }
  }

  #[derive(Debug, Default)]
  struct LeafTree;

  impl LayoutTree for LeafTree {
    type NodeId = ();
    type State = LeafHostState;
    type Style<'tree> = &'static EmptyStyle;
    type ChildIter<'tree> = core::iter::Empty<()>;

    fn children(&self, _node: ()) -> Self::ChildIter<'_> {
      core::iter::empty()
    }

    fn style(&self, _node: ()) -> Self::Style<'_> {
      &EmptyStyle
    }

    fn layout<'state>(&self, state: &'state Self::State, _node: ()) -> &'state LayoutSlot {
      &state.layout
    }

    fn layout_mut<'state>(
      &self,
      state: &'state mut Self::State,
      _node: (),
    ) -> &'state mut LayoutSlot {
      &mut state.layout
    }

    fn compute_layout(
      &self,
      _state: &mut Self::State,
      _node: (),
      _input: LayoutInput,
    ) -> LayoutOutput {
      unreachable!("leaf tests drive compute_cached_layout directly")
    }

    fn clear_layout_cache(&self, state: &mut Self::State, _node: ()) {
      state.invalidate_content();
    }
  }

  #[test]
  fn committed_artifact_survives_probes_and_box_cache_hits() {
    let tree = LeafTree;
    let mut state = LeafHostState::default();
    let commit_input = LayoutInput::commit(
      Size::NONE,
      Size::NONE,
      Size::MAX_CONTENT,
      Size::new(false, false),
    );

    let committed = compute_cached_layout(
      &tree,
      &mut state,
      (),
      commit_input,
      |_tree, state, (), input| {
        let mut measurer = CachingMeasurer {
          artifacts: &mut state.artifacts,
        };
        compute_leaf_layout_with_measurement(
          input,
          &EmptyStyle,
          contained_axes(EmptyStyle.containment(), &EmptyStyle),
          None,
          true,
          |input| measurer.measure(input),
        )
      },
    );
    assert_eq!(state.artifacts.shape_calls, 1);
    assert_eq!(
      state
        .artifacts
        .committed
        .as_ref()
        .expect("commit must retain a paint artifact")
        .paint_data,
      [b'C']
    );

    let probe_input = LayoutInput::measure(
      Size::NONE,
      Size::NONE,
      Size::MAX_CONTENT,
      RequestedAxis::Both,
    );
    let probe = {
      let mut probe_measurer = CachingMeasurer {
        artifacts: &mut state.artifacts,
      };
      compute_leaf_layout_with_measurement(
        probe_input,
        &EmptyStyle,
        contained_axes(EmptyStyle.containment(), &EmptyStyle),
        None,
        true,
        |input| probe_measurer.measure(input),
      )
    };
    assert_eq!(probe.size, committed.size);
    assert_eq!(state.artifacts.shape_calls, 2);
    assert_eq!(
      state
        .artifacts
        .committed
        .as_ref()
        .expect("probe must not evict the committed artifact")
        .paint_data,
      [b'C']
    );
    assert_eq!(
      state
        .artifacts
        .probe
        .as_ref()
        .expect("probe artifact must use its own slot")
        .paint_data,
      [b'P']
    );

    let cached = compute_cached_layout(
      &tree,
      &mut state,
      (),
      commit_input,
      |_tree, _state, (), _input| panic!("committed cache hit must skip shaping"),
    );
    assert_eq!(cached, committed);
    assert_eq!(state.artifacts.shape_calls, 2);
    assert!(state.artifacts.committed.is_some());

    state.invalidate_content();
    assert!(state.layout.layout_cache_is_empty());
    assert!(state.artifacts.committed.is_none());
    assert!(state.artifacts.probe.is_none());
  }

  #[test]
  fn natural_size_supplies_replaced_content_without_a_host_callback() {
    let output = compute_leaf_layout(
      LayoutInput::default(),
      &EmptyStyle,
      NaturalSize::from_size(Size::new(23.0, 9.0)),
    );

    assert_eq!(output.size, Size::new(23.0, 9.0));
    assert_eq!(output.first_baseline, None);
  }

  #[test]
  fn natural_size_derives_a_missing_axis_and_rejects_invalid_data() {
    let ratio_only = NaturalSize::new(Size::new(Some(40.0), None), Some(2.0));
    assert_eq!(
      ratio_only.measure(LeafMeasureInput::default()).size,
      Size::new(40.0, 20.0)
    );
    let natural_height = NaturalSize::new(Size::new(None, Some(11.0)), None);
    assert_eq!(
      natural_height
        .measure(LeafMeasureInput::new(
          Size::new(Some(22.0), None),
          Size::MAX_CONTENT,
          LayoutGoal::default(),
        ))
        .size,
      Size::new(22.0, 11.0)
    );
    let invalid = NaturalSize::new(Size::new(Some(f32::NAN), Some(-1.0)), Some(0.0));
    assert_eq!(
      invalid.measure(LeafMeasureInput::default()).size,
      Size::ZERO
    );
  }

  struct BoxStyle {
    size: Size<StyleSize>,
    padding: Edges<NonNegativeLengthPercentage>,
    box_sizing: box_sizing::T,
    aspect_ratio: AspectRatio,
    containment: Contain,
  }

  impl BoxStyle {
    fn new(size: Size<StyleSize>) -> Self {
      Self {
        size,
        padding: Edges::uniform(NonNegative(LengthPercentage::new_length(Length::new(0.0)))),
        box_sizing: box_sizing::T::ContentBox,
        aspect_ratio: AspectRatio::auto(),
        containment: Contain::empty(),
      }
    }

    fn with_padding_and_border_box(mut self, padding: f32) -> Self {
      self.padding = Edges::uniform(NonNegative(LengthPercentage::new_length(Length::new(
        padding,
      ))));
      self.box_sizing = box_sizing::T::BorderBox;
      self
    }
  }

  impl CoreStyle for BoxStyle {
    fn display(&self) -> Display {
      Display::Flex
    }

    fn size(&self) -> Size<&StyleSize> {
      self.size.as_ref()
    }

    fn padding(&self) -> Edges<&NonNegativeLengthPercentage> {
      self.padding.as_ref()
    }

    fn box_sizing(&self) -> box_sizing::T {
      self.box_sizing
    }

    fn aspect_ratio(&self) -> AspectRatio {
      self.aspect_ratio
    }

    fn containment(&self) -> Contain {
      self.containment
    }
  }

  fn aspect_ratio(auto: bool, width: f32, height: f32) -> AspectRatio {
    AspectRatio {
      auto,
      ratio: PreferredRatio::Ratio(Ratio(NonNegative(width), NonNegative(height))),
    }
  }

  #[test]
  fn natural_ratio_uses_the_content_box_with_border_box_sizing() {
    let natural = NaturalSize::from_size(Size::new(100.0, 50.0));
    let fixed_width =
      BoxStyle::new(Size::new(size_px(100.0), StyleSize::auto())).with_padding_and_border_box(10.0);
    let fixed = compute_leaf_layout(LayoutInput::default(), &fixed_width, natural);
    assert_eq!(fixed.size, Size::new(100.0, 60.0));
    assert_eq!(fixed.content_size, Size::new(100.0, 60.0));

    let automatic = BoxStyle::new(Size::new(StyleSize::auto(), StyleSize::auto()))
      .with_padding_and_border_box(10.0);
    let intrinsic = compute_leaf_layout(LayoutInput::default(), &automatic, natural);
    assert_eq!(intrinsic.size, Size::new(120.0, 70.0));
    assert_eq!(intrinsic.content_size, Size::new(120.0, 70.0));
  }

  #[test]
  fn size_containment_suppresses_the_natural_aspect_ratio() {
    let natural = NaturalSize::from_size(Size::new(40.0, 20.0));
    let width_only = BoxStyle::new(Size::new(size_px(100.0), StyleSize::auto()));

    let uncontained = compute_leaf_layout(LayoutInput::default(), &width_only, natural);
    assert_eq!(
      uncontained.size,
      Size::new(100.0, 50.0),
      "without containment the missing axis comes from the 2:1 bitmap"
    );

    let contained = BoxStyle {
      containment: Contain::SIZE,
      ..width_only
    };
    assert_eq!(
      compute_leaf_layout(LayoutInput::default(), &contained, natural).size,
      Size::new(100.0, 0.0),
      "a size-contained box has no contents to take a ratio from"
    );

    let unsized_contained = BoxStyle {
      containment: Contain::SIZE,
      ..BoxStyle::new(Size::new(StyleSize::auto(), StyleSize::auto()))
    };
    assert_eq!(
      compute_leaf_layout(LayoutInput::default(), &unsized_contained, natural).size,
      Size::ZERO,
      "and neither axis is derived when neither is authored"
    );
  }

  #[test]
  fn size_containment_leaves_an_authored_aspect_ratio_alone() {
    let style = BoxStyle {
      aspect_ratio: aspect_ratio(false, 2.0, 1.0),
      containment: Contain::SIZE,
      ..BoxStyle::new(Size::new(size_px(100.0), StyleSize::auto()))
    };

    assert_eq!(
      compute_leaf_layout(
        LayoutInput::default(),
        &style,
        NaturalSize::from_size(Size::new(40.0, 40.0))
      )
      .size,
      Size::new(100.0, 50.0),
    );
  }

  #[test]
  fn auto_ratio_fallback_uses_content_box_but_plain_ratio_uses_box_sizing() {
    let base =
      BoxStyle::new(Size::new(size_px(100.0), StyleSize::auto())).with_padding_and_border_box(10.0);
    let automatic = BoxStyle {
      aspect_ratio: aspect_ratio(true, 2.0, 1.0),
      ..base
    };
    let automatic_output =
      compute_leaf_layout(LayoutInput::default(), &automatic, NaturalSize::NONE);
    assert_eq!(automatic_output.size, Size::new(100.0, 60.0));

    let explicit = BoxStyle {
      aspect_ratio: aspect_ratio(false, 2.0, 1.0),
      ..automatic
    };
    let explicit_output = compute_leaf_layout(LayoutInput::default(), &explicit, NaturalSize::NONE);
    assert_eq!(explicit_output.size, Size::new(100.0, 50.0));
  }

  #[test]
  fn both_baselines_move_onto_the_border_box_and_block_containment_drops_them() {
    let paragraph = |_input: LeafMeasureInput| {
      LeafMetrics::new(Size::new(30.0, 40.0))
        .with_first_baseline(Some(8.0))
        .with_last_baseline(Some(38.0))
    };
    let padded = BoxStyle::new(Size::new(StyleSize::auto(), StyleSize::auto()))
      .with_padding_and_border_box(10.0);

    let output = compute_leaf_layout_with_measurement(
      LayoutInput::default(),
      &padded,
      contained_axes(padded.containment(), &padded),
      None,
      true,
      paragraph,
    );
    assert_eq!(output.size, Size::new(50.0, 60.0));
    assert_eq!(output.first_baseline, Some(18.0));
    assert_eq!(output.last_baseline, Some(48.0));

    for (containment, kept) in [(Contain::BLOCK_SIZE, false), (Contain::INLINE_SIZE, true)] {
      let contained = BoxStyle {
        containment,
        ..BoxStyle::new(Size::new(StyleSize::auto(), StyleSize::auto()))
      };
      let output = compute_leaf_layout_with_measurement(
        LayoutInput::default(),
        &contained,
        contained_axes(contained.containment(), &contained),
        None,
        true,
        paragraph,
      );
      assert_eq!(output.first_baseline.is_some(), kept, "{containment:?}");
      assert_eq!(output.last_baseline.is_some(), kept, "{containment:?}");
    }
  }

  #[test]
  fn single_axis_probe_skips_measurement_after_resolving_style_sizes() {
    let style = BoxStyle::new(Size::new(size_px(40.0), size_px(20.0)));
    let input = LayoutInput::measure(
      Size::NONE,
      Size::new(Some(100.0), Some(100.0)),
      Size::new(
        AvailableSpace::Definite(100.0),
        AvailableSpace::Definite(100.0),
      ),
      RequestedAxis::Horizontal,
    );

    let output = compute_leaf_layout_with_measurement(
      input,
      &style,
      contained_axes(style.containment(), &style),
      None,
      true,
      |_input| panic!("a fully resolved single-axis probe must not measure content"),
    );

    assert_eq!(output.size, Size::new(40.0, 20.0));
  }

  #[test]
  fn fully_known_replaced_leaf_preserves_the_padding_border_content_floor() {
    let style = BoxStyle::new(Size::new(StyleSize::auto(), StyleSize::auto()))
      .with_padding_and_border_box(10.0);
    let input = LayoutInput::commit(
      Size::new(Some(4.0), Some(4.0)),
      Size::NONE,
      Size::MAX_CONTENT,
      Size::new(false, false),
    );

    let output = compute_leaf_layout_with_measurement(
      input,
      &style,
      contained_axes(style.containment(), &style),
      None,
      false,
      |_input| panic!("a fully known replaced leaf must not measure content"),
    );

    assert_eq!(output.size, Size::new(4.0, 4.0));
    assert_eq!(output.content_size, Size::new(20.0, 20.0));
  }

  #[test]
  fn measured_aspect_ratio_derives_the_height_in_the_sizing_box() {
    let both_indefinite = Size::new(true, true);
    let padding_border = Size::new(10.0, 10.0);

    let content_box = apply_measured_aspect_ratio(
      Size::new(Some(100.0), Some(20.0)),
      both_indefinite,
      PreferredAspectRatio::content_box(2.0),
      padding_border,
    );
    assert_eq!(content_box, Size::new(Some(100.0), Some(55.0)));

    let border_box = apply_measured_aspect_ratio(
      Size::new(Some(100.0), Some(20.0)),
      both_indefinite,
      PreferredAspectRatio::border_box(2.0),
      padding_border,
    );
    assert_eq!(border_box, Size::new(Some(100.0), Some(50.0)));

    let unchanged = Size::new(Some(30.0), Some(40.0));
    assert_eq!(
      apply_measured_aspect_ratio(
        unchanged,
        Size::new(false, true),
        PreferredAspectRatio::content_box(2.0),
        padding_border,
      ),
      unchanged
    );
    assert_eq!(
      apply_measured_aspect_ratio(
        unchanged,
        both_indefinite,
        PreferredAspectRatio(0.0),
        padding_border,
      ),
      unchanged
    );
  }

  struct ConflictingMinMaxStyle {
    min_size: Size<StyleSize>,
    max_size: Size<MaxSize>,
  }

  fn size_px(value: f32) -> StyleSize {
    StyleSize::LengthPercentage(NonNegative(LengthPercentage::new_length(Length::new(
      value,
    ))))
  }

  fn max_px(value: f32) -> MaxSize {
    MaxSize::LengthPercentage(NonNegative(LengthPercentage::new_length(Length::new(
      value,
    ))))
  }

  impl ConflictingMinMaxStyle {
    fn new() -> Self {
      Self {
        min_size: Size::new(size_px(80.0), size_px(70.0)),
        max_size: Size::new(max_px(40.0), max_px(90.0)),
      }
    }
  }

  impl CoreStyle for ConflictingMinMaxStyle {
    fn display(&self) -> Display {
      Display::Flex
    }

    fn min_size(&self) -> Size<&StyleSize> {
      self.min_size.as_ref()
    }

    fn max_size(&self) -> Size<&MaxSize> {
      self.max_size.as_ref()
    }
  }

  struct BoundedStyle {
    size: Size<StyleSize>,
    max_width: MaxSize,
  }

  impl CoreStyle for BoundedStyle {
    fn display(&self) -> Display {
      Display::Flex
    }

    fn size(&self) -> Size<&StyleSize> {
      self.size.as_ref()
    }

    fn max_size(&self) -> Size<&MaxSize> {
      Size::new(&self.max_width, &MaxSize::None)
    }
  }

  #[test]
  fn an_automatic_height_follows_the_clamped_width() {
    let size = |width: StyleSize, height: StyleSize| {
      let style = BoundedStyle {
        size: Size::new(width, height),
        max_width: max_px(50.0),
      };
      compute_leaf_layout(
        LayoutInput::default(),
        &style,
        NaturalSize::from_size(Size::new(100.0, 50.0)),
      )
      .size
    };

    assert_eq!(
      size(size_px(100.0), StyleSize::auto()),
      Size::new(50.0, 25.0)
    );
    assert_eq!(
      size(StyleSize::auto(), StyleSize::auto()),
      Size::new(50.0, 25.0)
    );
    assert_eq!(size(size_px(100.0), size_px(50.0)), Size::new(50.0, 50.0));
  }

  #[test]
  fn sizing_helpers_honor_min_precedence_known_dimensions_and_box_sizing() {
    let sizing = resolve_leaf_sizing(
      LayoutInput::default(),
      &ConflictingMinMaxStyle::new(),
      None,
      false,
    );
    assert_eq!(sizing.node_size, Size::new(Some(80.0), None));

    assert_eq!(
      border_box_to_sizing_box(
        Size::new(Some(30.0), Some(20.0)),
        box_sizing::T::ContentBox,
        Size::new(8.0, 6.0),
      ),
      Size::new(Some(22.0), Some(14.0))
    );
    assert_eq!(sizing_box_axis(30.0, 8.0, box_sizing::T::BorderBox), 30.0);
    assert_eq!(border_box_axis(22.0, 8.0, box_sizing::T::ContentBox), 30.0);
    assert_eq!(border_box_axis(22.0, 8.0, box_sizing::T::BorderBox), 22.0);

    assert_eq!(
      clamp_resolved_size(
        Size::new(Some(5.0), Some(50.0)),
        Size::new(Some(5.0), None),
        Size::new(Some(20.0), Some(10.0)),
        Size::new(Some(30.0), Some(40.0)),
        Size::new(10.0, 12.0),
      ),
      Size::new(Some(5.0), Some(40.0))
    );
  }

  #[test]
  fn clear_layout_cache_capability_invalidates_box_and_retained_artifacts_together() {
    let tree = LeafTree;
    let mut state = LeafHostState::default();
    state.artifacts.committed = Some(RetainedArtifact {
      metrics: LeafMetrics::new(Size::new(1.0, 1.0)),
      paint_data: vec![b'C'],
    });
    state.artifacts.probe = Some(RetainedArtifact {
      metrics: LeafMetrics::new(Size::new(1.0, 1.0)),
      paint_data: vec![b'P'],
    });

    tree.clear_layout_cache(&mut state, ());

    assert!(state.layout.layout_cache_is_empty());
    assert!(state.artifacts.committed.is_none());
    assert!(state.artifacts.probe.is_none());
  }
}
