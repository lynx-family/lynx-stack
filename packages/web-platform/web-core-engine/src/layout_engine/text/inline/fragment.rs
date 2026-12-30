// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Inline box fragments: one per line a non-atomic inline box is on.
//!
//! A fragment's block extent is the box's content area around the line's
//! baseline (CSS 2.2 §10.6.1): vertical alignment of a non-atomic box is not
//! applied, so that baseline is the line's. An inline box's margin is outside
//! its border box and inside its parent's, which is where it is counted.
//!
//! The walk is per line item: a run of text is one source item's, and every
//! source item is in one innermost box. Collapsible whitespace hanging at the line's end
//! edge is no box's content (css-text-3 §4.1.3), so content extents are cut
//! at the line's hanging zone. That zone is counted from the outermost place
//! an item of the line has, because an edge with a negative margin has a
//! negative advance: the content beside it can start before the line's offset
//! or end after the sum of the advances.

use super::edge::SpanAt;
use super::{InlineFlow, InlineFragment};
use crate::layout_engine::geometry::{Point, Rect, Size};
use crate::layout_engine::text::measured::{EdgeSide, ItemKind, MeasuredItem};

struct Extents<'a> {
  spans: &'a [SpanAt],
  extents: Vec<Option<(f32, f32)>>,
}

impl Extents<'_> {
  fn add(&mut self, mut span: Option<u32>, left: f32, right: f32) {
    if right <= left {
      return;
    }
    while let Some(index) = span {
      let entry = &mut self.extents[index as usize];
      *entry = Some(entry.map_or((left, right), |(min, max)| (min.min(left), max.max(right))));
      span = self.spans[index as usize].parent;
    }
  }
}

impl InlineFlow {
  pub(super) fn compute_fragments(&self) -> Vec<InlineFragment> {
    let spans = &self.boxes.places.spans;
    if spans.is_empty() {
      return Vec::new();
    }
    let lines = &self.expect_result().lines;
    let areas: Vec<(f32, f32)> = self
      .boxes
      .specs
      .iter()
      .map(|spec| {
        let metrics = self.measures.metrics_of(&spec.style);
        (
          metrics.ascent + spec.edges.top_inset,
          metrics.descent + spec.edges.bottom_inset,
        )
      })
      .collect();
    let mut extents = Extents {
      spans,
      extents: vec![None; spans.len()],
    };
    let mut by_span: Vec<Vec<InlineFragment>> = vec![Vec::new(); spans.len()];
    for (index, line) in lines.lines.iter().enumerate() {
      extents.extents.fill(None);
      let items = lines.items(index);
      let (left, right) = items
        .iter()
        .fold((f32::INFINITY, f32::NEG_INFINITY), |(left, right), item| {
          (left.min(item.x), right.max(item.x + item.advance))
        });
      let (low, high) = if self.paragraph.is_rtl() {
        (left + line.hanging, right)
      } else {
        (left, right - line.hanging)
      };
      for item in items {
        self.add_item(&mut extents, item, low, high);
      }
      for (span, extent) in extents.extents.iter().enumerate() {
        let Some((left, right)) = *extent else {
          continue;
        };
        let (above, below) = areas[span];
        by_span[span].push(InlineFragment {
          item: spans[span].item,
          rect: Rect::new(
            Point::new(left, line.geometry.baseline - above),
            Size::new(right - left, above + below),
          ),
          first: false,
          last: false,
        });
      }
    }

    let mut fragments = Vec::new();
    for mut list in by_span {
      if let Some(first) = list.first_mut() {
        first.first = true;
      }
      if let Some(last) = list.last_mut() {
        last.last = true;
      }
      fragments.append(&mut list);
    }
    fragments
  }

  fn add_item(&self, extents: &mut Extents<'_>, item: &MeasuredItem, low: f32, high: f32) {
    let content = self.paragraph.content();
    let places = &self.boxes.places;
    let (left, right) = (item.x, item.x + item.advance);
    match item.kind {
      ItemKind::Text { style } | ItemKind::Tab { style } | ItemKind::LineEnd { style } => {
        let source = content.styles[style as usize].source;
        extents.add(
          places.item_span[source as usize],
          left.max(low),
          right.min(high),
        );
      }
      ItemKind::Atom { slot, .. } => {
        let source = self.block.boxes[slot as usize].item;
        extents.add(places.item_span[source as usize], left, right);
      }
      ItemKind::Edge { edge } => {
        let edge = content.edges[edge as usize];
        let edges = &self.boxes.specs[edge.span as usize].edges;
        let parent = places.spans[edge.span as usize].parent;
        let (margin, margin_first) = match edge.side {
          EdgeSide::Start => (edges.start_margin, !item.is_rtl()),
          EdgeSide::End => (edges.end_margin, item.is_rtl()),
        };
        let between = if margin_first {
          left + margin
        } else {
          right - margin
        };
        let (outer, inner) = if margin_first {
          ((left, between), (between, right))
        } else {
          ((between, right), (left, between))
        };
        extents.add(parent, outer.0.min(outer.1), outer.0.max(outer.1));
        extents.add(Some(edge.span), inner.0.min(inner.1), inner.0.max(inner.1));
      }
    }
  }
}
