// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! css-scroll-anchoring-1 through `Document::layout_with_relevance`: a layout change above
//! what a scroll container shows moves its offset by as much, so the shown
//! content stays where it was.

#![allow(clippy::float_cmp, clippy::cast_precision_loss)]

use euclid::default::Vector2D;

use crate::test_common::{Doc, device};
use crate::tree::document::NodeId;

struct Page {
  doc: Doc,
  scroller: NodeId,
  rows: Vec<NodeId>,
}

fn page(extra: &str) -> Page {
  let mut doc = Doc::with_device(device(200.0, 100.0));
  doc.add_css(&format!(
    "page {{ display: flex; width: 200px; height: 100vh; align-items: flex-start; }}
         .scroller {{ display: flex; flex-direction: column; overflow: scroll;
                      width: 200px; height: 100px; }}
         .row {{ display: flex; flex-shrink: 0; width: 200px; height: 20px; }}
         {extra}"
  ));
  let root = doc.root;
  let scroller = doc.el(root, "view.scroller");
  let rows = (0..30).map(|_| doc.el(scroller, "view.row")).collect();
  let mut page = Page {
    doc,
    scroller,
    rows,
  };
  page.update();
  page
}

impl Page {
  fn update(&mut self) {
    self.doc.dom.layout_with_relevance();
  }

  fn scroll(&mut self, y: f32) {
    self.doc.dom.scroll_to(self.scroller, Vector2D::new(0.0, y));
    self.update();
  }

  fn offset(&self) -> f32 {
    self.doc.dom.scroll_offset(self.scroller).y
  }

  fn on_screen(&self, index: usize) -> f32 {
    let layout = self.doc.dom.rounded_layout(self.rows[index]).unwrap();
    layout.location.y - self.offset()
  }

  fn grow(&mut self, index: usize, height: f32) {
    self
      .doc
      .set_inline(self.rows[index], &format!("height: {height}px"));
    self.update();
  }
}

#[test]
fn a_row_growing_above_the_shown_ones_moves_the_offset_with_them() {
  let mut page = page("");
  page.scroll(105.0);
  assert_eq!(page.on_screen(5), -5.0);

  page.grow(0, 50.0);
  assert_eq!(
    page.offset(),
    135.0,
    "the offset moved by the 30px row 0 grew"
  );
  assert_eq!(page.on_screen(5), -5.0, "the anchor row stays where it was");
  assert_eq!(
    page.doc.dom.scroll_anchor_shift(page.scroller),
    Vector2D::new(0.0, 30.0)
  );

  page.grow(0, 10.0);
  assert_eq!(page.offset(), 95.0);
  assert_eq!(page.on_screen(5), -5.0);
  assert_eq!(
    page.doc.dom.scroll_anchor_shift(page.scroller),
    Vector2D::new(0.0, -10.0)
  );
}

#[test]
fn a_smooth_scroll_moves_with_the_adjustment() {
  let mut page = page("");
  page.scroll(105.0);
  let to = Vector2D::new(0.0, 300.0);
  let smooth = crate::scroll::ScrollBehavior::Smooth;
  page.doc.dom.scroll_to_with(page.scroller, to, smooth);
  page.grow(0, 50.0);
  assert_eq!(page.offset(), 135.0);
  assert_eq!(
    page.doc.dom.requested_scroll(page.scroller),
    Some((Vector2D::new(0.0, 330.0), smooth))
  );
}

#[test]
fn a_container_at_its_block_start_is_not_anchored() {
  let mut page = page("");
  page.grow(0, 50.0);
  assert_eq!(page.offset(), 0.0, "§2.1: no anchor at offset 0");
  assert_eq!(
    page.doc.dom.scroll_anchor_shift(page.scroller),
    Vector2D::zero()
  );
}

#[test]
fn overflow_anchor_none_opts_the_container_out() {
  let mut page = page(".scroller { overflow-anchor: none; }");
  page.scroll(105.0);
  page.grow(0, 50.0);
  assert_eq!(page.offset(), 105.0);
}

#[test]
fn overflow_anchor_none_on_a_row_passes_the_anchor_to_the_next() {
  let mut page = page(".skip { overflow-anchor: none; }");
  page.doc.dom.add_class(page.rows[5], "skip");
  page.update();
  page.scroll(105.0);
  page.grow(5, 50.0);
  assert_eq!(
    page.offset(),
    135.0,
    "row 6 is the anchor, and row 5 growing pushed it 30px down: the offset follows it",
  );
  assert_eq!(page.on_screen(6), 15.0);
}

#[test]
fn a_style_change_on_the_anchor_suppresses_the_adjustment() {
  let mut page = page("");
  page.scroll(105.0);
  page.doc.set_inline(page.rows[5], "margin-top: 10px");
  page.update();
  assert_eq!(
    page.offset(),
    105.0,
    "§2.2.2: a margin change on the anchor clears it instead",
  );
}

#[test]
fn a_scroll_anchoring_did_not_make_selects_a_new_anchor() {
  let mut page = page("");
  page.scroll(105.0);
  page.grow(0, 50.0);
  assert_eq!(page.offset(), 135.0);

  page.scroll(300.0);
  let top = (0..30)
    .find(|&row| page.on_screen(row) + 20.0 > 0.0)
    .unwrap();
  let before = page.on_screen(top);
  page.grow(1, 40.0);
  assert_eq!(page.offset(), 320.0);
  assert_eq!(
    page.on_screen(top),
    before,
    "the anchor at the new offset holds"
  );
}

#[test]
fn rows_revealed_above_the_scrollport_do_not_move_what_it_shows() {
  let mut page = page(
    ".row { height: auto; flex-direction: column; content-visibility: auto;
                contain-intrinsic-size: none auto 100px; }
         .cell { height: 20px; }",
  );
  for &row in &page.rows.clone() {
    page.doc.el(row, "view.cell");
  }
  let settle = |page: &mut Page| while page.doc.dom.layout_with_relevance() {};
  settle(&mut page);
  let y = page
    .doc
    .dom
    .rounded_layout(page.rows[20])
    .unwrap()
    .location
    .y
    + 20.0;
  page.scroll(y);
  settle(&mut page);
  let shown: Vec<f32> = (0..30)
    .filter(|&row| {
      let top = page.on_screen(row);
      let height = page
        .doc
        .dom
        .rounded_layout(page.rows[row])
        .unwrap()
        .size
        .height;
      top + height > 0.0 && top < 100.0
    })
    .map(|row| {
      page
        .doc
        .dom
        .rounded_layout(page.rows[row])
        .unwrap()
        .size
        .height
    })
    .collect();
  assert!(
    shown.iter().all(|&height| height == 20.0),
    "every row in the scrollport is revealed: {shown:?}",
  );
  assert!(
    page.on_screen(20) <= 0.0 && page.on_screen(20) + 20.0 >= 0.0,
    "row 20, the anchor the scroll landed in, stays at the scrollport's top \
         (its bottom no higher than the top edge): {}",
    page.on_screen(20),
  );
}

#[test]
fn a_skipping_box_is_no_anchor_so_building_at_revealed_placeholders_settles() {
  let mut page = page(
    ".row { height: auto; flex-direction: column; content-visibility: auto;
                contain-intrinsic-size: none auto 100px; }
         .cell { height: 20px; }",
  );
  let mut placeholders: Vec<bool> = vec![true; page.rows.len()];
  let build = |page: &mut Page, placeholders: &mut Vec<bool>| {
    let revealed: Vec<NodeId> = page
      .doc
      .dom
      .take_content_visibility_changes()
      .into_iter()
      .filter(|change| !change.skipped)
      .map(|change| change.node)
      .collect();
    let mut built = 0;
    for node in revealed {
      let Some(index) = page.rows.iter().position(|&row| row == node) else {
        continue;
      };
      if !placeholders[index] {
        continue;
      }
      let cell = page.doc.el(page.scroller, "view.row");
      page.doc.el(cell, "view.cell");
      page.doc.dom.insert_before(page.scroller, cell, Some(node));
      page.doc.dom.remove_element(node);
      page.rows[index] = cell;
      placeholders[index] = false;
      built += 1;
    }
    built
  };
  for _ in 0..8 {
    build(&mut page, &mut placeholders);
    page.update();
  }
  let y = page
    .doc
    .dom
    .rounded_layout(page.rows[20])
    .unwrap()
    .location
    .y;
  page.scroll(y);
  for _ in 0..16 {
    build(&mut page, &mut placeholders);
    page.update();
  }
  assert!(
    placeholders[29],
    "building stopped before the last row: {:?}",
    placeholders
      .iter()
      .map(|&p| u8::from(!p))
      .collect::<Vec<_>>(),
  );
  let shown: Vec<usize> = (0..30)
    .filter(|&row| {
      let top = page.on_screen(row);
      let height = page
        .doc
        .dom
        .rounded_layout(page.rows[row])
        .unwrap()
        .size
        .height;
      height > 0.0 && top + height > 0.0 && top < 100.0
    })
    .collect();
  assert!(
    !shown.is_empty() && shown.iter().all(|&row| !placeholders[row]),
    "the scrollport shows built rows only: {shown:?}",
  );
}

#[test]
fn a_container_in_skipped_contents_keeps_its_offset() {
  let mut page = page("");
  let root = page.doc.root;
  let holder = page.doc.el(root, "view");
  page.scroller = page.doc.el(holder, "view.scroller");
  for index in 0..30 {
    page.rows[index] = page.doc.el(page.scroller, "view.row");
  }
  page.update();
  page.scroll(105.0);
  for value in ["hidden", "visible", "hidden"] {
    page
      .doc
      .set_inline(holder, &format!("content-visibility: {value}"));
    page.update();
    page.doc.dom.layout();
    assert_eq!(
      page.doc.dom.scroll_anchor_shift(page.scroller),
      Vector2D::zero()
    );
  }
  page.doc.set_inline(holder, "content-visibility: visible");
  page.update();
  assert_eq!(page.offset(), 105.0);
}
