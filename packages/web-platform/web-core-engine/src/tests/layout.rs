// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Behavior tests for the `layout` integration: the `layout_engine`
//! host protocol implemented over `Document` + stylo computed styles.

#![allow(clippy::float_cmp)]

use crate::layout_engine::text::FontBlob;
use stylo::queries::values::PrefersColorScheme;

use crate::layout::Layout;
use crate::test_common::{Doc, device_with};
use crate::tree::document::NodeId;

const AHEM: &[u8] = include_bytes!("../../tests/fixtures/Ahem.ttf");

struct Harness {
  doc: Doc,
}

#[derive(Debug, PartialEq)]
struct LayoutSnapshot {
  order: u32,
  geometry: [f32; 18],
}

impl LayoutSnapshot {
  fn of(layout: &Layout) -> Self {
    Self {
      order: layout.order,
      geometry: [
        layout.location.x,
        layout.location.y,
        layout.size.width,
        layout.size.height,
        layout.content_size.width,
        layout.content_size.height,
        layout.border.left,
        layout.border.right,
        layout.border.top,
        layout.border.bottom,
        layout.padding.left,
        layout.padding.right,
        layout.padding.top,
        layout.padding.bottom,
        layout.margin.left,
        layout.margin.right,
        layout.margin.top,
        layout.margin.bottom,
      ],
    }
  }
}

fn text_ink(
  dom: &crate::tree::document::Document,
  holder: crate::tree::document::NodeId,
) -> (f32, f32) {
  let size = dom
    .text_block_size(holder)
    .expect("holder establishes a block");
  (size.width, size.height)
}

fn dom_rect(dom: &crate::tree::document::Document, id: NodeId) -> (f32, f32, f32, f32) {
  let layout = dom.rounded_layout(id).expect("node id is live");
  (
    layout.location.x,
    layout.location.y,
    layout.size.width,
    layout.size.height,
  )
}

impl Harness {
  fn new(css: &str) -> Self {
    Self {
      doc: Doc::with_css(css),
    }
  }

  fn with_device(css: &str, device: crate::style::device::Device) -> Self {
    let mut doc = Doc::with_device(device);
    doc.add_css(css);
    Self { doc }
  }

  fn layout(&mut self) {
    self.doc.dom.layout();
  }

  fn layout_of(&self, id: NodeId) -> &Layout {
    self.doc.dom.rounded_layout(id).expect("node id is live")
  }

  fn layouts_of(&self, ids: &[NodeId]) -> Vec<LayoutSnapshot> {
    ids
      .iter()
      .map(|&id| LayoutSnapshot::of(self.layout_of(id)))
      .collect()
  }

  fn rect(&self, id: NodeId) -> (f32, f32, f32, f32) {
    let layout = self.layout_of(id);
    (
      layout.location.x,
      layout.location.y,
      layout.size.width,
      layout.size.height,
    )
  }

  fn force_full_layout_through_viewport_change(&mut self) {
    let viewport = self.doc.dom.viewport_size();
    self
      .doc
      .dom
      .set_viewport(viewport.width + 1.0, viewport.height);
    self.layout();
    self.doc.dom.set_viewport(viewport.width, viewport.height);
    self.layout();
  }
}

#[test]
fn flex_row_distributes_free_space_and_positions_children() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 50px; }
         .a { flex-grow: 1; }
         .b { flex-grow: 3; }",
  );
  let root = h.doc.root;
  let a = h.doc.el(root, ".a");
  let b = h.doc.el(root, ".b");
  h.layout();

  assert_eq!(h.rect(root), (0.0, 0.0, 200.0, 50.0));
  assert_eq!(h.rect(a), (0.0, 0.0, 50.0, 50.0));
  assert_eq!(h.rect(b), (50.0, 0.0, 150.0, 50.0));
}

#[test]
fn flex_gap_margin_padding_and_percentages_resolve() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 100px; gap: 10px; padding: 10px;
                box-sizing: border-box; }
         view { width: 25%; height: 50%; margin-left: 10px; }",
  );
  let root = h.doc.root;
  let a = h.doc.el(root, "view");
  let b = h.doc.el(root, "view");
  h.layout();

  assert_eq!(h.rect(root).2, 200.0);
  let (_, _, width, height) = h.rect(a);
  assert_eq!((width, height), (45.0, 40.0));
  assert_eq!(h.rect(a).0, 20.0);
  assert_eq!(h.rect(b).0, 85.0);
}

#[test]
fn content_box_sizing_is_the_default_and_padding_grows_the_border_box() {
  let mut h = Harness::new("page { display: flex; width: 200px; height: 100px; padding: 10px; }");
  h.layout();
  assert_eq!(h.rect(h.doc.root).2, 220.0);
}

#[test]
fn flex_order_reorders_layout_and_paint_indices() {
  let mut h = Harness::new(
    "page { display: flex; width: 100px; height: 10px; }
         view { width: 40px; }
         .late { order: 2; }
         .early { order: 1; }",
  );
  let root = h.doc.root;
  let late = h.doc.el(root, ".late");
  let early = h.doc.el(root, ".early");
  h.layout();

  assert_eq!(h.rect(early).0, 0.0);
  assert_eq!(h.rect(late).0, 40.0);
  assert_eq!(h.layout_of(early).order, 0);
  assert_eq!(h.layout_of(late).order, 1);
}

#[test]
fn rtl_direction_flips_the_flex_row_axis() {
  let mut h = Harness::new(
    "page { display: flex; width: 100px; height: 10px; direction: rtl; }
         view { width: 30px; }",
  );
  let root = h.doc.root;
  let first = h.doc.el(root, "view");
  h.layout();

  assert_eq!(h.rect(first).0, 70.0);
}

#[test]
fn calc_widths_resolve_during_layout() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 40px; }
         view { width: calc(50% - 10px); height: calc(10px + 25%); }",
  );
  let root = h.doc.root;
  let child = h.doc.el(root, "view");
  h.layout();

  let (_, _, width, height) = h.rect(child);
  assert_eq!(width, 90.0);
  assert_eq!(height, 20.0);
}

#[test]
fn min_max_clamps_and_aspect_ratio_apply() {
  let mut h = Harness::new(
    "page { display: flex; width: 400px; height: 300px; align-items: flex-start; }
         .clamped { width: 300px; max-width: 100px; min-height: 30px; }
         .ratio { width: 100px; aspect-ratio: 2; }",
  );
  let root = h.doc.root;
  let clamped = h.doc.el(root, ".clamped");
  let ratio = h.doc.el(root, ".ratio");
  h.layout();

  let (_, _, width, height) = h.rect(clamped);
  assert_eq!((width, height), (100.0, 30.0));
  let (_, _, width, height) = h.rect(ratio);
  assert_eq!((width, height), (100.0, 50.0));
}

#[test]
fn border_box_sizing_and_borders_reach_layout() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 100px; }
         view { box-sizing: border-box; width: 100px; height: 60px;
                padding: 10px; border: 5px solid black; }",
  );
  let root = h.doc.root;
  let child = h.doc.el(root, "view");
  h.layout();

  let layout = h.layout_of(child);
  assert_eq!(layout.size.width, 100.0);
  assert_eq!(layout.border.left, 5.0);
  assert_eq!(layout.padding.top, 10.0);
}

#[test]
fn linear_column_stacks_and_distributes_weights() {
  let mut h = Harness::new(
    "page { display: linear; width: 100px; height: 100px; }
         view { width: 40px; }
         .w1 { linear-weight: 1; }
         .w3 { linear-weight: 3; }",
  );
  let root = h.doc.root;
  let a = h.doc.el(root, ".w1");
  let b = h.doc.el(root, ".w3");
  h.layout();

  assert_eq!(h.rect(a), (0.0, 0.0, 40.0, 25.0));
  assert_eq!(h.rect(b), (0.0, 25.0, 40.0, 75.0));
}

#[test]
fn linear_row_direction_comes_from_linear_direction() {
  let mut h = Harness::new(
    "page { display: linear; linear-direction: row; width: 100px; height: 20px; }
         view { width: 30px; height: 10px; }",
  );
  let root = h.doc.root;
  let a = h.doc.el(root, "view");
  let b = h.doc.el(root, "view");
  h.layout();

  assert_eq!(h.rect(a).0, 0.0);
  assert_eq!(h.rect(b).0, 30.0);
  assert_eq!(h.rect(b).1, 0.0);
}

#[test]
fn relative_container_solves_id_constraints() {
  let mut h = Harness::new(
    "page { display: relative; width: 200px; height: 100px; }
         .a { relative-id: 1; width: 50px; height: 20px; }
         .right { width: 30px; height: 10px; relative-align-right: parent; }
         .below { width: 40px; height: 10px; relative-bottom-of: 1; relative-align-left: 1; }",
  );
  let root = h.doc.root;
  let a = h.doc.el(root, ".a");
  let right = h.doc.el(root, ".right");
  let below = h.doc.el(root, ".below");
  h.layout();

  assert_eq!(h.rect(a), (0.0, 0.0, 50.0, 20.0));
  assert_eq!(h.rect(right).0, 170.0);
  assert_eq!(h.rect(below), (0.0, 20.0, 40.0, 10.0));
}

#[test]
fn grid_places_items_into_fixed_tracks() {
  let mut h = Harness::new(
    "page { display: grid; width: 100px; height: 60px;
                grid-template-columns: 30px 70px; grid-template-rows: 20px 40px; }
         .spans { grid-column: span 2; }",
  );
  let root = h.doc.root;
  let a = h.doc.el(root, "view");
  let b = h.doc.el(root, "view");
  let spans = h.doc.el(root, ".spans");
  h.layout();

  assert_eq!(h.rect(a), (0.0, 0.0, 30.0, 20.0));
  assert_eq!(h.rect(b), (30.0, 0.0, 70.0, 20.0));
  assert_eq!(h.rect(spans), (0.0, 20.0, 100.0, 40.0));
}

#[test]
fn grid_fr_tracks_and_repeat_expand() {
  let mut h = Harness::new(
    "page { display: grid; width: 120px; height: 30px;
                grid-template-columns: repeat(2, 1fr) 40px; grid-template-rows: 30px; }",
  );
  let root = h.doc.root;
  let a = h.doc.el(root, "view");
  let b = h.doc.el(root, "view");
  let c = h.doc.el(root, "view");
  h.layout();

  assert_eq!(h.rect(a), (0.0, 0.0, 40.0, 30.0));
  assert_eq!(h.rect(b), (40.0, 0.0, 40.0, 30.0));
  assert_eq!(h.rect(c), (80.0, 0.0, 40.0, 30.0));
}

#[test]
fn display_none_zeroes_the_subtree_and_layout_recovers_after_invalidation() {
  let mut h = Harness::new(
    "page { display: flex; width: 100px; height: 40px; }
         view { flex-grow: 1; }",
  );
  let root = h.doc.root;
  let a = h.doc.el(root, "view");
  let b = h.doc.el(root, "view");
  let grandchild = h.doc.el(a, "view");
  h.layout();
  assert_eq!(h.rect(a).2, 50.0);

  h.doc.set_inline(a, "display: none");
  h.layout();

  assert_eq!(h.rect(a), (0.0, 0.0, 0.0, 0.0));
  assert_eq!(h.rect(grandchild), (0.0, 0.0, 0.0, 0.0));
  assert_eq!(h.rect(b).2, 100.0);

  h.doc.set_inline(a, "");
  h.layout();
  assert_eq!(h.rect(a).2, 50.0);
  assert_eq!(h.rect(b).2, 50.0);
}

#[test]
fn display_contents_lifts_children_into_the_containers_formatting_context() {
  let mut h = Harness::new(
    "page { display: flex; width: 300px; height: 40px; }
         view { flex-grow: 1; }
         .wrapper { display: contents; }",
  );
  let root = h.doc.root;
  let first = h.doc.el(root, "view");
  let wrapper = h.doc.el(root, ".wrapper");
  let lifted = h.doc.el(wrapper, "view");
  let nested_wrapper = h.doc.el(wrapper, ".wrapper");
  let nested = h.doc.el(nested_wrapper, "view");
  h.layout();

  assert_eq!(h.rect(first), (0.0, 0.0, 100.0, 40.0));
  assert_eq!(h.rect(lifted), (100.0, 0.0, 100.0, 40.0));
  assert_eq!(h.rect(nested), (200.0, 0.0, 100.0, 40.0));

  assert_eq!(h.rect(wrapper), (0.0, 0.0, 0.0, 0.0));
  assert_eq!(h.rect(nested_wrapper), (0.0, 0.0, 0.0, 0.0));
}

#[test]
fn display_contents_works_across_every_container_algorithm() {
  let mut h = Harness::new(
    "page { display: flex; width: 300px; height: 300px; }
         .wrapper { display: contents; }
         .grid { display: grid; grid-template-columns: 40px 60px; width: 100px; height: 20px; }
         .linear { display: linear; linear-direction: row; linear-weight-sum: 2;
                   width: 100px; height: 20px; }
         .weighted { linear-weight: 1; }
         .relative { display: relative; width: 100px; height: 20px; }
         .anchor { relative-id: 1; width: 30px; height: 20px; }
         .after { relative-right-of: 1; width: 20px; height: 20px; }",
  );
  let root = h.doc.root;

  let grid = h.doc.el(root, ".grid");
  let grid_wrapper = h.doc.el(grid, ".wrapper");
  let first_cell = h.doc.el(grid_wrapper, "view");
  let second_cell = h.doc.el(grid_wrapper, "view");

  let linear = h.doc.el(root, ".linear");
  let linear_wrapper = h.doc.el(linear, ".wrapper");
  let first_weighted = h.doc.el(linear_wrapper, ".weighted");
  let second_weighted = h.doc.el(linear_wrapper, ".weighted");

  let relative = h.doc.el(root, ".relative");
  let relative_wrapper = h.doc.el(relative, ".wrapper");
  let anchor = h.doc.el(relative_wrapper, ".anchor");
  let after = h.doc.el(relative_wrapper, ".after");

  h.layout();

  assert_eq!(h.rect(first_cell).0, 0.0);
  assert_eq!(h.rect(first_cell).2, 40.0);
  assert_eq!(h.rect(second_cell).0, 40.0);
  assert_eq!(h.rect(second_cell).2, 60.0);

  assert_eq!(h.rect(first_weighted).0, 0.0);
  assert_eq!(h.rect(first_weighted).2, 50.0);
  assert_eq!(h.rect(second_weighted).0, 50.0);

  assert_eq!(h.rect(anchor).0, 0.0);
  assert_eq!(h.rect(after).0, 30.0);
}

#[test]
fn display_contents_inherits_to_its_children_without_boxing_them() {
  let mut dom =
    crate::tree::document::Document::new(crate::test_common::device(800.0, 600.0), "page");
  crate::test_common::define_lynx_text(&mut dom, "page");
  dom.add_stylesheet(
    "page { width: 200px; height: 100px; font-family: Ahem; font-size: 16px; }
         .wrapper { display: contents; font-size: 8px; }",
    crate::style::engine::StylesheetOrigin::Author,
  );
  assert_eq!(dom.register_fonts(FontBlob::from_static(AHEM)), 1);
  let root = dom.document_element().id();
  let wrapper = dom.create_element("view");
  dom.add_class(wrapper, "wrapper");
  dom.append_child(root, wrapper);
  let text = dom.create_text_node("hello");
  dom.append_child(wrapper, text);
  dom.layout();

  let _ = text;
  assert_eq!(text_ink(&dom, root), (40.0, 16.0));
  assert_eq!(dom_rect(&dom, wrapper), (0.0, 0.0, 0.0, 0.0));
}

#[test]
fn display_contents_cannot_contain_position_or_paint_its_descendants() {
  let mut h = Harness::new(
    "page { display: flex; width: 300px; height: 100px; }
         .wrapper { display: contents; position: fixed; left: 90px; top: 80px;
                    transform: translateX(5px); contain: strict;
                    content-visibility: hidden; }
         .abs { position: absolute; left: 10px; top: 20px; width: 30px; height: 40px; }
         .plain { width: 30px; }",
  );
  let root = h.doc.root;
  let plain = h.doc.el(root, ".plain");
  let wrapper = h.doc.el(root, ".wrapper");
  let absolute = h.doc.el(wrapper, ".abs");
  h.layout();

  assert_eq!(h.rect(wrapper), (0.0, 0.0, 0.0, 0.0));
  assert_eq!(h.rect(absolute), (10.0, 20.0, 30.0, 40.0));
  assert_eq!(h.layout_of(plain).order, 0);
  assert_eq!(h.layout_of(absolute).order, 1);
}

#[test]
fn mutations_below_display_contents_relayout_the_box_parent() {
  for display in ["flex", "linear"] {
    let mut h = Harness::new(&format!(
      "page {{ display: {display}; linear-direction: row; width: 300px; height: 40px; }}
         .wrapper {{ display: contents; }}
         view {{ width: 20px; height: 10px; flex-shrink: 0; }}",
    ));
    let root = h.doc.root;
    let wrapper = h.doc.el(root, ".wrapper");
    let nested = h.doc.el(wrapper, ".wrapper");
    let child = h.doc.el(nested, "view");
    let sibling = h.doc.el(root, "view");
    h.layout();
    assert_eq!(h.rect(sibling).0, 20.0);

    h.doc.set_inline(child, "width: 80px");
    h.layout();
    assert_eq!(h.rect(child).2, 80.0);
    assert_eq!(h.rect(sibling).0, 80.0);

    h.doc.dom.remove_element(child);
    let replacement = h.doc.el(nested, "view");
    h.layout();
    assert_eq!(h.rect(replacement).2, 20.0);
    assert_eq!(h.rect(sibling).0, 20.0);

    h.doc.dom.remove_element(replacement);
    h.layout();
    assert_eq!(h.rect(sibling).0, 0.0);

    h.doc.dom.remove_element(wrapper);
    let new_wrapper = h.doc.el(root, ".wrapper");
    let child = h.doc.el(new_wrapper, "view");
    h.layout();
    assert_eq!(h.rect(child).2, 20.0);
  }
}

#[test]
fn display_contents_flip_relayouts_the_container_and_clears_the_stale_box() {
  let mut h = Harness::new(
    "page { display: flex; width: 300px; height: 40px; }
         view { flex-grow: 1; }
         .wrapper { display: flex; }",
  );
  let root = h.doc.root;
  let wrapper = h.doc.el(root, ".wrapper");
  let lifted = h.doc.el(wrapper, "view");
  let sibling = h.doc.el(root, "view");
  h.layout();
  assert_eq!(h.rect(wrapper).2, 150.0);
  assert_eq!(h.rect(lifted).2, 150.0);

  h.doc.set_inline(wrapper, "display: contents");
  h.layout();

  assert_eq!(h.rect(wrapper), (0.0, 0.0, 0.0, 0.0));
  assert_eq!(h.rect(lifted), (0.0, 0.0, 150.0, 40.0));
  assert_eq!(h.rect(sibling), (150.0, 0.0, 150.0, 40.0));

  h.doc.set_inline(wrapper, "");
  h.layout();
  assert_eq!(h.rect(wrapper).2, 150.0);
  assert_eq!(h.rect(lifted).2, 150.0);
}

#[test]
fn display_contents_root_blockifies_to_a_flex_container() {
  let layout = |display: &str, size: &str| {
    let mut h = Harness::new(&format!(
      "page {{ display: {display}; {size} align-items: flex-start; }}
             view {{ width: 20px; height: 10px; }}"
    ));
    let root = h.doc.root;
    let first = h.doc.el(root, "view");
    let second = h.doc.el(root, "view");
    h.layout();
    [h.rect(root), h.rect(first), h.rect(second)]
  };

  for size in ["", "width: 100vw; height: 100vh;"] {
    assert_eq!(layout("contents", size), layout("flex", size), "{size:?}");
  }
  assert_eq!(
    layout("contents", "width: 100vw; height: 100vh;"),
    [
      (0.0, 0.0, 800.0, 600.0),
      (0.0, 0.0, 20.0, 10.0),
      (20.0, 0.0, 20.0, 10.0),
    ]
  );
  assert_eq!(layout("contents", "")[0], (0.0, 0.0, 40.0, 10.0));
}

#[test]
fn absolute_child_resolves_against_its_positioned_parent() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 100px; }
         .parent { display: flex; position: relative; width: 100px; height: 80px;
                   border: 4px solid black; box-sizing: border-box; }
         .abs { position: absolute; left: 10px; bottom: 6px; width: 20px; height: 10px; }",
  );
  let root = h.doc.root;
  let parent = h.doc.el(root, ".parent");
  let abs = h.doc.el(parent, ".abs");
  h.layout();

  assert_eq!(h.rect(abs), (14.0, 60.0, 20.0, 10.0));
}

#[test]
fn absolute_child_with_auto_insets_uses_its_static_position() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 100px; justify-content: center;
                align-items: center; }
         .abs { position: absolute; width: 20px; height: 10px; }",
  );
  let root = h.doc.root;
  let abs = h.doc.el(root, ".abs");
  h.layout();

  assert_eq!(h.rect(abs), (90.0, 45.0, 20.0, 10.0));
}

#[test]
fn fixed_anchors_to_the_viewport_unless_an_ancestor_establishes_the_cb() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; }
         .host { width: 300px; height: 200px; margin-left: 100px; margin-top: 50px;
                 display: flex; }
         .plain {}
         .transformed { transform: translateX(0px); }
         .fixed { position: fixed; left: 10px; top: 20px; width: 30px; height: 40px; }",
  );
  let root = h.doc.root;
  let plain = h.doc.el(root, ".host.plain");
  let fixed_to_viewport = h.doc.el(plain, ".fixed");
  let transformed = h.doc.el(root, ".host.transformed");
  let fixed_to_ancestor = h.doc.el(transformed, ".fixed");
  h.layout();

  assert_eq!(h.rect(fixed_to_viewport), (-90.0, -30.0, 30.0, 40.0));
  assert_eq!(h.rect(fixed_to_ancestor), (10.0, 20.0, 30.0, 40.0));
}

#[test]
fn a_class_that_toggles_the_containing_block_relayouts_positioned_grandchildren() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; }
         .host { display: flex; width: 300px; height: 200px; margin-left: 100px;
                 margin-top: 50px; }
         .transformed { transform: translateX(0px); }
         .mid { display: flex; width: 100px; height: 100px; margin-left: 20px;
                margin-top: 10px; }
         .fixed { position: fixed; left: 10px; top: 20px; width: 30px; height: 40px; }
         .abs { position: absolute; left: 10px; top: 20px; width: 30px; height: 40px; }",
  );
  let root = h.doc.root;
  let host = h.doc.el(root, ".host");
  let mid = h.doc.el(host, ".mid");
  let fixed = h.doc.el(mid, ".fixed");
  let abs = h.doc.el(mid, ".abs");
  h.layout();
  let viewport = (-110.0, -40.0, 30.0, 40.0);
  assert_eq!(h.rect(fixed), viewport);
  assert_eq!(h.rect(abs), viewport);

  h.doc.add_class(host, "transformed");
  h.layout();
  let hosted = (-10.0, 10.0, 30.0, 40.0);
  assert_eq!(h.rect(fixed), hosted);
  assert_eq!(h.rect(abs), hosted);

  h.doc.remove_class(host, "transformed");
  h.layout();
  assert_eq!(h.rect(fixed), viewport);
  assert_eq!(h.rect(abs), viewport);
}

#[test]
fn fixed_stays_viewport_anchored_when_its_parent_answers_from_cache() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; }
         .spacer { width: 100px; height: 10px; }
         .host { display: flex; width: 200px; height: 100px; }
         .fixed { position: fixed; left: 10px; top: 20px; width: 30px; height: 40px; }",
  );
  let root = h.doc.root;
  let spacer = h.doc.el(root, ".spacer");
  let host = h.doc.el(root, ".host");
  let fixed = h.doc.el(host, ".fixed");
  h.layout();
  assert_eq!(h.rect(fixed), (-90.0, 20.0, 30.0, 40.0));

  h.doc.set_inline(spacer, "width: 150px");
  h.layout();

  assert_eq!(h.rect(host).0, 150.0);
  assert_eq!(h.rect(fixed), (-140.0, 20.0, 30.0, 40.0));
}

#[test]
fn an_indefinite_viewport_height_takes_the_root_and_the_fixed_block_from_content() {
  let mut h = Harness::new(
    "page { display: flex; flex-direction: column; width: 100%; height: 100%;
                margin-bottom: 5px; }
         page > * { flex-shrink: 0; }
         .tall { height: 100px; }
         .pct { height: 100%; }
         .grow { flex-grow: 1; flex-basis: 0%; }
         .inner { height: 30px; }
         .vh { height: 10vh; }
         .fixed { position: fixed; left: 0; bottom: 0; width: 20px; height: 50px; }",
  );
  let root = h.doc.root;
  let tall = h.doc.el(root, ".tall");
  let pct = h.doc.el(root, ".pct");
  h.doc.el(pct, ".inner");
  let grow = h.doc.el(root, ".grow");
  h.doc.el(grow, ".inner");
  let vh = h.doc.el(root, ".vh");
  let fixed = h.doc.el(root, ".fixed");
  h.doc.dom.set_indefinite_viewport_height(true);
  h.layout();

  assert_eq!(h.rect(root), (0.0, 0.0, 800.0, 220.0));
  assert_eq!(h.rect(pct), (0.0, 100.0, 800.0, 30.0));
  assert_eq!(h.rect(grow), (0.0, 130.0, 800.0, 30.0));
  assert_eq!(h.rect(vh), (0.0, 160.0, 800.0, 60.0));
  assert_eq!(h.rect(fixed), (0.0, 175.0, 20.0, 50.0));

  h.doc.set_inline(tall, "height: 1000px");
  h.layout();
  assert_eq!(h.rect(root), (0.0, 0.0, 800.0, 1120.0));
  assert_eq!(h.rect(fixed), (0.0, 1075.0, 20.0, 50.0));

  h.doc.dom.set_indefinite_viewport_height(false);
  h.layout();
  assert_eq!(h.rect(root), (0.0, 0.0, 800.0, 600.0));
  assert_eq!(h.rect(pct), (0.0, 1000.0, 800.0, 600.0));
  assert_eq!(h.rect(fixed), (0.0, 550.0, 20.0, 50.0));
}

#[test]
fn a_layout_grid_replaces_the_device_pixels_boxes_round_to_and_nothing_else() {
  let mut h = Harness::new(
    "page { display: flex; width: 393px; height: 100px; }
         .half { width: 50%; height: 30.1px; border-top: 5.6px solid black; }
         @media (min-resolution: 3dppx) { .half { margin-left: 1px; } }",
  );
  let half = h.doc.el(h.doc.root, ".half");
  let next = h.doc.el(h.doc.root, ".half");
  h.doc.dom.set_device_pixel_ratio(2.0);
  h.layout();
  assert_eq!(h.rect(half), (0.0, 0.0, 196.5, 35.5));
  h.doc.dom.set_device_pixel_ratio(1.0);
  h.layout();
  assert_eq!(h.rect(half), (0.0, 0.0, 197.0, 35.0));
  assert_eq!(h.rect(next), (197.0, 0.0, 196.0, 35.0));

  h.doc.dom.set_layout_grid(Some(64.0));
  h.layout();
  let height = 35.0 + 6.0 / 64.0;
  assert_eq!(h.rect(half), (0.0, 0.0, 196.5, height));
  assert_eq!(h.rect(next), (196.5, 0.0, 196.5, height));
  let border = |h: &Harness| h.doc.dom.rounded_layout(half).expect("laid out").border.top;
  assert_eq!(border(&h), 5.0, "a border is the cascade's to snap");

  h.doc.dom.set_device_pixel_ratio(3.0);
  h.layout();
  assert_eq!(h.rect(half).0, 1.0, "media queries keep the pixel ratio");

  h.doc.dom.set_device_pixel_ratio(1.0);
  h.doc.dom.set_layout_grid(None);
  h.layout();
  assert_eq!(h.rect(half), (0.0, 0.0, 197.0, 35.0));
}

#[test]
fn hoisted_children_paint_with_effective_order_zero() {
  let mut h = Harness::new(
    "page { display: flex; width: 300px; height: 50px; }
         .fixed { position: fixed; order: 5; left: 0; top: 0; width: 10px; height: 10px; }
         .plain { width: 30px; }
         .early { order: 1; width: 30px; }",
  );
  let root = h.doc.root;
  let fixed = h.doc.el(root, ".fixed");
  let plain = h.doc.el(root, ".plain");
  let early = h.doc.el(root, ".early");
  h.layout();

  assert_eq!(h.layout_of(fixed).order, 0);
  assert_eq!(h.layout_of(plain).order, 1);
  assert_eq!(h.layout_of(early).order, 2);
}

#[test]
fn offset_path_establishes_the_fixed_containing_block() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; }
         .mover { display: flex; width: 300px; height: 200px; margin-left: 100px;
                  offset-path: path(\"M 0 0 H 100\"); }
         .fixed { position: fixed; left: 10px; top: 20px; width: 30px; height: 40px; }",
  );
  let root = h.doc.root;
  let mover = h.doc.el(root, ".mover");
  let fixed = h.doc.el(mover, ".fixed");
  h.layout();

  assert_eq!(h.rect(fixed), (10.0, 20.0, 30.0, 40.0));
}

#[test]
fn fixed_descendants_of_default_flex_are_laid_out() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; align-items: flex-start; }
         .flow { width: 40px; height: 30px; }
         .fixed { position: fixed; left: 10px; top: 20px; width: 30px; height: 40px; }",
  );
  let root = h.doc.root;
  let flow = h.doc.el(root, ".flow");
  let fixed = h.doc.el(flow, ".fixed");
  h.layout();

  assert_eq!(h.rect(flow), (0.0, 0.0, 40.0, 30.0));
  assert_eq!(h.rect(fixed), (10.0, 20.0, 30.0, 40.0));
}

#[test]
fn will_change_contain_establishes_the_fixed_containing_block() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; }
         .host { display: flex; width: 300px; height: 200px; margin-left: 100px;
                 will-change: contain; }
         .fixed { position: fixed; left: 10px; top: 20px; width: 30px; height: 40px; }",
  );
  let root = h.doc.root;
  let host = h.doc.el(root, ".host");
  let fixed = h.doc.el(host, ".fixed");
  h.layout();

  assert_eq!(h.rect(fixed), (10.0, 20.0, 30.0, 40.0));
}

#[test]
fn will_change_position_establishes_the_absolute_containing_block() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; }
         .host { display: flex; width: 300px; height: 200px; margin-left: 100px;
                 will-change: position; }
         .abs { position: absolute; left: 10px; top: 20px; width: 30px; height: 40px; }",
  );
  let root = h.doc.root;
  let host = h.doc.el(root, ".host");
  let abs = h.doc.el(host, ".abs");
  h.layout();

  assert_eq!(h.rect(abs), (10.0, 20.0, 30.0, 40.0));
}

#[test]
fn root_will_change_filter_is_exempt_from_fixed_containing_block_creation() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; border: 10px solid black;
                will-change: filter; }
         .host { display: flex; width: 300px; height: 200px; margin-left: 100px;
                 will-change: filter; }
         .fixed { position: fixed; left: 0; top: 0; width: 30px; height: 40px; }",
  );
  let root = h.doc.root;
  let root_fixed = h.doc.el(root, ".fixed");
  let host = h.doc.el(root, ".host");
  let captured_fixed = h.doc.el(host, ".fixed");
  h.layout();

  assert_eq!(h.rect(root_fixed), (0.0, 0.0, 30.0, 40.0));
  assert_eq!(h.rect(captured_fixed), (0.0, 0.0, 30.0, 40.0));
  assert_eq!(h.rect(host).0, 110.0);
}

#[test]
fn root_filter_is_exempt_from_fixed_containing_block_creation() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; border: 10px solid black;
                filter: grayscale(1); }
         .filtered { display: flex; width: 300px; height: 200px; margin-left: 100px;
                     filter: grayscale(1); }
         .fixed { position: fixed; left: 0; top: 0; width: 30px; height: 40px; }",
  );
  let root = h.doc.root;
  let root_fixed = h.doc.el(root, ".fixed");
  let filtered = h.doc.el(root, ".filtered");
  let captured_fixed = h.doc.el(filtered, ".fixed");
  h.layout();

  assert_eq!(h.rect(root_fixed), (0.0, 0.0, 30.0, 40.0));
  assert_eq!(h.rect(captured_fixed), (0.0, 0.0, 30.0, 40.0));
  assert_eq!(h.rect(filtered).0, 110.0);
}

#[test]
fn backdrop_filter_establishes_the_fixed_containing_block() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; }
         .host { display: flex; width: 300px; height: 200px; margin-left: 100px;
                 backdrop-filter: blur(4px); }
         .fixed { position: fixed; left: 10px; top: 20px; width: 30px; height: 40px; }",
  );
  let root = h.doc.root;
  let host = h.doc.el(root, ".host");
  let fixed = h.doc.el(host, ".fixed");
  h.layout();

  assert_eq!(h.rect(host).0, 100.0);
  assert_eq!(h.rect(fixed), (10.0, 20.0, 30.0, 40.0));
}

#[test]
fn backdrop_filter_establishes_the_absolute_containing_block() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; }
         .host { display: flex; width: 300px; height: 200px; margin-left: 100px;
                 backdrop-filter: blur(4px); }
         .abs { position: absolute; left: 10px; top: 20px; width: 30px; height: 40px; }",
  );
  let root = h.doc.root;
  let host = h.doc.el(root, ".host");
  let abs = h.doc.el(host, ".abs");
  h.layout();

  assert_eq!(h.rect(abs), (10.0, 20.0, 30.0, 40.0));
}

#[test]
fn root_backdrop_filter_is_exempt_from_fixed_containing_block_creation() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; border: 10px solid black;
                backdrop-filter: blur(4px); }
         .host { display: flex; width: 300px; height: 200px; margin-left: 100px;
                 backdrop-filter: blur(4px); }
         .fixed { position: fixed; left: 0; top: 0; width: 30px; height: 40px; }",
  );
  let root = h.doc.root;
  let root_fixed = h.doc.el(root, ".fixed");
  let host = h.doc.el(root, ".host");
  let captured_fixed = h.doc.el(host, ".fixed");
  h.layout();

  assert_eq!(h.rect(root_fixed), (0.0, 0.0, 30.0, 40.0));
  assert_eq!(h.rect(captured_fixed), (0.0, 0.0, 30.0, 40.0));
  assert_eq!(h.rect(host).0, 110.0);
}

#[test]
fn fixed_inside_nested_hoisted_subtrees_completes_in_preorder() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; }
         .outer { position: fixed; left: 100px; top: 100px; width: 200px; height: 200px;
                  display: flex; transform: translateX(0px); }
         .inner { position: fixed; left: 10px; top: 5px; width: 20px; height: 20px; }",
  );
  let root = h.doc.root;
  let outer = h.doc.el(root, ".outer");
  let inner = h.doc.el(outer, ".inner");
  h.layout();

  assert_eq!(h.rect(outer).0, 100.0);
  assert_eq!(h.rect(inner), (10.0, 5.0, 20.0, 20.0));
}

#[test]
fn hoisted_nodes_relayout_across_passes() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; }
         .fixed { position: fixed; left: 10px; top: 20px; width: 30px; height: 40px; }",
  );
  let root = h.doc.root;
  let fixed = h.doc.el(root, ".fixed");
  h.layout();
  assert_eq!(h.rect(fixed), (10.0, 20.0, 30.0, 40.0));

  h.doc.set_inline(fixed, "left: 50px");
  h.layout();
  assert_eq!(h.rect(fixed), (50.0, 20.0, 30.0, 40.0));
}

#[test]
fn reassigning_a_slot_inside_a_shadow_paragraph_relays_its_text() {
  for lynx_text in [false, true] {
    let mut dom =
      crate::tree::document::Document::new(crate::test_common::device(800.0, 600.0), "page");
    crate::test_common::define_lynx_text(&mut dom, "text");
    dom.add_stylesheet(
      "page { display: flex; width: 400px; height: 300px; }
             host { display: flex; flex-direction: column; align-items: flex-start;
                    font-family: Ahem; font-size: 10px; }",
      crate::style::engine::StylesheetOrigin::Author,
    );
    assert_eq!(dom.register_fonts(FontBlob::from_static(AHEM)), 1);
    let root = dom.document_element().id();
    let host = dom.create_element("host");
    dom.append_child(root, host);
    let first = dom.create_element("x");
    dom.set_attribute(first, "slot", "one");
    dom.append_child(host, first);
    let first_text = dom.create_text_node("aaaa");
    dom.append_child(first, first_text);
    let second = dom.create_element("x");
    dom.append_child(host, second);
    let second_text = dom.create_text_node("bbbb bbbb bbbb");
    dom.append_child(second, second_text);
    let shadow = dom.attach_shadow(host);
    dom.add_shadow_stylesheet(shadow, "p { display: block; } slot { display: contents; }");
    let paragraph = dom.create_element(if lynx_text { "text" } else { "p" });
    if !lynx_text {
      dom.set_inline_style(paragraph, "display: block");
    }
    dom.append_child(shadow, paragraph);
    let own_text = dom.create_text_node("cc");
    dom.append_child(paragraph, own_text);
    let slot = dom.create_element("slot");
    dom.set_attribute(slot, "name", "one");
    dom.append_child(paragraph, slot);
    let outside = dom.create_element("slot");
    dom.set_attribute(outside, "name", "two");
    dom.append_child(shadow, outside);
    dom.layout();
    assert_eq!(dom_rect(&dom, paragraph).2, 60.0, "lynx text: {lynx_text}");

    dom.set_attribute(first, "slot", "two");
    dom.set_attribute(second, "slot", "one");
    dom.layout();
    assert_eq!(dom_rect(&dom, paragraph).2, 160.0, "lynx text: {lynx_text}");

    dom.set_attribute(second, "slot", "two");
    dom.set_inline_style(host, "width: 300px");
    dom.layout();
    assert_eq!(dom_rect(&dom, paragraph).2, 20.0, "lynx text: {lynx_text}");
  }
}

type Step<'a> = (
  &'a str,
  &'a dyn Fn(&mut crate::tree::document::Document),
  f32,
);

#[test]
fn text_nested_in_an_anonymous_block_box_relays_after_each_change() {
  let mut dom =
    crate::tree::document::Document::new(crate::test_common::device(800.0, 600.0), "page");
  dom.add_stylesheet(
    "page { display: flex; flex-direction: column; align-items: flex-start;
                width: 400px; height: 300px; font-family: Ahem; font-size: 10px; }
         section { display: flex; flex-direction: column; align-items: stretch; width: 300px; }
         div { display: block; }
         view { display: block; height: 10px; }
         span { display: inline; }",
    crate::style::engine::StylesheetOrigin::Author,
  );
  assert_eq!(dom.register_fonts(FontBlob::from_static(AHEM)), 1);
  let root = dom.document_element().id();
  let wrap = dom.create_element("section");
  dom.append_child(root, wrap);
  let container = dom.create_element("div");
  dom.append_child(wrap, container);
  let block = dom.create_element("view");
  dom.append_child(container, block);
  let span = dom.create_element("span");
  dom.append_child(container, span);
  let run = dom.create_text_node("aa");
  dom.append_child(span, run);
  dom.layout();
  assert_eq!(dom_rect(&dom, span).2, 20.0);

  let steps: [Step<'_>; 4] = [
    (
      "text data",
      &|dom| dom.set_text_node_data(run, "aaaa"),
      40.0,
    ),
    (
      "inserted text",
      &|dom| {
        let extra = dom.create_text_node("bb");
        dom.append_child(span, extra);
      },
      60.0,
    ),
    (
      "inline padding",
      &|dom| dom.set_inline_style(span, "padding-left: 5px"),
      65.0,
    ),
    (
      "nested inline box",
      &|dom| {
        let inner = dom.create_element("span");
        dom.append_child(span, inner);
        let text = dom.create_text_node("cc");
        dom.append_child(inner, text);
      },
      85.0,
    ),
  ];
  for (index, (name, change, width)) in steps.into_iter().enumerate() {
    change(&mut dom);
    let container_width = if index % 2 == 0 { 280.0 } else { 300.0 };
    dom.set_inline_style(wrap, &format!("width: {container_width}px"));
    dom.layout();
    assert_eq!(dom_rect(&dom, span).2, width, "{name}");
  }
}

#[test]
fn a_box_that_stops_escaping_is_left_to_its_new_containing_block() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; }
         .block { position: relative; display: flex; flex-direction: column;
                  width: 200px; height: 200px; }
         .row { display: flex; height: 20px; }
         .abs { position: absolute; left: 50px; top: 60px; width: 10px; height: 10px; }",
  );
  let root = h.doc.root;
  let block = h.doc.el(root, ".block");
  h.doc.el(block, ".row");
  let row = h.doc.el(block, ".row");
  let abs = h.doc.el(row, ".abs");
  h.layout();
  assert_eq!(h.rect(abs), (50.0, 40.0, 10.0, 10.0));

  h.doc.set_inline(row, "position: relative");
  h.doc.set_inline(block, "width: 180px");
  h.layout();
  assert_eq!(h.rect(abs), (50.0, 60.0, 10.0, 10.0));
}

const CONTAINED: [(f32, f32, f32, f32); 4] = [
  (10.0, 20.0, 30.0, 40.0),
  (5.0, 7.0, 30.0, 40.0),
  (10.0, 20.0, 30.0, 40.0),
  (0.0, 0.0, 150.0, 20.0),
];
const ESCAPED: [(f32, f32, f32, f32); 4] = [
  (-90.0, -30.0, 30.0, 40.0),
  (-95.0, -43.0, 30.0, 40.0),
  (-90.0, -30.0, 30.0, 40.0),
  (-100.0, -50.0, 400.0, 20.0),
];

#[test]
fn a_current_transform_animation_contains_positioned_descendants() {
  for (animation, delayed, filled) in [
    ("slide 1s linear 1s", true, false),
    ("slide 1s linear", false, false),
    ("slide 1s linear forwards", false, true),
  ] {
    let mut h = Harness::new(&format!(
      "page {{ display: flex; width: 800px; height: 600px; align-items: flex-start; }}
             .host {{ display: flex; width: 300px; height: 200px; margin-left: 100px;
                      margin-top: 50px; align-items: flex-start; }}
             .mid {{ display: flex; width: 100px; height: 100px; }}
             .fixed {{ position: fixed; left: 10px; top: 20px; width: 30px; height: 40px; }}
             .abs {{ position: absolute; left: 5px; top: 7px; width: 30px; height: 40px; }}
             .half {{ position: fixed; left: 0; top: 0; width: 50%; height: 20px; }}
             .slide {{ animation: {animation}; }}
             @keyframes slide {{ from {{ transform: none; }}
                                 to {{ transform: translateX(100px); }} }}"
    ));
    let root = h.doc.root;
    let host = h.doc.el(root, ".host");
    let fixed = h.doc.el(host, ".fixed");
    let abs = h.doc.el(host, ".abs");
    let mid = h.doc.el(host, ".mid");
    let deep = h.doc.el(mid, ".fixed");
    let half = h.doc.el(host, ".half");
    let boxes = [fixed, abs, deep, half];
    let rects = |h: &Harness| boxes.map(|id| h.rect(id));
    h.layout();
    assert_eq!(
      rects(&h),
      ESCAPED,
      "{animation}: no animation, no containing block"
    );

    h.doc.add_class(host, "slide");
    h.layout();
    assert_eq!(
      rects(&h),
      CONTAINED,
      "{animation}: contained before the first tick"
    );
    let last = if delayed { 1.8 } else { 0.8 };
    for now in [0.0, 0.5, last] {
      h.doc.dom.advance_animations(now);
      h.layout();
      if delayed && now < 1.0 {
        assert_eq!(
          h.doc.value(host, "transform"),
          "none",
          "{animation}: the delay commits no transform at {now}s",
        );
      }
      assert_eq!(rects(&h), CONTAINED, "{animation}: contained at {now}s");
    }
    h.doc.dom.advance_animations(2.5);
    h.layout();
    let expected = if filled { CONTAINED } else { ESCAPED };
    assert_eq!(rects(&h), expected, "{animation}: after the end");
  }
}

#[test]
fn omitted_display_uses_flex_and_lays_out_children() {
  let mut h = Harness::new(
    "page { display: flex; width: 100px; height: 100px; align-items: flex-start; }
         .default { width: 40px; height: 30px; align-items: flex-start; }
         .child { flex: none; width: 20px; height: 10px; }",
  );
  let root = h.doc.root;
  let default = h.doc.el(root, ".default");
  let child = h.doc.el(default, ".child");
  h.layout();

  assert_eq!(h.rect(default), (0.0, 0.0, 40.0, 30.0));
  assert_eq!(h.rect(child), (0.0, 0.0, 20.0, 10.0));
}

#[test]
fn text_nodes_use_parley_with_their_parents_inherited_style() {
  let mut dom =
    crate::tree::document::Document::new(crate::test_common::device(800.0, 600.0), "page");
  crate::test_common::define_lynx_text(&mut dom, "text");
  dom.add_stylesheet(
    "page { display: flex; width: 200px; height: 100px; align-items: flex-start;
                font-family: Ahem; font-size: 16px; }
         .sibling { width: 50px; height: 10px; }",
    crate::style::engine::StylesheetOrigin::Author,
  );
  assert_eq!(dom.register_fonts(FontBlob::from_static(AHEM)), 1);
  let root = dom.document_element().id();
  let sibling = dom.create_element("view");
  dom.add_class(sibling, "sibling");
  dom.append_child(root, sibling);
  let label = dom.create_element("text");
  dom.add_class(label, "label");
  dom.append_child(root, label);
  let text = dom.create_text_node("hello");
  dom.append_child(label, text);
  dom.layout();

  assert_eq!(dom_rect(&dom, sibling), (0.0, 0.0, 50.0, 10.0));
  assert_eq!(dom_rect(&dom, label), (50.0, 0.0, 80.0, 16.0));
  assert_eq!(text_ink(&dom, label), (80.0, 16.0));

  dom.set_text_node_data(text, "hi");
  dom.layout();
  assert_eq!(text_ink(&dom, label), (32.0, 16.0));
}

#[test]
fn embedder_default_family_shapes_text_without_an_authored_font_family() {
  let mut dom =
    crate::tree::document::Document::new(crate::test_common::device(800.0, 600.0), "page");
  crate::test_common::define_lynx_text(&mut dom, "page");
  dom.add_stylesheet(
    "page { width: 200px; height: 100px; font-size: 16px; }",
    crate::style::engine::StylesheetOrigin::Author,
  );
  assert_eq!(dom.register_fonts(FontBlob::from_static(AHEM)), 1);
  let root = dom.document_element().id();
  let text = dom.create_text_node("hello");
  dom.append_child(root, text);

  dom.layout();
  assert!(dom.set_default_font_family("Ahem"));
  dom.layout();

  let _ = text;
  assert_eq!(text_ink(&dom, root), (80.0, 16.0));
}

#[test]
fn inherited_text_style_change_remeasures_text_child() {
  let mut dom =
    crate::tree::document::Document::new(crate::test_common::device(800.0, 600.0), "page");
  crate::test_common::define_lynx_text(&mut dom, "page");
  dom.add_stylesheet(
    "page { width: 200px; height: 100px; font-family: Ahem; font-size: 16px; }",
    crate::style::engine::StylesheetOrigin::Author,
  );
  assert_eq!(dom.register_fonts(FontBlob::from_static(AHEM)), 1);
  let root = dom.document_element().id();
  let text = dom.create_text_node("hello");
  dom.append_child(root, text);

  dom.layout();
  let _ = text;
  assert_eq!(text_ink(&dom, root), (80.0, 16.0));

  dom.set_inline_style(root, "font-size: 32px");
  dom.layout();

  assert_eq!(text_ink(&dom, root), (160.0, 32.0));
}

#[test]
fn inherited_text_style_change_remeasures_nested_text_child() {
  let mut dom =
    crate::tree::document::Document::new(crate::test_common::device(800.0, 600.0), "page");
  crate::test_common::define_lynx_text(&mut dom, "text");
  dom.add_stylesheet(
    "page { display: flex; width: 200px; height: 100px;
                font-family: Ahem; font-size: 16px; }
         text { width: 200px; height: 100px; }",
    crate::style::engine::StylesheetOrigin::Author,
  );
  assert_eq!(dom.register_fonts(FontBlob::from_static(AHEM)), 1);
  let root = dom.document_element().id();
  let parent = dom.create_element("text");
  dom.append_child(root, parent);
  let text = dom.create_text_node("hello");
  dom.append_child(parent, text);

  dom.layout();
  let _ = text;
  assert_eq!(text_ink(&dom, parent), (80.0, 16.0));

  dom.set_inline_style(root, "font-size: 32px");
  dom.layout();

  assert_eq!(text_ink(&dom, parent), (160.0, 32.0));
}

#[test]
fn rounding_snaps_to_the_device_pixel_grid() {
  let mut h = Harness {
    doc: Doc::with_device(device_with(800.0, 600.0, 2.0, PrefersColorScheme::Light)),
  };
  h.doc.add_css(
    "page { display: flex; width: 100px; height: 10px; }
         view { width: 20.25px; height: 10px; }",
  );
  let root = h.doc.root;
  let a = h.doc.el(root, "view");
  let b = h.doc.el(root, "view");
  h.layout();

  assert_eq!(h.layout_of(a).size.width, 20.5);
  assert_eq!(h.layout_of(b).location.x, 20.5);
}

#[test]
fn layout_state_dies_with_its_node() {
  let mut h = Harness::new(
    "page { display: flex; width: 100px; height: 10px; }
         view { flex-grow: 1; }",
  );
  let root = h.doc.root;
  let old = h.doc.el(root, "view");
  h.layout();
  assert_eq!(h.rect(old).2, 100.0);

  h.doc.dom.drop_subtree(old);
  assert!(h.doc.dom.get(old).is_none());

  let new = h.doc.el(root, "view");
  h.layout();

  assert_eq!(h.rect(new).2, 100.0);
}

#[test]
fn viewport_percentages_resolve_against_the_engine_viewport() {
  let mut h = Harness::new("page { display: flex; width: 50%; height: 25%; }");
  h.layout();
  assert_eq!(h.rect(h.doc.root), (0.0, 0.0, 400.0, 150.0));
}

#[test]
fn container_units_resolve_against_the_viewport_and_follow_resizes() {
  let mut h = Harness::with_device(
    "page { display: flex; width: 10cqw; height: 10cqh; }",
    device_with(400.0, 600.0, 1.0, PrefersColorScheme::Light),
  );
  h.layout();
  assert_eq!(h.rect(h.doc.root), (0.0, 0.0, 40.0, 60.0));

  h.doc.dom.set_viewport(200.0, 300.0);
  h.layout();

  assert_eq!(h.rect(h.doc.root), (0.0, 0.0, 20.0, 30.0));
}

#[test]
fn a_size_query_container_is_contained_by_its_container_type() {
  let mut h = Harness::new(
    "page { display: flex; align-items: flex-start;
                width: 400px; height: 300px; }
         .query { display: flex; contain-intrinsic-width: 50px;
                  contain-intrinsic-height: 20px; }
         .item { display: flex; width: 120px; height: 30px; flex-shrink: 0; }",
  );
  let root = h.doc.root;
  let query = h.doc.el(root, "view.query");
  h.doc.el(query, "view.item");
  h.layout();
  assert_eq!(
    h.rect(query),
    (0.0, 0.0, 120.0, 30.0),
    "`container-type: normal`: both axes come from the child",
  );

  h.doc.set_inline(query, "container-type: inline-size");
  h.layout();
  assert_eq!(
    h.rect(query),
    (0.0, 0.0, 50.0, 30.0),
    "the width is sized as if the box were empty; the height is the child's",
  );

  h.doc.set_inline(query, "container-type: size");
  h.layout();
  assert_eq!(
    h.rect(query),
    (0.0, 0.0, 50.0, 20.0),
    "`size` contains both axes, exactly as `contain: size` does",
  );

  h.doc.set_inline(query, "contain: size");
  h.layout();
  assert_eq!(h.rect(query), (0.0, 0.0, 50.0, 20.0));
}

fn query_harness(css: &str) -> Harness {
  Harness::with_device(
    css,
    device_with(400.0, 600.0, 1.0, PrefersColorScheme::Light),
  )
}

#[test]
fn container_units_resolve_against_the_nearest_size_query_container() {
  let mut h = query_harness(
    "page { display: flex; align-items: flex-start; width: 400px; height: 600px; }
         .query { display: flex; container-type: size; width: 200px; height: 100px; }
         .item { display: flex; width: 50cqw; height: 50cqh; }",
  );
  let root = h.doc.root;
  let query = h.doc.el(root, "view.query");
  let item = h.doc.el(query, "view.item");
  h.layout();

  assert_eq!(h.rect(item), (0.0, 0.0, 100.0, 50.0));
}

#[test]
fn an_inline_size_container_leaves_the_block_axis_to_the_viewport() {
  let mut h = query_harness(
    "page { display: flex; align-items: flex-start; width: 400px; height: 600px; }
         .query { display: flex; container-type: inline-size;
                  width: 200px; height: 100px; }
         .item { display: flex; width: 50cqw; height: 50cqh; }",
  );
  let root = h.doc.root;
  let query = h.doc.el(root, "view.query");
  let item = h.doc.el(query, "view.item");
  h.layout();

  assert_eq!(
    h.rect(item),
    (0.0, 0.0, 100.0, 300.0),
    "50cqw is half the container's 200px; 50cqh is half the 600px viewport",
  );

  h.doc.dom.set_viewport(400.0, 300.0);
  h.layout();

  assert_eq!(
    h.rect(item),
    (0.0, 0.0, 100.0, 150.0),
    "the contained axis is unmoved; the fallback axis follows the viewport",
  );
}

#[test]
fn resizing_a_query_container_re_resolves_the_units_under_it() {
  let mut h = query_harness(
    "page { display: flex; align-items: flex-start; width: 400px; height: 600px; }
         .query { display: flex; container-type: size; width: 200px; height: 100px; }
         .item { display: flex; width: 50cqw; height: 50cqh; }",
  );
  let root = h.doc.root;
  let query = h.doc.el(root, "view.query");
  let item = h.doc.el(query, "view.item");
  h.layout();
  assert_eq!(h.rect(item), (0.0, 0.0, 100.0, 50.0));

  h.doc.set_inline(query, "width: 100px");
  h.layout();

  assert_eq!(h.rect(item), (0.0, 0.0, 50.0, 50.0));
}

#[test]
fn a_nested_container_supplies_only_the_axis_it_contains() {
  let mut h = query_harness(
    "page { display: flex; align-items: flex-start; width: 400px; height: 600px; }
         .outer { display: flex; align-items: flex-start;
                  container-type: size; width: 400px; height: 200px; }
         .inner { display: flex; container-type: inline-size; width: 200px; }
         .item { display: flex; width: 10cqw; height: 10cqh; }",
  );
  let root = h.doc.root;
  let outer = h.doc.el(root, "view.outer");
  let inner = h.doc.el(outer, "view.inner");
  let item = h.doc.el(inner, "view.item");
  h.layout();

  assert_eq!(
    h.rect(item),
    (0.0, 0.0, 20.0, 20.0),
    "10cqw is 1/10 of the inner container's 200px width; 10cqh is 1/10 of \
         the outer container's 200px height",
  );
}

#[test]
fn the_container_size_is_its_content_box() {
  let mut h = query_harness(
    "page { display: flex; align-items: flex-start; width: 400px; height: 600px; }
         .query { display: flex; container-type: size; box-sizing: content-box;
                  width: 200px; height: 100px;
                  padding: 10px; border: 5px solid black; }
         .item { display: flex; width: 100cqw; height: 100cqh; }",
  );
  let root = h.doc.root;
  let query = h.doc.el(root, "view.query");
  let item = h.doc.el(query, "view.item");
  h.layout();

  assert_eq!(
    h.rect(query),
    (0.0, 0.0, 230.0, 130.0),
    "the border box carries the padding and the borders",
  );
  assert_eq!(
    h.rect(item),
    (15.0, 15.0, 200.0, 100.0),
    "and the units resolve against the content box inside them",
  );
}

#[test]
fn losing_container_type_falls_the_units_back_to_the_viewport() {
  let mut h = query_harness(
    "page { display: flex; align-items: flex-start; width: 400px; height: 600px; }
         .query { display: flex; container-type: size; width: 200px; height: 100px; }
         .item { display: flex; width: 50cqw; height: 50cqh; }",
  );
  let root = h.doc.root;
  let query = h.doc.el(root, "view.query");
  let item = h.doc.el(query, "view.item");
  h.layout();
  assert_eq!(h.rect(item), (0.0, 0.0, 100.0, 50.0));

  h.doc.set_inline(query, "container-type: normal");
  h.layout();

  assert_eq!(
    h.rect(item),
    (0.0, 0.0, 200.0, 300.0),
    "half the 400x600 viewport in each axis",
  );
}

#[test]
fn layout_flushes_pending_styles_itself() {
  let mut h = Harness::new("page { display: flex; width: 200px; height: 50px; }");
  let root = h.doc.root;
  let child = h.doc.el(root, "view");
  h.doc.set_inline(child, "width: 60px");
  h.layout();

  assert_eq!(h.rect(child).2, 60.0);
}

#[test]
fn style_width_change_relayouts_without_manual_invalidation() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 50px; }
         view { flex-grow: 1; }",
  );
  let root = h.doc.root;
  let a = h.doc.el(root, "view");
  let b = h.doc.el(root, "view");
  h.layout();
  assert_eq!(h.rect(a).2, 100.0);
  assert_eq!(h.rect(b).2, 100.0);

  h.doc.set_inline(a, "flex-grow: 0; width: 40px");
  h.layout();

  assert_eq!(h.rect(a).2, 40.0);
  assert_eq!(h.rect(b).2, 160.0);
}

#[test]
fn a_removed_boundary_does_not_replay_onto_the_node_that_replaces_it() {
  let mut h = Harness::new("page { display: flex; width: 300px; height: 100px; }");
  let root = h.doc.root;
  let outer = h.doc.el(root, "view");
  let parent = h.doc.el(outer, "view");
  let old_boundary = h.doc.el(parent, "view");
  let old_child = h.doc.el(old_boundary, "view");
  let hidden = h.doc.el(root, "view");
  h.doc.set_inline(
    outer,
    "display: flex; contain: strict; width: 120px; height: 60px",
  );
  h.doc
    .set_inline(parent, "display: flex; width: 100%; height: 100%");
  h.doc.set_inline(
    old_boundary,
    "display: flex; contain: strict; width: 60px; height: 40px",
  );
  h.doc.set_inline(old_child, "width: 20px; height: 20px");
  h.doc.set_inline(
    hidden,
    "display: flex; content-visibility: hidden; width: 100px; height: 50px",
  );
  h.layout();

  h.doc.dom.set_natural_size(
    old_child,
    crate::layout::NaturalSize::from_size(crate::layout::Size::new(30.0, 20.0)),
  );

  assert_eq!(h.doc.dom.drop_subtree(old_boundary).len(), 2);

  let replacement_boundary = h.doc.dom.create_element("view");
  let replacement_child = h.doc.dom.create_element("view");
  assert!(
    [replacement_boundary, replacement_child]
      .iter()
      .all(|&id| id != old_boundary && id != old_child),
    "the removed ids are retired, so the replacements get fresh ones",
  );
  h.doc
    .dom
    .append_child(replacement_boundary, replacement_child);
  h.doc.dom.append_child(hidden, replacement_boundary);
  h.doc.set_inline(
    replacement_boundary,
    "display: flex; contain: strict; width: 80px; height: 40px",
  );
  h.doc
    .set_inline(replacement_child, "width: 10px; height: 10px");

  h.layout();
  assert_eq!(
    h.rect(replacement_child),
    (0.0, 0.0, 0.0, 0.0),
    "a stale parked root must not lay out a replacement node under skipped contents",
  );
  assert!(
    h.doc.dom.get(old_boundary).is_none() && h.doc.dom.get(old_child).is_none(),
    "and the removed ids still name nothing",
  );
}

#[test]
fn color_only_change_preserves_text_geometry() {
  let mut dom =
    crate::tree::document::Document::new(crate::test_common::device(800.0, 600.0), "page");
  crate::test_common::define_lynx_text(&mut dom, "page");
  dom.add_stylesheet(
    "page { width: 200px; height: 100px; font-family: Ahem; font-size: 16px; }",
    crate::style::engine::StylesheetOrigin::Author,
  );
  assert_eq!(dom.register_fonts(FontBlob::from_static(AHEM)), 1);
  let root = dom.document_element().id();
  let text = dom.create_text_node("hello");
  dom.append_child(root, text);

  dom.layout();
  let _ = text;
  assert_eq!(text_ink(&dom, root), (80.0, 16.0));

  dom.set_inline_style(root, "color: rgb(0, 0, 255)");
  dom.layout();
  assert_eq!(text_ink(&dom, root), (80.0, 16.0));
  assert_eq!(
    dom
      .get(root)
      .unwrap()
      .computed_style()
      .unwrap()
      .get_color()
      .solid_color(),
    crate::test_common::rgb(0, 0, 255),
  );
}

#[test]
fn contain_strict_boundary_relayouts_interior_without_changing_outer_size() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 100px; align-items: flex-start; }
         .outer { display: flex; contain: strict; width: 80px; height: 80px; }
         .inner { width: 30px; height: 30px; }",
  );
  let root = h.doc.root;
  let outer = h.doc.el(root, ".outer");
  let inner = h.doc.el(outer, ".inner");
  h.layout();
  assert_eq!(h.rect(outer).2, 80.0);
  assert_eq!(h.rect(inner).2, 30.0);

  h.doc.set_inline(inner, "width: 50px; height: 30px");
  h.layout();
  assert_eq!(h.rect(inner).2, 50.0, "the boundary interior re-lays-out");
  assert_eq!(
    h.rect(outer).2,
    80.0,
    "the contained box keeps its outer size"
  );
}

#[test]
fn appending_to_a_laid_out_parent_updates_sibling_positions() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 40px; align-items: flex-start; }
         view { width: 40px; height: 20px; }",
  );
  let root = h.doc.root;
  let first = h.doc.el(root, "view");
  h.layout();

  let appended = h.doc.dom.create_element("view");
  h.doc.dom.append_child(root, appended);
  h.layout();
  assert_eq!(h.rect(first).0, 0.0);
  assert_eq!(h.rect(appended).0, 40.0);
}

#[test]
fn detaching_from_a_laid_out_parent_updates_remaining_positions() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 40px; align-items: flex-start; }
         view { width: 40px; height: 20px; }",
  );
  let root = h.doc.root;
  let first = h.doc.el(root, "view");
  let second = h.doc.el(root, "view");
  h.layout();
  assert_eq!(h.rect(second).0, 40.0);

  h.doc.dom.remove_element(first);
  h.layout();
  assert_eq!(h.rect(second).0, 0.0);
}

#[test]
fn same_parent_reorder_updates_layout_order() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 40px; align-items: flex-start; }
         .a { width: 30px; height: 20px; }
         .b { width: 40px; height: 20px; }
         .c { width: 50px; height: 20px; }",
  );
  let root = h.doc.root;
  let a = h.doc.el(root, ".a");
  let b = h.doc.el(root, ".b");
  let c = h.doc.el(root, ".c");
  h.layout();
  assert_eq!((h.rect(a).0, h.rect(b).0, h.rect(c).0), (0.0, 30.0, 70.0));

  h.doc.dom.insert_before(root, c, Some(a));
  h.layout();
  assert_eq!((h.rect(c).0, h.rect(a).0, h.rect(b).0), (0.0, 50.0, 80.0));
}

#[test]
fn cross_parent_move_updates_both_formatting_contexts() {
  let mut h = Harness::new(
    "page { display: flex; width: 240px; height: 50px; align-items: flex-start; }
         .parent { display: flex; width: 100px; height: 40px; }
         .item { width: 30px; height: 20px; }",
  );
  let root = h.doc.root;
  let old_parent = h.doc.el(root, ".parent");
  let new_parent = h.doc.el(root, ".parent");
  let moved = h.doc.el(old_parent, ".item");
  let old_tail = h.doc.el(old_parent, ".item");
  let new_head = h.doc.el(new_parent, ".item");
  h.layout();
  assert_eq!(h.rect(old_tail).0, 30.0);
  assert_eq!(h.rect(new_head).0, 0.0);

  h.doc.dom.append_child(new_parent, moved);
  h.layout();
  assert_eq!(h.rect(old_tail).0, 0.0);
  assert_eq!(h.rect(new_head).0, 0.0);
  assert_eq!(h.rect(moved).0, 30.0);
}

#[test]
fn a_descendant_width_changed_while_detached_reaches_layout_at_the_insertion() {
  let widths = [true, false].map(|flush_while_detached| {
    let mut h = Harness::new(
      "page, view { display: flex; align-items: flex-start; }
             .box { width: 10px; height: 20px; }
             .wide { width: 90px; }",
    );
    let root = h.doc.root;
    let moved = h.doc.el(root, "view");
    let wrap = h.doc.el(moved, "view");
    let item = h.doc.el(wrap, "view.box");
    h.layout();
    assert_eq!((h.rect(wrap).2, h.rect(item).2), (10.0, 10.0));

    h.doc.dom.remove_element(moved);
    if flush_while_detached {
      h.layout();
    }
    h.doc.add_class(item, "wide");
    h.doc.dom.append_child(root, moved);
    h.layout();
    (h.rect(wrap).2, h.rect(item).2)
  });
  assert_eq!(
    widths,
    [(90.0, 90.0), (90.0, 90.0)],
    "the container and the box have the new width, with and without a flush while detached"
  );
}

#[test]
fn a_text_font_size_changed_while_detached_reaches_layout_at_the_insertion() {
  let sizes = [true, false].map(|flush_while_detached| {
    let mut h = Harness::new(
      "page, view { display: flex; align-items: flex-start; }
             page { font-family: Ahem; }
             text { font-size: 16px; line-height: 1; }",
    );
    h.doc.define_lynx_text("text");
    assert_eq!(h.doc.dom.register_fonts(FontBlob::from_static(AHEM)), 1);
    let root = h.doc.root;
    let moved = h.doc.el(root, "view");
    let wrap = h.doc.el(moved, "view");
    let text = h.doc.el(wrap, "text");
    let run = h.doc.dom.create_text_node("ab");
    h.doc.dom.append_child(text, run);
    h.layout();
    assert_eq!(h.rect(wrap).2, 32.0);
    assert_eq!(text_ink(&h.doc.dom, text), (32.0, 16.0));

    h.doc.dom.remove_element(moved);
    if flush_while_detached {
      h.layout();
    }
    h.doc.set_inline(text, "font-size: 40px");
    h.doc.dom.append_child(root, moved);
    h.layout();
    (h.rect(wrap).2, text_ink(&h.doc.dom, text))
  });
  assert_eq!(
    sizes,
    [(80.0, (80.0, 40.0)), (80.0, (80.0, 40.0))],
    "the text is shaped at the new font size, with and without a flush while detached"
  );
}

#[test]
fn a_text_moved_under_another_font_size_is_shaped_at_that_size() {
  let sizes = [true, false].map(|flush_while_detached| {
    let mut h = Harness::new(
      "page, view { display: flex; align-items: flex-start; }
             page { font-family: Ahem; font-size: 16px; line-height: 1; }
             .large { font-size: 40px; }",
    );
    h.doc.define_lynx_text("text");
    assert_eq!(h.doc.dom.register_fonts(FontBlob::from_static(AHEM)), 1);
    let root = h.doc.root;
    let large = h.doc.el(root, "view.large");
    let moved = h.doc.el(root, "view");
    let text = h.doc.el(moved, "text");
    let run = h.doc.dom.create_text_node("ab");
    h.doc.dom.append_child(text, run);
    h.layout();
    assert_eq!(text_ink(&h.doc.dom, text), (32.0, 16.0));

    h.doc.dom.remove_element(moved);
    if flush_while_detached {
      h.layout();
    }
    h.doc.dom.append_child(large, moved);
    h.layout();
    (h.rect(moved).2, text_ink(&h.doc.dom, text))
  });
  assert_eq!(
    sizes,
    [(80.0, (80.0, 40.0)), (80.0, (80.0, 40.0))],
    "the text inherits from its new parent, with and without a flush while detached"
  );
}

#[test]
fn a_subtree_changed_under_a_hidden_parent_is_laid_out_when_the_parent_is_shown() {
  let sizes = [true, false].map(|flush_while_hidden| {
    let mut h = Harness::new(
      "page, view { display: flex; align-items: flex-start; }
             page { font-family: Ahem; }
             text { font-size: 16px; line-height: 1; }
             .hidden { display: none; }",
    );
    h.doc.define_lynx_text("text");
    assert_eq!(h.doc.dom.register_fonts(FontBlob::from_static(AHEM)), 1);
    let root = h.doc.root;
    let parent = h.doc.el(root, "view.hidden");
    let moved = h.doc.el(root, "view");
    let text = h.doc.el(moved, "text");
    let run = h.doc.dom.create_text_node("ab");
    h.doc.dom.append_child(text, run);
    h.layout();
    assert_eq!(text_ink(&h.doc.dom, text), (32.0, 16.0));

    h.doc.dom.append_child(parent, moved);
    if flush_while_hidden {
      h.layout();
      assert_eq!(client_rect(&h.doc.dom, moved), None);
    }
    h.doc.set_inline(text, "font-size: 40px");
    h.doc.remove_class(parent, "hidden");
    h.layout();
    (h.rect(moved).2, text_ink(&h.doc.dom, text))
  });
  assert_eq!(
    sizes,
    [(80.0, (80.0, 40.0)), (80.0, (80.0, 40.0))],
    "the text is shaped at its new size, with and without a flush while hidden"
  );
}

#[test]
fn a_moved_scroller_answers_reads_and_scrolls_before_the_next_flush() {
  let mut h = Harness::new(
    "page { display: flex; width: 400px; height: 300px; align-items: flex-start; }
         .scroller { display: flex; overflow: scroll; width: 50px; height: 60px; }
         .content { flex-shrink: 0; width: 50px; height: 200px; }",
  );
  let root = h.doc.root;
  let sibling = h.doc.el(root, "view");
  let scroller = h.doc.el(root, "view.scroller");
  h.doc.el(scroller, "view.content");
  h.layout();
  h.doc
    .dom
    .scroll_to(scroller, euclid::default::Vector2D::new(0.0, 40.0));

  h.doc.dom.insert_before(root, scroller, Some(sibling));
  assert_eq!(
    h.doc
      .dom
      .computed_style_text(scroller, "display", false)
      .as_deref(),
    Some("flex")
  );
  assert_eq!(
    h.doc
      .dom
      .computed_style_entries(scroller, &["height"], true),
    [("height".to_owned(), "60px".to_owned())]
  );
  assert!(h.doc.dom.is_scroll_container(scroller));
  assert_eq!(h.doc.dom.scroll_offset(scroller).y, 40.0);
  assert_eq!(
    client_rect(&h.doc.dom, scroller),
    Some((0.0, 0.0, 50.0, 60.0))
  );
  assert_eq!(
    h.doc
      .dom
      .scroll_to(scroller, euclid::default::Vector2D::new(0.0, 60.0))
      .y,
    60.0
  );
  h.layout();
  assert_eq!(
    h.doc.dom.scroll_offset(scroller).y,
    60.0,
    "the scroll made between the move and the flush is applied"
  );
}

#[test]
fn contained_interior_relayouts_automatically() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 100px; align-items: flex-start; }
         .outer { display: flex; contain: strict; width: 80px; height: 80px; }
         .inner { width: 30px; height: 30px; }",
  );
  let root = h.doc.root;
  let outer = h.doc.el(root, ".outer");
  let inner = h.doc.el(outer, ".inner");
  h.layout();
  assert_eq!(h.rect(inner).2, 30.0);

  h.doc.set_inline(inner, "width: 50px; height: 30px");
  h.layout();

  assert_eq!(h.rect(inner).2, 50.0);
  assert_eq!(h.rect(outer).2, 80.0);
}

#[test]
fn a_damaged_boundary_still_clears_its_ancestors() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 100px; align-items: flex-start; }
         .boundary { display: flex; contain: strict; width: 60px; height: 60px; }
         .inner { width: 20px; height: 20px; }",
  );
  let root = h.doc.root;
  let boundary = h.doc.el(root, ".boundary");
  h.doc.el(boundary, ".inner");
  h.layout();
  assert_eq!(h.rect(boundary).2, 60.0);

  h.doc.set_inline(boundary, "width: 90px; height: 60px");
  h.layout();
  assert_eq!(h.rect(boundary).2, 90.0, "its own size change takes effect");
}

#[test]
fn display_flip_relayouts_the_parent_automatically() {
  let mut h = Harness::new(
    "page { display: flex; width: 100px; height: 40px; }
         view { flex-grow: 1; }",
  );
  let root = h.doc.root;
  let a = h.doc.el(root, "view");
  let b = h.doc.el(root, "view");
  h.layout();
  assert_eq!(h.rect(a).2, 50.0);
  assert_eq!(h.rect(b).2, 50.0);

  h.doc.set_inline(a, "display: none");
  h.layout();
  assert_eq!(h.rect(a).2, 0.0);
  assert_eq!(h.rect(b).2, 100.0);

  h.doc.set_inline(a, "");
  h.layout();
  assert_eq!(h.rect(a).2, 50.0);
  assert_eq!(h.rect(b).2, 50.0);
}

#[test]
fn boundary_reroot_and_root_pass_coexist_in_one_flush() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 100px; align-items: flex-start; }
         .outer { display: flex; contain: strict; width: 80px; height: 80px; }
         .inner { width: 30px; height: 30px; }
         .sib { width: 40px; height: 40px; }",
  );
  let root = h.doc.root;
  let outer = h.doc.el(root, ".outer");
  let inner = h.doc.el(outer, ".inner");
  let sib = h.doc.el(root, ".sib");
  h.layout();
  assert_eq!(h.rect(inner).2, 30.0);
  assert_eq!(h.rect(sib), (80.0, 0.0, 40.0, 40.0));

  h.doc.set_inline(inner, "width: 50px; height: 30px");
  h.doc.set_inline(sib, "width: 70px; height: 40px");
  h.layout();

  assert_eq!(h.rect(inner).2, 50.0, "the boundary interior updates");
  assert_eq!(h.rect(outer).2, 80.0, "the contained outer size holds");
  assert_eq!(h.rect(sib).2, 70.0, "the clears-to-root sibling updates");
}

#[test]
fn nested_boundaries_relayout_deepest_first() {
  let mut h = Harness::new(
    "page { display: flex; width: 400px; height: 300px; align-items: flex-start; }
         .b1 { display: flex; contain: strict; width: 200px; height: 200px; }
         .m { display: flex; flex-grow: 1; padding-left: 10px; padding-right: 10px; }
         .b2 { display: flex; flex-direction: column; contain: strict; flex-grow: 1;
               align-items: stretch; }
         .dinner { height: 20px; }",
  );
  let root = h.doc.root;
  let b1 = h.doc.el(root, ".b1");
  let m = h.doc.el(b1, ".m");
  let b2 = h.doc.el(m, ".b2");
  let dinner = h.doc.el(b2, ".dinner");
  h.layout();
  assert_eq!(h.rect(b2).2, 180.0);
  assert_eq!(h.rect(dinner).2, 180.0);
  assert_eq!(h.rect(dinner).3, 20.0);

  h.doc
    .set_inline(m, "padding-left: 30px; padding-right: 30px");
  h.doc.set_inline(dinner, "height: 40px");
  h.layout();

  assert_eq!(
    h.rect(dinner).2,
    140.0,
    "Dinner tracks B2's new parent-imposed width, not the stale inner replay"
  );
  assert_eq!(h.rect(dinner).3, 40.0, "Dinner's own height change applied");
  assert_eq!(
    h.rect(b2).2,
    140.0,
    "B2's outer width is the new imposed size"
  );
}

#[test]
fn boundary_own_and_interior_change_in_one_flush() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 100px; align-items: flex-start; }
         .boundary { display: flex; contain: strict; width: 60px; height: 60px; }
         .inner { width: 20px; height: 20px; }",
  );
  let root = h.doc.root;
  let boundary = h.doc.el(root, ".boundary");
  let inner = h.doc.el(boundary, ".inner");
  h.layout();
  assert_eq!(h.rect(boundary).2, 60.0);
  assert_eq!(h.rect(inner).2, 20.0);

  h.doc.set_inline(boundary, "width: 90px; height: 60px");
  h.doc.set_inline(inner, "width: 50px; height: 20px");
  h.layout();

  assert_eq!(
    h.rect(boundary).2,
    90.0,
    "the boundary's own size change applied"
  );
  assert_eq!(h.rect(inner).2, 50.0, "the interior change applied");
}

#[test]
fn two_damaged_nodes_under_one_boundary_both_relayout() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 100px; align-items: flex-start; }
         .outer { display: flex; contain: strict; width: 80px; height: 80px; }
         .a { width: 20px; height: 20px; }
         .b { width: 20px; height: 20px; }",
  );
  let root = h.doc.root;
  let outer = h.doc.el(root, ".outer");
  let a = h.doc.el(outer, ".a");
  let b = h.doc.el(outer, ".b");
  h.layout();
  assert_eq!(h.rect(a).2, 20.0);
  assert_eq!(h.rect(b).3, 20.0);

  h.doc.set_inline(a, "width: 30px; height: 20px");
  h.doc.set_inline(b, "width: 20px; height: 30px");
  h.layout();
  assert_eq!(h.rect(a).2, 30.0, "the first interior change applied");
  assert_eq!(h.rect(b).3, 30.0, "the second interior change applied");
  assert_eq!(h.rect(outer).2, 80.0, "the contained outer size holds");
}

#[test]
fn content_visibility_hidden_skips_descendant_layout_and_measurement() {
  let mut dom =
    crate::tree::document::Document::new(crate::test_common::device(800.0, 600.0), "page");
  crate::test_common::define_lynx_text(&mut dom, "text");
  dom.add_stylesheet(
    "page { display: flex; width: 200px; height: 100px; align-items: flex-start;
                font-family: Ahem; font-size: 16px; }
         .container { width: 60px; height: 80px; }
         .fixed { position: fixed; left: 10px; top: 20px; width: 30px; height: 40px; }",
    crate::style::engine::StylesheetOrigin::Author,
  );
  assert_eq!(dom.register_fonts(FontBlob::from_static(AHEM)), 1);
  let root = dom.document_element().id();
  let container = dom.create_element("text");
  dom.add_class(container, "container");
  dom.set_inline_style(container, "content-visibility: hidden");
  dom.append_child(root, container);
  let text = dom.create_text_node("hi");
  dom.append_child(container, text);
  let fixed = dom.create_element("view");
  dom.add_class(fixed, "fixed");
  dom.append_child(container, fixed);

  dom.layout();

  let rect = |dom: &crate::tree::document::Document, id: NodeId| {
    let l = dom.rounded_layout(id).expect("live");
    (l.location.x, l.location.y, l.size.width, l.size.height)
  };
  assert_eq!(rect(&dom, container), (0.0, 0.0, 60.0, 80.0));
  assert_eq!(rect(&dom, fixed), (0.0, 0.0, 0.0, 0.0));
  assert!(
    dom.text_block_size(container).is_none(),
    "a skipped container lays out no paragraph at all"
  );
  dom.set_inline_style(container, "");
  dom.layout();
  let _ = text;
  assert_eq!(
    dom.text_block_size(container).map(|s| (s.width, s.height)),
    Some((32.0, 16.0)),
    "revealing the container lays its text back out",
  );
}

#[test]
fn content_visibility_auto_establishes_the_fixed_containing_block() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; }
         .host { display: flex; width: 300px; height: 200px; margin-left: 100px;
                 margin-top: 50px; }
         .cv { content-visibility: auto; }
         .fixed { position: fixed; left: 10px; top: 20px; width: 30px; height: 40px; }",
  );
  let root = h.doc.root;
  let plain = h.doc.el(root, ".host");
  let plain_fixed = h.doc.el(plain, ".fixed");
  let cv = h.doc.el(root, ".host.cv");
  let cv_fixed = h.doc.el(cv, ".fixed");
  h.doc.dom.layout_with_relevance();

  assert_eq!(h.rect(plain_fixed), (-90.0, -30.0, 30.0, 40.0));
  assert_eq!(h.rect(cv_fixed), (10.0, 20.0, 30.0, 40.0));

  h.doc.dom.set_viewport(800.0, 40.0);
  h.doc.dom.layout_with_relevance();
  assert_eq!(
    h.rect(cv_fixed),
    (0.0, 0.0, 0.0, 0.0),
    "a skipped box lays out no descendant, hoisted or not",
  );
}

#[test]
fn contained_boundary_relayout_refreshes_scrollable_content_size() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 200px; align-items: flex-start; }
         .scroll { display: flex; flex-direction: column; contain: strict; overflow: hidden;
                   width: 80px; height: 80px; align-items: flex-start; }
         .child { width: 40px; height: 30px; flex-shrink: 0; }",
  );
  let root = h.doc.root;
  let scroll = h.doc.el(root, ".scroll");
  let child = h.doc.el(scroll, ".child");
  h.layout();

  let content_height = |harness: &Harness, id: NodeId| {
    harness
      .doc
      .dom
      .rounded_layout(id)
      .expect("live")
      .content_size
      .height
  };
  assert_eq!(h.rect(scroll), (0.0, 0.0, 80.0, 80.0));
  assert_eq!(content_height(&h, scroll), 80.0);

  h.doc.set_inline(child, "height: 120px");
  h.layout();

  assert_eq!(h.rect(scroll), (0.0, 0.0, 80.0, 80.0));
  assert_eq!(content_height(&h, scroll), 120.0);
  assert_eq!(
    h.doc.dom.rounded_layout(child).expect("live").size.height,
    120.0,
    "the boundary interior actually re-laid-out",
  );
}

#[test]
fn layout_contained_visible_boundary_excludes_descendant_scrollable_overflow() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 200px; align-items: flex-start; }
         .scroll { display: flex; flex-direction: column; contain: strict; overflow: visible;
                   width: 80px; height: 80px; align-items: flex-start; }
         .child { width: 40px; height: 120px; flex-shrink: 0; }",
  );
  let root = h.doc.root;
  let scroll = h.doc.el(root, ".scroll");
  let child = h.doc.el(scroll, ".child");
  h.layout();

  assert_eq!(
    h.doc.dom.rounded_layout(child).expect("live").size.height,
    120.0,
    "the descendant is laid out (only its overflow is ink-only)",
  );
  assert_eq!(
    h.doc
      .dom
      .rounded_layout(scroll)
      .expect("live")
      .content_size
      .height,
    80.0,
    "layout containment + overflow:visible excludes descendant overflow",
  );
}

#[test]
fn boundary_scrollable_overflow_is_consistent_across_incremental_and_cold_layout() {
  let mut h = Harness::new(
    "page { display: flex; flex-direction: column; width: 80px; height: 80px;
                align-items: flex-start; }
         .boundary { display: flex; flex-direction: column; contain: strict; overflow: hidden;
                     width: 60px; height: 60px; align-items: flex-start; }
         .child { width: 40px; height: 30px; flex-shrink: 0; }",
  );
  let root = h.doc.root;
  let boundary = h.doc.el(root, ".boundary");
  let child = h.doc.el(boundary, ".child");
  h.layout();

  let content_h = |harness: &Harness, id: NodeId| {
    harness
      .doc
      .dom
      .rounded_layout(id)
      .expect("live")
      .content_size
      .height
  };
  assert_eq!(content_h(&h, boundary), 60.0);
  assert_eq!(content_h(&h, root), 80.0);

  h.doc.set_inline(child, "height: 120px");
  h.layout();
  assert_eq!(
    content_h(&h, boundary),
    120.0,
    "incremental: the boundary tracks its interior scroll range",
  );
  assert_eq!(
    content_h(&h, root),
    80.0,
    "incremental: the boundary is trapped, so the root stays at its border box",
  );

  h.force_full_layout_through_viewport_change();
  assert_eq!(
    content_h(&h, boundary),
    120.0,
    "cold: the boundary tracks its interior scroll range",
  );
  assert_eq!(
    content_h(&h, root),
    80.0,
    "cold: the boundary is trapped, so the root matches the incremental path",
  );
}

#[test]
fn mutation_inside_a_skipped_container_is_deferred_until_reveal() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 200px; }
         .hidden { display: flex; content-visibility: hidden;
                   contain-intrinsic-size: 40px 30px; width: 40px; height: 30px; }
         .child { width: 20px; height: 20px; }",
  );
  let root = h.doc.root;
  let hidden = h.doc.el(root, ".hidden");
  let child = h.doc.el(hidden, ".child");
  h.layout();

  assert_eq!(h.rect(hidden), (0.0, 0.0, 40.0, 30.0));

  h.doc.set_inline(child, "width: 30px; height: 20px");
  h.layout();
  assert_eq!(h.rect(hidden), (0.0, 0.0, 40.0, 30.0));
  assert_eq!(h.rect(child), (0.0, 0.0, 0.0, 0.0));

  h.doc.set_inline(hidden, "content-visibility: visible");
  h.layout();
  assert_eq!(h.rect(child), (0.0, 0.0, 30.0, 20.0));
}

#[test]
fn a_box_moved_under_a_skipped_box_loses_its_geometry_without_a_root_pass() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 200px; align-items: flex-start; }
         .strict { display: flex; contain: strict; width: 60px; height: 40px;
                   align-items: flex-start; }
         .hidden { display: flex; content-visibility: hidden;
                   contain-intrinsic-size: 40px 30px; width: 40px; height: 30px; }
         .moved { width: 25px; height: 15px; }",
  );
  let root = h.doc.root;
  let strict = h.doc.el(root, "view.strict");
  let moved = h.doc.el(strict, "view.moved");
  let hidden = h.doc.el(root, "view.hidden");
  h.layout();
  assert_eq!(h.rect(moved), (0.0, 0.0, 25.0, 15.0));

  h.doc.dom.append_child(hidden, moved);
  h.layout();

  assert_eq!(
    h.rect(moved),
    (0.0, 0.0, 0.0, 0.0),
    "the parked skipped box hid what arrived under it, and the rounding \
         walk it owns reached the arrival",
  );
  assert_eq!(
    h.rect(hidden),
    (60.0, 0.0, 40.0, 30.0),
    "and the skipped box itself is the same box it was",
  );
  h.doc.set_inline(hidden, "content-visibility: visible");
  h.layout();
  assert_eq!(
    h.rect(moved),
    (0.0, 0.0, 25.0, 15.0),
    "the reveal lays the contents the cached skip hid",
  );
}

#[test]
fn a_parked_skipped_box_inside_a_parked_boundary_matches_a_full_relayout() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 200px; align-items: flex-start; }
         .strict { display: flex; flex-direction: column; contain: strict;
                   width: 120px; height: 90px; align-items: flex-start; }
         .hidden { display: flex; content-visibility: hidden;
                   contain-intrinsic-size: 40px 30px; width: 40px; height: 30px; }
         .leaf { width: 20px; height: 20px; }",
  );
  let root = h.doc.root;
  let strict = h.doc.el(root, "view.strict");
  let sibling = h.doc.el(strict, "view.leaf");
  let hidden = h.doc.el(strict, "view.hidden");
  let inner = h.doc.el(hidden, "view.leaf");
  let ids = [root, strict, sibling, hidden, inner];
  h.layout();
  assert_eq!(h.rect(inner), (0.0, 0.0, 0.0, 0.0));

  h.doc.set_inline(inner, "width: 33px");
  h.doc.set_inline(sibling, "width: 24px");
  h.layout();
  let incremental = h.layouts_of(&ids);
  assert_eq!(h.rect(sibling), (0.0, 0.0, 24.0, 20.0), "the sibling moved");
  assert_eq!(
    h.rect(inner),
    (0.0, 0.0, 0.0, 0.0),
    "the skipped box's contents stayed hidden through both parks",
  );

  h.force_full_layout_through_viewport_change();
  assert_eq!(incremental, h.layouts_of(&ids), "incremental == full");
}

#[test]
fn idle_frames_are_skipped_and_stay_idempotent() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 100px; }
         .a { flex-grow: 1; height: 20px; }
         .fixed { position: fixed; left: 5px; top: 7px; width: 10px; height: 12px; }",
  );
  let root = h.doc.root;
  let a = h.doc.el(root, ".a");
  let fixed = h.doc.el(root, ".fixed");
  let ids = [root, a, fixed];
  h.layout();
  let snapshot = h.layouts_of(&ids);

  h.layout();
  h.layout();
  assert_eq!(h.layouts_of(&ids), snapshot, "idle passes are idempotent");

  h.doc.set_inline(a, "flex-grow: 0; width: 40px");
  h.layout();
  assert_eq!(
    h.rect(a).2,
    40.0,
    "a mutation after idle frames still relayouts"
  );
}

#[test]
fn incremental_boundary_relayout_matches_a_full_relayout() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; }
         .spacer { width: 137px; height: 40px; }
         .boundary { display: flex; contain: strict; width: 200px; height: 100px;
                     align-items: flex-start; }
         .a { width: 30px; height: 20px; }
         .b { width: 40px; height: 25px; }",
  );
  let root = h.doc.root;
  let spacer = h.doc.el(root, ".spacer");
  let boundary = h.doc.el(root, ".boundary");
  let a = h.doc.el(boundary, ".a");
  let b = h.doc.el(boundary, ".b");
  let ids = [root, spacer, boundary, a, b];
  h.layout();

  h.doc.set_inline(a, "width: 55px");
  h.layout();
  let incremental = h.layouts_of(&ids);
  assert_eq!(h.rect(a).2, 55.0, "the interior actually changed");
  assert_eq!(h.rect(b).0, 55.0, "the sibling shifted with it");

  h.force_full_layout_through_viewport_change();
  assert_eq!(incremental, h.layouts_of(&ids), "incremental == full");
}

#[test]
fn incremental_relayout_matches_full_under_fractional_device_pixels() {
  let mut h = Harness::with_device(
    "page { display: flex; width: 400px; height: 300px; }
         .spacer { width: 37.5px; height: 20.5px; }
         .boundary { display: flex; contain: strict; width: 121.5px; height: 80px;
                     align-items: flex-start; }
         .a { width: 20.5px; height: 15.5px; }
         .b { width: 30.5px; height: 18.5px; }",
    device_with(400.0, 300.0, 2.0, PrefersColorScheme::Light),
  );
  let root = h.doc.root;
  let spacer = h.doc.el(root, ".spacer");
  let boundary = h.doc.el(root, ".boundary");
  let a = h.doc.el(boundary, ".a");
  let b = h.doc.el(boundary, ".b");
  let ids = [root, spacer, boundary, a, b];
  h.layout();

  h.doc.set_inline(a, "width: 44.5px");
  h.layout();
  let incremental = h.layouts_of(&ids);

  h.force_full_layout_through_viewport_change();
  assert_eq!(
    incremental,
    h.layouts_of(&ids),
    "fractional incremental rounding must equal a full re-round"
  );
}

#[test]
fn nested_parked_boundaries_incremental_matches_full() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; }
         .outer { display: flex; contain: strict; width: 300px; height: 200px;
                  align-items: flex-start; }
         .inner { display: flex; contain: strict; width: 120px; height: 80px;
                  align-items: flex-start; }
         .x { width: 30px; height: 20px; }
         .sib { width: 40px; height: 25px; }",
  );
  let root = h.doc.root;
  let outer = h.doc.el(root, ".outer");
  let inner = h.doc.el(outer, ".inner");
  let x = h.doc.el(inner, ".x");
  let sib = h.doc.el(outer, ".sib");
  let ids = [root, outer, inner, x, sib];
  h.layout();

  h.doc.set_inline(x, "width: 55px");
  h.doc.set_inline(sib, "width: 60px");
  h.layout();
  let incremental = h.layouts_of(&ids);
  assert_eq!(h.rect(x).2, 55.0, "the inner interior changed");
  assert_eq!(h.rect(sib).2, 60.0, "the outer sibling changed");

  h.force_full_layout_through_viewport_change();
  assert_eq!(
    incremental,
    h.layouts_of(&ids),
    "nested incremental == full"
  );
}

#[test]
fn incremental_relayout_reanchors_a_hoisted_node_inside_a_boundary() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; }
         .boundary { display: flex; contain: strict; width: 400px; height: 200px;
                     align-items: flex-start; }
         .filler { width: 20px; height: 30px; }
         .cb { display: flex; width: 120px; height: 100px; transform: translateX(0px);
               align-items: flex-start; }
         .mid { display: flex; width: 60px; height: 60px; }
         .fixed { position: fixed; left: 8px; top: 6px; width: 12px; height: 10px; }",
  );
  let root = h.doc.root;
  let boundary = h.doc.el(root, ".boundary");
  let filler = h.doc.el(boundary, ".filler");
  let cb = h.doc.el(boundary, ".cb");
  let mid = h.doc.el(cb, ".mid");
  let fixed = h.doc.el(mid, ".fixed");
  let ids = [root, boundary, filler, cb, mid, fixed];
  h.layout();

  h.doc.set_inline(filler, "width: 50px");
  h.layout();
  let incremental = h.layouts_of(&ids);

  h.force_full_layout_through_viewport_change();
  assert_eq!(
    incremental,
    h.layouts_of(&ids),
    "hoisted re-anchor incremental == full"
  );
}

#[test]
fn a_box_hoisted_to_a_grid_is_laid_out_in_the_area_it_names() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 600px; align-items: flex-start; }
         .grid { display: grid; position: relative; width: 200px; height: 200px;
                 padding: 5px; border: 2px solid;
                 grid-template-columns: 100px 100px; grid-template-rows: 100px 100px; }
         .item { display: flex; grid-column: 2; grid-row: 1; }
         .span { position: absolute; grid-column: 1 / 3; grid-row: 2; inset: 0; }
         .auto { position: absolute; inset: 0; }
         .half { position: absolute; grid-column: 1 / 3; top: 0; width: 50%; height: 100%; }",
  );
  let root = h.doc.root;
  let grid = h.doc.el(root, ".grid");
  let item = h.doc.el(grid, ".item");
  let span = h.doc.el(item, ".span");
  let auto = h.doc.el(item, ".auto");
  let half = h.doc.el(item, ".half");
  h.layout();

  assert_eq!(h.rect(item), (107.0, 7.0, 100.0, 100.0));
  assert_eq!(h.rect(span), (-100.0, 100.0, 200.0, 105.0));
  assert_eq!(h.rect(auto), (-105.0, -5.0, 210.0, 210.0));
  assert_eq!(h.rect(half), (0.0, -5.0, 100.0, 210.0));
}

#[test]
fn contents_children_compete_in_the_container_order_sort() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 100px; }
         .wrap { display: contents; }
         .cell { display: flex; width: 100px; height: 100px; }
         .o0 { order: 0; } .o1 { order: 1; } .o2 { order: 2; } .o3 { order: 3; }",
  );
  let root = h.doc.root;
  let second = h.doc.el(root, "view.cell.o2");
  let wrap = h.doc.el(root, "view.wrap");
  let inner_first = h.doc.el(wrap, "view.cell.o1");
  let inner_last = h.doc.el(wrap, "view.cell.o3");
  let leading = h.doc.el(root, "view.cell.o0");
  h.layout();
  assert_eq!(h.rect(leading).0, 0.0);
  assert_eq!(h.rect(inner_first).0, 100.0);
  assert_eq!(h.rect(second).0, 200.0);
  assert_eq!(h.rect(inner_last).0, 300.0);
}

#[test]
fn text_children_of_contents_measure_as_container_items() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 100px;
                font-family: Ahem; font-size: 20px; }
         .wrap { display: contents; }
         .cell { display: flex; width: 100px; height: 100px; }",
  );
  h.doc.define_lynx_text("text");
  h.doc.dom.register_fonts(FontBlob::from_static(AHEM));
  let root = h.doc.root;
  let wrap = h.doc.el(root, "view.wrap");
  let label = h.doc.el(wrap, "text.label");
  let text = h.doc.dom.create_text_node("hi");
  h.doc.dom.append_child(label, text);
  let after = h.doc.el(root, "view.cell");
  h.layout();
  let label_rect = dom_rect(&h.doc.dom, label);
  assert_eq!((label_rect.0, label_rect.2), (0.0, 40.0));
  assert_eq!(h.rect(after).0, 40.0);
}

#[test]
fn absolute_child_of_contents_anchors_to_the_box_ancestor() {
  let mut h = Harness::new(
    "page { display: flex; position: relative; width: 800px; height: 600px; }
         .wrap { display: contents; position: relative; }
         .abs { display: flex; position: absolute; left: 10px; top: 20px;
                width: 50px; height: 50px; }",
  );
  let root = h.doc.root;
  let wrap = h.doc.el(root, "view.wrap");
  let abs = h.doc.el(wrap, "view.abs");
  h.layout();
  assert_eq!(h.rect(abs), (10.0, 20.0, 50.0, 50.0));
  assert_eq!(h.rect(wrap), (0.0, 0.0, 0.0, 0.0));
}

#[test]
fn a_parked_boundary_that_flips_to_contents_is_dropped_gracefully() {
  let mut h = Harness::new(
    "page { display: flex; width: 800px; height: 100px; }
         .boundary { display: flex; contain: strict; width: 100px; height: 100px; }
         .inner { display: flex; width: 50px; height: 50px; }
         .cell { display: flex; width: 100px; height: 100px; }",
  );
  let root = h.doc.root;
  let boundary = h.doc.el(root, "view.boundary");
  h.doc.set_inline(boundary, "contain: strict");
  let inner = h.doc.el(boundary, "view.inner");
  let text = h.doc.dom.create_text_node("a");
  h.doc.dom.append_child(inner, text);
  let after = h.doc.el(root, "view.cell");
  h.layout();
  assert_eq!(h.rect(after).0, 100.0);

  h.doc.dom.set_text_node_data(text, "bb");
  h.doc
    .set_inline(boundary, "contain: strict; display: contents");
  h.layout();
  assert_eq!(h.rect(inner), (0.0, 0.0, 50.0, 50.0));
  assert_eq!(h.rect(after).0, 50.0);
}

#[test]
fn hoisted_boxes_rank_in_the_dissolved_sibling_space() {
  let mut h = Harness::new(
    "page { display: flex; position: relative; width: 800px; height: 100px; }
         .wrap { display: contents; }
         .cell { display: flex; width: 100px; height: 100px; }
         .fixed { display: flex; position: fixed; left: 0; top: 0;
                  width: 50px; height: 50px; }",
  );
  let root = h.doc.root;
  let wrap = h.doc.el(root, "view.wrap");
  let sibling = h.doc.el(wrap, "view.cell");
  let fixed = h.doc.el(wrap, "view.fixed");
  h.layout();
  assert_eq!(h.layout_of(sibling).order, 0);
  assert_eq!(h.layout_of(fixed).order, 1);
}

#[test]
fn hoisted_rank_counts_negative_order_siblings_after_the_target() {
  let mut h = Harness::new(
    "page { display: flex; position: relative; width: 800px; height: 100px; }
         .wrap { display: contents; }
         .cell { display: flex; width: 100px; height: 100px; }
         .neg { order: -1; }
         .fixed { display: flex; position: fixed; left: 0; top: 0;
                  width: 50px; height: 50px; }",
  );
  let root = h.doc.root;
  let cell = h.doc.el(root, "view.cell");
  let wrap = h.doc.el(root, "view.wrap");
  let fixed = h.doc.el(wrap, "view.fixed");
  let neg = h.doc.el(wrap, "view.cell.neg");
  h.layout();
  assert_eq!(h.layout_of(neg).order, 0);
  assert_eq!(h.layout_of(cell).order, 1);
  assert_eq!(h.layout_of(fixed).order, 2);
}

#[test]
fn hoisted_rank_resolves_through_nested_contents_levels() {
  let mut h = Harness::new(
    "page { display: flex; position: relative; width: 800px; height: 100px; }
         .wrap { display: contents; }
         .cell { display: flex; width: 100px; height: 100px; }
         .fixed { display: flex; position: fixed; left: 0; top: 0;
                  width: 50px; height: 50px; }",
  );
  let root = h.doc.root;
  let sibling = h.doc.el(root, "view.cell");
  let outer = h.doc.el(root, "view.wrap");
  let inner = h.doc.el(outer, "view.wrap");
  let fixed = h.doc.el(inner, "view.fixed");
  h.layout();
  assert_eq!(h.layout_of(sibling).order, 0);
  assert_eq!(h.layout_of(fixed).order, 1);
}

fn client_rect(dom: &crate::tree::document::Document, id: NodeId) -> Option<(f32, f32, f32, f32)> {
  dom.bounding_client_rect(id).map(|rect| {
    (
      rect.origin.x,
      rect.origin.y,
      rect.size.width,
      rect.size.height,
    )
  })
}

#[test]
fn bounding_client_rect_telescopes_nested_offset_boxes() {
  let mut h = Harness::new(
    "page { display: flex; width: 400px; height: 300px; }
         .parent { display: flex; position: relative; left: 10px; top: 10px;
                   width: 200px; height: 200px; }
         .child { display: flex; position: relative; left: 30px; top: 20px;
                  width: 50px; height: 40px; }",
  );
  let root = h.doc.root;
  let parent = h.doc.el(root, "view.parent");
  let child = h.doc.el(parent, "view.child");
  h.layout();

  assert_eq!(
    client_rect(&h.doc.dom, parent),
    Some((10.0, 10.0, 200.0, 200.0))
  );
  assert_eq!(h.rect(child), (30.0, 20.0, 50.0, 40.0));
  assert_eq!(
    client_rect(&h.doc.dom, child),
    Some((40.0, 30.0, 50.0, 40.0))
  );
}

#[test]
fn a_transform_never_moves_the_bounding_client_rect() {
  let mut h = Harness::new(
    "page { display: flex; width: 400px; height: 300px; }
         .parent { display: flex; width: 200px; height: 200px; }
         .child { display: flex; width: 50px; height: 40px; }",
  );
  let root = h.doc.root;
  let parent = h.doc.el(root, "view.parent");
  let child = h.doc.el(parent, "view.child");
  h.layout();
  let before = client_rect(&h.doc.dom, child);
  assert_eq!(before, Some((0.0, 0.0, 50.0, 40.0)));

  h.doc.set_inline(child, "transform: rotate(45deg)");
  h.layout();
  assert_eq!(client_rect(&h.doc.dom, child), before);

  h.doc.set_inline(parent, "transform: rotate(45deg)");
  h.layout();
  assert_eq!(client_rect(&h.doc.dom, child), before);
}

#[test]
fn bounding_client_rect_subtracts_ancestor_scroll_offsets_but_not_its_own() {
  let mut h = Harness::new(
    "page { display: flex; width: 400px; height: 300px; }
         .scroller { display: flex; flex-direction: column; overflow: scroll;
                     margin-left: 20px; margin-top: 10px;
                     width: 100px; height: 100px; }
         .tall { display: flex; flex-shrink: 0; width: 80px; height: 400px; }",
  );
  let root = h.doc.root;
  let scroller = h.doc.el(root, "view.scroller");
  let child = h.doc.el(scroller, "view.tall");
  h.layout();
  assert_eq!(
    client_rect(&h.doc.dom, scroller),
    Some((20.0, 10.0, 100.0, 100.0))
  );
  assert_eq!(
    client_rect(&h.doc.dom, child),
    Some((20.0, 10.0, 80.0, 400.0))
  );

  assert_eq!(
    h.doc
      .dom
      .scroll_to(scroller, euclid::default::Vector2D::new(0.0, 50.0)),
    euclid::default::Vector2D::new(0.0, 50.0)
  );
  assert_eq!(
    client_rect(&h.doc.dom, child),
    Some((20.0, -40.0, 80.0, 400.0)),
    "the child moves by exactly the scroll offset",
  );
  assert_eq!(
    client_rect(&h.doc.dom, scroller),
    Some((20.0, 10.0, 100.0, 100.0)),
    "scrolling a container never moves the container",
  );

  h.doc
    .dom
    .scroll_to(scroller, euclid::default::Vector2D::new(0.0, 300.0));
  assert_eq!(
    client_rect(&h.doc.dom, child),
    Some((20.0, -290.0, 80.0, 400.0))
  );
}

#[test]
fn an_out_of_flow_box_follows_only_its_containing_blocks_scroll() {
  let mut h = Harness::new(
    "page { display: flex; position: relative; width: 400px; height: 300px; }
         .scroller { display: flex; flex-direction: column; overflow: scroll;
                     width: 100px; height: 100px; }
         .anchored { position: relative; }
         .tall { display: flex; flex-shrink: 0; width: 80px; height: 400px; }
         .abs { display: flex; position: absolute; left: 5px; top: 5px;
                width: 20px; height: 20px; }",
  );
  let root = h.doc.root;
  let scroller = h.doc.el(root, "view.scroller");
  let escaping = h.doc.el(scroller, "view.abs");
  h.doc.el(scroller, "view.tall");
  let anchored_scroller = h.doc.el(root, "view.scroller.anchored");
  let anchored = h.doc.el(anchored_scroller, "view.abs");
  h.doc.el(anchored_scroller, "view.tall");
  h.layout();

  assert_eq!(
    client_rect(&h.doc.dom, escaping),
    Some((5.0, 5.0, 20.0, 20.0))
  );
  let anchored_before = client_rect(&h.doc.dom, anchored);
  assert_eq!(anchored_before, Some((105.0, 5.0, 20.0, 20.0)));

  h.doc
    .dom
    .scroll_to(scroller, euclid::default::Vector2D::new(0.0, 50.0));
  h.doc
    .dom
    .scroll_to(anchored_scroller, euclid::default::Vector2D::new(0.0, 50.0));

  assert_eq!(
    client_rect(&h.doc.dom, escaping),
    Some((5.0, 5.0, 20.0, 20.0)),
    "the page is its containing block, so the scroller between does not move it",
  );
  assert_eq!(
    client_rect(&h.doc.dom, anchored),
    Some((105.0, -45.0, 20.0, 20.0)),
    "its own containing block scrolled, so it scrolled",
  );
}

#[test]
fn a_fixed_box_inside_a_scroller_never_moves() {
  let mut h = Harness::new(
    "page { display: flex; position: relative; width: 400px; height: 300px; }
         .scroller { display: flex; flex-direction: column; overflow: scroll;
                     margin-left: 20px; width: 100px; height: 100px; }
         .tall { display: flex; flex-shrink: 0; width: 80px; height: 400px; }
         .fixed { display: flex; position: fixed; left: 7px; top: 9px;
                  width: 30px; height: 30px; }",
  );
  let root = h.doc.root;
  let scroller = h.doc.el(root, "view.scroller");
  let fixed = h.doc.el(scroller, "view.fixed");
  h.doc.el(scroller, "view.tall");
  h.layout();
  assert_eq!(client_rect(&h.doc.dom, fixed), Some((7.0, 9.0, 30.0, 30.0)));

  h.doc
    .dom
    .scroll_to(scroller, euclid::default::Vector2D::new(0.0, 60.0));
  assert_eq!(
    client_rect(&h.doc.dom, fixed),
    Some((7.0, 9.0, 30.0, 30.0)),
    "a viewport-anchored box is on no scroller's chain",
  );
}

#[test]
fn a_box_less_or_detached_element_has_no_bounding_client_rect() {
  let mut h = Harness::new(
    "page { display: flex; width: 400px; height: 300px; }
         .gone { display: none; }
         .through { display: contents; }
         .cell { display: flex; width: 40px; height: 40px; }",
  );
  let root = h.doc.root;
  let gone = h.doc.el(root, "view.gone");
  let through = h.doc.el(root, "view.through");
  let inside_through = h.doc.el(through, "view.cell");
  let removed = h.doc.el(root, "view.cell");
  let removed_child = h.doc.el(removed, "view.cell");
  let never_attached = h.doc.dom.create_element("view");
  h.layout();

  assert_eq!(client_rect(&h.doc.dom, gone), None, "display: none");
  assert_eq!(client_rect(&h.doc.dom, through), None, "display: contents");
  assert_eq!(
    client_rect(&h.doc.dom, inside_through),
    Some((0.0, 0.0, 40.0, 40.0)),
    "a contents box contributes no offset, but its children still have one",
  );
  assert_eq!(client_rect(&h.doc.dom, never_attached), None);

  assert_eq!(
    client_rect(&h.doc.dom, removed_child),
    Some((40.0, 0.0, 40.0, 40.0))
  );

  h.doc.dom.remove_element(removed);
  assert_eq!(
    client_rect(&h.doc.dom, removed),
    None,
    "a detached subtree answers nothing, as a disconnected element does on the web",
  );
  assert_eq!(
    client_rect(&h.doc.dom, removed_child),
    None,
    "including a box inside it, whose walk runs off the top of that subtree",
  );
}

#[test]
fn a_hidden_but_laid_out_box_reports_its_real_rect() {
  let mut h = Harness::new(
    "page { display: flex; width: 400px; height: 300px; }
         .cell { display: flex; width: 40px; height: 40px; }
         .invisible { visibility: hidden; }",
  );
  let root = h.doc.root;
  h.doc.el(root, "view.cell");
  let hidden = h.doc.el(root, "view.cell.invisible");
  h.layout();

  assert_eq!(
    client_rect(&h.doc.dom, hidden),
    Some((40.0, 0.0, 40.0, 40.0)),
    "the rect comes from layout, not from the paint order",
  );
}

#[test]
fn bounding_client_rect_is_the_border_box_of_a_padded_text_element() {
  let mut h = Harness::new(
    "page { display: flex; align-items: flex-start; width: 400px; height: 300px;
                font-family: Ahem; font-size: 20px; }
         .label { padding: 10px; margin-left: 30px; }",
  );
  h.doc.define_lynx_text("text");
  assert_eq!(h.doc.dom.register_fonts(FontBlob::from_static(AHEM)), 1);
  let root = h.doc.root;
  let label = h.doc.el(root, "text.label");
  let run = h.doc.dom.create_text_node("hi");
  h.doc.dom.append_child(label, run);
  h.layout();

  let (ink_width, ink_height) = text_ink(&h.doc.dom, label);
  assert_eq!((ink_width, ink_height), (40.0, 20.0));
  assert_eq!(
    client_rect(&h.doc.dom, label),
    Some((30.0, 0.0, 60.0, 40.0)),
    "the border box, not the content box the paragraph sits in",
  );
}

#[test]
fn bounding_client_rect_never_runs_a_pending_layout() {
  let mut h = Harness::new(
    "page { display: flex; width: 400px; height: 300px; }
         .cell { display: flex; width: 40px; height: 40px; }",
  );
  let root = h.doc.root;
  let cell = h.doc.el(root, "view.cell");
  h.layout();
  assert_eq!(client_rect(&h.doc.dom, cell), Some((0.0, 0.0, 40.0, 40.0)));

  h.doc.set_inline(cell, "margin-left: 25px");
  assert_eq!(
    client_rect(&h.doc.dom, cell),
    Some((0.0, 0.0, 40.0, 40.0)),
    "a mutation the pipeline has not seen changes nothing",
  );

  h.layout();
  assert_eq!(client_rect(&h.doc.dom, cell), Some((25.0, 0.0, 40.0, 40.0)));
}

const LANES: &str = "page { display: flex; align-items: flex-start;
                            width: 400px; height: 400px; }
     .lanes { display: grid-lanes; width: 200px; gap: 10px; fit-tolerance: 0;
              grid-template-columns: repeat(2, minmax(0, 1fr)); }";

#[test]
fn grid_lanes_stacks_items_into_the_shortest_lane() {
  let mut h = Harness::new(LANES);
  let root = h.doc.root;
  let lanes = h.doc.el(root, "view.lanes");
  let items = [30.0, 50.0, 20.0, 60.0, 40.0, 10.0]
    .into_iter()
    .map(|height| {
      let item = h.doc.el(lanes, "view");
      h.doc.set_inline(item, &format!("height: {height}px"));
      item
    })
    .collect::<Vec<_>>();
  h.layout();

  for (index, expected) in [
    (0.0, 0.0, 95.0, 30.0),
    (105.0, 0.0, 95.0, 50.0),
    (0.0, 40.0, 95.0, 20.0),
    (105.0, 60.0, 95.0, 60.0),
    (0.0, 70.0, 95.0, 40.0),
    (0.0, 120.0, 95.0, 10.0),
  ]
  .into_iter()
  .enumerate()
  {
    assert_eq!(h.rect(items[index]), expected, "item {index}");
  }
  assert_eq!(h.rect(lanes), (0.0, 0.0, 200.0, 130.0));
}

#[test]
fn grid_lanes_reads_a_var_substituted_track_list() {
  let mut h = Harness::new(
    "page { display: flex; align-items: flex-start; width: 400px; height: 400px; }
         .lanes { display: grid-lanes; width: 200px; gap: 10px; fit-tolerance: 0;
                  --n: 2;
                  grid-template-columns: repeat(var(--n), minmax(0, 1fr)); }",
  );
  let root = h.doc.root;
  let lanes = h.doc.el(root, "view.lanes");
  let items = [30.0, 50.0, 20.0]
    .into_iter()
    .map(|height| {
      let item = h.doc.el(lanes, "view");
      h.doc.set_inline(item, &format!("height: {height}px"));
      item
    })
    .collect::<Vec<_>>();
  h.layout();

  assert_eq!(
    h.doc.value(lanes, "grid-template-columns"),
    "repeat(2, minmax(0px, 1fr))",
    "the substituted count reaches the computed track list",
  );
  assert_eq!(h.rect(items[0]), (0.0, 0.0, 95.0, 30.0));
  assert_eq!(h.rect(items[1]), (105.0, 0.0, 95.0, 50.0));
  assert_eq!(h.rect(items[2]), (0.0, 40.0, 95.0, 20.0));
}

#[test]
fn grid_lanes_full_span_item_levels_every_lane() {
  let mut h = Harness::new(LANES);
  let root = h.doc.root;
  let lanes = h.doc.el(root, "view.lanes");
  let first = h.doc.el(lanes, "view");
  h.doc.set_inline(first, "height: 30px");
  let second = h.doc.el(lanes, "view");
  h.doc.set_inline(second, "height: 50px");
  let full = h.doc.el(lanes, "view");
  h.doc.set_inline(full, "grid-column: 1 / -1; height: 20px");
  let fourth = h.doc.el(lanes, "view");
  h.doc.set_inline(fourth, "height: 15px");
  let fifth = h.doc.el(lanes, "view");
  h.doc.set_inline(fifth, "height: 25px");
  h.layout();

  assert_eq!(h.rect(first), (0.0, 0.0, 95.0, 30.0));
  assert_eq!(h.rect(second), (105.0, 0.0, 95.0, 50.0));
  assert_eq!(h.rect(full), (0.0, 60.0, 200.0, 20.0));
  assert_eq!(h.rect(fourth), (0.0, 90.0, 95.0, 15.0));
  assert_eq!(h.rect(fifth), (105.0, 90.0, 95.0, 25.0));
  assert_eq!(h.rect(lanes), (0.0, 0.0, 200.0, 115.0));
}

#[test]
fn grid_lanes_scroll_extent_is_the_stacking_range_beyond_the_scrollport() {
  let mut h = Harness::new(
    "page { display: flex; align-items: flex-start; width: 400px; height: 400px; }
         .lanes { display: grid-lanes; width: 200px; height: 100px; overflow-y: scroll;
                  gap: 10px; fit-tolerance: 0;
                  grid-template-columns: repeat(2, minmax(0, 1fr)); }",
  );
  let root = h.doc.root;
  let lanes = h.doc.el(root, "view.lanes");
  for height in [30.0, 50.0, 20.0, 60.0, 40.0, 10.0] {
    let item = h.doc.el(lanes, "view");
    h.doc.set_inline(item, &format!("height: {height}px"));
  }
  h.layout();

  let scroll_box = h
    .doc
    .dom
    .scroll_box(lanes)
    .expect("the lanes container scrolls");
  assert_eq!(scroll_box.scrollport.height, 100.0);
  assert_eq!(scroll_box.scroll_size.height, 130.0, "the stacking range");
  assert_eq!(scroll_box.max_offset().y, 30.0);
}

#[test]
fn row_grid_lanes_stack_along_the_inline_axis_and_scroll_there() {
  let mut h = Harness::new(
    "page { display: flex; align-items: flex-start; width: 400px; height: 400px; }
         .lanes { display: grid-lanes; width: 100px; height: 200px; overflow-x: scroll;
                  gap: 10px; fit-tolerance: 0;
                  grid-template-rows: repeat(2, minmax(0, 1fr)); }",
  );
  let root = h.doc.root;
  let lanes = h.doc.el(root, "view.lanes");
  let items = [30.0, 50.0, 20.0, 60.0, 40.0, 10.0]
    .into_iter()
    .map(|width| {
      let item = h.doc.el(lanes, "view");
      h.doc.set_inline(item, &format!("width: {width}px"));
      item
    })
    .collect::<Vec<_>>();
  h.layout();

  for (index, expected) in [
    (0.0, 0.0, 30.0, 95.0),
    (0.0, 105.0, 50.0, 95.0),
    (40.0, 0.0, 20.0, 95.0),
    (60.0, 105.0, 60.0, 95.0),
    (70.0, 0.0, 40.0, 95.0),
    (120.0, 0.0, 10.0, 95.0),
  ]
  .into_iter()
  .enumerate()
  {
    assert_eq!(h.rect(items[index]), expected, "item {index}");
  }
  let scroll_box = h
    .doc
    .dom
    .scroll_box(lanes)
    .expect("the lanes container scrolls");
  assert_eq!(scroll_box.scrollport.width, 100.0);
  assert_eq!(scroll_box.scroll_size.width, 130.0);
  assert_eq!(scroll_box.max_offset().x, 30.0);
}

#[test]
fn grid_lanes_flattens_a_display_contents_wrapper() {
  let mut h = Harness::new(&format!("{LANES} .wrap {{ display: contents; }}"));
  let root = h.doc.root;
  let lanes = h.doc.el(root, "view.lanes");
  let first = h.doc.el(lanes, "view");
  h.doc.set_inline(first, "height: 30px");
  let wrap = h.doc.el(lanes, "view.wrap");
  let wrapped = [50.0, 20.0]
    .into_iter()
    .map(|height| {
      let item = h.doc.el(wrap, "view");
      h.doc.set_inline(item, &format!("height: {height}px"));
      item
    })
    .collect::<Vec<_>>();
  let last = h.doc.el(lanes, "view");
  h.doc.set_inline(last, "height: 60px");
  h.layout();

  assert_eq!(h.rect(first), (0.0, 0.0, 95.0, 30.0));
  assert_eq!(h.rect(wrapped[0]), (105.0, 0.0, 95.0, 50.0));
  assert_eq!(h.rect(wrapped[1]), (0.0, 40.0, 95.0, 20.0));
  assert_eq!(h.rect(last), (105.0, 60.0, 95.0, 60.0));
  assert_eq!(h.rect(lanes), (0.0, 0.0, 200.0, 120.0));
}

#[test]
fn normal_fit_tolerance_resolves_against_the_containers_font_size() {
  for (font_size, third) in [(16.0_f32, (100.0, 20.0)), (40.0_f32, (0.0, 50.0))] {
    let mut h = Harness::new(
      "page { display: flex; align-items: flex-start; width: 400px; height: 400px; }
             .lanes { display: grid-lanes; width: 200px; gap: 0px;
                      grid-template-columns: repeat(2, minmax(0, 1fr)); }",
    );
    let root = h.doc.root;
    let lanes = h.doc.el(root, "view.lanes");
    h.doc
      .set_inline(lanes, &format!("font-size: {font_size}px"));
    let items = [50.0, 20.0, 20.0]
      .into_iter()
      .map(|height| {
        let item = h.doc.el(lanes, "view");
        h.doc.set_inline(item, &format!("height: {height}px"));
        item
      })
      .collect::<Vec<_>>();
    h.layout();

    assert_eq!(
      h.doc.value(lanes, "fit-tolerance"),
      "normal",
      "the tolerance keyword survives to computed-value time",
    );
    assert_eq!(h.rect(items[0]), (0.0, 0.0, 100.0, 50.0), "{font_size}px");
    assert_eq!(h.rect(items[1]), (100.0, 0.0, 100.0, 20.0), "{font_size}px");
    assert_eq!(
      h.rect(items[2]),
      (third.0, third.1, 100.0, 20.0),
      "the third item's lane is decided by a {font_size}px tolerance",
    );
  }
}

#[test]
fn grid_lanes_skips_hidden_and_out_of_flow_children() {
  let mut h = Harness::new(&format!(
    "{LANES} .gone {{ display: none; }}
         .badge {{ position: absolute; left: 0; top: 0; }}"
  ));
  let root = h.doc.root;
  let lanes = h.doc.el(root, "view.lanes");
  let first = h.doc.el(lanes, "view");
  h.doc.set_inline(first, "height: 20px");
  let gone = h.doc.el(lanes, "view.gone");
  h.doc.set_inline(gone, "height: 100px");
  let badge = h.doc.el(lanes, "view.badge");
  h.doc.set_inline(badge, "width: 12px; height: 100px");
  let second = h.doc.el(lanes, "view");
  h.doc.set_inline(second, "height: 20px");
  h.layout();

  assert_eq!(h.rect(first), (0.0, 0.0, 95.0, 20.0));
  assert_eq!(h.rect(second), (105.0, 0.0, 95.0, 20.0));
  assert_eq!(h.rect(gone), (0.0, 0.0, 0.0, 0.0), "a hidden box is zeroed");
  assert_eq!(
    h.rect(lanes),
    (0.0, 0.0, 200.0, 20.0),
    "neither child contributes to the stacking range",
  );
  assert_eq!(h.rect(badge).3, 100.0, "the out-of-flow box is still sized");
}

fn replaced_child(h: &mut Harness, parent: NodeId, spec: &str) -> NodeId {
  let node = h.doc.el(parent, spec);
  h.doc.dom.set_natural_size(
    node,
    crate::layout::NaturalSize::from_size(crate::layout::Size::new(40.0, 20.0)),
  );
  node
}

#[test]
fn a_replaced_item_stretches_and_transfers_inside_a_flex_row() {
  let mut h = Harness::new("page { display: flex; width: 300px; height: 100px; }");
  let root = h.doc.root;
  let item = replaced_child(&mut h, root, "image");
  h.layout();

  assert_eq!(h.rect(item), (0.0, 0.0, 200.0, 100.0));
}

#[test]
fn a_replaced_grid_item_keeps_its_natural_size_until_it_is_told_to_stretch() {
  for (class, expected) in [
    ("image", (0.0, 0.0, 40.0, 20.0)),
    ("image.fill", (0.0, 0.0, 200.0, 200.0)),
  ] {
    let mut h = Harness::new(
      "page { display: grid; width: 400px; height: 400px;
                    grid-template-columns: 200px; grid-template-rows: 200px; }
             .fill { justify-self: stretch; align-self: stretch; }",
    );
    let root = h.doc.root;
    let item = replaced_child(&mut h, root, class);
    h.layout();

    assert_eq!(h.rect(item), expected, "{class}");
  }
}

#[test]
fn a_stretched_replaced_grid_item_transfers_into_an_auto_row() {
  let mut h = Harness::new(
    "page { display: flex; flex-direction: column; align-items: flex-start;
                width: 400px; height: 400px; }
         .grid { display: grid; grid-template-columns: 200px;
                 grid-template-rows: auto; }
         .fill-inline { justify-self: stretch; }",
  );
  let root = h.doc.root;
  let grid = h.doc.el(root, "view.grid");
  let item = replaced_child(&mut h, grid, "image.fill-inline");
  h.layout();

  assert_eq!(h.rect(item), (0.0, 0.0, 200.0, 100.0));
  assert_eq!(h.rect(grid).3, 100.0, "the auto row takes the transfer");
}

#[test]
fn replaced_lanes_items_take_their_lane_width_and_stack_by_the_transferred_height() {
  let mut h = Harness::new(
    "page { display: grid-lanes; width: 200px; fit-tolerance: 0;
                grid-template-columns: repeat(2, 100px); }
         image { justify-self: stretch; }",
  );
  let root = h.doc.root;
  let first = replaced_child(&mut h, root, "image");
  let second = replaced_child(&mut h, root, "image");
  let third = replaced_child(&mut h, root, "image");
  h.layout();

  assert_eq!(h.rect(first), (0.0, 0.0, 100.0, 50.0));
  assert_eq!(h.rect(second), (100.0, 0.0, 100.0, 50.0));
  assert_eq!(h.rect(third), (0.0, 50.0, 100.0, 50.0));
  assert_eq!(h.rect(root).3, 100.0);
}

#[test]
fn normal_alignment_leaves_replaced_lanes_items_at_their_natural_size() {
  let mut h = Harness::new(
    "page { display: grid-lanes; width: 200px; fit-tolerance: 0;
                grid-template-columns: repeat(2, 100px); }",
  );
  let root = h.doc.root;
  let first = replaced_child(&mut h, root, "image");
  let second = replaced_child(&mut h, root, "image");
  let third = replaced_child(&mut h, root, "image");
  h.layout();

  assert_eq!(h.rect(first), (0.0, 0.0, 40.0, 20.0));
  assert_eq!(h.rect(second), (100.0, 0.0, 40.0, 20.0));
  assert_eq!(h.rect(third), (0.0, 20.0, 40.0, 20.0));
  assert_eq!(h.rect(root).3, 40.0);
}

const TOP_LAYER_UA: &str = "
    dialog { display: flex; position: absolute; }
    dialog.modal { position: fixed; }
    ::backdrop { display: flex; position: fixed; inset: 0; }";

fn top_layer_harness(css: &str) -> Harness {
  let mut h = Harness::new(&format!(
    "page {{ display: flex; width: 800px; height: 600px; }} {css}"
  ));
  h.doc.add_ua_css(TOP_LAYER_UA);
  h
}

fn viewport_rect(h: &Harness, id: NodeId) -> (f32, f32, f32, f32) {
  let rect = h
    .doc
    .dom
    .bounding_client_rect(id)
    .expect("a rendered, connected box");
  (
    rect.origin.x,
    rect.origin.y,
    rect.size.width,
    rect.size.height,
  )
}

#[test]
fn a_top_layer_element_is_positioned_against_the_viewport_not_a_transformed_ancestor() {
  let mut h = top_layer_harness(
    ".t { display: flex; transform: translate(5px, 5px); margin-left: 50px; margin-top: 70px;
              width: 200px; height: 200px; }
         .modal { left: 10px; top: 20px; width: 30px; height: 40px; }
         .fixed { display: flex; position: fixed; left: 3px; top: 4px; width: 5px; height: 6px; }",
  );
  let root = h.doc.root;
  let t = h.doc.el(root, "view.t");
  let dialog = h.doc.el(t, "dialog.modal");
  let fixed = h.doc.el(dialog, "view.fixed");
  h.layout();
  assert_eq!(viewport_rect(&h, dialog), (60.0, 90.0, 30.0, 40.0));
  assert_eq!(viewport_rect(&h, fixed), (53.0, 74.0, 5.0, 6.0));

  h.doc.dom.add_to_top_layer(dialog, true);
  h.layout();
  assert_eq!(viewport_rect(&h, dialog), (10.0, 20.0, 30.0, 40.0));
  assert_eq!(
    viewport_rect(&h, fixed),
    (3.0, 4.0, 5.0, 6.0),
    "a fixed descendant escapes to the viewport, not past the dialog"
  );

  h.doc.dom.remove_from_top_layer(dialog);
  h.layout();
  assert_eq!(viewport_rect(&h, dialog), (60.0, 90.0, 30.0, 40.0));
}

#[test]
fn a_top_layer_elements_static_position_is_the_viewport_origin() {
  let mut h = top_layer_harness(
    "page { justify-content: center; align-items: flex-end; }
         .modal { width: 30px; height: 40px; }",
  );
  let root = h.doc.root;
  let dialog = h.doc.el(root, "dialog.modal");
  h.layout();
  assert_eq!(viewport_rect(&h, dialog), (385.0, 560.0, 30.0, 40.0));
  h.doc.dom.add_to_top_layer(dialog, false);
  h.layout();
  assert_eq!(viewport_rect(&h, dialog), (0.0, 0.0, 30.0, 40.0));
}

#[test]
fn a_top_layer_element_with_auto_margins_centres_in_the_viewport() {
  let mut h = top_layer_harness(
    ".clip { display: flex; overflow: clip; opacity: 0.5; transform: scale(0.5);
                 width: 10px; height: 10px; }
         .modal { inset: 0; width: 100px; height: 50px; margin: auto; }",
  );
  let root = h.doc.root;
  let clip = h.doc.el(root, "view.clip");
  let dialog = h.doc.el(clip, "dialog.modal");
  h.doc.dom.add_to_top_layer(dialog, true);
  h.layout();
  assert_eq!(viewport_rect(&h, dialog), (350.0, 275.0, 100.0, 50.0));

  h.doc.dom.set_viewport(400.0, 300.0);
  h.layout();
  assert_eq!(viewport_rect(&h, dialog), (150.0, 125.0, 100.0, 50.0));

  h.doc.set_inline(dialog, "width: 200px");
  h.layout();
  assert_eq!(viewport_rect(&h, dialog), (100.0, 125.0, 200.0, 50.0));
}

#[test]
fn an_over_constrained_box_follows_the_direction_of_its_containing_block() {
  for (page, own, absolute_x, fixed_x) in [("ltr", "rtl", 10.0, 10.0), ("rtl", "ltr", 160.0, 760.0)]
  {
    let mut h = top_layer_harness(&format!(
      "page {{ direction: {page}; }}
           .block {{ display: flex; position: absolute; left: 0; top: 0;
                    width: 200px; height: 100px; }}
           .box {{ display: flex; direction: {own}; left: 10px; right: 20px; top: 0;
                  width: 20px; height: 10px; }}
           .absolute {{ position: absolute; }}
           .fixed {{ position: fixed; }}"
    ));
    let root = h.doc.root;
    let block = h.doc.el(root, "view.block");
    let absolute = h.doc.el(block, "view.box.absolute");
    let fixed = h.doc.el(root, "view.box.fixed");
    h.layout();
    assert_eq!(h.rect(absolute).0, absolute_x);
    assert_eq!(viewport_rect(&h, fixed).0, fixed_x);
  }
}

#[test]
fn a_fit_content_top_layer_element_with_auto_margins_centres_in_the_viewport() {
  let mut h = top_layer_harness(
    ".modal { inset: 0; width: fit-content; height: fit-content; margin: auto; }
         .content { display: flex; width: 100px; height: 50px; }",
  );
  let root = h.doc.root;
  let dialog = h.doc.el(root, "dialog.modal");
  h.doc.el(dialog, "view.content");
  h.doc.dom.add_to_top_layer(dialog, true);
  h.layout();
  assert_eq!(viewport_rect(&h, dialog), (350.0, 275.0, 100.0, 50.0));
}

#[test]
fn a_top_layer_element_adds_nothing_to_its_parents_scrollable_overflow() {
  let mut h = top_layer_harness(
    ".scroller { display: flex; position: relative; overflow: scroll;
                     width: 100px; height: 100px; }
         dialog { left: 0; top: 500px; width: 50px; height: 50px; }",
  );
  let root = h.doc.root;
  let scroller = h.doc.el(root, "view.scroller");
  let dialog = h.doc.el(scroller, "dialog");
  h.layout();
  assert_eq!(h.layout_of(scroller).content_size.height, 550.0);

  h.doc.dom.add_to_top_layer(dialog, true);
  h.layout();
  assert_eq!(h.layout_of(scroller).content_size.height, 100.0);
  assert_eq!(viewport_rect(&h, dialog), (0.0, 500.0, 50.0, 50.0));

  h.doc.dom.remove_from_top_layer(dialog);
  h.layout();
  assert_eq!(h.layout_of(scroller).content_size.height, 550.0);
}

#[test]
fn a_stretched_flex_container_and_item_transfer_their_aspect_ratios() {
  let mut h = Harness::new(
    "page { display: linear; width: 800px; }
         .container { display: linear; width: 200px; }
         .outer { display: flex; aspect-ratio: 4; }
         .inner { display: flex; aspect-ratio: 1; }",
  );
  let root = h.doc.root;
  let container = h.doc.el(root, "view.container");
  let outer = h.doc.el(container, "view.outer");
  let inner = h.doc.el(outer, "view.inner");
  h.layout();

  assert_eq!(h.rect(outer), (0.0, 0.0, 200.0, 50.0));
  assert_eq!(h.rect(inner), (0.0, 0.0, 50.0, 50.0));
}

#[test]
fn a_column_item_takes_its_height_from_its_stretched_width_through_its_ratio() {
  let mut h = Harness::new(
    "page { display: linear; width: 800px; }
         .column { display: flex; flex-direction: column; width: 200px; }
         .item { aspect-ratio: 4; }",
  );
  let root = h.doc.root;
  let column = h.doc.el(root, "view.column");
  let item = h.doc.el(column, "view.item");
  h.layout();

  assert_eq!(h.rect(item), (0.0, 0.0, 200.0, 50.0));
  assert_eq!(h.rect(column).3, 50.0);
}

#[test]
fn a_stretched_items_definite_cross_size_reaches_its_content_measurement() {
  let mut h = Harness::new(
    "page { display: linear; width: 800px; }
         .row { display: flex; height: 50px; }
         .item { display: flex; min-width: 0; }
         .ar { height: 100%; aspect-ratio: 2; }",
  );
  let root = h.doc.root;
  let row = h.doc.el(root, "view.row");
  let item = h.doc.el(row, "view.item");
  let ar = h.doc.el(item, "view.ar");
  h.layout();

  assert_eq!(h.rect(item), (0.0, 0.0, 100.0, 50.0));
  assert_eq!(h.rect(ar), (0.0, 0.0, 100.0, 50.0));
}

#[test]
fn an_unresolvable_percentage_minimum_is_zero_not_the_automatic_minimum() {
  let mut h = Harness::new(
    "page { display: linear; width: 800px; }
         .column { display: flex; flex-direction: column; max-height: 0;
                   overflow: hidden; }
         .shrinks { min-height: 100%; }
         .fixed { flex: none; }
         .content { height: 13px; }",
  );
  let root = h.doc.root;
  let column = h.doc.el(root, "view.column");
  let shrinks = h.doc.el(column, "view.shrinks");
  h.doc.el(shrinks, "view.content");
  let fixed = h.doc.el(column, "view.fixed");
  h.doc.el(fixed, "view.content");
  h.layout();

  assert_eq!(h.rect(column).3, 0.0);
  assert_eq!(h.rect(shrinks).3, 0.0);
  assert_eq!(h.rect(fixed).3, 13.0);
}

#[test]
fn a_flex_items_main_size_ignores_a_maximum_transferred_through_its_ratio() {
  let mut h = Harness::new(
    "page { display: linear; width: 800px; }
         .row { display: flex; width: 100px; }
         .item { aspect-ratio: 1 / 2; max-height: 100px; flex: 1; }",
  );
  let root = h.doc.root;
  let row = h.doc.el(root, "view.row");
  let item = h.doc.el(row, "view.item");
  h.layout();

  assert_eq!(h.rect(item), (0.0, 0.0, 100.0, 100.0));
}

#[test]
fn a_percentage_height_against_a_content_decided_height_behaves_as_auto() {
  let mut h = Harness::new(
    "page { display: linear; width: 800px; }
         .row { display: flex; }
         .tall { width: 100px; height: 100px; }
         .half { width: 100px; height: 50%; }",
  );
  let root = h.doc.root;
  let row = h.doc.el(root, "view.row");
  h.doc.el(row, "view.tall");
  let half = h.doc.el(row, "view.half");
  h.layout();

  assert_eq!(h.rect(row).3, 100.0);
  assert_eq!(h.rect(half), (100.0, 0.0, 100.0, 0.0));
}

#[test]
fn an_unstretched_items_height_is_no_percentage_basis_for_its_children() {
  let mut h = Harness::new(
    "page { display: linear; width: 800px; }
         .row { display: flex; width: 100px; }
         .item { display: linear; margin: auto; }
         .pct { height: 100%; width: 100px; }
         .second { height: 100px; }",
  );
  let root = h.doc.root;
  let row = h.doc.el(root, "view.row");
  let item = h.doc.el(row, "view.item");
  let pct = h.doc.el(item, "view.pct");
  let second = h.doc.el(item, "view.second");
  h.layout();

  assert_eq!(h.rect(item), (0.0, 0.0, 100.0, 100.0));
  assert_eq!(h.rect(pct).3, 0.0);
  assert_eq!(h.rect(second), (0.0, 0.0, 100.0, 100.0));
}

#[test]
fn a_column_containers_automatic_height_sums_hypothetical_main_sizes() {
  let mut h = Harness::new(
    "page { display: linear; width: 800px; }
         .column { display: flex; flex-direction: column; width: 100px; }
         .item { flex: 0 0 0%; height: 500px; }
         .child { height: 100px; }
         .based { flex: 0 1 30px; height: 10px; }",
  );
  let root = h.doc.root;
  let column = h.doc.el(root, "view.column");
  let item = h.doc.el(column, "view.item");
  h.doc.el(item, "view.child");
  let based = h.doc.el(column, "view.based");
  h.layout();

  assert_eq!(h.rect(item), (0.0, 0.0, 100.0, 100.0));
  assert_eq!(h.rect(based), (0.0, 100.0, 100.0, 30.0));
  assert_eq!(h.rect(column).3, 130.0);
}

#[test]
fn a_column_wrap_container_breaks_its_lines_at_its_maximum_height() {
  let mut h = Harness::new(
    "page { display: linear; width: 800px; }
         .column { display: flex; flex-flow: column-reverse wrap;
                   align-content: flex-start; align-items: flex-start;
                   width: 200px; max-height: 100px; }
         .short { width: 50px; height: 40px; }
         .tall { width: 50px; height: 80px; }",
  );
  let root = h.doc.root;
  let column = h.doc.el(root, "view.column");
  let short = h.doc.el(column, "view.short");
  let tall = h.doc.el(column, "view.tall");
  h.layout();

  assert_eq!(h.rect(column).3, 80.0);
  assert_eq!(h.rect(short), (0.0, 40.0, 50.0, 40.0));
  assert_eq!(h.rect(tall), (50.0, 0.0, 50.0, 80.0));
}

#[test]
fn a_box_under_nested_wrappers_comes_back_when_the_outer_one_is_displayed_again() {
  let mut h = Harness::new(
    "page { display: flex; width: 200px; height: 100px; }
         .host { display: flex; width: 100px; height: 80px; }
         .wrapper { display: contents; }
         .inner { width: 40px; height: 20px; }
         .gone { display: none; }",
  );
  let root = h.doc.root;
  let host = h.doc.el(root, "view.host");
  let outer = h.doc.el(host, "view.wrapper");
  let wrapper = h.doc.el(outer, "view.wrapper");
  let inner = h.doc.el(wrapper, "view.inner");
  h.layout();
  let shown = (0.0, 0.0, 40.0, 20.0);
  assert_eq!(h.rect(inner), shown);
  for _ in 0..2 {
    h.doc.add_class(outer, "gone");
    h.layout();
    assert_eq!(h.rect(inner), (0.0, 0.0, 0.0, 0.0));
    h.doc.remove_class(outer, "gone");
    h.layout();
    assert_eq!(h.rect(inner), shown);
  }
}
