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
//! The walk is per glyph run and per atom, not per cluster: parley splits a
//! glyph run at every style change, every run is one item's, and every item
//! is in one innermost box. Collapsible whitespace hanging at the line's end
//! edge is no box's content (css-text-3 §4.1.3), so content extents are cut
//! at the line's hanging zone.

use parley::PositionedLayoutItem;

use super::edge::{EdgeRun, EdgeSide, SpanAt};
use super::{FlowSource, InlineFlow, InlineFragment};
use crate::layout_engine::geometry::{Point, Rect, Size};
use crate::layout_engine::text::paragraph::shape::Objects;
use crate::layout_engine::text::paragraph::{Additions, Direction, LineGeometry};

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
    let boxes = &self.boxes;
    if boxes.spans.is_empty() {
      return Vec::new();
    }
    let result = self.expect_result();
    let mut extents = Extents {
      spans: &boxes.spans,
      extents: vec![None; boxes.spans.len()],
    };
    let mut by_span: Vec<Vec<InlineFragment>> = vec![Vec::new(); boxes.spans.len()];

    let objects = Objects::of(&self.paragraph.natural);
    for line in self.paragraph.natural.lines().take(result.natural.len()) {
      let geometry = LineGeometry::of(&line);
      extents.extents.fill(None);
      self.line_extents(&line, &objects, &mut extents);
      for (span, extent) in extents.extents.iter().enumerate() {
        let Some((left, right)) = *extent else {
          continue;
        };
        let (_, _, edges) = boxes.span_spec(u32::try_from(span).expect("box count fits u32"));
        let (ascent, descent) = boxes.areas[span];
        let top = geometry.baseline - ascent - edges.top_inset;
        let bottom = geometry.baseline + descent + edges.bottom_inset;
        by_span[span].push(InlineFragment {
          item: boxes.spans[span].item,
          rect: Rect::new(Point::new(left, top), Size::new(right - left, bottom - top)),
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

  fn line_extents(
    &self,
    line: &parley::Line<'_, crate::layout_engine::style::TextBrush>,
    objects: &Objects,
    extents: &mut Extents<'_>,
  ) {
    let block = &self.paragraph.content.block;
    let additions = &self.paragraph.content.additions;
    let boxes = &self.boxes;
    let mut low = f32::INFINITY;
    let mut high = f32::NEG_INFINITY;
    for item in line.items() {
      let (start, advance) = match item {
        PositionedLayoutItem::GlyphRun(glyph_run) => (glyph_run.offset(), glyph_run.advance()),
        PositionedLayoutItem::InlineBox(inline_box) => (inline_box.x, inline_box.width),
      };
      low = low.min(start);
      high = high.max(start + advance);
    }
    let hanging = line.metrics().hanging_advance;
    let (visible_low, visible_high) = if self.paragraph.natural.is_rtl() {
      (low + hanging, high)
    } else {
      (low, high - hanging)
    };

    for item in line.items() {
      match item {
        PositionedLayoutItem::GlyphRun(glyph_run) => {
          let left = glyph_run.offset();
          let right = left + glyph_run.advance();
          match self.source_at(glyph_run.style_index()) {
            FlowSource::Strut => {}
            FlowSource::Run(item) => extents.add(
              boxes.item_span[item as usize],
              left.max(visible_low),
              right.min(visible_high),
            ),
            FlowSource::Edge(_) => {
              let start = objects.text_byte(glyph_run.run().text_range().start);
              if let Ok(edge) = boxes
                .edges
                .binary_search_by_key(&start, |edge| edge.bytes.start)
              {
                self.add_edge(
                  extents,
                  &boxes.edges[edge],
                  left,
                  right,
                  glyph_run.run().is_rtl(),
                );
              }
            }
          }
        }
        PositionedLayoutItem::InlineBox(inline_box) => {
          let slot = usize::try_from(inline_box.id).expect("slot ids index slots");
          let atom = block.boxes[slot].item;
          let (before, after) = additions.box_advance(slot);
          let right = inline_box.x + inline_box.width - after;
          extents.add(boxes.item_span[atom as usize], inline_box.x + before, right);
          self.add_atom_edges(extents, slot, inline_box.x, right, after);
        }
      }
    }
  }

  fn add_edge(&self, extents: &mut Extents<'_>, edge: &EdgeRun, left: f32, right: f32, rtl: bool) {
    let boxes = &self.boxes;
    let spans = &boxes.spans;
    let mut cursor = if rtl { right } else { left };
    for &(span, side) in &edge.members {
      let (_, _, edges) = boxes.span_spec(span);
      let parent = spans[span as usize].parent;
      let pieces = match side {
        EdgeSide::Start => [
          (edges.start_margin, parent),
          (edges.start_inset, Some(span)),
        ],
        EdgeSide::End => [(edges.end_inset, Some(span)), (edges.end_margin, parent)],
      };
      for (width, owner) in pieces {
        let (from, to) = if rtl {
          (cursor - width, cursor)
        } else {
          (cursor, cursor + width)
        };
        cursor = if rtl { from } else { to };
        extents.add(owner, from.min(to), from.max(to));
      }
    }
  }

  fn add_atom_edges(
    &self,
    extents: &mut Extents<'_>,
    slot: usize,
    left: f32,
    right: f32,
    after: f32,
  ) {
    let boxes = &self.boxes;
    let Some(&(start, end)) = boxes.slot_edges.get(slot) else {
      return;
    };
    let spans = &boxes.spans;
    let mut on_left: Vec<(f32, f32, u32)> = Vec::new();
    let mut on_right: Vec<(f32, f32, u32)> = Vec::new();
    if let Some(span) = start {
      let (_, direction, edges) = boxes.span_spec(span);
      let entry = (edges.start_margin, edges.start_inset, span);
      match direction {
        Direction::Ltr => on_left.push(entry),
        Direction::Rtl => on_right.push(entry),
      }
    }
    if let Some(span) = end {
      let (_, direction, edges) = boxes.span_spec(span);
      let entry = (edges.end_margin, edges.end_inset, span);
      match direction {
        Direction::Ltr => on_right.push(entry),
        Direction::Rtl => on_left.push(entry),
      }
    }
    let mut cursor = left;
    for (margin, inset, span) in on_left {
      extents.add(spans[span as usize].parent, cursor, cursor + margin);
      extents.add(Some(span), cursor + margin, cursor + margin + inset);
      cursor += margin + inset;
    }
    let mut cursor = right + after;
    for (margin, inset, span) in on_right {
      extents.add(spans[span as usize].parent, cursor - margin, cursor);
      extents.add(Some(span), cursor - margin - inset, cursor - margin);
      cursor -= margin + inset;
    }
  }
}
