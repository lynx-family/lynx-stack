// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Vertical alignment of atomic boxes within their lines, in parley's
//! vocabulary.
//!
//! Parley 0.12 aligns an inline box itself: CSS 2.2 §10.8.1 line boxes, with
//! `vertical-align` as css-inline-3's `alignment-baseline` plus
//! `baseline-shift`. A box sits against the span that contains it, which for
//! every box a `StyleRunBuilder` takes is the root inline box — parley's
//! style 0, the paragraph's strut — so `text-top`, `text-bottom`, `middle`,
//! `sub` and `super` read the root's font, and `top` and `bottom` the line
//! box. Parley also places the box: `PositionedInlineBox::y` is its top edge.

use parley::{Layout, VerticalAlign as ParleyVerticalAlign, WhiteSpaceCollapse};

use super::shape::{self, ShapeSpan};
use super::style::{BreakStyle, LineHeight, RunStyle, VerticalAlign};
use crate::layout_engine::style::TextBrush;
use crate::layout_engine::text::TextContext;

pub(in crate::layout_engine::text) fn parley_vertical_align(
  value: VerticalAlign,
  percent_basis: f32,
) -> ParleyVerticalAlign {
  match value {
    VerticalAlign::Baseline => ParleyVerticalAlign::BASELINE,
    VerticalAlign::Sub => ParleyVerticalAlign::SUB,
    VerticalAlign::Super => ParleyVerticalAlign::SUPER,
    VerticalAlign::Top => ParleyVerticalAlign::TOP,
    VerticalAlign::TextTop => ParleyVerticalAlign::TEXT_TOP,
    VerticalAlign::Middle | VerticalAlign::Center => ParleyVerticalAlign::MIDDLE,
    VerticalAlign::Bottom => ParleyVerticalAlign::BOTTOM,
    VerticalAlign::TextBottom => ParleyVerticalAlign::TEXT_BOTTOM,
    VerticalAlign::Length(raise) => ParleyVerticalAlign::length(raise),
    VerticalAlign::Percent(fraction) => ParleyVerticalAlign::length(fraction * percent_basis),
  }
}

pub(in crate::layout_engine::text) fn percent_basis(
  layout: &Layout<TextBrush>,
  root: Option<&RunStyle>,
) -> f32 {
  match root.map(|style| (style.line_height, style.font_size)) {
    Some((LineHeight::Px(px), _)) => px,
    Some((LineHeight::Number(factor), font_size)) => factor * font_size,
    Some((LineHeight::Normal, _)) => layout
      .root_span_metrics()
      .map_or(0.0, |metrics| metrics.ascent + metrics.descent),
    None => 0.0,
  }
}

pub fn used_line_height(context: &mut TextContext, style: &RunStyle) -> f32 {
  match style.line_height {
    LineHeight::Px(px) => px,
    LineHeight::Number(factor) => factor * style.font_size,
    LineHeight::Normal => {
      const PROBE: &str = "0";
      let spans = [ShapeSpan {
        bytes: 0..PROBE.len(),
        style,
        breaking: BreakStyle::default(),
        hanging: WhiteSpaceCollapse::Collapse,
        source: (),
        extra_spacing: 0.0,
      }];
      shape::with_probe(context, PROBE, &spans, Vec::new(), |layout| {
        layout.break_all_lines(None);
        layout
          .lines()
          .next()
          .map_or(0.0, |line| line.metrics().line_height)
      })
      .unwrap_or(0.0)
    }
  }
}

#[cfg(test)]
mod tests {
  #![allow(clippy::float_cmp)]

  use super::*;

  #[test]
  fn every_value_maps_onto_parley_s_vocabulary() {
    for (value, expected) in [
      (VerticalAlign::Baseline, ParleyVerticalAlign::BASELINE),
      (VerticalAlign::Sub, ParleyVerticalAlign::SUB),
      (VerticalAlign::Super, ParleyVerticalAlign::SUPER),
      (VerticalAlign::Top, ParleyVerticalAlign::TOP),
      (VerticalAlign::TextTop, ParleyVerticalAlign::TEXT_TOP),
      (VerticalAlign::Middle, ParleyVerticalAlign::MIDDLE),
      (VerticalAlign::Center, ParleyVerticalAlign::MIDDLE),
      (VerticalAlign::Bottom, ParleyVerticalAlign::BOTTOM),
      (VerticalAlign::TextBottom, ParleyVerticalAlign::TEXT_BOTTOM),
      (VerticalAlign::Length(6.0), ParleyVerticalAlign::length(6.0)),
      (
        VerticalAlign::Percent(0.5),
        ParleyVerticalAlign::length(10.0),
      ),
    ] {
      assert_eq!(parley_vertical_align(value, 20.0), expected, "{value:?}");
    }
  }
}
