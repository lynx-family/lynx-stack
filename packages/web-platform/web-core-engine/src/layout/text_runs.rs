// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! A committed paragraph read as lines of positioned runs, for an owner that
//! draws text itself from what layout decided: which characters each line
//! sets, where, in which face, and which element's computed style colours
//! them.
//!
//! The lines and items are read from the committed paragraph
//! (`PaintedParagraph`) and its parley items. Coordinates are moved from the
//! paragraph's own origin, the content box, to the element's border box by
//! the rounded border and padding.
//!
//! A run's element is the one around the run's text; for the
//! inline-truncation content it is that content's own element, and for an
//! ellipsis the element of the text it cuts, whose colour the ellipsis takes
//! unless `tail-color-convert` gives it the text element's.
//!
//! A gradient `color` paints one gradient over a box, and
//! `LaidOutText::gradient_box` names it for a run: the text element's padding
//! box, or, for an inline element inside the text whose `color` is a
//! gradient, the union of that element's runs, each one line box tall. A
//! `display: contents` element (`raw-text`) has no box, so its text belongs
//! to the element above it.
//!
//! `LaidOutText::source_unit` turns an offset in a run's text, in UTF-16
//! units, into one of the paragraph's source text, the unit of the document's
//! selection, for an owner whose user selects in the text it drew. The end of
//! a run is the end of what it shows, not the start of the next run, so white
//! space that was collapsed between them is on neither side; the ellipsis and
//! the truncation content stand for the place where the text was cut.
//!
//! `LaidOutLine::hanging_advance` and `LaidOutText::has_tabs` are for an owner
//! that hands whole lines to another text engine: white space that hangs at a
//! line's end has no part in its alignment, and a preserved tab is a space in
//! a run's text whose width only its advance has.

use crate::layout_engine::text::block::{PlacedBox, SourceItem};
use crate::layout_engine::text::paragraph::{
  Direction, LineItem, ParagraphLines, RunFont, TextLine,
};
use euclid::default::{Point2D, Rect, Size2D};
use smallvec::SmallVec;

use crate::editing::offsets::byte_of_unit_floor;
use crate::layout::generates_no_box;
use crate::layout::paragraph::PaintedParagraph;
use crate::layout::text_paint::{GradientTiles, gradient_tiles, has_gradient_color, is_decorated};
use crate::tree::document::{Document, NodeId};

pub struct LaidOutText<'d> {
  paragraph: PaintedParagraph<'d>,
  lines: ParagraphLines<'d>,
  element: NodeId,
  origin: Point2D<f32>,
  converts_tail: bool,
  padding_box: Rect<f32>,
  gradient_nodes: SmallVec<[(NodeId, NodeId); 1]>,
  gradient_tiles: GradientTiles,
}

pub struct LaidOutLine<'t> {
  line: TextLine<'t>,
  text: &'t LaidOutText<'t>,
}

#[derive(Debug)]
pub enum LaidOutItem<'t> {
  Run(LaidOutRun<'t>),
  Box(LaidOutBox),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunRole {
  Content,
  Ellipsis,
  Truncation,
}

#[derive(Debug)]
pub struct LaidOutRun<'t> {
  pub x: f32,
  pub advance: f32,
  pub baseline: f32,
  pub text: &'t str,
  pub direction: Direction,
  pub font: RunFont<'t>,
  pub node: NodeId,
  pub color_node: NodeId,
  pub role: RunRole,
  start: usize,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LaidOutBox {
  pub(crate) node: NodeId,
  pub(crate) rect: Rect<f32>,
}

impl Document {
  #[must_use]
  pub fn laid_out_text(&self, id: NodeId) -> Option<LaidOutText<'_>> {
    let paragraph = self.painted_paragraph(id)?;
    let style = self.paint_style(id)?;
    let lines = paragraph.lines();
    let inset = self.content_inset(id);
    let converts_tail = crate::layout::converts_tail_color(style);
    let mut gradient_nodes = SmallVec::new();
    if has_gradient_color(style) {
      gradient_nodes.push((id, id));
    }
    let mut nested: SmallVec<[(usize, NodeId); 2]> = SmallVec::new();
    for index in 0..paragraph.style_count() {
      let source = paragraph.source_of(u16::try_from(index).unwrap_or(u16::MAX));
      if converts_tail && matches!(source, SourceItem::Ellipsis { .. }) {
        continue;
      }
      if let Some(node) = paragraph.source_node(source)
        && node != id
        && self.paint_style(node).is_some_and(has_gradient_color)
      {
        let scope = self.boxed_scope(node, id);
        nested.push((index, scope));
        if !gradient_nodes.iter().any(|(known, _)| *known == node) {
          gradient_nodes.push((node, scope));
        }
      }
    }
    let padding_box = self.rounded_layout(id).map_or_else(Rect::zero, |layout| {
      let border = layout.border;
      Rect::new(
        Point2D::new(border.left, border.top),
        Size2D::new(
          (layout.size.width - border.horizontal_sum()).max(0.0),
          (layout.size.height - border.vertical_sum()).max(0.0),
        ),
      )
    });
    Some(LaidOutText {
      gradient_tiles: gradient_tiles(&paragraph, &nested),
      paragraph,
      lines,
      element: id,
      origin: Point2D::new(inset.x, inset.y),
      converts_tail,
      padding_box,
      gradient_nodes,
    })
  }
}

impl Document {
  #[must_use]
  pub fn is_decorating(&self, id: NodeId) -> bool {
    self.paint_style(id).is_some_and(is_decorated)
  }

  fn boxed_scope(&self, node: NodeId, paragraph: NodeId) -> NodeId {
    super::text_block::inline_scopes(self.arenas(), node, paragraph)
      .find(|&id| !self.paint_style(id).is_some_and(generates_no_box))
      .unwrap_or(paragraph)
  }
}

impl LaidOutText<'_> {
  #[must_use]
  pub const fn content_origin(&self) -> Point2D<f32> {
    self.origin
  }

  #[must_use]
  pub fn has_tabs(&self) -> bool {
    self.paragraph.has_tabs()
  }

  pub fn lines(&self) -> impl Iterator<Item = LaidOutLine<'_>> {
    self
      .lines
      .lines()
      .map(move |line| LaidOutLine { line, text: self })
  }

  #[must_use]
  pub fn gradient_box(&self, run: &LaidOutRun<'_>) -> Option<Rect<f32>> {
    let (_, scope) = self
      .gradient_nodes
      .iter()
      .find(|(node, _)| *node == run.color_node)?;
    let nested = self
      .gradient_tiles
      .iter()
      .find(|(node, _)| node == scope && *node != self.element);
    Some(nested.map_or(self.padding_box, |(_, tile)| {
      tile.to_f32().to_rect().translate(self.origin.to_vector())
    }))
  }

  fn run<'t>(
    &'t self,
    run: &crate::layout_engine::text::paragraph::LineRun<'t>,
  ) -> Option<LaidOutRun<'t>> {
    let style_index = run.style_index();
    if !self.paragraph.draws(style_index) || run.glyph_run().glyphs().next().is_none() {
      return None;
    }
    let source = self.paragraph.source_of(style_index);
    let node = self.paragraph.source_node(source).unwrap_or(self.element);
    let role = match source {
      SourceItem::Ellipsis { .. } => RunRole::Ellipsis,
      SourceItem::Truncation(_) => RunRole::Truncation,
      SourceItem::Content(_) | SourceItem::Strut => RunRole::Content,
    };
    Some(LaidOutRun {
      x: self.origin.x + run.x(),
      advance: run.advance(),
      baseline: self.origin.y + run.baseline(),
      text: run.text(),
      direction: if run.is_rtl() {
        Direction::Rtl
      } else {
        Direction::Ltr
      },
      font: run.font(),
      node,
      color_node: if role == RunRole::Ellipsis && self.converts_tail {
        self.element
      } else {
        node
      },
      role,
      start: run.text_start(),
    })
  }

  #[must_use]
  pub fn source_unit(&self, run: &LaidOutRun<'_>, offset: u32) -> u32 {
    let map = self.paragraph.offset_map();
    if run.role != RunRole::Content {
      return map.unit_before(map.cut_byte());
    }
    if offset == 0 {
      return map.byte_to_unit(run.start);
    }
    let within = byte_of_unit_floor(run.text, offset as usize);
    map.unit_before(run.start + within)
  }

  fn placed(&self, placed: PlacedBox) -> Option<LaidOutBox> {
    let PlacedBox::Visible {
      id, origin, size, ..
    } = placed
    else {
      return None;
    };
    Some(LaidOutBox {
      node: self.paragraph.box_source(id)?,
      rect: Rect::new(
        Point2D::new(self.origin.x + origin.x, self.origin.y + origin.y),
        Size2D::new(size.width, size.height),
      ),
    })
  }
}

impl<'t> LaidOutLine<'t> {
  #[must_use]
  pub fn baseline(&self) -> f32 {
    self.text.origin.y + self.line.geometry().baseline
  }

  #[must_use]
  pub fn top(&self) -> f32 {
    self.text.origin.y + self.line.geometry().top
  }

  #[must_use]
  pub fn bottom(&self) -> f32 {
    let geometry = self.line.geometry();
    self.text.origin.y + geometry.top + geometry.height
  }

  #[must_use]
  pub fn hanging_advance(&self) -> f32 {
    self.line.hanging_advance()
  }

  pub fn items(&self) -> impl Iterator<Item = LaidOutItem<'t>> + 't {
    let text = self.text;
    self.line.items().filter_map(move |item| match item {
      LineItem::Run(run) => text.run(&run).map(LaidOutItem::Run),
      LineItem::Box(placed) => text.placed(placed).map(LaidOutItem::Box),
    })
  }
}

impl core::fmt::Debug for LaidOutText<'_> {
  fn fmt(&self, formatter: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
    formatter
      .debug_struct("LaidOutText")
      .field("element", &self.element)
      .field("origin", &self.origin)
      .finish_non_exhaustive()
  }
}

impl core::fmt::Debug for LaidOutLine<'_> {
  fn fmt(&self, formatter: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
    formatter
      .debug_struct("LaidOutLine")
      .field("baseline", &self.baseline())
      .field("top", &self.top())
      .field("bottom", &self.bottom())
      .finish_non_exhaustive()
  }
}

#[cfg(test)]
mod tests {
  use crate::layout_engine::text::FontBlob;

  use super::*;
  use crate::style::engine::StylesheetOrigin;

  const AHEM: &[u8] = include_bytes!("../../tests/fixtures/Ahem.ttf");
  const ROBOTO: &[u8] = include_bytes!("../../tests/fixtures/Roboto-Regular.ttf");
  const EMOJI: &[u8] = include_bytes!("../../tests/fixtures/NotoColorEmoji-Subset.ttf");

  #[derive(Debug, PartialEq)]
  enum Seen {
    Run {
      x: f32,
      advance: f32,
      baseline: f32,
      text: String,
      rtl: bool,
      node: NodeId,
      color_node: NodeId,
      role: RunRole,
      size: f32,
    },
    Box {
      node: NodeId,
      rect: Rect<f32>,
    },
  }

  #[derive(Debug, PartialEq)]
  struct Line {
    top: f32,
    baseline: f32,
    bottom: f32,
    items: Vec<Seen>,
  }

  fn document(css: &str) -> Document {
    let mut doc = Document::new(crate::tree::document::tests::device(), "page");
    crate::test_common::define_lynx_text(&mut doc, "text");
    crate::test_common::define_lynx_text(&mut doc, "inline-text");
    crate::test_common::define_lynx_text(&mut doc, "inline-truncation");
    doc.register_fonts(FontBlob::from_static(AHEM));
    doc.add_stylesheet(
            r#"@property --lynx-text-maxline { syntax: "<integer>"; inherits: false; initial-value: 0; }
               @property --lynx-text-maxlength { syntax: "<integer>"; inherits: false; initial-value: -1; }
               @property --lynx-inline-truncation { syntax: "<integer>"; inherits: false; initial-value: 0; }
               @property --lynx-tail-color-convert { syntax: "<integer>"; inherits: false; initial-value: 0; }
               inline-truncation { --lynx-inline-truncation: 1; }"#,
            StylesheetOrigin::UserAgent,
        );
    doc.add_stylesheet(
      "page { display: flex; flex-direction: column; align-items: flex-start; } \
             text { font-family: Ahem; font-size: 10px; } \
             view { display: flex; }",
      StylesheetOrigin::Author,
    );
    doc.add_stylesheet(css, StylesheetOrigin::Author);
    doc
  }

  fn text_with(doc: &mut Document, parent: NodeId, tag: &str, content: &str) -> NodeId {
    let element = doc.create_element(tag);
    doc.append_child(parent, element);
    if !content.is_empty() {
      let run = doc.create_text_node(content);
      doc.append_child(element, run);
    }
    element
  }

  fn root_text(doc: &mut Document, style: &str, content: &str) -> NodeId {
    let page = doc.document_element().id();
    let text = text_with(doc, page, "text", content);
    doc.set_inline_style(text, style);
    text
  }

  #[test]
  fn the_white_space_that_hangs_at_a_line_end_and_a_tab_are_told() {
    let mut doc = document("");
    let wrapped = root_text(&mut doc, "width: 45px", "aaa  bbb ccc");
    let tab = root_text(&mut doc, "", "a\tb");
    doc.layout();
    let hanging = |text| {
      let laid_out = doc.laid_out_text(text).expect("a committed paragraph");
      let lines = laid_out.lines().map(|line| line.hanging_advance());
      (lines.collect::<Vec<_>>(), laid_out.has_tabs())
    };
    assert_eq!(hanging(wrapped), (vec![20.0, 10.0, 0.0], false));
    assert_eq!(hanging(tab), (vec![0.0], true));
  }

  fn read(doc: &Document, text: NodeId) -> Vec<Line> {
    let laid_out = doc.laid_out_text(text).expect("a committed paragraph");
    laid_out
      .lines()
      .map(|line| Line {
        top: line.top(),
        baseline: line.baseline(),
        bottom: line.bottom(),
        items: line
          .items()
          .map(|item| match item {
            LaidOutItem::Run(run) => Seen::Run {
              x: run.x,
              advance: run.advance,
              baseline: run.baseline,
              text: run.text.to_owned(),
              rtl: run.direction == Direction::Rtl,
              node: run.node,
              color_node: run.color_node,
              role: run.role,
              size: run.font.size(),
            },
            LaidOutItem::Box(placed) => Seen::Box {
              node: placed.node,
              rect: placed.rect,
            },
          })
          .collect(),
      })
      .collect()
  }

  fn run(x: f32, advance: f32, baseline: f32, text: &str, node: NodeId) -> Seen {
    Seen::Run {
      x,
      advance,
      baseline,
      text: text.to_owned(),
      rtl: false,
      node,
      color_node: node,
      role: RunRole::Content,
      size: 10.0,
    }
  }

  fn with_size(mut seen: Seen, value: f32) -> Seen {
    if let Seen::Run { size, .. } = &mut seen {
      *size = value;
    }
    seen
  }

  fn with_role(mut seen: Seen, value: RunRole) -> Seen {
    if let Seen::Run { role, .. } = &mut seen {
      *role = value;
    }
    seen
  }

  fn line(top: f32, baseline: f32, bottom: f32, items: Vec<Seen>) -> Line {
    Line {
      top,
      baseline,
      bottom,
      items,
    }
  }

  #[test]
  fn a_single_line_is_one_run_on_the_ahem_baseline() {
    let mut doc = document("");
    let text = root_text(&mut doc, "", "abc");
    doc.layout();
    assert_eq!(
      read(&doc, text),
      [line(0.0, 8.0, 10.0, vec![run(0.0, 30.0, 8.0, "abc", text)])]
    );
  }

  #[test]
  fn an_offset_in_a_run_is_a_unit_of_the_source() {
    let mut doc = document("text { font-family: Ahem, \"Noto Color Emoji\"; }");
    assert_eq!(doc.register_fonts(FontBlob::from_static(EMOJI)), 1);
    let wrapped = root_text(&mut doc, "width: 30px", "ab   c\u{1F440}e");
    let cut = root_text(
      &mut doc,
      "width: 60px; --lynx-text-maxline: 1; text-overflow: ellipsis",
      "abcdefghij",
    );
    doc.layout();
    let units = |text: NodeId| -> Vec<(String, Vec<u32>)> {
      let laid_out = doc.laid_out_text(text).expect("a committed paragraph");
      let runs: Vec<_> = laid_out
        .lines()
        .flat_map(|line| line.items().collect::<Vec<_>>())
        .filter_map(|item| match item {
          LaidOutItem::Run(run) => Some(run),
          LaidOutItem::Box(_) => None,
        })
        .collect();
      runs
        .iter()
        .map(|run| {
          let length = u32::try_from(run.text.encode_utf16().count()).unwrap();
          let units = (0..=length).map(|at| laid_out.source_unit(run, at));
          (run.text.to_owned(), units.collect())
        })
        .collect()
    };
    let expected = |runs: &[(&str, &[u32])]| -> Vec<(String, Vec<u32>)> {
      runs
        .iter()
        .map(|(text, units)| ((*text).to_owned(), units.to_vec()))
        .collect()
    };
    assert_eq!(
      units(wrapped),
      expected(&[
        ("ab   ", &[0, 1, 2, 3, 4, 5]),
        ("c", &[5, 6]),
        ("\u{1F440}", &[6, 6, 8]),
        ("e", &[8, 9]),
      ])
    );
    assert_eq!(
      units(cut),
      expected(&[("abc", &[0, 1, 2, 3]), ("...", &[3, 3, 3, 3])])
    );
  }

  #[test]
  fn a_face_registered_under_a_chosen_family_sets_that_family() {
    let mut doc = Document::new(crate::tree::document::tests::device(), "page");
    crate::test_common::define_lynx_text(&mut doc, "text");
    let blob = FontBlob::from_static(AHEM);
    let id = blob.id();
    assert_eq!(doc.register_fonts_as(blob, "Chosen Name"), 1);
    doc.add_stylesheet(
      "text { font-family: \"Chosen Name\"; font-size: 10px; }",
      StylesheetOrigin::Author,
    );
    let text = root_text(&mut doc, "", "abc");
    doc.layout();
    let laid_out = doc.laid_out_text(text).expect("a committed paragraph");
    let line = laid_out.lines().next().expect("one line");
    let Some(LaidOutItem::Run(run)) = line.items().next() else {
      panic!("a run");
    };
    assert_eq!((run.advance, run.font.blob_id()), (30.0, id));
  }

  #[test]
  fn a_wrapped_paragraph_reads_three_lines() {
    let mut doc = document("");
    let text = root_text(&mut doc, "width: 50px;", "aaaa bbbb cccc");
    doc.layout();
    assert_eq!(
      read(&doc, text),
      [
        line(0.0, 8.0, 10.0, vec![run(0.0, 50.0, 8.0, "aaaa ", text)]),
        line(10.0, 18.0, 20.0, vec![run(0.0, 50.0, 18.0, "bbbb ", text)]),
        line(20.0, 28.0, 30.0, vec![run(0.0, 40.0, 28.0, "cccc", text)]),
      ]
    );
  }

  #[test]
  #[expect(clippy::float_cmp, reason = "the expected values are exact")]
  fn nested_inline_text_is_a_second_run_with_its_own_node_on_one_baseline() {
    let mut doc = document("inline-text { font-size: 20px; }");
    let text = root_text(&mut doc, "", "aa");
    let inner = text_with(&mut doc, text, "inline-text", "bb");
    doc.layout();
    let lines = read(&doc, text);
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].baseline, 16.0);
    assert_eq!(
      lines[0].items,
      [
        run(0.0, 20.0, 16.0, "aa", text),
        with_size(run(20.0, 40.0, 16.0, "bb", inner), 20.0),
      ]
    );
  }

  #[test]
  fn a_maxline_ellipsis_is_displayed_text_of_the_last_line() {
    let mut doc = document("");
    let text = root_text(
      &mut doc,
      "width: 50px; text-overflow: ellipsis; --lynx-text-maxline: 1;",
      "aaaa bbbb cccc",
    );
    doc.layout();
    let lines = read(&doc, text);
    assert_eq!(lines.len(), 1);
    let shown: String = lines[0]
      .items
      .iter()
      .map(|item| match item {
        Seen::Run { text, .. } => text.as_str(),
        Seen::Box { .. } => "",
      })
      .collect();
    assert!(shown.ends_with("..."), "{shown:?}");
    let Some(Seen::Run {
      role,
      text: dots,
      node,
      color_node,
      ..
    }) = lines[0].items.last()
    else {
      panic!("the ellipsis closes the line: {lines:?}");
    };
    assert_eq!(
      (*role, dots.as_str(), *node, *color_node),
      (RunRole::Ellipsis, "...", text, text)
    );
  }

  #[test]
  fn a_tail_color_convert_ellipsis_takes_its_color_from_the_text_element() {
    let mut doc = document("");
    let text = root_text(
      &mut doc,
      "width: 50px; text-overflow: ellipsis; --lynx-text-maxline: 1;",
      "",
    );
    let inner = text_with(&mut doc, text, "inline-text", "aaaa bbbb cccc");
    doc.layout();
    let ellipsis = |doc: &Document| {
      let lines = read(doc, text);
      match lines[0].items.last() {
        Some(Seen::Run {
          role: RunRole::Ellipsis,
          node,
          color_node,
          ..
        }) => (*node, *color_node),
        other => panic!("no ellipsis: {other:?}"),
      }
    };
    assert_eq!(ellipsis(&doc), (inner, inner));
    doc.set_inline_style(
      text,
      "width: 50px; text-overflow: ellipsis; --lynx-text-maxline: 1; \
             --lynx-tail-color-convert: 1;",
    );
    doc.layout();
    assert_eq!(ellipsis(&doc), (inner, text));
  }

  #[test]
  fn a_maxlength_cut_shows_only_the_kept_characters() {
    let mut doc = document("");
    let text = root_text(&mut doc, "--lynx-text-maxlength: 3;", "abcdef");
    doc.layout();
    assert_eq!(
      read(&doc, text),
      [line(0.0, 8.0, 10.0, vec![run(0.0, 30.0, 8.0, "abc", text)])]
    );
    doc.set_inline_style(text, "--lynx-text-maxlength: 3; text-overflow: ellipsis;");
    doc.layout();
    let lines = read(&doc, text);
    assert_eq!(
      lines[0].items,
      [
        run(0.0, 30.0, 8.0, "abc", text),
        with_role(run(30.0, 30.0, 8.0, "...", text), RunRole::Ellipsis),
      ]
    );
  }

  #[test]
  fn inline_truncation_content_is_read_with_its_own_node() {
    let mut doc = document("");
    let text = root_text(
      &mut doc,
      "width: 60px; text-overflow: ellipsis; --lynx-text-maxline: 1;",
      "aaaa bbbb cccc",
    );
    let marker = text_with(&mut doc, text, "inline-truncation", "XX");
    doc.layout();
    let lines = read(&doc, text);
    assert_eq!(lines.len(), 1);
    match lines[0].items.last() {
      Some(Seen::Run {
        role: RunRole::Truncation,
        node,
        text: shown,
        ..
      }) => assert_eq!((*node, shown.as_str()), (marker, "XX")),
      other => panic!("no truncation run: {other:?} in {lines:?}"),
    }
  }

  #[test]
  fn an_inline_view_is_a_box_item_between_two_runs() {
    let mut doc = document("");
    let text = root_text(&mut doc, "", "aa");
    let view = doc.create_element("view");
    doc.set_inline_style(view, "width: 15px; height: 5px;");
    doc.append_child(text, view);
    let tail = doc.create_text_node("bb");
    doc.append_child(text, tail);
    doc.layout();
    let lines = read(&doc, text);
    assert_eq!(lines.len(), 1);
    assert_eq!(
      lines[0].items,
      [
        run(0.0, 20.0, 8.0, "aa", text),
        Seen::Box {
          node: view,
          rect: Rect::new(Point2D::new(20.0, 3.0), Size2D::new(15.0, 5.0)),
        },
        run(35.0, 20.0, 8.0, "bb", text),
      ]
    );
    let placed = doc.rounded_layout(view).expect("laid out");
    assert_eq!((placed.location.x, placed.location.y), (20.0, 3.0));
  }

  #[test]
  fn letter_spacing_is_part_of_the_advance() {
    let mut doc = document("");
    let text = root_text(&mut doc, "letter-spacing: 2px;", "abc");
    doc.layout();
    let laid_out = doc.laid_out_text(text).expect("committed");
    let line = laid_out.lines().next().expect("one line");
    let Some(LaidOutItem::Run(run)) = line.items().next() else {
      panic!("one run");
    };
    assert_eq!((run.text, run.x, run.advance), ("abc", 0.0, 36.0));
  }

  #[test]
  fn a_right_to_left_run_keeps_its_logical_text() {
    let mut doc = document("");
    let text = root_text(&mut doc, "", "\u{5d0}\u{5d1}\u{5d2}");
    doc.layout();
    let lines = read(&doc, text);
    let [
      Seen::Run {
        text: shown, rtl, ..
      },
    ] = lines[0].items.as_slice()
    else {
      panic!("one run: {lines:?}");
    };
    assert_eq!((shown.as_str(), *rtl), ("\u{5d0}\u{5d1}\u{5d2}", true));
  }

  #[test]
  fn coordinates_are_from_the_border_box_origin() {
    let mut doc = document("");
    let text = root_text(
      &mut doc,
      "padding: 3px 0 0 7px; border: 2px solid red;",
      "ab",
    );
    doc.layout();
    let border_box = doc.rounded_layout(text).expect("laid out");
    assert_eq!(
      (border_box.size.width, border_box.size.height),
      (31.0, 17.0)
    );
    let laid_out = doc.laid_out_text(text).expect("committed");
    assert_eq!(laid_out.content_origin(), Point2D::new(9.0, 5.0));
    assert_eq!(
      read(&doc, text),
      [line(
        5.0,
        13.0,
        15.0,
        vec![run(9.0, 20.0, 13.0, "ab", text)]
      )]
    );
  }

  #[test]
  fn a_fallback_glyph_names_the_face_that_supplied_it() {
    let mut doc = document("text { font-family: Ahem, Roboto; }");
    let roboto = FontBlob::from_static(ROBOTO);
    doc.register_fonts(roboto.clone());
    let text = root_text(&mut doc, "", "a\u{416}");
    doc.layout();
    let laid_out = doc.laid_out_text(text).expect("committed");
    let line = laid_out.lines().next().expect("one line");
    let faces: Vec<(String, u64)> = line
      .items()
      .filter_map(|item| match item {
        LaidOutItem::Run(run) => Some((run.text.to_owned(), run.font.blob_id())),
        LaidOutItem::Box(_) => None,
      })
      .collect();
    let ahem = FontBlob::from_static(AHEM).id();
    assert_eq!(
      faces,
      [("a".to_owned(), ahem), ("\u{416}".to_owned(), roboto.id())]
    );
  }

  #[test]
  fn the_reader_needs_layout_only() {
    let mut doc = document("");
    let text = root_text(&mut doc, "", "abc");
    assert!(doc.laid_out_text(text).is_none(), "no layout has run");
    doc.layout();
    assert!(doc.laid_out_text(text).is_some());
    doc.set_inline_style(text, "display: none;");
    doc.layout();
    assert!(
      doc.laid_out_text(text).is_none(),
      "a hidden text has no lines"
    );
  }

  #[test]
  fn text_layout_reports_list_a_text_change_and_not_a_color_change() {
    let mut doc = document("");
    let text = root_text(&mut doc, "", "");
    let run = doc.create_text_node("abc");
    doc.append_child(text, run);
    doc.set_text_layout_reporting(text, true);
    doc.layout();
    assert_eq!(doc.take_text_layout_reports(), [text]);

    doc.set_inline_style(text, "color: red;");
    doc.layout();
    assert_eq!(doc.take_text_layout_reports(), [], "paint-only damage");

    doc.set_text_node_data(run, "xyz");
    doc.layout();
    assert_eq!(
      doc.take_text_layout_reports(),
      [text],
      "same advance, new characters"
    );

    doc.set_inline_style(text, "color: red; font-weight: bold;");
    doc.layout();
    assert_eq!(
      doc.take_text_layout_reports(),
      [text],
      "a font property is layout damage"
    );
  }

  #[test]
  fn an_inline_formatting_context_reads_through_the_same_reader() {
    let mut doc = document(
      "page { width: 200px; font-family: Ahem; font-size: 20px; } \
             small { display: contents; font-size: 10px; }",
    );
    let block = doc.create_element("anonymous");
    doc.append_child(doc.document_element().id(), block);
    let small = doc.create_element("small");
    doc.append_child(block, small);
    let content = doc.create_text_node("aa");
    doc.append_child(small, content);
    doc.layout();
    doc.make_anonymous_block(block);
    doc.layout();
    let lines = read(&doc, block);
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].items, [run(0.0, 20.0, 16.0, "aa", small)]);
  }

  #[test]
  fn a_ligature_splits_no_run_and_loses_no_character() {
    let mut doc = document("text { font-family: Roboto; } inline-text { font-size: 20px; }");
    doc.register_fonts(FontBlob::from_static(ROBOTO));
    let text = root_text(&mut doc, "", "fi fl");
    let inner = text_with(&mut doc, text, "inline-text", "ffi");
    doc.layout();
    let lines = read(&doc, text);
    let shown: Vec<(&str, NodeId)> = lines[0]
      .items
      .iter()
      .filter_map(|item| match item {
        Seen::Run { text, node, .. } => Some((text.as_str(), *node)),
        Seen::Box { .. } => None,
      })
      .collect();
    assert_eq!(shown, [("fi fl", text), ("ffi", inner)]);
  }
  #[test]
  fn a_gradient_color_names_the_box_it_is_painted_over() {
    let mut doc = document("raw { display: contents; }");
    let text = root_text(
      &mut doc,
      "width: 60px; padding: 2px; border: 1px solid; color: linear-gradient(red, blue)",
      "",
    );
    let raw = text_with(&mut doc, text, "raw", "aa ");
    let solid = text_with(&mut doc, text, "inline-text", "bb ");
    doc.set_inline_style(solid, "color: green");
    let nested = text_with(&mut doc, text, "inline-text", "cccc cc");
    doc.set_inline_style(nested, "color: linear-gradient(blue, red)");
    doc.layout();
    let laid_out = doc.laid_out_text(text).expect("a committed paragraph");
    let mut boxes = Vec::new();
    for line in laid_out.lines() {
      for item in line.items() {
        if let LaidOutItem::Run(run) = item {
          boxes.push((run.color_node, laid_out.gradient_box(&run)));
        }
      }
    }
    let padding = Rect::new(Point2D::new(1.0, 1.0), Size2D::new(64.0, 34.0));
    let own = Rect::new(Point2D::new(3.0, 13.0), Size2D::new(50.0, 20.0));
    assert_eq!(
      boxes,
      [
        (raw, Some(padding)),
        (solid, None),
        (nested, Some(own)),
        (nested, Some(own)),
      ]
    );
  }
}
