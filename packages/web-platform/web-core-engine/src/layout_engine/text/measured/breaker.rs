// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Which part of the paragraph goes on which line.
//!
//! Lines are filled first fit: a line takes content until the next piece up to
//! a soft wrap opportunity does not fit. White space at the end of a line
//! hangs, so it is never what does not fit.
//!
//! What decides is the width of the line as it is shown: one string per
//! [group](super::stretch) of text in one font and one direction. A browser gives
//! such a string a width that differs from the sum of its words, by kerning
//! across a space for example. So the content up to the next forced break is
//! tried as one line first, and a paragraph that is one line costs one string.
//!
//! It is not tried when it is too wide even at a quarter of an em
//! ([`NARROW`]) for each grapheme, which needs no measurement to tell. Text is
//! about half an em per character in Latin letters and an em in ideographs, so
//! what is tried in vain is about two lines long, or four. A text narrower
//! than a quarter of an em per grapheme, a row of "i" for example, is laid
//! out in the same lines the other way, for a few strings more.
//!
//! When the content is not one line, the words are measured, once per
//! paragraph. Only their sum is used, and only to choose where to start:
//!
//! - The sum of the words proposes a break. The line up to there is measured; when it does not fit,
//!   it gives its last piece back and is measured again, so there is at most one measurement per
//!   piece given back.
//! - When it does fit at once, the sum may have been too wide instead. The next piece is tried when
//!   it is out by less than half an em. Only the characters where it joins the line are not
//!   measured together yet, and no pair of them is kerned that far.
//!
//! Asking the host costs one crossing however many strings it is for, so the
//! lines after the current one are proposed ahead and asked for with it. They
//! are used if the current line breaks where the sum said.
//!
//! When not even the first piece fits, `overflow-wrap` may allow a break
//! between graphemes, and the longest beginning that fits is searched for by
//! measuring beginnings. The search starts at the length the last such line
//! had, since neighbours in one long word are about equally long.
//!
//! A line that starts inside a word tries beginnings before the rest of the
//! word, which can be in many runs. When one does not fit, the rest is not
//! measured, so the strings are about as long as the line. Like the search,
//! this takes it that a longer beginning is not narrower. Negative advances of
//! boxes and edges after the beginning are counted.
//!
//! An opportunity counts only after something that has an advance: a line
//! holds at least one thing with a width.
//!
//! A width that was computed from the text's own width can be one rounding
//! step short of it, so everything within [`FIT_SLACK`] fits. Alignment and
//! hanging use the exact width.

use super::analysis::{ANYWHERE, EMERGENCY, GRAPHEME, OPPORTUNITY};
use super::cache::Measures;
use super::content::small;
use super::paragraph::{Chunk, MeasuredParagraph, SegmentKind};
use super::stretch;
use crate::layout_engine::text::paragraph::{BlockConstraint, IndentKeywords};

pub(in crate::layout_engine::text) const FIT_SLACK: f32 = 1.0 / 64.0;

const NARROW: f32 = 0.25;

const AHEAD: usize = 8;

const FIRST_GUESS: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default)]
pub(super) struct Place {
  pub(super) chunk: u32,
  pub(super) byte: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::layout_engine::text) enum BreakReason {
  Soft,
  Forced,
  End,
}

#[derive(Debug, Clone, Copy)]
pub(super) struct BrokenLine {
  pub(super) start: Place,
  pub(super) end: Place,
  pub(super) reason: BreakReason,
  pub(super) indent: f32,
}

impl BrokenLine {
  pub(super) fn content_end(&self, paragraph: &MeasuredParagraph) -> Place {
    if self.reason == BreakReason::Forced {
      paragraph.place(self.end.chunk - 1)
    } else {
      self.end
    }
  }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Fill {
  Width,
  Narrowest,
}

#[derive(Debug, Clone, Copy)]
pub(super) struct Request {
  pub(super) constraint: BlockConstraint,
  pub(super) indent: IndentKeywords,
  pub(super) max_lines: Option<u32>,
  pub(super) fill: Fill,
}

impl Request {
  pub(super) fn indent_after(&self, previous: Option<BreakReason>) -> f32 {
    let starts_scope =
      previous.is_none() || (self.indent.each_line && previous == Some(BreakReason::Forced));
    if starts_scope == self.indent.hanging {
      0.0
    } else {
      self.constraint.indent
    }
  }
}

pub(super) fn break_lines(
  paragraph: &MeasuredParagraph,
  measures: &Measures,
  request: &Request,
) -> Vec<BrokenLine> {
  let mut breaker = Breaker {
    paragraph,
    measures,
    request,
    width: request
      .constraint
      .max_advance()
      .map(|width| width + FIT_SLACK),
    proposed: Vec::new(),
    emergency_length: FIRST_GUESS,
  };
  breaker.run()
}

fn lengths_to_try(first: usize) -> impl Iterator<Item = usize> {
  let extra = (first / 4).max(1);
  core::iter::successors(Some((first, extra)), |&(length, extra)| {
    Some((length + extra, extra * 2))
  })
  .map(|(length, _)| length)
}

struct Breaker<'a> {
  paragraph: &'a MeasuredParagraph,
  measures: &'a Measures,
  request: &'a Request,
  width: Option<f32>,
  proposed: Vec<(Place, Place)>,
  emergency_length: usize,
}

#[derive(Clone, Copy)]
struct Room {
  available: f32,
  indent: f32,
}

impl Breaker<'_> {
  fn run(&mut self) -> Vec<BrokenLine> {
    let paragraph = self.paragraph;
    let end = small(paragraph.chunks.len());
    let limit = self
      .request
      .max_lines
      .map_or(usize::MAX, |lines| lines as usize);
    let mut lines: Vec<BrokenLine> = Vec::new();
    let mut start = paragraph.place(0);
    while start.chunk < end && lines.len() < limit {
      let previous = lines.last().map(|line| line.reason);
      let indent = self.request.indent_after(previous);
      let line_ends = &paragraph.line_ends;
      let forced = line_ends
        .get(line_ends.partition_point(|&at| at < start.chunk))
        .copied();
      let content_end = forced.unwrap_or(end);
      let soft = if start.chunk == content_end {
        None
      } else if self.request.fill == Fill::Narrowest {
        self.narrowest(start, content_end, indent)
      } else {
        self.width.and_then(|width| {
          let room = Room {
            available: width - indent,
            indent,
          };
          let after_wrap = previous == Some(BreakReason::Soft);
          let fits_whole = !after_wrap
            && self.may_fit(start, content_end, room)
            && self.shown_advance(start, paragraph.place(content_end), indent) <= room.available;
          if fits_whole {
            None
          } else {
            self.fill(start, content_end, room, after_wrap)
          }
        })
      };
      let (end, reason) = match (soft, forced) {
        (Some(place), _) => (place, BreakReason::Soft),
        (None, Some(forced)) => (paragraph.place(forced + 1), BreakReason::Forced),
        (None, None) => (paragraph.place(end), BreakReason::End),
      };
      lines.push(BrokenLine {
        start,
        end,
        reason,
        indent,
      });
      start = end;
    }
    lines
  }

  fn junction(&self) -> f32 {
    self.paragraph.fonts(self.measures).largest / 2.0
  }

  fn may_fit(&self, start: Place, end: u32, room: Room) -> bool {
    let paragraph = self.paragraph;
    let origin = self.tab_origin(room.indent);
    let mut advance = 0.0;
    for index in start.chunk..end {
      let chunk = paragraph.chunks[index as usize];
      let kind = paragraph.segments[chunk.segment as usize].kind;
      advance += if let SegmentKind::Text { style } = kind {
        let style = &paragraph.content.styles[style as usize].style;
        let grapheme = NARROW * style.font_size + style.letter_spacing;
        (chunk.start..paragraph.chunk_end(index))
          .filter(|&byte| paragraph.analysis.has(byte, GRAPHEME))
          .map(|_| grapheme)
          .sum()
      } else {
        self.advance_without_text(kind, origin + advance)
      };
      if !chunk.hangs && advance > room.available {
        return false;
      }
    }
    true
  }

  fn advance_without_text(&self, kind: SegmentKind, x: f32) -> f32 {
    stretch::fixed_advance(self.paragraph, kind)
      .unwrap_or_else(|tab| stretch::tab_advance(self.paragraph, self.measures, tab, x))
  }

  fn shown_advance(&self, start: Place, end: Place, indent: f32) -> f32 {
    stretch::shown_advance(self.paragraph, self.measures, start, end, indent)
  }

  fn holds_something(&self, start: Place, end: Place, indent: f32) -> bool {
    stretch::advance_between(self.paragraph, self.measures, start, end, indent) != 0.0
  }

  fn chunk_advance(&self, chunk: u32, start: Place, x: f32) -> f32 {
    let paragraph = self.paragraph;
    let at = paragraph.chunks[chunk as usize];
    let segment = &paragraph.segments[at.segment as usize];
    if let SegmentKind::Text { style } = segment.kind {
      if chunk == start.chunk && start.byte > at.start {
        let font = paragraph.fonts(self.measures).runs[style as usize].at(segment.level);
        let rest = paragraph.slice(&(start.byte..paragraph.chunk_end(chunk)));
        return self.measures.advance(font, rest);
      }
      return paragraph.chunk_advances(self.measures)[chunk as usize];
    }
    self.advance_without_text(segment.kind, x)
  }

  fn tab_origin(&self, indent: f32) -> f32 {
    stretch::tab_origin(self.paragraph, indent)
  }

  fn narrowest(&self, start: Place, content_end: u32, indent: f32) -> Option<Place> {
    let paragraph = self.paragraph;
    let origin = self.tab_origin(indent);
    let mut advance = 0.0;
    for chunk in start.chunk..content_end {
      let next = paragraph.chunks[chunk as usize];
      if chunk > start.chunk && advance != 0.0 && next.boundary & (OPPORTUNITY | ANYWHERE) != 0 {
        return Some(paragraph.place(chunk));
      }
      let mut place = Place {
        chunk,
        byte: paragraph.chunks[chunk as usize].start,
      }
      .max(start);
      while let Some(next) = self.boundary_in_chunk(place, ANYWHERE) {
        place = next;
        if advance != 0.0 || self.holds_something(start, place, indent) {
          return Some(place);
        }
      }
      advance += self.chunk_advance(chunk, start, origin + advance);
    }
    None
  }

  fn first_piece(&self, start: Place, content_end: u32, indent: f32) -> u32 {
    let origin = self.tab_origin(indent);
    let mut advance = 0.0;
    for chunk in start.chunk..content_end {
      if chunk > start.chunk
        && advance != 0.0
        && self.paragraph.chunks[chunk as usize].boundary & OPPORTUNITY != 0
      {
        return chunk;
      }
      advance += self.chunk_advance(chunk, start, origin + advance);
    }
    content_end
  }

  fn propose(&self, start: Place, content_end: u32, room: Room) -> Vec<u32> {
    let origin = self.tab_origin(room.indent);
    let mut candidates = Vec::new();
    let mut advance = 0.0;
    for index in start.chunk..content_end {
      let chunk = self.paragraph.chunks[index as usize];
      if index > start.chunk && advance != 0.0 && chunk.boundary & OPPORTUNITY != 0 {
        candidates.push(index);
      }
      let next = advance + self.chunk_advance(index, start, origin + advance);
      if !chunk.hangs && next > room.available {
        return candidates;
      }
      advance = next;
    }
    candidates.push(content_end);
    candidates
  }

  fn look_ahead(&mut self, start: Place, candidate: u32, content_end: u32) {
    let indent = self.request.indent_after(Some(BreakReason::Soft));
    let room = Room {
      available: self.width.map_or(f32::INFINITY, |width| width - indent),
      indent,
    };
    self.proposed.clear();
    let mut line = (start, self.paragraph.place(candidate));
    loop {
      self.proposed.push(line);
      if line.1.chunk >= content_end || self.proposed.len() == AHEAD {
        break;
      }
      let Some(&next) = self.propose(line.1, content_end, room).last() else {
        break;
      };
      line = (line.1, self.paragraph.place(next));
    }
    stretch::prime_shown(self.paragraph, self.measures, &self.proposed);
  }

  fn is_inside_piece(&self, start: Place) -> bool {
    let chunk = self.paragraph.chunks[start.chunk as usize];
    start.byte > chunk.start || chunk.boundary & OPPORTUNITY == 0
  }

  fn starts_too_wide(&self, start: Place, limit: u32, room: Room) -> Option<(Place, f32)> {
    let (mut place, mut taken) = (start, 0);
    for length in lengths_to_try(self.emergency_length) {
      while taken < length {
        place = self.next_emergency(place, limit)?;
        taken += 1;
      }
      let advance = self.shown_advance(start, place, room.indent);
      if advance > room.available {
        return Some((place, advance));
      }
    }
    None
  }

  fn piece_too_wide(&self, start: Place, content_end: u32, room: Room) -> Option<u32> {
    let paragraph = self.paragraph;
    let kind_of = |chunk: Chunk| paragraph.segments[chunk.segment as usize].kind;
    let opportunity = (start.chunk + 1..content_end)
      .find(|&chunk| paragraph.chunks[chunk as usize].boundary & OPPORTUNITY != 0)
      .unwrap_or(content_end);
    let limit = (start.chunk..opportunity)
      .find(|&chunk| {
        matches!(
          kind_of(paragraph.chunks[chunk as usize]),
          SegmentKind::Tab { .. }
        )
      })
      .unwrap_or(opportunity);
    let (place, beginning) = self.starts_too_wide(start, limit, room)?;
    let in_chunk = |place: Place| place.byte > paragraph.chunks[place.chunk as usize].start;
    let first = if place.chunk == start.chunk && in_chunk(start) {
      opportunity
    } else if self.propose(start, content_end, room).is_empty() {
      self.first_piece(start, content_end, room.indent)
    } else {
      return None;
    };
    let after = place.chunk + u32::from(in_chunk(place));
    let taken_back: f32 = paragraph.chunks[after as usize..first as usize]
      .iter()
      .filter_map(|&chunk| stretch::fixed_advance(paragraph, kind_of(chunk)).ok())
      .map(|advance| advance.min(0.0))
      .sum();
    (beginning + taken_back > room.available.max(0.0)).then_some(first)
  }

  fn fill(
    &mut self,
    start: Place,
    content_end: u32,
    room: Room,
    after_wrap: bool,
  ) -> Option<Place> {
    if after_wrap
      && self.is_inside_piece(start)
      && let Some(first) = self.piece_too_wide(start, content_end, room)
    {
      return self.within_piece(start, first, content_end, room);
    }
    let mut candidates = self.propose(start, content_end, room);
    let first = candidates
      .first()
      .copied()
      .unwrap_or_else(|| self.first_piece(start, content_end, room.indent));
    if let Some(&last) = candidates.last() {
      if !self.proposed.contains(&(start, self.paragraph.place(last))) {
        self.look_ahead(start, last, content_end);
      }
    } else {
      candidates.push(first);
    }
    let mut gave_back = false;
    let mut end = None;
    while let Some(candidate) = candidates.pop() {
      let advance = self.shown_advance(start, self.paragraph.place(candidate), room.indent);
      if advance <= room.available {
        end = Some(if gave_back {
          candidate
        } else {
          self.extend(start, candidate, advance, content_end, room)
        });
        break;
      }
      gave_back = true;
    }
    match end {
      Some(end) => (end < content_end).then(|| self.paragraph.place(end)),
      None => self.within_piece(start, first, content_end, room),
    }
  }

  fn within_piece(
    &mut self,
    start: Place,
    first: u32,
    content_end: u32,
    room: Room,
  ) -> Option<Place> {
    self
      .emergency(start, first, room)
      .or_else(|| (first < content_end).then(|| self.paragraph.place(first)))
  }

  fn extend(&self, start: Place, fitting: u32, advance: f32, content_end: u32, room: Room) -> u32 {
    let paragraph = self.paragraph;
    let tolerance = self.junction();
    let origin = self.tab_origin(room.indent);
    let (mut fitting, mut advance) = (fitting, advance);
    while fitting < content_end {
      let spaces = (start.chunk..fitting)
        .rev()
        .take_while(|&chunk| paragraph.chunks[chunk as usize].hangs)
        .last()
        .unwrap_or(fitting);
      let next = (fitting + 1..content_end)
        .find(|&chunk| paragraph.chunks[chunk as usize].boundary & OPPORTUNITY != 0)
        .unwrap_or(content_end);
      let mut with_spaces = advance;
      let mut estimate = advance;
      for chunk in spaces..next {
        with_spaces += self.chunk_advance(chunk, start, origin + with_spaces);
        if !paragraph.chunks[chunk as usize].hangs {
          estimate = with_spaces;
        }
      }
      if estimate - room.available > tolerance {
        break;
      }
      let longer = self.shown_advance(start, paragraph.place(next), room.indent);
      if longer > room.available {
        break;
      }
      fitting = next;
      advance = longer;
    }
    fitting
  }

  fn boundary_in_chunk(&self, place: Place, mark: u8) -> Option<Place> {
    let paragraph = self.paragraph;
    let chunk = paragraph.chunks[place.chunk as usize];
    let kind = paragraph.segments[chunk.segment as usize].kind;
    if chunk.hangs || !matches!(kind, SegmentKind::Text { .. }) {
      return None;
    }
    (place.byte + 1..paragraph.chunk_end(place.chunk))
      .find(|&byte| paragraph.analysis.has(byte, mark))
      .map(|byte| Place {
        chunk: place.chunk,
        byte,
      })
  }

  fn next_emergency(&self, place: Place, limit: u32) -> Option<Place> {
    if place.chunk >= limit {
      return None;
    }
    self.boundary_in_chunk(place, EMERGENCY).or_else(|| {
      (place.chunk + 1..limit).find_map(|chunk| {
        let at = self.paragraph.place(chunk);
        let next = self.paragraph.chunks[chunk as usize];
        if next.boundary & EMERGENCY != 0 {
          Some(at)
        } else {
          self.boundary_in_chunk(at, EMERGENCY)
        }
      })
    })
  }

  fn emergency(&mut self, start: Place, limit: u32, room: Room) -> Option<Place> {
    let mut found: Vec<Place> = Vec::new();
    let fits = |place: Place| self.shown_advance(start, place, room.indent) <= room.available;
    let (mut fitting, mut most) = (0, 0);
    for length in lengths_to_try(self.emergency_length) {
      while found.len() < length {
        let Some(next) = self.next_emergency(found.last().copied().unwrap_or(start), limit) else {
          break;
        };
        found.push(next);
      }
      let tried = found.len();
      if tried == fitting {
        most = fitting;
        break;
      }
      if !fits(found[tried - 1]) {
        most = tried - 1;
        break;
      }
      fitting = tried;
    }
    while fitting < most {
      let middle = (fitting + most).div_ceil(2);
      if fits(found[middle - 1]) {
        fitting = middle;
      } else {
        most = middle - 1;
      }
    }
    let mut taken = fitting.max(1);
    while let Some(&place) = found.get(taken - 1) {
      if self.holds_something(start, place, room.indent) {
        self.emergency_length = taken;
        return Some(place);
      }
      taken += 1;
    }
    None
  }
}
