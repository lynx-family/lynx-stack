// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Positions, ranges and truncation points in laid-out lines.

use super::super::caret::{Affinity, Caret};
use super::super::query::NaturalLine;
use super::*;
use crate::layout_engine::geometry::{Point, Rect};

fn ranges(lines: &[NaturalLine]) -> Vec<core::ops::Range<u32>> {
  lines
    .iter()
    .map(|line| line.start_unit..line.end_unit)
    .collect()
}

fn try_boxes(laid: &Laid, start: u32, end: u32) -> Option<Vec<Rect<f32>>> {
  let lines = laid.view().source_lines(&laid.block);
  let reported = lines
    .iter()
    .zip(&laid.lines.lines)
    .map(|(line, laid_out)| (line.units(), laid_out.geometry));
  laid
    .view()
    .range_boxes(&laid.block, reported, laid.content_end(), start, end)
}

fn boxes(laid: &Laid, start: u32, end: u32) -> Vec<Rect<f32>> {
  try_boxes(laid, start, end).unwrap()
}

fn rect(x: f32, y: f32, width: f32, height: f32) -> Rect<f32> {
  Rect::new(Point::new(x, y), Size::new(width, height))
}

#[test]
fn a_position_in_a_run_is_the_measured_width_of_the_text_before_it() {
  let style = em();
  let laid = Laid::with(
    Box::new(NARROWER),
    &[run(&style, "aA Vb")],
    &[],
    Setting::default(),
  );
  let item = &laid.lines.items(0)[0];
  let x = |byte| laid.view().x_at(0, item, byte);
  assert_eq!(
    (x(0), x(1), x(2), x(3), x(4), x(5)),
    (0.0, 5.0, 10.0, 12.5, 13.5, 18.5)
  );
  assert_eq!(item.advance, 18.5);
  assert_eq!(boxes(&laid, 3, 4), [rect(12.5, 0.0, 1.0, 10.0)]);
  assert_eq!(boxes(&laid, 1, 5), [rect(5.0, 0.0, 13.5, 10.0)]);
}

#[test]
fn text_of_one_font_has_the_same_positions_in_one_run_and_in_several() {
  let style = em();
  let taller = RunStyle {
    line_height: LineHeight::Px(30.0),
    ..em()
  };
  let laid =
    |items: &[InlineFlowItem<'_>]| Laid::with(Box::new(NARROWER), items, &[], Setting::default());
  let text = "AV aA Vb";
  let whole = laid(&[run(&style, text)]);
  assert_eq!(whole.lines.size.width.round(), 27.0);
  for cuts in [&[1][..], &[5], &[6], &[1, 6], &[1, 5, 6]] {
    let cut = laid(&runs_cut_at(&style, text, cuts));
    assert_eq!(cut.lines.size, whole.lines.size, "{cuts:?}");
    assert_eq!(cut.positions(), whole.positions(), "{cuts:?}");
    assert_eq!(boxes(&cut, 0, 8), boxes(&whole, 0, 8), "{cuts:?}");
    for x in 0_u8..28 {
      let caret = |laid: &Laid| laid.view().caret_from_point(f32::from(x), 5.0).byte;
      assert_eq!(caret(&cut), caret(&whole), "{cuts:?} at {x}");
    }
  }
  let other_line_height = laid(&[run(&style, "A"), run(&taller, "V")]);
  assert_eq!(
    other_line_height.runs(0),
    [("A", 0.0, 5.0), ("V", 5.0, 1.0)]
  );
}

#[test]
fn right_to_left_text_of_one_font_has_the_same_positions_in_several_runs() {
  let style = em();
  let kerned = Kerned {
    before: '\u{5d0}',
    after: '\u{5d1}',
    ems: -0.4,
  };
  let laid = |cuts: &[usize]| {
    let items = runs_cut_at(&style, "\u{5d2}\u{5d0}\u{5d1}\u{5d2}", cuts);
    let setting = Setting {
      direction: Direction::Rtl,
      ..at(50.0)
    };
    Laid::with(Box::new(kerned), &items, &[], setting)
  };
  let whole = laid(&[]);
  let cut = laid(&[4]);
  assert_eq!(
    whole.runs(0),
    [("\u{5d2}\u{5d0}\u{5d1}\u{5d2}", 34.0, 16.0)]
  );
  assert_eq!(
    cut.runs(0),
    [
      ("\u{5d1}\u{5d2}", 34.0, 6.0),
      ("\u{5d2}\u{5d0}", 40.0, 10.0)
    ]
  );
  assert_eq!(cut.positions(), whole.positions());
}

#[test]
fn text_with_something_between_or_in_another_font_is_measured_apart() {
  let style = em();
  let large = RunStyle {
    font_size: 20.0,
    ..em()
  };
  let preserved = |text| {
    run_with(
      &style,
      text,
      WhiteSpaceCollapse::Preserve,
      BreakStyle::default(),
    )
  };
  let last_run = |measurer, items: &[InlineFlowItem<'_>]| {
    let laid = Laid::with(Box::new(measurer), items, &[], Setting::default());
    laid.runs(0).last().map(|run| run.2)
  };
  let (before, after) = (run(&style, "A"), run(&style, "V"));
  assert_eq!(last_run(NARROWER, &[before, after]), Some(1.0));
  for apart in [
    vec![before, open(&style, 5.0, 0.0), after, CLOSE],
    vec![before, atom(VerticalAlign::Baseline), after],
    vec![preserved("A\t"), after],
    vec![before, preserved("\tV")],
  ] {
    assert_eq!(last_run(NARROWER, &apart), Some(5.0));
  }
  assert_eq!(last_run(NARROWER, &[before, run(&large, "V")]), Some(10.0));
  let across_levels = Kerned {
    after: '\u{5d0}',
    ..NARROWER
  };
  assert_eq!(
    last_run(across_levels, &[before, run(&style, "\u{5d0}")]),
    Some(5.0)
  );
}

#[test]
fn a_position_in_a_right_to_left_run_is_counted_from_its_right_edge() {
  let style = em();
  let laid = Laid::new(
    &[run(&style, "a\u{5d0}\u{5d1}\u{5d2}b")],
    Setting::default(),
  );
  let item = &laid.lines.items(0)[1];
  assert!(item.is_rtl());
  assert_eq!(laid.view().x_at(0, item, 1), 40.0);
  assert_eq!(laid.view().x_at(0, item, 3), 30.0);
  assert_eq!(boxes(&laid, 1, 2), [rect(30.0, 0.0, 10.0, 10.0)]);
  assert_eq!(boxes(&laid, 0, 2), [rect(0.0, 0.0, 40.0, 10.0)]);
}

#[test]
fn a_range_has_a_box_on_each_of_its_lines() {
  let style = em();
  let laid = Laid::new(&[run(&style, "aaa bb  c")], at(35.0));
  assert_eq!(laid.texts(), ["aaa ", "bb ", "c"]);
  let lines = laid.view().source_lines(&laid.block);
  assert_eq!(ranges(&lines), [0..3, 4..6, 8..9]);
  assert_eq!(
    boxes(&laid, 1, 9),
    [
      rect(10.0, 0.0, 20.0, 10.0),
      rect(0.0, 10.0, 20.0, 10.0),
      rect(0.0, 20.0, 10.0, 10.0)
    ]
  );
  assert_eq!(boxes(&laid, 5, 5), [rect(0.0, 0.0, 0.0, 10.0)]);
  assert!(try_boxes(&laid, 2, 10).is_none());
}

#[test]
fn a_grapheme_is_not_divided() {
  let style = em();
  let laid = Laid::new(&[run(&style, "a\u{1F1FA}\u{1F1F8}b")], Setting::default());
  let whole = rect(10.0, 0.0, 20.0, 10.0);
  for start in 1..5 {
    assert_eq!(boxes(&laid, start, start + 1), [whole]);
  }
  let caret = laid.view().caret_from_point(14.0, 5.0);
  assert_eq!((caret.byte, caret.affinity), (1, Affinity::Downstream));
  let caret = laid.view().caret_from_point(24.0, 5.0);
  assert_eq!((caret.byte, caret.affinity), (9, Affinity::Upstream));
}

#[test]
fn a_static_position_is_where_the_next_content_starts() {
  let style = em();
  let items = [
    run(&style, "aa"),
    open(&style, 10.0, 5.0),
    run(&style, "bb"),
    CLOSE,
    run(&style, "c"),
  ];
  let laid = Laid::new(&items, Setting::default());
  let x = |byte, edges| laid.view().static_position(byte, edges).x;
  assert_eq!(
    (x(0, 0), x(2, 0), x(2, 1), x(4, 1), x(4, 2), x(5, 2)),
    (0.0, 20.0, 30.0, 50.0, 55.0, 65.0)
  );
  let wrapped = Laid::new(&[run(&style, "aa bbb")], at(35.0));
  let position = |byte| wrapped.view().static_position(byte, 0);
  assert_eq!(position(2), Point::new(20.0, 0.0));
  assert_eq!(position(3), Point::new(0.0, 10.0));
  assert_eq!(position(6), Point::new(30.0, 10.0));
  let rtl = Laid::new(
    &[run(&style, "\u{5d0}\u{5d0}")],
    Setting {
      direction: Direction::Rtl,
      ..at(100.0)
    },
  );
  assert_eq!(rtl.view().static_position(0, 0).x, 100.0);
  assert_eq!(rtl.view().static_position(4, 0).x, 80.0);
  let empty = Laid::new(&[], at(100.0));
  assert_eq!(empty.view().static_position(0, 0), Point::ZERO);
}

#[test]
fn a_cut_leaves_the_longest_beginning_that_fits_beside_a_marker() {
  let style = em();
  let laid = Laid::with(
    Box::new(NARROWER),
    &[run(&style, "aaA Vbbb")],
    &[],
    Setting::default(),
  );
  let lines = laid.view().source_lines(&laid.block);
  assert_eq!(laid.lines.size.width, 33.5);
  let retreat = |needed| {
    laid
      .view()
      .retreat_for_width(&laid.block, 0, &lines[0], needed)
  };
  assert_eq!(retreat(0.0), 6);
  assert_eq!(retreat(10.0), 6);
  assert_eq!(retreat(10.5), 5);
  assert_eq!(retreat(15.5), 4);
  assert_eq!(retreat(16.5), 3);
  assert_eq!(retreat(100.0), 0);
  let clip = |limit| laid.view().clip_boundary(&laid.block, 0, &lines[0], limit);
  assert_eq!(clip(33.5), 8);
  assert_eq!(clip(33.0), 7);
  assert_eq!(clip(18.0), 4);
  assert_eq!(clip(18.5), 5);
  assert_eq!(clip(3.0), 0);
}

#[test]
fn a_cut_paragraph_keeps_its_styles_and_takes_a_marker() {
  let style = em();
  let large = RunStyle {
    font_size: 20.0,
    ..em()
  };
  let items = [
    run(&style, "aa"),
    atom(VerticalAlign::Baseline),
    run(&large, "bbb"),
  ];
  let sizes = [(Size::new(5.0, 5.0), None)];
  let laid = Laid::with(Box::new(EmSquares), &items, &sizes, Setting::default());
  let mut content = laid.paragraph.content().head(3, 1);
  let marker = content.styles[1].clone();
  content.push("...", marker);
  let paragraph = MeasuredParagraph::new(
    content,
    Root {
      strut: None,
      direction: BaseDirection::FromText,
      tab_stops: TabStops::Css,
      strut_line_when_empty: false,
      final_empty_line: false,
    },
  );
  let lines = lay_out(&paragraph, &laid.measures, Setting::default());
  assert_eq!(paragraph.text(), "aa\u{FFFC}b...");
  assert_eq!(lines.size.width, 20.0 + 5.0 + 20.0 + 60.0);
}

#[test]
fn a_caret_moves_in_visual_order_and_stops_twice_at_a_soft_wrap() {
  let style = em();
  let laid = Laid::new(&[run(&style, "aa bb")], at(25.0));
  let view = laid.view();
  let mut caret = view.caret(2, Affinity::Downstream);
  let mut path = Vec::new();
  for _ in 0..4 {
    path.push((caret.byte, caret.affinity));
    caret = view.caret_to_the_right(caret);
  }
  assert_eq!(
    path,
    [
      (2, Affinity::Downstream),
      (3, Affinity::Upstream),
      (3, Affinity::Downstream),
      (4, Affinity::Upstream)
    ]
  );
  assert_eq!(
    view.caret_to_the_left(Caret {
      byte: 3,
      affinity: Affinity::Downstream
    }),
    Caret {
      byte: 3,
      affinity: Affinity::Upstream
    }
  );
}

#[test]
fn a_point_beside_a_forced_break_is_the_place_before_it() {
  let style = em();
  let items = [run_with(
    &style,
    "a\nb",
    WhiteSpaceCollapse::Preserve,
    BreakStyle::default(),
  )];
  for direction in [Direction::Ltr, Direction::Rtl] {
    let laid = Laid::new(
      &items,
      Setting {
        direction,
        ..at(100.0)
      },
    );
    let x = if direction == Direction::Ltr {
      99.0
    } else {
      1.0
    };
    assert_eq!(laid.view().caret_from_point(x, 5.0).byte, 1);
  }
}

fn steps(laid: &Laid, from: Caret, rightwards: bool) -> Vec<u32> {
  let view = laid.view();
  let mut path = vec![from.byte];
  let mut caret = from;
  loop {
    let next = if rightwards {
      view.caret_to_the_right(caret)
    } else {
      view.caret_to_the_left(caret)
    };
    if next == caret {
      return path;
    }
    path.push(next.byte);
    caret = next;
  }
}

#[test]
fn a_caret_crosses_right_to_left_text_from_side_to_side() {
  let style = em();
  let laid = Laid::new(
    &[run(&style, "a\u{5d0}\u{5d1}\u{5d2}b")],
    Setting::default(),
  );
  let view = laid.view();
  let first = view.caret_from_point(0.0, 5.0);
  assert_eq!(first.byte, 0);
  assert_eq!(steps(&laid, first, true), [0, 1, 5, 3, 1, 8]);
  let last = view.caret_from_point(50.0, 5.0);
  assert_eq!(last.byte, 8);
  assert_eq!(steps(&laid, last, false), [8, 7, 3, 5, 7, 0]);
  assert_eq!(view.caret_from_point(12.0, 5.0).byte, 7);
  assert_eq!(view.caret_from_point(38.0, 5.0).byte, 1);
}

#[test]
fn a_caret_passes_an_atomic_box_and_a_forced_break_in_one_step_each() {
  let style = em();
  let items = [
    run(&style, "a"),
    atom(VerticalAlign::Baseline),
    run_with(
      &style,
      "\nb",
      WhiteSpaceCollapse::Preserve,
      BreakStyle::default(),
    ),
  ];
  let sizes = [(Size::new(30.0, 10.0), None)];
  let laid = Laid::with(Box::new(EmSquares), &items, &sizes, at(100.0));
  assert_eq!(steps(&laid, Caret::default(), true), [0, 1, 4, 5, 6]);
  assert_eq!(boxes(&laid, 1, 2), [rect(10.0, 0.0, 30.0, 12.0)]);
  assert_eq!(laid.view().caret_from_point(20.0, 5.0).byte, 1);
  assert_eq!(laid.view().caret_from_point(30.0, 5.0).byte, 4);
}
