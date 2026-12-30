// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What the host is asked, and what is kept of its answers.

use core::cell::{Cell, RefCell};
use std::rc::Rc;

use super::super::cache::Measures;
use super::super::font::{FontDescription, FontMetrics, FontSlant, names_any};
use super::super::samples::{Arriving, Asked, Counted, Kerned};
use super::*;
use crate::layout_engine::text::paragraph::OverflowWrap;

fn counted() -> (Box<dyn TextMeasurer>, Rc<Cell<Asked>>) {
  let (host, asked) = Counted::new(EmSquares);
  (Box::new(host), asked)
}

#[test]
fn a_font_is_described_by_the_values_a_canvas_takes() {
  use stylo::values::computed::{FontStyle, FontWeight, FontWidth};

  let style = RunStyle {
    font_style: FontStyle::oblique(20.0),
    font_weight: FontWeight::from_float(650.0),
    font_width: FontWidth::CONDENSED,
    letter_spacing: 2.0,
    ..em()
  };
  let font = FontDescription::of(&style, Direction::Rtl);
  assert_eq!((font.size, font.weight, font.stretch), (10.0, 650.0, 75.0));
  assert_eq!((font.letter_spacing, font.direction), (2.0, Direction::Rtl));
  assert!(matches!(font.slant, FontSlant::Oblique { degrees } if degrees == 20.0));
  assert_eq!(font, FontDescription::of(&style, Direction::Rtl));
  assert_ne!(font, FontDescription::of(&style, Direction::Ltr));
  let italic = RunStyle {
    font_style: FontStyle::ITALIC,
    ..em()
  };
  assert!(matches!(
    FontDescription::of(&italic, Direction::Ltr).slant,
    FontSlant::Italic
  ));
}

#[test]
fn a_batch_asks_once_for_each_font_and_each_new_string() {
  let (host, asked) = counted();
  let measures = Measures::new(host);
  let small = measures.font(FontDescription::of(&em(), Direction::Ltr));
  let large = RunStyle {
    font_size: 20.0,
    ..em()
  };
  let large = measures.font(FontDescription::of(&large, Direction::Ltr));
  measures.prime(&mut vec![
    (&small, "ab"),
    (&large, "ab"),
    (&small, "c"),
    (&small, "ab"),
    (&small, ""),
  ]);
  assert_eq!((asked.get().calls, asked.get().strings), (2, 3));
  assert_eq!(measures.advance(&small, "ab"), 20.0);
  assert_eq!(measures.advance(&large, "ab"), 40.0);
  assert_eq!(measures.advance(&small, ""), 0.0);
  assert_eq!(asked.get().calls, 2);
  assert_eq!(measures.advance(&small, "abc"), 30.0);
  assert_eq!(asked.get().calls, 3);
}

#[test]
fn a_string_used_in_each_generation_is_measured_once() {
  let (host, asked) = counted();
  let measures = Measures::new(host);
  let font = measures.font(FontDescription::of(&em(), Direction::Ltr));
  for index in 0..10_000 {
    let _ = measures.advance(&font, "kept");
    let _ = measures.advance(&font, &index.to_string());
  }
  assert_eq!(asked.get().strings, 10_001);
  let _ = measures.advance(&font, "0");
  assert_eq!(asked.get().strings, 10_002);
}

#[test]
fn long_strings_fill_a_generation_by_their_bytes() {
  let (host, asked) = counted();
  let measures = Measures::new(host);
  let font = measures.font(FontDescription::of(&em(), Direction::Ltr));
  let line = |index: usize| format!("{index:0>1024}");
  for index in 0..256 {
    let _ = measures.advance(&font, &line(index));
  }
  let _ = measures.advance(&font, &line(0));
  assert_eq!(asked.get().strings, 256);
  let _ = measures.advance(&font, &line(256));
  let _ = measures.advance(&font, &line(1));
  assert_eq!(asked.get().strings, 258);
}

#[test]
fn a_font_nothing_refers_to_is_dropped() {
  let (host, asked) = counted();
  let measures = Measures::new(host);
  let sized = |size: u16| {
    let style = RunStyle {
      font_size: f32::from(size),
      ..em()
    };
    measures.font(FontDescription::of(&style, Direction::Ltr))
  };
  let held = sized(1);
  assert_eq!(measures.advance(&held, "a"), 1.0);
  for size in 2..500 {
    assert_eq!(measures.advance(&sized(size), "a"), f32::from(size));
  }
  assert_eq!(asked.get().calls, 499);
  assert_eq!(measures.advance(&held, "a"), 1.0);
  assert_eq!(measures.advance(&sized(2), "a"), 2.0);
  assert_eq!(asked.get().calls, 500);
}

#[test]
fn a_changed_family_is_asked_about_again_and_only_it() {
  let (host, asked) = counted();
  let measures = Measures::new(host);
  let other = RunStyle {
    font_family: family("Other"),
    ..em()
  };
  let ahem = measures.font(FontDescription::of(&em(), Direction::Ltr));
  let kept = measures.font(FontDescription::of(&other, Direction::Ltr));
  for font in [&ahem, &kept] {
    let _ = (measures.advance(font, "a"), measures.metrics(font));
  }
  let before = asked.get();
  measures.forget_fonts(&["AHEM"]);
  for font in [&ahem, &kept] {
    let _ = (measures.advance(font, "a"), measures.metrics(font));
  }
  let after = asked.get();
  assert_eq!(after.strings - before.strings, 1);
  assert_eq!(after.metrics - before.metrics, 1);
}

#[test]
fn a_changed_font_moves_only_the_paragraph_that_names_it() {
  let other = RunStyle {
    font_family: family("Other"),
    ..em()
  };
  let laid = Laid::new(&[run(&other, "a")], Setting::default());
  let named = |families: &[&str]| {
    laid
      .paragraph
      .styles()
      .any(|style| names_any(&style.font_family, families))
  };
  assert!(named(&["ahem"]), "the strut is part of the paragraph");
  assert!(named(&["Third", "other"]));
  assert!(!named(&["Third"]));
}

fn strings_asked(text: &str, setting: Setting) -> (usize, usize, usize) {
  let (host, asked) = counted();
  let style = em();
  let laid = Laid::with(host, &[run(&style, text)], &[], setting);
  (
    laid.lines.lines.len(),
    asked.get().calls,
    asked.get().strings,
  )
}

#[test]
fn a_paragraph_on_one_line_takes_one_call_and_one_string() {
  assert_eq!(
    strings_asked("one two three", Setting::default()),
    (1, 1, 1)
  );
  assert_eq!(strings_asked("one", at(200.0)), (1, 1, 1));
  assert_eq!(strings_asked("one two three", at(200.0)), (1, 1, 1));
}

#[test]
fn a_paragraph_is_measured_whole_only_when_it_may_be_one_line() {
  assert_eq!(strings_asked("one two three", at(30.0)), (3, 2, 6));
  assert_eq!(strings_asked("one two three", at(70.0)), (2, 4, 7));
  assert_eq!(strings_asked("one two three", at(120.0)), (2, 4, 7));
}

#[test]
fn a_long_paragraph_is_never_asked_for_as_one_string() {
  let (host, asked) = counted();
  let style = em();
  let laid = Laid::with(host, &[run(&style, PROSE)], &[], at(320.0));
  assert!(laid.lines.lines.len() > 1);
  assert!(asked.get().longest <= 33, "{:?}", asked.get());
}

#[derive(Debug)]
struct Listed(Rc<RefCell<Vec<usize>>>);

impl TextMeasurer for Listed {
  fn advances(&self, font: &FontDescription, strings: &[&str], advances: &mut [f32]) {
    self
      .0
      .borrow_mut()
      .extend(strings.iter().map(|string| string.len()));
    EmSquares.advances(font, strings, advances);
  }

  fn metrics(&self, font: &FontDescription) -> FontMetrics {
    EmSquares.metrics(font)
  }
}

#[test]
fn what_is_asked_for_a_line_of_a_long_word_does_not_grow_with_the_word() {
  const ON_A_LINE: usize = 70;
  const LONGEST_TRIED: usize = ON_A_LINE + ON_A_LINE / 4;
  const TRIED_ON_THE_FIRST_LINE: usize = [16, 20, 28, 44, 76].len();
  const TRIED_ON_A_LATER_LINE: usize = [ON_A_LINE, LONGEST_TRIED].len();
  const HALVINGS: usize = 5;

  let style = em();
  let anywhere = BreakStyle {
    overflow_wrap: OverflowWrap::Anywhere,
    ..BreakStyle::default()
  };
  for length in [1000, 8000] {
    let word = word_of("abcdefghijklmnopqrstuvwxyz", length);
    let asked = Rc::new(RefCell::new(Vec::new()));
    let host = Box::new(Listed(Rc::clone(&asked)));
    let item = run_with(&style, &word, WhiteSpaceCollapse::Collapse, anywhere);
    let laid = Laid::with(host, &[item], &[], at(705.0));
    let lines = laid.lines.lines.len();
    assert_eq!(lines, length.div_ceil(ON_A_LINE));

    let (whole, parts): (Vec<usize>, Vec<usize>) =
      asked.take().into_iter().partition(|&bytes| bytes == length);
    assert_eq!(whole.len(), 1);
    assert!(parts.iter().all(|&bytes| bytes <= LONGEST_TRIED));
    let most =
      TRIED_ON_THE_FIRST_LINE + HALVINGS + (TRIED_ON_A_LATER_LINE + HALVINGS) * (lines - 1);
    let most = most * LONGEST_TRIED;
    let bytes: usize = parts.iter().sum();
    assert!(bytes <= most, "{bytes} of at most {most}");
  }
}

#[test]
fn what_is_asked_for_a_long_word_in_many_runs_is_in_proportion_to_its_length() {
  const ON_A_LINE: usize = 70;
  const LONGEST_TRIED: usize = ON_A_LINE + ON_A_LINE / 4;
  const TRIED_ON_THE_FIRST_LINE: usize = [16, 20, 28, 44, 76].len();
  const TRIED_ON_A_LATER_LINE: usize = [ON_A_LINE, LONGEST_TRIED].len();
  const HALVINGS: usize = 5;

  let style = em();
  let anywhere = BreakStyle {
    overflow_wrap: OverflowWrap::Anywhere,
    ..BreakStyle::default()
  };
  for in_a_run in [1, 7] {
    for length in [1000, 8000] {
      let word = word_of("abcdefghijklmnopqrstuvwxyz", length);
      let asked = Rc::new(RefCell::new(Vec::new()));
      let host = Box::new(Listed(Rc::clone(&asked)));
      let items: Vec<_> = (0..length)
        .step_by(in_a_run)
        .map(|start| {
          let end = length.min(start + in_a_run);
          run_with(
            &style,
            &word[start..end],
            WhiteSpaceCollapse::Collapse,
            anywhere,
          )
        })
        .collect();
      let laid = Laid::with(host, &items, &[], at(705.0));
      let whole = [run_with(
        &style,
        &word,
        WhiteSpaceCollapse::Collapse,
        anywhere,
      )];
      assert_eq!(laid.texts(), Laid::new(&whole, at(705.0)).texts());

      let (whole, parts): (Vec<usize>, Vec<usize>) =
        asked.take().into_iter().partition(|&bytes| bytes == length);
      assert_eq!(whole.len(), 1, "{in_a_run} in a run");
      assert!(parts.iter().all(|&bytes| bytes <= LONGEST_TRIED));

      let lines = length.div_ceil(ON_A_LINE);
      let words_added_up = 3 * length;
      let tried =
        TRIED_ON_THE_FIRST_LINE + HALVINGS + (TRIED_ON_A_LATER_LINE + HALVINGS) * (lines - 1);
      let runs_on_a_line = ON_A_LINE.div_ceil(in_a_run) + 1;
      let rest_of_a_run = in_a_run;
      let most = words_added_up
        + tried * LONGEST_TRIED
        + lines * (runs_on_a_line * ON_A_LINE + rest_of_a_run);
      let bytes: usize = parts.iter().sum();
      assert!(bytes <= most, "{bytes} of at most {most}");
    }
  }
}

fn asked_in_runs(text: &str, breaking: BreakStyle, cuts: &[usize]) -> (Vec<String>, usize) {
  let (host, asked) = counted();
  let style = em();
  let mut start = 0;
  let items: Vec<_> = cuts
    .iter()
    .copied()
    .chain([text.len()])
    .map(|end| {
      let piece = &text[core::mem::replace(&mut start, end)..end];
      run_with(&style, piece, WhiteSpaceCollapse::Collapse, breaking)
    })
    .collect();
  let laid = Laid::with(host, &items, &[], at(705.0));
  let lines = laid.texts().into_iter().map(str::to_owned).collect();
  (lines, asked.get().calls)
}

#[test]
fn the_calls_for_a_word_do_not_grow_with_its_runs() {
  const FOR_THE_PARTS_OF_THE_WORD: usize = 1;
  let anywhere = BreakStyle {
    overflow_wrap: OverflowWrap::Anywhere,
    ..BreakStyle::default()
  };
  let word = word_of("abcdefghijklmnopqrstuvwxyz", 300);
  let (lines, whole) = asked_in_runs(&word, anywhere, &[]);
  assert_eq!(lines.len(), 5);
  for runs in [3, 12] {
    let cuts: Vec<usize> = (1..runs).map(|run| run * word.len() / runs).collect();
    let (cut_lines, calls) = asked_in_runs(&word, anywhere, &cuts);
    assert_eq!(cut_lines, lines);
    let for_the_rest_of_a_run = lines.len();
    let most = whole + FOR_THE_PARTS_OF_THE_WORD + for_the_rest_of_a_run;
    assert!(calls <= most, "{runs} runs: {calls} of at most {most}");
  }
}

#[test]
fn words_that_are_each_in_three_runs_take_the_calls_of_whole_words() {
  let mut cuts = Vec::new();
  let mut start = 0;
  for word in PROSE.split(' ') {
    if word.len() >= 3 {
      cuts.extend([start + 1, start + 2]);
    }
    start += word.len() + 1;
  }
  let (lines, whole) = asked_in_runs(PROSE, BreakStyle::default(), &[]);
  let (cut_lines, calls) = asked_in_runs(PROSE, BreakStyle::default(), &cuts);
  assert_eq!(cut_lines, lines);
  assert_eq!(calls, whole);
}

#[test]
fn whether_the_whole_is_tried_first_changes_only_the_calls() {
  let laid_in_ems = |text: &str, ems: f32, width: f32| {
    let (host, set) = Arriving::new("Arriving");
    set.set(ems);
    let (host, asked) = Counted::new(host);
    let style = RunStyle {
      font_family: family("Arriving"),
      ..em()
    };
    let items = [run(&style, text)];
    let laid = Laid::with(Box::new(host), &items, &[], at(width * ems));
    let lines: Vec<String> = laid.texts().into_iter().map(str::to_owned).collect();
    (lines, asked.get().calls)
  };
  for text in ["one two three", &PROSE[..80], "aaaaaaaaaaaaaaaaaaaa b"] {
    let mut fewer = 0;
    for characters in 0_u8..100 {
      let width = f32::from(characters) * 10.0 + 5.0;
      let (tried, calls) = laid_in_ems(text, 1.0, width);
      let (not_tried, others) = laid_in_ems(text, 0.125, width);
      assert_eq!(tried, not_tried, "{text:?} at {characters} characters");
      fewer += usize::from(calls < others);
    }
    assert!(fewer > 0, "{text:?}");
  }
}

#[test]
fn breaking_again_at_the_same_width_asks_nothing() {
  let (host, asked) = counted();
  let style = em();
  let items = [run(&style, "one two three four five six seven")];
  let mut laid = Laid::with(host, &items, &[], at(90.0));
  let first = asked.get();
  laid.again(140.0);
  let second = asked.get();
  assert!(second.strings > first.strings);
  laid.again(90.0);
  laid.again(140.0);
  assert_eq!(asked.get(), second);
}

const PROSE: &str = "The committee met on the first floor of the old library, where the windows \
  look over the river and the noise of the street does not reach. Nobody had expected the \
  meeting to last beyond noon, but the plan for the new bridge had been changed twice since \
  the spring, and every change had to be read aloud, discussed and voted on before the next \
  one could be opened.";

#[test]
fn a_long_paragraph_takes_a_few_calls_at_each_width() {
  let (host, asked) = Counted::new(Kerned {
    before: 'e',
    after: 'o',
    ems: -0.05,
  });
  let style = em();
  let mut laid = Laid::with(Box::new(host), &[run(&style, PROSE)], &[], at(320.0));
  let mut asked_at = vec![(
    laid.lines.lines.len(),
    asked.get().calls,
    asked.get().strings,
  )];
  for width in [240.0, 480.0] {
    let before = asked.get();
    laid.again(width);
    let after = asked.get();
    asked_at.push((
      laid.lines.lines.len(),
      after.calls - before.calls,
      after.strings - before.strings,
    ));
  }
  assert_eq!(asked_at, [(6, 4, 64), (8, 3, 15), (4, 2, 7)]);
}
