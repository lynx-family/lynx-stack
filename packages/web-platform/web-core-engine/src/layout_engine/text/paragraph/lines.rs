// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The laid-out lines a host writes out: each line's box and, in visual order,
//! its runs of text and its atomic boxes.
//!
//! A run is a stretch of text of one style and one direction, with the
//! position and width it was measured to have. Runs of one font that follow
//! each other with nothing between them are measured as one string, so a host
//! that draws them as one string in that font gets the lines the engine
//! computed. A preserved tab is a run of one space as wide as the tab. A
//! forced break and an inline box edge draw nothing and are not items here.

use core::fmt;

use super::LineGeometry;
use crate::layout_engine::text::block::PlacedBox;
use crate::layout_engine::text::measured::{FontMetrics, ItemKind, LaidOut, MeasuredItem};

#[derive(Clone, Copy)]
pub struct ParagraphLines<'a> {
  view: LaidOut<'a>,
  boxes: &'a [PlacedBox],
}

#[derive(Clone, Copy)]
pub struct TextLine<'p> {
  view: LaidOut<'p>,
  boxes: &'p [PlacedBox],
  index: usize,
}

#[derive(Debug, Clone, Copy)]
pub enum LineItem<'p> {
  Run(LineRun<'p>),
  Box(PlacedBox),
}

#[derive(Clone, Copy)]
pub struct LineRun<'p> {
  view: LaidOut<'p>,
  item: &'p MeasuredItem,
  style: u32,
  baseline: f32,
}

impl<'a> ParagraphLines<'a> {
  pub(in crate::layout_engine::text) const fn new(
    view: LaidOut<'a>,
    boxes: &'a [PlacedBox],
  ) -> Self {
    Self { view, boxes }
  }

  pub fn lines(&self) -> impl Iterator<Item = TextLine<'a>> + use<'a> {
    let Self { view, boxes } = *self;
    (0..view.lines.lines.len()).map(move |index| TextLine { view, boxes, index })
  }
}

impl<'p> TextLine<'p> {
  #[must_use]
  pub fn geometry(&self) -> LineGeometry {
    self.view.lines.lines[self.index].geometry
  }

  #[must_use]
  pub fn hanging_advance(&self) -> f32 {
    self.view.lines.lines[self.index].hanging
  }

  pub fn items(&self) -> impl Iterator<Item = LineItem<'p>> + use<'p> {
    let Self { view, boxes, index } = *self;
    let baseline = self.geometry().baseline;
    let first = boxes.partition_point(
      |placed| matches!(*placed, PlacedBox::Visible { line, .. } if (line as usize) < index),
    );
    let mut placed = boxes[first..].iter();
    view
      .lines
      .items(index)
      .iter()
      .filter_map(move |item| match item.kind {
        ItemKind::Text { style } | ItemKind::Tab { style } => Some(LineItem::Run(LineRun {
          view,
          item,
          style,
          baseline,
        })),
        ItemKind::Atom { .. } => {
          let placed = placed.next().copied();
          debug_assert!(
            matches!(placed, Some(PlacedBox::Visible { line, .. }) if line as usize == index),
            "a line's inline boxes are its placed boxes, in order",
          );
          placed.map(LineItem::Box)
        }
        ItemKind::Edge { .. } | ItemKind::LineEnd { .. } => None,
      })
  }
}

#[cfg(test)]
impl TextLine<'_> {
  pub(crate) fn advance(&self) -> f32 {
    self.view.lines.lines[self.index].advance
  }

  pub(crate) fn offset(&self) -> f32 {
    self.view.lines.lines[self.index].offset
  }

  pub(crate) fn byte_range(&self) -> core::ops::Range<u32> {
    self.view.lines.lines[self.index].bytes()
  }
}

impl<'p> LineRun<'p> {
  #[must_use]
  pub const fn style_index(&self) -> u32 {
    self.style
  }

  #[must_use]
  pub const fn x(&self) -> f32 {
    self.item.x
  }

  #[must_use]
  pub const fn advance(&self) -> f32 {
    self.item.advance
  }

  #[must_use]
  pub const fn baseline(&self) -> f32 {
    self.baseline
  }

  #[must_use]
  pub fn text(&self) -> &'p str {
    self.view.text_of(self.item)
  }

  #[must_use]
  pub const fn text_start(&self) -> usize {
    self.item.bytes.start as usize
  }

  #[must_use]
  pub const fn is_rtl(&self) -> bool {
    self.item.is_rtl()
  }

  #[must_use]
  pub fn font_size(&self) -> f32 {
    self.view.font_size(self.style)
  }

  #[must_use]
  pub fn ascent(&self) -> f32 {
    self.metrics().ascent
  }

  #[must_use]
  pub fn descent(&self) -> f32 {
    self.metrics().descent
  }

  fn metrics(&self) -> FontMetrics {
    self.view.font_metrics(self.style)
  }
}

impl fmt::Debug for ParagraphLines<'_> {
  fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
    formatter
      .debug_struct("ParagraphLines")
      .field("line_count", &self.view.lines.lines.len())
      .finish_non_exhaustive()
  }
}

impl fmt::Debug for TextLine<'_> {
  fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
    formatter
      .debug_struct("TextLine")
      .field("index", &self.index)
      .field("geometry", &self.geometry())
      .finish_non_exhaustive()
  }
}

impl fmt::Debug for LineRun<'_> {
  fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
    formatter
      .debug_struct("LineRun")
      .field("text", &self.text())
      .field("x", &self.x())
      .field("advance", &self.advance())
      .field("font_size", &self.font_size())
      .finish_non_exhaustive()
  }
}
