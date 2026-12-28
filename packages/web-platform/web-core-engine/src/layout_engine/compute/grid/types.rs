// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Transient, algorithm-private Grid state.

use stylo::computed_values::direction;
use stylo::values::computed::PositionProperty;
use stylo::values::specified::align::AlignFlags;

use super::placement::GridArea;
pub(super) use crate::layout_engine::compute::util::Axis;
use crate::layout_engine::compute::util::{BaselineSet, ItemGeometry, ItemKey};
use crate::layout_engine::geometry::Size;

#[derive(Debug, Clone)]
pub(super) struct GridItem<N> {
  pub(super) geometry: ItemGeometry,
  pub(super) key: ItemKey<N>,
  pub(super) area: GridArea,
  pub(super) position: PositionProperty,
  pub(super) align_self: AlignFlags,
  pub(super) justify_self: AlignFlags,
  pub(super) direction: direction::T,
  pub(super) preferred_behaves_auto_or_depends: Size<bool>,
  pub(super) minimum_is_auto: Size<bool>,
  pub(super) has_ratio_minimum: Size<bool>,
  pub(super) raw_min_content: Size<Option<f32>>,
  pub(super) raw_max_content: Size<Option<f32>>,
  pub(super) minimum_contribution: Size<Option<f32>>,
  pub(super) min_content_contribution: Size<Option<f32>>,
  pub(super) max_content_contribution: Size<Option<f32>>,
  pub(super) measured_baseline: Option<f32>,
  pub(super) measured_last_descent: Option<f32>,
  pub(super) baseline_shim: f32,
}
crate::layout_engine::compute::util::impl_item_geometry!(GridItem);

impl<N> GridItem<N> {
  #[inline]
  pub(super) fn span(&self, axis: Axis) -> usize {
    let span = match axis {
      Axis::Horizontal => self.area.column,
      Axis::Vertical => self.area.row,
    };
    usize::try_from(span.end - span.start).unwrap_or(1).max(1)
  }

  #[inline]
  pub(super) fn stretches(&self, axis: Axis) -> bool {
    let alignment = match axis {
      Axis::Horizontal => self.justify_self,
      Axis::Vertical => self.align_self,
    };
    alignment == AlignFlags::STRETCH
      && axis.size(self.preferred_size).is_none()
      && !self.margin_auto.start(axis)
      && !self.margin_auto.end(axis)
  }

  #[inline]
  pub(super) fn baseline_participation(&self) -> Option<BaselineSet> {
    if self.margin_auto.start(Axis::Vertical) || self.margin_auto.end(Axis::Vertical) {
      return None;
    }
    BaselineSet::of_alignment(self.align_self)
  }

  #[inline]
  pub(super) fn clear_contribution_cache(&mut self, axis: Axis) {
    axis.set_size(&mut self.minimum_contribution, None);
    axis.set_size(&mut self.min_content_contribution, None);
    axis.set_size(&mut self.max_content_contribution, None);
    axis.set_size(&mut self.raw_min_content, None);
    axis.set_size(&mut self.raw_max_content, None);
    if axis == Axis::Vertical {
      self.measured_baseline = None;
      self.measured_last_descent = None;
      self.baseline_shim = 0.0;
    }
  }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(super) enum MinKind {
  Fixed,
  #[default]
  Auto,
  MinContent,
  MaxContent,
}

impl MinKind {
  #[inline]
  pub(super) fn is_intrinsic(self) -> bool {
    self != Self::Fixed
  }
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub(super) enum MaxKind {
  Fixed(f32),
  #[default]
  Auto,
  MinContent,
  MaxContent,
  Flex,
}

impl MaxKind {
  #[inline]
  pub(super) fn is_intrinsic(self) -> bool {
    matches!(self, Self::Auto | Self::MinContent | Self::MaxContent)
  }
}

#[derive(Debug, Clone, Copy, Default)]
pub(super) struct Track {
  pub(super) min: MinKind,
  pub(super) max: MaxKind,
  pub(super) base: f32,
  pub(super) growth_limit: f32,
  pub(super) fit_content_limit: f32,
  pub(super) flex_factor: f32,
  pub(super) infinitely_growable: bool,
  pub(super) collapsed: bool,
  pub(super) position: f32,
}

impl Track {
  #[inline]
  pub(super) fn is_flexible(&self) -> bool {
    !self.collapsed && self.max == MaxKind::Flex
  }
}

#[derive(Debug, Default)]
pub(super) struct TrackSet {
  pub(super) tracks: Vec<Track>,
  pub(super) gap: f32,
  pub(super) first_coordinate: i32,
  pub(super) collapsed_line_positions: Option<Vec<f32>>,
}

impl TrackSet {
  #[inline]
  pub(super) fn index_of(&self, coordinate: i32) -> usize {
    usize::try_from(coordinate - self.first_coordinate)
      .expect("placement coordinates are inside the materialized grid")
  }

  #[inline]
  pub(super) fn span_indices(&self, start: i32, end: i32) -> core::ops::Range<usize> {
    self.index_of(start)..self.index_of(end)
  }

  pub(super) fn used_size(&self) -> f32 {
    self.tracks.iter().map(|track| track.base).sum::<f32>() + self.total_gap()
  }

  pub(super) fn total_gap(&self) -> f32 {
    let visible = self.tracks.iter().filter(|track| !track.collapsed).count();
    #[allow(clippy::cast_precision_loss)]
    {
      self.gap * visible.saturating_sub(1) as f32
    }
  }

  pub(super) fn rebuild_positions(&mut self) {
    self.rebuild_aligned_positions(0.0, 0.0);
  }

  pub(super) fn rebuild_aligned_positions(&mut self, offset: f32, distributed_gap: f32) {
    let mut cursor = offset;
    let mut previous_visible = false;
    let mut saw_collapsed = false;
    for track in &mut self.tracks {
      if track.collapsed {
        saw_collapsed = true;
        track.position = cursor;
        continue;
      }
      if previous_visible {
        cursor += self.gap + distributed_gap;
      }
      track.position = cursor;
      cursor += track.base;
      previous_visible = true;
    }

    if saw_collapsed {
      let positions = self.collapsed_line_positions.get_or_insert_with(Vec::new);
      positions.resize(self.tracks.len(), 0.0);
      let mut next_visible_position = None;
      for (index, track) in self.tracks.iter().enumerate().rev() {
        if track.collapsed {
          positions[index] = next_visible_position.unwrap_or(track.position);
        } else {
          positions[index] = track.position;
          next_visible_position = Some(track.position);
        }
      }
    } else {
      self.collapsed_line_positions = None;
    }
  }

  #[inline]
  pub(super) fn area_size(&self, start: i32, end: i32) -> f32 {
    (self.end_line_position(end) - self.line_position(start)).max(0.0)
  }

  pub(super) fn definite_max_area_size(
    &self,
    start: i32,
    end: i32,
    distributed_gap: f32,
  ) -> Option<f32> {
    let range = self.span_indices(start, end);
    let visible = self.tracks[range.clone()]
      .iter()
      .filter(|track| !track.collapsed)
      .count();
    #[allow(clippy::cast_precision_loss)]
    let mut size = (self.gap + distributed_gap) * visible.saturating_sub(1) as f32;
    for track in &self.tracks[range] {
      if track.collapsed {
        continue;
      }
      if !track.growth_limit.is_finite() {
        return None;
      }
      size += track.growth_limit;
    }
    Some(size)
  }

  pub(super) fn line_position(&self, coordinate: i32) -> f32 {
    if coordinate <= self.first_coordinate {
      return self.tracks.first().map_or(0.0, |track| track.position);
    }
    let track_count = i32::try_from(self.tracks.len()).expect("grid tracks are clamped");
    if coordinate >= self.first_coordinate + track_count {
      return self
        .tracks
        .iter()
        .rev()
        .find(|track| !track.collapsed)
        .or_else(|| self.tracks.last())
        .map_or(0.0, |track| track.position + track.base);
    }
    let index = self.index_of(coordinate);
    let track = &self.tracks[index];
    if !track.collapsed {
      return track.position;
    }
    self
      .collapsed_line_positions
      .as_ref()
      .map_or(track.position, |positions| positions[index])
  }

  pub(super) fn end_line_position(&self, coordinate: i32) -> f32 {
    if coordinate <= self.first_coordinate {
      return self.tracks.first().map_or(0.0, |track| track.position);
    }
    let end_coordinate =
      self.first_coordinate + i32::try_from(self.tracks.len()).expect("grid tracks are clamped");
    let previous = coordinate.min(end_coordinate) - 1;
    let track = &self.tracks[self.index_of(previous)];
    track.position + track.base
  }
}

#[cfg(test)]
mod size_tests {
  use super::GridItem;
  use crate::layout_engine::compute::util::{EdgeMask, IntrinsicTags, ItemGeometry};

  #[cfg(target_pointer_width = "64")]
  #[test]
  fn item_geometry_and_grid_scratch_stay_compact() {
    assert!(core::mem::size_of::<EdgeMask>() <= 1);
    assert!(core::mem::size_of::<IntrinsicTags>() <= 2);
    assert!(core::mem::size_of::<ItemGeometry>() <= 116);
    assert!(core::mem::size_of::<GridItem<usize>>() <= 288);
  }
}
