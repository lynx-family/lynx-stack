// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Source-range geometry over a laid-out paragraph: the boxes a source range
//! occupies, for both paragraph kinds.
//!
//! Each consumer hands in the layout its glyphs are drawn from, its reported
//! lines (each its source range and its line box, [`ReportedLine`]), and
//! where the content ends in that layout's text; the walk over clusters is
//! the core's ([`Paragraph::for_each_extent`]), so the two paragraph kinds
//! cannot disagree about which unit a cluster belongs to.

use core::ops::Range;

use parley::Layout;

use super::shape::{NaturalLine, Objects};
use super::{Additions, LineGeometry, Paragraph};
use crate::layout_engine::geometry::{Point, Rect, Size};
use crate::layout_engine::style::TextBrush;

pub(in crate::layout_engine::text) trait ReportedLine {
  fn source_range(&self) -> Range<u32>;

  fn line_box(&self, layout: &Layout<TextBrush>, index: usize) -> LineGeometry;
}

impl ReportedLine for NaturalLine {
  fn source_range(&self) -> Range<u32> {
    self.start_unit..self.end_unit
  }

  fn line_box(&self, layout: &Layout<TextBrush>, index: usize) -> LineGeometry {
    LineGeometry::of(
      &layout
        .get(index)
        .expect("a laid-out line per reported line"),
    )
  }
}

pub(in crate::layout_engine::text) struct Displayed<'a, L> {
  pub(in crate::layout_engine::text) layout: &'a Layout<TextBrush>,
  pub(in crate::layout_engine::text) lines: &'a [L],
  pub(in crate::layout_engine::text) cut_byte: usize,
  pub(in crate::layout_engine::text) content_slots: usize,
}

impl<S, A: Additions> Paragraph<S, A> {
  pub(in crate::layout_engine::text) fn range_boxes_in<L: ReportedLine>(
    &self,
    displayed: &Displayed<'_, L>,
    start: u32,
    end: u32,
  ) -> Option<Vec<Rect<f32>>> {
    if start > end || end > self.content.block.map.source_len() {
      return None;
    }
    let lines = displayed.lines;
    if start == end {
      let line = lines
        .iter()
        .rposition(|line| line.source_range().start <= start)
        .or_else(|| (!lines.is_empty()).then_some(0))?;
      return Some(vec![Rect::new(
        Point::new(0.0, 0.0),
        Size::new(0.0, lines[line].line_box(displayed.layout, line).height),
      )]);
    }

    let objects = Objects::of(displayed.layout);
    let mut boxes = Vec::new();
    for (index, (line, reported)) in displayed.layout.lines().zip(lines).enumerate() {
      let span = reported.source_range();
      let low = start.max(span.start);
      let high = end.min(span.end);
      if low >= high {
        continue;
      }
      let mut extent: Option<(f32, f32)> = None;
      self.for_each_extent(
        &line,
        &objects,
        displayed.cut_byte,
        displayed.content_slots,
        |units, left, right| {
          if units.start < high && units.end > low {
            extent =
              Some(extent.map_or((left, right), |(min, max)| (min.min(left), max.max(right))));
          }
        },
      );
      if let Some((left, right)) = extent {
        let place = reported.line_box(displayed.layout, index);
        boxes.push(Rect::new(
          Point::new(left, place.top),
          Size::new(right - left, place.height),
        ));
      }
    }
    Some(boxes)
  }
}
