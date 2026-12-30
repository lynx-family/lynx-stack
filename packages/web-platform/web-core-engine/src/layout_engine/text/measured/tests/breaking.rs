// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Which content goes on which line.

use super::super::breaker::FIT_SLACK;
use super::super::font::FontDescription;
use super::super::samples::Kerned;
use super::*;
use crate::layout_engine::text::paragraph::{OverflowWrap, TextWrap, WordBreak};

const WIDER: Kerned = Kerned {
  before: 'A',
  after: 'V',
  ems: 0.4,
};

fn breaking(word_break: WordBreak, overflow_wrap: OverflowWrap) -> BreakStyle {
  BreakStyle {
    word_break,
    overflow_wrap,
    text_wrap: TextWrap::Wrap,
  }
}

#[test]
fn a_line_whose_words_add_up_to_less_than_the_width_gives_a_word_back() {
  let style = em();
  let laid = Laid::with(Box::new(WIDER), &[run(&style, "aaA Vbb cc")], &[], at(34.0));
  assert_eq!(laid.texts(), ["aaA ", "Vbb cc"]);
  assert_eq!(laid.runs(0), [("aaA ", 0.0, 17.5)]);
  assert_eq!(laid.lines.lines[0].hanging, 2.5);
}

#[test]
fn a_line_whose_words_add_up_to_more_than_the_width_keeps_a_word_that_fits() {
  let style = em();
  let laid = Laid::with(
    Box::new(NARROWER),
    &[run(&style, "aaA Vbb cc")],
    &[],
    at(30.0),
  );
  assert_eq!(laid.texts(), ["aaA Vbb ", "cc"]);
  assert_eq!(laid.runs(0), [("aaA Vbb ", 0.0, 31.0)]);
}

#[test]
fn text_of_one_font_has_the_same_lines_in_one_run_and_in_several() {
  let style = em();
  let text = "aaA Vbb AVA VAV ccA V";
  for measurer in [WIDER, NARROWER] {
    let laid = |cuts: &[usize], setting| {
      let items = runs_cut_at(&style, text, cuts);
      Laid::with(Box::new(measurer), &items, &[], setting)
    };
    for cuts in [&[3][..], &[4], &[3, 9], &[2, 4, 10, 14]] {
      for width in 1_u8..120 {
        let whole = laid(&[], at(f32::from(width)));
        let cut = laid(cuts, at(f32::from(width)));
        assert_eq!(cut.texts(), whole.texts(), "{cuts:?} at {width}");
        assert_eq!(cut.positions(), whole.positions(), "{cuts:?} at {width}");
      }
      let widths = laid(cuts, Setting::default()).widths();
      assert_eq!(widths, laid(&[], Setting::default()).widths(), "{cuts:?}");
    }
  }
}

#[test]
fn a_paragraph_fits_in_its_own_maximum_width() {
  let style = em();
  for measurer in [WIDER, NARROWER] {
    let items = [run(&style, "aaA Vbb A Vcc")];
    let mut laid = Laid::with(Box::new(measurer), &items, &[], Setting::default());
    let widths = laid.widths();
    assert_eq!(widths.max, laid.lines.size.width);
    assert_eq!(widths.min, 15.0);
    laid.again(widths.max);
    assert_eq!(laid.lines.lines.len(), 1);
  }
}

#[test]
fn a_word_too_wide_for_the_line_overflows_or_breaks_between_graphemes() {
  let style = em();
  let text = "a bcde\u{301}fg h";
  let whole = Laid::new(&[run(&style, text)], at(25.0));
  assert_eq!(whole.texts(), ["a ", "bcde\u{301}fg ", "h"]);
  let broken = run_with(
    &style,
    text,
    WhiteSpaceCollapse::Collapse,
    breaking(WordBreak::Normal, OverflowWrap::BreakWord),
  );
  let laid = Laid::new(&[broken], at(25.0));
  assert_eq!(laid.texts()[..2], ["a ", "bc"]);
  assert!(laid.texts().iter().all(|line| !line.starts_with('\u{301}')));
}

#[test]
fn a_long_word_breaks_at_the_longest_beginning_that_fits() {
  let style = em();
  let text = "a".repeat(300);
  let item = run_with(
    &style,
    &text,
    WhiteSpaceCollapse::Collapse,
    breaking(WordBreak::Normal, OverflowWrap::Anywhere),
  );
  let laid = Laid::new(&[item], at(705.0));
  let lengths: Vec<usize> = laid.texts().iter().map(|line| line.len()).collect();
  assert_eq!(lengths, [70, 70, 70, 70, 20]);
  assert_eq!(laid.widths().min, 10.0);
  let mut laid = laid;
  laid.again(5.0);
  assert_eq!(laid.lines.lines.len(), 300);
}

fn anywhere<'src>(style: &'src RunStyle, text: &'src str) -> InlineFlowItem<'src> {
  run_with(
    style,
    text,
    WhiteSpaceCollapse::Collapse,
    breaking(WordBreak::Normal, OverflowWrap::Anywhere),
  )
}

fn longest_beginnings(measurer: Kerned, word: &str, width: f32) -> Vec<&str> {
  let answers = Measures::new(Box::new(measurer));
  let font = answers.font(FontDescription::of(&em(), Direction::Ltr));
  let mut lines = Vec::new();
  let mut rest = word;
  while !rest.is_empty() {
    let fitting = (1..=rest.len())
      .take_while(|&length| answers.advance(&font, &rest[..length]) <= width + FIT_SLACK)
      .last()
      .unwrap_or(1);
    let (line, left) = rest.split_at(fitting);
    lines.push(line);
    rest = left;
  }
  lines
}

#[test]
fn each_line_of_a_long_word_is_the_longest_beginning_of_what_is_left() {
  let style = em();
  for word in [
    word_of("aAVimw", 700),
    word_of("AV", 700),
    "i".repeat(700),
    format!("{}{}", "m".repeat(200), "i".repeat(500)),
    format!("{}{}", "i".repeat(500), "m".repeat(200)),
  ] {
    for measurer in [WIDER, NARROWER] {
      for width in [3.0, 21.0, 160.0, 333.0, 705.0] {
        let laid = Laid::with(
          Box::new(measurer),
          &[anywhere(&style, &word)],
          &[],
          at(width),
        );
        assert_eq!(
          laid.texts(),
          longest_beginnings(measurer, &word, width),
          "{measurer:?} at {width}"
        );
      }
    }
  }
}

#[test]
fn the_rest_of_a_word_fits_when_what_follows_it_takes_its_advance_back() {
  let style = em();
  let text = "a".repeat(24);
  let items = |end| {
    [
      open(&style, 0.0, end),
      anywhere(&style, &text),
      CLOSE,
      run(&style, " bb"),
    ]
  };
  let lengths = |end| {
    let laid = Laid::new(&items(end), at(100.0));
    laid
      .texts()
      .iter()
      .map(|line| line.trim_end().len())
      .collect::<Vec<_>>()
  };
  assert_eq!(lengths(-50.0), [10, 14, 2]);
  assert_eq!(lengths(0.0), [10, 10, 7]);
}

#[test]
fn an_edge_makes_no_opportunity_and_goes_with_its_content() {
  let style = em();
  let inside = [
    run(&style, "aa"),
    open(&style, 5.0, 5.0),
    run(&style, "bb"),
    CLOSE,
    run(&style, "cc"),
  ];
  assert_eq!(Laid::new(&inside, at(25.0)).texts(), ["aabbcc"]);

  let after_space = [
    run(&style, "aa "),
    open(&style, 5.0, 5.0),
    run(&style, "bb"),
    CLOSE,
    run(&style, " cc"),
  ];
  let laid = Laid::new(&after_space, at(30.0));
  assert_eq!(laid.texts(), ["aa ", "bb ", "cc"]);
  assert_eq!(laid.runs(1)[0], ("bb", 5.0, 20.0));
  assert_eq!(laid.lines.lines[1].advance, 40.0);
  assert_eq!(laid.lines.lines[1].hanging, 10.0);

  let laid = Laid::new(&after_space, at(29.0));
  assert_eq!(laid.texts(), ["aa ", "bb ", "cc"]);
  assert_eq!(Laid::new(&after_space, at(60.0)).texts()[0], "aa bb ");
  assert_eq!(Laid::new(&after_space, at(59.0)).texts()[0], "aa ");
}

#[test]
fn an_empty_box_goes_with_what_follows_it() {
  let style = em();
  let items = [
    run(&style, "aa "),
    open(&style, 5.0, 5.0),
    CLOSE,
    run(&style, "bb"),
  ];
  let laid = Laid::new(&items, at(35.0));
  assert_eq!(laid.texts(), ["aa ", "bb"]);
  assert_eq!(laid.runs(1), [("bb", 10.0, 20.0)]);
}

#[test]
fn an_atomic_box_breaks_on_both_sides() {
  let style = em();
  let items = [
    run(&style, "aa"),
    atom(VerticalAlign::Baseline),
    run(&style, "bb"),
  ];
  let sizes = [(Size::new(15.0, 10.0), None)];
  let laid = Laid::with(Box::new(EmSquares), &items, &sizes, at(20.0));
  assert_eq!(laid.texts(), ["aa", "\u{FFFC}", "bb"]);
  let laid = Laid::with(Box::new(EmSquares), &items, &sizes, at(35.0));
  assert_eq!(laid.texts(), ["aa\u{FFFC}", "bb"]);
}

#[test]
fn an_atomic_box_can_change_size_after_its_line_was_broken() {
  let style = em();
  let items = [run(&style, "aa"), atom(VerticalAlign::Baseline)];
  let sizes = [(Size::new(15.0, 10.0), None)];
  let mut laid = Laid::with(Box::new(EmSquares), &items, &sizes, at(35.0));
  assert_eq!(laid.lines.lines.len(), 1);
  assert_eq!(laid.widths().max, 35.0);
  laid.paragraph.set_atom_size(0, Size::new(30.0, 10.0), None);
  laid.again(35.0);
  assert_eq!(laid.texts(), ["aa", "\u{FFFC}"]);
  assert_eq!((laid.widths().min, laid.widths().max), (30.0, 50.0));
}

#[test]
fn content_widths_count_the_indent_and_the_unbreakable_pieces() {
  let style = em();
  let widths = |text, indent| {
    let setting = Setting {
      indent,
      ..Setting::default()
    };
    let widths = Laid::new(&[run(&style, text)], setting).widths();
    (widths.min, widths.max)
  };
  assert_eq!(widths("aa bbb", 0.0), (30.0, 60.0));
  assert_eq!(widths("aa bbb", 20.0), (40.0, 80.0));
  assert_eq!(widths("aaaa", -10.0), (40.0, 40.0));
  assert_eq!(widths("", 10.0), (0.0, 0.0));
}

#[test]
fn the_line_limit_stops_the_lines_and_says_so() {
  let style = em();
  let items = [run(&style, "aa bb cc")];
  let limited = Setting {
    max_lines: Some(2),
    ..at(25.0)
  };
  let laid = Laid::new(&items, limited);
  assert_eq!(laid.texts(), ["aa ", "bb "]);
  assert!(!laid.lines.complete);
  assert!(Laid::new(&items, at(25.0)).lines.complete);
}

#[test]
fn a_final_forced_break_opens_a_line_only_where_the_content_says_so() {
  let laid = Laid::verbatim("a\n", BreakStyle::default(), at(50.0));
  assert_eq!(
    laid.lines.lines.len(),
    1 + usize::from(laid.block.map.final_empty_line())
  );
  assert!(laid.block.map.final_empty_line());
}

#[test]
fn han_and_kana_break_between_characters_and_the_strict_rules_hold() {
  let style = em();
  let text = "\u{6587}\u{5b57}\u{3002}\u{30ab}\u{30fc}\u{30c9}";
  let laid = Laid::new(&[run(&style, text)], at(20.0));
  assert_eq!(
    laid.texts(),
    [
      "\u{6587}",
      "\u{5b57}\u{3002}",
      "\u{30ab}\u{30fc}",
      "\u{30c9}"
    ]
  );
}

#[test]
fn arabic_breaks_only_at_spaces_and_a_line_of_it_is_one_run() {
  let (first, second) = ("مرحبا", "بالعالم");
  let text = format!("{first} {second}");
  let laid = Laid::verbatim(&text, BreakStyle::default(), at(70.0));
  assert_eq!(laid.widths().min, 70.0);
  let lines: Vec<_> = (0..laid.lines.lines.len())
    .map(|line| laid.runs(line).iter().map(|run| run.0.trim_end()).collect())
    .collect::<Vec<Vec<_>>>();
  assert_eq!(lines, [[first], [second]]);
}

fn boxed<'src>(
  style: &'src RunStyle,
  content: &[InlineFlowItem<'src>],
) -> Vec<InlineFlowItem<'src>> {
  let mut items = vec![open(style, 0.0, 0.0)];
  items.extend_from_slice(content);
  items.push(CLOSE);
  items
}

#[test]
fn a_box_that_does_not_wrap_keeps_together_what_is_inside_it() {
  const KEPT: BreakStyle = BreakStyle {
    word_break: WordBreak::Normal,
    text_wrap: TextWrap::NoWrap,
    overflow_wrap: OverflowWrap::Normal,
  };
  const ANYWHERE: BreakStyle = BreakStyle {
    overflow_wrap: OverflowWrap::Anywhere,
    ..KEPT
  };
  let style = em();
  let text_in = |text, breaking| run_with(&style, text, WhiteSpaceCollapse::Collapse, breaking);
  let kept = |text| boxed(&style, &[text_in(text, KEPT)]);
  let plain = |text| vec![run(&style, text)];
  let object = || vec![atom(VerticalAlign::Baseline)];
  let kept_atom = InlineFlowItem::Atom(InlineAtom {
    vertical_align: VerticalAlign::Baseline,
    text_wrap: TextWrap::NoWrap,
  });
  let rows = [
    ("A", vec![kept("bbb "), object()], 1, 45.0),
    (
      "A2",
      vec![boxed(&style, &[text_in("bbb ", ANYWHERE)]), object()],
      1,
      45.0,
    ),
    ("A3", vec![kept("bbb"), object()], 2, 30.0),
    ("A4", vec![kept("bbb"), plain(" "), object()], 2, 30.0),
    ("B", vec![object(), kept(" ccc")], 2, 40.0),
    ("B2", vec![object(), kept("ccc")], 2, 30.0),
    ("B3", vec![object(), plain(" "), kept("ccc")], 2, 30.0),
    (
      "C",
      vec![boxed(&style, &[text_in("bbb ", KEPT), kept_atom])],
      1,
      45.0,
    ),
    (
      "C2",
      vec![boxed(
        &style,
        &[text_in("bbb", KEPT), kept_atom, text_in("ccc", KEPT)],
      )],
      1,
      65.0,
    ),
    ("D", vec![plain("bbb "), object()], 2, 30.0),
    ("E", vec![kept("bbb "), plain("ccc")], 1, 70.0),
    ("F", vec![plain("bbb"), kept(" ccc")], 1, 70.0),
  ];
  for (name, items, lines, narrowest) in rows {
    let laid = Laid::with(
      Box::new(EmSquares),
      &items.concat(),
      &[(Size::new(5.0, 5.0), None)],
      at(0.0),
    );
    let found = (laid.lines.lines.len(), laid.widths().min);
    assert_eq!(found, (lines, narrowest), "row {name}");
  }
}
