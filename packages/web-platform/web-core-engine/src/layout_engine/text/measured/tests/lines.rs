// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Line boxes, and where the items of a line are.

use super::super::breaker::BreakReason;
use super::super::font::FontMetrics;
use super::super::stretch::advance_between;
use super::super::vertical::Extent;
use super::*;
use crate::layout_engine::text::paragraph::{OverflowWrap, TextWrap};

fn aligned(align: TextAlign, width: f32) -> Setting {
  Setting { align, ..at(width) }
}

#[test]
fn normal_line_height_is_the_ascent_and_the_descent() {
  let style = em();
  let laid = Laid::new(&[run(&style, "aa bb")], at(25.0));
  assert_eq!(laid.line_boxes(), [(0.0, 10.0, 8.0), (10.0, 10.0, 18.0)]);
  assert_eq!(laid.lines.size, Size::new(20.0, 20.0));
  let metrics = laid.lines.metrics();
  assert_eq!(
    (metrics.first_baseline, metrics.last_baseline),
    (Some(8.0), Some(18.0))
  );
}

#[test]
fn the_half_of_the_leading_above_the_text_is_rounded_down() {
  let spaced = |line_height| {
    let style = RunStyle {
      line_height,
      ..em()
    };
    let laid = Laid::new(&[run(&style, "a")], Setting::default());
    let [(top, height, baseline)] = laid.line_boxes()[..] else {
      panic!("one line")
    };
    assert_eq!(top, 0.0);
    (height, baseline)
  };
  assert_eq!(spaced(LineHeight::Px(15.0)), (15.0, 10.0));
  assert_eq!(spaced(LineHeight::Px(20.0)), (20.0, 13.0));
  assert_eq!(spaced(LineHeight::Number(1.7)), (17.0, 11.0));
  let small = RunStyle {
    line_height: LineHeight::Px(7.0),
    ..em()
  };
  let metrics = FontMetrics {
    ascent: 8.0,
    descent: 2.0,
    x_height: 5.0,
  };
  let extent = Extent::of(&small, metrics);
  assert_eq!((extent.above, extent.below), (6.0, 1.0));
}

#[test]
fn a_larger_run_makes_its_own_line_taller() {
  let style = em();
  let large = RunStyle {
    font_size: 20.0,
    ..em()
  };
  let laid = Laid::new(&[run(&style, "aa "), run(&large, "b")], at(25.0));
  assert_eq!(laid.line_boxes(), [(0.0, 10.0, 8.0), (10.0, 20.0, 26.0)]);
}

#[test]
fn an_atomic_box_is_aligned_against_the_line() {
  let style = em();
  let place = |align, size: (f32, f32), baseline| {
    let items = [run(&style, "a"), atom(align)];
    let sizes = [(Size::new(size.0, size.1), baseline)];
    let laid = Laid::with(Box::new(EmSquares), &items, &sizes, Setting::default());
    let top = laid
      .lines
      .items(0)
      .iter()
      .find_map(|item| match item.kind {
        ItemKind::Atom { top, .. } => Some(top),
        _ => None,
      })
      .unwrap();
    let geometry = laid.lines.lines[0].geometry;
    (top, geometry.height, geometry.baseline)
  };
  let size = (20.0, 20.0);
  assert_eq!(
    place(VerticalAlign::Baseline, size, None),
    (0.0, 22.0, 20.0)
  );
  assert_eq!(
    place(VerticalAlign::Baseline, size, Some(12.0)),
    (0.0, 20.0, 12.0)
  );
  assert_eq!(place(VerticalAlign::Top, size, None), (0.0, 20.0, 8.0));
  assert_eq!(place(VerticalAlign::Bottom, size, None), (0.0, 20.0, 18.0));
  assert_eq!(place(VerticalAlign::TextTop, size, None), (0.0, 20.0, 8.0));
  assert_eq!(
    place(VerticalAlign::TextBottom, size, None),
    (0.0, 20.0, 18.0)
  );
  assert_eq!(
    place(VerticalAlign::Length(5.0), size, None),
    (0.0, 27.0, 25.0)
  );
  assert_eq!(
    place(VerticalAlign::Percent(-0.5), (20.0, 5.0), None),
    (8.0, 13.0, 8.0)
  );
}

#[test]
fn a_hanging_space_is_left_out_of_alignment() {
  let style = em();
  let items = [run(&style, "aa bb")];
  let centred = Laid::new(&items, aligned(TextAlign::Center, 30.0));
  assert_eq!(centred.runs(0), [("aa ", 5.0, 30.0)]);
  assert_eq!(centred.lines.lines[0].hanging, 10.0);
  let end = Laid::new(&items, aligned(TextAlign::End, 30.0));
  assert_eq!(end.runs(0), [("aa ", 10.0, 30.0)]);
}

#[test]
fn preserved_space_at_the_end_hangs_only_as_far_as_it_overflows() {
  let style = em();
  let items = [run_with(
    &style,
    "aa  ",
    WhiteSpaceCollapse::Preserve,
    BreakStyle::default(),
  )];
  let hanging = |setting| Laid::new(&items, setting).lines.lines[0].hanging;
  assert_eq!(hanging(at(100.0)), 0.0);
  assert_eq!(hanging(at(35.0)), 5.0);
  assert_eq!(hanging(at(10.0)), 20.0);
  assert_eq!(hanging(Setting::default()), 0.0);
}

#[test]
fn justification_widens_the_spaces_of_every_line_but_the_last() {
  let style = em();
  let laid = Laid::new(
    &[run(&style, "a b c dd ee")],
    aligned(TextAlign::Justify, 62.0),
  );
  assert_eq!(laid.texts(), ["a b c ", "dd ee"]);
  assert_eq!(laid.runs(0), [("a b c ", 0.0, 72.0)]);
  assert_eq!(laid.runs(1), [("dd ee", 0.0, 50.0)]);
  let item = &laid.lines.items(0)[0];
  let x = |byte| laid.view().x_at(0, item, byte);
  assert_eq!((x(1), x(2), x(4), x(5)), (10.0, 26.0, 52.0, 62.0));
}

#[test]
fn justification_widens_the_spaces_of_all_the_runs_of_a_line() {
  let style = em();
  let laid = |cuts: &[usize]| {
    Laid::with(
      Box::new(NARROWER),
      &runs_cut_at(&style, "A V b ccccc", cuts),
      &[],
      aligned(TextAlign::Justify, 30.0),
    )
  };
  let whole = laid(&[]);
  assert_eq!(whole.texts(), ["A V b ", "ccccc"]);
  assert_eq!(whole.lines.lines[0].word_gap, 7.0);
  for cuts in [&[1][..], &[2], &[1, 3]] {
    let cut = laid(cuts);
    assert_eq!(cut.lines.lines[0].word_gap, 7.0, "{cuts:?}");
    assert_eq!(cut.positions(), whole.positions(), "{cuts:?}");
  }
}

#[test]
fn alignment_changes_without_breaking_again() {
  let style = em();
  let mut laid = Laid::new(&[run(&style, "aa bb")], at(30.0));
  laid.lines.align(
    &laid.paragraph,
    Some(30.0),
    TextAlign::Right,
    Direction::Ltr,
  );
  assert_eq!(laid.runs(0), [("aa ", 10.0, 30.0)]);
  laid.lines.align(
    &laid.paragraph,
    Some(30.0),
    TextAlign::Start,
    Direction::Ltr,
  );
  assert_eq!(laid.runs(0), [("aa ", 0.0, 30.0)]);
}

#[test]
fn an_overflowing_line_keeps_its_start_edge() {
  let style = em();
  let left = Laid::new(&[run(&style, "aaaa")], aligned(TextAlign::Center, 20.0));
  assert_eq!(left.runs(0), [("aaaa", 0.0, 40.0)]);
  let right = Laid::new(
    &[run(&style, "\u{5d0}\u{5d0}\u{5d0}\u{5d0}")],
    Setting {
      direction: Direction::Rtl,
      ..at(20.0)
    },
  );
  assert_eq!(right.runs(0)[0].1, -20.0);
}

#[test]
fn a_tab_reaches_the_next_stop() {
  let style = em();
  let preserved = |text| {
    run_with(
      &style,
      text,
      WhiteSpaceCollapse::Preserve,
      BreakStyle::default(),
    )
  };
  let laid = Laid::new(&[preserved("a\tb")], Setting::default());
  assert_eq!(laid.runs(0), [("a", 0.0, 10.0), ("b", 80.0, 10.0)]);
  let near = Laid::new(&[preserved("aaaaaaaa\tb")], Setting::default());
  assert_eq!(near.runs(0)[1].1, 160.0);
  let native = Laid::verbatim("a\tbb\tc", BreakStyle::default(), Setting::default());
  assert_eq!(
    native.runs(0),
    [("a", 0.0, 10.0), ("bb", 20.0, 20.0), ("c", 60.0, 10.0)]
  );
}

#[test]
fn right_to_left_lines_start_on_the_right() {
  let style = em();
  let rtl = Setting {
    direction: Direction::Rtl,
    ..at(30.0)
  };
  let laid = Laid::new(&[run(&style, "aa bb")], rtl);
  assert_eq!(laid.runs(0), [(" ", 0.0, 10.0), ("aa", 10.0, 20.0)]);
  assert_eq!(laid.lines.lines[0].hanging, 10.0);
  let laid = Laid::new(
    &[run(&style, "\u{5d0}\u{5d0} \u{5d1}\u{5d1}")],
    Setting { indent: 5.0, ..rtl },
  );
  assert_eq!(laid.runs(0), [("\u{5d0}\u{5d0} ", -5.0, 30.0)]);
}

#[test]
fn a_mixed_line_is_reordered_by_direction() {
  let style = em();
  let laid = Laid::new(
    &[run(&style, "ab \u{5d0}\u{5d1} 12 cd")],
    Setting::default(),
  );
  assert_eq!(
    laid.runs(0),
    [
      ("ab ", 0.0, 30.0),
      ("12", 30.0, 20.0),
      ("\u{5d0}\u{5d1} ", 50.0, 30.0),
      (" cd", 80.0, 30.0)
    ]
  );
}

#[test]
fn an_edge_takes_the_side_its_content_starts_on() {
  let style = em();
  let items = [
    run(&style, "a"),
    open(&style, 5.0, 3.0),
    run(&style, "\u{5d0}"),
    CLOSE,
    run(&style, "b"),
  ];
  let laid = Laid::new(&items, Setting::default());
  assert_eq!(
    laid.runs(0),
    [("a", 0.0, 10.0), ("\u{5d0}", 13.0, 10.0), ("b", 28.0, 10.0)]
  );
}

#[test]
fn an_edge_beside_an_atomic_box_takes_the_side_of_its_own_direction() {
  let style = em();
  let x = |direction| {
    let items = [
      open_in(&style, direction, 5.0, 3.0),
      atom(VerticalAlign::Baseline),
      CLOSE,
    ];
    let sizes = [(Size::new(20.0, 10.0), None)];
    let laid = Laid::with(Box::new(EmSquares), &items, &sizes, Setting::default());
    laid
      .lines
      .items(0)
      .iter()
      .find(|item| matches!(item.kind, ItemKind::Atom { .. }))
      .unwrap()
      .x
  };
  assert_eq!((x(Direction::Ltr), x(Direction::Rtl)), (5.0, 3.0));
}

#[test]
fn a_run_ends_where_the_style_changes() {
  let style = em();
  let bold = RunStyle {
    letter_spacing: 1.0,
    ..em()
  };
  let kept = BreakStyle {
    text_wrap: TextWrap::NoWrap,
    ..BreakStyle::default()
  };
  let items = [
    run(&style, "aa"),
    run_with(&bold, "bb", WhiteSpaceCollapse::Collapse, kept),
  ];
  let laid = Laid::new(&items, Setting::default());
  assert_eq!(laid.runs(0), [("aa", 0.0, 20.0), ("bb", 20.0, 22.0)]);
  let styles: Vec<_> = laid
    .lines
    .items(0)
    .iter()
    .map(|item| match item.kind {
      ItemKind::Text { style } => laid.paragraph.content().styles[style as usize].source,
      _ => panic!("a run: {item:?}"),
    })
    .collect();
  assert_eq!(styles, [0, 1]);
}

#[test]
fn text_measured_as_one_string_is_still_an_item_for_each_run() {
  let style = em();
  let laid = Laid::with(
    Box::new(NARROWER),
    &[run(&style, "aA"), run(&style, "V"), run(&style, "b")],
    &[],
    Setting::default(),
  );
  assert_eq!(
    laid.runs(0),
    [("aA", 0.0, 10.0), ("V", 10.0, 1.0), ("b", 11.0, 5.0)]
  );
  let items = laid.lines.items(0);
  let styles: Vec<_> = items.iter().map(|item| item.kind).collect();
  assert_eq!(
    styles,
    [0, 1, 2].map(|style| ItemKind::Text { style }),
    "each item names its own run"
  );
  let total: f32 = items.iter().map(|item| item.advance).sum();
  assert_eq!(total, laid.lines.lines[0].advance);
  assert_eq!(total, 16.0);
}

#[test]
fn a_soft_line_that_no_white_space_ends_hangs_by_exactly_nothing() {
  let style = RunStyle {
    font_size: 1.1,
    ..em()
  };
  let anywhere = BreakStyle {
    overflow_wrap: OverflowWrap::Anywhere,
    ..BreakStyle::default()
  };
  let mut inexact = 0;
  for (text, white_space, breaking) in [
    (
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      WhiteSpaceCollapse::Collapse,
      anywhere,
    ),
    (
      "aaa-aaaaaa-aaaaaaaa-aaaaaa-aaaaa",
      WhiteSpaceCollapse::Collapse,
      BreakStyle::default(),
    ),
    (
      "aa aaaaa  aaaaaaaa aaaaaa aaaaaa",
      WhiteSpaceCollapse::BreakSpaces,
      BreakStyle::default(),
    ),
  ] {
    for cuts in [&[1][..], &[2], &[1, 5], &[2, 9], &[12, 17]] {
      let mut start = 0;
      let items: Vec<_> = cuts
        .iter()
        .copied()
        .chain([text.len()])
        .map(|end| {
          let piece = &text[core::mem::replace(&mut start, end)..end];
          run_with(&style, piece, white_space, breaking)
        })
        .collect();
      for width in 10_u8..30 {
        let laid = Laid::new(&items, at(f32::from(width)));
        for line in &laid.lines.lines {
          if line.reason != BreakReason::Soft {
            continue;
          }
          let whole = advance_between(&laid.paragraph, &laid.measures, line.start, line.end, 0.0);
          inexact += usize::from(line.advance != whole);
          assert_eq!(line.hanging, 0.0, "{text:?} {cuts:?} at {width}");
        }
      }
    }
  }
  assert!(inexact > 0, "a sum of parts differs from the whole");
}
