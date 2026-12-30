// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Where things are in a laid-out paragraph.
//!
//! [`LaidOut`] reads a paragraph, its lines and the host's measurements
//! together. A position inside a run is the measured advance of the run's text
//! before it, always up to a grapheme boundary and in the string the run's own
//! advance was measured in; in a right-to-left run it is counted from the run's
//! right edge. A search for the boundary nearest to a position measures as many
//! beginnings as a binary search has steps.
//!
//! Offsets here are bytes of the laid-out text, with a U+FFFC before each
//! atomic box. The queries in source units take the
//! [`NormalizedBlock`] the content was built from, which has the map.
//!
//! The lines a consumer reports can be more than the ones here, when a
//! truncated paragraph shows nothing on one of them, so a range query takes
//! each reported line with its place.
//!
//! The truncation searches count the characters a cut can fall before: the
//! graphemes and atomic boxes of a line in logical order, up to the end of what
//! the line shows. They give the unit to cut at and decide nothing about the
//! marker.

use core::cmp::Ordering;
use core::ops::Range;

use super::breaker::Place;
use super::cache::Measures;
use super::font::FontMetrics;
use super::line::{ItemKind, MeasuredItem, MeasuredLines};
use super::paragraph::{MeasuredParagraph, SegmentKind, layout_byte};
use super::stretch::part_advance;
use crate::layout_engine::geometry::{Point, Rect, Size};
use crate::layout_engine::text::paragraph::LineGeometry;
use crate::layout_engine::text::paragraph::content::NormalizedBlock;

#[derive(Debug, Clone, Copy)]
pub(crate) struct LaidOut<'a> {
  pub(in crate::layout_engine::text) paragraph: &'a MeasuredParagraph,
  pub(in crate::layout_engine::text) lines: &'a MeasuredLines,
  pub(in crate::layout_engine::text) measures: &'a Measures,
}

#[derive(Debug, Clone, Copy)]
pub(in crate::layout_engine::text) struct ContentEnd {
  pub(in crate::layout_engine::text) byte: u32,
  pub(in crate::layout_engine::text) atoms: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::layout_engine::text) struct NaturalLine {
  pub(in crate::layout_engine::text) start_unit: u32,
  pub(in crate::layout_engine::text) end_unit: u32,
  pub(in crate::layout_engine::text) consumed_end: u32,
  pub(in crate::layout_engine::text) start_byte: u32,
  pub(in crate::layout_engine::text) end_byte: u32,
}

impl NaturalLine {
  pub(in crate::layout_engine::text) const fn is_empty(&self) -> bool {
    self.start_unit == self.consumed_end
  }

  pub(in crate::layout_engine::text) const fn units(&self) -> Range<u32> {
    self.start_unit..self.end_unit
  }
}

type Order = (u32, u32);

struct Piece<'a> {
  item: &'a MeasuredItem,
  end: u32,
  advance: f32,
}

impl<'a> LaidOut<'a> {
  pub(in crate::layout_engine::text) fn font_metrics(&self, style: u32) -> FontMetrics {
    self.paragraph.fonts(self.measures).runs[style as usize].metrics
  }

  pub(in crate::layout_engine::text) fn font_size(&self, style: u32) -> f32 {
    self.paragraph.content.styles[style as usize]
      .style
      .font_size
  }

  pub(in crate::layout_engine::text) fn text_of(&self, item: &MeasuredItem) -> &'a str {
    self.paragraph.slice(&item.bytes)
  }

  pub(super) fn natural_prefix(&self, item: &MeasuredItem, byte: u32) -> f32 {
    if byte <= item.bytes.start {
      return 0.0;
    }
    if byte >= item.bytes.end {
      return item.natural;
    }
    match item.kind {
      ItemKind::Text { style } => {
        let font = self.paragraph.fonts(self.measures).runs[style as usize].at(item.level);
        part_advance(
          self.paragraph,
          self.measures,
          font,
          item.measured_from,
          &(item.bytes.start..byte),
        )
      }
      _ => 0.0,
    }
  }

  fn prefix(&self, line: usize, item: &MeasuredItem, byte: u32) -> f32 {
    let natural = self.natural_prefix(item, byte);
    let gap = self.lines.lines[line].word_gap;
    if gap == 0.0 || item.separators == 0 {
      return natural;
    }
    let counted = self
      .paragraph
      .separators(item.kind, &item.bytes, byte)
      .min(item.separators);
    #[expect(clippy::cast_precision_loss, reason = "a line has few separators")]
    let stretched = gap.mul_add(counted as f32, natural);
    stretched
  }

  pub(in crate::layout_engine::text) fn x_at(
    &self,
    line: usize,
    item: &MeasuredItem,
    byte: u32,
  ) -> f32 {
    let prefix = self.prefix(line, item, byte);
    if item.is_rtl() {
      item.x + item.advance - prefix
    } else {
      item.x + prefix
    }
  }

  pub(super) fn grapheme_at(&self, line: usize, item: &MeasuredItem, distance: f32) -> Range<u32> {
    let last = self.paragraph.analysis.grapheme_start(item.bytes.end - 1);
    let start = self
      .paragraph
      .analysis
      .last_boundary(item.bytes.start..=last, |byte| {
        self.prefix(line, item, byte) < distance
      })
      .unwrap_or(item.bytes.start);
    start
      ..self
        .paragraph
        .analysis
        .grapheme_end(start)
        .min(item.bytes.end)
  }

  const fn order_of(item: &MeasuredItem) -> Order {
    match item.kind {
      ItemKind::Edge { edge } => (item.bytes.start, edge),
      _ => (item.bytes.start, u32::MAX),
    }
  }

  fn order_of_place(&self, place: Place) -> Order {
    let edge = self
      .paragraph
      .chunks
      .get(place.chunk as usize)
      .and_then(
        |chunk| match self.paragraph.segments[chunk.segment as usize].kind {
          SegmentKind::Edge { edge } => Some(edge),
          _ => None,
        },
      );
    (place.byte, edge.unwrap_or(u32::MAX))
  }

  pub(in crate::layout_engine::text) fn static_position(
    &self,
    byte: u32,
    edges_before: u32,
  ) -> Point<f32> {
    let Some(last) = self.lines.lines.len().checked_sub(1) else {
      return Point::ZERO;
    };
    let place = self
      .paragraph
      .content
      .edges
      .get(edges_before as usize)
      .filter(|edge| layout_byte(edge) == byte)
      .map_or((byte, u32::MAX), |_| (byte, edges_before));
    let index = self
      .lines
      .lines
      .iter()
      .position(|line| place < self.order_of_place(line.end))
      .unwrap_or(last);
    let line = &self.lines.lines[index];
    let items = self.lines.items(index);
    let side = |item: &MeasuredItem, leading: bool| {
      let rtl = if matches!(item.kind, ItemKind::Atom { .. }) {
        self.paragraph.is_rtl()
      } else {
        item.is_rtl()
      };
      if rtl == leading {
        item.x + item.advance
      } else {
        item.x
      }
    };
    let inside = items
      .iter()
      .find(|item| item.bytes.start < byte && byte < item.bytes.end);
    let after = || {
      items
        .iter()
        .filter(|item| Self::order_of(item) >= place)
        .min_by_key(|item| Self::order_of(item))
    };
    let before = || items.iter().max_by_key(|item| Self::order_of(item));
    let x = inside
      .map(|item| self.x_at(index, item, byte))
      .or_else(|| after().map(|item| side(item, true)))
      .or_else(|| before().map(|item| side(item, false)))
      .unwrap_or(line.offset);
    Point::new(x, line.geometry.top)
  }

  pub(in crate::layout_engine::text) fn source_lines(
    &self,
    block: &NormalizedBlock,
  ) -> Vec<NaturalLine> {
    let objects = &self.paragraph.objects;
    (0..self.lines.lines.len())
      .map(|index| {
        let bytes = self.lines.lines[index].bytes();
        let start_byte = objects.text_byte(bytes.start);
        let end_byte = objects.text_byte(bytes.end);
        let first = objects.at.partition_point(|&at| at < bytes.start);
        let last = objects.at.partition_point(|&at| at < bytes.end);
        let boxes = block.boxes[first..last]
          .iter()
          .map(|entry| entry.unit..entry.unit + 1)
          .reduce(|all, units| all.start.min(units.start)..all.end.max(units.end));
        let (text, map) = (&block.text, &block.map);
        let units = (start_byte < end_byte).then(|| {
          let visible = map.visible_end(text, start_byte, end_byte);
          (
            map.byte_to_unit(text, start_byte),
            map.unit_before(text, visible),
            map.unit_before(text, end_byte),
          )
        });
        let (start_unit, end_unit, consumed_end) = match (units, boxes) {
          (Some((start, end, consumed)), Some(boxes)) => (
            start.min(boxes.start),
            end.max(boxes.end),
            consumed.max(boxes.end),
          ),
          (Some(units), None) => units,
          (None, Some(boxes)) => (boxes.start, boxes.end, boxes.end),
          (None, None) => {
            let unit = map.unit_before(text, start_byte);
            (unit, unit, unit)
          }
        };
        NaturalLine {
          start_unit,
          end_unit,
          consumed_end,
          start_byte,
          end_byte,
        }
      })
      .collect()
  }

  pub(in crate::layout_engine::text) fn range_boxes(
    &self,
    block: &NormalizedBlock,
    reported: impl Iterator<Item = (Range<u32>, LineGeometry)> + Clone,
    content: ContentEnd,
    start: u32,
    end: u32,
  ) -> Option<Vec<Rect<f32>>> {
    if start > end || end > block.map.source_len() {
      return None;
    }
    if start == end {
      let (_, place) = reported
        .clone()
        .take_while(|(units, _)| units.start <= start)
        .last()
        .or_else(|| reported.clone().next())?;
      return Some(vec![Rect::new(
        Point::new(0.0, 0.0),
        Size::new(0.0, place.height),
      )]);
    }
    let mut boxes = Vec::new();
    for (index, (span, place)) in reported.enumerate().take(self.lines.lines.len()) {
      let units = start.max(span.start)..end.min(span.end);
      if units.is_empty() {
        continue;
      }
      let extent = self
        .lines
        .items(index)
        .iter()
        .filter_map(|item| self.extent_of(block, index, item, content, &units))
        .reduce(|all, extent| (all.0.min(extent.0), all.1.max(extent.1)));
      if let Some((left, right)) = extent {
        boxes.push(Rect::new(
          Point::new(left, place.top),
          Size::new(right - left, place.height),
        ));
      }
    }
    Some(boxes)
  }

  fn extent_of(
    &self,
    block: &NormalizedBlock,
    line: usize,
    item: &MeasuredItem,
    content: ContentEnd,
    units: &Range<u32>,
  ) -> Option<(f32, f32)> {
    match item.kind {
      ItemKind::Edge { .. } => None,
      ItemKind::Atom { slot, .. } => {
        let slot = slot as usize;
        (slot < content.atoms && units.contains(&block.boxes[slot].unit))
          .then_some((item.x, item.x + item.advance))
      }
      ItemKind::Text { .. } | ItemKind::Tab { .. } | ItemKind::LineEnd { .. } => {
        let objects = &self.paragraph.objects;
        let base = item.bytes.start - objects.text_byte(item.bytes.start);
        let end = item.bytes.end.min(content.byte + base);
        if end <= item.bytes.start {
          return None;
        }
        let analysis = &self.paragraph.analysis;
        let (text, map) = (&block.text, &block.map);
        let last = analysis.grapheme_start(end - 1).max(item.bytes.start);
        let from = analysis
          .last_boundary(item.bytes.start..=last, |byte| {
            map.unit_before(text, byte - base) <= units.start
          })
          .unwrap_or(item.bytes.start);
        let to = analysis.last_boundary(item.bytes.start..=last, |byte| {
          map.byte_to_unit(text, byte - base) < units.end
        });
        let to = match to {
          Some(byte) => byte,
          None if map.byte_to_unit(text, item.bytes.start - base) < units.end => item.bytes.start,
          None => return None,
        };
        let stop = analysis.grapheme_end(to).min(item.bytes.end);
        if from > to || map.unit_before(text, stop.min(end) - base) <= units.start {
          return None;
        }
        let (a, b) = (self.x_at(line, item, from), self.x_at(line, item, stop));
        Some((a.min(b), a.max(b)))
      }
    }
  }

  fn unit_of(&self, block: &NormalizedBlock, item: &MeasuredItem, byte: u32) -> u32 {
    if let ItemKind::Atom { slot, .. } = item.kind {
      return block.boxes[slot as usize].unit;
    }
    let byte = self.paragraph.objects.text_byte(byte);
    block.map.byte_to_unit(&block.text, byte)
  }

  fn pieces(&self, block: &NormalizedBlock, line: usize, end_unit: u32) -> Vec<Piece<'a>> {
    let analysis = &self.paragraph.analysis;
    let mut pieces: Vec<Piece<'a>> = self
      .lines
      .items(line)
      .iter()
      .filter(|item| !matches!(item.kind, ItemKind::Edge { .. }))
      .filter(|item| self.unit_of(block, item, item.bytes.start) < end_unit)
      .map(|item| {
        let last = analysis.grapheme_start(item.bytes.end - 1);
        let end = if self.unit_of(block, item, last) < end_unit {
          item.bytes.end
        } else {
          analysis
            .last_boundary(item.bytes.start..=last, |byte| {
              self.unit_of(block, item, byte) < end_unit
            })
            .map_or(item.bytes.end, |byte| analysis.grapheme_end(byte))
        };
        Piece {
          item,
          end,
          advance: self.natural_prefix(item, end),
        }
      })
      .collect();
    pieces.sort_unstable_by_key(|piece| piece.item.bytes.start);
    pieces
  }

  pub(in crate::layout_engine::text) fn retreat_for_width(
    &self,
    block: &NormalizedBlock,
    line: usize,
    source: &NaturalLine,
    needed: f32,
  ) -> u32 {
    const LEAST_REMOVED: u32 = 2;

    let analysis = &self.paragraph.analysis;
    let pieces = self.pieces(block, line, source.end_unit);
    let mut freed = 0.0;
    let mut removed = 0;
    let mut cut = source.start_unit;
    for piece in pieces.iter().rev() {
      let bytes = piece.item.bytes.start..piece.end;
      let mut latest = piece.end;
      while latest > bytes.start && (removed < LEAST_REMOVED || latest == piece.end) {
        latest = analysis.grapheme_start(latest - 1).max(bytes.start);
        removed += 1;
      }
      let leaves_room =
        |byte: u32| freed + piece.advance - self.natural_prefix(piece.item, byte) >= needed;
      cut = self.unit_of(block, piece.item, bytes.start);
      if removed >= LEAST_REMOVED && leaves_room(bytes.start) {
        let byte = analysis
          .last_boundary(bytes.start..=latest, leaves_room)
          .unwrap_or(bytes.start);
        return self.unit_of(block, piece.item, byte);
      }
      freed += piece.advance;
    }
    cut
  }

  pub(in crate::layout_engine::text) fn clip_boundary(
    &self,
    block: &NormalizedBlock,
    line: usize,
    source: &NaturalLine,
    limit: f32,
  ) -> u32 {
    let mut before = 0.0;
    for piece in self.pieces(block, line, source.end_unit) {
      if before + piece.advance > limit {
        let start = piece.item.bytes.start;
        let last = self
          .paragraph
          .analysis
          .grapheme_start(piece.end - 1)
          .max(start);
        let byte = self
          .paragraph
          .analysis
          .last_boundary(start..=last, |byte| {
            before + self.natural_prefix(piece.item, byte) <= limit
          })
          .unwrap_or(start);
        return self.unit_of(block, piece.item, byte);
      }
      before += piece.advance;
    }
    source.end_unit
  }

  pub(in crate::layout_engine::text) fn line_at(&self, y: f32) -> Option<usize> {
    let last = self.lines.lines.len().checked_sub(1)?;
    let index = self.lines.lines.partition_point(|line| {
      let bottom = line.geometry.top + line.geometry.height;
      matches!(
        bottom.partial_cmp(&y),
        Some(Ordering::Less | Ordering::Equal)
      )
    });
    Some(index.min(last))
  }
}
