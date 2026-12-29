// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Behavior tests for scrolling: which boxes a scroll offset moves, what
//! escapes it, and what a scrolling area is made of.

#![allow(clippy::float_cmp)]

use euclid::default::{Point2D, Size2D, Vector2D};

use crate::scroll::ScrollBehavior;
use crate::test_common::Doc;
use crate::tree::document::NodeId;

struct Harness {
  doc: Doc,
}

impl Harness {
  fn new(css: &str) -> Self {
    Self {
      doc: Doc::with_css(css),
    }
  }

  fn el(&mut self, parent: NodeId, spec: &str) -> NodeId {
    self.doc.el(parent, spec)
  }

  fn root(&self) -> NodeId {
    self.doc.root
  }

  fn origin(&mut self, id: NodeId) -> Point2D<f32> {
    self.doc.dom.layout();
    let rect = self.doc.dom.bounding_client_rect(id);
    rect.expect("a laid-out box").origin
  }

  fn scroll_to(&mut self, id: NodeId, x: f32, y: f32) {
    self.doc.dom.layout();
    self.doc.dom.scroll_to(id, Vector2D::new(x, y));
  }
}

const SCROLLER: &str = "page { display: flex; width: 800px; height: 600px; }
     .scroller { display: flex; flex-direction: column; overflow: scroll;
                 width: 100px; height: 100px; }
     .row { flex-shrink: 0; width: 100px; height: 100px; }";

#[test]
fn scrolling_moves_contents_and_leaves_the_scroller_itself_alone() {
  let mut h = Harness::new(SCROLLER);
  let root = h.root();
  let scroller = h.el(root, "view.scroller");
  let rows: Vec<NodeId> = (0..4).map(|_| h.el(scroller, "view.row")).collect();

  assert_eq!(h.origin(scroller), Point2D::new(0.0, 0.0));
  assert_eq!(h.origin(rows[2]), Point2D::new(0.0, 200.0));

  h.scroll_to(scroller, 0.0, 150.0);

  assert_eq!(
    h.origin(scroller),
    Point2D::new(0.0, 0.0),
    "the scroll container's own box does not move",
  );
  assert_eq!(h.origin(rows[2]), Point2D::new(0.0, 50.0));
}

#[test]
fn a_positioned_box_scrolls_only_with_its_own_containing_block() {
  let css = format!(
    "{SCROLLER}
         page {{ position: relative; }}
         .pinned {{ display: flex; position: absolute; left: 0; top: 40px;
                    width: 20px; height: 20px; }}
         .anchored {{ position: relative; }}"
  );

  let mut h = Harness::new(&css);
  let root = h.root();
  let scroller = h.el(root, "view.scroller");
  h.el(scroller, "view.row");
  h.el(scroller, "view.row");
  let pinned = h.el(scroller, "view.pinned");

  assert_eq!(h.origin(pinned), Point2D::new(0.0, 40.0));
  h.scroll_to(scroller, 0.0, 30.0);
  assert_eq!(
    h.origin(pinned),
    Point2D::new(0.0, 40.0),
    "an absolute box anchored above the scroller does not scroll with it",
  );

  let mut h = Harness::new(&css);
  let root = h.root();
  let scroller = h.el(root, "view.scroller.anchored");
  h.el(scroller, "view.row");
  h.el(scroller, "view.row");
  let owned = h.el(scroller, "view.pinned");

  assert_eq!(h.origin(owned), Point2D::new(0.0, 40.0));
  h.scroll_to(scroller, 0.0, 30.0);
  assert_eq!(
    h.origin(owned),
    Point2D::new(0.0, 10.0),
    "once the scroller is the containing block, its absolute child scrolls",
  );
}

#[test]
fn a_fixed_box_never_scrolls_with_an_ancestor_scroller() {
  let mut h = Harness::new(&format!(
    "{SCROLLER}
         .fixed {{ display: flex; position: fixed; left: 10px; top: 60px;
                   width: 20px; height: 20px; }}"
  ));
  let root = h.root();
  let scroller = h.el(root, "view.scroller");
  h.el(scroller, "view.row");
  let fixed = h.el(scroller, "view.fixed");

  assert_eq!(h.origin(fixed), Point2D::new(10.0, 60.0));
  h.scroll_to(scroller, 0.0, 40.0);
  assert_eq!(h.origin(fixed), Point2D::new(10.0, 60.0));
}

#[test]
fn nested_scrollers_compose_their_offsets() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; }
         .outer { display: flex; flex-direction: column; overflow: scroll;
                  width: 200px; height: 200px; }
         .inner { display: flex; flex-direction: column; overflow: scroll;
                  flex-shrink: 0; width: 100px; height: 100px; }
         .row { flex-shrink: 0; width: 100px; height: 300px; }",
  );
  let root = h.root();
  let outer = h.el(root, "view.outer");
  let inner = h.el(outer, "view.inner");
  let row = h.el(inner, "view.row");
  h.el(outer, "view.row");

  h.scroll_to(outer, 0.0, 25.0);
  h.scroll_to(inner, 0.0, 70.0);

  assert_eq!(h.origin(inner), Point2D::new(0.0, -25.0));
  assert_eq!(h.origin(row), Point2D::new(0.0, -95.0));
}

#[test]
fn overflow_hidden_scrolls_by_a_program() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; }
         .clipper { display: flex; flex-direction: column; overflow: hidden;
                    width: 100px; height: 100px; }
         .row { flex-shrink: 0; width: 100px; height: 100px; }",
  );
  let root = h.root();
  let clipper = h.el(root, "view.clipper");
  let rows: Vec<NodeId> = (0..3).map(|_| h.el(clipper, "view.row")).collect();

  h.scroll_to(clipper, 0.0, 60.0);
  assert_eq!(h.origin(rows[1]), Point2D::new(0.0, 40.0));
}

#[test]
fn overflow_clip_is_not_a_scroll_container_at_all() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; }
         .clipper { display: flex; flex-direction: column; overflow: clip;
                    width: 100px; height: 100px; }
         .row { flex-shrink: 0; width: 100px; height: 100px; }",
  );
  let root = h.root();
  let clipper = h.el(root, "view.clipper");
  let rows: Vec<NodeId> = (0..3).map(|_| h.el(clipper, "view.row")).collect();
  h.doc.dom.layout();

  assert!(!h.doc.dom.is_scroll_container(clipper));
  assert_eq!(h.doc.dom.scroll_box(clipper), None);
  assert_eq!(
    h.doc.dom.scroll_to(clipper, Vector2D::new(0.0, 60.0)),
    Vector2D::zero(),
  );
  assert_eq!(h.origin(rows[1]), Point2D::new(0.0, 100.0));
}

#[test]
fn a_clip_box_does_not_leak_its_overflow_into_an_ancestor_scroller() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; }
         .scroller { display: flex; flex-direction: column; overflow: scroll;
                     width: 100px; height: 100px; }
         .clipper { display: flex; flex-direction: column; overflow: clip;
                    flex-shrink: 0; width: 100px; height: 100px; }
         .row { flex-shrink: 0; width: 100px; height: 300px; }",
  );
  let root = h.root();
  let scroller = h.el(root, "view.scroller");
  let clipper = h.el(scroller, "view.clipper");
  h.el(clipper, "view.row");
  h.doc.dom.layout();

  let scroll_box = h.doc.dom.scroll_box(scroller).expect("scroller scrolls");
  assert_eq!(scroll_box.max_offset(), Vector2D::zero());
}

const BORDERED_SCROLLER: &str = "page { display: flex; width: 800px; height: 600px; }
     .scroller { display: flex; flex-direction: column; overflow-y: scroll;
                 box-sizing: border-box; width: 100px; height: 100px;
                 border: 10px solid black; padding: 5px; }
     .row { flex-shrink: 0; width: 70px; }
     .fit { height: 75px; }
     .over { height: 78px; }";

#[test]
fn an_empty_bordered_scroller_has_a_scrolling_area_the_size_of_its_scrollport() {
  let mut h = Harness::new(BORDERED_SCROLLER);
  let root = h.root();
  let scroller = h.el(root, "view.scroller");
  h.doc.dom.layout();

  let scroll_box = h.doc.dom.scroll_box(scroller).expect("scroller scrolls");
  assert_eq!(scroll_box.scrollport, Size2D::new(80.0, 80.0));
  assert_eq!(scroll_box.scroll_size, Size2D::new(80.0, 80.0));
  assert_eq!(scroll_box.max_offset(), Vector2D::zero());
  assert_eq!(
    h.doc
      .dom
      .scroll_to_with(scroller, Vector2D::new(0.0, 40.0), ScrollBehavior::Instant),
    Vector2D::zero(),
    "a request past the range clamps to the top, not to the far border's width",
  );
  assert_eq!(h.doc.dom.scroll_offset(scroller), Vector2D::zero());
}

#[test]
fn a_child_ending_at_the_padding_edge_adds_no_scroll_range() {
  let mut h = Harness::new(BORDERED_SCROLLER);
  let root = h.root();
  let fitted = h.el(root, "view.scroller");
  h.el(fitted, "view.row.fit");
  let overflowing = h.el(root, "view.scroller");
  h.el(overflowing, "view.row.over");
  h.doc.dom.layout();

  let scroll_box = h.doc.dom.scroll_box(fitted).expect("scroller scrolls");
  assert_eq!(scroll_box.scroll_size, Size2D::new(80.0, 80.0));
  assert_eq!(scroll_box.max_offset(), Vector2D::zero());
  assert_eq!(
    h.doc
      .dom
      .scroll_to_with(fitted, Vector2D::new(0.0, 40.0), ScrollBehavior::Instant),
    Vector2D::zero(),
  );

  let scroll_box = h.doc.dom.scroll_box(overflowing).expect("scroller scrolls");
  assert_eq!(scroll_box.scroll_size, Size2D::new(80.0, 83.0));
  assert_eq!(scroll_box.max_offset(), Vector2D::new(0.0, 3.0));
  assert_eq!(
    h.doc.dom.scroll_to_with(
      overflowing,
      Vector2D::new(0.0, 40.0),
      ScrollBehavior::Instant
    ),
    Vector2D::new(0.0, 3.0),
  );
}
