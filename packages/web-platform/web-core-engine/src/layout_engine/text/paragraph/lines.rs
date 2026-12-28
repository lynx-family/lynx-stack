// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The laid-out lines of a paragraph for the host that writes them out: per
//! line its box, and per item in visual order either a glyph run (its
//! position, advance, the text it sets, its direction and its face) or a
//! placed atomic inline box. The items are parley's own.
//!
//! parley 0.14 hands a glyph run out without the text it sets. A glyph run is
//! a stretch of one shaping run's atoms in visual order, ended before an atom
//! of another style or an inline object, and taking the glyphless atoms that
//! follow it. The reader walks each shaping run's atoms beside parley's items
//! by that rule, keyed by the run's glyph count, so a run's text is the union
//! of the atoms it took: contiguous in logical order, since one shaping run
//! has one direction. A hard line break, the logical end of its line, is left
//! out of the text.
//!
//! Byte indexes are the layout's: the text the paragraph was shaped from with
//! a U+FFFC before each inline box, which [`Objects`] maps back. The reader
//! borrows the layout, the text and the placed boxes. It allocates the object
//! table when the paragraph has boxes, and the text of a truncated block, which
//! the block does not keep because nothing else reads it.

use core::fmt;
use core::ops::Range;
use std::borrow::Cow;

use parley::{Cluster, GlyphRun, Layout, PositionedLayoutItem, Run};

use super::LineGeometry;
use super::shape::Objects;
use crate::layout_engine::style::TextBrush;
use crate::layout_engine::text::block::PlacedBox;

pub struct ParagraphLines<'a> {
  layout: &'a Layout<TextBrush>,
  text: Cow<'a, str>,
  objects: Objects,
  line_count: usize,
  boxes: &'a [PlacedBox],
}

pub struct TextLine<'p> {
  line: parley::Line<'p, TextBrush>,
  index: u32,
  paragraph: &'p ParagraphLines<'p>,
}

#[derive(Debug)]
pub enum LineItem<'p> {
  Run(LineRun<'p>),
  Box(PlacedBox),
}

pub struct LineRun<'p> {
  glyph_run: GlyphRun<'p, TextBrush>,
  text: &'p str,
  text_start: usize,
}

#[derive(Clone, Copy)]
pub struct RunFont<'p> {
  run: Run<'p, TextBrush>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Synthesis {
  pub embolden: bool,
  pub skew: Option<f32>,
}

#[derive(Clone)]
struct Atom {
  text: Option<Range<usize>>,
  glyphs: usize,
  object: bool,
}

struct RunCursor<'p, I: Iterator<Item = Cluster<'p, TextBrush>>> {
  index: usize,
  rtl: bool,
  clusters: core::iter::Peekable<I>,
  pending: Option<Atom>,
}

impl<'a> ParagraphLines<'a> {
  pub(in crate::layout_engine::text) fn new(
    layout: &'a Layout<TextBrush>,
    text: Cow<'a, str>,
    line_count: usize,
    boxes: &'a [PlacedBox],
  ) -> Self {
    Self {
      layout,
      text,
      objects: Objects::of(layout),
      line_count,
      boxes,
    }
  }

  pub fn lines(&self) -> impl Iterator<Item = TextLine<'_>> {
    self
      .layout
      .lines()
      .take(self.line_count)
      .enumerate()
      .map(move |(index, line)| TextLine {
        line,
        index: u32::try_from(index).expect("line count fits u32"),
        paragraph: self,
      })
  }

  fn text_of(&self, bytes: Range<usize>) -> &str {
    let start = self.objects.text_byte(bytes.start) as usize;
    let end = self.objects.text_byte(bytes.end) as usize;
    self.text.get(start..end).unwrap_or_default()
  }
}

impl<'p> TextLine<'p> {
  #[must_use]
  pub fn geometry(&self) -> LineGeometry {
    LineGeometry::of(&self.line)
  }

  #[must_use]
  pub fn hanging_advance(&self) -> f32 {
    self.line.metrics().hanging_advance
  }

  pub fn items(&self) -> impl Iterator<Item = LineItem<'p>> + 'p {
    let paragraph = self.paragraph;
    let index = self.index;
    let boxes = paragraph.boxes;
    let mut next_box = boxes
      .partition_point(|placed| matches!(*placed, PlacedBox::Visible { line, .. } if line < index));
    let mut runs = self.line.runs();
    let mut cursor = None;
    let mut items = self.line.items();
    core::iter::from_fn(move || {
      let item = items.next()?;
      Some(Some(match item {
        PositionedLayoutItem::GlyphRun(glyph_run) => {
          let run_index = glyph_run.run().index();
          while cursor
            .as_ref()
            .is_none_or(|current: &RunCursor<'p, _>| current.index < run_index)
          {
            let Some(run) = runs.next() else { break };
            cursor = Some(self::cursor(run));
          }
          let bytes = cursor.as_mut().and_then(|current| {
            current.take_glyph_run(glyph_run.glyphs().count(), &paragraph.objects)
          });
          LineItem::Run(LineRun {
            text_start: bytes.as_ref().map_or(0, |bytes| bytes.start),
            text: bytes.map_or("", |bytes| paragraph.text_of(bytes)),
            glyph_run,
          })
        }
        PositionedLayoutItem::InlineBox(_) => {
          while !cursor
            .as_mut()
            .is_some_and(|current| current.take_object(&paragraph.objects))
          {
            let Some(run) = runs.next() else { break };
            cursor = Some(self::cursor(run));
          }
          let placed = boxes.get(next_box).copied();
          next_box += 1;
          debug_assert!(
            matches!(placed, Some(PlacedBox::Visible { line, .. }) if line == index),
            "a line's inline boxes are its placed boxes, in order",
          );
          return Some(placed.map(LineItem::Box));
        }
      }))
    })
    .flatten()
  }
}

fn cursor(run: Run<'_, TextBrush>) -> RunCursor<'_, impl Iterator<Item = Cluster<'_, TextBrush>>> {
  RunCursor {
    index: run.index(),
    rtl: run.is_rtl(),
    clusters: run.visual_clusters().peekable(),
    pending: None,
  }
}

impl<'p, I: Iterator<Item = Cluster<'p, TextBrush>>> RunCursor<'p, I> {
  fn read_atom(&mut self, objects: &Objects) -> Option<Atom> {
    let mut text: Option<Range<usize>> = None;
    let mut first = None;
    let mut widen = |cluster: &Cluster<'p, TextBrush>| {
      if cluster.is_hard_line_break() {
        return;
      }
      let range = cluster.text_range();
      text = Some(match text.take() {
        Some(seen) => seen.start.min(range.start)..seen.end.max(range.end),
        None => range,
      });
    };
    if self.rtl {
      for cluster in self.clusters.by_ref() {
        widen(&cluster);
        if !cluster.is_ligature_continuation() {
          first = Some(cluster);
          break;
        }
      }
    } else {
      let cluster = self.clusters.next()?;
      widen(&cluster);
      first = Some(cluster);
      while let Some(next) = self.clusters.next_if(Cluster::is_ligature_continuation) {
        widen(&next);
      }
    }
    let first = first?;
    Some(Atom {
      text,
      glyphs: first.glyphs().count(),
      object: objects.slot_at(first.text_range().start).is_some(),
    })
  }

  fn take(&mut self, objects: &Objects) -> Option<Atom> {
    self.pending.take().or_else(|| self.read_atom(objects))
  }

  fn peek(&mut self, objects: &Objects) -> Option<Atom> {
    if self.pending.is_none() {
      self.pending = self.read_atom(objects);
    }
    self.pending.clone()
  }

  fn take_glyph_run(&mut self, glyphs: usize, objects: &Objects) -> Option<Range<usize>> {
    let mut text: Option<Range<usize>> = None;
    let mut join = |atom: &Atom| {
      if let Some(range) = atom.text.clone() {
        text = Some(match text.take() {
          Some(seen) => seen.start.min(range.start)..seen.end.max(range.end),
          None => range,
        });
      }
    };
    let mut taken = 0;
    while taken < glyphs {
      let Some(atom) = self.take(objects) else {
        break;
      };
      taken += atom.glyphs;
      join(&atom);
    }
    while let Some(atom) = self.peek(objects)
      && atom.glyphs == 0
      && !atom.object
    {
      join(&atom);
      self.pending = None;
    }
    text
  }

  fn take_object(&mut self, objects: &Objects) -> bool {
    while let Some(atom) = self.take(objects) {
      if atom.object {
        return true;
      }
    }
    false
  }
}

impl<'p> LineRun<'p> {
  #[must_use]
  pub fn style_index(&self) -> u16 {
    self.glyph_run.style_index()
  }

  #[must_use]
  pub fn x(&self) -> f32 {
    self.glyph_run.offset()
  }

  #[must_use]
  pub fn advance(&self) -> f32 {
    self.glyph_run.advance()
  }

  #[must_use]
  pub fn baseline(&self) -> f32 {
    self.glyph_run.baseline()
  }

  #[must_use]
  pub const fn text(&self) -> &'p str {
    self.text
  }

  #[must_use]
  pub const fn text_start(&self) -> usize {
    self.text_start
  }

  #[must_use]
  pub fn is_rtl(&self) -> bool {
    self.glyph_run.run().is_rtl()
  }

  #[must_use]
  pub fn font(&self) -> RunFont<'p> {
    RunFont {
      run: *self.glyph_run.run(),
    }
  }

  #[must_use]
  pub const fn glyph_run(&self) -> &GlyphRun<'p, TextBrush> {
    &self.glyph_run
  }
}

impl RunFont<'_> {
  #[must_use]
  pub fn blob_id(&self) -> u64 {
    self.run.font().data.id()
  }

  #[must_use]
  pub fn size(&self) -> f32 {
    self.run.font_size()
  }

  #[must_use]
  pub fn ascent(&self) -> f32 {
    self.run.font_metrics().ascent
  }

  #[must_use]
  pub fn descent(&self) -> f32 {
    self.run.font_metrics().descent
  }

  #[must_use]
  pub fn synthesis(&self) -> Synthesis {
    let synthesis = self.run.synthesis();
    Synthesis {
      embolden: synthesis.embolden(),
      skew: synthesis.skew(),
    }
  }
}

impl fmt::Debug for ParagraphLines<'_> {
  fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
    formatter
      .debug_struct("ParagraphLines")
      .field("line_count", &self.line_count)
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
      .field("text", &self.text)
      .field("x", &self.x())
      .field("advance", &self.advance())
      .field("font", &self.font())
      .finish_non_exhaustive()
  }
}

impl fmt::Debug for RunFont<'_> {
  fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
    formatter
      .debug_struct("RunFont")
      .field("blob_id", &self.blob_id())
      .field("size", &self.size())
      .finish_non_exhaustive()
  }
}
