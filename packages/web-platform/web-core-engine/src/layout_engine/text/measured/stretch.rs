// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The stretches of a line: what the host measures, and in what order it
//! appears.
//!
//! A stretch is the part of one segment that is on one line, which for text is
//! the longest piece of one run and one direction there. A run says which
//! source item its text came from, so two text nodes of one style are two
//! stretches. The page draws them as one string all the same, and a pair of
//! characters on two sides of the boundary can be kerned.
//!
//! So the unit of measurement is the group: the text stretches that follow
//! each other on a line with nothing between them, in one direction and one
//! font. A group is measured as one string. The advance of a member is the
//! advance of that string up to the member's end without the part before the
//! member, so the advances of the members add up to the one of the string. A
//! stretch alone is a group of one string. Where only the sum is asked for, the
//! members are merged first and one string is measured for the group.
//!
//! The chunks the breaker adds up are measured by nearly the same rule. A part
//! of a word that is in several runs is measured in one string with the part
//! before it only, so the strings do not grow with the word. That holds the
//! kerning across the boundary, and the sum only proposes a break.
//!
//! An advance is read from two strings, the one up to the end and the one up to
//! the start. Whoever asks the host ahead takes both from the same function, so
//! no string is left to be asked for in a call of its own.
//!
//! Every width a line reports is a sum over its stretches, and every width the
//! breaker compares is the same sum with the hanging white space left out.
//! White space that ends a line takes the paragraph's own level (UAX #9 L1),
//! which in text of the other direction makes it a stretch of its own.
//!
//! An atomic box is a neutral character and has the level around it, which says
//! nothing about the inline box that opens or closes beside it. There the
//! edge goes on the side the inline box's own direction names.
//!
//! A preserved tab reaches to a stop counted from the left edge of the line,
//! so its advance is known once everything to its left is placed.

use core::ops::Range;

use icu_properties::CodePointMapData;
use icu_properties::props::BidiClass;

use super::analysis::OPPORTUNITY;
use super::breaker::Place;
use super::cache::{FontRef, Measures};
use super::content::{Edge, EdgeSide, small};
use super::paragraph::{MeasuredParagraph, SegmentKind};
use crate::layout_engine::text::paragraph::Direction;
use crate::layout_engine::text::paragraph::tab::{TabStops, advance_to_stop, native_tab_shift};

#[derive(Debug, Clone)]
pub(super) struct Stretch {
  pub(super) kind: SegmentKind,
  pub(super) bytes: Range<u32>,
  pub(super) level: u8,
  pub(super) advance: f32,
  pub(super) measured_from: u32,
}

pub(super) fn between(paragraph: &MeasuredParagraph, start: Place, end: Place) -> Vec<Stretch> {
  let mut stretches: Vec<Stretch> = Vec::new();
  let mut last = None;
  let partial = paragraph
    .chunks
    .get(end.chunk as usize)
    .is_some_and(|chunk| end.byte > chunk.start);
  for index in start.chunk..end.chunk + u32::from(partial) {
    let chunk = paragraph.chunks[index as usize];
    let stop = if index == end.chunk {
      end.byte
    } else {
      paragraph.chunk_end(index)
    };
    if last == Some(chunk.segment) {
      stretches
        .last_mut()
        .expect("the segment has a stretch")
        .bytes
        .end = stop;
      continue;
    }
    let segment = &paragraph.segments[chunk.segment as usize];
    last = Some(chunk.segment);
    let from = chunk.start.max(start.byte);
    stretches.push(Stretch {
      kind: segment.kind,
      bytes: from..stop,
      level: segment.level,
      advance: 0.0,
      measured_from: from,
    });
  }
  stretches
}

pub(super) fn shown_end(paragraph: &MeasuredParagraph, start: Place, end: Place) -> Place {
  let mut chunk = end.chunk;
  if paragraph
    .chunks
    .get(chunk as usize)
    .is_some_and(|chunk| end.byte > chunk.start)
  {
    return end;
  }
  while chunk > start.chunk && paragraph.chunks[chunk as usize - 1].hangs {
    chunk -= 1;
  }
  paragraph.place(chunk).max(start)
}

fn font_of<'a>(
  paragraph: &'a MeasuredParagraph,
  measures: &Measures,
  stretch: &Stretch,
) -> Option<&'a FontRef> {
  let SegmentKind::Text { style } = stretch.kind else {
    return None;
  };
  Some(paragraph.fonts(measures).runs[style as usize].at(stretch.level))
}

fn continues(
  paragraph: &MeasuredParagraph,
  measures: &Measures,
  before: &Stretch,
  after: &Stretch,
) -> bool {
  before.bytes.end == after.bytes.start
    && before.level == after.level
    && font_of(paragraph, measures, before)
      .zip(font_of(paragraph, measures, after))
      .is_some_and(|(before, after)| before.is(after))
}

fn merged_between(
  paragraph: &MeasuredParagraph,
  measures: &Measures,
  start: Place,
  end: Place,
) -> Vec<Stretch> {
  let mut stretches = between(paragraph, start, end);
  stretches.dedup_by(|after, before| {
    let continues = continues(paragraph, measures, before, after);
    if continues {
      before.bytes.end = after.bytes.end;
    }
    continues
  });
  stretches
}

pub(super) fn find_groups(
  paragraph: &MeasuredParagraph,
  measures: &Measures,
  stretches: &mut [Stretch],
) {
  for group in stretches.chunk_by_mut(|before, after| continues(paragraph, measures, before, after))
  {
    let from = group[0].bytes.start;
    for stretch in group {
      stretch.measured_from = from;
    }
  }
}

pub(super) fn shown_between(
  paragraph: &MeasuredParagraph,
  measures: &Measures,
  start: Place,
  end: Place,
) -> Vec<Stretch> {
  merged_between(paragraph, measures, start, shown_end(paragraph, start, end))
}

pub(super) fn strings_read<'a>(
  paragraph: &'a MeasuredParagraph,
  measures: &Measures,
  stretch: &Stretch,
) -> impl Iterator<Item = (&'a FontRef, &'a str)> + use<'a> {
  let (from, Range { start, end }) = (stretch.measured_from, stretch.bytes.clone());
  font_of(paragraph, measures, stretch)
    .into_iter()
    .flat_map(move |font| [end, start].map(|byte| (font, paragraph.slice(&(from..byte)))))
}

pub(super) fn part_advance(
  paragraph: &MeasuredParagraph,
  measures: &Measures,
  font: &FontRef,
  measured_from: u32,
  bytes: &Range<u32>,
) -> f32 {
  let through = |byte| measures.advance(font, paragraph.slice(&(measured_from..byte)));
  through(bytes.end) - through(bytes.start)
}

fn text_advance(
  paragraph: &MeasuredParagraph,
  measures: &Measures,
  stretch: &Stretch,
) -> Option<f32> {
  let font = font_of(paragraph, measures, stretch)?;
  let from = stretch.measured_from;
  Some(part_advance(
    paragraph,
    measures,
    font,
    from,
    &stretch.bytes,
  ))
}

pub(super) fn prime_shown(
  paragraph: &MeasuredParagraph,
  measures: &Measures,
  lines: &[(Place, Place)],
) {
  let mut wanted: Vec<_> = lines
    .iter()
    .flat_map(|&(start, end)| shown_between(paragraph, measures, start, end))
    .flat_map(|stretch| strings_read(paragraph, measures, &stretch))
    .collect();
  measures.prime(&mut wanted);
}

pub(super) fn shown_advance(
  paragraph: &MeasuredParagraph,
  measures: &Measures,
  start: Place,
  end: Place,
  indent: f32,
) -> f32 {
  let end = shown_end(paragraph, start, end);
  advance_between(paragraph, measures, start, end, indent)
}

pub(super) fn advance_between(
  paragraph: &MeasuredParagraph,
  measures: &Measures,
  start: Place,
  end: Place,
  indent: f32,
) -> f32 {
  let mut stretches = merged_between(paragraph, measures, start, end);
  if stretches.len() > 1 {
    measures.prime(
      &mut stretches
        .iter()
        .flat_map(|stretch| strings_read(paragraph, measures, stretch))
        .collect(),
    );
  }
  measure(paragraph, measures, &mut stretches, indent);
  stretches.iter().map(|stretch| stretch.advance).sum()
}

pub(super) fn fixed_advance(paragraph: &MeasuredParagraph, kind: SegmentKind) -> Result<f32, u32> {
  match kind {
    SegmentKind::Atom { slot } => Ok(paragraph.content.atoms[slot as usize].spec.size.width),
    SegmentKind::Edge { edge } => Ok(paragraph.content.edges[edge as usize].width),
    SegmentKind::Tab { tab, .. } => Err(tab),
    SegmentKind::Text { .. } | SegmentKind::LineEnd { .. } => Ok(0.0),
  }
}

pub(super) fn tab_origin(paragraph: &MeasuredParagraph, indent: f32) -> f32 {
  match paragraph.root.tab_stops {
    TabStops::Css => indent,
    TabStops::Native => 0.0,
  }
}

pub(super) fn tab_advance(
  paragraph: &MeasuredParagraph,
  measures: &Measures,
  tab: u32,
  x: f32,
) -> f32 {
  match paragraph.root.tab_stops {
    TabStops::Css => {
      let tab = paragraph.fonts(measures).tabs[tab as usize];
      advance_to_stop(x, tab.size, tab.min)
    }
    TabStops::Native => native_tab_shift(x),
  }
}

pub(super) fn measure(
  paragraph: &MeasuredParagraph,
  measures: &Measures,
  stretches: &mut [Stretch],
  indent: f32,
) {
  let mut tabs = false;
  for stretch in &mut *stretches {
    stretch.advance = text_advance(paragraph, measures, stretch).unwrap_or_else(|| {
      fixed_advance(paragraph, stretch.kind).unwrap_or_else(|_| {
        tabs = true;
        0.0
      })
    });
  }
  if !tabs {
    return;
  }
  let mut x = tab_origin(paragraph, indent);
  for index in visual_order(paragraph, stretches) {
    let stretch = &mut stretches[index];
    if let SegmentKind::Tab { tab, .. } = stretch.kind {
      stretch.advance = tab_advance(paragraph, measures, tab, x);
    }
    x += stretch.advance;
  }
}

pub(super) fn measure_chunks(paragraph: &MeasuredParagraph, measures: &Measures) -> Vec<f32> {
  let mut pieces: Vec<Stretch> = Vec::with_capacity(paragraph.chunks.len());
  for (index, chunk) in (0_u32..).zip(&paragraph.chunks) {
    let segment = &paragraph.segments[chunk.segment as usize];
    let mut piece = Stretch {
      kind: segment.kind,
      bytes: chunk.start..paragraph.chunk_end(index),
      level: segment.level,
      advance: 0.0,
      measured_from: chunk.start,
    };
    if let Some(before) = pieces.last()
      && chunk.hangs == paragraph.chunks[index as usize - 1].hangs
      && !paragraph.analysis.has(chunk.start, OPPORTUNITY)
      && continues(paragraph, measures, before, &piece)
    {
      piece.measured_from = before.bytes.start;
    }
    pieces.push(piece);
  }
  measures.prime(
    &mut pieces
      .iter()
      .flat_map(|piece| strings_read(paragraph, measures, piece))
      .collect(),
  );
  pieces
    .iter()
    .map(|piece| text_advance(paragraph, measures, piece).unwrap_or(0.0))
    .collect()
}

pub(super) fn visual_order(paragraph: &MeasuredParagraph, stretches: &[Stretch]) -> Vec<usize> {
  let mut order: Vec<usize> = (0..stretches.len()).collect();
  let highest = stretches
    .iter()
    .map(|stretch| stretch.level)
    .max()
    .unwrap_or(0);
  let lowest = stretches
    .iter()
    .map(|stretch| stretch.level | 1)
    .min()
    .unwrap_or(1);
  for level in (lowest..=highest).rev() {
    for reversed in
      order.chunk_by_mut(|&a, &b| (stretches[a].level >= level) == (stretches[b].level >= level))
    {
      if stretches[reversed[0]].level >= level {
        reversed.reverse();
      }
    }
  }
  if !paragraph.content.edges.is_empty() {
    for (index, stretch) in stretches.iter().enumerate() {
      if matches!(stretch.kind, SegmentKind::Atom { .. }) {
        face_edges(paragraph, stretches, index, &mut order);
      }
    }
  }
  order
}

fn face_edges(
  paragraph: &MeasuredParagraph,
  stretches: &[Stretch],
  atom: usize,
  order: &mut [usize],
) {
  let edge = |index: usize, side: EdgeSide| match stretches.get(index)?.kind {
    SegmentKind::Edge { edge } => {
      let edge = &paragraph.content.edges[edge as usize];
      (edge.side == side).then_some(edge.direction)
    }
    _ => None,
  };
  let mut starts = (0..atom)
    .rev()
    .map_while(|index| Some((index, edge(index, EdgeSide::Start)?)))
    .fuse();
  let mut ends = (atom + 1..)
    .map_while(|index| Some((index, edge(index, EdgeSide::End)?)))
    .fuse();
  let (mut left, mut right) = (Vec::new(), Vec::new());
  loop {
    let (start, end) = (starts.next(), ends.next());
    if start.is_none() && end.is_none() {
      break;
    }
    if let Some((index, direction)) = start {
      match direction {
        Direction::Ltr => left.push(index),
        Direction::Rtl => right.push(index),
      }
    }
    if let Some((index, direction)) = end {
      match direction {
        Direction::Ltr => right.push(index),
        Direction::Rtl => left.push(index),
      }
    }
  }
  let members = left.len() + 1 + right.len();
  if members == 1 {
    return;
  }
  let first = order
    .iter()
    .position(|&index| index == atom || left.contains(&index) || right.contains(&index))
    .expect("the atom is on the line");
  left.reverse();
  left.push(atom);
  left.append(&mut right);
  order[first..first + members].copy_from_slice(&left);
}

pub(super) fn drawn_level(
  paragraph: &MeasuredParagraph,
  stretches: &[Stretch],
  index: usize,
) -> u8 {
  let edge_of = |stretch: &Stretch| -> Option<Edge> {
    match stretch.kind {
      SegmentKind::Edge { edge } => Some(paragraph.content.edges[edge as usize]),
      _ => None,
    }
  };
  let level = stretches[index].level;
  let Some(edge) = edge_of(&stretches[index]) else {
    return level;
  };
  let is_other = |stretch: &&Stretch| edge_of(stretch).is_none_or(|other| other.side != edge.side);
  let content = match edge.side {
    EdgeSide::Start => stretches[index..].iter().find(is_other),
    EdgeSide::End => stretches[..index].iter().rev().find(is_other),
  };
  if content.is_some_and(|content| matches!(content.kind, SegmentKind::Atom { .. })) {
    u8::from(edge.direction == Direction::Rtl)
  } else {
    level
  }
}

const fn is_reset_at_line_end(class: BidiClass) -> bool {
  matches!(
    class,
    BidiClass::WhiteSpace
      | BidiClass::SegmentSeparator
      | BidiClass::LeftToRightIsolate
      | BidiClass::RightToLeftIsolate
      | BidiClass::FirstStrongIsolate
      | BidiClass::PopDirectionalIsolate
  )
}

pub(super) fn reset_trailing_levels(paragraph: &MeasuredParagraph, stretches: &mut Vec<Stretch>) {
  let base = paragraph.analysis.base_level;
  let classes = CodePointMapData::<BidiClass>::new();
  let mut reset = stretches.len();
  for index in (0..stretches.len()).rev() {
    let stretch = &mut stretches[index];
    match stretch.kind {
      SegmentKind::Tab { .. } | SegmentKind::LineEnd { .. } => reset = index,
      SegmentKind::Edge { .. } => {}
      SegmentKind::Atom { .. } => break,
      SegmentKind::Text { .. } => {
        let text = paragraph.slice(&stretch.bytes);
        let kept = text
          .trim_end_matches(|character| is_reset_at_line_end(classes.get(character)))
          .len();
        if kept == 0 {
          reset = index;
          continue;
        }
        if kept < text.len() {
          reset = index + 1;
          if stretch.level != base {
            let split = stretch.bytes.start + small(kept);
            let trailing = Stretch {
              bytes: split..stretch.bytes.end,
              measured_from: split,
              ..stretch.clone()
            };
            stretch.bytes.end = split;
            stretches.insert(reset, trailing);
          }
        }
        break;
      }
    }
  }
  for stretch in &mut stretches[reset..] {
    stretch.level = base;
  }
}
