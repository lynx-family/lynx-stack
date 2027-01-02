// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What a paragraph's text says about its lines before any font is known:
//! where a line may break, where a grapheme cluster starts, and the bidi
//! level of every character.
//!
//! Soft wrap opportunities are those of UAX #14 under the CSS `word-break` of
//! each stretch of text, from the segmenter's rules for scripts that need no
//! dictionary; the strictness is the segmenter's strictest, which is what the
//! engine uses for `line-break: auto`. A boundary belongs to the text after
//! it, so a stretch is segmented with one character of context on each side.
//!
//! Three rules come before the segmenter's. There is an opportunity on both
//! sides of an atomic box, and after every preserved space under
//! `white-space-collapse: break-spaces`. Between two printable ASCII
//! characters, and after a space, Chromium's answer is used
//! ([`chromium_pair`]): a browser breaks `a/b` and `(a` differently from
//! UAX #14. The pairs are not consulted in a paragraph with
//! `word-break: break-all` anywhere, because they would take back the
//! opportunities it adds.
//!
//! An opportunity after a space or a tab exists where that character wraps,
//! and any other where the character on either side of it wraps: a box that
//! does not wrap keeps together what is inside it, not what it stands between.
//! An atomic box wraps as the box that holds it does. An opportunity is only
//! at a grapheme boundary. Where `overflow-wrap` allows a break between any
//! two graphemes and the first of them wraps, the boundary is an emergency
//! one, which the breaker takes only when nothing else fits.
//!
//! A line separator ends a bidi paragraph (UAX #9 P1), and all of them have
//! the base level the consumer names, or the one the first strong character
//! of the whole text gives.

use core::ops::{Range, RangeInclusive};
use std::sync::LazyLock;

use icu_properties::CodePointMapData;
use icu_properties::props::BidiClass;
use icu_segmenter::options::{LineBreakOptions, LineBreakStrictness, LineBreakWordOption};
use icu_segmenter::{
  GraphemeClusterSegmenter, GraphemeClusterSegmenterBorrowed, LineSegmenter, LineSegmenterBorrowed,
};
use unicode_bidi::{BidiInfo, Level};

static GRAPHEME_SEGMENTER: LazyLock<GraphemeClusterSegmenterBorrowed<'static>> =
  LazyLock::new(GraphemeClusterSegmenter::new);

fn make_line_segmenter(word: LineBreakWordOption) -> LineSegmenterBorrowed<'static> {
  let mut options = LineBreakOptions::default();
  options.strictness = Some(LineBreakStrictness::Strict);
  options.word_option = Some(word);
  LineSegmenter::new_for_non_complex_scripts(options)
}

static LINE_SEGMENTER_NORMAL: LazyLock<LineSegmenterBorrowed<'static>> =
  LazyLock::new(|| make_line_segmenter(LineBreakWordOption::Normal));
static LINE_SEGMENTER_BREAK_ALL: LazyLock<LineSegmenterBorrowed<'static>> =
  LazyLock::new(|| make_line_segmenter(LineBreakWordOption::BreakAll));
static LINE_SEGMENTER_KEEP_ALL: LazyLock<LineSegmenterBorrowed<'static>> =
  LazyLock::new(|| make_line_segmenter(LineBreakWordOption::KeepAll));

pub fn warmup_segmenters() {
  let _ = &*GRAPHEME_SEGMENTER;
  let _ = &*LINE_SEGMENTER_NORMAL;
}

use super::content::{OBJECT, small};
use crate::layout_engine::text::paragraph::{
  BreakStyle, OverflowWrap, TextWrap, WhiteSpaceCollapse, WordBreak,
};

pub(super) const GRAPHEME: u8 = 1;

pub(super) const OPPORTUNITY: u8 = 1 << 1;

pub(super) const EMERGENCY: u8 = 1 << 2;

pub(super) const ANYWHERE: u8 = 1 << 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(in crate::layout_engine::text) enum BaseDirection {
  #[default]
  FromText,
  Ltr,
  Rtl,
}

#[derive(Debug, Clone)]
pub(super) struct BreakRun {
  pub(super) bytes: Range<u32>,
  pub(super) breaking: BreakStyle,
  pub(super) white_space: WhiteSpaceCollapse,
}

#[derive(Debug, Default)]
pub(super) struct Analysis {
  marks: Vec<u8>,
  levels: Vec<u8>,
  pub(super) base_level: u8,
}

impl Analysis {
  pub(super) fn of(text: &str, runs: &[BreakRun], direction: BaseDirection) -> Self {
    let (levels, base_level) = levels(text, direction);
    let mut marks = vec![0; text.len() + 1];
    if text.is_ascii() {
      marks.fill(GRAPHEME);
      let bytes = text.as_bytes();
      for index in 1..bytes.len() {
        if bytes[index - 1] == b'\r' && bytes[index] == b'\n' {
          marks[index] = 0;
        }
      }
    } else {
      for byte in GRAPHEME_SEGMENTER.segment_str(text) {
        marks[byte] = GRAPHEME;
      }
    }
    mark_breaks(text, runs, &mut marks);
    Self {
      marks,
      levels,
      base_level,
    }
  }

  pub(super) fn has(&self, byte: u32, mark: u8) -> bool {
    self.marks[byte as usize] & mark != 0
  }

  pub(super) fn boundary(&self, byte: u32) -> u8 {
    self.marks[byte as usize] & (OPPORTUNITY | EMERGENCY | ANYWHERE)
  }

  pub(super) fn level(&self, byte: u32) -> u8 {
    self
      .levels
      .get(byte as usize)
      .copied()
      .unwrap_or(self.base_level)
  }

  pub(super) fn is_mixed(&self) -> bool {
    !self.levels.is_empty()
  }

  pub(super) fn grapheme_start(&self, byte: u32) -> u32 {
    let mut byte = byte;
    while !self.has(byte, GRAPHEME) {
      byte -= 1;
    }
    byte
  }

  pub(super) fn grapheme_end(&self, byte: u32) -> u32 {
    let mut byte = byte + 1;
    while !self.has(byte, GRAPHEME) {
      byte += 1;
    }
    byte
  }

  pub(super) fn last_boundary(
    &self,
    range: RangeInclusive<u32>,
    holds: impl Fn(u32) -> bool,
  ) -> Option<u32> {
    let (mut held, mut last) = range.into_inner();
    if !holds(held) {
      return None;
    }
    while held < last {
      let mut middle = self.grapheme_start(held + (last - held).div_ceil(2));
      if middle <= held {
        middle = self.grapheme_end(held).min(last);
      }
      if holds(middle) {
        held = middle;
      } else {
        last = self.grapheme_start(middle - 1).max(held);
      }
    }
    Some(held)
  }
}

pub(in crate::layout_engine::text) const fn is_mandatory_break(character: char) -> bool {
  matches!(
    character,
    '\n' | '\r' | '\u{0B}' | '\u{0C}' | '\u{85}' | '\u{2028}' | '\u{2029}'
  )
}

pub(super) const fn is_line_end(character: char) -> bool {
  matches!(character, '\n' | '\u{2028}' | '\u{2029}')
}

pub(super) const fn is_space(character: char) -> bool {
  matches!(character, ' ' | '\u{3000}')
}

const FIRST_BIDI: char = '\u{590}';

fn levels(text: &str, direction: BaseDirection) -> (Vec<u8>, u8) {
  if direction != BaseDirection::Rtl && text.chars().all(|character| character < FIRST_BIDI) {
    return (Vec::new(), 0);
  }
  let classes = CodePointMapData::<BidiClass>::new();
  let base = match direction {
    BaseDirection::Ltr => Level::ltr(),
    BaseDirection::Rtl => Level::rtl(),
    BaseDirection::FromText => {
      match unicode_bidi::get_base_direction_full_with_data_source(&classes, text) {
        unicode_bidi::Direction::Rtl => Level::rtl(),
        _ => Level::ltr(),
      }
    }
  };
  let info = BidiInfo::new_with_data_source(&classes, text, Some(base));
  if info.levels.iter().all(|&level| level == base) {
    return (Vec::new(), base.number());
  }
  (
    info.levels.iter().map(Level::number).collect(),
    base.number(),
  )
}

fn mark_breaks(text: &str, runs: &[BreakRun], marks: &mut [u8]) {
  let wraps = runs
    .iter()
    .any(|run| run.breaking.text_wrap == TextWrap::Wrap);
  if !wraps {
    return;
  }
  let chromium = runs
    .iter()
    .all(|run| run.breaking.word_break != WordBreak::BreakAll);
  let pure_printable_ascii = chromium
    && text
      .as_bytes()
      .iter()
      .all(|&byte| matches!(byte, b' '..=b'\x7e'));
  let mut segmented = Vec::new();
  if !pure_printable_ascii {
    segmented.resize(text.len() + 1, false);
    segment(text, runs, &mut segmented);
  }

  let mut runs = runs.iter().peekable();
  let mut before: [Option<char>; 2] = [None; 2];
  let mut breaking = BreakStyle::default();
  let mut wrapped = breaking.text_wrap;
  let mut after_break_space = false;
  for (byte, character) in text.char_indices() {
    let at = small(byte);
    while runs.next_if(|run| run.bytes.end <= at).is_some() {}
    let run = runs.peek().filter(|run| run.bytes.start <= at);
    if let Some(run) = run {
      breaking = run.breaking;
    }
    if let Some(last) = before[1]
      && marks[byte] & GRAPHEME != 0
      && !is_mandatory_break(last)
      && !is_mandatory_break(character)
    {
      let pair = chromium
        .then(|| chromium_pair(before[0], last, character))
        .flatten();
      let wraps_here = wrapped == TextWrap::Wrap
        || (breaking.text_wrap == TextWrap::Wrap && !matches!(last, ' ' | '\t'));
      let beside_atom = last == OBJECT || character == OBJECT;
      let uax_break = !pure_printable_ascii && segmented[byte];
      if wraps_here && pair.unwrap_or(beside_atom || after_break_space || uax_break) {
        marks[byte] |= OPPORTUNITY;
      } else if wrapped == TextWrap::Wrap {
        marks[byte] |= match breaking.overflow_wrap {
          OverflowWrap::Normal => 0,
          OverflowWrap::BreakWord => EMERGENCY,
          OverflowWrap::Anywhere => EMERGENCY | ANYWHERE,
        };
      }
    }
    after_break_space = is_space(character)
      && run.is_some_and(|run| run.white_space == WhiteSpaceCollapse::BreakSpaces);
    wrapped = breaking.text_wrap;
    before = [before[1], Some(character)];
  }
  if before[1] == Some(' ') && wrapped == TextWrap::Wrap {
    marks[text.len()] |= OPPORTUNITY;
  }
}

fn segment(text: &str, runs: &[BreakRun], segmented: &mut [bool]) {
  let mut start = 0;
  let mut runs = runs.iter().peekable();
  while start < text.len() {
    let word_break = runs
      .peek()
      .map_or(WordBreak::Normal, |run| run.breaking.word_break);
    while runs
      .next_if(|run| run.breaking.word_break == word_break)
      .is_some()
    {}
    let end = runs
      .peek()
      .map_or(text.len(), |run| run.bytes.start as usize);
    let from = text[..start]
      .char_indices()
      .next_back()
      .map_or(0, |(byte, _)| byte);
    let to = end + text[end..].chars().next().map_or(0, char::len_utf8);
    let breaker: &LineSegmenterBorrowed<'static> = match word_break {
      WordBreak::Normal => &LINE_SEGMENTER_NORMAL,
      WordBreak::BreakAll => &LINE_SEGMENTER_BREAK_ALL,
      WordBreak::KeepAll => &LINE_SEGMENTER_KEEP_ALL,
    };
    for boundary in breaker.segment_str(&text[from..to]) {
      let byte = from + boundary;
      if (start..end).contains(&byte) && byte != from {
        segmented[byte] = true;
      }
    }
    start = end;
  }
}

fn chromium_pair(before_last: Option<char>, last: char, next: char) -> Option<bool> {
  if last == ' ' && next != ' ' {
    return Some(true);
  }
  if last == '-' && next.is_ascii_digit() {
    return Some(before_last.is_some_and(|character| character.is_ascii_alphanumeric()));
  }
  if !matches!(last, '!'..='\x7f') || !matches!(next, '!'..='\x7f') {
    return None;
  }
  let keeps_what_follows = matches!(
    last,
    '$' | '\'' | '(' | '/' | '0'..='9' | '<' | '@' | 'A'..='Z' | '[' | '^'..='`' | 'a'..='z' | '{' | '\x7f'
  );
  let stays_with_what_precedes = matches!(
    next,
    '!' | ')' | ',' | '.' | '/' | ':' | ';' | '?' | ']' | '}'
  );
  if keeps_what_follows || stays_with_what_precedes {
    return Some(false);
  }
  Some(match last {
    '-' => next != '$',
    '?' => !matches!(next, '"' | '\''),
    _ => matches!(next, '(' | '<' | '[' | '{'),
  })
}

#[cfg(test)]
mod tests {
  use super::*;

  fn runs(text: &str, breaking: BreakStyle) -> Vec<BreakRun> {
    vec![BreakRun {
      bytes: 0..small(text.len()),
      breaking,
      white_space: WhiteSpaceCollapse::Collapse,
    }]
  }

  fn marked(text: &str, runs: &[BreakRun], mark: u8) -> Vec<u32> {
    let analysis = Analysis::of(text, runs, BaseDirection::FromText);
    (0..small(text.len()))
      .filter(|&byte| analysis.has(byte, mark))
      .collect()
  }

  fn opportunities(text: &str) -> Vec<u32> {
    marked(text, &runs(text, BreakStyle::default()), OPPORTUNITY)
  }

  #[test]
  fn ascii_pairs_break_as_chromium_does() {
    assert_eq!(opportunities("a/b c"), [4]);
    assert_eq!(opportunities("f(x)"), Vec::<u32>::new());
    assert_eq!(opportunities("+(x)"), [1]);
    assert_eq!(opportunities("one-two"), [4]);
    assert_eq!(opportunities("a -5"), [2]);
    assert_eq!(opportunities("AA-22"), [3]);
    assert_eq!(opportunities("a?b ?!"), [2, 4]);
    assert_eq!(opportunities("a  )b"), [3]);
  }

  #[test]
  fn break_all_breaks_inside_words_and_only_where_it_applies() {
    let break_all = BreakStyle {
      word_break: WordBreak::BreakAll,
      ..BreakStyle::default()
    };
    let text = "abcd ef";
    assert_eq!(
      marked(text, &runs(text, break_all), OPPORTUNITY),
      [1, 2, 3, 5, 6]
    );
    let mixed = [
      BreakRun {
        bytes: 0..4,
        breaking: break_all,
        white_space: WhiteSpaceCollapse::Collapse,
      },
      BreakRun {
        bytes: 4..7,
        breaking: BreakStyle::default(),
        white_space: WhiteSpaceCollapse::Collapse,
      },
    ];
    assert_eq!(marked(text, &mixed, OPPORTUNITY), [1, 2, 3, 5]);
  }

  #[test]
  fn an_atomic_box_has_an_opportunity_on_both_sides() {
    assert_eq!(opportunities("a\u{FFFC}\u{A0}b"), [1, 4]);
    assert_eq!(opportunities("a\u{FFFC}\nb"), [1]);
  }

  #[test]
  fn nothing_breaks_after_text_that_does_not_wrap() {
    let text = "aa bb cc";
    let kept = BreakStyle {
      text_wrap: TextWrap::NoWrap,
      overflow_wrap: OverflowWrap::Anywhere,
      ..BreakStyle::default()
    };
    let mixed = [
      BreakRun {
        bytes: 0..5,
        breaking: kept,
        white_space: WhiteSpaceCollapse::Collapse,
      },
      BreakRun {
        bytes: 5..8,
        breaking: BreakStyle::default(),
        white_space: WhiteSpaceCollapse::Collapse,
      },
    ];
    assert_eq!(marked(text, &mixed, OPPORTUNITY), [6]);
    assert_eq!(marked(text, &mixed, EMERGENCY), Vec::<u32>::new());
  }

  #[test]
  fn break_spaces_breaks_after_each_space() {
    let text = "a   b";
    let runs = [BreakRun {
      bytes: 0..5,
      breaking: BreakStyle::default(),
      white_space: WhiteSpaceCollapse::BreakSpaces,
    }];
    assert_eq!(marked(text, &runs, OPPORTUNITY), [2, 3, 4]);
  }

  #[test]
  fn emergency_boundaries_are_grapheme_boundaries() {
    let text = "e\u{301}\u{1F1FA}\u{1F1F8}\u{1F1EB}\u{1F1F7}x";
    let break_word = BreakStyle {
      overflow_wrap: OverflowWrap::BreakWord,
      ..BreakStyle::default()
    };
    let analysis = Analysis::of(text, &runs(text, break_word), BaseDirection::FromText);
    let either: Vec<u32> = (0..small(text.len()))
      .filter(|&byte| analysis.has(byte, EMERGENCY | OPPORTUNITY))
      .collect();
    assert_eq!(either, [3, 11, 19]);
    assert_eq!(analysis.grapheme_start(10), 3);
    assert_eq!(analysis.grapheme_end(3), 11);
  }

  #[test]
  fn levels_follow_the_base_direction() {
    let mixed = "ab \u{5d0}\u{5d1} 12";
    let of = |text: &str, direction| {
      let analysis = Analysis::of(text, &[], direction);
      let levels: Vec<u8> = text
        .char_indices()
        .map(|(byte, _)| analysis.level(small(byte)))
        .collect();
      (analysis.base_level, levels)
    };
    assert_eq!(
      of(mixed, BaseDirection::FromText),
      (0, vec![0, 0, 0, 1, 1, 1, 2, 2])
    );
    assert_eq!(
      of(mixed, BaseDirection::Rtl),
      (1, vec![2, 2, 1, 1, 1, 1, 2, 2])
    );
    assert_eq!(of("1 \n\u{5d0}", BaseDirection::FromText).0, 1);
    assert_eq!(of("ab", BaseDirection::Ltr), (0, vec![0, 0]));
  }
}
