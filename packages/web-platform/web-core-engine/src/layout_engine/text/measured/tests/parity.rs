// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The same answers as [`InlineFlow`] on the Ahem font, whose metrics are the
//! ones [`EmSquares`](super::super::samples::EmSquares) answers with.
//!
//! Generated paragraphs go through both: runs, boxes with edges, atomic
//! boxes, forced breaks, preserved white space, both directions, alignments
//! and indents. Lines, their boxes, the boxes of every source unit, minimum
//! content widths and carets have to agree. [`TextBlock`] is compared for
//! verbatim white space, its tabs and the unit its marker cuts at.
//!
//! What is left out differs by design, because the shaped paragraph has a
//! character for an edge and a line it does not report after a final line
//! feed:
//!
//! - an edge between letters that may be separated by an emergency break;
//! - carets among edges, after a final line feed, and beside a forced break in a right-to-left
//!   paragraph;
//! - minimum widths with a negative or a hanging indent;
//! - preserved tabs in a flow, and justified text among edges.

use core::num::NonZeroU32;

use parley::{Cursor, Layout, Selection};

use super::super::breaker::BreakReason;
use super::super::caret::{Affinity, Caret};
use super::*;
use crate::layout_engine::geometry::Rect;
use crate::layout_engine::style::TextBrush;
use crate::layout_engine::text::block::{BlockStyle, TextBlock};
use crate::layout_engine::text::inline::{InlineFlow, InlineFlowStyle};
use crate::layout_engine::text::paragraph::{OverflowWrap, TextWrap, WordBreak};
use crate::layout_engine::text::{FontBlob, TextContext};

const AHEM: &[u8] = include_bytes!("../../../../../tests/fixtures/Ahem.ttf");

const ROUNDS: u64 = 1500;

struct Random(u64);

impl Random {
  fn below(&mut self, count: usize) -> usize {
    self.0 = self
      .0
      .wrapping_mul(6_364_136_223_846_793_005)
      .wrapping_add(1_442_695_040_888_963_407);
    usize::try_from((self.0 >> 33) % count as u64).unwrap()
  }

  fn of<T: Copy>(&mut self, values: &[T]) -> T {
    values[self.below(values.len())]
  }

  fn breaking(&mut self, has_edges: bool) -> BreakStyle {
    BreakStyle {
      word_break: self.of(&[
        WordBreak::Normal,
        WordBreak::Normal,
        WordBreak::BreakAll,
        WordBreak::KeepAll,
      ]),
      overflow_wrap: if has_edges {
        OverflowWrap::Normal
      } else {
        self.of(&[
          OverflowWrap::Normal,
          OverflowWrap::BreakWord,
          OverflowWrap::Anywhere,
        ])
      },
      text_wrap: self.of(&[
        TextWrap::Wrap,
        TextWrap::Wrap,
        TextWrap::Wrap,
        TextWrap::NoWrap,
      ]),
    }
  }
}

const PIECES: &[&str] = &[
  "a",
  "bb",
  "ccc",
  " ",
  " ",
  "  ",
  "-",
  "(x)",
  "a/b",
  "x, y",
  "\u{5d0}\u{5d1}",
  "\u{5d2} ",
  "12",
  "\u{6587}\u{5b57}",
  "\n",
  "\u{a0}",
  "?",
  "\u{5d0} b",
  " \n ",
  "end.",
  "$5",
];

const SIZES: &[(f32, f32)] = &[(20.0, 10.0), (5.0, 15.0), (30.0, 4.0)];

#[derive(Debug)]
struct Case {
  texts: Vec<String>,
  white_space: WhiteSpaceCollapse,
  breaking: BreakStyle,
  edges: Vec<Option<(Direction, f32, f32)>>,
  atoms: Vec<Option<(VerticalAlign, Size<f32>)>>,
  setting: Setting,
}

impl Case {
  fn generated(seed: u64) -> Self {
    let mut random = Random(seed * 7919 + 13);
    let has_edges = random.below(3) == 0;
    let has_atoms = random.below(3) == 0;
    let mut texts = Vec::new();
    for _ in 0..=random.below(3) {
      let mut text = String::new();
      for _ in 0..=random.below(5) {
        text.push_str(random.of(PIECES));
      }
      texts.push(text);
    }
    let breaking = random.breaking(has_edges);
    let edges = texts
      .iter()
      .map(|text| {
        let encloses_space =
          text.starts_with(char::is_whitespace) || text.ends_with(char::is_whitespace);
        (has_edges && !encloses_space && random.below(2) == 0).then(|| {
          (
            random.of(&[Direction::Ltr, Direction::Rtl]),
            random.of(&[0.0, 5.0]),
            random.of(&[0.0, 3.0]),
          )
        })
      })
      .collect();
    let atoms = texts
      .iter()
      .map(|_| {
        (has_atoms && breaking.text_wrap == TextWrap::Wrap && random.below(2) == 0).then(|| {
          let align = random.of(&[
            VerticalAlign::Baseline,
            VerticalAlign::Top,
            VerticalAlign::Bottom,
            VerticalAlign::TextTop,
            VerticalAlign::Super,
          ]);
          let (width, height) = random.of(SIZES);
          (align, Size::new(width, height))
        })
      })
      .collect();
    let last_align = if has_edges {
      TextAlign::Left
    } else {
      TextAlign::Justify
    };
    Self {
      white_space: random.of(&[
        WhiteSpaceCollapse::Collapse,
        WhiteSpaceCollapse::Collapse,
        WhiteSpaceCollapse::PreserveBreaks,
        WhiteSpaceCollapse::Preserve,
        WhiteSpaceCollapse::BreakSpaces,
      ]),
      setting: Setting {
        width: random.of(&[
          None,
          Some(25.0),
          Some(40.0),
          Some(65.0),
          Some(90.0),
          Some(if has_edges { 25.0 } else { 8.0 }),
        ]),
        align: random.of(&[
          TextAlign::Start,
          TextAlign::End,
          TextAlign::Center,
          last_align,
        ]),
        direction: random.of(&[Direction::Ltr, Direction::Ltr, Direction::Rtl]),
        indent: random.of(&[0.0, 0.0, 10.0, -5.0]),
        keywords: IndentKeywords {
          each_line: random.below(2) == 0,
          hanging: random.below(4) == 0,
        },
        max_lines: None,
      },
      texts,
      breaking,
      edges,
      atoms,
    }
  }

  fn items<'a>(&'a self, style: &'a RunStyle) -> Vec<InlineFlowItem<'a>> {
    let mut items = Vec::new();
    for ((text, edges), placed) in self.texts.iter().zip(&self.edges).zip(&self.atoms) {
      if let &Some((direction, start, end)) = edges {
        let mut opening = open_in(style, direction, start, end);
        if let InlineFlowItem::Open(open) = &mut opening {
          open.breaking = self.breaking;
        }
        items.push(opening);
      }
      if let &Some((align, _)) = placed {
        items.push(atom(align));
      }
      items.push(run_with(style, text, self.white_space, self.breaking));
      if edges.is_some() {
        items.push(CLOSE);
      }
    }
    items
  }

  fn sizes(&self) -> Vec<(Size<f32>, Option<f32>)> {
    self
      .atoms
      .iter()
      .flatten()
      .map(|&(_, size)| (size, None))
      .collect()
  }

  fn flow(&self, context: &mut TextContext, items: &[InlineFlowItem<'_>]) -> InlineFlow {
    let style = InlineFlowStyle {
      text_align: self.setting.align,
      direction: self.setting.direction,
      strut: em(),
      indent: self.setting.keywords,
      strut_line_when_empty: false,
    };
    let mut flow = InlineFlow::new(context, style, items);
    let mut sizes = self.sizes().into_iter();
    for (index, item) in (0..).zip(items) {
      if matches!(item, InlineFlowItem::Atom(_)) {
        let (size, baseline) = sizes.next().unwrap();
        flow.set_atom_size(index, size, baseline);
      }
    }
    flow.commit(
      context,
      BlockConstraint::new(self.setting.width, self.setting.indent),
    );
    flow
  }
}

fn round(value: f32) -> f32 {
  (value * 16.0).round() / 16.0
}

fn rounded(boxes: Option<Vec<Rect<f32>>>) -> Option<Vec<[f32; 4]>> {
  boxes.map(|boxes| {
    boxes
      .iter()
      .map(|rect| {
        [
          rect.origin.x,
          rect.origin.y,
          rect.size.width,
          rect.size.height,
        ]
        .map(round)
      })
      .collect()
  })
}

#[test]
fn generated_paragraphs_lay_out_alike() {
  let mut context = TextContext::new();
  assert_eq!(context.register_fonts(FontBlob::from_static(AHEM)), 1);
  let style = em();
  for seed in 0..ROUNDS {
    let case = Case::generated(seed);
    let items = case.items(&style);
    let mut flow = case.flow(&mut context, &items);
    let laid = Laid::with(Box::new(EmSquares), &items, &case.sizes(), case.setting);
    let described = format!(
      "seed {seed} {items:?} {:?} {:?}",
      case.setting,
      laid.texts()
    );
    let geometry = flow.line_geometry();
    let lines: Vec<_> = geometry
      .iter()
      .map(|line| [line.top, line.height, line.baseline].map(round))
      .collect();
    let own_lines: Vec<_> = laid
      .line_boxes()
      .iter()
      .map(|&(top, height, baseline)| [top, height, baseline].map(round))
      .collect();
    assert_eq!(own_lines, lines, "{described}");
    if lines.is_empty() {
      continue;
    }
    let width = flow.display().width();
    assert_eq!(round(laid.lines.size.width), round(width), "{described}");

    let reported: Vec<_> = laid
      .view()
      .source_lines(&laid.block)
      .iter()
      .map(|line| line.start_unit..line.end_unit)
      .collect();
    for unit in 0..laid.block.map.source_len() {
      let own = laid
        .view()
        .range_boxes(&laid.block, &reported, laid.content_end(), unit, unit + 1);
      let expected = flow.range_boxes(unit, unit + 1);
      assert_eq!(rounded(own), rounded(expected), "unit {unit} {described}");
    }
    if case.edges.iter().all(Option::is_none) && !laid.paragraph.text().ends_with('\n') {
      assert_carets_agree(flow.display(), &laid, &described);
    }
    if case.setting.indent == 0.0 || (case.setting.indent > 0.0 && !case.setting.keywords.hanging) {
      let widths = laid.widths();
      let min = flow.min_content_width(&mut context, case.setting.indent);
      assert_eq!(widths.min, min, "{described}");
    }
  }
}

fn our_caret(cursor: Cursor) -> Caret {
  Caret {
    byte: u32::try_from(cursor.index()).unwrap(),
    affinity: match cursor.affinity() {
      parley::Affinity::Downstream => Affinity::Downstream,
      parley::Affinity::Upstream => Affinity::Upstream,
    },
  }
}

#[expect(
  clippy::cast_possible_truncation,
  reason = "the geometry was computed in f32"
)]
fn assert_carets_agree(display: &Layout<TextBrush>, laid: &Laid, described: &str) {
  let view = laid.view();
  for byte in 0..=laid.paragraph.text().len() {
    for (theirs, own) in [
      (parley::Affinity::Downstream, Affinity::Downstream),
      (parley::Affinity::Upstream, Affinity::Upstream),
    ] {
      let cursor = Cursor::from_byte_index(display, byte, theirs);
      let caret = view.caret(u32::try_from(byte).unwrap(), own);
      let place = view.caret_place(caret).unwrap();
      assert_eq!(
        (
          caret,
          view.caret_to_the_right(caret),
          view.caret_to_the_left(caret),
          round(place.x),
        ),
        (
          our_caret(cursor),
          our_caret(cursor.next_visual(display)),
          our_caret(cursor.previous_visual(display)),
          round(cursor.geometry(display, 0.0).x0 as f32),
        ),
        "byte {byte} {own:?} {described}"
      );
    }
  }
  for line in &laid.lines.lines {
    if line.reason == BreakReason::Forced && laid.paragraph.is_rtl() {
      continue;
    }
    let y = line.geometry.top + line.geometry.height / 2.0;
    for step in -1_i8..20 {
      let x = f32::from(step).mul_add(5.0, 2.0);
      assert_eq!(
        view.caret_from_point(x, y),
        our_caret(Selection::from_point(display, x, y).focus()),
        "({x}, {y}) {described}"
      );
    }
  }
}

const VERBATIM: &[&str] = &[
  "a",
  "bb",
  "ccc dd",
  " ",
  "  ",
  "-",
  "(x)",
  "\u{5d0}\u{5d1}",
  "\u{6587}\u{5b57}",
  "\t",
  "\n",
];

#[test]
fn generated_verbatim_paragraphs_lay_out_alike() {
  let mut context = TextContext::new();
  assert_eq!(context.register_fonts(FontBlob::from_static(AHEM)), 1);
  let style = em();
  for seed in 0..ROUNDS {
    let mut random = Random(seed * 104_729 + 5);
    let mut text = String::from("a");
    for _ in 0..=random.below(9) {
      text.push_str(random.of(VERBATIM));
    }
    let max_lines = random.of(&[None, Some(1), Some(2)]);
    let setting = Setting {
      width: Some(random.of(&[35.0, 60.0, 90.0])),
      align: random.of(&[TextAlign::Start, TextAlign::Center]),
      indent: random.of(&[0.0, 10.0]),
      keywords: BlockStyle::INDENT_KEYWORDS,
      max_lines,
      ..Setting::default()
    };
    let block_style = BlockStyle {
      text_align: setting.align,
      max_lines: max_lines.and_then(NonZeroU32::new),
      ..BlockStyle::default()
    };
    let breaking = block_style.breaking();
    let marker = Size::new(15.0, 5.0);
    let items = [InlineItem::Run(TextRunItem {
      text: &text,
      style: &style,
      white_space: WhiteSpaceCollapse::Collapse,
      text_security: TextSecurity::None,
    })];
    let truncation = [InlineItem::Box(InlineBoxSpec {
      id: 9,
      size: marker,
      baseline: None,
      vertical_align: VerticalAlign::Baseline,
    })];
    let mut block = TextBlock::new(&mut context, block_style, &items, Some(&truncation));
    block.commit(
      &mut context,
      BlockConstraint::new(setting.width, setting.indent),
    );
    let laid = Laid::verbatim(&text, breaking, setting);
    let mut sources = laid.view().source_lines(&laid.block);
    let last = sources.len() - 1;
    let truncated = sources[last].consumed_end < laid.block.map.shown_len();
    if truncated {
      let source = sources[last];
      sources[last].end_unit =
        laid
          .view()
          .retreat_for_width(&laid.block, last, &source, marker.width);
    }
    let described = format!("seed {seed} {text:?} {setting:?} {:?}", laid.texts());
    let shown = if truncated { last } else { last + 1 };
    let got: Vec<_> = laid
      .line_boxes()
      .into_iter()
      .zip(&sources)
      .take(shown)
      .map(|(line, source)| (line, source.start_unit..source.end_unit))
      .collect();
    let expected: Vec<_> = block
      .lines()
      .iter()
      .take(shown)
      .map(|line| {
        (
          (line.top, line.height, line.baseline),
          line.source_start..line.source_end,
        )
      })
      .collect();
    assert_eq!(got, expected, "{described}");
    if truncated {
      let shown_end = block
        .lines()
        .iter()
        .find(|line| line.ellipsis_count > 0)
        .map_or(sources[last].end_unit, |line| {
          line.source_end - line.ellipsis_count
        });
      assert_eq!(sources[last].end_unit, shown_end, "{described}");
    } else {
      assert_eq!(laid.lines.size, block.size(), "{described}");
    }
  }
}
