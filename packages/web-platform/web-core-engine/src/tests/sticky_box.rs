// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! `Document::sticky_box`: a sticky box as a host reads it that draws the page
//! with its own elements.

#![allow(clippy::float_cmp)]

use euclid::default::{Point2D, Rect, Size2D, Vector2D};

use crate::test_common::Doc;

const CSS: &str = "page { display: flex; width: 800px; height: 600px; }
    .scroller { display: flex; flex-direction: column; align-items: flex-start;
                overflow: scroll; width: 100px; height: 100px; }
    .spacer { flex-shrink: 0; width: 100px; height: 40px; }
    .sticky { flex-shrink: 0; position: sticky; top: 10px; width: 80px; height: 20px; }
    .tail { flex-shrink: 0; width: 100px; height: 500px; }
    .group { display: flex; flex-direction: column; align-items: flex-start;
             flex-shrink: 0; width: 100px; height: 160px; }";

fn rect(x: f32, y: f32, width: f32, height: f32) -> Rect<f32> {
  Rect::new(Point2D::new(x, y), Size2D::new(width, height))
}

#[test]
fn a_sticky_box_is_read_with_its_containing_block_and_insets() {
  let mut doc = Doc::with_css(&format!(
    "{CSS}
         .scroller {{ padding: 4px; border: 2px solid black; box-sizing: content-box; }}
         .sticky {{ left: 10%; }}"
  ));
  let scroller = doc.el(doc.root, "view.scroller");
  doc.el(scroller, "view.spacer");
  let sticky = doc.el(scroller, "view.sticky");
  doc.el(scroller, "view.tail");
  doc.dom.layout();
  let read = doc.dom.sticky_box(sticky).expect("sticky");
  assert_eq!(
    Some(read.rect),
    doc.dom.layout_box_rect(sticky, Some(scroller))
  );
  assert_eq!(read.rect, rect(4.0, 44.0, 80.0, 20.0));
  assert_eq!(
    (
      read.containing_block.origin,
      read.containing_block.size.width
    ),
    (Point2D::new(4.0, 4.0), 100.0),
    "the content box, in the padding box's coordinates"
  );
  assert!(
    read.containing_block.max_y() >= 560.0,
    "over the whole scrolled content: {:?}",
    read.containing_block
  );
  assert_eq!(
    (
      read.insets.top,
      read.insets.left,
      read.insets.right,
      read.insets.bottom
    ),
    (Some(10.0), Some(10.8), None, None),
    "used lengths against the scrollport, `auto` told apart"
  );
  doc.dom.scroll_to(scroller, Vector2D::new(0.0, 80.0));
  assert_eq!(doc.dom.sticky_box(sticky), Some(read), "no offset is in it");

  doc.dom.set_inline_style(sticky, "position: relative");
  doc.dom.layout();
  assert_eq!(doc.dom.sticky_box(sticky), None);
}

#[test]
fn a_sticky_box_is_held_by_its_parent_and_by_its_grid_area() {
  let mut doc = Doc::with_css(&format!(
    "{CSS} .contents {{ display: contents; }}
         .grid {{ display: grid; flex-shrink: 0; grid-template-rows: 50px 300px;
                  width: 100px; justify-items: start; align-items: start; }}
         .second {{ grid-row: 2; }}"
  ));
  let scroller = doc.el(doc.root, "view.scroller");
  doc.el(scroller, "view.spacer");
  let group = doc.el(scroller, "view.group");
  let contents = doc.el(group, "view.contents");
  let held = doc.el(contents, "view.sticky");
  let grid = doc.el(scroller, "view.grid");
  let placed = doc.el(grid, "view.sticky.second");
  doc.dom.layout();
  let read = doc.dom.sticky_box(held).expect("sticky");
  assert_eq!(doc.dom.layout_box_parent(held), Some(group));
  assert_eq!(read.rect, rect(0.0, 0.0, 80.0, 20.0));
  assert_eq!(read.containing_block, rect(0.0, 0.0, 100.0, 160.0));
  let read = doc.dom.sticky_box(placed).expect("sticky");
  assert_eq!(read.rect, rect(0.0, 50.0, 80.0, 20.0));
  assert_eq!(read.containing_block, rect(0.0, 50.0, 100.0, 300.0));
}
