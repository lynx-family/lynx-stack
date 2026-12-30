// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The lines of a laid-out paragraph and what is on them.
//!
//! A [`MeasuredItem`] is one thing with a place on a line: a run of text of
//! one style and one direction, a preserved tab, an atomic box, an inline box
//! edge, or the forced break that ends the line. Items are in visual order,
//! from the left, and their advances add up to the line's. A run's natural
//! advance is what its text has in the string the host measured, which can start
//! in a run before it ([`stretch`](super::stretch)); the item keeps the byte
//! where that string starts, so that a position in the run is measured in the
//! same string. Justification adds [`word_gap`](MeasuredLine::word_gap) after each of its
//! separators, except one that is the last thing the line shows.
//!
//! The level of an edge beside an atomic box is the one of the edge's own
//! inline box, so what is on its left is known from the item.
//!
//! White space at a line's end hangs: it has a place, but the line's box does
//! not grow for it and alignment leaves it out. At a soft wrap all of it
//! hangs, and when there is none the hanging advance is exactly zero: a sum of
//! parts is not subtracted from the whole there. Before a forced break and at the end of the text, preserved white
//! space hangs only as far as it overflows (CSS Text 3 §4.1.2), so with no
//! width it counts in full.
//!
//! In a left-to-right paragraph the indent is on the left and hanging white
//! space on the right; in a right-to-left one, the reverse. Alignment moves a
//! line only within free space: an overflowing line keeps its start edge.
//!
//! Alignment reads nothing the breaker decided on, so
//! [`align`](MeasuredLines::align) can place the same lines again in another
//! width.

use core::ops::Range;

use super::breaker::{BreakReason, BrokenLine, Fill, Place, Request, break_lines};
use super::cache::Measures;
use super::content::small;
use super::paragraph::{MeasuredParagraph, SegmentKind, is_rtl};
use super::stretch::{self, Stretch, visual_order};
use super::vertical::{Extent, atom_top, line_extent};
use crate::layout_engine::geometry::Size;
use crate::layout_engine::text::paragraph::{
  BlockConstraint, BlockMetrics, Direction, IndentKeywords, LineGeometry, TextAlign,
  WhiteSpaceCollapse,
};

#[derive(Debug, Clone, Copy, PartialEq)]
pub(in crate::layout_engine::text) enum ItemKind {
  Text { style: u32 },
  Tab { style: u32 },
  Atom { slot: u32, top: f32 },
  Edge { edge: u32 },
  LineEnd { style: u32 },
}

#[derive(Debug, Clone)]
pub(in crate::layout_engine::text) struct MeasuredItem {
  pub(in crate::layout_engine::text) kind: ItemKind,
  pub(in crate::layout_engine::text) bytes: Range<u32>,
  pub(in crate::layout_engine::text) level: u8,
  pub(in crate::layout_engine::text) x: f32,
  pub(in crate::layout_engine::text) advance: f32,
  pub(super) natural: f32,
  pub(super) measured_from: u32,
  pub(super) separators: u32,
}

impl MeasuredItem {
  pub(in crate::layout_engine::text) const fn is_rtl(&self) -> bool {
    is_rtl(self.level)
  }
}

#[derive(Debug, Clone)]
pub(in crate::layout_engine::text) struct MeasuredLine {
  pub(super) start: Place,
  pub(super) end: Place,
  pub(in crate::layout_engine::text) reason: BreakReason,
  pub(in crate::layout_engine::text) geometry: LineGeometry,
  pub(in crate::layout_engine::text) indent: f32,
  pub(in crate::layout_engine::text) advance: f32,
  pub(in crate::layout_engine::text) hanging: f32,
  pub(in crate::layout_engine::text) offset: f32,
  pub(in crate::layout_engine::text) word_gap: f32,
  items: Range<u32>,
}

impl MeasuredLine {
  pub(in crate::layout_engine::text) const fn bytes(&self) -> Range<u32> {
    self.start.byte..self.end.byte
  }

  fn used_width(&self) -> f32 {
    self.indent.max(0.0) + self.advance - self.hanging
  }
}

#[derive(Debug, Clone, Default)]
pub(in crate::layout_engine::text) struct MeasuredLines {
  pub(in crate::layout_engine::text) lines: Vec<MeasuredLine>,
  items: Vec<MeasuredItem>,
  pub(in crate::layout_engine::text) size: Size<f32>,
  pub(in crate::layout_engine::text) complete: bool,
}

#[derive(Debug, Clone, Copy)]
pub(in crate::layout_engine::text) struct LineRequest {
  pub(in crate::layout_engine::text) constraint: BlockConstraint,
  pub(in crate::layout_engine::text) indent: IndentKeywords,
  pub(in crate::layout_engine::text) max_lines: Option<u32>,
  pub(in crate::layout_engine::text) align: TextAlign,
  pub(in crate::layout_engine::text) direction: Direction,
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub(in crate::layout_engine) struct ContentWidths {
  pub(in crate::layout_engine) min: f32,
  pub(in crate::layout_engine) max: f32,
}

impl MeasuredLines {
  pub(in crate::layout_engine::text) fn items(&self, line: usize) -> &[MeasuredItem] {
    let items = &self.lines[line].items;
    &self.items[items.start as usize..items.end as usize]
  }

  pub(in crate::layout_engine::text) fn metrics(&self) -> BlockMetrics {
    BlockMetrics {
      size: self.size,
      first_baseline: self.lines.first().map(|line| line.geometry.baseline),
      last_baseline: self.lines.last().map(|line| line.geometry.baseline),
    }
  }

  pub(in crate::layout_engine::text) fn align(
    &mut self,
    paragraph: &MeasuredParagraph,
    width: Option<f32>,
    align: TextAlign,
    direction: Direction,
  ) {
    let width = width.unwrap_or(self.size.width);
    let base_rtl = paragraph.is_rtl();
    for line in &mut self.lines {
      let items = &mut self.items[line.items.start as usize..line.items.end as usize];
      let free = width - line.indent - line.advance + line.hanging;
      let ends_paragraph = line.reason != BreakReason::Soft;
      let separators: u32 = items.iter().map(|item| item.separators).sum();
      let justified =
        align == TextAlign::Justify && !ends_paragraph && separators > 0 && free > 0.0;
      let left = if align == TextAlign::Justify {
        !base_rtl
      } else {
        align.is_left(direction)
      };
      let shift = if justified {
        0.0
      } else if free <= 0.0 {
        if base_rtl { free } else { 0.0 }
      } else if align == TextAlign::Center {
        free / 2.0
      } else if left {
        0.0
      } else {
        free
      };
      #[expect(clippy::cast_precision_loss, reason = "a line has few separators")]
      let gap = if justified {
        free / separators as f32
      } else {
        0.0
      };
      line.word_gap = gap;
      line.offset = shift + if base_rtl { -line.hanging } else { line.indent };
      let mut x = line.offset;
      for item in items {
        item.x = x;
        #[expect(clippy::cast_precision_loss, reason = "a line has few separators")]
        let stretched = gap.mul_add(item.separators as f32, item.natural);
        item.advance = stretched;
        x += stretched;
      }
    }
  }
}

pub(super) const fn is_separator(character: char) -> bool {
  matches!(character, ' ' | '\u{A0}')
}

impl MeasuredParagraph {
  pub(in crate::layout_engine::text) fn lay_out(
    &self,
    measures: &Measures,
    request: &LineRequest,
  ) -> MeasuredLines {
    let broken = break_lines(
      self,
      measures,
      &Request {
        constraint: request.constraint,
        indent: request.indent,
        max_lines: request.max_lines,
        fill: Fill::Width,
      },
    );
    let mut stretches: Vec<Vec<Stretch>> = broken
      .iter()
      .map(|line| {
        let mut stretches = stretch::between(self, line.start, line.end);
        stretch::reset_trailing_levels(self, &mut stretches);
        stretch::find_groups(self, measures, &mut stretches);
        stretches
      })
      .collect();
    let shown: Vec<Vec<Stretch>> = broken
      .iter()
      .map(|line| stretch::shown_between(self, measures, line.start, line.content_end(self)))
      .collect();
    measures.prime(
      &mut stretches
        .iter()
        .chain(&shown)
        .flatten()
        .filter_map(|stretch| stretch::string_through(self, measures, stretch))
        .collect(),
    );

    let mut laid = MeasuredLines {
      complete: broken
        .last()
        .is_none_or(|line| line.end.chunk as usize >= self.chunks.len()),
      ..MeasuredLines::default()
    };
    let mut top = 0.0;
    for (line, stretches) in broken.iter().zip(&mut stretches) {
      stretch::measure(self, measures, stretches, line.indent);
      let placed = self.place_line(measures, request, line, stretches, top, &mut laid.items);
      top += placed.geometry.height;
      laid.lines.push(placed);
    }
    if self.has_blank_line(&laid, request.max_lines) {
      let line = self.blank_line(measures, request, &laid, top);
      top += line.geometry.height;
      laid.lines.push(line);
    }
    laid.size = Size::new(
      laid
        .lines
        .iter()
        .map(MeasuredLine::used_width)
        .fold(0.0, f32::max),
      top,
    );
    laid.align(
      self,
      request.constraint.max_advance(),
      request.align,
      request.direction,
    );
    laid
  }

  pub(in crate::layout_engine::text) fn content_widths(
    &self,
    measures: &Measures,
    indent: f32,
    keywords: IndentKeywords,
  ) -> ContentWidths {
    let widest = self
      .lay_out(
        measures,
        &LineRequest {
          constraint: BlockConstraint::new(None, indent),
          indent: keywords,
          max_lines: None,
          align: TextAlign::Start,
          direction: Direction::Ltr,
        },
      )
      .size
      .width;
    let min = self.min_content_width(measures, indent, keywords);
    ContentWidths {
      min,
      max: widest.max(min),
    }
  }

  pub(in crate::layout_engine::text) fn min_content_width(
    &self,
    measures: &Measures,
    indent: f32,
    keywords: IndentKeywords,
  ) -> f32 {
    let narrow = break_lines(
      self,
      measures,
      &Request {
        constraint: BlockConstraint::new(None, indent),
        indent: keywords,
        max_lines: None,
        fill: Fill::Narrowest,
      },
    );
    let bounds: Vec<(Place, Place)> = narrow
      .iter()
      .map(|line| (line.start, line.content_end(self)))
      .collect();
    stretch::prime_shown(self, measures, &bounds);
    narrow
      .iter()
      .zip(bounds)
      .map(|(line, (start, end))| {
        line.indent.max(0.0) + stretch::shown_advance(self, measures, start, end, line.indent)
      })
      .fold(0.0, f32::max)
  }

  fn place_line(
    &self,
    measures: &Measures,
    request: &LineRequest,
    line: &BrokenLine,
    stretches: &[Stretch],
    top: f32,
    items: &mut Vec<MeasuredItem>,
  ) -> MeasuredLine {
    let advance = stretches.iter().map(|stretch| stretch.advance).sum();
    let available = request
      .constraint
      .max_advance()
      .map(|width| width - line.indent);
    let hanging = self.hanging(measures, line, advance, available);
    let shown_end = stretch::shown_end(self, line.start, line.end).byte;
    let stretched_end = if shown_end > line.start.byte {
      self.analysis.grapheme_start(shown_end - 1)
    } else {
      shown_end
    };

    let fonts = self.fonts(measures);
    let root = self.root_font(measures);
    let strut = fonts
      .strut
      .as_ref()
      .map_or(Extent::NONE, |font| font.extent);
    let text = stretches
      .iter()
      .fold(strut, |extent, stretch| match stretch.kind {
        SegmentKind::Text { style }
        | SegmentKind::Tab { style, .. }
        | SegmentKind::LineEnd { style } => extent.with(fonts.runs[style as usize].extent),
        SegmentKind::Atom { .. } | SegmentKind::Edge { .. } => extent,
      });
    let atoms = stretches.iter().filter_map(|stretch| match stretch.kind {
      SegmentKind::Atom { slot } => Some(&self.content.atoms[slot as usize].spec),
      _ => None,
    });
    let extent = line_extent(text, atoms, root);

    let first = small(items.len());
    items.extend(visual_order(self, stretches).into_iter().map(|index| {
      let stretch = &stretches[index];
      let kind = match stretch.kind {
        SegmentKind::Text { style } => ItemKind::Text { style },
        SegmentKind::Tab { style, .. } => ItemKind::Tab { style },
        SegmentKind::Atom { slot } => ItemKind::Atom {
          slot,
          top: top + atom_top(&self.content.atoms[slot as usize].spec, extent, root),
        },
        SegmentKind::Edge { edge } => ItemKind::Edge { edge },
        SegmentKind::LineEnd { style } => ItemKind::LineEnd { style },
      };
      MeasuredItem {
        kind,
        separators: self.separators(kind, &stretch.bytes, stretched_end),
        bytes: stretch.bytes.clone(),
        level: stretch::drawn_level(self, stretches, index),
        x: 0.0,
        advance: stretch.advance,
        natural: stretch.advance,
        measured_from: stretch.measured_from,
      }
    }));
    MeasuredLine {
      start: line.start,
      end: line.end,
      reason: line.reason,
      geometry: LineGeometry {
        top,
        height: extent.height(),
        baseline: top + extent.above,
      },
      indent: line.indent,
      advance,
      hanging,
      offset: 0.0,
      word_gap: 0.0,
      items: first..small(items.len()),
    }
  }

  pub(super) fn separators(&self, kind: ItemKind, bytes: &Range<u32>, end: u32) -> u32 {
    match kind {
      ItemKind::Tab { .. } => u32::from(bytes.start < end),
      ItemKind::Text { .. } if bytes.start < end => small(
        self
          .slice(&(bytes.start..bytes.end.min(end)))
          .chars()
          .filter(|&character| is_separator(character))
          .count(),
      ),
      _ => 0,
    }
  }

  fn hanging(
    &self,
    measures: &Measures,
    line: &BrokenLine,
    advance: f32,
    available: Option<f32>,
  ) -> f32 {
    if line.reason == BreakReason::Soft {
      if stretch::shown_end(self, line.start, line.end) == line.end {
        return 0.0;
      }
      let shown = stretch::shown_advance(self, measures, line.start, line.end, line.indent);
      return (advance - shown).max(0.0);
    }
    let conditional = |chunk: u32| {
      let chunk = self.chunks[chunk as usize];
      chunk
        .hangs
        .then(|| match self.segments[chunk.segment as usize].kind {
          SegmentKind::Text { style } | SegmentKind::Tab { style, .. } => {
            self.content.styles[style as usize].hanging == WhiteSpaceCollapse::Preserve
          }
          _ => false,
        })
    };
    let mut end = line.end.chunk - u32::from(line.reason == BreakReason::Forced);
    let mut width = advance;
    let mut hanging = 0.0;
    while end > line.start.chunk
      && let Some(preserved) = conditional(end - 1)
    {
      while end > line.start.chunk && conditional(end - 1) == Some(preserved) {
        end -= 1;
      }
      let before = stretch::advance_between(
        self,
        measures,
        line.start,
        self.place(end).max(line.start),
        line.indent,
      );
      let space = (width - before).max(0.0);
      if preserved {
        let overflow = available.map_or(0.0, |available| (width - available).clamp(0.0, space));
        hanging += overflow;
        if overflow < space {
          break;
        }
      } else {
        hanging += space;
      }
      width = before;
    }
    hanging
  }

  fn has_blank_line(&self, laid: &MeasuredLines, max_lines: Option<u32>) -> bool {
    if self.is_empty() {
      return self.root.strut_line_when_empty && self.root.strut.is_some();
    }
    self.root.final_empty_line
      && laid.complete
      && max_lines.is_none_or(|most| laid.lines.len() < most as usize)
      && laid
        .lines
        .last()
        .is_some_and(|line| line.reason == BreakReason::Forced)
  }

  fn blank_line(
    &self,
    measures: &Measures,
    request: &LineRequest,
    laid: &MeasuredLines,
    top: f32,
  ) -> MeasuredLine {
    let fonts = self.fonts(measures);
    let strut = fonts
      .strut
      .as_ref()
      .map_or(Extent::NONE, |font| font.extent);
    let extent = match self.segments.last().map(|segment| segment.kind) {
      Some(SegmentKind::LineEnd { style }) => strut.with(fonts.runs[style as usize].extent),
      _ => strut,
    };
    let end = self.place(small(self.chunks.len()));
    let request = Request {
      constraint: request.constraint,
      indent: request.indent,
      max_lines: None,
      fill: Fill::Width,
    };
    let items = small(laid.items.len());
    MeasuredLine {
      start: end,
      end,
      reason: BreakReason::End,
      geometry: LineGeometry {
        top,
        height: extent.height(),
        baseline: top + extent.above,
      },
      indent: request.indent_after(laid.lines.last().map(|line| line.reason)),
      advance: 0.0,
      hanging: 0.0,
      offset: 0.0,
      word_gap: 0.0,
      items: items..items,
    }
  }
}
