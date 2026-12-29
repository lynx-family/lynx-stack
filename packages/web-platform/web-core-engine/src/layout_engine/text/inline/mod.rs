// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The inline formatting context of a CSS block container.
//!
//! A block container (CSS 2.2 §9.2.1) lays its inline-level content out in
//! line boxes (CSS 2.2 §9.4.2). The lines are the core's
//! ([`crate::layout_engine::text::measured`]) with CSS semantics on top, and nothing the
//! Lynx `<text>` block adds is representable: no line or length limit, no
//! truncation, no custom truncation content.
//!
//! An atom's size may move with the width the host lays a line out at — CSS
//! shrinks an auto-width atom to fit it — so a commit records the sizes it
//! used and [`InlineFlow::restore_committed`] writes them back.
//!
//! `direction` is the bidi paragraph level, overriding UAX #9 P3, because css-writing-modes-3 §2.1 takes it from the block.
//!
//! `text-overflow` is not applied: it takes effect only on a block whose
//! `overflow` is not `visible`, and the producers of this context — the
//! anonymous block box around loose text, and the block containers of HTML
//! content the engine builds — compute `overflow: visible` or are unreachable
//! by author CSS.
//!
//! Not implemented: block-in-inline
//! splitting (a block-level box among inline content is an atomic inline
//! here), `vertical-align` on a non-atomic inline box, and the line-height
//! of an inline box whose own font has no text on a line.

mod boxes;
pub(in crate::layout_engine::text) mod edge;
mod fragment;

use core::fmt;
use core::ops::Range;
use std::rc::Rc;
use std::sync::OnceLock;
use stylo::values::computed::font::FontFamily;

pub use boxes::InlineEdges;
use boxes::{BoxSpec, InlineBoxes};

use crate::layout_engine::geometry::{Point, Rect, Size};
use crate::layout_engine::style::{TextContainerStyle, TextRunStyle};
use crate::layout_engine::text::TextContext;
use crate::layout_engine::text::block::PlacedBox;
use crate::layout_engine::text::measured::{
  BaseDirection, Content, ContentEnd, ContentWidths, ItemKind, LaidOut, LineRequest, MeasuredLines,
  MeasuredParagraph, Measures, NaturalLine, OBJECT_LEN, Root, names_any, small,
};
use crate::layout_engine::text::paragraph::content::{
  NormalizedBlock, WhiteSpaceProcessing, normalize,
};
use crate::layout_engine::text::paragraph::memo::{BreakMemo, Retained};
use crate::layout_engine::text::paragraph::tab::TabStops;
use crate::layout_engine::text::paragraph::{
  BlockConstraint, BlockMetrics, BreakStyle, Direction, IndentKeywords, InlineBoxSpec, InlineItem,
  OffsetMap, ParagraphLines, RunBreaking, RunStyle, TextAlign, TextRunItem, TextSecurity, TextWrap,
  VerticalAlign, WhiteSpaceCollapse,
};

#[derive(Debug, Clone, PartialEq, Default)]
pub struct InlineFlowStyle {
  pub text_align: TextAlign,
  pub direction: Direction,
  pub strut: RunStyle,
  pub indent: IndentKeywords,
  pub strut_line_when_empty: bool,
}

impl InlineFlowStyle {
  #[must_use]
  pub fn from_container_style<C: TextContainerStyle, R: TextRunStyle>(
    container: &C,
    own_font: &R,
  ) -> Self {
    let indent = container.text_indent();
    Self {
      text_align: container.text_align().into(),
      direction: container.direction().into(),
      strut: RunStyle::from_run_style(own_font),
      indent: IndentKeywords {
        each_line: indent.each_line,
        hanging: indent.hanging,
      },
      strut_line_when_empty: false,
    }
  }
}

#[derive(Clone, Copy, Debug)]
pub struct InlineRun<'src> {
  pub text: &'src str,
  pub style: &'src RunStyle,
  pub white_space: WhiteSpaceCollapse,
  pub text_security: TextSecurity,
  pub breaking: BreakStyle,
}

#[derive(Clone, Copy, Debug)]
pub enum InlineFlowItem<'src> {
  Run(InlineRun<'src>),
  Atom(InlineAtom),
  Open(InlineBoxOpen<'src>),
  Close,
}

impl<'src> From<InlineRun<'src>> for InlineFlowItem<'src> {
  fn from(run: InlineRun<'src>) -> Self {
    Self::Run(run)
  }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct InlineAtom {
  pub vertical_align: VerticalAlign,
  pub text_wrap: TextWrap,
}

#[derive(Clone, Copy, Debug)]
pub struct InlineBoxOpen<'src> {
  pub style: &'src RunStyle,
  pub direction: Direction,
  pub edges: InlineEdges,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct InlineFragment {
  pub item: u32,
  pub rect: Rect<f32>,
  pub first: bool,
  pub last: bool,
}

struct FlowResult {
  constraint: BlockConstraint,
  lines: MeasuredLines,
  natural: Vec<NaturalLine>,
  size: Size<f32>,
  atoms: Vec<PlacedBox>,
  fragments: OnceLock<Vec<InlineFragment>>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Intrinsic {
  indent: f32,
  widths: ContentWidths,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Built {
  Run,
  Atom,
  Open,
  Close,
}

impl Built {
  const fn of(item: &InlineFlowItem<'_>) -> Self {
    match item {
      InlineFlowItem::Run(_) => Self::Run,
      InlineFlowItem::Atom(_) => Self::Atom,
      InlineFlowItem::Open(_) => Self::Open,
      InlineFlowItem::Close => Self::Close,
    }
  }
}

pub struct InlineFlow {
  style: InlineFlowStyle,
  measures: Rc<Measures>,
  items: Vec<Built>,
  block: NormalizedBlock,
  paragraph: MeasuredParagraph,
  boxes: InlineBoxes,
  result: Option<FlowResult>,
  memo: BreakMemo,
  intrinsic: Option<Intrinsic>,
  committed_atoms: Vec<(Size<f32>, Option<f32>)>,
}

impl fmt::Debug for InlineFlow {
  fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
    formatter.debug_struct("InlineFlow").finish_non_exhaustive()
  }
}

impl InlineFlow {
  #[must_use]
  pub fn new(
    context: &mut TextContext,
    style: InlineFlowStyle,
    items: &[InlineFlowItem<'_>],
  ) -> Self {
    let (block, natural, boxes) = lay_in(items);
    let paragraph = MeasuredParagraph::new(
      natural,
      Root {
        strut: Some(style.strut.clone()),
        direction: match style.direction {
          Direction::Ltr => BaseDirection::Ltr,
          Direction::Rtl => BaseDirection::Rtl,
        },
        tab_stops: TabStops::Css,
        strut_line_when_empty: style.strut_line_when_empty,
        final_empty_line: style.strut_line_when_empty,
      },
    );
    Self {
      style,
      measures: Rc::clone(context.measures()),
      items: items.iter().map(Built::of).collect(),
      block,
      paragraph,
      boxes,
      result: None,
      memo: BreakMemo::new(),
      intrinsic: None,
      committed_atoms: Vec::new(),
    }
  }

  pub(crate) fn families(&self) -> impl Iterator<Item = &FontFamily> {
    self
      .paragraph
      .styles()
      .chain(self.boxes.specs.iter().map(|spec| &spec.style))
      .map(|style| &style.font_family)
  }

  pub fn fonts_changed(&mut self, families: &[&str]) -> bool {
    let named = families.is_empty() || self.families().any(|family| names_any(family, families));
    if named {
      self.paragraph.forget_fonts();
      self.memo.forget();
      self.result = None;
      self.intrinsic = None;
    }
    named
  }

  pub fn set_style(&mut self, style: InlineFlowStyle) {
    if self.style == style {
      return;
    }
    debug_assert!(
      self.style.strut == style.strut
        && self.style.direction == style.direction
        && self.style.strut_line_when_empty == style.strut_line_when_empty,
      "a strut, direction or empty-line change needs a new flow"
    );
    self.style = style;
    self.memo.forget();
    self.result = None;
    self.intrinsic = None;
  }

  #[must_use]
  pub fn shaped_with(&self, style: &InlineFlowStyle, items: &[InlineFlowItem<'_>]) -> bool {
    if self.style.strut != style.strut
      || self.style.direction != style.direction
      || self.style.strut_line_when_empty != style.strut_line_when_empty
      || items.len() != self.items.len()
    {
      return false;
    }
    let content = self.paragraph.content();
    let mut runs = content.styles.iter();
    let mut atoms = content.atoms.iter();
    let mut specs = self.boxes.specs.iter();
    items
      .iter()
      .zip(&self.items)
      .all(|(item, built)| match (item, built) {
        (InlineFlowItem::Run(run), Built::Run) => runs
          .next()
          .is_some_and(|built| built.breaking == run.breaking && built.style == *run.style),
        (InlineFlowItem::Atom(atom), Built::Atom) => atoms.next().is_some_and(|built| {
          built.text_wrap == atom.text_wrap && built.spec.vertical_align == atom.vertical_align
        }),
        (InlineFlowItem::Open(open), Built::Open) => specs.next().is_some_and(|spec| {
          spec.style == *open.style && spec.direction == open.direction && spec.edges == open.edges
        }),
        (InlineFlowItem::Close, Built::Close) => true,
        _ => false,
      })
  }

  pub fn probe(&mut self, context: &mut TextContext, constraint: BlockConstraint) -> BlockMetrics {
    Retained::probe(self, context, constraint)
  }

  pub fn commit(&mut self, context: &mut TextContext, constraint: BlockConstraint) -> BlockMetrics {
    let metrics = Retained::commit(self, context, constraint);
    self.committed_atoms = self.atom_sizes().collect();
    metrics
  }

  #[must_use]
  pub const fn has_committed(&self) -> bool {
    self.memo.committed().is_some()
  }

  #[must_use]
  pub fn is_probe_dirty(&self) -> bool {
    Retained::is_probe_dirty(self)
  }

  pub fn restore_committed(&mut self, context: &mut TextContext) -> bool {
    if self.has_committed() && !self.atom_sizes().eq(self.committed_atoms.iter().copied()) {
      for (slot, &(size, baseline)) in self.committed_atoms.iter().enumerate() {
        self.paragraph.set_atom_size(slot, size, baseline);
      }
      self.memo.mark_boxes_dirty();
      self.memo.forget();
      self.intrinsic = None;
    }
    Retained::restore_committed(self, context)
  }

  fn atom_sizes(&self) -> impl Iterator<Item = (Size<f32>, Option<f32>)> + '_ {
    self
      .paragraph
      .content()
      .atoms
      .iter()
      .map(|atom| (atom.spec.size, atom.spec.baseline))
  }

  pub fn min_content_width(&mut self, context: &mut TextContext, indent: f32) -> f32 {
    self.intrinsic(context.measures(), indent).min
  }

  pub(crate) fn view(&self) -> LaidOut<'_> {
    LaidOut {
      paragraph: &self.paragraph,
      lines: &self.expect_result().lines,
      measures: &self.measures,
    }
  }

  #[must_use]
  pub fn offset_map(&self) -> OffsetMap<'_> {
    self.expect_result();
    let block = &self.block;
    OffsetMap::new(
      &block.text,
      &block.map,
      block.text.len(),
      &block.boxes,
      block.boxes.len(),
    )
  }

  #[must_use]
  pub fn line_count(&self) -> usize {
    self.expect_result().natural.len()
  }

  #[must_use]
  pub fn size(&self) -> Size<f32> {
    self.expect_result().size
  }

  #[must_use]
  pub fn style_count(&self) -> usize {
    self.paragraph.content().styles.len()
  }

  #[must_use]
  pub fn source_of(&self, style_index: u32) -> u32 {
    self.paragraph.content().styles[style_index as usize].source
  }

  pub fn set_atom_size(&mut self, item: u32, size: Size<f32>, baseline: Option<f32>) {
    let slot = self
      .block
      .boxes
      .binary_search_by_key(&item, |entry| entry.item)
      .expect("set_atom_size addresses an atom this flow was built with");
    let spec = self.paragraph.content().atoms[slot].spec;
    if spec.size == size && spec.baseline == baseline {
      return;
    }
    self.paragraph.set_atom_size(slot, size, baseline);
    self.memo.mark_boxes_dirty();
    self.memo.forget();
    self.intrinsic = None;
  }

  #[must_use]
  pub fn atoms(&self) -> &[PlacedBox] {
    &self.expect_result().atoms
  }

  #[must_use]
  pub fn static_position(&self, item: u32) -> Point<f32> {
    let (byte, edges_before) = (item..small(self.items.len()))
      .find_map(|item| self.start_of(item))
      .unwrap_or_else(|| (small(self.paragraph.text().len()), u32::MAX));
    self.view().static_position(byte, edges_before)
  }

  #[must_use]
  pub fn fragments(&self) -> &[InlineFragment] {
    let result = self.expect_result();
    result.fragments.get_or_init(|| self.compute_fragments())
  }

  #[must_use]
  pub fn item_source_range(&self, item: u32) -> Option<Range<u32>> {
    if item as usize >= self.items.len() {
      return None;
    }
    self.block.item_units.get(item as usize).cloned()
  }

  fn start_of(&self, item: u32) -> Option<(u32, u32)> {
    let block = &self.block;
    let behind_atoms = |byte: u32| {
      let atoms = block.boxes.partition_point(|entry| entry.item < item);
      (byte + OBJECT_LEN * small(atoms), u32::MAX)
    };
    match self.items[item as usize] {
      Built::Run => {
        let index = block.ranges.partition_point(|range| range.item < item);
        let range = block.ranges.get(index)?;
        (range.item == item).then(|| behind_atoms(range.bytes.start))
      }
      Built::Atom => {
        let slot = block
          .boxes
          .binary_search_by_key(&item, |entry| entry.item)
          .ok()?;
        Some(behind_atoms(block.boxes[slot].byte))
      }
      Built::Open | Built::Close => {
        let places = &self.boxes.places;
        let span = places.item_span.get(item as usize).copied().flatten()?;
        let span = &places.spans[span as usize];
        let landing = if span.item == item {
          span.start
        } else {
          span.end
        };
        Some((landing.byte, landing.edges_before))
      }
    }
  }

  #[must_use]
  pub fn range_boxes(&self, start: u32, end: u32) -> Option<Vec<Rect<f32>>> {
    let result = self.expect_result();
    let reported = result
      .natural
      .iter()
      .zip(&result.lines.lines)
      .map(|(source, line)| (source.units(), line.geometry));
    let content = ContentEnd {
      byte: small(self.block.text.len()),
      atoms: self.block.boxes.len(),
    };
    self
      .view()
      .range_boxes(&self.block, reported, content, start, end)
  }

  fn place_atoms(&self, lines: &MeasuredLines) -> Vec<PlacedBox> {
    let atoms = &self.paragraph.content().atoms;
    if atoms.is_empty() {
      return Vec::new();
    }
    (0..lines.lines.len())
      .flat_map(|index| lines.items(index).iter().map(move |item| (index, item)))
      .filter_map(|(index, item)| match item.kind {
        ItemKind::Atom { slot, top } => {
          let spec = &atoms[slot as usize].spec;
          Some(PlacedBox::Visible {
            id: spec.id,
            line: small(index),
            origin: Point::new(item.x, top),
            size: spec.size,
          })
        }
        _ => None,
      })
      .collect()
  }

  fn expect_result(&self) -> &FlowResult {
    self
      .result
      .as_ref()
      .expect("an InlineFlow is read after a layout")
  }

  fn intrinsic(&mut self, measures: &Measures, indent: f32) -> ContentWidths {
    if let Some(intrinsic) = self.intrinsic
      && intrinsic.indent.to_bits() == indent.to_bits()
    {
      return intrinsic.widths;
    }
    let widths = if self.paragraph.is_empty() {
      ContentWidths::default()
    } else {
      self
        .paragraph
        .content_widths(measures, indent, self.style.indent)
    };
    self.intrinsic = Some(Intrinsic { indent, widths });
    widths
  }
}

fn lay_in(items: &[InlineFlowItem<'_>]) -> (NormalizedBlock, Content, InlineBoxes) {
  let mut specs = Vec::new();
  let mut breaking = vec![BreakStyle::default(); items.len()];
  let mut open = 0_usize;
  let mut core: Vec<InlineItem<'_>> = items
    .iter()
    .enumerate()
    .map(|(index, item)| match item {
      InlineFlowItem::Run(run) => {
        breaking[index] = run.breaking;
        InlineItem::Run(TextRunItem {
          text: run.text,
          style: run.style,
          white_space: run.white_space,
          text_security: run.text_security,
        })
      }
      InlineFlowItem::Atom(atom) => {
        breaking[index].text_wrap = atom.text_wrap;
        InlineItem::Box(InlineBoxSpec {
          id: index as u64,
          size: Size::ZERO,
          baseline: None,
          vertical_align: atom.vertical_align,
        })
      }
      InlineFlowItem::Open(spec) => {
        specs.push(BoxSpec::new(spec.style, spec.direction, spec.edges));
        open += 1;
        InlineItem::Marker
      }
      InlineFlowItem::Close => {
        open = open.saturating_sub(1);
        InlineItem::Marker
      }
    })
    .collect();
  core.extend(core::iter::repeat_n(InlineItem::Marker, open));
  let (block, places) = normalize(&core, WhiteSpaceProcessing::Css);
  let mut content = Content::of(
    &block,
    &core,
    WhiteSpaceProcessing::Css,
    RunBreaking::PerItem(&breaking),
  );
  let places = edge::place_edges(&mut content, &block, places, items);
  (block, content, InlineBoxes { specs, places })
}

impl Retained for InlineFlow {
  fn memo(&self) -> &BreakMemo {
    &self.memo
  }

  fn memo_mut(&mut self) -> &mut BreakMemo {
    &mut self.memo
  }

  fn retained(&self) -> Option<BlockConstraint> {
    self.result.as_ref().map(|result| result.constraint)
  }

  fn layout_at(&mut self, context: &mut TextContext, constraint: BlockConstraint) {
    let left = self.style.text_align.is_left(self.style.direction);
    if self.memo.holds(
      self.retained(),
      self.fits_from().filter(|_| left),
      constraint,
    ) {
      if let Some(result) = &mut self.result {
        result.constraint = constraint;
      }
      return;
    }
    let measures = context.measures();
    let ContentWidths { min, max } = self.intrinsic(measures, constraint.indent);
    self.memo.begin_break();
    let lines = self.paragraph.lay_out(
      measures,
      &LineRequest {
        constraint,
        indent: self.style.indent,
        max_lines: None,
        align: self.style.text_align,
        direction: self.style.direction,
      },
    );
    let natural = LaidOut {
      paragraph: &self.paragraph,
      lines: &lines,
      measures,
    }
    .source_lines(&self.block);
    let width = constraint
      .max_advance()
      .map_or(max, |available| max.min(min.max(available)));
    self.result = Some(FlowResult {
      constraint,
      natural,
      size: Size::new(width, lines.size.height),
      atoms: self.place_atoms(&lines),
      fragments: OnceLock::new(),
      lines,
    });
  }

  fn reported(&self) -> BlockMetrics {
    let result = self.expect_result();
    BlockMetrics {
      size: result.size,
      ..result.lines.metrics()
    }
  }

  fn fits_from(&self) -> Option<f32> {
    let result = self.result.as_ref()?;
    result
      .constraint
      .max_advance()
      .is_none()
      .then_some(result.lines.size.width)
  }
}

impl InlineFlow {
  #[must_use]
  pub fn laid_out(&self) -> ParagraphLines<'_> {
    ParagraphLines::new(self.view(), &self.expect_result().atoms)
  }

  #[must_use]
  pub fn has_tabs(&self) -> bool {
    !self.block.tabs.is_empty()
  }
}

#[cfg(test)]
impl InlineFlow {
  pub(crate) fn first_baseline(&self) -> Option<f32> {
    self.reported().first_baseline
  }

  pub(crate) fn last_baseline(&self) -> Option<f32> {
    self.reported().last_baseline
  }

  pub(crate) const fn break_count(&self) -> u32 {
    self.memo.breaks()
  }

  pub(crate) fn max_content_width(&mut self, context: &mut TextContext, indent: f32) -> f32 {
    self.intrinsic(context.measures(), indent).max
  }

  pub(crate) fn line_geometry(&self) -> Vec<super::paragraph::LineGeometry> {
    let paragraph = self.laid_out();
    paragraph.lines().map(|line| line.geometry()).collect()
  }
}
