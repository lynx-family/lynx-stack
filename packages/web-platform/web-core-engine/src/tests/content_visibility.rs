// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! `content-visibility: auto` relevance determination
//! ([css-contain-2 §4.1](https://drafts.csswg.org/css-contain-2/#relevant-to-the-user)).
//!
//! Every case goes through `Document::layout_with_relevance`, never a bare
//! `layout()`: relevance is determined by the rendering update, and an `auto`
//! box no rendering update has reached skips its contents. The call answers
//! whether the pass cap left a determination owed.
//!
//! Skipping is read two ways: an unshaped paragraph shows that skipping
//! reaches into the text engine rather than merely hiding a box, and a zero
//! rounded layout shows the boxes under a skipped row.

#![allow(clippy::float_cmp, clippy::cast_precision_loss)]

use std::sync::{Arc, Mutex};

use crate::layout_engine::text::FontBlob;
use euclid::default::Vector2D;

use crate::event::{ElementEvent, EventDetail, EventPhase};
use crate::test_common::{Doc, device};
use crate::tree::custom::CustomElement;
use crate::tree::document::{Document, NodeId};

const AHEM: &[u8] = include_bytes!("../../tests/fixtures/Ahem.ttf");

const ROWS: usize = 20;
const ROW_HEIGHT: f32 = 20.0;
const VIEWPORT_HEIGHT: f32 = 100.0;

fn admitted_rows(offset: f32, scrollport: f32) -> Vec<usize> {
  let content = ROW_HEIGHT * ROWS as f32;
  let max_offset = (content - scrollport).max(0.0);
  let low = (offset - scrollport).max(0.0);
  let high = (offset + scrollport).min(max_offset);
  let (top, bottom) = (low, scrollport + high);
  (0..ROWS)
    .filter(|&row| {
      let y = ROW_HEIGHT * row as f32;
      y <= bottom && y + ROW_HEIGHT >= top
    })
    .collect()
}

struct Page {
  doc: Doc,
  scroller: NodeId,
  rows: Vec<NodeId>,
  labels: Vec<NodeId>,
}

const SCROLLER_TAG: &str = "x-scroller";
const ROW_TAG: &str = "x-row";

impl Page {
  fn new(extra: &str) -> Self {
    Self::build(extra, "view", "view", |_| {})
  }

  fn with_components(extra: &str, define: impl FnOnce(&mut Document)) -> Self {
    Self::build(extra, SCROLLER_TAG, ROW_TAG, define)
  }

  fn build(
    extra: &str,
    scroller_tag: &str,
    row_tag: &str,
    define: impl FnOnce(&mut Document),
  ) -> Self {
    let mut doc = Doc::with_device(device(200.0, VIEWPORT_HEIGHT));
    doc.define_lynx_text("text");
    doc.add_css(&format!(
      "page {{ display: flex; width: 200px; height: 100vh;
                     align-items: flex-start; font-family: Ahem; }}
             .scroller {{ display: flex; flex-direction: column; overflow: hidden;
                          width: 200px; height: 100vh;
                          align-items: flex-start; }}
             .row {{ display: flex; width: 200px; flex-shrink: 0;
                     content-visibility: auto; contain-intrinsic-size: 200px {ROW_HEIGHT}px; }}
             .label {{ font-size: {ROW_HEIGHT}px; }}
             {extra}"
    ));
    assert_eq!(doc.dom.register_fonts(FontBlob::from_static(AHEM)), 1);
    define(&mut doc.dom);
    let root = doc.root;
    let scroller = doc.el(root, &format!("{scroller_tag}#scroller.scroller"));
    let mut rows = Vec::with_capacity(ROWS);
    let mut labels = Vec::with_capacity(ROWS);
    for index in 0..ROWS {
      let row = doc.el(scroller, &format!("{row_tag}#row{index}.row"));
      let label = doc.el(row, "text.label");
      let run = doc.dom.create_text_node("x");
      doc.dom.append_child(label, run);
      rows.push(row);
      labels.push(label);
    }
    Self {
      doc,
      scroller,
      rows,
      labels,
    }
  }

  fn laid_out_rows(&self) -> Vec<usize> {
    (0..ROWS)
      .filter(|&row| self.doc.dom.text_block_size(self.labels[row]).is_some())
      .collect()
  }

  fn row_rect(&self, row: usize) -> (f32, f32, f32, f32) {
    rect(&self.doc.dom, self.rows[row])
  }

  fn label_rect(&self, row: usize) -> (f32, f32, f32, f32) {
    rect(&self.doc.dom, self.labels[row])
  }

  fn changes(&mut self) -> Vec<(usize, bool)> {
    let queued = self.doc.dom.take_content_visibility_changes();
    queued
      .into_iter()
      .map(|change| {
        let row = self
          .rows
          .iter()
          .position(|&row| row == change.node)
          .expect("every queued change names one of this page's rows");
        (row, change.skipped)
      })
      .collect()
  }

  fn scroll_to(&mut self, offset: f32) -> Vector2D<f32> {
    self
      .doc
      .dom
      .scroll_to(self.scroller, Vector2D::new(0.0, offset))
  }
}

fn rect(dom: &crate::tree::document::Document, id: NodeId) -> (f32, f32, f32, f32) {
  let layout = dom.rounded_layout(id).expect("node id is live");
  (
    layout.location.x,
    layout.location.y,
    layout.size.width,
    layout.size.height,
  )
}

#[test]
fn the_first_update_lays_out_only_the_rows_inside_the_window() {
  let mut page = Page::new("");
  page.doc.dom.layout_with_relevance();

  assert_eq!(
    page.laid_out_rows(),
    admitted_rows(0.0, VIEWPORT_HEIGHT),
    "only the rows the encode window admits are shaped",
  );
  assert_eq!(
    page.label_rect(0),
    (0.0, 0.0, ROW_HEIGHT, ROW_HEIGHT),
    "a relevant row lays its label out, one Ahem glyph wide",
  );
  assert_eq!(
    page.label_rect(ROWS - 1),
    (0.0, 0.0, 0.0, 0.0),
    "a skipped row's contents keep the zero box the hide pass left",
  );
  for row in 0..ROWS {
    assert_eq!(
      page.row_rect(row),
      (0.0, ROW_HEIGHT * row as f32, 200.0, ROW_HEIGHT),
      "row {row} keeps its own geometry whether or not it skips",
    );
  }
}

#[test]
fn a_scroll_reveals_and_re_skips_rows_in_one_update() {
  let mut page = Page::new("");
  page.doc.dom.layout_with_relevance();
  let before = page.laid_out_rows();
  assert_eq!(before, admitted_rows(0.0, VIEWPORT_HEIGHT));

  assert_eq!(page.scroll_to(150.0).y, 150.0);
  assert!(
    !page.doc.dom.layout_with_relevance(),
    "the reveal happened inside this update, so nothing is left owed",
  );

  let after = page.laid_out_rows();
  assert_eq!(after, admitted_rows(150.0, VIEWPORT_HEIGHT));
  assert!(
    after.iter().any(|row| !before.contains(row)),
    "rows entering the new window were revealed: {before:?} -> {after:?}",
  );
  assert!(
    before.iter().any(|row| !after.contains(row)),
    "rows leaving it went back to skipping: {before:?} -> {after:?}",
  );
  assert_eq!(
    page.label_rect(0),
    (0.0, 0.0, 0.0, 0.0),
    "a re-skipped row's contents are hidden again",
  );
}

#[test]
fn a_nested_auto_box_is_determined_in_the_same_update() {
  let mut page = Page::new(
    ".inner { display: flex; width: 200px; content-visibility: auto;
                  contain-intrinsic-size: 200px 20px; }",
  );
  let inner = page.doc.el(page.rows[0], "view.inner");
  let inner_label = page.doc.el(inner, "text.label");
  let run = page.doc.dom.create_text_node("y");
  page.doc.dom.append_child(inner_label, run);

  assert!(
    !page.doc.dom.layout_with_relevance(),
    "one update, however deep the nesting"
  );
  assert!(
    page.doc.dom.text_block_size(inner_label).is_some(),
    "the nested auto box was determined relevant in this same update",
  );
  assert_eq!(rect(&page.doc.dom, inner_label).3, ROW_HEIGHT);

  let deep = page.doc.el(page.rows[ROWS - 1], "view.inner");
  let deep_label = page.doc.el(deep, "text.label");
  let deep_run = page.doc.dom.create_text_node("z");
  page.doc.dom.append_child(deep_label, deep_run);
  page.doc.dom.layout_with_relevance();
  assert!(
    page.doc.dom.text_block_size(deep_label).is_none(),
    "a nested auto box under a skipped row is never reached",
  );
}

#[test]
fn rows_a_reveal_moves_into_the_window_are_revealed_too() {
  let mut page = Page::new(".row { contain-intrinsic-size: 200px 100px; }");
  assert!(
    page.doc.dom.layout_with_relevance(),
    "the pass cap stopped this update with a reveal owed",
  );
  let first = page.laid_out_rows();
  assert!(
    first.len() > 3,
    "the passes after the first revealed the rows the first one moved in: {first:?}",
  );

  let mut updates = 1;
  while page.doc.dom.layout_with_relevance() {
    updates += 1;
    assert!(updates < 10, "the determination settles");
  }
  let admitted = admitted_rows(0.0, VIEWPORT_HEIGHT);
  assert_eq!(page.laid_out_rows(), admitted);
  assert_eq!(
    page.changes(),
    admitted.iter().map(|&row| (row, false)).collect::<Vec<_>>(),
    "every row revealed once, over however many updates it took",
  );
}

fn admitted_rows_reaching(offset: f32, scrollport: f32, reach: f32) -> Vec<usize> {
  let content = ROW_HEIGHT * ROWS as f32;
  let max_offset = (content - scrollport).max(0.0);
  let reach = reach.clamp(-3.0 * scrollport, 3.0 * scrollport);
  let mut low = (offset - scrollport).max(0.0);
  let mut high = (offset + scrollport).min(max_offset);
  if reach > 0.0 {
    high = (high + reach).min(max_offset);
  } else {
    low = (low + reach).max(0.0);
  }
  let (top, bottom) = (low, scrollport + high);
  (0..ROWS)
    .filter(|&row| {
      let y = ROW_HEIGHT * row as f32;
      y <= bottom && y + ROW_HEIGHT >= top
    })
    .collect()
}

#[test]
fn a_glide_ahead_reveals_rows_past_the_window_up_to_three_scrollports() {
  const SCROLLPORT: f32 = 40.0;
  let mut page = Page::new(".scroller { height: 40px; }");
  let scroller = page.scroller;
  page.doc.dom.layout_with_relevance();
  let still = admitted_rows(0.0, SCROLLPORT);
  assert_eq!(page.laid_out_rows(), still);

  let rows_with_reach = |page: &mut Page, reach: f32| {
    page.doc.dom.scroll_to_with(
      scroller,
      Vector2D::new(0.0, reach),
      crate::scroll::ScrollBehavior::Smooth,
    );
    page.doc.dom.layout_with_relevance();
    page.laid_out_rows()
  };

  let reached = rows_with_reach(&mut page, 60.0);
  assert_eq!(reached, admitted_rows_reaching(0.0, SCROLLPORT, 60.0));
  assert!(
    reached.len() > still.len(),
    "the reach revealed rows past the encode window: {still:?} -> {reached:?}",
  );
  let capped = rows_with_reach(&mut page, 1000.0);
  assert_eq!(capped, admitted_rows_reaching(0.0, SCROLLPORT, 1000.0));
  assert!(
    capped.last().is_some_and(|&last| last < ROWS - 1),
    "a row past three scrollports of reach stays skipped: {capped:?}",
  );

  assert_eq!(rows_with_reach(&mut page, 0.0), still);
}

#[test]
fn a_glide_back_reveals_rows_before_the_encode_window() {
  const SCROLLPORT: f32 = 40.0;
  let mut page = Page::new(".scroller { height: 40px; }");
  let scroller = page.scroller;
  page.doc.dom.layout_with_relevance();
  assert_eq!(page.scroll_to(240.0).y, 240.0);
  page.doc.dom.layout_with_relevance();
  let still = admitted_rows(240.0, SCROLLPORT);
  assert_eq!(page.laid_out_rows(), still);

  page.doc.dom.scroll_to_with(
    scroller,
    Vector2D::new(0.0, 160.0),
    crate::scroll::ScrollBehavior::Smooth,
  );
  page.doc.dom.layout_with_relevance();
  let reached = page.laid_out_rows();
  assert_eq!(reached, admitted_rows_reaching(240.0, SCROLLPORT, -80.0));
  assert!(reached.first() < still.first(), "{still:?} -> {reached:?}");
  assert_eq!(reached.last(), still.last(), "nothing ahead moved");
}

#[test]
fn an_auto_box_outside_every_scroller_follows_the_viewport() {
  let mut doc = Doc::with_device(device(200.0, VIEWPORT_HEIGHT));
  doc.define_lynx_text("text");
  doc.add_css(
    "page { display: flex; width: 200px; height: 100px; font-family: Ahem; }
         .far { display: flex; position: absolute; left: 0; top: 400px;
                width: 100px; content-visibility: auto;
                contain-intrinsic-size: 100px 20px; }
         .label { font-size: 20px; }",
  );
  assert_eq!(doc.dom.register_fonts(FontBlob::from_static(AHEM)), 1);
  let root = doc.root;
  let far = doc.el(root, "view.far");
  let label = doc.el(far, "text.label");
  let run = doc.dom.create_text_node("x");
  doc.dom.append_child(label, run);

  doc.dom.layout_with_relevance();
  assert!(
    doc.dom.text_block_size(label).is_none(),
    "400px below a 100px viewport, with no scroller to widen the margin",
  );

  doc.set_inline(far, "top: 10px");
  assert!(!doc.dom.layout_with_relevance());
  assert!(
    doc.dom.text_block_size(label).is_some(),
    "the style change and the reveal land in one update",
  );
  assert_eq!(rect(&doc.dom, label), (0.0, 0.0, 20.0, 20.0));
}

#[test]
fn a_computed_value_that_is_no_longer_auto_ignores_the_bit() {
  let mut page = Page::new("");
  page.doc.dom.layout_with_relevance();
  let skipped = ROWS - 1;
  assert!(page.doc.dom.text_block_size(page.labels[skipped]).is_none());

  page
    .doc
    .set_inline(page.rows[skipped], "content-visibility: visible");
  page.doc.dom.layout_with_relevance();
  assert!(
    page.doc.dom.text_block_size(page.labels[skipped]).is_some(),
    "auto -> visible reveals regardless of the bit",
  );

  page
    .doc
    .set_inline(page.rows[0], "content-visibility: hidden");
  page.doc.dom.layout_with_relevance();
  assert!(
    page.doc.dom.text_block_size(page.labels[0]).is_none(),
    "auto -> hidden skips regardless of the bit",
  );
  assert_eq!(
    page.row_rect(0),
    (0.0, 0.0, 200.0, ROW_HEIGHT),
    "and sizes from contain-intrinsic-size like any skipped box",
  );
}

#[test]
fn the_scroll_range_is_stable_across_a_reveal() {
  let mut page = Page::new("");
  let range = |page: &Page| {
    page
      .doc
      .dom
      .rounded_layout(page.scroller)
      .expect("live")
      .content_size
      .height
  };
  page.doc.dom.layout_with_relevance();
  let first = range(&page);
  assert_eq!(
    first,
    ROW_HEIGHT * ROWS as f32,
    "every row contributes its box, skipped or not",
  );

  assert_eq!(page.scroll_to(150.0).y, 150.0);
  page.doc.dom.layout_with_relevance();
  assert_eq!(
    range(&page),
    first,
    "revealing rows whose estimate matched moves no scroll range",
  );
  assert_eq!(
    page.scroll_to(300.0).y,
    300.0,
    "so the bottom of the range is where it was",
  );
}

#[test]
fn a_transformed_ancestor_moves_the_relevance_test_with_it() {
  let mut doc = Doc::with_device(device(200.0, VIEWPORT_HEIGHT));
  doc.define_lynx_text("text");
  doc.add_css(
    "page { display: flex; width: 200px; height: 100px; font-family: Ahem; }
         .mover { display: flex; width: 200px; height: 20px; }
         .cv { display: flex; width: 200px; content-visibility: auto;
               contain-intrinsic-size: 200px 20px; }
         .label { font-size: 20px; }",
  );
  assert_eq!(doc.dom.register_fonts(FontBlob::from_static(AHEM)), 1);
  let root = doc.root;
  let mover = doc.el(root, "view.mover");
  let cv = doc.el(mover, "view.cv");
  let label = doc.el(cv, "text.label");
  let run = doc.dom.create_text_node("x");
  doc.dom.append_child(label, run);

  doc.set_inline(mover, "transform: translateY(-500px)");
  doc.dom.layout_with_relevance();
  assert!(
    doc.dom.text_block_size(label).is_none(),
    "the ancestor transform is part of the world matrix the test uses",
  );

  doc.set_inline(mover, "transform: translateY(0px)");
  doc.dom.layout_with_relevance();
  assert!(
    doc.dom.text_block_size(label).is_some(),
    "and untranslating it reveals the box in that render",
  );
}

#[test]
fn a_viewport_change_re_determines_every_auto_box() {
  let mut page = Page::new("");
  page.doc.dom.layout_with_relevance();
  assert_eq!(page.laid_out_rows(), admitted_rows(0.0, VIEWPORT_HEIGHT));

  page.doc.dom.set_viewport(200.0, 200.0);
  page.doc.dom.layout_with_relevance();
  assert_eq!(
    page.laid_out_rows(),
    admitted_rows(0.0, 200.0),
    "a taller viewport is a taller scrollport and a wider window",
  );
  assert!(
    page.laid_out_rows().len() > admitted_rows(0.0, VIEWPORT_HEIGHT).len(),
    "which admits strictly more rows",
  );

  page.doc.dom.set_viewport(200.0, VIEWPORT_HEIGHT);
  page.doc.dom.layout_with_relevance();
  assert_eq!(
    page.laid_out_rows(),
    admitted_rows(0.0, VIEWPORT_HEIGHT),
    "and shrinking it back re-skips what left the window",
  );
}

#[test]
fn a_document_with_no_auto_box_is_untouched_by_the_pass() {
  let mut doc = Doc::with_device(device(200.0, VIEWPORT_HEIGHT));
  doc.add_css(
    "page { display: flex; width: 200px; height: 100px; font-family: Ahem; }
         .plain { display: flex; width: 50px; height: 400px; }",
  );
  assert_eq!(doc.dom.register_fonts(FontBlob::from_static(AHEM)), 1);
  let root = doc.root;
  let plain = doc.el(root, "view.plain");
  assert!(!doc.dom.layout_with_relevance());
  assert_eq!(
    rect(&doc.dom, plain),
    (0.0, 0.0, 50.0, 400.0),
    "nothing off screen is skipped without content-visibility",
  );
}

#[test]
fn a_skipped_row_whose_contents_mutate_stays_deferred_until_it_is_revealed() {
  let mut page = Page::new("");
  page.doc.dom.layout_with_relevance();
  let skipped = ROWS - 1;
  assert!(page.doc.dom.text_block_size(page.labels[skipped]).is_none());

  page.doc.set_inline(page.labels[skipped], "font-size: 40px");
  page.doc.dom.layout_with_relevance();
  assert!(
    page.doc.dom.text_block_size(page.labels[skipped]).is_none(),
    "a mutation under a skipped row changes nothing until the reveal",
  );
  assert_eq!(
    page.row_rect(skipped).3,
    ROW_HEIGHT,
    "the row keeps its estimate",
  );

  page
    .doc
    .set_inline(page.rows[skipped], "content-visibility: visible");
  page.doc.dom.layout_with_relevance();
  assert_eq!(
    page
      .doc
      .dom
      .text_block_size(page.labels[skipped])
      .map(|size| size.height),
    Some(40.0),
    "and the deferred mutation applies at the reveal",
  );
}

#[test]
fn a_removed_row_takes_its_relevance_with_it() {
  let mut page = Page::new("");
  page.doc.dom.layout_with_relevance();
  assert!(page.doc.dom.text_block_size(page.labels[0]).is_some());

  page.doc.dom.remove_element(page.rows[0]);
  page.doc.dom.drop_subtree(page.rows[0]);
  let fresh_row = page.doc.el(page.scroller, "view.row");
  let fresh_label = page.doc.el(fresh_row, "text.label");
  let run = page.doc.dom.create_text_node("q");
  page.doc.dom.append_child(fresh_label, run);
  page.doc.dom.layout_with_relevance();

  assert!(
    page.doc.dom.text_block_size(fresh_label).is_none(),
    "a recycled slot starts undetermined",
  );
}

#[test]
fn an_invisible_auto_box_inside_the_window_is_still_determined_relevant() {
  let mut page = Page::new(
    ".invisible { visibility: hidden; }
         .shown { visibility: visible; }",
  );
  page.doc.add_class(page.rows[0], "invisible");
  page.doc.add_class(page.labels[0], "shown");

  assert!(
    !page.doc.dom.layout_with_relevance(),
    "determined in one update, like any other auto box",
  );
  assert!(
    page.doc.dom.text_block_size(page.labels[0]).is_some(),
    "the invisible row was determined relevant, so its contents laid out",
  );
  assert_eq!(
    page.label_rect(0),
    (0.0, 0.0, ROW_HEIGHT, ROW_HEIGHT),
    "and the visible child has real geometry",
  );
}

#[test]
fn an_invisible_auto_box_outside_the_window_still_skips() {
  let mut page = Page::new(
    ".invisible { visibility: hidden; }
         .shown { visibility: visible; }",
  );
  let far = ROWS - 1;
  page.doc.add_class(page.rows[far], "invisible");
  page.doc.add_class(page.labels[far], "shown");

  page.doc.dom.layout_with_relevance();
  assert!(
    page.doc.dom.text_block_size(page.labels[far]).is_none(),
    "past the encode window, visibility changes nothing: it still skips",
  );
  assert_eq!(page.label_rect(far), (0.0, 0.0, 0.0, 0.0));
  assert_eq!(
    page.row_rect(far),
    (0.0, ROW_HEIGHT * far as f32, 200.0, ROW_HEIGHT),
    "and keeps its own contain-intrinsic-size box",
  );
}

#[test]
fn the_first_commit_queues_a_change_for_the_rows_it_reveals_and_no_other() {
  let mut page = Page::new("");
  page.doc.dom.layout_with_relevance();

  let revealed: Vec<(usize, bool)> = admitted_rows(0.0, VIEWPORT_HEIGHT)
    .into_iter()
    .map(|row| (row, false))
    .collect();
  assert_eq!(
    page.changes(),
    revealed,
    "only the rows whose skipping changed, in frame order",
  );
  assert!(
    page.changes().is_empty(),
    "and the drain is what empties the queue",
  );
}

#[test]
fn a_scroll_queues_both_directions_once_each_in_frame_order() {
  let mut page = Page::new("");
  page.doc.dom.layout_with_relevance();
  let before: Vec<usize> = page.changes().into_iter().map(|(row, _)| row).collect();
  assert_eq!(before, admitted_rows(0.0, VIEWPORT_HEIGHT));

  assert_eq!(page.scroll_to(150.0).y, 150.0);
  page.doc.dom.layout_with_relevance();

  let after = admitted_rows(150.0, VIEWPORT_HEIGHT);
  let expected: Vec<(usize, bool)> = (0..ROWS)
    .filter(|row| before.contains(row) != after.contains(row))
    .map(|row| (row, !after.contains(&row)))
    .collect();
  assert!(
    expected.iter().any(|&(_, skipped)| skipped) && expected.iter().any(|&(_, skipped)| !skipped),
    "the case is only worth anything if both directions happened: {expected:?}",
  );
  assert_eq!(page.changes(), expected);
}

#[test]
fn a_commit_with_no_skipping_change_queues_nothing() {
  let mut page = Page::new(".marked { opacity: 0.5; }");
  page.doc.dom.layout_with_relevance();
  assert!(!page.changes().is_empty(), "the first commit revealed rows");

  page.doc.add_class(page.rows[0], "marked");
  page.doc.dom.layout_with_relevance();
  assert!(
    page.changes().is_empty(),
    "re-determining an element into the state it already had is not a change",
  );

  assert!(!page.doc.dom.layout_with_relevance());
  assert_eq!(page.changes(), []);
}

#[test]
fn a_nested_auto_box_queues_its_change_in_the_commit_that_revealed_it() {
  let mut page = Page::new(
    ".inner { display: flex; width: 200px; content-visibility: auto;
                  contain-intrinsic-size: 200px 20px; }",
  );
  let inner = page.doc.el(page.rows[0], "view.inner");
  let inner_label = page.doc.el(inner, "text.label");
  let run = page.doc.dom.create_text_node("y");
  page.doc.dom.append_child(inner_label, run);

  page.doc.dom.layout_with_relevance();
  let queued = page.doc.dom.take_content_visibility_changes();
  assert_eq!(
    queued.iter().filter(|change| change.node == inner).count(),
    1,
    "the nested box changed once, in the commit that revealed its row: {queued:?}",
  );
  assert!(
    queued
      .iter()
      .all(|change| !change.skipped && change.node != page.rows[ROWS - 1]),
    "and nothing below the window changed state: {queued:?}",
  );
  assert_eq!(page.doc.dom.take_content_visibility_changes(), []);
}

#[test]
fn a_freed_row_leaves_a_change_naming_an_id_that_resolves_to_nothing() {
  let mut page = Page::new("");
  page.doc.dom.layout_with_relevance();
  let revealed = page.rows[0];
  page.doc.dom.remove_element(revealed);
  page.doc.dom.drop_subtree(revealed);

  let queued = page.doc.dom.take_content_visibility_changes();
  assert!(
    queued.iter().any(|change| change.node == revealed),
    "the change the commit made is still queued: {queued:?}",
  );
  assert!(
    page.doc.dom.get(revealed).is_none(),
    "and its id names nothing, which is how the runtime drops it",
  );
}

type Log = Arc<Mutex<Vec<String>>>;

fn log() -> Log {
  Arc::new(Mutex::new(Vec::new()))
}

fn take(log: &Log) -> Vec<String> {
  std::mem::take(&mut *log.lock().expect("the log is never poisoned"))
}

type Action = Box<dyn Fn(&mut Document, NodeId) + Send + Sync>;

struct Recorder {
  who: &'static str,
  log: Log,
  connections: bool,
  on_event: Option<Action>,
}

impl Recorder {
  fn new(who: &'static str, log: &Log) -> Self {
    Self {
      who,
      log: Arc::clone(log),
      connections: false,
      on_event: None,
    }
  }

  fn logging_connections(mut self) -> Self {
    self.connections = true;
    self
  }

  fn on_event(mut self, action: Action) -> Self {
    self.on_event = Some(action);
    self
  }

  fn record(&self, entry: String) {
    self
      .log
      .lock()
      .expect("the log is never poisoned")
      .push(entry);
  }
}

impl CustomElement for Recorder {
  fn observed_events(&self) -> &'static [&'static str] {
    &["contentvisibilityautostatechange"]
  }

  fn connected_callback(&self, _document: &mut Document, _element: NodeId) {
    if self.connections {
      self.record(format!("{}:connected", self.who));
    }
  }

  fn handle_event(&self, document: &mut Document, element: NodeId, event: &ElementEvent) {
    assert_eq!(
      event.type_name(),
      "contentvisibilityautostatechange",
      "the only type this suite fires",
    );
    let EventDetail::ContentVisibility { skipped } = *event.detail() else {
      panic!("a detail this suite never fires: {:?}", event.detail())
    };
    let target = document
      .get(event.target())
      .and_then(|node| node.attribute("id"))
      .expect("every target here is a live element with an id")
      .into_owned();
    let phase = match event.phase() {
      EventPhase::Capturing => "capture",
      EventPhase::AtTarget => "at-target",
      EventPhase::Bubbling => "bubble",
    };
    let state = if skipped { "skipped" } else { "shown" };
    self.record(format!("{}:{phase}:{target}:{state}", self.who));
    if let Some(action) = &self.on_event {
      action(document, element);
    }
  }
}

fn recording_page(log: &Log, action: Option<Action>) -> Page {
  let scroller = Recorder::new("scroller", log);
  let mut row = Recorder::new("row", log);
  if let Some(action) = action {
    row = row.on_event(action);
  }
  let page = Page::with_components("", move |document| {
    document.define(SCROLLER_TAG, Box::new(scroller));
    document.define(ROW_TAG, Box::new(row));
  });
  assert!(take(log).is_empty(), "building the page fires no event");
  page
}

fn dispatch_changes(document: &mut Document) {
  for change in document.take_content_visibility_changes() {
    let detail = EventDetail::ContentVisibility {
      skipped: change.skipped,
    };
    let name = "contentvisibilityautostatechange";
    document.dispatch_element_event(change.node, name, &detail, true, false);
  }
}

fn whole_path(row: usize, skipped: bool) -> Vec<String> {
  let state = if skipped { "skipped" } else { "shown" };
  vec![
    format!("scroller:capture:row{row}:{state}"),
    format!("row:at-target:row{row}:{state}"),
    format!("scroller:bubble:row{row}:{state}"),
  ]
}

#[test]
fn every_revealed_row_reaches_its_own_component_and_the_scroller_above_it() {
  let log = log();
  let mut page = recording_page(&log, None);
  page.doc.dom.layout_with_relevance();
  assert!(
    take(&log).is_empty(),
    "the commit decides the changes and delivers nothing: the dispatch is the host's call",
  );

  assert!(page.doc.dom.has_pending_content_visibility_changes());
  dispatch_changes(&mut page.doc.dom);
  assert!(
    !page.doc.dom.has_pending_content_visibility_changes(),
    "the dispatch is what empties the queue",
  );

  let expected: Vec<String> = admitted_rows(0.0, VIEWPORT_HEIGHT)
    .into_iter()
    .flat_map(|row| whole_path(row, false))
    .collect();
  assert_eq!(
    take(&log),
    expected,
    "every revealed row, in frame order, each over the whole path",
  );
  dispatch_changes(&mut page.doc.dom);
  assert!(
    take(&log).is_empty(),
    "and a second dispatch has nothing left to deliver",
  );
}

#[test]
fn a_scroll_delivers_both_directions_once_each_in_frame_order() {
  let log = log();
  let mut page = recording_page(&log, None);
  page.doc.dom.layout_with_relevance();
  dispatch_changes(&mut page.doc.dom);
  let before = admitted_rows(0.0, VIEWPORT_HEIGHT);
  assert_eq!(take(&log).len(), before.len() * 3);

  assert_eq!(page.scroll_to(150.0).y, 150.0);
  page.doc.dom.layout_with_relevance();
  dispatch_changes(&mut page.doc.dom);

  let after = admitted_rows(150.0, VIEWPORT_HEIGHT);
  let expected: Vec<String> = (0..ROWS)
    .filter(|row| before.contains(row) != after.contains(row))
    .flat_map(|row| whole_path(row, !after.contains(&row)))
    .collect();
  assert!(
    expected.iter().any(|entry| entry.ends_with("skipped"))
      && expected.iter().any(|entry| entry.ends_with("shown")),
    "the case is only worth anything if both directions happened: {expected:?}",
  );
  assert_eq!(take(&log), expected);
}

#[test]
fn a_row_freed_before_the_dispatch_delivers_nothing() {
  let log = log();
  let mut page = recording_page(&log, None);
  page.doc.dom.layout_with_relevance();
  let freed = page.rows[0];
  page.doc.dom.remove_element(freed);
  page.doc.dom.drop_subtree(freed);

  dispatch_changes(&mut page.doc.dom);
  let delivered = take(&log);
  assert!(
    !delivered.iter().any(|entry| entry.contains(":row0:")),
    "nothing was delivered for the freed row: {delivered:?}",
  );
  assert_eq!(
    delivered,
    admitted_rows(0.0, VIEWPORT_HEIGHT)
      .into_iter()
      .filter(|&row| row != 0)
      .flat_map(|row| whole_path(row, false))
      .collect::<Vec<_>>(),
    "and every other row's change was delivered as usual",
  );
}

#[test]
fn a_handler_that_mutates_the_tree_is_drained_before_the_next_step() {
  let log = log();
  let item = Recorder::new("item", &log).logging_connections();
  let scroller = Recorder::new("scroller", &log);
  let row = Recorder::new("row", &log).on_event(Box::new(|document, element| {
    if document
      .get(element)
      .and_then(|node| node.attribute("id"))
      .as_deref()
      != Some("row0")
    {
      return;
    }
    document.set_inline_style(element, "width: 120px");
    let child = document.create_element("x-item");
    document.append_child(element, child);
  }));
  let mut page = Page::with_components("", move |document| {
    document.define(SCROLLER_TAG, Box::new(scroller));
    document.define(ROW_TAG, Box::new(row));
    document.define("x-item", Box::new(item));
  });
  page.doc.dom.layout_with_relevance();
  assert_eq!(take(&log), [] as [String; 0]);

  dispatch_changes(&mut page.doc.dom);
  let delivered = take(&log);
  assert_eq!(
    delivered[..4],
    [
      "scroller:capture:row0:shown".to_owned(),
      "row:at-target:row0:shown".to_owned(),
      "item:connected".to_owned(),
      "scroller:bubble:row0:shown".to_owned(),
    ],
    "the child the handler appended was connected before the walk moved on: {delivered:?}",
  );
  assert_eq!(
    delivered.len(),
    admitted_rows(0.0, VIEWPORT_HEIGHT).len() * 3 + 1,
    "and every other row was delivered as usual: {delivered:?}",
  );

  page.doc.dom.layout_with_relevance();
  assert_eq!(
    page.row_rect(0),
    (0.0, 0.0, 120.0, ROW_HEIGHT),
    "which the next commit published",
  );
  assert!(
    !page.doc.dom.has_pending_content_visibility_changes(),
    "and nothing about that commit changed a skipping state",
  );
}

const TALL: f32 = 50.0;
const ESTIMATE: f32 = 10.0;
const SPACER: f32 = 400.0;

struct Remembered {
  doc: Doc,
  scroller: NodeId,
  target: NodeId,
  label: NodeId,
}

impl Remembered {
  fn new(containment: &str) -> Self {
    let mut doc = Doc::with_device(device(200.0, VIEWPORT_HEIGHT));
    doc.define_lynx_text("text");
    doc.add_css(&format!(
      "page {{ display: flex; width: 200px; height: 100vh;
                     align-items: flex-start; font-family: Ahem; }}
             .scroller {{ display: flex; flex-direction: column; overflow: hidden;
                          width: 200px; height: 100vh; align-items: flex-start; }}
             .spacer {{ display: flex; width: 200px; height: {SPACER}px;
                        flex-shrink: 0; }}
             .target {{ display: flex; width: 200px; flex-shrink: 0;
                        content-visibility: auto; {containment} }}
             .tall {{ font-size: {TALL}px; }}"
    ));
    assert_eq!(doc.dom.register_fonts(FontBlob::from_static(AHEM)), 1);
    let root = doc.root;
    let scroller = doc.el(root, "view.scroller");
    doc.el(scroller, "view.spacer");
    let target = doc.el(scroller, "view.target");
    let label = doc.el(target, "text.tall");
    let run = doc.dom.create_text_node("x");
    doc.dom.append_child(label, run);
    Self {
      doc,
      scroller,
      target,
      label,
    }
  }

  fn target_height(&self) -> f32 {
    rect(&self.doc.dom, self.target).3
  }

  fn scroll_range(&self) -> f32 {
    self
      .doc
      .dom
      .rounded_layout(self.scroller)
      .expect("node id is live")
      .content_size
      .height
  }

  fn skipping(&self) -> bool {
    self.doc.dom.text_block_size(self.label).is_none()
  }

  fn scroll_to(&mut self, offset: f32) -> f32 {
    self
      .doc
      .dom
      .scroll_to(self.scroller, Vector2D::new(0.0, offset))
      .y
  }
}

#[test]
fn a_revealed_box_is_remembered_and_re_used_the_next_time_it_skips() {
  let mut page =
    Remembered::new("contain-intrinsic-width: 200px; contain-intrinsic-height: auto 10px;");
  page.doc.dom.layout_with_relevance();
  assert!(
    page.skipping(),
    "the target starts well outside the encode window",
  );
  assert_eq!(
    page.target_height(),
    ESTIMATE,
    "with nothing remembered, `auto <length>` is the <length>",
  );
  assert_eq!(page.scroll_range(), SPACER + ESTIMATE);

  assert_eq!(page.scroll_to(1000.0), SPACER + ESTIMATE - VIEWPORT_HEIGHT);
  page.doc.dom.layout_with_relevance();
  assert!(!page.skipping(), "the scroll revealed it");
  assert_eq!(page.target_height(), TALL, "at its real content height");
  assert_eq!(page.scroll_range(), SPACER + TALL);

  assert_eq!(page.scroll_to(0.0), 0.0);
  page.doc.dom.layout_with_relevance();
  assert!(page.skipping(), "outside the window again");
  assert_eq!(
    page.target_height(),
    TALL,
    "the last remembered size, not the 10px estimate",
  );
  assert_eq!(
    page.scroll_range(),
    SPACER + TALL,
    "so the scroll range stays where the reveal put it",
  );
}

#[test]
fn content_visibility_auto_makes_a_plain_length_behave_as_auto() {
  let mut page = Remembered::new("contain-intrinsic-width: 200px; contain-intrinsic-height: 10px;");
  page.doc.dom.layout_with_relevance();
  assert!(page.skipping());
  assert_eq!(page.target_height(), ESTIMATE);

  assert_eq!(page.scroll_to(1000.0), SPACER + ESTIMATE - VIEWPORT_HEIGHT);
  page.doc.dom.layout_with_relevance();
  assert_eq!(page.target_height(), TALL);

  assert_eq!(page.scroll_to(0.0), 0.0);
  page.doc.dom.layout_with_relevance();
  assert!(page.skipping());
  assert_eq!(
    page.target_height(),
    TALL,
    "#8407: `10px` behaved as `auto 10px`, so the box remembered its size",
  );
}

fn flat_doc() -> Doc {
  let mut doc = Doc::with_device(device(200.0, 400.0));
  doc.define_lynx_text("text");
  doc.add_css(&format!(
    "page {{ display: flex; flex-direction: column; align-items: flex-start;
                 width: 200px; height: 400px; font-family: Ahem; }}
         .box {{ display: flex; width: 200px; flex-shrink: 0;
                 contain-intrinsic-width: 200px;
                 contain-intrinsic-height: auto {ESTIMATE}px; }}
         .tall {{ font-size: {TALL}px; }}"
  ));
  assert_eq!(doc.dom.register_fonts(FontBlob::from_static(AHEM)), 1);
  doc
}

fn tall_box(doc: &mut Doc, inline: &str) -> (NodeId, NodeId) {
  let root = doc.root;
  let boxed = doc.el(root, "view.box");
  if !inline.is_empty() {
    doc.set_inline(boxed, inline);
  }
  let label = doc.el(boxed, "text.tall");
  let run = doc.dom.create_text_node("x");
  doc.dom.append_child(label, run);
  (boxed, label)
}

fn height(doc: &Doc, id: NodeId) -> f32 {
  rect(&doc.dom, id).3
}

fn width(doc: &Doc, id: NodeId) -> f32 {
  rect(&doc.dom, id).2
}

#[test]
fn a_box_that_was_rendered_keeps_its_size_when_it_starts_skipping() {
  let mut doc = flat_doc();
  let (rendered, rendered_label) = tall_box(&mut doc, "");
  let (never, never_label) = tall_box(&mut doc, "content-visibility: hidden");

  doc.dom.layout_with_relevance();
  assert_eq!(height(&doc, rendered), TALL, "laid out from its contents");
  assert!(doc.dom.text_block_size(rendered_label).is_some());
  assert_eq!(
    height(&doc, never),
    ESTIMATE,
    "a box that never rendered has nothing to remember",
  );
  assert!(doc.dom.text_block_size(never_label).is_none());

  doc.set_inline(rendered, "content-visibility: hidden");
  doc.dom.layout_with_relevance();
  assert!(
    doc.dom.text_block_size(rendered_label).is_none(),
    "it skips its contents now",
  );
  assert_eq!(
    height(&doc, rendered),
    TALL,
    "at the size it last rendered at, not at its 10px estimate",
  );
  assert_eq!(
    height(&doc, never),
    ESTIMATE,
    "while the box beside it still has nothing remembered",
  );
}

#[test]
fn auto_none_lays_out_as_if_empty_until_something_is_remembered() {
  let mut doc = flat_doc();
  let (empty, _) = tall_box(
    &mut doc,
    "contain-intrinsic-height: auto none; content-visibility: hidden",
  );
  let (measured, _) = tall_box(&mut doc, "contain-intrinsic-height: auto none");

  doc.dom.layout_with_relevance();
  assert_eq!(
    height(&doc, empty),
    0.0,
    "`auto none` with nothing remembered is no explicit size at all",
  );
  assert_eq!(height(&doc, measured), TALL);

  doc.set_inline(
    measured,
    "contain-intrinsic-height: auto none; content-visibility: hidden",
  );
  doc.dom.layout_with_relevance();
  assert_eq!(
    height(&doc, measured),
    TALL,
    "and the remembered size once there is one",
  );
  assert_eq!(height(&doc, empty), 0.0, "the other still has none");
}

#[test]
fn a_size_contained_box_that_is_not_skipping_uses_the_length() {
  let mut doc = flat_doc();
  let (boxed, label) = tall_box(&mut doc, "");
  doc.dom.layout_with_relevance();
  assert_eq!(
    height(&doc, boxed),
    TALL,
    "recorded while it had no size containment",
  );

  doc.set_inline(boxed, "contain: size");
  doc.dom.layout_with_relevance();
  assert!(
    doc.dom.text_block_size(label).is_some(),
    "`contain: size` still lays its contents out; it just does not size from them",
  );
  assert_eq!(
    height(&doc, boxed),
    ESTIMATE,
    "and it is not skipping, so the <length> stands",
  );

  doc.set_inline(boxed, "contain: size; content-visibility: hidden");
  doc.dom.layout_with_relevance();
  assert_eq!(
    height(&doc, boxed),
    TALL,
    "the measurement from before size containment, not the estimate",
  );
}

#[test]
fn inline_size_containment_only_stops_the_width_from_being_recorded() {
  let mut doc = flat_doc();
  let content_sized = "width: auto; contain-intrinsic-width: auto 10px;";
  let (boxed, _) = tall_box(&mut doc, content_sized);
  doc.dom.layout_with_relevance();
  assert_eq!(
    (width(&doc, boxed), height(&doc, boxed)),
    (TALL, TALL),
    "both axes come from the one Ahem glyph, and both are recorded",
  );

  doc.set_inline(boxed, &format!("{content_sized} contain: inline-size"));
  doc.dom.layout_with_relevance();
  assert_eq!(
    (width(&doc, boxed), height(&doc, boxed)),
    (ESTIMATE, TALL),
    "the width is the estimate; the height is still the contents'",
  );

  doc.set_inline(
    boxed,
    &format!("{content_sized} contain: inline-size; content-visibility: hidden"),
  );
  doc.dom.layout_with_relevance();
  assert_eq!(
    (width(&doc, boxed), height(&doc, boxed)),
    (TALL, TALL),
    "and the run above recorded neither the estimate over the width it \
         had measured, nor anything but the contents for the height",
  );
}

#[test]
fn removing_the_auto_keyword_removes_the_remembered_size() {
  let mut doc = flat_doc();
  let (dropped, _) = tall_box(&mut doc, "");
  let (kept, _) = tall_box(&mut doc, "");
  doc.dom.layout_with_relevance();
  assert_eq!(height(&doc, dropped), TALL);
  assert_eq!(height(&doc, kept), TALL);

  doc.set_inline(dropped, "contain-intrinsic-height: 10px");
  doc.dom.layout_with_relevance();
  assert_eq!(
    height(&doc, dropped),
    TALL,
    "still rendered, so still sized by its contents",
  );

  doc.set_inline(
    dropped,
    "contain-intrinsic-height: auto 10px; content-visibility: hidden",
  );
  doc.set_inline(kept, "content-visibility: hidden");
  doc.dom.layout_with_relevance();
  assert_eq!(
    height(&doc, dropped),
    ESTIMATE,
    "re-adding auto starts from the <length> again",
  );
  assert_eq!(
    height(&doc, kept),
    TALL,
    "while the box that never lost auto still has what it remembered",
  );
}

#[test]
fn a_freed_node_takes_its_remembered_size_with_it() {
  let mut doc = flat_doc();
  let root = doc.root;
  let recorder = doc.el(root, "view.box");
  doc.set_inline(recorder, "height: 50px");
  doc.dom.layout_with_relevance();
  assert_eq!(height(&doc, recorder), TALL, "its recorded inner height");

  doc.dom.remove_element(recorder);
  doc.dom.drop_subtree(recorder);

  let recycled = doc.el(root, "view.box");
  doc.set_inline(recycled, "content-visibility: hidden");
  doc.dom.layout_with_relevance();
  assert_eq!(
    height(&doc, recycled),
    ESTIMATE,
    "a recycled slot remembers nothing",
  );
}

#[test]
fn a_box_that_loses_the_auto_keyword_while_it_skips_forgets_too() {
  let mut doc = flat_doc();
  let (boxed, _) = tall_box(&mut doc, "");
  doc.dom.layout_with_relevance();
  assert_eq!(height(&doc, boxed), TALL);

  doc.set_inline(boxed, "content-visibility: hidden");
  doc.dom.layout_with_relevance();
  assert_eq!(height(&doc, boxed), TALL, "skipping at what it remembered");

  doc.set_inline(
    boxed,
    "content-visibility: hidden; contain-intrinsic-height: 10px",
  );
  doc.dom.layout_with_relevance();
  assert_eq!(
    height(&doc, boxed),
    ESTIMATE,
    "no auto keyword, so the length"
  );

  doc.set_inline(
    boxed,
    "content-visibility: hidden; contain-intrinsic-height: auto 10px",
  );
  doc.dom.layout_with_relevance();
  assert_eq!(
    height(&doc, boxed),
    ESTIMATE,
    "and the earlier removal means re-adding auto starts from the length",
  );
}

#[test]
fn a_top_layer_auto_box_is_relevant_wherever_it_is() {
  let mut doc = Doc::with_device(device(200.0, VIEWPORT_HEIGHT));
  doc.define_lynx_text("text");
  doc.add_css(
    "page { display: flex; width: 200px; height: 100px; font-family: Ahem; }
         dialog { display: flex; position: absolute; left: 5000px; top: 0;
                  width: 100px; content-visibility: auto;
                  contain-intrinsic-size: 100px 20px; }
         .label { font-size: 20px; }",
  );
  assert_eq!(doc.dom.register_fonts(FontBlob::from_static(AHEM)), 1);
  let root = doc.root;
  let dialog = doc.el(root, "dialog");
  let label = doc.el(dialog, "text.label");
  let run = doc.dom.create_text_node("x");
  doc.dom.append_child(label, run);

  doc.dom.layout_with_relevance();
  assert!(
    doc.dom.text_block_size(label).is_none(),
    "5000px right of a 200px viewport"
  );

  doc.dom.add_to_top_layer(dialog, true);
  doc.dom.layout_with_relevance();
  assert_eq!(
    doc
      .dom
      .bounding_client_rect(dialog)
      .map(|rect| rect.origin.x),
    Some(5000.0),
    "still off screen"
  );
  assert!(
    doc.dom.text_block_size(label).is_some(),
    "relevant because it is in the top layer"
  );

  doc.dom.remove_from_top_layer(dialog);
  doc.dom.layout_with_relevance();
  assert!(doc.dom.text_block_size(label).is_none(), "skips again");
}

#[test]
fn a_focused_descendant_keeps_an_offscreen_auto_box_relevant() {
  let mut doc = Doc::with_device(device(200.0, VIEWPORT_HEIGHT));
  doc.define_lynx_text("text");
  doc.add_css(
    "page { display: flex; width: 200px; height: 100px; font-family: Ahem; }
         .card { display: flex; position: absolute; left: 5000px; top: 0;
                 width: 100px; content-visibility: auto;
                 contain-intrinsic-size: 100px 20px; }
         .editor { font-size: 20px; }",
  );
  assert_eq!(doc.dom.register_fonts(FontBlob::from_static(AHEM)), 1);
  let root = doc.root;
  let card = doc.el(root, "view.card");
  let editor = doc.el(card, "view.editor");
  doc
    .dom
    .set_attribute(editor, "contenteditable", "plaintext-only");
  let label = doc.el(card, "text.editor");
  let run = doc.dom.create_text_node("x");
  doc.dom.append_child(label, run);

  doc.dom.layout_with_relevance();
  assert!(
    doc.dom.text_block_size(label).is_none(),
    "5000px right of a 200px viewport"
  );

  assert!(doc.dom.focus(editor));
  doc.dom.layout_with_relevance();
  assert!(
    doc.dom.text_block_size(label).is_some(),
    "focused descendant keeps the offscreen box relevant per css-contain-2 §4.1"
  );

  assert!(doc.dom.blur());
  doc.dom.layout_with_relevance();
  assert!(
    doc.dom.text_block_size(label).is_none(),
    "skips again after blur"
  );
}

#[test]
fn skipped_and_hidden_paragraphs_return_none_from_text_queries_without_panicking() {
  let mut page =
    Remembered::new("contain-intrinsic-width: 200px; contain-intrinsic-height: auto 10px;");
  page.doc.dom.layout_with_relevance();
  assert_eq!(page.doc.dom.text_lines(page.label), None);
  assert_eq!(page.doc.dom.paragraph_of(page.label), None);
  assert_eq!(page.doc.dom.text_range_boxes(page.label, 0, 1), None);

  assert_eq!(page.scroll_to(1000.0), SPACER + ESTIMATE - VIEWPORT_HEIGHT);
  page.doc.dom.layout_with_relevance();
  assert!(page.doc.dom.text_lines(page.label).is_some());
  assert_eq!(page.doc.dom.paragraph_of(page.label), Some(page.label));
  assert!(page.doc.dom.text_range_boxes(page.label, 0, 1).is_some());

  assert_eq!(page.scroll_to(0.0), 0.0);
  page.doc.dom.layout_with_relevance();
  assert_eq!(page.doc.dom.text_lines(page.label), None);
  assert_eq!(page.doc.dom.paragraph_of(page.label), None);
  assert_eq!(page.doc.dom.text_range_boxes(page.label, 0, 1), None);
  assert_eq!(page.target_height(), TALL);
}

#[test]
fn asking_what_a_change_could_have_moved_answers_as_asking_every_row() {
  let build = || {
    Page::new(
      ".row { contain-intrinsic-size: 200px 60px; }
             .tall { height: 90px; }
             .stuck { position: sticky; top: 0; }",
    )
  };
  let (mut whole, mut kept) = (build(), build());
  let settle = |whole: &mut Page, kept: &mut Page, step: &str| {
    loop {
      whole.doc.dom.layout_state_mut().output.relevance_reads = None;
      if !whole.doc.dom.layout_with_relevance() {
        break;
      }
    }
    while kept.doc.dom.layout_with_relevance() {}
    assert_eq!(kept.laid_out_rows(), whole.laid_out_rows(), "{step}");
    let sorted = |page: &mut Page| {
      let mut changes = page.changes();
      changes.sort_unstable();
      changes
    };
    assert_eq!(sorted(kept), sorted(whole), "{step}");
    for row in 0..ROWS {
      assert_eq!(kept.row_rect(row), whole.row_rect(row), "{step} {row}");
    }
  };
  settle(&mut whole, &mut kept, "first");
  for offset in [150.0, 400.0, 0.0] {
    assert_eq!(whole.scroll_to(offset), kept.scroll_to(offset));
    settle(&mut whole, &mut kept, "scrolled");
  }
  for page in [&mut whole, &mut kept] {
    let row = page.rows[0];
    page.doc.add_class(row, "tall");
  }
  settle(&mut whole, &mut kept, "a row grew");
  for page in [&mut whole, &mut kept] {
    let row = page.rows[0];
    page.doc.add_class(row, "stuck");
    page.scroll_to(1000.0);
  }
  settle(&mut whole, &mut kept, "a row sticks");
  assert!(kept.laid_out_rows().contains(&0));
  for page in [&mut whole, &mut kept] {
    let scroller = page.scroller;
    page
      .doc
      .set_inline(scroller, "transform: translateY(900px)");
  }
  settle(&mut whole, &mut kept, "moved off the page");
  for page in [&mut whole, &mut kept] {
    let scroller = page.scroller;
    page.doc.set_inline(scroller, "height: 30px");
  }
  settle(&mut whole, &mut kept, "a smaller scrollport");
}

#[test]
fn a_box_under_a_wrapper_is_laid_out_each_time_it_is_revealed() {
  let mut page = Page::new(".wrapper { display: contents; }");
  let row = page.rows[0];
  let outer = page.doc.el(row, "view.wrapper");
  let inner = page.doc.el(outer, "view.wrapper");
  page.doc.dom.append_child(inner, page.labels[0]);
  page.doc.dom.layout_with_relevance();
  let shown = page.label_rect(0);
  assert_eq!(shown.3, ROW_HEIGHT);
  for _ in 0..2 {
    page.scroll_to(300.0);
    page.doc.dom.layout_with_relevance();
    assert_eq!(page.label_rect(0), (0.0, 0.0, 0.0, 0.0));
    page.scroll_to(0.0);
    page.doc.dom.layout_with_relevance();
    assert_eq!(page.label_rect(0), shown);
  }
}

#[test]
fn an_undisplayed_element_that_becomes_a_wrapper_shows_its_children() {
  let mut page = Page::new("");
  let row = page.rows[0];
  let wrapper = page.doc.el(row, "view");
  page.doc.dom.append_child(wrapper, page.labels[0]);
  page.doc.set_inline(wrapper, "display: none");
  page.doc.dom.layout_with_relevance();
  page.doc.set_inline(wrapper, "display: contents");
  page.doc.dom.layout_with_relevance();
  assert_eq!(page.label_rect(0).3, ROW_HEIGHT);
}

#[test]
fn a_scroller_in_skipped_contents_keeps_its_offset() {
  let mut page = Page::new(".inner { overflow: scroll; } .tall { height: 90px; flex-shrink: 0; }");
  let inner = page.doc.el(page.rows[0], "view.scroller.inner");
  page.doc.el(inner, "view.tall");
  page.doc.set_inline(inner, "height: 20px");
  page.doc.dom.layout_with_relevance();
  page.doc.dom.scroll_to(inner, Vector2D::new(0.0, 30.0));
  page.scroll_to(300.0);
  page.doc.dom.layout_with_relevance();
  page.scroll_to(0.0);
  page.doc.dom.layout_with_relevance();
  assert_eq!(page.doc.dom.scroll_offset(inner), Vector2D::new(0.0, 30.0));
}

#[test]
fn a_box_put_into_skipped_contents_is_no_box_after_the_next_layout() {
  let mut page = Page::new(".far { height: 20px; }");
  let far = page.doc.el(page.rows[ROWS - 1], "view.far");
  page.doc.dom.layout_with_relevance();
  let moved = page.labels[0];
  assert!(page.doc.dom.has_layout_box(moved));
  page.doc.dom.append_child(far, moved);
  let added = page.doc.el(far, "view.far");
  page.doc.dom.layout();
  assert!(!page.doc.dom.has_layout_box(moved));
  assert!(!page.doc.dom.has_layout_box(added));
  page.scroll_to(300.0);
  page.doc.dom.layout_with_relevance();
  assert!(page.doc.dom.has_layout_box(moved));
  assert!(page.doc.dom.has_layout_box(added));
}

fn shown_rect(dom: &Document, id: NodeId) -> Option<(f32, f32, f32, f32)> {
  dom.has_layout_box(id).then(|| rect(dom, id))
}

#[test]
fn a_box_under_a_wrapper_comes_back_when_a_host_of_fixed_size_shows_its_contents() {
  let mut doc = flat_doc();
  doc.add_css(
    ".host { display: flex; width: 100px; height: 80px; }
         .wrapper { display: contents; }
         .inner { width: 40px; height: 20px; margin: 5px 0 0 7px; }
         .skip { content-visibility: hidden; }",
  );
  let root = doc.root;
  let host = doc.el(root, "view.host");
  let wrapper = doc.el(host, "view.wrapper");
  let inner = doc.el(wrapper, "view.inner");
  doc.dom.layout_with_relevance();
  let shown = Some((7.0, 5.0, 40.0, 20.0));
  assert_eq!(shown_rect(&doc.dom, inner), shown);
  for _ in 0..2 {
    doc.add_class(host, "skip");
    doc.dom.layout_with_relevance();
    assert_eq!(shown_rect(&doc.dom, inner), None);
    doc.remove_class(host, "skip");
    doc.dom.layout_with_relevance();
    assert_eq!(shown_rect(&doc.dom, inner), shown);
  }
}

#[test]
fn an_auto_box_shows_a_box_under_a_wrapper_in_its_first_render() {
  let mut doc = flat_doc();
  doc.add_css(
    ".row { display: flex; width: 200px; height: 80px; content-visibility: auto; }
         .wrapper { display: contents; }
         .inner { width: 40px; height: 20px; }",
  );
  let root = doc.root;
  let row = doc.el(root, "view.row");
  let wrapper = doc.el(row, "view.wrapper");
  let inner = doc.el(wrapper, "view.inner");
  doc.dom.layout_with_relevance();
  assert_eq!(shown_rect(&doc.dom, inner), Some((0.0, 0.0, 40.0, 20.0)));
}

#[test]
fn a_list_item_shows_a_box_under_a_wrapper_each_time_it_is_scrolled_back() {
  let mut doc = flat_doc();
  doc.add_css(
    ".list { display: linear; width: 200px; height: 100px; overflow-x: clip;
                 overflow-y: scroll; contain: layout; container-type: size; }
         .item { display: linear; content-visibility: auto; contain: layout paint;
                 flex: 0 0 auto; contain-intrinsic-size: none auto 70px; }
         .wrapper { display: contents; }
         .cell { width: 40px; height: 45px; }",
  );
  let root = doc.root;
  let list = doc.el(root, "view.list");
  let cells: Vec<NodeId> = (0..30)
    .map(|_| {
      let item = doc.el(list, "view.item");
      let wrapper = doc.el(item, "view.wrapper");
      doc.el(wrapper, "view.cell")
    })
    .collect();
  let shown = Some((0.0, 0.0, 40.0, 45.0));
  doc.dom.layout_with_relevance();
  doc.dom.layout_with_relevance();
  assert_eq!(shown_rect(&doc.dom, cells[0]), shown);
  for _ in 0..2 {
    doc.dom.scroll_to(list, Vector2D::new(0.0, 1000.0));
    doc.dom.layout_with_relevance();
    assert_eq!(shown_rect(&doc.dom, cells[0]), None);
    doc.dom.scroll_to(list, Vector2D::zero());
    doc.dom.layout_with_relevance();
    assert_eq!(shown_rect(&doc.dom, cells[0]), shown);
  }
}
