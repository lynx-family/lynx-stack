// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Lynx text-block layout: one flattened paragraph with inline atomic boxes.
//!
//! This is the standalone home of Lynx `<text>` layout semantics, on the
//! shared parley paragraph core ([`crate::layout_engine::text::paragraph`]), which owns
//! shaping and breaking; this module adds only what a Lynx `<text>` has:
//! `text-maxline` / `text-maxlength` truncation, the `layout` event's per-line
//! reports and the Lynx answers of source-range queries. It takes its own
//! parameter structs instead of [`LayoutInput`](crate::layout_engine::tree::LayoutInput):
//! the capabilities that define it are element attributes and Lynx-specific
//! grammar with no home in the box wire format. The web reference
//! implementation's truncation algorithm is the only inspectable one, and
//! this module follows it.
//!
//! A new width re-breaks the retained shaped layout in place rather than
//! re-shaping, except where a preserved tab moves to a different stop. A
//! truncating layout shapes one extra display layout. Changed text or styles
//! mean a new [`TextBlock`]; there is no in-place path, matching parley's own
//! mutability contract. A changed `text-maxlength` changes the text: the
//! content is cut to it, with its dots appended, before it is shaped.

mod range;
mod style;
mod truncate;

use core::fmt;
use core::num::NonZeroU32;

use parley::{Alignment, AlignmentOptions, Layout, PositionedLayoutItem};
pub use style::{BlockStyle, TextOverflow};
use truncate::{CutPlan, OverflowCut, Tail};

use super::paragraph::memo::{BreakMemo, Retained};
use super::paragraph::query::ReportedLine;
use super::paragraph::shape::{self, NaturalLine, ShapeSpan};
use super::paragraph::style::resolve_alignment;
pub use super::paragraph::{
  BlockConstraint, BlockMetrics, InlineBoxSpec, InlineItem, RunStyle, TextAlign, TextRunItem,
  TextSecurity, VerticalAlign, WhiteSpaceCollapse, WordBreak,
};
use super::paragraph::{
  Flow, LineGeometry, OwnedItem, Paragraph, ParagraphRoot, RunBreaking, parley_boxes, sized_box,
};
pub(crate) use super::paragraph::{OffsetMap, TextWrap};
use crate::layout_engine::geometry::{Point, Size};
use crate::layout_engine::style::TextBrush;
use crate::layout_engine::text::TextContext;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SourceItem {
  Strut,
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

impl ReportedLine for LineInfo {
  fn source_range(&self) -> core::ops::Range<u32> {
    self.source_start..self.source_end
  }

  fn line_box(&self, _layout: &Layout<TextBrush>, _index: usize) -> LineGeometry {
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

#[derive(Debug, Clone, Copy)]
enum SlotSource {
  Content(u32),
  Truncation(u32),
}

const DOTS: &str = "...";

struct LayoutResult {
  constraint: BlockConstraint,
  display: Option<Box<DisplayPart>>,
  lines: Vec<LineInfo>,
  boxes: Vec<PlacedBox>,
  size: Size<f32>,
  first_baseline: Option<f32>,
}

struct DisplayPart {
  layout: Layout<TextBrush>,
  tail: Tail,
  sources: Vec<SourceItem>,
  cut_byte: u32,
  content_slots: usize,
}

pub struct TextBlock {
  style: BlockStyle,
  paragraph: Paragraph<SourceItem>,
  truncation: Option<Box<TruncationFlow>>,
  length_cut: Option<LengthCut>,
  result: Option<LayoutResult>,
  memo: BreakMemo,
  dots_width: Option<(u32, f32)>,
}

#[derive(Debug, Clone, Copy)]
struct LengthCut {
  content_end: u32,
  dots_of: Option<u32>,
}

#[derive(Debug)]
struct TruncationFlow {
  flow: Flow,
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
    let root = ParagraphRoot {
      strut: strut.map(|strut| (strut, SourceItem::Strut)),
      direction: parley::BaseDirection::Auto,
      strut_line_when_empty: block_style.strut_line_when_empty,
    };
    let (mut flow, _) = Flow::build(items, block_style.processing(true));
    let length_cut = cut_for_length(&mut flow, &block_style, truncation.is_some());
    let paragraph = Paragraph::from_flow(
      context,
      RunBreaking::Uniform(block_style.breaking()),
      block_style.processing(true),
      flow,
      SourceItem::Content,
      root,
    );
    let flow = &paragraph.content;
    let truncation = truncation.map(|items| {
      Box::new(TruncationFlow {
        flow: Flow::build(items, block_style.processing(false)).0,
        natural_width: None,
      })
    });
    debug_assert!(
      {
        let mut ids: Vec<u64> = flow
          .block
          .boxes
          .iter()
          .map(|entry| flow.box_spec(entry.item).id)
          .chain(truncation.iter().flat_map(|part| {
            part
              .flow
              .block
              .boxes
              .iter()
              .map(|entry| part.flow.box_spec(entry.item).id)
          }))
          .collect();
        ids.sort_unstable();
        ids.windows(2).all(|pair| pair[0] != pair[1])
      },
      "box ids are unique within one block",
    );
    Self {
      style: block_style,
      paragraph,
      truncation,
      length_cut,
      result: None,
      memo: BreakMemo::new(),
      dots_width: None,
    }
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
    let content = &self.paragraph.content;
    let built = content.items[..content.block.item_units.len()]
      .iter()
      .chain(
        self
          .truncation
          .iter()
          .flat_map(|part| part.flow.items.iter()),
      )
      .filter_map(|item| match item {
        OwnedItem::Run { style, .. } => Some(style),
        OwnedItem::Box(_) | OwnedItem::Marker => None,
      });
    self.shaped_as(style) && built.eq(runs)
  }

  fn shaped_as(&self, style: &BlockStyle) -> bool {
    let strut = self.paragraph.root.strut.as_ref().map(|(strut, _)| strut);
    style.shapes_as(&self.style, strut)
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
    let laid_out_at_indent = self
      .result
      .as_ref()
      .is_some_and(|result| result.constraint.indent.to_bits() == indent.to_bits());
    if !laid_out_at_indent || self.memo.boxes_dirty() {
      let constraint = BlockConstraint::new(None, indent);
      self.layout_at(context, constraint);
      self.remember(constraint);
    }
    let width = self.paragraph.content_widths().min;
    self.memo.set_min_content(indent, width);
    width
  }

  pub fn set_box_size(&mut self, id: u64, size: Size<f32>, baseline: Option<f32>) {
    let spec = self
      .paragraph
      .content
      .items
      .iter_mut()
      .chain(
        self
          .truncation
          .iter_mut()
          .flat_map(|part| part.flow.items.iter_mut()),
      )
      .find_map(|item| match item {
        OwnedItem::Box(spec) if spec.id == id => Some(spec),
        _ => None,
      })
      .expect("set_box_size addresses a box this block was built with");
    if spec.size == size && spec.baseline == baseline {
      return;
    }
    spec.size = size;
    spec.baseline = baseline;
    self.memo.mark_boxes_dirty();
    self.memo.forget();
    if let Some(part) = &mut self.truncation
      && part
        .flow
        .items
        .iter()
        .any(|item| matches!(item, OwnedItem::Box(spec) if spec.id == id))
    {
      part.natural_width = None;
    }
  }

  fn natural_alignment(&self) -> Alignment {
    let alignment = resolve_alignment(self.style.text_align, self.style.direction);
    if alignment == Alignment::Justify
      && self.truncation.is_some()
      && self.style.max_lines.is_some()
    {
      Alignment::Start
    } else {
      alignment
    }
  }

  fn finish_untruncated(
    &mut self,
    natural_lines: &[NaturalLine],
    constraint: BlockConstraint,
  ) -> LayoutResult {
    let alignment = resolve_alignment(self.style.text_align, self.style.direction);
    self.paragraph.realign(
      alignment,
      constraint.max_advance(),
      self.style.max_lines.map(NonZeroU32::get),
    );
    let slot_specs: Vec<InlineBoxSpec> = self
      .paragraph
      .content
      .block
      .boxes
      .iter()
      .map(|entry| *self.paragraph.content.box_spec(entry.item))
      .collect();
    let hidden = self
      .dropped_boxes()
      .chain(
        self
          .truncation
          .iter()
          .flat_map(|part| part.flow.block.boxes.iter())
          .map(|entry| PlacedBox::Hidden {
            id: self
              .truncation
              .as_ref()
              .expect("iterating this part")
              .flow
              .box_spec(entry.item)
              .id,
          }),
      )
      .collect();
    let (lines, boxes, size, first_baseline) = assemble(
      &self.paragraph.natural,
      None,
      natural_lines,
      natural_lines.len(),
      None,
      &slot_specs,
      hidden,
    );
    LayoutResult {
      constraint,
      display: None,
      lines,
      boxes,
      size,
      first_baseline,
    }
  }

  fn finish_truncated(
    &self,
    context: &mut TextContext,
    plan: &CutPlan,
    natural_lines: &[NaturalLine],
    constraint: BlockConstraint,
    recycled: Option<Box<DisplayPart>>,
  ) -> LayoutResult {
    let alignment = resolve_alignment(self.style.text_align, self.style.direction);
    let visible = plan.cut_line as usize + 1;
    let (display, sources, slots) = self.rebuild(context, plan, constraint, visible, alignment);
    let slot_specs: Vec<InlineBoxSpec> = slots
      .iter()
      .map(|slot| match *slot {
        SlotSource::Content(item) => *self.paragraph.content.box_spec(item),
        SlotSource::Truncation(item) => *self
          .truncation
          .as_ref()
          .expect("truncation slots come from truncation content")
          .flow
          .box_spec(item),
      })
      .collect();
    let hidden = self.hidden_boxes(plan);
    let content_slots = slots
      .iter()
      .filter(|slot| matches!(slot, SlotSource::Content(_)))
      .count();
    let (lines, boxes, size, first_baseline) = assemble(
      &display,
      Some(&self.paragraph.natural),
      natural_lines,
      visible,
      Some(plan),
      &slot_specs,
      hidden,
    );
    let part = DisplayPart {
      layout: display,
      tail: plan.tail,
      sources,
      cut_byte: plan.cut_byte,
      content_slots,
    };
    let display = match recycled {
      Some(mut held) => {
        *held = part;
        held
      }
      None => Box::new(part),
    };
    LayoutResult {
      constraint,
      display: Some(display),
      lines,
      boxes,
      size,
      first_baseline,
    }
  }

  fn overflow_cut(
    &mut self,
    context: &mut TextContext,
    natural_lines: &[NaturalLine],
    width: Option<f32>,
  ) -> Option<OverflowCut> {
    if self.style.text_wrap != TextWrap::NoWrap {
      return None;
    }
    let width = width?;
    let [line] = natural_lines else { return None };
    let line = *line;
    let (visible_advance, width) = {
      let rendered = self.paragraph.natural.get(0)?;
      let metrics = rendered.metrics();
      (
        metrics.advance - metrics.hanging_advance,
        width - metrics.indent,
      )
    };
    if visible_advance <= width + shape::FIT_SLACK {
      return None;
    }

    let text = &self.paragraph.content.block.text;
    let map = &self.paragraph.content.block.map;
    let fit = truncate::clip_boundary(
      &self.paragraph.natural,
      0,
      line,
      text,
      map,
      &self.paragraph.content.block.boxes,
      width,
    );

    if self.truncation.is_some() {
      let marker = self.measure_truncation(context);
      if marker >= width {
        return Some(OverflowCut {
          unit: line.start_unit,
          truncation_visible: false,
        });
      }
      let unit = truncate::retreat_for_width(
        &self.paragraph.natural,
        0,
        NaturalLine {
          end_unit: fit,
          ..line
        },
        &self.paragraph.content.block.text,
        &self.paragraph.content.block.map,
        &self.paragraph.content.block.boxes,
        marker,
      );
      return Some(OverflowCut {
        unit,
        truncation_visible: true,
      });
    }

    if self.style.overflow != TextOverflow::Ellipsis {
      return None;
    }
    let mut unit = fit;
    let mut item = self.dots_item_at(unit)?;
    loop {
      let dots = self.measure_dots(context, item);
      unit = unit.min(truncate::clip_boundary(
        &self.paragraph.natural,
        0,
        line,
        &self.paragraph.content.block.text,
        &self.paragraph.content.block.map,
        &self.paragraph.content.block.boxes,
        (width - dots).max(0.0),
      ));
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
    let block = &self.paragraph.content.block;
    let cut_byte = block
      .map
      .unit_to_byte(&block.text, unit)
      .unwrap_or_else(|| self.content_end());
    truncate::dots_item(&block.ranges, cut_byte)
  }

  fn measure_dots(&mut self, context: &mut TextContext, item: u32) -> f32 {
    if let Some((cached, width)) = self.dots_width
      && cached == item
    {
      return width;
    }
    let width = {
      let spans = [ShapeSpan {
        bytes: 0..DOTS.len(),
        style: self.paragraph.content.run_style(item),
        breaking: self.style.breaking(),
        hanging: parley::WhiteSpaceCollapse::Collapse,
        source: SourceItem::Ellipsis { item },
        extra_spacing: 0.0,
      }];
      shape::probe_width(context, DOTS, &spans, Vec::new())
    };
    self.dots_width = Some((item, width));
    width
  }

  fn measure_truncation(&mut self, context: &mut TextContext) -> f32 {
    let breaking = self.style.breaking();
    let part = self
      .truncation
      .as_mut()
      .expect("caller checked for truncation content");
    if let Some(width) = part.natural_width {
      return width;
    }
    let spans = part
      .flow
      .spans(0, SourceItem::Truncation, RunBreaking::Uniform(breaking));
    let boxes = parley_boxes(&part.flow, 0, 0, self.paragraph.percent_basis);
    let width = shape::probe_width(context, &part.flow.block.text, &spans, boxes);
    drop(spans);
    part.natural_width = Some(width);
    width
  }

  fn truncation_tail(&self) -> &Flow {
    &self
      .truncation
      .as_ref()
      .expect("a truncation tail needs truncation content")
      .flow
  }

  fn display_text(&self, cut_byte: u32, tail: Tail) -> String {
    let cut = cut_byte as usize;
    let mut text = String::with_capacity(cut + 16);
    text.push_str(&self.paragraph.content.block.text[..cut]);
    match tail {
      Tail::None => {}
      Tail::Dots { count, .. } => text.push_str(&DOTS[..count as usize]),
      Tail::Truncation => text.push_str(&self.truncation_tail().block.text),
    }
    text
  }

  fn rebuild(
    &self,
    context: &mut TextContext,
    plan: &CutPlan,
    constraint: BlockConstraint,
    visible: usize,
    alignment: Alignment,
  ) -> (Layout<TextBrush>, Vec<SourceItem>, Vec<SlotSource>) {
    let cut = plan.cut_byte as usize;
    let text = self.display_text(plan.cut_byte, plan.tail);

    let breaking = self.style.breaking();
    let mut spans: Vec<ShapeSpan<'_, SourceItem>> =
      self
        .paragraph
        .content
        .spans(0, SourceItem::Content, RunBreaking::Uniform(breaking));
    spans.retain_mut(|span| {
      span.bytes.end = span.bytes.end.min(cut);
      span.bytes.start < cut
    });
    let mut slots = Vec::new();
    let mut boxes = Vec::new();
    for entry in &self.paragraph.content.block.boxes {
      if entry.unit >= plan.cut_unit {
        break;
      }
      let spec = self.paragraph.content.box_spec(entry.item);
      boxes.push(sized_box(
        spec,
        slots.len(),
        entry.byte as usize,
        self.paragraph.percent_basis,
      ));
      slots.push(SlotSource::Content(entry.item));
    }

    match plan.tail {
      Tail::None => {}
      Tail::Dots { count, item } => {
        spans.push(ShapeSpan {
          bytes: cut..cut + count as usize,
          style: self.paragraph.content.run_style(item),
          breaking,
          hanging: parley::WhiteSpaceCollapse::Collapse,
          source: SourceItem::Ellipsis { item },
          extra_spacing: 0.0,
        });
      }
      Tail::Truncation => {
        let part = self.truncation_tail();
        let offset = plan.cut_byte;
        spans.extend(part.spans(
          offset,
          SourceItem::Truncation,
          RunBreaking::Uniform(breaking),
        ));
        for entry in &part.block.boxes {
          let spec = part.box_spec(entry.item);
          boxes.push(sized_box(
            spec,
            slots.len(),
            (entry.byte + offset) as usize,
            self.paragraph.percent_basis,
          ));
          slots.push(SlotSource::Truncation(entry.item));
        }
      }
    }

    let mut sources = Vec::new();
    let mut display = shape::shape(
      context,
      &text,
      &spans,
      boxes,
      &mut sources,
      shape::LineRoot {
        strut_line_when_empty: false,
        ..self.paragraph.root.line_root()
      },
    );
    drop(spans);
    display.set_text_indent(constraint.indent, BlockStyle::INDENT_KEYWORDS.options());
    display.set_alignment(alignment, AlignmentOptions::default());
    let limit = u32::try_from(visible).expect("line count fits u32");
    shape::break_clamped(&mut display, constraint.max_advance(), Some(limit));
    (display, sources, slots)
  }

  fn dropped_boxes(&self) -> impl Iterator<Item = PlacedBox> + '_ {
    let content = &self.paragraph.content;
    content
      .block
      .dropped_boxes
      .iter()
      .map(|&item| PlacedBox::Hidden {
        id: content.box_spec(item).id,
      })
  }

  fn hidden_boxes(&self, plan: &CutPlan) -> Vec<PlacedBox> {
    let mut hidden = Vec::new();
    for entry in &self.paragraph.content.block.boxes {
      if entry.unit >= plan.cut_unit {
        hidden.push(PlacedBox::Hidden {
          id: self.paragraph.content.box_spec(entry.item).id,
        });
      }
    }
    hidden.extend(self.dropped_boxes());
    if !plan.truncation_visible
      && let Some(part) = &self.truncation
    {
      for entry in &part.flow.block.boxes {
        hidden.push(PlacedBox::Hidden {
          id: part.flow.box_spec(entry.item).id,
        });
      }
    }
    hidden
  }

  #[must_use]
  pub fn display(&self) -> &Layout<TextBrush> {
    let result = self.expect_result();
    result
      .display
      .as_ref()
      .map_or(&self.paragraph.natural, |part| &part.layout)
  }

  fn content_end(&self) -> u32 {
    self.length_cut.map_or_else(
      || u32::try_from(self.paragraph.content.block.text.len()).expect("text fits u32"),
      |cut| cut.content_end,
    )
  }

  fn shown_content(&self) -> (usize, usize) {
    let display = self.expect_result().display.as_ref();
    let end = self.content_end();
    display.map_or(
      (end as usize, self.paragraph.content.block.boxes.len()),
      |part| (part.cut_byte.min(end) as usize, part.content_slots),
    )
  }

  #[must_use]
  pub fn offset_map(&self) -> OffsetMap<'_> {
    let block = &self.paragraph.content.block;
    let (cut_byte, shown_boxes) = self.shown_content();
    let text = &block.text[..self.content_end() as usize];
    OffsetMap::new(text, &block.map, cut_byte, &block.boxes, shown_boxes)
      .cut_for_length(self.length_cut.is_some())
  }

  #[must_use]
  pub fn style_count(&self) -> usize {
    let result = self.expect_result();
    result
      .display
      .as_ref()
      .map_or(&self.paragraph.natural_sources, |part| &part.sources)
      .len()
  }

  #[must_use]
  pub fn source_of(&self, style_index: u16) -> SourceItem {
    let result = self.expect_result();
    let sources = result
      .display
      .as_ref()
      .map_or(&self.paragraph.natural_sources, |part| &part.sources);
    let dots = u32::try_from(self.paragraph.content.block.item_units.len());
    match (sources[usize::from(style_index)], self.length_cut) {
      (
        SourceItem::Content(item) | SourceItem::Ellipsis { item },
        Some(LengthCut {
          dots_of: Some(of), ..
        }),
      ) if dots == Ok(item) => SourceItem::Ellipsis { item: of },
      (source, _) => source,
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
    let left = resolve_alignment(self.style.text_align, self.style.direction) == Alignment::Left;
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
    let recycled = self
      .result
      .take()
      .and_then(|result| result.display)
      .map(|mut part| {
        part.layout = Layout::default();
        part.sources = Vec::new();
        part
      });
    let width = constraint.max_advance();

    let natural_lines = self.paragraph.break_lines(
      context,
      RunBreaking::Uniform(self.style.breaking()),
      constraint,
      self.style.max_lines.map(NonZeroU32::get),
      BlockStyle::INDENT_KEYWORDS,
      self.natural_alignment(),
    );

    if self.paragraph.is_empty_strut_line() {
      let mut result = self.finish_untruncated(&natural_lines, constraint);
      result.size.width = 0.0;
      self.result = Some(result);
      return;
    }

    let block = &self.paragraph.content.block;
    let content_end = self.content_end();
    let more_content = natural_lines.last().is_some_and(|line| {
      line.consumed_end < block.map.shown_len()
        || (self.length_cut.is_some() && (line.end_byte as usize) < block.text.len())
    });

    let truncation_width = if more_content && self.truncation.is_some() {
      Some(self.measure_truncation(context))
    } else {
      None
    };

    let overflow_cut = self.overflow_cut(context, &natural_lines, width);

    let plan = truncate::plan(
      &self.paragraph.natural,
      &natural_lines,
      &self.paragraph.content.block.text,
      &self.paragraph.content.block.map,
      &self.paragraph.content.block.ranges,
      &self.paragraph.content.block.boxes,
      &self.style,
      content_end,
      more_content,
      self.truncation.is_some(),
      truncation_width,
      overflow_cut,
      width,
    );

    let result = match plan {
      None => self.finish_untruncated(&natural_lines, constraint),
      Some(plan) => self.finish_truncated(context, &plan, &natural_lines, constraint, recycled),
    };
    self.result = Some(result);
  }

  fn reported(&self) -> BlockMetrics {
    let result = self.expect_result();
    BlockMetrics {
      size: result.size,
      first_baseline: result.first_baseline,
      last_baseline: result.lines.last().map(|line| line.baseline),
    }
  }

  fn fits_from(&self) -> Option<f32> {
    let result = self.result.as_ref()?;
    (result.constraint.max_advance().is_none() && result.display.is_none())
      .then(|| self.paragraph.natural.width())
  }
}

fn cut_for_length(
  content: &mut Flow,
  style: &BlockStyle,
  has_truncation: bool,
) -> Option<LengthCut> {
  let max_chars = style.max_chars?;
  let content_end = content
    .block
    .map
    .unit_to_byte(&content.block.text, max_chars)?;
  let dots_of = (!has_truncation && style.overflow == TextOverflow::Ellipsis)
    .then(|| truncate::dots_item(&content.block.ranges, content_end))
    .flatten();
  content.block.cut_at(max_chars);
  if let Some(item) = dots_of {
    let dots = u32::try_from(content.items.len()).expect("item count fits u32");
    content.items.push(OwnedItem::Run {
      style: content.run_style(item).clone(),
      hanging: parley::WhiteSpaceCollapse::Collapse,
    });
    content.block.append_inserted(DOTS, dots);
  }
  Some(LengthCut {
    content_end,
    dots_of,
  })
}

fn reported_line<'a>(
  final_layout: &'a Layout<TextBrush>,
  natural_fallback: Option<&'a Layout<TextBrush>>,
  natural_line: NaturalLine,
  index: usize,
) -> (parley::Line<'a, TextBrush>, bool) {
  let rendered = final_layout
    .get(index)
    .filter(|line| natural_line.is_empty() || !shape::is_blank_line(line));
  let fallback = rendered.is_none();
  let line = rendered
    .or_else(|| natural_fallback.and_then(|layout| layout.get(index)))
    .expect("every visible line exists in one of the layouts");
  (line, fallback)
}

fn assemble(
  final_layout: &Layout<TextBrush>,
  natural_fallback: Option<&Layout<TextBrush>>,
  natural_lines: &[NaturalLine],
  visible: usize,
  plan: Option<&CutPlan>,
  slot_specs: &[InlineBoxSpec],
  hidden: Vec<PlacedBox>,
) -> (Vec<LineInfo>, Vec<PlacedBox>, Size<f32>, Option<f32>) {
  let mut lines = Vec::with_capacity(visible);
  let mut boxes = Vec::new();
  let mut bottom = 0.0f32;
  let mut used_fallback = false;

  for (index, &natural_line) in natural_lines.iter().enumerate().take(visible) {
    let (line, fallback) = reported_line(final_layout, natural_fallback, natural_line, index);
    used_fallback |= fallback;
    let geometry = LineGeometry::of(&line);
    bottom = bottom.max(geometry.top + geometry.height);
    let ellipsis_count = plan
      .filter(|plan| plan.cut_line as usize == index)
      .map_or(0, |plan| {
        natural_line.end_unit.saturating_sub(plan.cut_unit)
      });
    lines.push(LineInfo {
      source_start: natural_line.start_unit,
      source_end: natural_line.end_unit,
      ellipsis_count,
      top: geometry.top,
      baseline: geometry.baseline,
      height: geometry.height,
    });
  }

  let mut line_boxes = shape::line_boxes(final_layout);
  let mut on_lines = 0;
  for (index, line) in final_layout.lines().enumerate() {
    let count = line_boxes.on(&line).len();
    if count == 0 {
      continue;
    }
    on_lines += count;
    let placed = line.items().filter_map(|item| match item {
      PositionedLayoutItem::InlineBox(inline_box) => Some(inline_box),
      PositionedLayoutItem::GlyphRun(_) => None,
    });
    for inline_box in placed.take(count) {
      let slot = usize::try_from(inline_box.id).expect("slot ids are table indexes");
      let spec = &slot_specs[slot];
      boxes.push(PlacedBox::Visible {
        id: spec.id,
        line: u32::try_from(index).expect("line count fits u32"),
        origin: Point::new(inline_box.x, inline_box.y),
        size: spec.size,
      });
    }
  }
  boxes.extend(
    slot_specs[on_lines..]
      .iter()
      .map(|spec| PlacedBox::Hidden { id: spec.id }),
  );
  boxes.extend(hidden);

  let height = if used_fallback || lines.len() < final_layout.len() {
    bottom.max(0.0)
  } else {
    final_layout.height()
  };
  let size = Size::new(final_layout.width(), height);
  let first_baseline = lines.first().map(|line| line.baseline);
  (lines, boxes, size, first_baseline)
}

impl TextBlock {
  #[must_use]
  pub fn laid_out(&self) -> super::paragraph::ParagraphLines<'_> {
    use std::borrow::Cow;
    let result = self.expect_result();
    let (layout, text) = match &result.display {
      Some(part) => (
        &part.layout,
        Cow::Owned(self.display_text(part.cut_byte, part.tail)),
      ),
      None => (
        &self.paragraph.natural,
        Cow::Borrowed(self.paragraph.content.block.text.as_str()),
      ),
    };
    super::paragraph::ParagraphLines::new(layout, text, result.lines.len(), &result.boxes)
  }

  #[must_use]
  pub fn has_tabs(&self) -> bool {
    !self.paragraph.content.block.tabs.is_empty()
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
    let shown = self.display().get(index);
    let line = shown
      .filter(|line| !shape::is_blank_line(line))
      .or_else(|| self.paragraph.natural.get(index))
      .expect("a laid-out line");
    line.metrics().advance
  }

  pub(crate) fn content_widths(&self) -> parley::ContentWidths {
    self.paragraph.content_widths()
  }
}

#[cfg(test)]
mod tests {
  use stylo::Atom;
  use stylo::values::computed::font::{
    FamilyName, FontFamily, FontFamilyList, FontFamilyNameSyntax, SingleFontFamily,
  };

  use super::*;
  use crate::layout_engine::text::{FontBlob, TextContext};

  const AHEM: &[u8] = include_bytes!("../../../../tests/fixtures/Ahem.ttf");

  pub(super) fn text_context() -> TextContext {
    let mut context = TextContext::new();
    assert_eq!(context.register_fonts(FontBlob::from_static(AHEM)), 1);
    context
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
          layout: _,
          tail,
          sources: _,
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

  #[test]
  fn one_shaping_serves_every_break_and_box_resize() {
    let mut context = text_context();
    let style = ahem_style();
    let items = [
      InlineItem::Run(TextRunItem {
        text: "aaaa aaaa",
        style: &style,
        white_space: WhiteSpaceCollapse::Collapse,
        text_security: TextSecurity::None,
      }),
      InlineItem::Box(InlineBoxSpec {
        id: 1,
        size: Size::new(10.0, 10.0),
        baseline: None,
        vertical_align: VerticalAlign::Baseline,
      }),
    ];
    let mut block = TextBlock::new(&mut context, BlockStyle::default(), &items, None);
    assert_eq!(context.shape_count(), 1);

    block.commit(&mut context, BlockConstraint::new(Some(50.0), 0.0));
    assert_eq!(context.shape_count(), 1, "breaking never re-shapes");
    let broken_lines = block.lines().len();

    block.commit(&mut context, BlockConstraint::new(Some(50.0), 0.0));
    assert_eq!(context.shape_count(), 1, "a repeated layout is a no-op");

    block.commit(&mut context, BlockConstraint::new(None, 0.0));
    assert_eq!(context.shape_count(), 1);
    assert_eq!(block.lines().len(), 1);
    assert_ne!(block.lines().len(), broken_lines);

    block.set_box_size(1, Size::new(40.0, 40.0), None);
    block.commit(&mut context, BlockConstraint::new(Some(50.0), 0.0));
    assert_eq!(context.shape_count(), 1, "a box resize re-breaks in place");
    assert_eq!(block.lines().len(), 3);
  }

  #[test]
  fn truncation_measures_its_content_once_and_reshapes_only_the_display() {
    let mut context = text_context();
    let style = ahem_style();
    let items = [InlineItem::Run(TextRunItem {
      text: "aaaa aaaa aaaa",
      style: &style,
      white_space: WhiteSpaceCollapse::Collapse,
      text_security: TextSecurity::None,
    })];
    let tail_style = ahem_style();
    let tail = [InlineItem::Run(TextRunItem {
      text: "XX",
      style: &tail_style,
      white_space: WhiteSpaceCollapse::Collapse,
      text_security: TextSecurity::None,
    })];
    let block_style = BlockStyle {
      max_lines: core::num::NonZeroU32::new(2),
      ..BlockStyle::default()
    };
    let mut block = TextBlock::new(&mut context, block_style, &items, Some(&tail));
    assert_eq!(
      context.shape_count(),
      1,
      "truncation content is not shaped up front"
    );

    block.commit(&mut context, BlockConstraint::new(Some(50.0), 0.0));
    assert_eq!(
      context.shape_count(),
      3,
      "one truncation-content measurement plus one display rebuild",
    );
    assert!(block.truncation_visible());

    block.commit(&mut context, BlockConstraint::new(Some(50.0), 0.0));
    assert_eq!(context.shape_count(), 3, "a repeated layout is a no-op");

    block.commit(&mut context, BlockConstraint::new(Some(60.0), 0.0));
    assert_eq!(
      context.shape_count(),
      4,
      "a new width rebuilds the display; the content width stays cached",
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
  fn a_text_cut_for_length_is_shaped_once() {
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
      let shapes = context.shape_count();
      let mut block = block(&mut context, max_chars);
      let max_content = block.probe(&mut context, BlockConstraint::new(None, 0.0));
      assert!((max_content.size.width - width).abs() < f32::EPSILON);
      assert_eq!(block.truncated(), cut);
      block.commit(&mut context, BlockConstraint::new(Some(width), 0.0));
      assert_eq!(block.break_count(), 1, "{max_chars:?}");
      block.commit(&mut context, BlockConstraint::new(Some(40.0), 0.0));
      block.min_content_width(&mut context, 0.0);
      assert_eq!(context.shape_count() - shapes, 1, "{max_chars:?}");
    }
  }

  #[test]
  fn tabs_reshape_only_when_a_break_moves_their_stop() {
    let mut context = text_context();
    let style = ahem_style();
    let items = [InlineItem::Run(TextRunItem {
      text: "ab c\td",
      style: &style,
      white_space: WhiteSpaceCollapse::Preserve,
      text_security: TextSecurity::None,
    })];
    let mut block = TextBlock::new(&mut context, BlockStyle::default(), &items, None);
    assert_eq!(
      context.shape_count(),
      1,
      "the paragraph alone: a native stop measures no `0`",
    );

    block.commit(&mut context, BlockConstraint::new(Some(500.0), 0.0));
    assert_eq!(
      context.shape_count(),
      2,
      "one re-shape settles every tab of an unbroken paragraph",
    );
    block.commit(&mut context, BlockConstraint::new(None, 0.0));
    assert_eq!(context.shape_count(), 2, "no break, no tab moves");

    block.commit(&mut context, BlockConstraint::new(Some(25.0), 0.0));
    assert_eq!(context.shape_count(), 3, "the wrap moves the tab's stop");
    block.commit(&mut context, BlockConstraint::new(Some(500.0), 0.0));
    assert_eq!(context.shape_count(), 4, "and unwrapping moves it back");

    block.commit(&mut context, BlockConstraint::new(Some(500.0), 10.0));
    assert_eq!(
      context.shape_count(),
      4,
      "a native stop counts from the text start after the indent",
    );
    assert_eq!(block.break_count(), 5);
  }
}
