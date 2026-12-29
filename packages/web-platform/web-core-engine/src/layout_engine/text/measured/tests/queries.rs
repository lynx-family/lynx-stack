// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Positions, ranges and truncation points in laid-out lines.

use super::super::caret::{Affinity, Caret};
use super::super::samples::Kerned;
use super::*;
use crate::layout_engine::geometry::{Point, Rect};
use crate::layout_engine::text::paragraph::shape::NaturalLine;

const NARROWER: Kerned = Kerned {
  before: 'A',
  after: 'V',
  ems: -0.4,
};

fn ranges(lines: &[NaturalLine]) -> Vec<core::ops::Range<u32>> {
  lines
    .iter()
    .map(|line| line.start_unit..line.end_unit)
    .collect()
}

fn boxes(laid: &Laid, start: u32, end: u32) -> Vec<Rect<f32>> {
  let lines = laid.view().source_lines(&laid.block);
  laid
    .view()
    .range_boxes(&laid.block, &ranges(&lines), laid.content_end(), start, end)
    .unwrap()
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
  assert!(
    laid
      .view()
      .range_boxes(&laid.block, &ranges(&lines), laid.content_end(), 2, 10)
      .is_none()
  );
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
  let mut content = laid.paragraph.content().clone();
  content.cut(3, 1);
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
    let place = view.caret_place(caret).unwrap();
    path.push((caret.byte, place.line, place.x));
    caret = view.caret_to_the_right(caret);
  }
  assert_eq!(
    path,
    [(2, 0, 20.0), (3, 0, 30.0), (3, 1, 0.0), (4, 1, 10.0)]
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
