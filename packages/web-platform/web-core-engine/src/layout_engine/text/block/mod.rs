// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Lynx text-block layout: one flattened paragraph with inline atomic boxes.
//!
//! This is the standalone home of Lynx `<text>` layout semantics, on the
//! shared paragraph core ([`crate::layout_engine::text::measured`]), which owns
//! analysis, breaking and positions; this module adds only what a Lynx
//! `<text>` has: `text-maxline` / `text-maxlength` truncation, the `layout`
//! event's per-line reports and the Lynx answers of source-range queries. It
//! takes its own parameter structs instead of
//! [`LayoutInput`](crate::layout_engine::tree::LayoutInput): the capabilities
//! that define it are element attributes and Lynx-specific grammar with no home
//! in the box wire format. The web reference implementation's truncation
//! algorithm is the only inspectable one, and this module follows it.
//!
//! A new width breaks the same paragraph again. A truncating layout makes one
//! more paragraph, the content up to the cut and the marker, and that is what
//! is shown. Changed text or styles mean a new [`TextBlock`]; there is no
//! in-place path. A changed `text-maxlength` changes the text: the content is
//! cut to it, with its dots appended, before it is analysed.

mod range;
mod style;
mod truncate;

use core::fmt;
use core::num::NonZeroU32;
use std::rc::Rc;

pub use style::{BlockStyle, TextOverflow};
use truncate::{CutPlan, OverflowCut, Tail};

use stylo::values::computed::font::FontFamily;

use super::measured::{
  BaseDirection, Content, FIT_SLACK, ItemKind, LaidOut, LineRequest, MeasuredLines,
  MeasuredParagraph, Measures, NaturalLine, Root, StyledRun, names_any, small,
};
use super::paragraph::content::{NormalizedBlock, normalize};
use super::paragraph::memo::{BreakMemo, Retained};
use super::paragraph::tab::TabStops;
pub use super::paragraph::{
  BlockConstraint, BlockMetrics, InlineBoxSpec, InlineItem, RunStyle, TextAlign, TextRunItem,
  TextSecurity, VerticalAlign, WhiteSpaceCollapse, WordBreak,
};
use super::paragraph::{IndentKeywords, LineGeometry, ParagraphLines, RunBreaking};
pub(crate) use super::paragraph::{OffsetMap, TextWrap};
use crate::layout_engine::geometry::{Point, Size};
use crate::layout_engine::text::TextContext;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SourceItem {
  Content(u32),
  Truncation(u32),
  Ellipsis { item: u32 },
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LineInfo {
  pub source_start: u32,
  pub source_end: u32,
  pub ellipsis_count: u32,
  pub(crate) top: f32,
  pub(crate) baseline: f32,
  pub(crate) height: f32,
}

impl LineInfo {
  const fn geometry(&self) -> LineGeometry {
    LineGeometry {
      top: self.top,
      height: self.height,
      baseline: self.baseline,
    }
  }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum PlacedBox {
  Visible {
    id: u64,
    line: u32,
    origin: Point<f32>,
    size: Size<f32>,
  },
  Hidden {
    id: u64,
  },
}

const DOTS: &str = "...";

struct LayoutResult {
  constraint: BlockConstraint,
  shown: MeasuredLines,
  display: Option<Box<DisplayPart>>,
  lines: Vec<LineInfo>,
  boxes: Vec<PlacedBox>,
  size: Size<f32>,
}

struct DisplayPart {
  paragraph: MeasuredParagraph,
  tail: Tail,
  cut_byte: u32,
  content_slots: usize,
}

pub struct TextBlock {
  style: BlockStyle,
  measures: Rc<Measures>,
  block: NormalizedBlock,
  paragraph: MeasuredParagraph,
  dropped: Vec<u64>,
  truncation: Option<Box<TruncationContent>>,
  length_cut: Option<LengthCut>,
  result: Option<LayoutResult>,
  memo: BreakMemo,
}

#[derive(Debug, Clone, Copy)]
struct LengthCut {
  content_end: u32,
  dots_of: Option<u32>,
}

#[derive(Debug)]
struct TruncationContent {
  content: Content,
  natural_width: Option<f32>,
}

impl fmt::Debug for TextBlock {
  fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
    formatter.debug_struct("TextBlock").finish_non_exhaustive()
  }
}

impl TextBlock {
  #[must_use]
  pub fn new(
    context: &mut TextContext,
    block_style: BlockStyle,
    items: &[InlineItem<'_>],
    truncation: Option<&[InlineItem<'_>]>,
  ) -> Self {
    let mut block_style = block_style;
    let strut = block_style
      .strut
      .take()
      .or_else(|| block_style.strut_line_when_empty.then(RunStyle::default));
    let processing = block_style.processing(true);
    let (mut block, _) = normalize(items, processing);
    let length_cut = cut_for_length(&mut block, &block_style, truncation.is_some());
    let mut natural = Content::of(
      &block,
      items,
      processing,
      RunBreaking::Uniform(block_style.breaking()),
    );
    if let Some(item) = length_cut.and_then(|cut| cut.dots_of) {
      let dots = small(items.len());
      natural.push(DOTS, dots_style(&natural, item, dots));
      block.append_inserted(DOTS, dots);
    }
    let dropped = block
      .dropped_boxes
      .iter()
      .filter_map(|&item| match items[item as usize] {
        InlineItem::Box(spec) => Some(spec.id),
        _ => None,
      })
      .collect();
    let paragraph = MeasuredParagraph::new(
      natural,
      Root {
        strut,
        direction: BaseDirection::FromText,
        tab_stops: TabStops::Native,
        strut_line_when_empty: block_style.strut_line_when_empty,
        final_empty_line: block.map.final_empty_line(),
      },
    );
    let truncation = truncation.map(|items| {
      let processing = block_style.processing(false);
      let (block, _) = normalize(items, processing);
      Box::new(TruncationContent {
        content: Content::of(
          &block,
          items,
          processing,
          RunBreaking::Uniform(block_style.breaking()),
        ),
        natural_width: None,
      })
    });
    let built = Self {
      style: block_style,
      measures: Rc::clone(context.measures()),
      block,
      paragraph,
      dropped,
      truncation,
      length_cut,
      result: None,
      memo: BreakMemo::new(),
    };
    debug_assert!(
      {
        let mut ids = built.box_ids();
        ids.sort_unstable();
        ids.windows(2).all(|pair| pair[0] != pair[1])
      },
      "box ids are unique within one block",
    );
    built
  }

  fn box_ids(&self) -> Vec<u64> {
    let shown = &self.paragraph.content().atoms;
    let truncation = self
      .truncation
      .iter()
      .flat_map(|part| part.content.atoms.iter());
    shown
      .iter()
      .chain(truncation)
      .map(|atom| atom.spec.id)
      .chain(self.dropped.iter().copied())
      .collect()
  }

  pub(crate) fn families(&self) -> impl Iterator<Item = &FontFamily> {
    self
      .paragraph
      .styles()
      .chain(self.truncation_styles())
      .map(|style| &style.font_family)
  }

  pub fn fonts_changed(&mut self, families: &[&str]) -> bool {
    let named = families.is_empty() || self.families().any(|family| names_any(family, families));
    if named {
      self.paragraph.forget_fonts();
      if let Some(part) = &mut self.truncation {
        part.natural_width = None;
      }
      self.memo.forget();
      self.result = None;
    }
    named
  }

  fn truncation_styles(&self) -> impl Iterator<Item = &RunStyle> {
    self
      .truncation
      .iter()
      .flat_map(|part| part.content.styles.iter())
      .map(|run| &run.style)
  }

  pub fn set_style(&mut self, mut style: BlockStyle) {
    debug_assert!(
      self.shaped_as(&style),
      "a shaping input change needs a new block"
    );
    style.strut = None;
    if self.style == style {
      return;
    }
    self.style = style;
    self.memo.forget();
    self.result = None;
  }

  #[must_use]
  pub fn shaped_with<'a>(
    &self,
    style: &BlockStyle,
    runs: impl IntoIterator<Item = &'a RunStyle>,
  ) -> bool {
    let styles = &self.paragraph.content().styles;
    let length_dots = usize::from(self.length_cut.is_some_and(|cut| cut.dots_of.is_some()));
    let built = styles[..styles.len() - length_dots]
      .iter()
      .map(|run| &run.style)
      .chain(self.truncation_styles());
    self.shaped_as(style) && built.eq(runs)
  }

  fn shaped_as(&self, style: &BlockStyle) -> bool {
    style.shapes_as(&self.style, self.paragraph.strut())
  }

  pub fn probe(&mut self, context: &mut TextContext, constraint: BlockConstraint) -> BlockMetrics {
    Retained::probe(self, context, constraint)
  }

  pub fn commit(&mut self, context: &mut TextContext, constraint: BlockConstraint) -> BlockMetrics {
    Retained::commit(self, context, constraint)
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
    Retained::restore_committed(self, context)
  }

  pub fn min_content_width(&mut self, context: &mut TextContext, indent: f32) -> f32 {
    if let Some(width) = self.memo.min_content(indent) {
      return width;
    }
    let width =
      self
        .paragraph
        .min_content_width(context.measures(), indent, BlockStyle::INDENT_KEYWORDS);
    self.memo.set_min_content(indent, width);
    width
  }

  pub fn set_box_size(&mut self, id: u64, size: Size<f32>, baseline: Option<f32>) {
    let shown = self.paragraph.content().atoms.iter();
    let slot = shown.clone().position(|atom| atom.spec.id == id);
    let (current, truncation_slot) = if let Some(slot) = slot {
      (self.paragraph.content().atoms[slot].spec, None)
    } else if let Some(found) = self.truncation.as_ref().and_then(|part| {
      let slot = part
        .content
        .atoms
        .iter()
        .position(|atom| atom.spec.id == id)?;
      Some((part.content.atoms[slot].spec, Some(slot)))
    }) {
      found
    } else {
      assert!(
        self.dropped.contains(&id),
        "set_box_size addresses a box this block was built with"
      );
      return;
    };
    if current.size == size && current.baseline == baseline {
      return;
    }
    if let Some(slot) = slot {
      self.paragraph.set_atom_size(slot, size, baseline);
    }
    if let (Some(slot), Some(part)) = (truncation_slot, &mut self.truncation) {
      let spec = &mut part.content.atoms[slot].spec;
      spec.size = size;
      spec.baseline = baseline;
      part.natural_width = None;
    }
    self.memo.mark_boxes_dirty();
    self.memo.forget();
  }

  const fn request(&self, constraint: BlockConstraint, max_lines: Option<u32>) -> LineRequest {
    LineRequest {
      constraint,
      indent: BlockStyle::INDENT_KEYWORDS,
      max_lines,
      align: self.style.text_align,
      direction: self.style.direction,
    }
  }

  fn finish(
    &self,
    measures: &Measures,
    natural: MeasuredLines,
    natural_lines: &[NaturalLine],
    plan: Option<&CutPlan>,
    constraint: BlockConstraint,
  ) -> LayoutResult {
    let visible = plan.map_or(natural_lines.len(), |plan| plan.cut_line as usize + 1);
    let display = plan.map(|plan| {
      let part = Box::new(self.display_part(plan));
      let request = self.request(constraint, Some(small(visible)));
      (part.paragraph.lay_out(measures, &request), part)
    });
    let (shown, shown_paragraph) = display
      .as_ref()
      .map_or((&natural, &self.paragraph), |(lines, part)| {
        (lines, &part.paragraph)
      });

    let mut lines = Vec::with_capacity(visible);
    let mut bottom = 0.0_f32;
    for (index, source) in natural_lines.iter().enumerate().take(visible) {
      let line = shown
        .lines
        .get(index)
        .filter(|line| source.is_empty() || !line.bytes().is_empty())
        .unwrap_or(&natural.lines[index]);
      let LineGeometry {
        top,
        height,
        baseline,
      } = line.geometry;
      bottom = bottom.max(top + height);
      lines.push(LineInfo {
        source_start: source.start_unit,
        source_end: source.end_unit,
        ellipsis_count: plan
          .filter(|plan| plan.cut_line as usize == index)
          .map_or(0, |plan| source.end_unit.saturating_sub(plan.cut_unit)),
        top,
        baseline,
        height,
      });
    }
    let boxes = self.place_boxes(shown_paragraph, shown, plan);
    let size = Size::new(shown.size.width, bottom);
    let (shown, display) = match display {
      Some((lines, part)) => (lines, Some(part)),
      None => (natural, None),
    };
    LayoutResult {
      constraint,
      shown,
      display,
      lines,
      boxes,
      size,
    }
  }

  fn display_part(&self, plan: &CutPlan) -> DisplayPart {
    let content_slots = self
      .block
      .boxes
      .partition_point(|entry| entry.unit < plan.cut_unit);
    let mut content = self.paragraph.content().head(plan.cut_byte, content_slots);
    match plan.tail {
      Tail::None => {}
      Tail::Dots { count, item } => {
        content.push(&DOTS[..count as usize], dots_style(&content, item, item));
      }
      Tail::Truncation => content.append(
        &self
          .truncation
          .as_ref()
          .expect("a truncation tail needs truncation content")
          .content,
      ),
    }
    let paragraph = MeasuredParagraph::new(
      content,
      Root {
        strut: self.paragraph.strut().cloned(),
        direction: BaseDirection::FromText,
        tab_stops: TabStops::Native,
        strut_line_when_empty: false,
        final_empty_line: false,
      },
    );
    DisplayPart {
      paragraph,
      tail: plan.tail,
      cut_byte: plan.cut_byte,
      content_slots,
    }
  }

  fn place_boxes(
    &self,
    paragraph: &MeasuredParagraph,
    lines: &MeasuredLines,
    plan: Option<&CutPlan>,
  ) -> Vec<PlacedBox> {
    let atoms = &paragraph.content().atoms;
    let mut boxes = Vec::new();
    if !atoms.is_empty() {
      for index in 0..lines.lines.len() {
        for item in lines.items(index) {
          if let ItemKind::Atom { slot, top } = item.kind {
            let spec = &atoms[slot as usize].spec;
            boxes.push(PlacedBox::Visible {
              id: spec.id,
              line: small(index),
              origin: Point::new(item.x, top),
              size: spec.size,
            });
          }
        }
      }
    }
    let on_lines = boxes.len();
    let hidden = |id: u64| PlacedBox::Hidden { id };
    boxes.extend(atoms[on_lines..].iter().map(|atom| hidden(atom.spec.id)));
    let content = &self.paragraph.content().atoms;
    let cut = plan.map_or(content.len(), |plan| {
      self
        .block
        .boxes
        .partition_point(|entry| entry.unit < plan.cut_unit)
    });
    boxes.extend(content[cut..].iter().map(|atom| hidden(atom.spec.id)));
    boxes.extend(self.dropped.iter().copied().map(hidden));
    if plan.is_none_or(|plan| !plan.truncation_visible)
      && let Some(part) = &self.truncation
    {
      boxes.extend(part.content.atoms.iter().map(|atom| hidden(atom.spec.id)));
    }
    boxes
  }

  fn overflow_cut(
    &mut self,
    measures: &Measures,
    natural: &MeasuredLines,
    natural_lines: &[NaturalLine],
    width: Option<f32>,
  ) -> Option<OverflowCut> {
    if self.style.text_wrap != TextWrap::NoWrap {
      return None;
    }
    let width = width?;
    let [source] = natural_lines else { return None };
    let line = natural.lines.first()?;
    let width = width - line.indent;
    if line.advance - line.hanging <= width + FIT_SLACK {
      return None;
    }
    let marker = self
      .truncation
      .is_some()
      .then(|| self.measure_truncation(measures));
    let view = LaidOut {
      paragraph: &self.paragraph,
      lines: natural,
      measures,
    };
    let fit = view.clip_boundary(&self.block, 0, source, width);

    if let Some(marker) = marker {
      if marker >= width {
        return Some(OverflowCut {
          unit: source.start_unit,
          truncation_visible: false,
        });
      }
      let shown = NaturalLine {
        end_unit: fit,
        ..*source
      };
      return Some(OverflowCut {
        unit: view.retreat_for_width(&self.block, 0, &shown, marker),
        truncation_visible: true,
      });
    }

    if self.style.overflow != TextOverflow::Ellipsis {
      return None;
    }
    let mut unit = fit;
    let mut item = self.dots_item_at(unit)?;
    loop {
      let style = self.paragraph.content().run_of(item);
      let dots = measures.advance_of(&style.style, DOTS);
      unit = unit.min(view.clip_boundary(&self.block, 0, source, (width - dots).max(0.0)));
      let at_cut = self.dots_item_at(unit)?;
      if at_cut == item {
        break;
      }
      item = at_cut;
    }
    Some(OverflowCut {
      unit,
      truncation_visible: false,
    })
  }

  fn dots_item_at(&self, unit: u32) -> Option<u32> {
    let block = &self.block;
    let cut_byte = block
      .map
      .unit_to_byte(&block.text, unit)
      .unwrap_or_else(|| self.content_end());
    truncate::dots_item(&block.ranges, cut_byte)
  }

  fn measure_truncation(&mut self, measures: &Measures) -> f32 {
    let part = self
      .truncation
      .as_mut()
      .expect("caller checked for truncation content");
    *part.natural_width.get_or_insert_with(|| {
      let paragraph = MeasuredParagraph::new(
        part.content.clone(),
        Root {
          strut: None,
          direction: BaseDirection::FromText,
          tab_stops: TabStops::Native,
          strut_line_when_empty: false,
          final_empty_line: false,
        },
      );
      paragraph
        .content_widths(measures, 0.0, IndentKeywords::default())
        .max
    })
  }

  pub(crate) fn view(&self) -> LaidOut<'_> {
    let result = self.expect_result();
    LaidOut {
      paragraph: result
        .display
        .as_ref()
        .map_or(&self.paragraph, |part| &part.paragraph),
      lines: &result.shown,
      measures: &self.measures,
    }
  }

  fn content_end(&self) -> u32 {
    self
      .length_cut
      .map_or_else(|| small(self.block.text.len()), |cut| cut.content_end)
  }

  fn shown_content(&self) -> (usize, usize) {
    let display = self.expect_result().display.as_ref();
    let end = self.content_end();
    display.map_or((end as usize, self.block.boxes.len()), |part| {
      (part.cut_byte.min(end) as usize, part.content_slots)
    })
  }

  #[must_use]
  pub fn offset_map(&self) -> OffsetMap<'_> {
    let block = &self.block;
    let (cut_byte, shown_boxes) = self.shown_content();
    let text = &block.text[..self.content_end() as usize];
    OffsetMap::new(text, &block.map, cut_byte, &block.boxes, shown_boxes)
      .cut_for_length(self.length_cut.is_some())
  }

  #[must_use]
  pub fn style_count(&self) -> usize {
    self.view().paragraph.content().styles.len()
  }

  #[must_use]
  pub fn source_of(&self, style_index: u32) -> SourceItem {
    let result = self.expect_result();
    let source = self.view().paragraph.content().styles[style_index as usize].source;
    let natural = &self.paragraph.content().styles;
    let length_dots = self.length_cut.and_then(|cut| cut.dots_of);
    let is_length_dots = natural.last().is_some_and(|last| last.source == source);
    let tail = result
      .display
      .as_ref()
      .filter(|_| style_index as usize >= natural.len())
      .map(|part| part.tail);
    match (tail, length_dots) {
      (Some(Tail::Truncation), _) => SourceItem::Truncation(source),
      (_, Some(item)) if is_length_dots => SourceItem::Ellipsis { item },
      (Some(_), _) => SourceItem::Ellipsis { item: source },
      (None, _) => SourceItem::Content(source),
    }
  }

  #[must_use]
  pub fn lines(&self) -> &[LineInfo] {
    &self.expect_result().lines
  }

  #[must_use]
  pub fn boxes(&self) -> &[PlacedBox] {
    &self.expect_result().boxes
  }

  #[must_use]
  pub fn size(&self) -> Size<f32> {
    self.expect_result().size
  }

  fn expect_result(&self) -> &LayoutResult {
    self
      .result
      .as_ref()
      .expect("a TextBlock is read after layout()")
  }
}

impl Retained for TextBlock {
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
    self.memo.begin_break();
    let measures = context.measures();
    let max_lines = self.style.max_lines.map(NonZeroU32::get);
    let natural = self
      .paragraph
      .lay_out(measures, &self.request(constraint, max_lines));
    let natural_lines = LaidOut {
      paragraph: &self.paragraph,
      lines: &natural,
      measures,
    }
    .source_lines(&self.block);

    if self.paragraph.is_empty() {
      let mut result = self.finish(measures, natural, &natural_lines, None, constraint);
      result.size.width = 0.0;
      self.result = Some(result);
      return;
    }

    let more_content = natural_lines.last().is_some_and(|line| {
      line.consumed_end < self.block.map.shown_len()
        || (self.length_cut.is_some() && (line.end_byte as usize) < self.block.text.len())
    });
    let truncation_width =
      (more_content && self.truncation.is_some()).then(|| self.measure_truncation(measures));
    let width = constraint.max_advance();
    let overflow_cut = self.overflow_cut(measures, &natural, &natural_lines, width);
    let plan = truncate::plan(
      &truncate::Broken {
        view: LaidOut {
          paragraph: &self.paragraph,
          lines: &natural,
          measures,
        },
        block: &self.block,
        lines: &natural_lines,
        content_end: self.content_end(),
        more_content,
      },
      self.style.overflow,
      truncate::Marker {
        present: self.truncation.is_some(),
        width: truncation_width,
      },
      overflow_cut,
      width,
    );
    self.result = Some(self.finish(measures, natural, &natural_lines, plan.as_ref(), constraint));
  }

  fn reported(&self) -> BlockMetrics {
    let result = self.expect_result();
    BlockMetrics {
      size: result.size,
      first_baseline: result.lines.first().map(|line| line.baseline),
      last_baseline: result.lines.last().map(|line| line.baseline),
    }
  }

  fn fits_from(&self) -> Option<f32> {
    let result = self.result.as_ref()?;
    (result.constraint.max_advance().is_none() && result.display.is_none())
      .then_some(result.shown.size.width)
  }
}

fn cut_for_length(
  block: &mut NormalizedBlock,
  style: &BlockStyle,
  has_truncation: bool,
) -> Option<LengthCut> {
  let max_chars = style.max_chars?;
  let content_end = block.map.unit_to_byte(&block.text, max_chars)?;
  let dots_of = (!has_truncation && style.overflow == TextOverflow::Ellipsis)
    .then(|| truncate::dots_item(&block.ranges, content_end))
    .flatten();
  block.cut_at(max_chars);
  Some(LengthCut {
    content_end,
    dots_of,
  })
}

fn dots_style(content: &Content, item: u32, source: u32) -> StyledRun {
  StyledRun {
    hanging: WhiteSpaceCollapse::Collapse,
    source,
    ..content.run_of(item).clone()
  }
}

impl TextBlock {
  #[must_use]
  pub fn laid_out(&self) -> ParagraphLines<'_> {
    ParagraphLines::new(self.view(), &self.expect_result().boxes)
  }

  #[must_use]
  pub fn has_tabs(&self) -> bool {
    !self.block.tabs.is_empty()
  }
}

#[cfg(any(test, feature = "layout-test-utils"))]
impl TextBlock {
  #[doc(hidden)]
  #[must_use]
  pub const fn break_count(&self) -> u32 {
    self.memo.breaks()
  }
}

#[cfg(test)]
impl TextBlock {
  pub(crate) fn is_rtl(&self) -> bool {
    self.view().paragraph.is_rtl()
  }

  pub(crate) fn truncated(&self) -> bool {
    self.length_cut.is_some() || self.expect_result().display.is_some()
  }

  pub(crate) fn truncation_visible(&self) -> bool {
    let display = self.expect_result().display.as_ref();
    display.is_some_and(|part| part.tail == Tail::Truncation)
  }

  pub(crate) fn first_baseline(&self) -> Option<f32> {
    self.reported().first_baseline
  }

  pub(crate) fn last_baseline(&self) -> Option<f32> {
    self.reported().last_baseline
  }

  pub(crate) fn line_advance(&self, index: usize) -> f32 {
    self.expect_result().shown.lines[index].advance
  }

  pub(in crate::layout_engine) fn content_widths(&self) -> super::measured::ContentWidths {
    let lines = &self.view().lines.lines;
    let indent = lines.first().map_or(0.0, |line| line.indent);
    self
      .paragraph
      .content_widths(&self.measures, indent, BlockStyle::INDENT_KEYWORDS)
  }
}

#[cfg(test)]
mod tests {
  use stylo::Atom;
  use stylo::values::computed::font::{
    FamilyName, FontFamily, FontFamilyList, FontFamilyNameSyntax, SingleFontFamily,
  };

  use core::cell::Cell;
  use std::rc::Rc;

  use super::*;
  use crate::layout_engine::text::TextContext;
  use crate::layout_engine::text::measured::{Asked, Counted, EmSquares};

  pub(super) fn text_context() -> TextContext {
    TextContext::new(Box::new(EmSquares))
  }

  pub(super) fn ahem_style() -> RunStyle {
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
      ..RunStyle::default()
    }
  }

  #[test]
  fn a_truncated_block_keeps_its_cut_and_no_display_text() {
    let mut context = text_context();
    let style = ahem_style();
    let run = |text| {
      [InlineItem::Run(TextRunItem {
        text,
        style: &style,
        white_space: WhiteSpaceCollapse::Collapse,
        text_security: TextSecurity::None,
      })]
    };
    let clamped = BlockStyle {
      max_lines: NonZeroU32::new(1),
      overflow: TextOverflow::Ellipsis,
      ..BlockStyle::default()
    };
    let items = run("aaaa bbbb");
    let tail = run("cc");
    for (truncation, width, expected) in [
      (
        None,
        60.0,
        Some((1, Tail::Dots { count: 3, item: 0 }, "a...")),
      ),
      (Some(&tail[..]), 50.0, Some((2, Tail::Truncation, "aacc"))),
      (None, 90.0, None),
    ] {
      let mut block = TextBlock::new(&mut context, clamped.clone(), &items, truncation);
      block.commit(&mut context, BlockConstraint::new(Some(width), 0.0));
      let kept = block.expect_result().display.as_deref().map(|part| {
        let &DisplayPart {
          paragraph: _,
          tail,
          cut_byte,
          content_slots: _,
        } = part;
        (cut_byte, tail)
      });
      assert_eq!(kept, expected.map(|(cut_byte, tail, _)| (cut_byte, tail)));
      let shown = expected.map_or("aaaa bbbb", |(_, _, shown)| shown);
      let lines = block.laid_out();
      let text: String = lines
        .lines()
        .flat_map(|line| line.items().collect::<Vec<_>>())
        .map(|item| match item {
          crate::layout_engine::text::paragraph::LineItem::Run(run) => run.text(),
          crate::layout_engine::text::paragraph::LineItem::Box(_) => panic!("no box"),
        })
        .collect();
      assert_eq!(text, shown);
    }
  }

  fn counted_context() -> (TextContext, Rc<Cell<Asked>>) {
    let (host, asked) = Counted::new(EmSquares);
    (TextContext::new(Box::new(host)), asked)
  }

  #[test]
  fn a_box_resize_and_a_width_already_used_ask_the_host_nothing() {
    let (mut context, asked) = counted_context();
    let style = ahem_style();
    let items = [
      ahem_run("aaaa aaaa", &style),
      InlineItem::Box(InlineBoxSpec {
        id: 1,
        size: Size::new(10.0, 10.0),
        baseline: None,
        vertical_align: VerticalAlign::Baseline,
      }),
    ];
    let mut block = TextBlock::new(&mut context, BlockStyle::default(), &items, None);
    assert_eq!(
      asked.get(),
      Asked::default(),
      "a new block measures nothing"
    );

    block.commit(&mut context, BlockConstraint::new(Some(50.0), 0.0));
    let narrow = asked.get();
    let broken_lines = block.lines().len();
    block.commit(&mut context, BlockConstraint::new(None, 0.0));
    let both = asked.get();
    assert_eq!(both, narrow, "the whole text was tried as one line");
    assert_eq!(block.lines().len(), 1);
    assert_ne!(block.lines().len(), broken_lines);

    block.set_box_size(1, Size::new(40.0, 40.0), None);
    block.commit(&mut context, BlockConstraint::new(Some(50.0), 0.0));
    assert_eq!(block.lines().len(), 3);
    assert_eq!(asked.get(), both);
  }

  #[test]
  fn a_repeated_truncation_asks_the_host_nothing() {
    let (mut context, asked) = counted_context();
    let style = ahem_style();
    let items = [ahem_run("aaaa aaaa aaaa", &style)];
    let tail_style = RunStyle {
      font_size: 5.0,
      ..ahem_style()
    };
    let tail = [ahem_run("XX", &tail_style)];
    let block_style = BlockStyle {
      max_lines: core::num::NonZeroU32::new(2),
      ..BlockStyle::default()
    };
    let mut block = TextBlock::new(&mut context, block_style, &items, Some(&tail));
    block.commit(&mut context, BlockConstraint::new(Some(50.0), 0.0));
    assert!(block.truncation_visible());
    let first = asked.get();
    block.commit(&mut context, BlockConstraint::new(Some(50.0), 0.0));
    assert_eq!(asked.get(), first);

    block.commit(&mut context, BlockConstraint::new(Some(60.0), 0.0));
    let second = asked.get();
    block.commit(&mut context, BlockConstraint::new(Some(50.0), 0.0));
    block.commit(&mut context, BlockConstraint::new(Some(60.0), 0.0));
    assert_eq!(asked.get(), second);
    assert_eq!(
      second.metrics, first.metrics,
      "the fonts of the text and of the truncation content are asked about once"
    );
  }

  fn ahem_run<'a>(text: &'a str, style: &'a RunStyle) -> InlineItem<'a> {
    InlineItem::Run(TextRunItem {
      text,
      style,
      white_space: WhiteSpaceCollapse::Collapse,
      text_security: TextSecurity::None,
    })
  }

  #[test]
  fn a_width_the_max_content_lines_fit_reuses_them() {
    let mut context = text_context();
    let style = ahem_style();
    let items = [ahem_run("aaaa aaaa", &style)];
    let mut block = TextBlock::new(&mut context, BlockStyle::default(), &items, None);

    let max_content = block.probe(&mut context, BlockConstraint::new(None, 0.0));
    assert_eq!(block.break_count(), 1);
    assert!((max_content.size.width - 90.0).abs() < f32::EPSILON);

    assert_eq!(
      block.probe(&mut context, BlockConstraint::new(Some(120.0), 0.0)),
      max_content
    );
    assert_eq!(block.break_count(), 1);

    assert_eq!(
      block.commit(&mut context, BlockConstraint::new(Some(90.0), 0.0)),
      max_content
    );
    assert_eq!(block.break_count(), 1);
    assert!(!block.is_probe_dirty());
    assert!(!block.restore_committed(&mut context));
    assert_eq!(block.lines().len(), 1);

    let wrapped = block.probe(&mut context, BlockConstraint::new(Some(89.0), 0.0));
    assert_eq!(block.break_count(), 2);
    assert!(wrapped.size.height > max_content.size.height);
    block.probe(&mut context, BlockConstraint::new(Some(120.0), 10.0));
    assert_eq!(block.break_count(), 3);
  }

  #[test]
  fn a_max_content_answer_moves_no_line_of_another_alignment() {
    let mut context = text_context();
    let style = ahem_style();
    let items = [ahem_run("aaaa aaaa", &style)];
    let centered = BlockStyle {
      text_align: TextAlign::Center,
      ..BlockStyle::default()
    };
    let mut block = TextBlock::new(&mut context, centered, &items, None);

    let max_content = block.probe(&mut context, BlockConstraint::new(None, 0.0));
    assert_eq!(
      block.probe(&mut context, BlockConstraint::new(Some(120.0), 0.0)),
      max_content
    );
    assert_eq!(block.break_count(), 1);
    block.commit(&mut context, BlockConstraint::new(Some(120.0), 0.0));
    assert_eq!(block.break_count(), 2);
  }

  #[test]
  fn a_truncated_max_content_answer_is_no_other_widths_answer() {
    let mut context = text_context();
    let style = ahem_style();
    let first_line = [ahem_run("Hi\nthere", &style)];
    let tail = [ahem_run("XXXX", &style)];
    let maxline = BlockStyle {
      max_lines: NonZeroU32::new(1),
      ..BlockStyle::default()
    };
    let mut block = TextBlock::new(&mut context, maxline, &first_line, Some(&tail));
    let max_content = block.probe(&mut context, BlockConstraint::new(None, 0.0));
    assert!(block.truncation_visible());
    block.commit(
      &mut context,
      BlockConstraint::new(Some(max_content.size.width), 0.0),
    );
    assert_eq!(block.break_count(), 2);
    assert!(!block.truncation_visible());
  }

  #[test]
  fn a_text_cut_for_length_is_broken_once_at_the_width_it_fits() {
    let mut context = text_context();
    let style = ahem_style();
    let block = |context: &mut TextContext, max_chars| {
      TextBlock::new(
        context,
        BlockStyle {
          max_chars,
          overflow: TextOverflow::Ellipsis,
          ..BlockStyle::default()
        },
        &[ahem_run("aaaa aaaa", &style)],
        None,
      )
    };
    for (max_chars, cut, width) in [
      (Some(4), true, 70.0),
      (Some(9), false, 90.0),
      (None, false, 90.0),
    ] {
      let mut block = block(&mut context, max_chars);
      let max_content = block.probe(&mut context, BlockConstraint::new(None, 0.0));
      assert!((max_content.size.width - width).abs() < f32::EPSILON);
      assert_eq!(block.truncated(), cut);
      block.commit(&mut context, BlockConstraint::new(Some(width), 0.0));
      assert_eq!(block.break_count(), 1, "{max_chars:?}");
    }
  }

  #[test]
  fn a_tab_counts_from_the_line_it_is_on_at_every_width() {
    let mut context = text_context();
    let style = ahem_style();
    let items = [InlineItem::Run(TextRunItem {
      text: "ab c\td",
      style: &style,
      white_space: WhiteSpaceCollapse::Preserve,
      text_security: TextSecurity::None,
    })];
    let mut block = TextBlock::new(&mut context, BlockStyle::default(), &items, None);
    let mut last_run = |constraint| {
      block.commit(&mut context, constraint);
      let lines = block.laid_out();
      let line = lines.lines().last().expect("a line");
      let run = line.items().last();
      let Some(crate::layout_engine::text::paragraph::LineItem::Run(run)) = run else {
        panic!("a run")
      };
      (lines.lines().count(), run.text().to_owned(), run.x())
    };
    let whole = last_run(BlockConstraint::new(Some(500.0), 0.0));
    assert_eq!(whole, (1, "d".to_owned(), 60.0));
    assert_eq!(last_run(BlockConstraint::new(None, 0.0)), whole);
    assert_eq!(
      last_run(BlockConstraint::new(Some(25.0), 0.0)),
      (3, "d".to_owned(), 0.0)
    );
    assert_eq!(last_run(BlockConstraint::new(Some(500.0), 0.0)), whole);
    assert_eq!(
      last_run(BlockConstraint::new(Some(500.0), 10.0)),
      (1, "d".to_owned(), 70.0),
      "a native stop counts from the text start after the indent",
    );
  }
}
