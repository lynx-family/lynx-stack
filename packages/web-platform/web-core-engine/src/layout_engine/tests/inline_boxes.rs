// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Inline boxes in a CSS block container's inline formatting context
//! (`crate::layout_engine::text::inline`): non-atomic inline boxes with their margin,
//! border and padding, and atomic inline boxes, on em squares.
//!
//! `EmSquares` is exact: every character is one font size wide, the ascent is
//! 0.8em and the descent 0.2em, so at 10px a line of `line-height: normal` is
//! 10px with the baseline 8px down.

#![allow(clippy::float_cmp)]

use stylo::Atom;
use stylo::values::computed::font::{
  FamilyName, FontFamily, FontFamilyList, FontFamilyNameSyntax, SingleFontFamily,
};

use crate::layout_engine::geometry::{Point, Rect, Size};
use crate::layout_engine::text::TextContext;
use crate::layout_engine::text::block::PlacedBox;
use crate::layout_engine::text::inline::{
  InlineAtom, InlineBoxOpen, InlineEdges, InlineFlow, InlineFlowItem, InlineFlowStyle,
  InlineFragment, InlineRun,
};
use crate::layout_engine::text::measured::EmSquares;
use crate::layout_engine::text::paragraph::{
  BlockConstraint, BreakStyle, Direction, IndentKeywords, LineHeight, LineItem, OverflowWrap,
  RunStyle, TextSecurity, TextWrap, VerticalAlign, WhiteSpaceCollapse,
};

fn text_context() -> TextContext {
  TextContext::new(Box::new(EmSquares))
}

fn ahem() -> RunStyle {
  RunStyle {
    font_family: FontFamily {
      families: FontFamilyList {
        list: stylo::ArcSlice::from_iter(std::iter::once(SingleFontFamily::FamilyName(
          FamilyName {
            name: Atom::from("Ahem"),
            syntax: FontFamilyNameSyntax::Identifiers,
          },
        ))),
      },
      is_system_font: false,
      is_initial: false,
    },
    font_size: 10.0,
    line_height: LineHeight::Normal,
    ..RunStyle::default()
  }
}

fn run<'src>(style: &'src RunStyle, text: &'src str) -> InlineFlowItem<'src> {
  InlineFlowItem::Run(InlineRun {
    text,
    style,
    white_space: WhiteSpaceCollapse::Collapse,
    text_security: TextSecurity::None,
    breaking: BreakStyle::default(),
  })
}

fn open_in(style: &RunStyle, direction: Direction, edges: InlineEdges) -> InlineFlowItem<'_> {
  InlineFlowItem::Open(InlineBoxOpen {
    style,
    direction,
    edges,
  })
}

fn open(style: &RunStyle, start: f32, end: f32) -> InlineFlowItem<'_> {
  open_in(
    style,
    Direction::Ltr,
    InlineEdges {
      start_inset: start,
      end_inset: end,
      ..InlineEdges::default()
    },
  )
}

const CLOSE: InlineFlowItem<'static> = InlineFlowItem::Close;

fn container(direction: Direction) -> InlineFlowStyle {
  InlineFlowStyle {
    strut: ahem(),
    direction,
    ..InlineFlowStyle::default()
  }
}

fn committed(items: &[InlineFlowItem<'_>], width: Option<f32>) -> InlineFlow {
  committed_in(Direction::Ltr, items, width)
}

fn committed_in(
  direction: Direction,
  items: &[InlineFlowItem<'_>],
  width: Option<f32>,
) -> InlineFlow {
  let mut context = text_context();
  let mut flow = InlineFlow::new(&mut context, container(direction), items);
  flow.commit(&mut context, BlockConstraint::new(width, 0.0));
  flow
}

fn runs_of(flow: &InlineFlow, item: u32) -> Vec<(usize, f32, f32)> {
  let mut found = Vec::new();
  for (index, line) in flow.laid_out().lines().enumerate() {
    for entry in line.items() {
      if let LineItem::Run(run) = entry
        && flow.source_of(run.style_index()) == item
      {
        found.push((index, run.x(), run.advance()));
      }
    }
  }
  found
}

fn fragments_of(flow: &InlineFlow, item: u32) -> Vec<InlineFragment> {
  flow
    .fragments()
    .iter()
    .filter(|fragment| fragment.item == item)
    .copied()
    .collect()
}

fn line_of(flow: &InlineFlow, fragment: &InlineFragment) -> usize {
  let middle = fragment.rect.origin.y + fragment.rect.size.height / 2.0;
  flow
    .line_geometry()
    .iter()
    .position(|line| line.top <= middle && middle < line.top + line.height)
    .expect("a fragment sits on a line")
}

fn span(fragment: &InlineFragment) -> (f32, f32) {
  let round = |value: f32| (value * 100.0).round() / 100.0;
  (
    round(fragment.rect.origin.x),
    round(fragment.rect.origin.x + fragment.rect.size.width),
  )
}

#[test]
fn a_box_s_edges_are_advance_before_and_after_its_content() {
  let style = ahem();
  let edges = InlineEdges {
    start_margin: 2.0,
    start_inset: 6.0,
    end_inset: 3.0,
    end_margin: 4.0,
    top_inset: 1.0,
    bottom_inset: 2.0,
  };
  let items = [
    run(&style, "aa"),
    open_in(&style, Direction::Ltr, edges),
    run(&style, "bb"),
    CLOSE,
    run(&style, "cc"),
  ];
  let flow = committed(&items, None);
  assert_eq!(runs_of(&flow, 0), [(0, 0.0, 20.0)]);
  assert_eq!(runs_of(&flow, 2), [(0, 28.0, 20.0)]);
  assert_eq!(runs_of(&flow, 4), [(0, 55.0, 20.0)]);
  assert_eq!(flow.size(), Size::new(75.0, 10.0));
  let [fragment] = fragments_of(&flow, 1)[..] else {
    panic!("one fragment expected, got {:?}", flow.fragments())
  };
  assert_eq!(span(&fragment), (22.0, 51.0));
  assert_eq!(fragment.rect.origin.y, -1.0);
  assert_eq!(fragment.rect.size.height, 13.0);
  assert!(fragment.first && fragment.last);
  assert_eq!(flow.line_geometry()[0].height, 10.0);
}

#[test]
fn slice_puts_the_start_edge_on_the_first_fragment_and_the_end_edge_on_the_last() {
  let style = ahem();
  let items = [
    run(&style, "aa "),
    open(&style, 10.0, 10.0),
    run(&style, "bb cc"),
    CLOSE,
    run(&style, " dd"),
  ];
  let flow = committed(&items, Some(70.0));
  assert_eq!(flow.line_geometry().len(), 2);
  let fragments = fragments_of(&flow, 1);
  assert_eq!(fragments.len(), 2);
  assert_eq!(
    (line_of(&flow, &fragments[0]), span(&fragments[0])),
    (0, (30.0, 60.0))
  );
  assert!(fragments[0].first && !fragments[0].last);
  assert_eq!(
    (line_of(&flow, &fragments[1]), span(&fragments[1])),
    (1, (0.0, 30.0))
  );
  assert!(!fragments[1].first && fragments[1].last);
  assert_eq!(fragments[1].rect.origin.y, 10.0);
  assert_eq!(runs_of(&flow, 4), [(1, 30.0, 30.0)]);
}

#[test]
fn nested_boxes_hold_their_children_and_their_children_s_margins() {
  let style = ahem();
  let outer = InlineEdges {
    start_margin: 3.0,
    start_inset: 4.0,
    end_inset: 4.0,
    end_margin: 3.0,
    ..InlineEdges::default()
  };
  let items = [
    run(&style, "a"),
    open_in(&style, Direction::Ltr, outer),
    run(&style, "b"),
    open(&style, 2.0, 2.0),
    run(&style, "c"),
    CLOSE,
    run(&style, "d"),
    CLOSE,
    run(&style, "e"),
  ];
  let flow = committed(&items, None);
  assert_eq!(runs_of(&flow, 2)[0].1, 17.0);
  assert_eq!(runs_of(&flow, 4)[0].1, 29.0);
  assert_eq!(runs_of(&flow, 6)[0].1, 41.0);
  assert_eq!(runs_of(&flow, 8)[0].1, 58.0);
  let fragments = flow.fragments();
  assert_eq!(fragments.len(), 2);
  assert_eq!((fragments[0].item, span(&fragments[0])), (1, (13.0, 55.0)));
  assert_eq!((fragments[1].item, span(&fragments[1])), (3, (27.0, 41.0)));
}

#[test]
fn an_empty_box_with_padding_takes_part_in_the_line() {
  let style = ahem();
  let alone = committed(&[open(&style, 5.0, 5.0), CLOSE], None);
  assert_eq!(alone.size(), Size::new(10.0, 10.0));
  let [fragment] = alone.fragments() else {
    panic!("one fragment expected")
  };
  assert_eq!(span(fragment), (0.0, 10.0));
  assert_eq!(fragment.rect.size.height, 10.0);

  let between = committed(
    &[
      run(&style, "aa"),
      open(&style, 5.0, 5.0),
      CLOSE,
      run(&style, "bb"),
    ],
    Some(30.0),
  );
  assert_eq!(between.line_geometry().len(), 1);
  assert_eq!(runs_of(&between, 3), [(0, 30.0, 20.0)]);
  assert_eq!(span(&between.fragments()[0]), (20.0, 30.0));

  let bare = committed(&[open(&style, 0.0, 0.0), CLOSE], None);
  assert_eq!(bare.size().height, 0.0);
  assert_eq!(bare.fragments(), []);
}

#[test]
fn an_rtl_box_starts_on_the_right_of_its_content() {
  let style = ahem();
  let rtl = |start, end| {
    open_in(
      &style,
      Direction::Rtl,
      InlineEdges {
        start_inset: start,
        end_inset: end,
        ..InlineEdges::default()
      },
    )
  };
  let items = [
    run(&style, "\u{5d0}"),
    rtl(5.0, 3.0),
    run(&style, "\u{5d1}\u{5d1}"),
    CLOSE,
    run(&style, "\u{5d2}"),
  ];
  let flow = committed_in(Direction::Rtl, &items, None);
  assert_eq!(flow.size().width, 48.0);
  assert_eq!(runs_of(&flow, 4)[0].1, 0.0);
  assert_eq!(runs_of(&flow, 2)[0].1, 13.0);
  assert_eq!(runs_of(&flow, 0)[0].1, 38.0);
  let [fragment] = flow.fragments() else {
    panic!("one fragment expected")
  };
  assert_eq!(span(fragment), (10.0, 38.0));
}

#[test]
fn whitespace_hangs_past_a_right_to_left_box_s_fragments() {
  let style = ahem();
  let rtl = |start, end| {
    open_in(
      &style,
      Direction::Rtl,
      InlineEdges {
        start_inset: start,
        end_inset: end,
        ..InlineEdges::default()
      },
    )
  };
  let items = [
    run(&style, "\u{5d0}\u{5d0} "),
    rtl(5.0, 5.0),
    run(&style, "\u{5d1}\u{5d1}"),
    CLOSE,
    run(&style, " \u{5d2}\u{5d2}"),
  ];
  let flow = committed_in(Direction::Rtl, &items, Some(65.0));
  assert_eq!(flow.line_geometry().len(), 2);
  let [fragment] = fragments_of(&flow, 1)[..] else {
    panic!("one fragment expected, got {:?}", flow.fragments())
  };
  assert_eq!(
    (line_of(&flow, &fragment), span(&fragment)),
    (0, (5.0, 35.0))
  );
  assert!(fragment.first && fragment.last);
  assert_eq!(runs_of(&flow, 4), [(0, -5.0, 10.0), (1, 45.0, 20.0)]);

  let flow = committed_in(Direction::Rtl, &items, Some(40.0));
  assert_eq!(flow.line_geometry().len(), 3);
  let [fragment] = fragments_of(&flow, 1)[..] else {
    panic!("one fragment expected, got {:?}", flow.fragments())
  };
  assert_eq!(
    (line_of(&flow, &fragment), span(&fragment)),
    (1, (10.0, 40.0))
  );
  assert_eq!(runs_of(&flow, 4), [(1, 0.0, 10.0), (2, 20.0, 20.0)]);
}

#[test]
fn a_box_s_edges_follow_the_logical_start_and_end_of_mixed_content() {
  let style = ahem();
  let items = [
    run(&style, "a"),
    open(&style, 5.0, 3.0),
    run(&style, "\u{5d1}\u{5d1}"),
    CLOSE,
    run(&style, "b"),
  ];
  let flow = committed(&items, None);
  assert_eq!(runs_of(&flow, 0)[0].1, 0.0);
  assert_eq!(runs_of(&flow, 2)[0].1, 13.0);
  assert_eq!(runs_of(&flow, 4)[0].1, 38.0);
  assert_eq!(span(&flow.fragments()[0]), (10.0, 38.0));
}

#[test]
fn a_box_s_edges_keep_their_advance_inside_arabic_text() {
  let style = ahem();
  for (before, after, width, box_span) in [
    ("\u{628}", "\u{628}", 60.0, (10.0, 50.0)),
    ("\u{628} ", " \u{628}", 80.0, (20.0, 60.0)),
  ] {
    let items = [
      run(&style, before),
      open(&style, 10.0, 10.0),
      run(&style, "\u{628}\u{628}"),
      CLOSE,
      run(&style, after),
    ];
    let flow = committed(&items, None);
    assert_eq!(flow.size().width, width, "{before:?}");
    let [fragment] = fragments_of(&flow, 1)[..] else {
      panic!("one fragment expected, got {:?}", flow.fragments())
    };
    assert_eq!(span(&fragment), box_span, "{before:?}");
    let mut context = text_context();
    let mut fresh = InlineFlow::new(&mut context, container(Direction::Ltr), &items);
    assert_eq!(
      fresh.max_content_width(&mut context, 0.0),
      width,
      "{before:?}"
    );
  }
}

#[test]
fn a_negative_edge_takes_its_advance_back_inside_arabic_text() {
  let style = ahem();
  let items = [
    run(&style, "\u{628}"),
    open_in(
      &style,
      Direction::Ltr,
      InlineEdges {
        start_margin: -5.0,
        end_margin: -5.0,
        ..InlineEdges::default()
      },
    ),
    run(&style, "\u{628}\u{628}"),
    CLOSE,
    run(&style, "\u{628}"),
  ];
  let flow = committed(&items, None);
  assert_eq!(flow.size().width, 30.0);
  let mut context = text_context();
  let mut fresh = InlineFlow::new(&mut context, container(Direction::Ltr), &items);
  assert_eq!(fresh.max_content_width(&mut context, 0.0), 30.0);
}

fn with_margins(start_margin: f32, end_margin: f32) -> InlineEdges {
  InlineEdges {
    start_margin,
    end_margin,
    ..InlineEdges::default()
  }
}

#[test]
fn a_box_with_a_negative_margin_covers_all_of_its_text() {
  let style = ahem();
  for direction in [Direction::Ltr, Direction::Rtl] {
    for (start_margin, end_margin) in [(-35.0, 0.0), (0.0, -35.0)] {
      let edges = with_margins(start_margin, end_margin);
      let items = [
        open_in(&style, direction, edges),
        run(&style, "aaaaa"),
        CLOSE,
      ];
      let flow = committed_in(direction, &items, None);
      let [(_, x, advance)] = runs_of(&flow, 1)[..] else {
        panic!("one run expected")
      };
      assert_eq!(advance, 50.0);
      let [fragment] = fragments_of(&flow, 0)[..] else {
        panic!("one fragment expected")
      };
      assert_eq!(
        span(&fragment),
        (x, x + advance),
        "{direction:?} {start_margin} {end_margin}"
      );
    }
  }
}

#[test]
fn white_space_that_hangs_is_outside_a_box_with_a_negative_margin() {
  let style = ahem();
  let hebrew = "\u{5d0}\u{5d0}\u{5d0}\u{5d0}\u{5d0} \u{5d1}\u{5d1}\u{5d1}\u{5d1}\u{5d1}";
  for (direction, text, first) in [
    (Direction::Ltr, "aaaaa bbbbb", (-35.0, 15.0)),
    (Direction::Rtl, hebrew, (5.0, 55.0)),
  ] {
    let items = [
      open_in(&style, direction, with_margins(-35.0, 0.0)),
      run(&style, text),
      CLOSE,
    ];
    let flow = committed_in(direction, &items, Some(20.0));
    let fragments = fragments_of(&flow, 0);
    assert_eq!(fragments.len(), 2, "{direction:?}");
    assert_eq!(span(&fragments[0]), first, "{direction:?}");
  }
}

#[test]
fn an_edge_wider_than_the_text_adds_nothing_to_its_line_box() {
  let style = ahem();
  let flow = committed(
    &[
      run(&style, "a"),
      open(&style, 40.0, 40.0),
      run(&style, "b"),
      CLOSE,
      run(&style, "\u{628}"),
    ],
    None,
  );
  assert_eq!(flow.size().width, 110.0);
  let [line] = flow.line_geometry()[..] else {
    panic!("one line expected")
  };
  assert_eq!((line.top, line.height, line.baseline), (0.0, 10.0, 8.0));
}

#[test]
fn an_end_edge_and_the_start_edge_after_it_each_keep_their_own_box() {
  let style = ahem();
  for next in ["c", "\u{e01}"] {
    let flow = committed(
      &[
        run(&style, "a"),
        open(&style, 0.0, 10.0),
        run(&style, "b"),
        CLOSE,
        open(&style, 10.0, 0.0),
        run(&style, next),
        CLOSE,
      ],
      None,
    );
    assert_eq!(flow.size().width, 50.0, "{next:?}");
    assert_eq!(span(&fragments_of(&flow, 1)[0]), (10.0, 30.0), "{next:?}");
    assert_eq!(span(&fragments_of(&flow, 4)[0]), (30.0, 50.0), "{next:?}");
  }
}

#[test]
fn an_edge_is_never_a_soft_wrap_opportunity() {
  let style = ahem();
  let glued = committed(
    &[
      run(&style, "aaa"),
      open(&style, 10.0, 0.0),
      run(&style, "bbb"),
      CLOSE,
    ],
    Some(50.0),
  );
  assert_eq!(glued.line_geometry().len(), 1);
  assert_eq!(glued.size().width, 70.0);

  let spaced = committed(
    &[
      run(&style, "aaa "),
      open(&style, 10.0, 0.0),
      run(&style, "bbb"),
      CLOSE,
    ],
    Some(50.0),
  );
  assert_eq!(spaced.line_geometry().len(), 2);
  assert_eq!(runs_of(&spaced, 2), [(1, 10.0, 30.0)]);

  let han = committed(
    &[
      run(&style, "\u{4e2d}\u{4e2d}"),
      open(&style, 10.0, 0.0),
      run(&style, "\u{4e2d}\u{4e2d}"),
      CLOSE,
    ],
    Some(35.0),
  );
  assert_eq!(han.line_geometry().len(), 2);
  assert_eq!(runs_of(&han, 0), [(0, 0.0, 20.0)]);
  assert_eq!(runs_of(&han, 2), [(1, 10.0, 20.0)]);

  let ended = committed(
    &[
      run(&style, "aa"),
      open(&style, 0.0, 10.0),
      run(&style, "bb"),
      CLOSE,
      run(&style, " cc"),
    ],
    Some(55.0),
  );
  assert_eq!(ended.line_geometry().len(), 2);
  let [fragment] = ended.fragments() else {
    panic!("one fragment expected")
  };
  assert_eq!(
    (line_of(&ended, fragment), span(fragment)),
    (0, (20.0, 50.0))
  );
}

#[test]
fn a_box_starting_at_a_regional_indicator_keeps_the_flags_paired() {
  let style = ahem();
  let between = committed(
    &[
      run(&style, "\u{1F1FA}\u{1F1F8}"),
      open(&style, 10.0, 0.0),
      run(&style, "\u{1F1EB}\u{1F1F7}"),
      CLOSE,
    ],
    Some(35.0),
  );
  assert_eq!(between.line_geometry().len(), 2);
  assert_eq!(runs_of(&between, 0), [(0, 0.0, 20.0)]);
  assert_eq!(runs_of(&between, 2), [(1, 10.0, 20.0)]);

  let inside = committed(
    &[
      run(&style, "\u{1F1FA}"),
      open(&style, 10.0, 0.0),
      run(&style, "\u{1F1F8}\u{1F1EB}\u{1F1F7}"),
      CLOSE,
    ],
    Some(35.0),
  );
  assert_eq!(inside.line_geometry().len(), 2);
  let spans: Vec<_> = fragments_of(&inside, 1)
    .iter()
    .map(|fragment| (line_of(&inside, fragment), span(fragment)))
    .collect();
  assert_eq!(spans, [(0, (10.0, 30.0)), (1, (0.0, 20.0))]);
}

#[test]
fn a_box_ending_with_a_forced_break_ends_on_the_line_the_break_ends() {
  let style = ahem();
  let items = [
    open(&style, 0.0, 10.0),
    InlineFlowItem::Run(InlineRun {
      text: "ab\n",
      style: &style,
      white_space: WhiteSpaceCollapse::Preserve,
      text_security: TextSecurity::None,
      breaking: BreakStyle::default(),
    }),
    CLOSE,
    run(&style, "cd"),
  ];
  let flow = committed(&items, None);
  assert_eq!(flow.line_geometry().len(), 2);
  let [fragment] = fragments_of(&flow, 0)[..] else {
    panic!("one fragment expected, got {:?}", flow.fragments())
  };
  assert_eq!(
    (line_of(&flow, &fragment), span(&fragment)),
    (0, (0.0, 30.0))
  );
  assert!(fragment.first && fragment.last);
  assert_eq!(runs_of(&flow, 3), [(1, 0.0, 20.0)]);
}

#[test]
fn an_out_of_flow_box_s_static_position_is_where_the_content_after_it_begins() {
  let style = ahem();
  let wrapped = committed(&[run(&style, "aa "), run(&style, "bbb")], Some(35.0));
  assert_eq!(wrapped.static_position(0), Point::new(0.0, 0.0));
  assert_eq!(wrapped.static_position(1), Point::new(0.0, 10.0));
  assert_eq!(wrapped.static_position(2), Point::new(30.0, 10.0));

  let boxed = committed(
    &[
      run(&style, "aa"),
      open(&style, 10.0, 5.0),
      run(&style, "bb"),
      CLOSE,
      run(&style, "c"),
    ],
    None,
  );
  let at = |item| boxed.static_position(item).x;
  assert_eq!(
    (at(1), at(2), at(3), at(4), at(5)),
    (20.0, 30.0, 50.0, 55.0, 65.0)
  );

  let with = with_atom(VerticalAlign::Baseline);
  assert_eq!(with.static_position(1).x, 10.0);
  assert_eq!(with.static_position(2).x, 30.0);

  let rtl = committed_in(
    Direction::Rtl,
    &[run(&style, "\u{5d0}\u{5d0}")],
    Some(100.0),
  );
  assert_eq!(rtl.static_position(0), Point::new(100.0, 0.0));
  assert_eq!(rtl.static_position(1), Point::new(80.0, 0.0));

  let empty = committed(&[], Some(100.0));
  assert_eq!(empty.static_position(0), Point::new(0.0, 0.0));
}

fn with_atom(vertical_align: VerticalAlign) -> InlineFlow {
  let style = ahem();
  let items = [
    run(&style, "a"),
    InlineFlowItem::Atom(InlineAtom {
      vertical_align,
      text_wrap: TextWrap::Wrap,
    }),
    run(&style, "b"),
  ];
  let mut context = text_context();
  let mut flow = InlineFlow::new(&mut context, container(Direction::Ltr), &items);
  flow.set_atom_size(1, Size::new(20.0, 20.0), None);
  flow.commit(&mut context, BlockConstraint::new(None, 0.0));
  flow
}

fn placed(flow: &InlineFlow) -> (u64, Point<f32>, Size<f32>) {
  match flow.atoms() {
    [
      PlacedBox::Visible {
        id, origin, size, ..
      },
    ] => (*id, *origin, *size),
    other => panic!("one placed atom expected, got {other:?}"),
  }
}

#[test]
fn an_atom_is_placed_by_its_margin_box_and_vertical_align() {
  let baseline = with_atom(VerticalAlign::Baseline);
  let line = baseline.line_geometry()[0];
  assert_eq!((line.height, line.baseline), (22.0, 20.0));
  assert_eq!(
    placed(&baseline),
    (1, Point::new(10.0, 0.0), Size::new(20.0, 20.0))
  );
  assert_eq!(runs_of(&baseline, 2)[0].1, 30.0);

  let raised = with_atom(VerticalAlign::Length(5.0));
  let line = raised.line_geometry()[0];
  assert_eq!((line.height, line.baseline), (27.0, 25.0));
  assert_eq!(placed(&raised).1, Point::new(10.0, 0.0));

  let percent = with_atom(VerticalAlign::Percent(0.5));
  assert_eq!(percent.line_geometry()[0], raised.line_geometry()[0]);

  let top = with_atom(VerticalAlign::Top);
  let line = top.line_geometry()[0];
  assert_eq!((line.height, line.baseline), (20.0, 8.0));
  assert_eq!(placed(&top).1, Point::new(10.0, 0.0));
}

#[test]
fn an_edge_beside_an_atom_is_part_of_its_advance() {
  let style = ahem();
  let items = [
    run(&style, "a"),
    open(&style, 5.0, 7.0),
    InlineFlowItem::Atom(InlineAtom {
      vertical_align: VerticalAlign::Baseline,
      text_wrap: TextWrap::Wrap,
    }),
    CLOSE,
    run(&style, "b"),
  ];
  let mut context = text_context();
  let mut flow = InlineFlow::new(&mut context, container(Direction::Ltr), &items);
  flow.set_atom_size(2, Size::new(20.0, 20.0), None);
  flow.commit(&mut context, BlockConstraint::new(None, 0.0));
  assert_eq!(placed(&flow).1, Point::new(15.0, 0.0));
  assert_eq!(runs_of(&flow, 4)[0].1, 42.0);
  let [fragment] = flow.fragments() else {
    panic!("one fragment expected")
  };
  assert_eq!(span(fragment), (10.0, 42.0));
  assert_eq!(fragment.rect.origin.y, 12.0);
  assert_eq!(flow.min_content_width(&mut context, 0.0), 32.0);
}

#[test]
fn range_queries_select_content_and_never_an_edge() {
  let style = ahem();
  let items = [
    run(&style, "aa"),
    open(&style, 5.0, 5.0),
    run(&style, "bb"),
    CLOSE,
    run(&style, "cc"),
  ];
  let flow = committed(&items, None);
  assert_eq!(
    flow.range_boxes(2, 4),
    Some(vec![Rect::new(
      Point::new(25.0, 0.0),
      Size::new(20.0, 10.0)
    )])
  );
  assert_eq!(
    flow.range_boxes(0, 6),
    Some(vec![Rect::new(Point::new(0.0, 0.0), Size::new(70.0, 10.0))])
  );
  assert_eq!(flow.item_source_range(1), Some(2..2));
  assert_eq!(flow.item_source_range(2), Some(2..4));
  let mut context = text_context();
  let mut flow = InlineFlow::new(&mut context, container(Direction::Ltr), &items);
  assert_eq!(flow.max_content_width(&mut context, 0.0), 70.0);
  assert_eq!(flow.min_content_width(&mut context, 0.0), 70.0);
}

fn styled<'src>(
  style: &'src RunStyle,
  text: &'src str,
  white_space: WhiteSpaceCollapse,
) -> InlineFlowItem<'src> {
  InlineFlowItem::Run(InlineRun {
    text,
    style,
    white_space,
    text_security: TextSecurity::None,
    breaking: BreakStyle::default(),
  })
}

#[test]
fn awkward_boxes_lay_out_and_answer_every_query() {
  let style = ahem();
  let atom = || {
    InlineFlowItem::Atom(InlineAtom {
      vertical_align: VerticalAlign::Middle,
      text_wrap: TextWrap::Wrap,
    })
  };
  let pre = |text| styled(&style, text, WhiteSpaceCollapse::Preserve);
  let anywhere = |text| {
    InlineFlowItem::Run(InlineRun {
      text,
      style: &style,
      white_space: WhiteSpaceCollapse::Collapse,
      text_security: TextSecurity::None,
      breaking: BreakStyle {
        overflow_wrap: OverflowWrap::Anywhere,
        ..BreakStyle::default()
      },
    })
  };
  let cases: Vec<Vec<InlineFlowItem<'_>>> = vec![
    vec![
      open(&style, 5.0, 5.0),
      pre("\nfoo"),
      CLOSE,
      run(&style, "bar"),
    ],
    vec![
      run(&style, "a"),
      open(&style, 5.0, 5.0),
      run(&style, "   "),
      CLOSE,
      run(&style, " b"),
    ],
    vec![
      open(&style, 2.0, 3.0),
      open(&style, 4.0, 5.0),
      CLOSE,
      CLOSE,
      run(&style, "x"),
    ],
    vec![
      open(&style, 5.0, 7.0),
      atom(),
      CLOSE,
      open(&style, 1.0, 2.0),
      atom(),
      run(&style, "y"),
      atom(),
      CLOSE,
    ],
    vec![open(&style, 5.0, 5.0), pre("a\tb\tc"), CLOSE],
    vec![
      run(&style, "aa"),
      open(&style, 3.0, 3.0),
      pre("b\nc"),
      CLOSE,
      run(&style, "d"),
    ],
    vec![
      run(&style, "aa "),
      open(&style, 3.0, 3.0),
      run(&style, "b "),
      CLOSE,
      open(&style, 3.0, 3.0),
      run(&style, " c"),
      CLOSE,
    ],
    vec![
      open(&style, 3.0, 3.0),
      run(&style, "\u{5d0} a \u{5d1}"),
      CLOSE,
      run(&style, " \u{4e2d}\u{4e2d}"),
    ],
    vec![open(&style, 3.0, 3.0), CLOSE],
    vec![open(&style, 3.0, 3.0)],
    vec![
      open(&style, 3.0, 3.0),
      anywhere("a"),
      CLOSE,
      open(&style, 3.0, 3.0),
      anywhere("b"),
      CLOSE,
    ],
  ];
  for direction in [Direction::Ltr, Direction::Rtl] {
    for items in &cases {
      for width in [None, Some(0.0), Some(25.0), Some(45.0)] {
        ask_everything(direction, items, width);
      }
    }
  }
}

fn ask_everything(direction: Direction, items: &[InlineFlowItem<'_>], width: Option<f32>) {
  let mut context = text_context();
  let mut flow = InlineFlow::new(&mut context, container(direction), items);
  for (index, item) in items.iter().enumerate() {
    if matches!(item, InlineFlowItem::Atom(_)) {
      let item = u32::try_from(index).expect("fits");
      flow.set_atom_size(item, Size::new(12.0, 14.0), Some(10.0));
    }
  }
  flow.commit(&mut context, BlockConstraint::new(width, 0.0));
  let units = (0..u32::try_from(items.len()).expect("fits"))
    .filter_map(|item| flow.item_source_range(item))
    .map(|range| range.end)
    .max()
    .unwrap_or(0);
  for start in 0..=units {
    for end in start..=units {
      assert!(flow.range_boxes(start, end).is_some());
    }
  }
  for fragment in flow.fragments() {
    assert!(fragment.rect.size.width >= 0.0, "{fragment:?}");
  }
  let _ = flow.min_content_width(&mut context, 0.0);
}

#[test]
fn restoring_the_committed_layout_restores_the_committed_atom_sizes() {
  let style = ahem();
  let items = [
    run(&style, "a"),
    InlineFlowItem::Atom(InlineAtom {
      vertical_align: VerticalAlign::Baseline,
      text_wrap: TextWrap::Wrap,
    }),
    run(&style, "b"),
  ];
  let mut context = text_context();
  let mut flow = InlineFlow::new(&mut context, container(Direction::Ltr), &items);
  flow.set_atom_size(1, Size::new(40.0, 20.0), None);
  flow.commit(&mut context, BlockConstraint::new(Some(100.0), 0.0));
  assert_eq!(runs_of(&flow, 2)[0].1, 50.0);

  flow.set_atom_size(1, Size::new(15.0, 30.0), None);
  let probed = flow.probe(&mut context, BlockConstraint::new(Some(0.0), 0.0));
  assert_eq!(probed.size.height, 52.0);
  assert!(flow.is_probe_dirty());

  assert!(flow.restore_committed(&mut context));
  assert!(!flow.is_probe_dirty());
  assert_eq!(
    placed(&flow),
    (1, Point::new(10.0, 0.0), Size::new(40.0, 20.0))
  );
  assert_eq!(runs_of(&flow, 2)[0].1, 50.0);
  assert_eq!(flow.size().height, 22.0);
  assert!(!flow.restore_committed(&mut context));
}

fn intrinsic_widths(
  style: InlineFlowStyle,
  items: &[InlineFlowItem<'_>],
  atoms: &[(u32, f32)],
  indent: f32,
) -> (f32, f32) {
  let mut context = text_context();
  let mut flow = InlineFlow::new(&mut context, style, items);
  for &(item, width) in atoms {
    flow.set_atom_size(item, Size::new(width, 10.0), None);
  }
  (
    flow.min_content_width(&mut context, indent),
    flow.max_content_width(&mut context, indent),
  )
}

const ATOM: InlineFlowItem<'static> = InlineFlowItem::Atom(InlineAtom {
  vertical_align: VerticalAlign::Baseline,
  text_wrap: TextWrap::Wrap,
});

#[test]
fn a_hanging_indent_leaves_a_lone_atom_its_width() {
  let style = InlineFlowStyle {
    indent: IndentKeywords {
      each_line: false,
      hanging: true,
    },
    ..container(Direction::Ltr)
  };
  let intrinsic = intrinsic_widths(style, &[ATOM], &[(0, 5.0)], 10.0);
  assert_eq!(intrinsic, (5.0, 5.0));
}

#[test]
fn an_atom_stays_with_the_text_that_does_not_wrap_before_it() {
  let style = ahem();
  let items = [
    run(&style, "bbb"),
    InlineFlowItem::Run(InlineRun {
      text: " ",
      style: &style,
      white_space: WhiteSpaceCollapse::Collapse,
      text_security: TextSecurity::None,
      breaking: BreakStyle {
        text_wrap: TextWrap::NoWrap,
        overflow_wrap: OverflowWrap::Anywhere,
        ..BreakStyle::default()
      },
    }),
    ATOM,
  ];
  let intrinsic = intrinsic_widths(container(Direction::Ltr), &items, &[(2, 5.0)], 0.0);
  assert_eq!(intrinsic, (45.0, 45.0));
}

#[test]
fn a_negative_advance_narrows_the_line_it_is_on() {
  let intrinsic = intrinsic_widths(
    container(Direction::Ltr),
    &[ATOM, ATOM],
    &[(0, -5.0), (1, 25.0)],
    0.0,
  );
  assert_eq!(intrinsic, (25.0, 25.0));

  let style = ahem();
  let items = [
    open_in(
      &style,
      Direction::Ltr,
      InlineEdges {
        start_margin: -35.0,
        ..InlineEdges::default()
      },
    ),
    run(&style, "aa bb"),
    CLOSE,
  ];
  let intrinsic = intrinsic_widths(container(Direction::Ltr), &items, &[], 0.0);
  assert_eq!(intrinsic, (20.0, 20.0));
}

#[test]
fn an_edge_takes_no_byte_and_no_unit() {
  let style = ahem();
  let items = [
    run(&style, "aa"),
    open(&style, 4.0, 4.0),
    run(&style, "bb"),
    CLOSE,
    run(&style, "cc"),
  ];
  let flow = committed(&items, None);
  let map = flow.offset_map();
  assert_eq!(map.display_text(), "aabbcc");
  assert_eq!(map.source_len(), 6);
  for unit in 0..6 {
    assert_eq!(map.unit_to_byte(unit), Some(unit as usize), "unit {unit}");
    assert_eq!(map.byte_to_unit(unit as usize), unit, "byte {unit}");
    assert_eq!(map.unit_before(unit as usize), unit, "byte {unit}");
  }
  assert_eq!(map.unit_to_byte_or_end(6), Some(6));
}

#[test]
fn a_suppressed_space_before_an_atom_is_before_it_in_the_offset_map() {
  let style = ahem();
  let flow = committed(&[run(&style, " "), ATOM, run(&style, "a")], None);
  let map = flow.offset_map();
  assert_eq!(map.display_text(), "a");
  assert_eq!(
    [0, 1, 2, 3].map(|unit| map.unit_to_byte_or_end(unit)),
    [0, 0, 3, 4].map(Some)
  );
}
