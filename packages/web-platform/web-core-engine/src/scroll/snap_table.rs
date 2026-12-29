// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The snap positions of one axis, and which of them an offset settles on
//! (css-scroll-snap-1): functions over the numbers the document computed.
//!
//! A scroll that ended settles on the position nearest to its end, and passes
//! no area with `scroll-snap-stop: always` on the way (§6.2). The specification
//! leaves the range of `proximity` to the user agent: a third of the
//! scrollport, as in Blink. The document settles a container that way after a
//! layout. The page settles one after a gesture, where a scroll can have a
//! direction as well (`web-core-wasm/ts/scroll/machine/snap.ts`).
//!
//! A scroll container of the page can hold an offset that differs from the
//! position by less than a pixel, so a start that close to a position counts
//! as standing on it.
//!
//! A circular axis's positions repeat every period, and are given within one.
//! The choice moves the query into one period and searches it and its two
//! neighbours, so its work does not depend on how far the offset is.

const PROXIMITY_RATIO: f32 = 1.0 / 3.0;

const SNAPPED_TOLERANCE: f32 = 0.5;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SnapPoint {
  pub min: f32,
  pub max: f32,
  pub stop: bool,
}

impl SnapPoint {
  pub(crate) fn distance(&self, offset: f32) -> f32 {
    (self.min - offset).max(offset - self.max).max(0.0)
  }

  pub(crate) fn nearest(&self, offset: f32) -> f32 {
    offset.clamp(self.min, self.max)
  }

  pub(crate) fn holds(&self, offset: f32) -> bool {
    self.distance(offset) <= SNAPPED_TOLERANCE
  }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct SnapTable {
  pub points: Vec<SnapPoint>,
  pub period: Option<f32>,
  pub mandatory: bool,
}

impl SnapTable {
  pub(crate) fn copies_around(&self, value: f32) -> impl Iterator<Item = (usize, SnapPoint)> + '_ {
    let period = self
      .period
      .filter(|period| period.is_finite() && *period > 0.0);
    let base = period.map_or(0.0, |period| (value / period).floor() * period);
    let periods = if period.is_some() { -1..=1 } else { 0..=0 };
    periods.flat_map(move |k: i8| {
      let shift = period.map_or(0.0, |period| base + f32::from(k) * period);
      let shifted = move |point: &SnapPoint| SnapPoint {
        min: point.min + shift,
        max: point.max + shift,
        stop: point.stop,
      };
      let points = self.points.iter().enumerate();
      points.map(move |(index, point)| (index, shifted(point)))
    })
  }

  fn stop_between(&self, from: f32, to: f32) -> Option<f32> {
    let stops = self
      .copies_around(from)
      .map(|(_, point)| point)
      .filter(|point| point.stop);
    if to > from {
      stops
        .map(|point| point.min)
        .filter(|&at| at > from && at < to)
        .min_by(f32::total_cmp)
    } else {
      stops
        .map(|point| point.max)
        .filter(|&at| at < from && at > to)
        .max_by(f32::total_cmp)
    }
  }

  fn seated(&self, offset: f32) -> f32 {
    self
      .copies_around(offset)
      .map(|(_, point)| point)
      .find(|point| point.holds(offset))
      .map_or(offset, |point| point.nearest(offset))
  }

  #[must_use]
  pub(super) fn settle(&self, start: f32, end: f32, extent: f32) -> f32 {
    if let Some(stop) = self.stop_between(self.seated(start), end) {
      return stop;
    }
    let Some(point) = self
      .copies_around(end)
      .map(|(_, point)| point)
      .min_by(|a, b| a.distance(end).total_cmp(&b.distance(end)))
    else {
      return end;
    };
    self.admit(end, point.nearest(end), extent)
  }

  fn admit(&self, end: f32, position: f32, extent: f32) -> f32 {
    if self.mandatory || (position - end).abs() <= extent * PROXIMITY_RATIO {
      position
    } else {
      end
    }
  }
}

#[cfg(test)]
#[allow(clippy::float_cmp, reason = "the expectations are exact offsets")]
mod tests {
  use super::*;

  fn range(min: f32, max: f32) -> SnapPoint {
    SnapPoint {
      min,
      max,
      stop: false,
    }
  }

  fn point(offset: f32) -> SnapPoint {
    range(offset, offset)
  }

  fn stop(offset: f32) -> SnapPoint {
    SnapPoint {
      stop: true,
      ..point(offset)
    }
  }

  fn mandatory(points: &[SnapPoint]) -> SnapTable {
    SnapTable {
      points: points.to_vec(),
      period: None,
      mandatory: true,
    }
  }

  fn proximity(points: &[SnapPoint]) -> SnapTable {
    SnapTable {
      mandatory: false,
      ..mandatory(points)
    }
  }

  fn periodic(points: &[SnapPoint]) -> SnapTable {
    SnapTable {
      period: Some(600.0),
      ..mandatory(points)
    }
  }

  #[test]
  fn settling_picks_the_nearest_position_within_the_strictness() {
    let points = [point(0.0), point(100.0), point(200.0)];
    assert_eq!(mandatory(&points).settle(0.0, 140.0, 99.0), 100.0);
    assert_eq!(mandatory(&points).settle(0.0, 160.0, 99.0), 200.0);
    assert_eq!(
      proximity(&points).settle(0.0, 140.0, 99.0),
      140.0,
      "out of range"
    );
    assert_eq!(
      proximity(&points).settle(0.0, 120.0, 99.0),
      100.0,
      "in range"
    );
    assert_eq!(
      mandatory(&[]).settle(0.0, 140.0, 99.0),
      140.0,
      "no positions, no snapping",
    );
  }

  #[test]
  fn a_range_position_is_valid_anywhere_inside_it() {
    let points = [point(0.0), range(100.0, 300.0)];
    let axis = mandatory(&points);
    assert_eq!(axis.settle(0.0, 180.0, 0.0), 180.0);
    assert_eq!(axis.settle(0.0, 320.0, 0.0), 300.0);
  }

  #[test]
  fn an_always_stop_is_never_passed_in_either_direction() {
    let points = [point(0.0), stop(100.0), point(200.0)];
    let axis = mandatory(&points);
    assert_eq!(axis.settle(0.0, 190.0, 0.0), 100.0);
    assert_eq!(axis.settle(200.0, 10.0, 0.0), 100.0);
    assert_eq!(
      axis.settle(100.0, 190.0, 0.0),
      200.0,
      "from the stop itself"
    );
    assert_eq!(proximity(&points).settle(0.0, 150.0, 30.0), 100.0);
  }

  #[test]
  fn a_start_within_half_a_pixel_of_a_position_stands_on_it() {
    let points = [point(0.0), stop(100.3), point(200.0)];
    let axis = mandatory(&points);
    assert_eq!(axis.settle(100.0, 190.0, 0.0), 200.0);
    assert_eq!(axis.settle(100.6, 10.0, 0.0), 0.0);
  }

  #[test]
  fn a_periodic_axis_settles_on_the_nearest_copy_across_the_seam() {
    let points = [point(0.0), point(200.0), point(400.0)];
    let axis = periodic(&points);
    assert_eq!(axis.settle(400.0, 560.0, 0.0), 600.0);
    assert_eq!(axis.settle(0.0, -40.0, 0.0), 0.0);
    assert_eq!(axis.settle(0.0, -150.0, 0.0), -200.0);
  }

  #[test]
  fn a_periodic_always_stop_is_found_in_a_later_period() {
    let points = [point(0.0), stop(200.0), point(400.0)];
    let axis = periodic(&points);
    assert_eq!(axis.stop_between(550.0, 850.0), Some(800.0));
    assert_eq!(axis.stop_between(850.0, 550.0), Some(800.0));
    assert_eq!(
      axis.stop_between(200.0, 1000.0),
      Some(800.0),
      "standing on a stop, its next copy still holds",
    );
    assert_eq!(axis.stop_between(800.0, 0.0), Some(200.0));
    assert_eq!(axis.settle(-500.0, 1900.0, 0.0), -400.0);
  }

  #[test]
  fn a_far_offset_searches_three_periods_around_it() {
    let points = [point(0.0), point(200.0), point(400.0)];
    let axis = periodic(&points);
    assert_eq!(axis.copies_around(1.0e9).count(), 3 * 3);
    assert_eq!(axis.settle(0.0, 6_000_560.0, 0.0), 6_000_600.0);
    assert_eq!(mandatory(&points).copies_around(1.0e9).count(), 3);
  }
}
