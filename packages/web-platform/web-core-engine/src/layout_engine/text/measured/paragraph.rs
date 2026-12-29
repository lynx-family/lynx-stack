// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! A paragraph that is ready to be broken into lines.
//!
//! The text it works on, and every byte offset it hands out, has a U+FFFC
//! before the place of each atomic box, so one order covers characters and
//! boxes. Inline box edges have no byte; they are ordered by the byte they sit
//! before and, there, by their index.
//!
//! White space that hangs stays on the line it follows, so an opportunity
//! before it counts only when there is none after it.
//!
//! The content is divided twice. A [`Segment`] is what one line item can be
//! made of: text of one style and one bidi level, a tab, an atomic box, an
//! edge, or a forced break. A [`Chunk`] is what the breaker moves over: a
//! segment, or for text the stretch between two soft wrap opportunities, with
//! the white space at its end apart from it, since that hangs. Neither
//! depends on a font or a width.
//!
//! What the host has measured is in [`Fonts`], apart from the rest, so a
//! change of the fonts drops that and nothing else.
//!
//! An edge takes the bidi level of the content it belongs to, so a box in
//! right-to-left text starts on the right.

use core::cell::OnceCell;
use core::ops::Range;

use stylo::Atom;

use super::analysis::{Analysis, BaseDirection, BreakRun, OPPORTUNITY, is_line_end, is_space};
use super::breaker::Place;
use super::cache::{FontRef, Measures};
use super::content::{Content, Edge, small};
use super::edge::belongs_after;
use super::font::{FontDescription, FontMetrics, names_any};
use super::vertical::{Extent, RootFont};
use crate::layout_engine::geometry::Size;
use crate::layout_engine::text::paragraph::shape::{OBJECT, OBJECT_LEN, Objects};
use crate::layout_engine::text::paragraph::tab::{TAB_SIZE, TabStops};
use crate::layout_engine::text::paragraph::{
  Direction, LineHeight, RunStyle, TextWrap, WhiteSpaceCollapse,
};

#[derive(Debug, Clone)]
pub(in crate::layout_engine::text) struct Root {
  pub(in crate::layout_engine::text) strut: Option<RunStyle>,
  pub(in crate::layout_engine::text) direction: BaseDirection,
  pub(in crate::layout_engine::text) tab_stops: TabStops,
  pub(in crate::layout_engine::text) strut_line_when_empty: bool,
  pub(in crate::layout_engine::text) final_empty_line: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SegmentKind {
  Text { style: u32 },
  Tab { style: u32, tab: u32 },
  Atom { slot: u32 },
  Edge { edge: u32 },
  LineEnd { style: u32 },
}

#[derive(Debug, Clone)]
pub(super) struct Segment {
  pub(super) kind: SegmentKind,
  pub(super) bytes: Range<u32>,
  pub(super) level: u8,
}

#[derive(Debug, Clone, Copy)]
pub(super) struct Chunk {
  pub(super) segment: u32,
  pub(super) start: u32,
  pub(super) boundary: u8,
  pub(super) hangs: bool,
}

#[derive(Debug, Clone)]
pub(super) struct RunFont {
  ltr: FontRef,
  rtl: Option<FontRef>,
  pub(super) metrics: FontMetrics,
  pub(super) extent: Extent,
}

impl RunFont {
  fn of(measures: &Measures, style: &RunStyle, mixed: bool) -> Self {
    let ltr = measures.font(FontDescription::of(style, Direction::Ltr));
    let metrics = measures.metrics(&ltr);
    Self {
      rtl: mixed.then(|| measures.font(FontDescription::of(style, Direction::Rtl))),
      ltr,
      metrics,
      extent: Extent::of(style, metrics),
    }
  }

  pub(super) fn at(&self, level: u8) -> &FontRef {
    match &self.rtl {
      Some(rtl) if is_rtl(level) => rtl,
      _ => &self.ltr,
    }
  }
}

#[derive(Debug, Clone, Copy)]
pub(super) struct TabSize {
  pub(super) size: f32,
  pub(super) min: f32,
}

#[derive(Debug)]
pub(super) struct Fonts {
  pub(super) runs: Vec<RunFont>,
  pub(super) strut: Option<RunFont>,
  pub(super) tabs: Vec<TabSize>,
  pub(super) largest: f32,
  chunks: OnceCell<Vec<f32>>,
}

#[derive(Debug)]
pub(in crate::layout_engine::text) struct MeasuredParagraph {
  pub(super) content: Content,
  pub(super) root: Root,
  with_objects: Option<String>,
  pub(super) objects: Objects,
  pub(super) analysis: Analysis,
  pub(super) segments: Vec<Segment>,
  pub(super) chunks: Vec<Chunk>,
  pub(super) line_ends: Vec<u32>,
  fonts: OnceCell<Fonts>,
}

pub(super) const fn is_rtl(level: u8) -> bool {
  level & 1 == 1
}

impl MeasuredParagraph {
  pub(in crate::layout_engine::text) fn new(content: Content, root: Root) -> Self {
    let objects = Objects {
      at: content
        .atoms
        .iter()
        .enumerate()
        .map(|(slot, atom)| atom.byte + OBJECT_LEN * small(slot))
        .collect(),
    };
    let with_objects = (!content.atoms.is_empty()).then(|| {
      let mut text = String::with_capacity(content.text.len() + objects.at.len() * 3);
      let mut copied = 0;
      for atom in &content.atoms {
        let at = atom.byte as usize;
        text.push_str(&content.text[copied..at]);
        text.push(OBJECT);
        copied = at;
      }
      text.push_str(&content.text[copied..]);
      text
    });
    let text = with_objects.as_deref().unwrap_or(&content.text);
    let runs = runs_between_objects(&content, &objects);
    let break_runs: Vec<BreakRun> = runs
      .iter()
      .map(|(bytes, style)| {
        let run = &content.styles[*style as usize];
        BreakRun {
          bytes: bytes.clone(),
          breaking: run.breaking,
          white_space: run.hanging,
        }
      })
      .collect();
    let analysis = Analysis::of(text, &break_runs, root.direction);
    let segments = segments(text, &content, &objects, &runs, &analysis);
    let chunks = chunks(text, &content, &segments, &analysis);
    let line_ends = (0_u32..)
      .zip(&chunks)
      .filter(|(_, chunk)| {
        matches!(
          segments[chunk.segment as usize].kind,
          SegmentKind::LineEnd { .. }
        )
      })
      .map(|(index, _)| index)
      .collect();
    Self {
      content,
      root,
      with_objects,
      objects,
      analysis,
      segments,
      chunks,
      line_ends,
      fonts: OnceCell::new(),
    }
  }

  pub(in crate::layout_engine::text) fn text(&self) -> &str {
    self.with_objects.as_deref().unwrap_or(&self.content.text)
  }

  pub(super) fn slice(&self, bytes: &Range<u32>) -> &str {
    &self.text()[bytes.start as usize..bytes.end as usize]
  }

  pub(in crate::layout_engine::text) const fn content(&self) -> &Content {
    &self.content
  }

  pub(in crate::layout_engine::text) const fn is_rtl(&self) -> bool {
    is_rtl(self.analysis.base_level)
  }

  pub(in crate::layout_engine::text) fn is_empty(&self) -> bool {
    self.chunks.is_empty()
  }

  pub(in crate::layout_engine::text) fn set_atom_size(
    &mut self,
    slot: usize,
    size: Size<f32>,
    baseline: Option<f32>,
  ) {
    let spec = &mut self.content.atoms[slot].spec;
    spec.size = size;
    spec.baseline = baseline;
  }

  pub(in crate::layout_engine::text) fn families(&self) -> impl Iterator<Item = &Atom> {
    use stylo::values::computed::font::SingleFontFamily;

    self
      .root
      .strut
      .iter()
      .chain(self.content.styles.iter().map(|run| &run.style))
      .flat_map(|style| style.font_family.families.iter())
      .filter_map(|single| match single {
        SingleFontFamily::FamilyName(named) => Some(&named.name),
        SingleFontFamily::Generic(_) => None,
      })
  }

  pub(in crate::layout_engine::text) fn forget_families(&mut self, families: &[&str]) -> bool {
    let named = self
      .root
      .strut
      .iter()
      .chain(self.content.styles.iter().map(|run| &run.style))
      .any(|style| names_any(&style.font_family, families));
    if named {
      self.fonts.take();
    }
    named
  }

  pub(super) fn fonts(&self, measures: &Measures) -> &Fonts {
    self.fonts.get_or_init(|| self.resolve(measures))
  }

  fn resolve(&self, measures: &Measures) -> Fonts {
    let mixed = self.analysis.is_mixed() || self.is_rtl();
    let runs: Vec<RunFont> = self
      .content
      .styles
      .iter()
      .map(|run| RunFont::of(measures, &run.style, mixed))
      .collect();
    let strut = self
      .root
      .strut
      .as_ref()
      .map(|style| RunFont::of(measures, style, false));
    let tabs = if self.root.tab_stops == TabStops::Css {
      self
        .segments
        .iter()
        .filter_map(|segment| match segment.kind {
          SegmentKind::Tab { style, .. } => Some(style as usize),
          _ => None,
        })
        .map(|style| {
          let font = runs[style].at(0);
          measures.prime(&mut vec![(font, " "), (font, "0")]);
          let zero = measures.advance(font, "0") - self.content.styles[style].style.letter_spacing;
          TabSize {
            size: TAB_SIZE * measures.advance(font, " "),
            min: zero * 0.5,
          }
        })
        .collect()
    } else {
      Vec::new()
    };
    let largest = self
      .content
      .styles
      .iter()
      .map(|run| run.style.font_size)
      .fold(0.0, f32::max);
    Fonts {
      runs,
      strut,
      tabs,
      largest,
      chunks: OnceCell::new(),
    }
  }

  pub(super) fn chunk_end(&self, chunk: u32) -> u32 {
    let at = self.chunks[chunk as usize];
    match self.chunks.get(chunk as usize + 1) {
      Some(next) if next.segment == at.segment => next.start,
      _ => self.segments[at.segment as usize].bytes.end,
    }
  }

  pub(super) fn place(&self, chunk: u32) -> Place {
    Place {
      chunk,
      byte: self
        .chunks
        .get(chunk as usize)
        .map_or_else(|| small(self.text().len()), |chunk| chunk.start),
    }
  }

  pub(super) fn chunk_advances(&self, measures: &Measures) -> &[f32] {
    let fonts = self.fonts(measures);
    fonts.chunks.get_or_init(|| {
      let strings: Vec<Option<(&FontRef, &str)>> = (0..small(self.chunks.len()))
        .map(|index| {
          let chunk = self.chunks[index as usize];
          let segment = &self.segments[chunk.segment as usize];
          let SegmentKind::Text { style } = segment.kind else {
            return None;
          };
          Some((
            fonts.runs[style as usize].at(segment.level),
            self.slice(&(chunk.start..self.chunk_end(index))),
          ))
        })
        .collect();
      measures.prime(&mut strings.iter().copied().flatten().collect());
      strings
        .iter()
        .map(|string| string.map_or(0.0, |(font, text)| measures.advance(font, text)))
        .collect()
    })
  }

  pub(super) fn root_font(&self, measures: &Measures) -> RootFont {
    let fonts = self.fonts(measures);
    let first = || {
      let run = self.content.styles.first()?;
      Some((&run.style, fonts.runs.first()?))
    };
    let strut = self.root.strut.as_ref().zip(fonts.strut.as_ref());
    let Some((style, font)) = strut.or_else(first) else {
      return RootFont::default();
    };
    RootFont {
      size: style.font_size,
      metrics: font.metrics,
      percent_basis: match style.line_height {
        LineHeight::Px(px) => px,
        LineHeight::Number(factor) => factor * style.font_size,
        LineHeight::Normal => font.metrics.ascent + font.metrics.descent,
      },
    }
  }
}

pub(super) const fn layout_byte(edge: &Edge) -> u32 {
  edge.byte + OBJECT_LEN * edge.atoms_before
}

fn runs_between_objects(content: &Content, objects: &Objects) -> Vec<(Range<u32>, u32)> {
  let mut runs = Vec::with_capacity(content.runs.len() + objects.at.len());
  for run in &content.runs {
    let inside = |byte: u32| content.atoms.partition_point(|atom| atom.byte <= byte);
    let first = inside(run.bytes.start);
    let last = content
      .atoms
      .partition_point(|atom| atom.byte < run.bytes.end)
      .max(first);
    let mut start = run.bytes.start + OBJECT_LEN * small(first);
    for &object in &objects.at[first..last] {
      if start < object {
        runs.push((start..object, run.style));
      }
      start = object + OBJECT_LEN;
    }
    let end = run.bytes.end + OBJECT_LEN * small(last);
    if start < end {
      runs.push((start..end, run.style));
    }
  }
  runs
}

fn segments(
  text: &str,
  content: &Content,
  objects: &Objects,
  runs: &[(Range<u32>, u32)],
  analysis: &Analysis,
) -> Vec<Segment> {
  let mut segments: Vec<Segment> = Vec::new();
  let edge_byte = |index: usize| content.edges.get(index).map(layout_byte);
  let tab_byte = |index: usize| {
    content.tabs.get(index).map(|&tab| {
      let atoms = content.atoms.partition_point(|atom| atom.byte <= tab);
      tab + OBJECT_LEN * small(atoms)
    })
  };
  let (mut run, mut object, mut tab, mut edge) = (0, 0, 0, 0);
  let end = small(text.len());
  let mut at = 0;
  loop {
    let first = edge;
    while edge_byte(edge).is_some_and(|byte| byte <= at) {
      edge += 1;
    }
    let group = &content.edges[first..edge];
    let after = belongs_after(group);
    for index in 0..group.len() {
      let level = if (index < after && at > 0) || at == end {
        at.checked_sub(1)
          .map_or(analysis.base_level, |byte| analysis.level(byte))
      } else {
        analysis.level(at)
      };
      segments.push(Segment {
        kind: SegmentKind::Edge {
          edge: small(first + index),
        },
        bytes: at..at,
        level,
      });
    }
    if at == end {
      break;
    }
    let level = analysis.level(at);
    let (kind, stop) = if objects.at.get(object) == Some(&at) {
      object += 1;
      (
        SegmentKind::Atom {
          slot: small(object - 1),
        },
        at + OBJECT_LEN,
      )
    } else {
      while runs[run].0.end <= at {
        run += 1;
      }
      let (bytes, style) = &runs[run];
      let style = *style;
      let rest = &text[at as usize..bytes.end as usize];
      let first = rest.chars().next().expect("a run is not empty");
      if is_line_end(first) {
        (SegmentKind::LineEnd { style }, at + small(first.len_utf8()))
      } else if tab_byte(tab) == Some(at) {
        tab += 1;
        (
          SegmentKind::Tab {
            style,
            tab: small(tab - 1),
          },
          at + 1,
        )
      } else {
        let limit = [Some(bytes.end), edge_byte(edge), tab_byte(tab)]
          .into_iter()
          .flatten()
          .min()
          .expect("the run ends somewhere");
        let stop = rest
          .char_indices()
          .map(|(offset, character)| (at + small(offset), character))
          .find(|&(byte, character)| {
            byte >= limit || is_line_end(character) || analysis.level(byte) != level
          })
          .map_or(bytes.end, |(byte, _)| byte);
        (SegmentKind::Text { style }, stop)
      }
    };
    segments.push(Segment {
      kind,
      bytes: at..stop,
      level,
    });
    at = stop;
  }
  segments
}

fn chunks(text: &str, content: &Content, segments: &[Segment], analysis: &Analysis) -> Vec<Chunk> {
  let mut chunks: Vec<Chunk> = Vec::new();
  let mut index = 0;
  while index < segments.len() {
    let at = segments[index].bytes.start;
    let edges = segments[index..]
      .iter()
      .take_while(|segment| matches!(segment.kind, SegmentKind::Edge { .. }))
      .count();
    let first_edge = match segments[index].kind {
      SegmentKind::Edge { edge } => edge as usize,
      _ => 0,
    };
    let after = belongs_after(&content.edges[first_edge..first_edge + edges]);
    let boundary = analysis.boundary(at);
    for offset in 0..edges {
      chunks.push(Chunk {
        segment: small(index + offset),
        start: at,
        boundary: if offset == after { boundary } else { 0 },
        hangs: false,
      });
    }
    index += edges;
    let Some(segment) = segments.get(index) else {
      break;
    };
    let boundary = if after == edges { boundary } else { 0 };
    let hangs = |style: u32| {
      let run = &content.styles[style as usize];
      match run.hanging {
        WhiteSpaceCollapse::Collapse | WhiteSpaceCollapse::PreserveBreaks => true,
        WhiteSpaceCollapse::Preserve => run.breaking.text_wrap == TextWrap::Wrap,
        WhiteSpaceCollapse::BreakSpaces => false,
      }
    };
    let small_index = small(index);
    match segment.kind {
      SegmentKind::Text { style } => {
        let hangs = hangs(style);
        let mut previous = None;
        for (offset, character) in slice(text, &segment.bytes).char_indices() {
          let byte = segment.bytes.start + small(offset);
          let space = hangs && is_space(character);
          let breaks = analysis.has(byte, OPPORTUNITY);
          if previous.is_none() {
            chunks.push(Chunk {
              segment: small_index,
              start: byte,
              boundary,
              hangs: space,
            });
          } else if breaks || previous != Some(space) {
            chunks.push(Chunk {
              segment: small_index,
              start: byte,
              boundary: analysis.boundary(byte),
              hangs: space,
            });
          }
          previous = Some(space);
        }
      }
      SegmentKind::Tab { style, .. } => chunks.push(Chunk {
        segment: small_index,
        start: segment.bytes.start,
        boundary,
        hangs: hangs(style),
      }),
      _ => chunks.push(Chunk {
        segment: small_index,
        start: segment.bytes.start,
        boundary,
        hangs: false,
      }),
    }
    index += 1;
  }
  let mut wraps_after = true;
  for chunk in chunks.iter_mut().rev() {
    if !chunk.hangs {
      let line_end = matches!(
        segments[chunk.segment as usize].kind,
        SegmentKind::LineEnd { .. }
      );
      wraps_after = line_end || chunk.boundary & OPPORTUNITY != 0;
    } else if wraps_after || chunk.boundary & OPPORTUNITY == 0 {
      chunk.boundary = 0;
    } else {
      wraps_after = true;
    }
  }
  chunks
}

fn slice<'a>(text: &'a str, bytes: &Range<u32>) -> &'a str {
  &text[bytes.start as usize..bytes.end as usize]
}
