// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Lynx text-block layout conformance tests, on Ahem geometry.
//!
//! Ahem at `font_size` 10: every glyph (periods and spaces included) advances
//! 10px, ascent 8, descent 2, so a text-only line is 10 tall with its
//! baseline at 8.

use stylo::Atom;
use stylo::values::computed::font::{
  FamilyName, FontFamily, FontFamilyList, FontFamilyNameSyntax, SingleFontFamily,
};

use crate::layout_engine::geometry::{Point, Rect, Size};
use crate::layout_engine::text::block::{
  BlockConstraint, BlockStyle, InlineBoxSpec, InlineItem, PlacedBox, RunStyle, SourceItem,
  TextAlign, TextBlock, TextOverflow, TextRunItem, TextSecurity, TextWrap, VerticalAlign,
  WhiteSpaceCollapse,
};
use crate::layout_engine::text::paragraph::Direction;
use crate::layout_engine::text::{FontBlob, TextContext};

const AHEM: &[u8] = include_bytes!("../../../tests/fixtures/Ahem.ttf");
const EPSILON: f32 = 0.01;

fn assert_close(actual: f32, expected: f32) {
  assert!(
    (actual - expected).abs() <= EPSILON,
    "expected {expected}, got {actual}"
  );
}

fn text_context() -> TextContext {
  let mut context = TextContext::new();
  assert_eq!(context.register_fonts(FontBlob::from_static(AHEM)), 1);
  context
}

fn ahem_family() -> FontFamily {
  named_family("Ahem")
}

fn named_family(name: &str) -> FontFamily {
  FontFamily {
    families: FontFamilyList {
      list: stylo::ArcSlice::from_iter(std::iter::once(SingleFontFamily::FamilyName(FamilyName {
        name: Atom::from(name),
        syntax: FontFamilyNameSyntax::Identifiers,
      }))),
    },
    is_system_font: false,
    is_initial: false,
  }
}

fn ahem_style() -> RunStyle {
  RunStyle {
    font_family: ahem_family(),
    font_size: 10.0,
    ..RunStyle::default()
  }
}

fn run<'src>(style: &'src RunStyle, text: &'src str) -> InlineItem<'src> {
  InlineItem::Run(TextRunItem {
    text,
    style,
    white_space: WhiteSpaceCollapse::Collapse,
    text_security: TextSecurity::None,
  })
}

fn raw<'src>(style: &'src RunStyle, text: &'src str) -> InlineItem<'src> {
  InlineItem::Run(TextRunItem {
    text,
    style,
    white_space: WhiteSpaceCollapse::PreserveBreaks,
    text_security: TextSecurity::None,
  })
}

fn atom(id: u64, width: f32, height: f32, vertical_align: VerticalAlign) -> InlineItem<'static> {
  InlineItem::Box(InlineBoxSpec {
    id,
    size: Size::new(width, height),
    baseline: None,
    vertical_align,
  })
}

fn laid_out(
  context: &mut TextContext,
  style: BlockStyle,
  items: &[InlineItem<'_>],
  truncation: Option<&[InlineItem<'_>]>,
  width: Option<f32>,
) -> TextBlock {
  laid_out_at(
    context,
    style,
    items,
    truncation,
    BlockConstraint::new(width, 0.0),
  )
}

fn laid_out_at(
  context: &mut TextContext,
  style: BlockStyle,
  items: &[InlineItem<'_>],
  truncation: Option<&[InlineItem<'_>]>,
  constraint: BlockConstraint,
) -> TextBlock {
  let mut block = TextBlock::new(context, style, items, truncation);
  block.commit(context, constraint);
  block
}

fn visible_box(block: &TextBlock, id: u64) -> (u32, Point<f32>, Size<f32>) {
  block
    .boxes()
    .iter()
    .find_map(|placed| match *placed {
      PlacedBox::Visible {
        id: found,
        line,
        origin,
        size,
      } if found == id => Some((line, origin, size)),
      _ => None,
    })
    .unwrap_or_else(|| panic!("box {id} is visible"))
}

fn assert_hidden(block: &TextBlock, id: u64) {
  assert!(
    block
      .boxes()
      .iter()
      .any(|placed| matches!(placed, PlacedBox::Hidden { id: found } if *found == id)),
    "box {id} is hidden",
  );
}

#[test]
fn flattened_items_keep_source_order_and_identity() {
  let style = ahem_style();
  let items = [
    run(&style, "aa"),
    atom(7, 10.0, 10.0, VerticalAlign::Baseline),
    run(&style, "bb"),
  ];
  let mut context = text_context();
  let block = laid_out(&mut context, BlockStyle::default(), &items, None, None);

  let (line, origin, size) = visible_box(&block, 7);
  assert_eq!(line, 0);
  assert_close(origin.x, 20.0);
  assert_close(size.width, 10.0);
  assert_close(block.size().width, 50.0);
  assert_close(block.size().height, 12.0);
  assert_eq!(block.source_of(0), SourceItem::Content(0));
  assert_eq!(block.source_of(1), SourceItem::Content(2));

  let lines = block.lines();
  assert_eq!(lines.len(), 1);
  assert_eq!((lines[0].source_start, lines[0].source_end), (0, 5));
  assert_eq!(lines[0].ellipsis_count, 0);
  assert_eq!(block.first_baseline(), Some(lines[0].baseline));
  assert!(!block.truncated());
}

#[test]
fn a_box_without_a_baseline_sits_its_bottom_edge_on_the_baseline() {
  let style = ahem_style();
  let items = [
    run(&style, "aaaa"),
    atom(1, 10.0, 30.0, VerticalAlign::Baseline),
  ];
  let mut context = text_context();
  let block = laid_out(&mut context, BlockStyle::default(), &items, None, None);

  let line = block.lines()[0];
  assert_close(line.height, 32.0);
  assert_close(line.baseline, 30.0);
  let (_, origin, _) = visible_box(&block, 1);
  assert_close(origin.y + 30.0, line.baseline);
}

#[test]
fn a_box_baseline_reserves_its_remainder_below_the_text_baseline() {
  let style = ahem_style();
  let spec = InlineBoxSpec {
    id: 1,
    size: Size::new(10.0, 30.0),
    baseline: Some(24.0),
    vertical_align: VerticalAlign::Baseline,
  };
  let items = [run(&style, "aaaa"), InlineItem::Box(spec)];
  let mut context = text_context();
  let block = laid_out(&mut context, BlockStyle::default(), &items, None, None);

  let line = block.lines()[0];
  assert_close(line.height, 30.0);
  assert_close(line.baseline, 24.0);
  let (_, origin, _) = visible_box(&block, 1);
  assert_close(origin.y, 0.0);
  assert_close(origin.y + 30.0, line.baseline + 6.0);
}

#[test]
fn every_vertical_align_value_lands_where_css_places_it() {
  let style = RunStyle {
    line_height: crate::layout_engine::text::paragraph::LineHeight::Px(40.0),
    ..ahem_style()
  };
  let mut context = text_context();
  for (value, top) in [
    (VerticalAlign::Baseline, 17.0),
    (VerticalAlign::Sub, 19.0),
    (VerticalAlign::Super, 23.0 - 10.0 / 3.0 - 6.0),
    (VerticalAlign::Top, 0.0),
    (VerticalAlign::TextTop, 15.0),
    (VerticalAlign::Bottom, 34.0),
    (VerticalAlign::TextBottom, 19.0),
    (VerticalAlign::Middle, 16.0),
    (VerticalAlign::Center, 16.0),
    (VerticalAlign::Length(5.0), 12.0),
    (VerticalAlign::Length(-5.0), 22.0),
  ] {
    let items = [run(&style, "aaaa"), atom(1, 10.0, 6.0, value)];
    let block = laid_out(&mut context, BlockStyle::default(), &items, None, None);
    let (_, origin, _) = visible_box(&block, 1);
    let line = block.lines()[0];
    assert_close(line.height, 40.0);
    assert_close(line.baseline, 23.0);
    assert_close(origin.y, top);
  }

  let items = [
    run(&style, "aaaa"),
    atom(1, 10.0, 6.0, VerticalAlign::Percent(0.5)),
  ];
  let block = laid_out(&mut context, BlockStyle::default(), &items, None, None);
  let (_, origin, _) = visible_box(&block, 1);
  assert_close(block.lines()[0].baseline, 26.0);
  assert_close(block.lines()[0].height, 43.0);
  assert_close(origin.y, 0.0);
}

#[test]
fn maxline_ellipsis_backs_off_three_units_and_appends_dots() {
  let style = ahem_style();
  let items = [run(&style, "aaaa aaaa aaaa")];
  let block_style = BlockStyle {
    max_lines: core::num::NonZeroU32::new(2),
    overflow: TextOverflow::Ellipsis,
    ..BlockStyle::default()
  };
  let mut context = text_context();
  let block = laid_out(&mut context, block_style, &items, None, Some(50.0));

  assert!(block.truncated());
  let lines = block.lines();
  assert_eq!(lines.len(), 2);
  assert_eq!((lines[0].source_start, lines[0].source_end), (0, 4));
  assert_eq!((lines[1].source_start, lines[1].source_end), (5, 9));
  assert_eq!(lines[0].ellipsis_count, 0);
  assert_eq!(lines[1].ellipsis_count, 3);
  assert_close(block.size().height, 20.0);
  assert_close(block.line_advance(1), 40.0);
  let display = block.display();
  let styles = 0..u16::try_from(display.styles().len()).expect("fits");
  assert!(
    styles
      .clone()
      .any(|i| matches!(block.source_of(i), SourceItem::Ellipsis { .. }))
  );
  assert!(
    styles
      .clone()
      .all(|i| block.source_of(i) != SourceItem::Truncation(0))
  );
}

#[test]
fn a_short_cut_line_shrinks_the_dots_to_its_own_length() {
  let style = ahem_style();
  let items = [run(&style, "aaaa a aaaa")];
  let block_style = BlockStyle {
    max_lines: core::num::NonZeroU32::new(2),
    overflow: TextOverflow::Ellipsis,
    ..BlockStyle::default()
  };
  let mut context = text_context();
  let block = laid_out(&mut context, block_style, &items, None, Some(50.0));

  let lines = block.lines();
  assert_eq!(lines.len(), 2);
  assert_eq!(lines[1].ellipsis_count, 1);
  assert_close(block.line_advance(1), 10.0);
}

#[test]
fn maxlength_cuts_without_backing_off_and_keeps_three_dots() {
  let style = ahem_style();
  let items = [run(&style, "aaaa aaaa")];
  let block_style = BlockStyle {
    max_chars: Some(4),
    overflow: TextOverflow::Ellipsis,
    ..BlockStyle::default()
  };
  let mut context = text_context();
  let block = laid_out(&mut context, block_style, &items, None, None);

  assert!(block.truncated());
  let lines = block.lines();
  assert_eq!(lines.len(), 1);
  assert_eq!((lines[0].source_start, lines[0].source_end), (0, 4));
  assert_eq!(lines[0].ellipsis_count, 0);
  assert_close(block.size().width, 70.0);
}

fn shown_lines(block: &TextBlock) -> Vec<String> {
  use crate::layout_engine::text::paragraph::LineItem;
  let lines = block.laid_out();
  lines
    .lines()
    .map(|line| {
      line
        .items()
        .map(|item| match item {
          LineItem::Run(run) => run.text(),
          LineItem::Box(_) => "#",
        })
        .collect()
    })
    .collect()
}

fn reported_lines(block: &TextBlock) -> Vec<(u32, u32, u32)> {
  block
    .lines()
    .iter()
    .map(|line| (line.source_start, line.source_end, line.ellipsis_count))
    .collect()
}

type LengthCutCase = (
  &'static str,
  u32,
  Option<u32>,
  TextOverflow,
  f32,
  &'static [&'static str],
  &'static [(u32, u32, u32)],
);

const LENGTH_CUTS: [LengthCutCase; 11] = [
  (
    "a b cccccccccccc",
    3,
    None,
    TextOverflow::Ellipsis,
    40.0,
    &["a ", "b..."],
    &[(0, 1, 0), (2, 3, 0)],
  ),
  (
    "a b cccccccccccc",
    3,
    None,
    TextOverflow::Ellipsis,
    60.0,
    &["a b..."],
    &[(0, 3, 0)],
  ),
  (
    "a b cccccccccccc",
    3,
    None,
    TextOverflow::Clip,
    10.0,
    &["a ", "b"],
    &[(0, 1, 0), (2, 3, 0)],
  ),
  (
    "a b cccccccccccc",
    3,
    Some(1),
    TextOverflow::Ellipsis,
    40.0,
    &["."],
    &[(0, 1, 1)],
  ),
  (
    "a b cccccccccccc",
    3,
    Some(2),
    TextOverflow::Ellipsis,
    40.0,
    &["a ", "b..."],
    &[(0, 1, 0), (2, 3, 0)],
  ),
  (
    "aaaaaabbbb",
    6,
    Some(2),
    TextOverflow::Ellipsis,
    40.0,
    &["aaaa", "a..."],
    &[(0, 4, 0), (4, 6, 1)],
  ),
  (
    "aaaabbbb",
    4,
    None,
    TextOverflow::Ellipsis,
    40.0,
    &["aaaa", "..."],
    &[(0, 4, 0), (4, 4, 0)],
  ),
  (
    "aaaabbbb",
    4,
    Some(5),
    TextOverflow::Ellipsis,
    10.0,
    &["a", "a", "a", "a", "."],
    &[(0, 1, 0), (1, 2, 0), (2, 3, 0), (3, 4, 0), (4, 4, 0)],
  ),
  (
    "aaaabbbb",
    4,
    Some(6),
    TextOverflow::Ellipsis,
    10.0,
    &["a", "a", "a", "a", ".", "."],
    &[
      (0, 1, 0),
      (1, 2, 0),
      (2, 3, 0),
      (3, 4, 0),
      (4, 4, 0),
      (4, 4, 0),
    ],
  ),
  (
    "aa bbbb",
    3,
    None,
    TextOverflow::Clip,
    40.0,
    &["aa "],
    &[(0, 2, 0)],
  ),
  (
    "a\u{1F642}b",
    2,
    None,
    TextOverflow::Ellipsis,
    100.0,
    &["a..."],
    &[(0, 1, 0)],
  ),
];

#[test]
fn a_text_cut_for_length_shows_the_whole_cut_text_at_every_width() {
  let style = ahem_style();
  let mut context = text_context();
  for (text, max_chars, max_lines, overflow, width, shown, reported) in LENGTH_CUTS {
    let block = laid_out(
      &mut context,
      BlockStyle {
        max_chars: Some(max_chars),
        max_lines: max_lines.and_then(core::num::NonZeroU32::new),
        overflow,
        ..BlockStyle::default()
      },
      &[run(&style, text)],
      None,
      Some(width),
    );
    let case = format!("{text:?} cut at {max_chars}, {max_lines:?} lines, {width} wide");
    assert_eq!(shown_lines(&block), shown, "{case}");
    assert_eq!(reported_lines(&block), reported, "{case}");
  }
}

#[test]
fn a_text_cut_for_length_lays_out_as_the_text_it_shows() {
  let style = ahem_style();
  let mut context = text_context();
  for text in [
    "a b cccccccccccc",
    "aaaa aaaa bb cccc",
    "aaaaaaaaaaaa",
    "a\nbb cc\ndd e",
  ] {
    for max_chars in 1..u32::try_from(text.len()).expect("fits") {
      for (overflow, dots) in [(TextOverflow::Clip, ""), (TextOverflow::Ellipsis, "...")] {
        for text_wrap in [TextWrap::Wrap, TextWrap::NoWrap] {
          if text_wrap == TextWrap::NoWrap && text.contains('\n') {
            continue;
          }
          for max_lines in [None, Some(1), Some(2), Some(3)] {
            let plain = BlockStyle {
              max_lines: max_lines.and_then(core::num::NonZeroU32::new),
              overflow,
              text_wrap,
              ..BlockStyle::default()
            };
            let limited = BlockStyle {
              max_chars: Some(max_chars),
              ..plain.clone()
            };
            let shown = format!("{}{dots}", &text[..max_chars as usize]);
            let mut cut = TextBlock::new(&mut context, limited, &[run(&style, text)], None);
            let mut whole = TextBlock::new(&mut context, plain, &[run(&style, &shown)], None);
            let case = format!("{shown:?} {text_wrap:?} {max_lines:?} {overflow:?}");
            for indent in [0.0, 5.0] {
              let widths =
                [&mut cut, &mut whole].map(|block| block.min_content_width(&mut context, indent));
              assert!(
                (widths[0] - widths[1]).abs() <= EPSILON,
                "{case}: {widths:?}"
              );
              for width in [
                None,
                Some(10.0),
                Some(30.0),
                Some(40.0),
                Some(70.0),
                Some(500.0),
              ] {
                let at = BlockConstraint::new(width, indent);
                let case = format!("{case} {width:?} {indent}");
                assert_eq!(
                  cut.commit(&mut context, at),
                  whole.commit(&mut context, at),
                  "{case}"
                );
                assert_eq!(shown_lines(&cut), shown_lines(&whole), "{case}");
              }
            }
          }
        }
      }
    }
  }
}

#[test]
fn a_source_range_of_a_text_cut_for_length_has_a_box_on_each_line_that_shows_it() {
  let style = ahem_style();
  let mut context = text_context();
  let block = laid_out(
    &mut context,
    BlockStyle {
      max_chars: Some(3),
      overflow: TextOverflow::Ellipsis,
      ..BlockStyle::default()
    },
    &[run(&style, "a b cccccccccccc")],
    None,
    Some(40.0),
  );
  let on = |top| Rect::new(Point::new(0.0, top), Size::new(10.0, 10.0));
  assert_eq!(block.range_boxes(0, 16), Some(vec![on(0.0), on(10.0)]));
  assert_eq!(block.range_boxes(3, 16), Some(Vec::new()));
  assert_eq!(block.range_boxes(3, 17), None);
  let map = block.offset_map();
  assert!(map.truncated());
  assert_eq!((map.source_len(), map.cut_byte()), (16, 3));
  assert_eq!([2, 3, 5].map(|byte| map.byte_to_unit(byte)), [2, 3, 3]);
  assert_eq!(
    [2, 3, 4].map(|unit| map.unit_to_byte_or_end(unit)),
    [Some(2), Some(3), None]
  );
}

#[test]
fn a_min_content_width_of_a_text_cut_for_length_covers_boxes_and_dots() {
  let small = ahem_style();
  let large = RunStyle {
    font_size: 20.0,
    ..ahem_style()
  };
  let mut context = text_context();
  let items = [
    run(&small, "a "),
    atom(1, 55.0, 10.0, VerticalAlign::Baseline),
    run(&small, " "),
    run(&large, "bccccccccc"),
  ];
  let style = |max_chars, max_lines| BlockStyle {
    max_chars,
    max_lines: core::num::NonZeroU32::new(max_lines),
    overflow: TextOverflow::Ellipsis,
    ..BlockStyle::default()
  };
  for (max_chars, max_lines, min) in [
    (None, 0, 200.0),
    (Some(5), 0, 80.0),
    (Some(5), 1, 80.0),
    (Some(2), 0, 30.0),
    (Some(14), 0, 200.0),
  ] {
    let mut block = TextBlock::new(&mut context, style(max_chars, max_lines), &items, None);
    assert_close(block.min_content_width(&mut context, 0.0), min);
  }
  let mut block = TextBlock::new(&mut context, style(Some(3), 0), &items, None);
  block.min_content_width(&mut context, 0.0);
  block.set_box_size(1, Size::new(75.0, 10.0), None);
  assert_close(block.min_content_width(&mut context, 0.0), 75.0);
}

#[test]
fn truncation_content_shows_only_when_the_text_cut_for_length_exceeds_the_lines() {
  let style = ahem_style();
  let mut context = text_context();
  for (max_chars, shown) in [(3, &["a b"][..]), (12, &["aXX"][..])] {
    let block = laid_out(
      &mut context,
      BlockStyle {
        max_chars: Some(max_chars),
        max_lines: core::num::NonZeroU32::new(1),
        ..BlockStyle::default()
      },
      &[run(&style, "a b cccccccccccc")],
      Some(&[run(&style, "XX")]),
      Some(40.0),
    );
    assert_eq!(shown_lines(&block), shown);
    assert_eq!(block.truncation_visible(), max_chars == 12);
  }
}

#[test]
fn maxlength_clip_at_a_line_boundary_does_not_retain_an_empty_line() {
  let style = ahem_style();
  let mut context = text_context();
  for text in ["aaaa", "aa aa"] {
    let block = laid_out(
      &mut context,
      BlockStyle {
        max_chars: Some(2),
        ..BlockStyle::default()
      },
      &[run(&style, text)],
      None,
      Some(20.0),
    );
    assert!(block.truncated());
    assert_eq!(block.lines().len(), 1);
    assert_close(block.size().height, 10.0);
    assert_close(block.size().width, 20.0);
  }
}

#[test]
fn the_earlier_of_maxlength_and_maxline_wins() {
  let style = ahem_style();
  let items = [run(&style, "aaaa aaaa aaaa")];
  let mut context = text_context();

  let maxlength_wins = laid_out(
    &mut context,
    BlockStyle {
      max_lines: core::num::NonZeroU32::new(2),
      max_chars: Some(2),
      overflow: TextOverflow::Ellipsis,
      ..BlockStyle::default()
    },
    &items,
    None,
    Some(50.0),
  );
  assert_eq!(maxlength_wins.lines().len(), 1);
  assert_eq!(reported_lines(&maxlength_wins), [(0, 2, 0)]);

  let maxline_wins = laid_out(
    &mut context,
    BlockStyle {
      max_lines: core::num::NonZeroU32::new(2),
      max_chars: Some(2000),
      overflow: TextOverflow::Ellipsis,
      ..BlockStyle::default()
    },
    &items,
    None,
    Some(50.0),
  );
  assert_eq!(maxline_wins.lines().len(), 2);
  assert_eq!(maxline_wins.lines()[1].ellipsis_count, 3);
}

#[test]
fn truncation_content_reserves_its_width_on_the_cut_line() {
  let style = ahem_style();
  let items = [run(&style, "aaaa aaaa aaaa")];
  let tail_style = ahem_style();
  let tail = [run(&tail_style, "XX")];
  let block_style = BlockStyle {
    max_lines: core::num::NonZeroU32::new(2),
    ..BlockStyle::default()
  };
  let mut context = text_context();
  let block = laid_out(&mut context, block_style, &items, Some(&tail), Some(50.0));

  assert!(block.truncated());
  assert!(block.truncation_visible());
  assert_eq!(block.lines()[1].ellipsis_count, 2);
  assert_close(block.line_advance(1), 40.0);
  let display = block.display();
  let styles = 0..u16::try_from(display.styles().len()).expect("fits");
  assert!(
    styles
      .clone()
      .any(|i| block.source_of(i) == SourceItem::Truncation(0))
  );
  assert!(
    styles
      .clone()
      .all(|i| !matches!(block.source_of(i), SourceItem::Ellipsis { .. }))
  );
}

#[test]
fn truncation_content_wider_than_the_container_is_hidden() {
  let style = ahem_style();
  let items = [run(&style, "aaaa aaaa aaaa")];
  let tail_style = ahem_style();
  let tail = [
    run(&tail_style, "XXXXX"),
    atom(9, 20.0, 10.0, VerticalAlign::Baseline),
  ];
  let block_style = BlockStyle {
    max_lines: core::num::NonZeroU32::new(2),
    overflow: TextOverflow::Ellipsis,
    ..BlockStyle::default()
  };
  let mut context = text_context();
  let block = laid_out(&mut context, block_style, &items, Some(&tail), Some(50.0));

  assert!(block.truncated());
  assert!(!block.truncation_visible());
  assert_hidden(&block, 9);
  let lines = block.lines();
  assert_eq!(lines.len(), 2);
  assert_eq!(lines[1].ellipsis_count, 4);
  let display = block.display();
  let styles = 0..u16::try_from(display.styles().len()).expect("fits");
  assert!(
    styles
      .clone()
      .all(|i| block.source_of(i) == SourceItem::Content(0))
  );
}

#[test]
fn a_box_the_line_limit_removes_from_the_truncation_content_is_hidden() {
  let style = ahem_style();
  let items = [run(&style, "aaaa aaaa")];
  let tail = [
    atom(1, 10.0, 10.0, VerticalAlign::Baseline),
    run(&style, "X\n"),
    atom(2, 10.0, 10.0, VerticalAlign::Baseline),
  ];
  let mut context = text_context();
  let block = laid_out(
    &mut context,
    BlockStyle {
      max_lines: core::num::NonZeroU32::new(1),
      ..BlockStyle::default()
    },
    &items,
    Some(&tail),
    Some(50.0),
  );

  assert!(block.truncation_visible());
  assert_eq!(visible_box(&block, 1).0, 0);
  assert_eq!(block.boxes().len(), 2, "{:?}", block.boxes());
  assert_hidden(&block, 2);
}

#[test]
fn retreating_across_a_box_hides_it() {
  let style = ahem_style();
  let items = [
    run(&style, "aaaa "),
    run(&style, "aaa"),
    atom(4, 10.0, 10.0, VerticalAlign::Baseline),
    run(&style, " aaaa"),
  ];
  let tail_style = ahem_style();
  let tail = [run(&tail_style, "XX")];
  let block_style = BlockStyle {
    max_lines: core::num::NonZeroU32::new(2),
    ..BlockStyle::default()
  };
  let mut context = text_context();
  let block = laid_out(&mut context, block_style, &items, Some(&tail), Some(50.0));

  assert!(block.truncation_visible());
  assert_hidden(&block, 4);
  assert_eq!(block.lines()[1].ellipsis_count, 2);
  assert_close(block.line_advance(1), 40.0);
}

#[test]
fn clip_cuts_at_the_line_end_without_dots() {
  let style = ahem_style();
  let items = [run(&style, "aaaa aaaa aaaa")];
  let block_style = BlockStyle {
    max_lines: core::num::NonZeroU32::new(2),
    overflow: TextOverflow::Clip,
    ..BlockStyle::default()
  };
  let mut context = text_context();
  let block = laid_out(&mut context, block_style, &items, None, Some(50.0));

  assert!(block.truncated());
  let lines = block.lines();
  assert_eq!(lines.len(), 2);
  assert_eq!(lines[1].ellipsis_count, 0);
  assert_eq!((lines[1].source_start, lines[1].source_end), (5, 9));
  let display = block.display();
  let styles = 0..u16::try_from(display.styles().len()).expect("fits");
  assert!(
    styles
      .clone()
      .all(|i| block.source_of(i) == SourceItem::Content(0))
  );
}

#[test]
fn justify_stretches_every_line_but_the_last() {
  let style = ahem_style();
  let items = [run(&style, "aa a aaa")];
  let block_style = BlockStyle {
    text_align: TextAlign::Justify,
    ..BlockStyle::default()
  };
  let mut context = text_context();
  let block = laid_out(&mut context, block_style, &items, None, Some(50.0));

  let lines = block.lines();
  assert_eq!(lines.len(), 2);
  assert_close(right_edge(block.display(), 0), 60.0);
  assert_close(right_edge(block.display(), 1), 30.0);
}

fn right_edge(layout: &parley::Layout<()>, line: usize) -> f32 {
  layout
    .get(line)
    .expect("line exists")
    .items()
    .filter_map(|item| match item {
      parley::PositionedLayoutItem::GlyphRun(run) => Some(run.offset() + run.advance()),
      parley::PositionedLayoutItem::InlineBox(_) => None,
    })
    .fold(0.0f32, f32::max)
}

#[test]
fn start_and_end_resolve_against_the_declared_direction_on_ascii_text() {
  let style = ahem_style();
  let items = [run(&style, "aa")];
  let mut context = text_context();

  for (text_align, direction, expected_offset) in [
    (TextAlign::Start, Direction::Ltr, 0.0),
    (TextAlign::Start, Direction::Rtl, 80.0),
    (TextAlign::End, Direction::Ltr, 80.0),
    (TextAlign::End, Direction::Rtl, 0.0),
    (TextAlign::Center, Direction::Ltr, 40.0),
  ] {
    let block = laid_out(
      &mut context,
      BlockStyle {
        text_align,
        direction,
        ..BlockStyle::default()
      },
      &items,
      None,
      Some(100.0),
    );
    let metrics = *block.display().get(0).expect("one line").metrics();
    assert_close(metrics.offset, expected_offset);
  }
}

#[test]
fn a_paragraph_of_only_boxes_lays_out_and_reports_units() {
  let items = [
    atom(1, 10.0, 10.0, VerticalAlign::Baseline),
    atom(2, 10.0, 12.0, VerticalAlign::Baseline),
  ];
  let mut context = text_context();
  let block = laid_out(&mut context, BlockStyle::default(), &items, None, None);

  let lines = block.lines();
  assert_eq!(lines.len(), 1);
  assert_eq!((lines[0].source_start, lines[0].source_end), (0, 2));
  let (_, first, _) = visible_box(&block, 1);
  let (_, second, _) = visible_box(&block, 2);
  assert_close(first.x, 0.0);
  assert_close(second.x, 10.0);
  assert_close(block.size().width, 20.0);
  assert_close(block.lines()[0].height, 12.0);
}

#[test]
fn a_box_wider_than_the_width_takes_its_own_line() {
  let style = ahem_style();
  let items = [
    run(&style, "aa"),
    atom(3, 30.0, 10.0, VerticalAlign::Baseline),
  ];
  let mut context = text_context();
  let block = laid_out(
    &mut context,
    BlockStyle::default(),
    &items,
    None,
    Some(25.0),
  );

  let lines = block.lines();
  assert_eq!(lines.len(), 2);
  assert_eq!((lines[0].source_start, lines[0].source_end), (0, 2));
  assert_eq!((lines[1].source_start, lines[1].source_end), (2, 3));
  let (line, _, _) = visible_box(&block, 3);
  assert_eq!(line, 1);
}

#[test]
fn nowrap_suppresses_soft_wrapping() {
  let style = ahem_style();
  let mut context = text_context();

  let soft = [run(&style, "aaaa aaaa")];
  let block = laid_out(
    &mut context,
    BlockStyle {
      text_wrap: TextWrap::NoWrap,
      ..BlockStyle::default()
    },
    &soft,
    None,
    Some(30.0),
  );
  assert_eq!(block.lines().len(), 1);
  assert_close(block.size().width, 90.0);
}

#[test]
fn text_indent_shifts_and_shortens_the_first_line_only() {
  let style = ahem_style();
  let items = [run(&style, "aaaa aaaa")];
  let mut context = text_context();
  let block = laid_out_at(
    &mut context,
    BlockStyle::default(),
    &items,
    None,
    BlockConstraint::new(Some(50.0), 10.0),
  );

  let display = block.display();
  assert_close(display.get(0).expect("first").metrics().offset, 10.0);
  assert_close(display.get(1).expect("second").metrics().offset, 0.0);
}

#[test]
fn an_indented_nowrap_line_is_ellipsized_within_the_width_after_the_indent() {
  let style = ahem_style();
  let mut context = text_context();
  for (text, indent, tail, cut, advance) in [
    ("abcdefghij", 20.0, None, 3, 60.0),
    ("abcdefg", 20.0, None, 3, 60.0),
    ("abcdef", 20.0, None, 6, 60.0),
    ("abcdefghij", -20.0, None, 10, 100.0),
    ("abcdefghij", 20.0, Some("XX"), 4, 60.0),
  ] {
    let tail = tail.map(|tail| [run(&style, tail)]);
    let block = laid_out_at(
      &mut context,
      BlockStyle {
        text_wrap: TextWrap::NoWrap,
        overflow: TextOverflow::Ellipsis,
        ..BlockStyle::default()
      },
      &[run(&style, text)],
      tail.as_ref().map(|tail| &tail[..]),
      BlockConstraint::new(Some(80.0), indent),
    );
    assert_eq!(
      (block.offset_map().cut_byte(), block.line_advance(0)),
      (cut, advance),
      "{text} {indent}"
    );
  }
}

#[test]
fn the_ellipsis_of_a_nowrap_line_fits_in_the_style_of_the_run_it_ends() {
  let large = RunStyle {
    font_size: 20.0,
    ..ahem_style()
  };
  let small = ahem_style();
  let mut context = text_context();
  for (items, cut, advance) in [
    ([run(&large, "ab"), run(&small, "cccccc")], 0, 60.0),
    ([run(&small, "abcdefg"), run(&large, "cc")], 3, 60.0),
  ] {
    let block = laid_out(
      &mut context,
      BlockStyle {
        text_wrap: TextWrap::NoWrap,
        overflow: TextOverflow::Ellipsis,
        ..BlockStyle::default()
      },
      &items,
      None,
      Some(60.0),
    );
    assert_eq!(
      (block.offset_map().cut_byte(), block.line_advance(0)),
      (cut, advance)
    );
  }
}

#[test]
fn a_nowrap_line_cut_for_length_fits_the_width_in_the_style_of_the_run_it_ends() {
  let large = RunStyle {
    font_size: 30.0,
    ..ahem_style()
  };
  let small = ahem_style();
  let mut context = text_context();
  for (rest, width, cut, advance) in [
    ("cccccccc", 100.0, 0, 90.0),
    ("cccccccc", 120.0, 1, 120.0),
    ("cccccccc", 150.0, 2, 150.0),
    ("c", 100.0, 0, 90.0),
  ] {
    let block = laid_out(
      &mut context,
      BlockStyle {
        text_wrap: TextWrap::NoWrap,
        overflow: TextOverflow::Ellipsis,
        max_chars: Some(2),
        ..BlockStyle::default()
      },
      &[run(&large, "ab"), run(&small, rest)],
      None,
      Some(width),
    );
    assert_eq!(
      (block.offset_map().cut_byte(), block.line_advance(0)),
      (cut, advance),
      "{rest} in {width}"
    );
  }
}

#[test]
fn content_widths_cover_words_and_boxes() {
  let style = ahem_style();
  let mut context = text_context();

  let words = laid_out(
    &mut context,
    BlockStyle::default(),
    &[run(&style, "aaaa aa")],
    None,
    None,
  );
  let widths = words.content_widths();
  assert_close(widths.min, 40.0);
  assert_close(widths.max, 70.0);

  let with_box = laid_out(
    &mut context,
    BlockStyle::default(),
    &[
      run(&style, "aaaa aa"),
      atom(1, 55.0, 10.0, VerticalAlign::Baseline),
    ],
    None,
    None,
  );
  assert_close(with_box.content_widths().min, 55.0);
}

#[test]
fn resizing_a_box_rebreaks_into_the_same_geometry_as_a_fresh_build() {
  let style = ahem_style();
  let small = [
    run(&style, "aaaa "),
    atom(5, 10.0, 10.0, VerticalAlign::Baseline),
    run(&style, " aaaa"),
  ];
  let grown = [
    run(&style, "aaaa "),
    InlineItem::Box(InlineBoxSpec {
      id: 5,
      size: Size::new(25.0, 25.0),
      baseline: Some(20.0),
      vertical_align: VerticalAlign::Baseline,
    }),
    run(&style, " aaaa"),
  ];
  let mut context = text_context();

  let mut resized = TextBlock::new(&mut context, BlockStyle::default(), &small, None);
  resized.commit(&mut context, BlockConstraint::new(Some(50.0), 0.0));
  resized.set_box_size(5, Size::new(25.0, 25.0), Some(20.0));
  resized.commit(&mut context, BlockConstraint::new(Some(50.0), 0.0));

  let fresh = laid_out(
    &mut context,
    BlockStyle::default(),
    &grown,
    None,
    Some(50.0),
  );

  assert_eq!(resized.lines(), fresh.lines());
  assert_eq!(resized.boxes(), fresh.boxes());
  assert_close(resized.size().width, fresh.size().width);
  assert_close(resized.size().height, fresh.size().height);
}

#[test]
fn max_chars_zero_cuts_everything() {
  let style = ahem_style();
  let items = [run(&style, "aaaa")];
  let mut context = text_context();

  let ellipsis = laid_out(
    &mut context,
    BlockStyle {
      max_chars: Some(0),
      overflow: TextOverflow::Ellipsis,
      ..BlockStyle::default()
    },
    &items,
    None,
    None,
  );
  assert!(ellipsis.truncated());
  assert_eq!(ellipsis.lines().len(), 1);
  assert_close(ellipsis.size().width, 30.0);

  let clip = laid_out(
    &mut context,
    BlockStyle {
      max_chars: Some(0),
      ..BlockStyle::default()
    },
    &items,
    None,
    None,
  );
  assert!(clip.truncated());
  assert_eq!(clip.lines(), []);
  assert_eq!(clip.size(), Size::new(0.0, 0.0));

  let beyond = laid_out(
    &mut context,
    BlockStyle {
      max_chars: Some(4),
      ..BlockStyle::default()
    },
    &items,
    None,
    None,
  );
  assert!(!beyond.truncated());
}

#[test]
fn a_maxlength_cut_inside_a_surrogate_pair_rounds_down() {
  let style = ahem_style();
  let items = [run(&style, "a🙂b")];
  let mut context = text_context();
  let block = laid_out(
    &mut context,
    BlockStyle {
      max_chars: Some(2),
      overflow: TextOverflow::Ellipsis,
      ..BlockStyle::default()
    },
    &items,
    None,
    None,
  );

  assert!(block.truncated());
  assert_eq!(
    (block.lines()[0].source_start, block.lines()[0].source_end),
    (0, 1)
  );
}

#[test]
fn content_that_exactly_fills_max_lines_is_not_truncated() {
  let style = ahem_style();
  let mut context = text_context();

  let trailing_break = laid_out(
    &mut context,
    BlockStyle {
      max_lines: core::num::NonZeroU32::new(2),
      overflow: TextOverflow::Ellipsis,
      ..BlockStyle::default()
    },
    &[raw(&style, "a\nb\n")],
    None,
    Some(100.0),
  );
  assert!(!trailing_break.truncated());
  assert_eq!(trailing_break.lines().len(), 2);
  assert_eq!(trailing_break.lines()[1].ellipsis_count, 0);

  let single = laid_out(
    &mut context,
    BlockStyle {
      max_lines: core::num::NonZeroU32::new(1),
      overflow: TextOverflow::Ellipsis,
      ..BlockStyle::default()
    },
    &[raw(&style, "a\n")],
    None,
    None,
  );
  assert!(!single.truncated());
  assert_close(single.size().width, 10.0);

  let hanging = laid_out(
    &mut context,
    BlockStyle {
      max_lines: core::num::NonZeroU32::new(1),
      overflow: TextOverflow::Ellipsis,
      ..BlockStyle::default()
    },
    &[run(&style, "aaaa ")],
    None,
    Some(40.0),
  );
  assert!(!hanging.truncated());
  assert_eq!(hanging.lines().len(), 1);
}

#[test]
fn a_box_left_past_max_lines_still_counts_as_overflow() {
  let style = ahem_style();
  let mut context = text_context();
  let items = [
    run(&style, "aaa"),
    atom(4, 10.0, 10.0, VerticalAlign::Baseline),
  ];
  let block = laid_out(
    &mut context,
    BlockStyle {
      max_lines: core::num::NonZeroU32::new(1),
      overflow: TextOverflow::Ellipsis,
      ..BlockStyle::default()
    },
    &items,
    None,
    Some(30.0),
  );

  assert!(block.truncated());
  assert_hidden(&block, 4);
  assert_eq!(block.lines().len(), 1);
  assert_eq!(block.lines()[0].ellipsis_count, 3);
}

#[test]
fn a_cut_between_adjacent_boxes_keeps_the_earlier_one() {
  let style = ahem_style();
  let items = [
    run(&style, "a"),
    atom(1, 10.0, 10.0, VerticalAlign::Baseline),
    atom(2, 10.0, 10.0, VerticalAlign::Baseline),
  ];
  let mut context = text_context();
  let block = laid_out(
    &mut context,
    BlockStyle {
      max_chars: Some(2),
      overflow: TextOverflow::Ellipsis,
      ..BlockStyle::default()
    },
    &items,
    None,
    None,
  );

  let (_, origin, _) = visible_box(&block, 1);
  assert_close(origin.x, 10.0);
  assert_hidden(&block, 2);
  assert_eq!(reported_lines(&block), [(0, 2, 0)]);
}

#[test]
fn a_box_directly_before_the_cut_survives_it() {
  let style = ahem_style();
  let items = [
    run(&style, "ab"),
    atom(9, 10.0, 10.0, VerticalAlign::Baseline),
    run(&style, "cd"),
  ];
  let mut context = text_context();
  let block = laid_out(
    &mut context,
    BlockStyle {
      max_chars: Some(3),
      overflow: TextOverflow::Ellipsis,
      ..BlockStyle::default()
    },
    &items,
    None,
    None,
  );

  let (_, origin, _) = visible_box(&block, 9);
  assert_close(origin.x, 20.0);
  assert_eq!(reported_lines(&block), [(0, 3, 0)]);
  assert!(
    !block
      .boxes()
      .iter()
      .any(|placed| matches!(placed, PlacedBox::Hidden { .. })),
    "no box is hidden by this cut",
  );
}

#[test]
fn truncation_content_never_shows_on_a_pure_maxlength_cut() {
  let style = ahem_style();
  let items = [run(&style, "aaaa aaaa")];
  let tail_style = ahem_style();
  let tail = [
    run(&tail_style, "XX"),
    atom(9, 10.0, 10.0, VerticalAlign::Baseline),
  ];
  let mut context = text_context();
  let block = laid_out(
    &mut context,
    BlockStyle {
      max_chars: Some(4),
      overflow: TextOverflow::Ellipsis,
      ..BlockStyle::default()
    },
    &items,
    Some(&tail),
    None,
  );

  assert!(block.truncated());
  assert!(!block.truncation_visible());
  assert_hidden(&block, 9);
  assert_close(block.size().width, 40.0);
}

#[test]
fn an_untruncated_block_reports_its_truncation_boxes_hidden() {
  let style = ahem_style();
  let items = [run(&style, "aaaa")];
  let tail_style = ahem_style();
  let tail = [
    run(&tail_style, "XX"),
    atom(9, 10.0, 10.0, VerticalAlign::Baseline),
  ];
  let mut context = text_context();
  let block = laid_out(
    &mut context,
    BlockStyle::default(),
    &items,
    Some(&tail),
    None,
  );

  assert!(!block.truncated());
  assert!(!block.truncation_visible());
  assert_hidden(&block, 9);
}

#[test]
fn an_empty_block_lays_out_to_nothing() {
  let mut context = text_context();
  let block = laid_out(
    &mut context,
    BlockStyle {
      max_lines: core::num::NonZeroU32::new(1),
      ..BlockStyle::default()
    },
    &[],
    None,
    Some(50.0),
  );

  assert_eq!(block.lines(), []);
  assert_eq!(block.boxes(), []);
  assert_close(block.size().width, 0.0);
  assert_close(block.size().height, 0.0);
  assert_eq!(block.first_baseline(), None);
  assert!(!block.truncated());
}

#[test]
fn an_empty_block_that_keeps_a_strut_line_lays_out_one_empty_line() {
  let mut context = text_context();
  let strut = RunStyle {
    line_height: crate::layout_engine::text::paragraph::LineHeight::Px(24.0),
    ..ahem_style()
  };
  for max_lines in [None, core::num::NonZeroU32::new(1)] {
    for max_chars in [None, Some(0)] {
      for text_wrap in [TextWrap::Wrap, TextWrap::NoWrap] {
        let style = BlockStyle {
          strut: Some(strut.clone()),
          strut_line_when_empty: true,
          max_lines,
          max_chars,
          text_wrap,
          overflow: TextOverflow::Ellipsis,
          ..BlockStyle::default()
        };
        let empty = run(&strut, "");
        for items in [&[][..], &[empty][..]] {
          let block = laid_out(&mut context, style.clone(), items, None, Some(50.0));
          let [line] = block.lines() else {
            panic!("one line expected, got {:?}", block.lines())
          };
          assert_eq!((line.source_start, line.source_end), (0, 0));
          assert_eq!(line.ellipsis_count, 0);
          assert_close(line.top, 0.0);
          assert_close(line.height, 24.0);
          assert_close(line.baseline, 15.0);
          assert_close(block.size().width, 0.0);
          assert_close(block.size().height, 24.0);
          assert_eq!(block.first_baseline(), Some(15.0));
          assert_eq!(block.last_baseline(), Some(15.0));
          assert!(!block.truncated());
          assert_eq!(block.boxes(), []);
          for index in 0..block.style_count() {
            assert_eq!(
              block.source_of(u16::try_from(index).unwrap()),
              SourceItem::Strut
            );
          }
          assert_eq!(
            block.range_boxes(0, 0),
            Some(vec![Rect::new(Point::new(0.0, 0.0), Size::new(0.0, 24.0))])
          );
          assert_eq!(block.range_boxes(0, 1), None);
          let widths = block.content_widths();
          assert_eq!((widths.min, widths.max), (0.0, 0.0));
        }
      }
    }
  }

  let block = laid_out(
    &mut context,
    BlockStyle {
      strut_line_when_empty: true,
      ..BlockStyle::default()
    },
    &[],
    None,
    Some(50.0),
  );
  assert_eq!(block.lines().len(), 1);
  assert_close(block.size().width, 0.0);
}

#[test]
fn the_empty_strut_line_aligns_as_a_zero_wide_line() {
  let mut context = text_context();
  let strut = ahem_style();
  for (text_align, direction, expected) in [
    (TextAlign::Start, Direction::Ltr, 0.0),
    (TextAlign::Left, Direction::Ltr, 0.0),
    (TextAlign::Center, Direction::Ltr, 95.0),
    (TextAlign::Right, Direction::Ltr, 190.0),
    (TextAlign::End, Direction::Ltr, 190.0),
    (TextAlign::Justify, Direction::Ltr, 0.0),
    (TextAlign::End, Direction::Rtl, 0.0),
  ] {
    let style = BlockStyle {
      strut: Some(strut.clone()),
      strut_line_when_empty: true,
      text_align,
      direction,
      ..BlockStyle::default()
    };
    let block = laid_out(&mut context, style, &[], None, Some(190.0));
    let layout = block.display();
    let line = layout.get(0).expect("the one line");
    assert_close(line.metrics().offset, expected);
    let caret = parley::Cursor::from_byte_index(layout, 0, parley::Affinity::Downstream)
      .geometry(layout, 1.0);
    assert!((caret.x0 - f64::from(expected)).abs() <= f64::from(EPSILON));
    assert_close(block.size().width, 0.0);
  }
}

#[test]
fn the_strut_line_is_only_for_empty_content() {
  let style = ahem_style();
  let mut context = text_context();
  let keeping = BlockStyle {
    strut: Some(style.clone()),
    strut_line_when_empty: true,
    ..BlockStyle::default()
  };
  let block = laid_out(
    &mut context,
    keeping.clone(),
    &[run(&style, "aa")],
    None,
    Some(50.0),
  );
  assert_eq!(block.lines().len(), 1);
  assert_eq!(block.size(), Size::new(20.0, 10.0));
  let block = laid_out(
    &mut context,
    keeping.clone(),
    &[run(&style, "a\n")],
    None,
    Some(50.0),
  );
  assert_eq!(block.lines().len(), 2);
  for (keeps, lines, height) in [(true, 1, 10.0), (false, 0, 0.0)] {
    let block = laid_out(
      &mut context,
      BlockStyle {
        max_chars: Some(0),
        strut_line_when_empty: keeps,
        ..keeping.clone()
      },
      &[run(&style, "abc")],
      None,
      Some(50.0),
    );
    assert!(block.truncated());
    assert_eq!(block.lines().len(), lines, "keeps {keeps}");
    assert_eq!(block.size(), Size::new(0.0, height), "keeps {keeps}");
  }

  let block = laid_out(
    &mut context,
    BlockStyle {
      strut: Some(style),
      ..BlockStyle::default()
    },
    &[],
    None,
    Some(50.0),
  );
  assert_eq!(block.lines(), []);
  assert_close(block.size().height, 0.0);
}

#[test]
fn the_paragraph_direction_is_detected_from_the_content() {
  let style = ahem_style();
  let mut context = text_context();

  let hebrew = laid_out(
    &mut context,
    BlockStyle::default(),
    &[run(&style, "אב")],
    None,
    Some(100.0),
  );
  assert!(hebrew.display().is_rtl());

  let ascii = laid_out(
    &mut context,
    BlockStyle::default(),
    &[run(&style, "ab")],
    None,
    Some(100.0),
  );
  assert!(!ascii.display().is_rtl());

  let left = laid_out(
    &mut context,
    BlockStyle {
      text_align: TextAlign::Start,
      direction: Direction::Ltr,
      ..BlockStyle::default()
    },
    &[run(&style, "אב")],
    None,
    Some(100.0),
  );
  let right = laid_out(
    &mut context,
    BlockStyle {
      text_align: TextAlign::Start,
      direction: Direction::Rtl,
      ..BlockStyle::default()
    },
    &[run(&style, "אב")],
    None,
    Some(100.0),
  );
  let left_offset = left.display().get(0).expect("one line").metrics().offset;
  let right_offset = right.display().get(0).expect("one line").metrics().offset;
  assert_close(left_offset, 0.0);
  assert!(
    right_offset > left_offset + 20.0,
    "declared Rtl right-aligns the detected-RTL line",
  );
}

#[test]
fn content_widths_track_box_resizes_and_survive_justification() {
  let style = ahem_style();
  let mut context = text_context();

  let items = [
    run(&style, "aaaa aa"),
    atom(1, 10.0, 10.0, VerticalAlign::Baseline),
  ];
  let mut block = TextBlock::new(&mut context, BlockStyle::default(), &items, None);
  block.commit(&mut context, BlockConstraint::new(None, 0.0));
  assert_close(block.content_widths().min, 40.0);
  block.set_box_size(1, Size::new(55.0, 10.0), None);
  block.commit(&mut context, BlockConstraint::new(None, 0.0));
  assert_close(block.content_widths().min, 55.0);

  let mut justified = TextBlock::new(
    &mut context,
    BlockStyle {
      text_align: TextAlign::Justify,
      ..BlockStyle::default()
    },
    &[run(&style, "aa aa aa")],
    None,
  );
  justified.commit(&mut context, BlockConstraint::new(Some(70.0), 0.0));
  assert_close(justified.content_widths().max, 80.0);
  justified.commit(&mut context, BlockConstraint::new(Some(60.0), 0.0));
  assert_close(justified.content_widths().max, 80.0);
}

#[test]
fn a_maxlength_cut_on_a_wrapped_box_keeps_the_dots() {
  let style = ahem_style();
  let items = [
    run(&style, "aa"),
    atom(5, 10.0, 10.0, VerticalAlign::Baseline),
    run(&style, "bb"),
  ];
  let mut context = text_context();
  let block = laid_out(
    &mut context,
    BlockStyle {
      max_chars: Some(2),
      overflow: TextOverflow::Ellipsis,
      ..BlockStyle::default()
    },
    &items,
    None,
    Some(20.0),
  );

  assert!(block.truncated());
  assert_hidden(&block, 5);
  assert_eq!(shown_lines(&block), ["aa", "..", "."]);
  assert_eq!(reported_lines(&block), [(0, 2, 0), (2, 2, 0), (2, 2, 0)]);
  let display = block.display();
  let styles = 0..u16::try_from(display.styles().len()).expect("fits");
  assert!(
    styles
      .clone()
      .any(|i| matches!(block.source_of(i), SourceItem::Ellipsis { .. }))
  );
}

#[test]
fn a_wrapped_box_does_not_widen_the_dots_back_off() {
  let style = ahem_style();
  let items = [
    run(&style, "aaaa"),
    atom(5, 10.0, 10.0, VerticalAlign::Baseline),
    run(&style, "bb"),
  ];
  let mut context = text_context();
  let block = laid_out(
    &mut context,
    BlockStyle {
      max_lines: core::num::NonZeroU32::new(1),
      overflow: TextOverflow::Ellipsis,
      ..BlockStyle::default()
    },
    &items,
    None,
    Some(40.0),
  );

  assert!(block.truncated());
  let lines = block.lines();
  assert_eq!(lines.len(), 1);
  assert_eq!((lines[0].source_start, lines[0].source_end), (0, 4));
  assert_eq!(lines[0].ellipsis_count, 3);
  assert_close(block.line_advance(0), 40.0);
  assert_hidden(&block, 5);
}

#[test]
fn the_fitting_walk_removes_at_least_two_units() {
  let style = ahem_style();
  let items = [run(&style, "aaaa aaaa aaaa")];
  let tail_style = ahem_style();
  let tail = [run(&tail_style, "X")];
  let mut context = text_context();
  let block = laid_out(
    &mut context,
    BlockStyle {
      max_lines: core::num::NonZeroU32::new(2),
      ..BlockStyle::default()
    },
    &items,
    Some(&tail),
    Some(50.0),
  );

  assert!(block.truncation_visible());
  assert_eq!(block.lines()[1].ellipsis_count, 2);
  assert_close(block.line_advance(1), 30.0);
}

#[test]
fn a_remembered_constraint_costs_no_break() {
  let style = ahem_style();
  let items = [run(&style, "aaaa bbbb cccc dddd")];
  let mut context = text_context();
  let mut block = TextBlock::new(&mut context, BlockStyle::default(), &items, None);

  let wide = BlockConstraint::new(Some(200.0), 0.0);
  let first = block.probe(&mut context, wide);
  let after_first = block.break_count();
  let again = block.probe(&mut context, wide);

  assert_eq!(first, again);
  assert_eq!(
    block.break_count(),
    after_first,
    "a repeat of a remembered constraint must not re-enter parley"
  );
}

#[test]
fn the_memo_absorbs_the_constraint_cycle_a_container_produces() {
  let style = ahem_style();
  let items = [run(&style, "aaaa bbbb cccc dddd")];
  let mut context = text_context();
  let mut block = TextBlock::new(&mut context, BlockStyle::default(), &items, None);

  let cycle = [
    BlockConstraint::new(None, 0.0),
    BlockConstraint::new(Some(40.0), 0.0),
    BlockConstraint::new(Some(120.0), 0.0),
  ];
  for constraint in cycle {
    block.probe(&mut context, constraint);
  }
  let after_cold = block.break_count();

  for constraint in [cycle[0], cycle[2], cycle[1], cycle[0]] {
    block.probe(&mut context, constraint);
  }
  assert_eq!(
    block.break_count(),
    after_cold,
    "three remembered constraints must absorb the cycle a container asks in"
  );
}

#[test]
fn a_commit_is_never_served_from_the_memo() {
  let style = ahem_style();
  let items = [run(&style, "aaaa bbbb cccc")];
  let mut context = text_context();
  let mut block = TextBlock::new(&mut context, BlockStyle::default(), &items, None);

  let narrow = BlockConstraint::new(Some(40.0), 0.0);
  let wide = BlockConstraint::new(None, 0.0);

  let probed = block.probe(&mut context, narrow);
  block.probe(&mut context, wide);
  let after_probes = block.break_count();

  let committed = block.commit(&mut context, narrow);
  assert!(
    block.break_count() > after_probes,
    "a commit must re-break when the retained layout sits at another constraint"
  );
  assert_eq!(
    committed, probed,
    "and it must land on the same answer the probe reported"
  );
  assert!(block.has_committed());
  assert!(!block.is_probe_dirty());

  let settled = block.break_count();
  block.commit(&mut context, narrow);
  assert_eq!(block.break_count(), settled);
}

#[test]
fn a_probe_that_never_commits_is_handed_back_to_its_committed_break() {
  let style = ahem_style();
  let items = [run(&style, "aaaa bbbb cccc dddd")];
  let mut context = text_context();
  let mut block = TextBlock::new(&mut context, BlockStyle::default(), &items, None);

  let used = BlockConstraint::new(Some(80.0), 0.0);
  let committed = block.commit(&mut context, used);
  let committed_lines = block.lines().len();

  block.probe(&mut context, BlockConstraint::new(None, 0.0));
  assert!(
    block.is_probe_dirty(),
    "a probe away from the committed constraint owes a restore"
  );

  assert!(block.restore_committed(&mut context));
  assert!(!block.is_probe_dirty());
  assert_eq!(block.size(), committed.size);
  assert_eq!(block.lines().len(), committed_lines);
  assert!(
    !block.restore_committed(&mut context),
    "a block already at its committed constraint restores nothing"
  );
}

#[test]
fn a_block_reports_no_commit_until_one_has_happened() {
  let style = ahem_style();
  let items = [run(&style, "aaaa")];
  let mut context = text_context();
  let mut block = TextBlock::new(&mut context, BlockStyle::default(), &items, None);

  assert!(!block.has_committed());
  assert!(
    !block.is_probe_dirty(),
    "with nothing committed there is nothing to be dirty against"
  );

  block.probe(&mut context, BlockConstraint::new(Some(40.0), 0.0));
  assert!(
    !block.has_committed(),
    "a probe must not make a block look painted"
  );

  block.commit(&mut context, BlockConstraint::new(Some(40.0), 0.0));
  assert!(block.has_committed());
}

#[test]
fn re_asserting_an_unchanged_box_size_costs_nothing() {
  let style = ahem_style();
  let items = [
    run(&style, "aa"),
    InlineItem::Box(InlineBoxSpec {
      id: 1,
      size: Size::new(10.0, 10.0),
      baseline: None,
      vertical_align: VerticalAlign::Baseline,
    }),
  ];
  let mut context = text_context();
  let mut block = TextBlock::new(&mut context, BlockStyle::default(), &items, None);

  let constraint = BlockConstraint::new(Some(100.0), 0.0);
  block.commit(&mut context, constraint);
  let after_commit = block.break_count();

  block.set_box_size(1, Size::new(10.0, 10.0), None);
  block.probe(&mut context, constraint);
  assert_eq!(
    block.break_count(),
    after_commit,
    "a host re-asserting the same box size must not defeat the memo"
  );
  assert!(!block.is_probe_dirty());

  block.set_box_size(1, Size::new(30.0, 10.0), None);
  assert!(
    block.has_committed(),
    "a resized atom is not an unpainted block"
  );
  assert!(block.is_probe_dirty(), "and it owes a re-layout");
}

#[test]
fn min_content_width_accounts_for_a_resized_atom() {
  let style = ahem_style();
  let items = [
    run(&style, "aa"),
    InlineItem::Box(InlineBoxSpec {
      id: 1,
      size: Size::new(10.0, 10.0),
      baseline: None,
      vertical_align: VerticalAlign::Baseline,
    }),
  ];
  let mut context = text_context();
  let mut block = TextBlock::new(&mut context, BlockStyle::default(), &items, None);

  let cold = block.min_content_width(&mut context, 0.0);
  block.set_box_size(1, Size::new(80.0, 10.0), None);
  let after = block.min_content_width(&mut context, 0.0);

  assert!(
    after > cold,
    "a wider unbreakable atom raises the min-content width: {cold} -> {after}"
  );
}

fn pre<'src>(style: &'src RunStyle, text: &'src str) -> InlineItem<'src> {
  InlineItem::Run(TextRunItem {
    text,
    style,
    white_space: WhiteSpaceCollapse::Preserve,
    text_security: TextSecurity::None,
  })
}

fn only_box(block: &TextBlock, start: u32, end: u32) -> Rect<f32> {
  let boxes = block.range_boxes(start, end).expect("a valid range");
  assert_eq!(boxes.len(), 1, "one line's worth of [{start}, {end})");
  boxes[0]
}

#[test]
fn a_truncated_display_keeps_the_tab_stops() {
  let style = ahem_style();
  let mut context = text_context();
  let block = laid_out(
    &mut context,
    BlockStyle {
      max_chars: Some(2),
      overflow: TextOverflow::Ellipsis,
      ..BlockStyle::default()
    },
    &[pre(&style, "\tabc")],
    None,
    None,
  );
  assert!(block.truncated());
  assert_close(only_box(&block, 1, 2).origin.x, 20.0);
  assert_close(block.size().width, 60.0);
}

#[test]
fn the_last_baseline_is_the_last_reported_line_s() {
  let style = ahem_style();
  let mut context = text_context();

  let one = laid_out(
    &mut context,
    BlockStyle::default(),
    &[run(&style, "aaaa")],
    None,
    None,
  );
  assert_eq!(one.last_baseline(), Some(8.0));
  assert_eq!(one.last_baseline(), one.first_baseline());

  let mut block = TextBlock::new(
    &mut context,
    BlockStyle::default(),
    &[run(&style, "aaaa bbbb cccc")],
    None,
  );
  let metrics = block.commit(&mut context, BlockConstraint::new(Some(50.0), 0.0));
  assert_eq!(block.lines().len(), 3);
  assert_eq!(metrics.first_baseline, Some(8.0));
  assert_eq!(metrics.last_baseline, Some(28.0));
  assert_eq!(block.last_baseline(), Some(28.0));

  let clamped = laid_out(
    &mut context,
    BlockStyle {
      max_lines: core::num::NonZeroU32::new(2),
      ..BlockStyle::default()
    },
    &[run(&style, "aaaa bbbb cccc")],
    None,
    Some(50.0),
  );
  assert_eq!(clamped.lines().len(), 2);
  assert_eq!(clamped.last_baseline(), Some(18.0));

  let empty = laid_out(&mut context, BlockStyle::default(), &[], None, Some(50.0));
  assert_eq!(empty.last_baseline(), None);
}

#[test]
fn the_strut_is_the_root_inline_box_every_line_starts_with() {
  let small = RunStyle {
    font_size: 5.0,
    ..ahem_style()
  };
  let with_strut = BlockStyle {
    strut: Some(ahem_style()),
    ..BlockStyle::default()
  };
  let mut context = text_context();
  let block = laid_out(
    &mut context,
    with_strut.clone(),
    &[run(&small, "aa")],
    None,
    None,
  );
  assert_close(block.lines()[0].height, 10.0);
  assert_close(block.lines()[0].baseline, 8.0);
  let block = laid_out(
    &mut context,
    BlockStyle::default(),
    &[run(&small, "aa")],
    None,
    None,
  );
  assert_close(block.lines()[0].height, 5.0);

  let items = [atom(1, 10.0, 6.0, VerticalAlign::Baseline)];
  let block = laid_out(&mut context, with_strut, &items, None, None);
  assert_close(block.lines()[0].height, 10.0);
  assert_close(block.lines()[0].baseline, 8.0);
  let (_, origin, _) = visible_box(&block, 1);
  assert_close(origin.y, 2.0);
  let block = laid_out(&mut context, BlockStyle::default(), &items, None, None);
  assert_close(block.lines()[0].height, 6.0);
}

#[test]
fn preserved_runs_keep_spaces_and_their_forced_breaks() {
  let mut context = text_context();
  let style = ahem_style();
  for (text, width, lines) in [
    ("a  b", 40.0, 1),
    ("a\nb", 10.0, 2),
    ("a \nb", 10.0, 2),
    ("a\r\nb", 10.0, 2),
    ("a\rb", 30.0, 1),
  ] {
    let block = laid_out(
      &mut context,
      BlockStyle::default(),
      &[pre(&style, text)],
      None,
      Some(200.0),
    );
    assert_eq!(block.lines().len(), lines, "{text:?}");
    assert_close(block.size().width, width);
    assert_eq!(
      block.offset_map().display_text().len(),
      text.len(),
      "{text:?}"
    );
  }
}

#[test]
fn a_verbatim_offset_map_walks_units_and_bytes_together() {
  let mut context = text_context();
  let style = ahem_style();
  let text = "a  b\tc😀d";
  let block = laid_out(
    &mut context,
    BlockStyle::default(),
    &[run(&style, text)],
    None,
    Some(400.0),
  );
  let map = block.offset_map();
  assert_eq!(map.display_text().len(), text.len());
  assert_eq!(map.source_len(), 9);
  assert!(!map.truncated());
  assert_eq!(map.cut_byte(), text.len());
  let mut unit = 0;
  for (byte, character) in text.char_indices() {
    assert_eq!(map.unit_to_byte(unit), Some(byte), "unit {unit}");
    assert_eq!(map.byte_to_unit(byte), unit, "byte {byte}");
    assert_eq!(map.unit_before(byte), unit, "byte {byte}");
    unit += u32::try_from(character.len_utf16()).unwrap();
  }
  assert_eq!(map.unit_to_byte(7), Some(6));
  assert_eq!(map.unit_to_byte(9), None, "the end has no character");
  assert_eq!(map.unit_to_byte_or_end(9), Some(text.len()));
  assert_eq!(map.unit_to_byte_or_end(10), None);
  assert_eq!(map.byte_to_unit(text.len()), 9);
  assert_eq!(map.unit_before(text.len()), 9);
}

#[test]
fn a_truncated_offset_map_reports_its_cut() {
  let mut context = text_context();
  let style = ahem_style();
  let block = laid_out(
    &mut context,
    BlockStyle {
      max_lines: core::num::NonZeroU32::new(1),
      overflow: TextOverflow::Ellipsis,
      ..BlockStyle::default()
    },
    &[run(&style, "aaaa bbbb cccc")],
    None,
    Some(60.0),
  );
  assert!(block.truncated());
  let map = block.offset_map();
  assert!(map.truncated());
  assert!(map.cut_byte() < map.display_text().len());
  assert_eq!(map.unit_to_byte(0), Some(0));
  assert_eq!(
    map.unit_to_byte(12),
    Some(12),
    "past the cut: a content byte"
  );
}

#[test]
fn a_justified_clamp_frees_unjustified_width_for_the_truncation_content() {
  let mut context = text_context();
  let style = ahem_style();
  let block = laid_out(
    &mut context,
    BlockStyle {
      max_lines: core::num::NonZeroU32::new(1),
      text_align: TextAlign::Justify,
      ..BlockStyle::default()
    },
    &[run(&style, "aa bb cc")],
    Some(&[atom(9, 32.0, 10.0, VerticalAlign::Baseline)]),
    Some(55.0),
  );
  assert!(block.truncation_visible());
  let lines = block.lines();
  assert_eq!(lines.len(), 1);
  assert_eq!((lines[0].source_start, lines[0].source_end), (0, 5));
  assert_eq!(lines[0].ellipsis_count, 4, "cut after the first `a`");
}

#[test]
fn an_atomic_box_is_its_object_in_the_offset_map() {
  let mut context = text_context();
  let style = ahem_style();
  let block = laid_out(
    &mut context,
    BlockStyle::default(),
    &[
      run(&style, "ab"),
      atom(1, 10.0, 10.0, VerticalAlign::Baseline),
      run(&style, "cd"),
    ],
    None,
    Some(400.0),
  );
  let map = block.offset_map();
  assert_eq!(map.display_text(), "abcd");
  assert_eq!(map.source_len(), 5);
  assert!(!map.truncated());
  assert_eq!(map.cut_byte(), 7, "the text and the box's object");
  let layout = block.display();
  for (unit, byte) in [(0, 0), (1, 1), (2, 2), (3, 5), (4, 6)] {
    assert_eq!(map.unit_to_byte(unit), Some(byte), "unit {unit}");
    assert_eq!(map.byte_to_unit(byte), unit, "byte {byte}");
    let cluster = parley::Cluster::from_byte_index(layout, byte).expect("a cluster");
    assert_eq!(cluster.text_range().start, byte, "unit {unit}");
  }
  assert_eq!(map.unit_to_byte_or_end(5), Some(7));
  assert_eq!(map.byte_to_unit(3), 2);
  assert_eq!(map.byte_to_unit(7), 5);
  for (byte, unit) in [(2, 2), (3, 2), (5, 3), (6, 4), (7, 5)] {
    assert_eq!(map.unit_before(byte), unit, "byte {byte}");
  }
}

#[test]
fn the_offset_map_of_a_cut_between_trailing_boxes_is_truncated() {
  let mut context = text_context();
  let style = ahem_style();
  let boxes = [1, 2].map(|id| atom(id, 10.0, 10.0, VerticalAlign::Baseline));
  let text = [run(&style, "a"), boxes[0], boxes[1]];
  for (items, max_chars, truncated, cut) in [
    (&boxes[..], 1, true, 3),
    (&boxes[..], 2, false, 6),
    (&text[..], 2, true, 4),
  ] {
    let block = laid_out(
      &mut context,
      BlockStyle {
        max_chars: Some(max_chars),
        ..BlockStyle::default()
      },
      items,
      None,
      None,
    );
    let map = block.offset_map();
    assert_eq!(block.truncated(), truncated);
    assert_eq!(map.truncated(), truncated);
    assert_eq!(map.cut_byte(), cut);
  }
}

#[test]
fn the_end_of_the_offset_map_is_after_its_trailing_boxes() {
  let mut context = text_context();
  let style = ahem_style();
  let boxes = [1, 2].map(|id| atom(id, 10.0, 10.0, VerticalAlign::Baseline));
  let items = [run(&style, "a"), boxes[0], boxes[1]];
  let block = laid_out(&mut context, BlockStyle::default(), &items, None, None);
  let map = block.offset_map();
  let bytes = [0, 1, 4, 7];
  assert_eq!(
    [0, 1, 2, 3].map(|unit| map.unit_to_byte_or_end(unit)),
    bytes.map(Some)
  );
  assert_eq!(bytes.map(|byte| map.byte_to_unit(byte)), [0, 1, 2, 3]);
}

#[test]
fn a_first_line_offset_map_shows_no_unit_past_its_line() {
  let mut context = text_context();
  let style = ahem_style();
  let block = laid_out(
    &mut context,
    BlockStyle {
      text_wrap: TextWrap::NoWrap,
      ..BlockStyle::default()
    },
    &[run(&style, "ab\ncd")],
    None,
    Some(400.0),
  );
  let map = block.offset_map();
  assert_eq!(map.display_text(), "ab\n");
  assert_eq!(map.source_len(), 5);
  assert_eq!(map.unit_to_byte(2), Some(2));
  assert_eq!(map.unit_to_byte_or_end(3), Some(3));
  assert_eq!(map.unit_to_byte_or_end(4), None);
  assert_eq!(map.unit_to_byte_or_end(5), None);
}

#[test]
fn a_width_one_rounding_step_below_the_text_does_not_wrap_it() {
  let style = ahem_style();
  let items = [run(&style, "aa bb")];
  let mut context = text_context();
  let block = laid_out(
    &mut context,
    BlockStyle::default(),
    &items,
    None,
    Some(50.0_f32.next_down()),
  );
  assert_close(block.size().height, 10.0);

  let nowrap = BlockStyle {
    text_wrap: TextWrap::NoWrap,
    overflow: TextOverflow::Ellipsis,
    ..BlockStyle::default()
  };
  let block = laid_out(
    &mut context,
    nowrap,
    &items,
    None,
    Some(50.0_f32.next_down()),
  );
  assert_close(block.size().width, 50.0);

  let block = laid_out(
    &mut context,
    BlockStyle::default(),
    &items,
    None,
    Some(49.9),
  );
  assert_close(block.size().height, 20.0);
}

#[test]
fn a_one_line_clamp_one_rounding_step_below_the_text_cuts_nothing() {
  let style = ahem_style();
  let items = [run(&style, "aa bb")];
  let mut context = text_context();
  let clamped = BlockStyle {
    max_lines: core::num::NonZeroU32::new(1),
    overflow: TextOverflow::Ellipsis,
    ..BlockStyle::default()
  };
  let block = laid_out(
    &mut context,
    clamped.clone(),
    &items,
    None,
    Some(50.0_f32.next_down()),
  );
  assert_eq!(block.lines()[0].ellipsis_count, 0);
  assert_close(block.size().width, 50.0);

  let block = laid_out(&mut context, clamped, &items, None, Some(49.9));
  assert_ne!(block.lines()[0].ellipsis_count, 0);
}

#[test]
fn a_wrapped_line_whose_space_hangs_aligns_at_the_exact_width() {
  let style = ahem_style();
  let items = [run(&style, "aa bb cc")];
  let mut context = text_context();
  let block = laid_out(
    &mut context,
    BlockStyle {
      text_align: TextAlign::Right,
      ..BlockStyle::default()
    },
    &items,
    None,
    Some(50.0),
  );
  let line = block.display().get(0).expect("a line");
  assert_eq!(line.metrics().hanging_advance.to_bits(), 10.0_f32.to_bits());
  assert_eq!(line.metrics().offset.to_bits(), 0.0_f32.to_bits());
}

mod host_fonts {
  use parley::fontique::Script;
  use stylo::values::computed::FontWeight;

  use super::*;
  use crate::layout_engine::text::FontRequest;
  use crate::layout_engine::text::paragraph::LineItem;

  #[test]
  fn a_covering_fallback_font_sets_the_emoji_it_has() {
    let mut context = text_context();
    let roboto =
      FontBlob::from_static(include_bytes!("../../../tests/fixtures/Roboto-Regular.ttf"));
    let emoji = FontBlob::from_static(include_bytes!(
      "../../../tests/fixtures/NotoColorEmoji-Subset.ttf"
    ));
    context.register_fonts(roboto);
    context.request_fallbacks();
    context.register_covering_fallback_fonts(emoji);
    let style = RunStyle {
      font_family: named_family("Roboto"),
      font_size: 20.0,
      ..RunStyle::default()
    };
    let items = [run(&style, "✅")];
    let block = laid_out(&mut context, BlockStyle::default(), &items, None, None);
    assert!(block.size().width > 24.0, "{}", block.size().width);
    assert_eq!(context.take_emoji_requests(), "");
  }

  fn a_box_for_every_character() -> FontBlob {
    const BOX: u32 = 58;
    let long = |values: &[u32]| -> Vec<u8> {
      values
        .iter()
        .flat_map(|value| value.to_be_bytes())
        .collect()
    };
    let ranges = [
      [0x21, 0x1FFF, BOX],
      [0x2100, 0x2FFF, BOX],
      [0x3001, 0xD7FF, BOX],
      [0x1_0000, 0x10_FFFF, BOX],
    ]
    .concat();
    let cmap = long(&[1, 0x0003_000A, 12, 0x000D_0000, 16 + 48, 0, 4])
      .into_iter()
      .chain(long(&ranges))
      .collect::<Vec<_>>();
    let mut font = AHEM.to_vec();
    let record = font
      .windows(4)
      .position(|tag| tag == b"cmap")
      .expect("Ahem has a cmap");
    font.resize(font.len().next_multiple_of(4), 0);
    let place = long(&[
      u32::try_from(font.len()).expect("a small font"),
      u32::try_from(cmap.len()).expect("a small font"),
    ]);
    font[record + 8..record + 16].copy_from_slice(&place);
    font.extend(cmap);
    FontBlob::new(font)
  }

  fn runs_of(block: &TextBlock) -> Vec<(String, f32, u64)> {
    let lines = block.laid_out();
    lines
      .lines()
      .flat_map(|line| {
        line
          .items()
          .filter_map(|item| match item {
            LineItem::Run(run) => {
              Some((run.text().to_owned(), run.advance(), run.font().blob_id()))
            }
            LineItem::Box(_) => None,
          })
          .collect::<Vec<_>>()
      })
      .collect()
  }

  fn roboto_style(font_weight: f32) -> RunStyle {
    RunStyle {
      font_family: named_family("Roboto"),
      font_size: 20.0,
      font_weight: FontWeight::from_float(font_weight),
      ..RunStyle::default()
    }
  }

  fn roboto_with_a_last_resort() -> (TextContext, u64, u64) {
    let mut context = TextContext::new();
    let roboto =
      FontBlob::from_static(include_bytes!("../../../tests/fixtures/Roboto-Regular.ttf"));
    let boxes = a_box_for_every_character();
    let ids = (roboto.id(), boxes.id());
    assert_ne!(context.register_fonts(roboto), 0);
    context.request_fallbacks();
    assert_eq!(context.register_last_resort_font(boxes), 1);
    (context, ids.0, ids.1)
  }

  fn set(context: &mut TextContext, text: &str, font_weight: f32) -> Vec<(String, f32, u64)> {
    let style = roboto_style(font_weight);
    let items = [run(&style, text)];
    runs_of(&laid_out(
      context,
      BlockStyle::default(),
      &items,
      None,
      None,
    ))
  }

  #[test]
  fn a_character_no_font_covers_is_set_in_the_last_resort() {
    let (mut context, roboto, boxes) = roboto_with_a_last_resort();
    for (text, advance) in [
      ("渲染引擎", 80.0),
      ("한국어", 60.0),
      ("مرحبا", 100.0),
      ("สวย", 60.0),
      ("★", 20.0),
      ("\u{1F600}", 20.0),
      ("\u{10330}", 20.0),
    ] {
      for weight in [400.0, 700.0] {
        let runs = set(&mut context, text, weight);
        let [(set, width, font)] = &runs[..] else {
          panic!("{text}: {runs:?}");
        };
        assert_eq!((set.as_str(), *font), (text, boxes));
        assert_close(*width, advance);
      }
    }

    let runs = set(&mut context, "ab渲c", 400.0);
    let fonts: Vec<_> = runs
      .iter()
      .map(|(text, _, font)| (text.as_str(), *font))
      .collect();
    assert_eq!(fonts, [("ab", roboto), ("渲", boxes), ("c", roboto)]);
    let alone = set(&mut context, "ab", 400.0);
    assert_close(runs[0].1, alone[0].1);
  }

  #[test]
  fn a_mark_without_a_font_leaves_its_letter_in_the_font_that_has_it() {
    let (mut context, roboto, _) = roboto_with_a_last_resort();
    let runs = set(&mut context, "e\u{0E34}", 400.0);
    assert!(runs.iter().all(|(_, _, font)| *font == roboto), "{runs:?}");
  }

  #[test]
  fn the_last_resort_is_no_answer_and_ends_when_one_comes() {
    let (mut context, _, boxes) = roboto_with_a_last_resort();
    let han = Script::from_bytes(*b"Hani");
    let request = FontRequest::Fallback {
      script: han,
      bold: false,
    };
    assert_eq!(set(&mut context, "水火", 400.0)[0].2, boxes);
    assert_eq!(context.take_fallback_requests(), [(han, false)]);
    assert_eq!(context.take_font_waits(), [request]);
    assert_eq!(set(&mut context, "\u{2705}", 400.0)[0].2, boxes);
    assert_eq!(context.take_emoji_requests(), "\u{2705}");
    assert_eq!(context.take_font_waits(), [FontRequest::Emoji]);

    let ahem = FontBlob::from_static(AHEM);
    let answer = ahem.id();
    assert_eq!(context.answer_fallback(&[han], false, [ahem]), 1);
    assert_eq!(set(&mut context, "水火", 400.0)[0].2, answer);
    let emoji = FontBlob::from_static(include_bytes!(
      "../../../tests/fixtures/NotoColorEmoji-Subset.ttf"
    ));
    let answer = emoji.id();
    assert_eq!(context.answer_emoji("\u{2705}", [emoji]), 1);
    assert_eq!(set(&mut context, "\u{2705}", 400.0)[0].2, answer);
    assert_eq!(set(&mut context, "渲", 400.0)[0].2, boxes);
  }

  #[test]
  fn a_font_registered_after_the_last_resort_precedes_it() {
    for locale in [None, Some("zh-Hant")] {
      for text in ["水", "É"] {
        let mut context = TextContext::new();
        let boxes = a_box_for_every_character();
        let last = boxes.id();
        assert_eq!(context.register_last_resort_font(boxes), 1);
        assert_eq!(set(&mut context, text, 400.0)[0].2, last);
        let ahem = FontBlob::from_static(AHEM);
        let id = ahem.id();
        assert_eq!(context.register_covering_fallback_fonts(ahem), 1);
        if let Some(locale) = locale {
          assert!(context.set_locale(locale));
        }
        context.request_fallbacks();
        assert_eq!(set(&mut context, text, 400.0)[0].2, id, "{text} {locale:?}");
      }
    }
  }

  #[test]
  fn a_file_that_is_no_font_is_no_last_resort() {
    let mut context = text_context();
    let file = FontBlob::from_static(b"not a font");
    assert_eq!(context.register_last_resort_font(file), 0);
  }
}
