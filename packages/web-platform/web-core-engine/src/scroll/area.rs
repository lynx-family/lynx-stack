// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The box a scroll container scrolls in: its two sizes, what each axis lets a
//! user do, and the arithmetic of its offsets.
//!
//! An offset is admitted into the range of a box: clamped, or taken into the
//! period of a circular axis, which has no boundary. An offset outside of the
//! range cannot be shown by a real scroll container, so there is no stretch.
//!
//! The page admits an offset by the same arithmetic
//! (`web-core-wasm/ts/scroll/machine/area.ts`), so what it shows and the
//! document's copy agree without a message.

use euclid::default::{Size2D, Vector2D};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ScrollAxes {
  pub x: bool,
  pub y: bool,
}

impl ScrollAxes {
  pub(crate) const NONE: Self = Self { x: false, y: false };
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ScrollCapture {
  #[default]
  Auto,
  Nearest,
  NearestForward,
  NearestBackward,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CaptureAxes {
  pub x: ScrollCapture,
  pub y: ScrollCapture,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Axis {
  X,
  Y,
}

impl Axis {
  pub(crate) const BOTH: [Self; 2] = [Self::X, Self::Y];

  pub(crate) const fn of(self, vector: Vector2D<f32>) -> f32 {
    match self {
      Self::X => vector.x,
      Self::Y => vector.y,
    }
  }

  pub(crate) const fn set(self, vector: &mut Vector2D<f32>, value: f32) {
    match self {
      Self::X => vector.x = value,
      Self::Y => vector.y = value,
    }
  }

  pub(super) const fn extent(self, size: Size2D<f32>) -> f32 {
    match self {
      Self::X => size.width,
      Self::Y => size.height,
    }
  }
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct ScrollArea {
  pub scrollport: Size2D<f32>,
  pub scroll_size: Size2D<f32>,
  pub user_scrollable: ScrollAxes,
  pub chains: ScrollAxes,
  pub circular: ScrollAxes,
  pub capture: CaptureAxes,
}

impl ScrollArea {
  #[must_use]
  pub fn max_offset(&self) -> Vector2D<f32> {
    Vector2D::new(
      (self.scroll_size.width - self.scrollport.width).max(0.0),
      (self.scroll_size.height - self.scrollport.height).max(0.0),
    )
  }

  #[must_use]
  pub fn wrap_period(&self) -> (Option<f32>, Option<f32>) {
    let max = self.max_offset();
    (
      wrap_period_axis(self.circular.x, max.x, self.scrollport.width),
      wrap_period_axis(self.circular.y, max.y, self.scrollport.height),
    )
  }

  #[must_use]
  pub(crate) fn wrap_axes(&self) -> ScrollAxes {
    let (x, y) = self.wrap_period();
    ScrollAxes {
      x: x.is_some(),
      y: y.is_some(),
    }
  }

  #[must_use]
  pub(crate) fn admit(&self, offset: Vector2D<f32>) -> Vector2D<f32> {
    let max = self.max_offset();
    let (period_x, period_y) = self.wrap_period();
    let axis = |value: f32, max: f32, period: Option<f32>| match period {
      Some(period) => wrap_axis(value, period),
      None => clamp_axis(value, max),
    };
    Vector2D::new(
      axis(offset.x, max.x, period_x),
      axis(offset.y, max.y, period_y),
    )
  }

  pub(super) fn travelled(&self, from: Vector2D<f32>, to: Vector2D<f32>) -> Vector2D<f32> {
    let offset = self.admit(to);
    let (period_x, period_y) = self.wrap_period();
    let wrap = |to: f32, admitted: f32, period: Option<f32>| {
      period.map_or(0.0, |period| ((admitted - to) / period).round() * period)
    };
    let wrapped = Vector2D::new(
      wrap(to.x, offset.x, period_x),
      wrap(to.y, offset.y, period_y),
    );
    offset - wrapped - from
  }

  pub(super) fn takes_scroll(&self) -> ScrollAxes {
    let range = self.max_offset();
    ScrollAxes {
      x: self.user_scrollable.x && range.x > 0.0,
      y: self.user_scrollable.y && range.y > 0.0,
    }
  }
}

fn wrap_period_axis(circular: bool, max: f32, extent: f32) -> Option<f32> {
  (circular && max > 0.0).then_some(max + extent)
}

pub(crate) fn wrap_axis(value: f32, period: f32) -> f32 {
  let wrapped = value.rem_euclid(period);
  if wrapped.is_finite() && wrapped < period {
    wrapped
  } else {
    0.0
  }
}

fn clamp_axis(value: f32, max: f32) -> f32 {
  if value.is_finite() {
    value.clamp(0.0, max)
  } else {
    0.0
  }
}
