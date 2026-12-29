// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Line boxes (CSS 2.2 §10.8.1): what each style and each atomic box adds
//! above and below the baseline of its line.
//!
//! A font's ascent and descent are the host's. `line-height: normal` is their
//! sum. With another used line height the difference is the leading, and the
//! half of it that goes above is rounded down to a whole pixel, which is where
//! browsers put a baseline.
//!
//! A line starts with the strut, when the paragraph has one, and grows by
//! every style that has text on it and every atomic box aligned to the
//! baseline. A box aligned to the line's top or bottom is placed last and
//! extends the line on the other side only.
//!
//! `vertical-align: middle` puts the middle of a box half an x-height above the
//! baseline.

use super::font::FontMetrics;
use crate::layout_engine::text::paragraph::content::InlineBoxSpec;
use crate::layout_engine::text::paragraph::{LineHeight, RunStyle, VerticalAlign};

pub(in crate::layout_engine::text) fn used_line_height(
  style: &RunStyle,
  metrics: FontMetrics,
) -> f32 {
  match style.line_height {
    LineHeight::Px(px) => px,
    LineHeight::Number(factor) => factor * style.font_size,
    LineHeight::Normal => metrics.ascent + metrics.descent,
  }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Extent {
  pub(super) above: f32,
  pub(super) below: f32,
}

impl Extent {
  pub(super) const NONE: Self = Self {
    above: f32::NEG_INFINITY,
    below: f32::NEG_INFINITY,
  };

  pub(super) fn of(style: &RunStyle, metrics: FontMetrics) -> Self {
    let FontMetrics {
      ascent, descent, ..
    } = metrics;
    if style.line_height == LineHeight::Normal {
      return Self {
        above: ascent,
        below: descent,
      };
    }
    let height = used_line_height(style, metrics);
    let above = ascent + ((height - (ascent + descent)) / 2.0).floor();
    Self {
      above,
      below: height - above,
    }
  }

  pub(super) const fn with(self, other: Self) -> Self {
    Self {
      above: self.above.max(other.above),
      below: self.below.max(other.below),
    }
  }

  pub(super) fn height(self) -> f32 {
    self.above + self.below
  }
}

#[derive(Debug, Clone, Copy, Default)]
pub(super) struct RootFont {
  pub(super) size: f32,
  pub(super) metrics: FontMetrics,
  pub(super) percent_basis: f32,
}

fn above_baseline(spec: &InlineBoxSpec, root: RootFont) -> Option<f32> {
  let height = spec.size.height;
  let above = spec.baseline.unwrap_or(height);
  let raised = match spec.vertical_align {
    VerticalAlign::Top | VerticalAlign::Bottom => return None,
    VerticalAlign::Baseline => above,
    VerticalAlign::Sub => above - root.size / 5.0,
    VerticalAlign::Super => above + root.size / 3.0,
    VerticalAlign::TextTop => root.metrics.ascent,
    VerticalAlign::TextBottom => height - root.metrics.descent,
    VerticalAlign::Middle | VerticalAlign::Center => f32::midpoint(root.metrics.x_height, height),
    VerticalAlign::Length(raise) => above + raise,
    VerticalAlign::Percent(fraction) => fraction.mul_add(root.percent_basis, above),
  };
  Some(raised)
}

pub(super) fn line_extent<'a>(
  text: Extent,
  atoms: impl Iterator<Item = &'a InlineBoxSpec> + Clone,
  root: RootFont,
) -> Extent {
  let mut line = atoms.clone().fold(text, |line, spec| {
    above_baseline(spec, root).map_or(line, |above| {
      line.with(Extent {
        above,
        below: spec.size.height - above,
      })
    })
  });
  if line == Extent::NONE {
    line = Extent {
      above: 0.0,
      below: 0.0,
    };
  }
  for spec in atoms.clone() {
    if spec.vertical_align == VerticalAlign::Top {
      line.below = line.below.max(spec.size.height - line.above);
    }
  }
  for spec in atoms {
    if spec.vertical_align == VerticalAlign::Bottom {
      line.above = line.above.max(spec.size.height - line.below);
    }
  }
  line
}

pub(super) fn atom_top(spec: &InlineBoxSpec, line: Extent, root: RootFont) -> f32 {
  match (spec.vertical_align, above_baseline(spec, root)) {
    (_, Some(above)) => line.above - above,
    (VerticalAlign::Bottom, None) => line.height() - spec.size.height,
    (_, None) => 0.0,
  }
}
