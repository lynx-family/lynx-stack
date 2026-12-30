// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Tests of paragraph layout from measured widths, on measurers whose answers
//! are arithmetic: [`EmSquares`](super::samples::EmSquares), where an em is
//! 10px and a character one em, and [`Kerned`](super::samples::Kerned), where
//! a string is not as wide as its parts.
//!
//! [`Laid`] builds a paragraph from the items a block container's inline
//! formatting context takes, with the strut and direction such a container
//! has, or from the items of a Lynx text block.

#![allow(clippy::float_cmp)]

mod breaking;
mod host;
mod lines;
mod queries;

use stylo::Atom;
use stylo::values::computed::font::{
  FamilyName, FontFamily, FontFamilyList, FontFamilyNameSyntax, SingleFontFamily,
};

use super::analysis::BaseDirection;
use super::cache::Measures;
use super::content::Content;
use super::font::TextMeasurer;
use super::line::{ContentWidths, ItemKind, LineRequest, MeasuredLines};
use super::paragraph::{MeasuredParagraph, Root};
use super::query::{ContentEnd, LaidOut};
use super::samples::{EmSquares, Kerned};
use crate::layout_engine::geometry::Size;
use crate::layout_engine::text::inline::edge::place_edges;
use crate::layout_engine::text::inline::{
  InlineAtom, InlineBoxOpen, InlineEdges, InlineFlowItem, InlineRun,
};
use crate::layout_engine::text::paragraph::content::{
  InlineBoxSpec, InlineItem, NormalizedBlock, TextRunItem, WhiteSpaceProcessing, normalize,
};
use crate::layout_engine::text::paragraph::tab::TabStops;
use crate::layout_engine::text::paragraph::{
  BlockConstraint, BreakStyle, Direction, IndentKeywords, LineHeight, RunBreaking, RunStyle,
  TextAlign, TextSecurity, TextWrap, VerticalAlign, WhiteSpaceCollapse,
};

const NARROWER: Kerned = Kerned {
  before: 'A',
  after: 'V',
  ems: -0.4,
};

fn family(name: &str) -> FontFamily {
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

fn em() -> RunStyle {
  RunStyle {
    font_family: family("Ahem"),
    font_size: 10.0,
    line_height: LineHeight::Normal,
    ..RunStyle::default()
  }
}

fn run<'src>(style: &'src RunStyle, text: &'src str) -> InlineFlowItem<'src> {
  run_with(
    style,
    text,
    WhiteSpaceCollapse::Collapse,
    BreakStyle::default(),
  )
}

fn run_with<'src>(
  style: &'src RunStyle,
  text: &'src str,
  white_space: WhiteSpaceCollapse,
  breaking: BreakStyle,
) -> InlineFlowItem<'src> {
  InlineFlowItem::Run(InlineRun {
    text,
    style,
    white_space,
    text_security: TextSecurity::None,
    breaking,
  })
}

fn open_in(style: &RunStyle, direction: Direction, start: f32, end: f32) -> InlineFlowItem<'_> {
  InlineFlowItem::Open(InlineBoxOpen {
    style,
    direction,
    edges: InlineEdges {
      start_inset: start,
      end_inset: end,
      ..InlineEdges::default()
    },
  })
}

fn open(style: &RunStyle, start: f32, end: f32) -> InlineFlowItem<'_> {
  open_in(style, Direction::Ltr, start, end)
}

const CLOSE: InlineFlowItem<'static> = InlineFlowItem::Close;

const fn atom(vertical_align: VerticalAlign) -> InlineFlowItem<'static> {
  InlineFlowItem::Atom(InlineAtom {
    vertical_align,
    text_wrap: TextWrap::Wrap,
  })
}

#[derive(Debug, Clone, Copy)]
struct Setting {
  width: Option<f32>,
  align: TextAlign,
  direction: Direction,
  indent: f32,
  keywords: IndentKeywords,
  max_lines: Option<u32>,
}

impl Default for Setting {
  fn default() -> Self {
    Self {
      width: None,
      align: TextAlign::Start,
      direction: Direction::Ltr,
      indent: 0.0,
      keywords: IndentKeywords::default(),
      max_lines: None,
    }
  }
}

fn at(width: f32) -> Setting {
  Setting {
    width: Some(width),
    ..Setting::default()
  }
}

fn runs_cut_at<'src>(
  style: &'src RunStyle,
  text: &'src str,
  cuts: &[usize],
) -> Vec<InlineFlowItem<'src>> {
  let mut start = 0;
  cuts
    .iter()
    .copied()
    .chain([text.len()])
    .map(|end| run(style, &text[core::mem::replace(&mut start, end)..end]))
    .collect()
}

fn word_of(alphabet: &str, length: usize) -> String {
  let letters: Vec<char> = alphabet.chars().collect();
  let mut seed = 12_345_u32;
  (0..length)
    .map(|_| {
      seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
      letters[(seed >> 16) as usize % letters.len()]
    })
    .collect()
}

struct Laid {
  measures: Measures,
  block: NormalizedBlock,
  paragraph: MeasuredParagraph,
  setting: Setting,
  lines: MeasuredLines,
}

type Run<'a> = (&'a str, f32, f32);

impl Laid {
  fn new(items: &[InlineFlowItem<'_>], setting: Setting) -> Self {
    Self::with(Box::new(EmSquares), items, &[], setting)
  }

  fn with(
    host: Box<dyn TextMeasurer>,
    items: &[InlineFlowItem<'_>],
    atoms: &[(Size<f32>, Option<f32>)],
    setting: Setting,
  ) -> Self {
    let mut sizes = atoms.iter();
    let mut breaking = Vec::new();
    let mut unclosed = 0_usize;
    let mut core: Vec<InlineItem<'_>> = Vec::new();
    for (id, item) in (0_u64..).zip(items) {
      let (style, entry) = match item {
        InlineFlowItem::Run(run) => (
          run.breaking,
          InlineItem::Run(TextRunItem {
            text: run.text,
            style: run.style,
            white_space: run.white_space,
            text_security: run.text_security,
          }),
        ),
        InlineFlowItem::Atom(atom) => {
          let &(size, baseline) = sizes.next().unwrap_or(&(Size::ZERO, None));
          (
            BreakStyle {
              text_wrap: atom.text_wrap,
              ..BreakStyle::default()
            },
            InlineItem::Box(InlineBoxSpec {
              id,
              size,
              baseline,
              vertical_align: atom.vertical_align,
            }),
          )
        }
        InlineFlowItem::Open(_) => {
          unclosed += 1;
          (BreakStyle::default(), InlineItem::Marker)
        }
        InlineFlowItem::Close => {
          unclosed -= 1;
          (BreakStyle::default(), InlineItem::Marker)
        }
      };
      breaking.push(style);
      core.push(entry);
    }
    core.extend(core::iter::repeat_n(InlineItem::Marker, unclosed));
    let (block, places) = normalize(&core, WhiteSpaceProcessing::Css);
    let mut content = Content::of(
      &block,
      &core,
      WhiteSpaceProcessing::Css,
      RunBreaking::PerItem(&breaking),
    );
    place_edges(&mut content, &block, places, items);
    let root = Root {
      strut: Some(em()),
      direction: match setting.direction {
        Direction::Ltr => BaseDirection::Ltr,
        Direction::Rtl => BaseDirection::Rtl,
      },
      tab_stops: TabStops::Css,
      strut_line_when_empty: false,
      final_empty_line: block.map.final_empty_line(),
    };
    Self::finish(host, block, content, root, setting)
  }

  fn verbatim(text: &str, breaking: BreakStyle, setting: Setting) -> Self {
    let style = em();
    let processing = WhiteSpaceProcessing::Verbatim {
      first_line_only: false,
    };
    let items = [InlineItem::Run(TextRunItem {
      text,
      style: &style,
      white_space: WhiteSpaceCollapse::Collapse,
      text_security: TextSecurity::None,
    })];
    let (block, _) = normalize(&items, processing);
    let content = Content::of(&block, &items, processing, RunBreaking::Uniform(breaking));
    let root = Root {
      strut: None,
      direction: BaseDirection::FromText,
      tab_stops: TabStops::Native,
      strut_line_when_empty: false,
      final_empty_line: block.map.final_empty_line(),
    };
    Self::finish(Box::new(EmSquares), block, content, root, setting)
  }

  fn finish(
    host: Box<dyn TextMeasurer>,
    block: NormalizedBlock,
    content: Content,
    root: Root,
    setting: Setting,
  ) -> Self {
    let measures = Measures::new(host);
    let paragraph = MeasuredParagraph::new(content, root);
    let lines = lay_out(&paragraph, &measures, setting);
    Self {
      measures,
      block,
      paragraph,
      setting,
      lines,
    }
  }

  fn again(&mut self, width: f32) {
    self.setting.width = Some(width);
    self.lines = lay_out(&self.paragraph, &self.measures, self.setting);
  }

  const fn view(&self) -> LaidOut<'_> {
    LaidOut {
      paragraph: &self.paragraph,
      lines: &self.lines,
      measures: &self.measures,
    }
  }

  fn widths(&self) -> ContentWidths {
    self
      .paragraph
      .content_widths(&self.measures, self.setting.indent, self.setting.keywords)
  }

  fn content_end(&self) -> ContentEnd {
    ContentEnd {
      byte: u32::try_from(self.block.text.len()).unwrap(),
      atoms: self.block.boxes.len(),
    }
  }

  fn texts(&self) -> Vec<&str> {
    let text = self.paragraph.text();
    self
      .lines
      .lines
      .iter()
      .map(|line| &text[line.bytes().start as usize..line.bytes().end as usize])
      .collect()
  }

  fn runs(&self, line: usize) -> Vec<Run<'_>> {
    self
      .lines
      .items(line)
      .iter()
      .filter(|item| matches!(item.kind, ItemKind::Text { .. }))
      .map(|item| (self.view().text_of(item), item.x, item.advance))
      .collect()
  }

  fn positions(&self) -> Vec<(usize, u32, f32)> {
    let mut positions = Vec::new();
    for line in 0..self.lines.lines.len() {
      for item in self.lines.items(line) {
        positions.extend(
          (item.bytes.start..=item.bytes.end)
            .filter(|&byte| self.paragraph.text().is_char_boundary(byte as usize))
            .map(|byte| (line, byte, self.view().x_at(line, item, byte))),
        );
      }
    }
    positions.sort_by_key(|&(line, byte, _)| (line, byte));
    positions.dedup();
    positions
  }

  fn line_boxes(&self) -> Vec<(f32, f32, f32)> {
    self
      .lines
      .lines
      .iter()
      .map(|line| {
        let geometry = line.geometry;
        (geometry.top, geometry.height, geometry.baseline)
      })
      .collect()
  }
}

fn lay_out(paragraph: &MeasuredParagraph, measures: &Measures, setting: Setting) -> MeasuredLines {
  paragraph.lay_out(
    measures,
    &LineRequest {
      constraint: BlockConstraint::new(setting.width, setting.indent),
      indent: setting.keywords,
      max_lines: setting.max_lines,
      align: setting.align,
      direction: setting.direction,
    },
  )
}
