// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Incremental relayout equivalence: a document mutated and re-laid-out must
//! end with exactly the geometry of a fresh document built directly in the
//! final state — whether the mutation resolves through an in-place
//! committed-input relayout, escalates to a whole-tree pass, or reaches the
//! root outright.

use crate::style::device::Device;
use crate::style::engine::StylesheetOrigin;
use crate::tree::document::Document;

const CSS: &str = "
    page, view, text, image, scroll-view { overflow: hidden; box-sizing: border-box; }
    page { display: flex; flex-direction: column; width: 100%; height: 100%; }
    .list { display: flex; flex-direction: column; overflow-y: scroll;
            flex-grow: 1; flex-basis: 0px; }
    .row { display: flex; flex-direction: row; padding: 8px; margin: 2px; }
    .cell { display: flex; flex-direction: column; flex-grow: 1; }
    .fixed { width: 40px; height: 40px; }
    .grown { width: 40px; height: 64px; }
    .visible-row { display: flex; flex-direction: row; overflow: visible; }
    .linear-list { display: linear; linear-direction: column; overflow-y: scroll;
                   flex-grow: 1; flex-basis: 0px; }
    .linear-row { display: linear; linear-direction: row; padding: 8px; margin: 2px; }
    .linear-cell { display: linear; linear-direction: column; linear-weight: 1; }
    .grid-list { display: grid; grid-template-columns: 1fr; overflow-y: scroll;
                 flex-grow: 1; flex-basis: 0px; }
    .grid-row { display: grid; grid-template-columns: 40px 1fr; padding: 8px; margin: 2px; }
    .grid-cell { display: flex; flex-direction: column; }
    .lanes-list { display: grid-lanes; grid-template-columns: 1fr; overflow-y: scroll;
                  flex-grow: 1; flex-basis: 0px; }
    .lanes-row { display: grid-lanes; grid-template-columns: 40px 1fr; padding: 8px; margin: 2px; }
    .lanes-cell { display: flex; flex-direction: column; }
    .relative-list { display: relative; overflow-y: scroll; flex-grow: 1; flex-basis: 0px; }
    .relative-row { display: relative; width: 100%; padding: 8px; margin: 2px; }
    .relative-cell { display: flex; flex-direction: column; width: 100%; height: 100%; }
    .badge { position: absolute; right: 4px; top: 4px; width: 12px; height: 12px; }
";

#[derive(Clone, Copy)]
struct Kind {
  list: &'static str,
  row: &'static str,
  cell: &'static str,
  badge: bool,
}

const FLEX: Kind = Kind {
  list: "list",
  row: "row",
  cell: "cell",
  badge: false,
};

const LINEAR: Kind = Kind {
  list: "linear-list",
  row: "linear-row",
  cell: "linear-cell",
  badge: false,
};

const GRID: Kind = Kind {
  list: "grid-list",
  row: "grid-row",
  cell: "grid-cell",
  badge: false,
};

const LANES: Kind = Kind {
  list: "lanes-list",
  row: "lanes-row",
  cell: "lanes-cell",
  badge: false,
};

const RELATIVE: Kind = Kind {
  list: "relative-list",
  row: "relative-row",
  cell: "relative-cell",
  badge: false,
};

const BADGED: Kind = Kind {
  badge: true,
  ..FLEX
};

struct TextKind;

impl crate::tree::custom::CustomElement for TextKind {
  fn is_lynx_text(&self) -> bool {
    true
  }
}

fn doc() -> Document {
  let mut doc = Document::new(
    Device::new(
      390.0,
      844.0,
      2.0,
      euclid::default::Size2D::new(390.0, 844.0),
    ),
    "page",
  );
  doc.set_text_measurer(Box::new(crate::layout_engine::text::measured::EmSquares));
  doc.define("text", Box::new(TextKind));
  doc.add_stylesheet(CSS, StylesheetOrigin::Author);
  doc
}

struct Page {
  doc: Document,
  rows: Vec<crate::tree::document::NodeId>,
  cells: Vec<crate::tree::document::NodeId>,
  texts: Vec<crate::tree::document::NodeId>,
}

fn build(row_class: &'static str, text: &str, rows: usize) -> Page {
  build_kind(
    Kind {
      row: row_class,
      ..FLEX
    },
    text,
    rows,
  )
}

fn build_kind(kind: Kind, text: &str, rows: usize) -> Page {
  let mut page = Page {
    doc: doc(),
    rows: Vec::new(),
    cells: Vec::new(),
    texts: Vec::new(),
  };
  let root = page.doc.document_element().id();
  let list = page.doc.create_element("scroll-view");
  page.doc.set_classes(list, kind.list);
  page.doc.append_child(root, list);
  for i in 0..rows {
    let row = page.doc.create_element("view");
    page.doc.set_classes(row, kind.row);
    page.doc.set_inline_style(row, "height: 56px");
    let fixed = page.doc.create_element("view");
    page.doc.set_classes(fixed, "fixed");
    let cell = page.doc.create_element("view");
    page.doc.set_classes(cell, kind.cell);
    let label = page.doc.create_element("text");
    let run = page.doc.create_text_node(format!("{text} {i}"));
    page.doc.append_child(label, run);
    page.doc.append_child(cell, label);
    page.doc.append_child(row, fixed);
    page.doc.append_child(row, cell);
    if kind.badge {
      let badge = page.doc.create_element("view");
      page.doc.set_classes(badge, "badge");
      page.doc.append_child(row, badge);
    }
    page.doc.append_child(list, row);
    page.rows.push(row);
    page.cells.push(cell);
    page.texts.push(run);
  }
  page
}

fn geometry(doc: &Document) -> Vec<(String, String)> {
  let mut out = Vec::new();
  let mut stack = vec![doc.document_element().id()];
  while let Some(id) = stack.pop() {
    if let Some(layout) = doc.rounded_layout(id) {
      out.push((format!("{id:?}"), format!("{layout:?}")));
    }
    if let Some(node) = doc.get(id) {
      stack.extend(node.children().map(crate::tree::node::Node::id));
    }
  }
  out.sort();
  out
}

fn assert_same_geometry(mutated: &Page, fresh: &Page) {
  let got = geometry(&mutated.doc);
  let expected = geometry(&fresh.doc);
  assert_eq!(
    got.len(),
    expected.len(),
    "both documents must lay out the same node set"
  );
  let mut diverged = 0;
  for ((id_a, a), (id_b, b)) in got.iter().zip(&expected) {
    assert_eq!(id_a, id_b);
    if a != b {
      diverged += 1;
      eprintln!("node {id_a} diverged:\n  incremental: {a}\n  fresh:       {b}");
    }
  }
  assert_eq!(
    diverged, 0,
    "{diverged} nodes diverged after incremental relayout"
  );
}

#[test]
fn same_size_text_change_relayouts_in_place_to_the_fresh_result() {
  let mut mutated = build("row", "alpha", 24);
  mutated.doc.layout();
  for (i, &run) in mutated.texts.iter().enumerate() {
    mutated.doc.set_text_node_data(run, format!("bravo {i}"));
  }
  mutated.doc.layout();

  let mut fresh = build("row", "bravo", 24);
  fresh.doc.layout();
  assert_same_geometry(&mutated, &fresh);
}

#[test]
fn a_growing_subtree_escalates_and_still_matches_the_fresh_result() {
  let mut mutated = build("row", "alpha", 24);
  mutated.doc.layout();
  let target = mutated.cells[7];
  let grown = mutated.doc.create_element("view");
  mutated.doc.set_classes(grown, "grown");
  mutated.doc.append_child(target, grown);
  mutated.doc.layout();

  let mut fresh = build("row", "alpha", 24);
  let target = fresh.cells[7];
  let grown = fresh.doc.create_element("view");
  fresh.doc.set_classes(grown, "grown");
  fresh.doc.append_child(target, grown);
  fresh.doc.layout();
  assert_same_geometry(&mutated, &fresh);
}

fn fixed_box_page() -> (Document, crate::tree::document::NodeId) {
  let mut doc = doc();
  let root = doc.document_element().id();
  let column = doc.create_element("view");
  doc.set_inline_style(
    column,
    "display: flex; flex-direction: column; height: 100%",
  );
  doc.append_child(root, column);
  let target = doc.create_element("view");
  doc.set_inline_style(target, "height: 150px");
  doc.append_child(column, target);
  let sibling = doc.create_element("view");
  doc.set_inline_style(sibling, "height: 150px");
  doc.append_child(column, sibling);
  (doc, target)
}

fn mount_into(
  doc: &mut Document,
  target: crate::tree::document::NodeId,
) -> crate::tree::document::NodeId {
  let child = doc.create_element("view");
  doc.set_inline_style(child, "height: 100px");
  let label = doc.create_element("text");
  let run = doc.create_text_node("mounted".to_owned());
  doc.append_child(label, run);
  doc.append_child(child, label);
  doc.append_child(target, child);
  child
}

#[test]
fn a_subtree_mounted_into_a_fixed_size_box_is_laid_out_and_rounded() {
  let (mut mutated, target) = fixed_box_page();
  mutated.layout();
  let child = mount_into(&mut mutated, target);
  mutated.layout();

  let (mut fresh, target) = fixed_box_page();
  let fresh_child = mount_into(&mut fresh, target);
  fresh.layout();
  assert_eq!(
    mutated
      .rounded_layout(child)
      .map(|layout| layout.size.height),
    Some(100.0),
    "the mounted subtree was never laid out or rounded",
  );
  assert_eq!(
    format!("{:?}", mutated.rounded_layout(child)),
    format!("{:?}", fresh.rounded_layout(fresh_child)),
  );
  assert_eq!(geometry(&mutated), geometry(&fresh));
}

#[test]
fn a_row_height_change_reaches_the_root_and_matches_the_fresh_result() {
  let mut mutated = build("row", "alpha", 24);
  mutated.doc.layout();
  mutated
    .doc
    .set_inline_style_property(mutated.rows[3], "height", "72px");
  mutated.doc.layout();

  let mut fresh = build("row", "alpha", 24);
  fresh.doc.layout();
  fresh
    .doc
    .set_inline_style_property(fresh.rows[3], "height", "72px");
  fresh.doc.layout();
  let mut rebuilt = build("row", "alpha", 24);
  rebuilt
    .doc
    .set_inline_style_property(rebuilt.rows[3], "height", "72px");
  rebuilt.doc.layout();
  assert_same_geometry(&mutated, &rebuilt);
  assert_same_geometry(&fresh, &rebuilt);
}

#[test]
fn overflow_visible_rows_stay_correct_without_the_in_place_path() {
  let mut mutated = build("visible-row", "alpha", 24);
  mutated.doc.layout();
  for (i, &run) in mutated.texts.iter().enumerate() {
    mutated
      .doc
      .set_text_node_data(run, format!("charlie delta {i}"));
  }
  mutated.doc.layout();

  let mut fresh = build("visible-row", "charlie delta", 24);
  fresh.doc.layout();
  assert_same_geometry(&mutated, &fresh);
}

#[test]
fn repeated_alternating_mutations_converge_to_each_fresh_state() {
  let mut mutated = build("row", "alpha", 16);
  mutated.doc.layout();
  for round in 0..4 {
    let text = if round % 2 == 0 { "bravo" } else { "alpha" };
    for (i, &run) in mutated.texts.iter().enumerate() {
      mutated.doc.set_text_node_data(run, format!("{text} {i}"));
    }
    mutated
      .doc
      .set_inline_style_property(mutated.rows[round], "height", "60px");
    mutated.doc.layout();
  }

  let mut fresh = build("row", "alpha", 16);
  for round in 0..4 {
    fresh
      .doc
      .set_inline_style_property(fresh.rows[round], "height", "60px");
  }
  fresh.doc.layout();
  assert_same_geometry(&mutated, &fresh);
}

#[test]
fn initial_layouts_of_identical_documents_agree() {
  let mut a = build("row", "alpha", 24);
  a.doc.layout();
  let mut b = build("row", "alpha", 24);
  b.doc.layout();
  assert_same_geometry(&a, &b);
}

#[test]
fn a_second_noop_layout_changes_nothing() {
  let mut a = build("row", "alpha", 24);
  a.doc.layout();
  let before = geometry(&a.doc);
  a.doc.set_text_node_data(a.texts[0], "alpha 0".to_string());
  a.doc.layout();
  let after = geometry(&a.doc);
  assert_eq!(before, after);
}

#[test]
fn linear_rows_relayout_in_place_to_the_fresh_result() {
  let mut mutated = build_kind(LINEAR, "alpha", 24);
  mutated.doc.layout();
  for (i, &run) in mutated.texts.iter().enumerate() {
    mutated.doc.set_text_node_data(run, format!("bravo {i}"));
  }
  mutated.doc.layout();

  let mut fresh = build_kind(LINEAR, "bravo", 24);
  fresh.doc.layout();
  assert_same_geometry(&mutated, &fresh);
}

#[test]
fn a_growing_subtree_under_a_linear_row_matches_the_fresh_result() {
  let mut mutated = build_kind(LINEAR, "alpha", 24);
  mutated.doc.layout();
  let target = mutated.cells[7];
  let grown = mutated.doc.create_element("view");
  mutated.doc.set_classes(grown, "grown");
  mutated.doc.append_child(target, grown);
  mutated.doc.layout();

  let mut fresh = build_kind(LINEAR, "alpha", 24);
  let target = fresh.cells[7];
  let grown = fresh.doc.create_element("view");
  fresh.doc.set_classes(grown, "grown");
  fresh.doc.append_child(target, grown);
  fresh.doc.layout();
  assert_same_geometry(&mutated, &fresh);
}

#[test]
fn a_linear_row_height_change_matches_the_fresh_result() {
  let mut mutated = build_kind(LINEAR, "alpha", 24);
  mutated.doc.layout();
  mutated
    .doc
    .set_inline_style_property(mutated.rows[3], "height", "72px");
  mutated.doc.layout();

  let mut rebuilt = build_kind(LINEAR, "alpha", 24);
  rebuilt
    .doc
    .set_inline_style_property(rebuilt.rows[3], "height", "72px");
  rebuilt.doc.layout();
  assert_same_geometry(&mutated, &rebuilt);
}

#[test]
fn repeated_linear_mutations_converge_to_each_fresh_state() {
  let mut mutated = build_kind(LINEAR, "alpha", 16);
  mutated.doc.layout();
  for round in 0..4 {
    let text = if round % 2 == 0 { "bravo" } else { "alpha" };
    for (i, &run) in mutated.texts.iter().enumerate() {
      mutated.doc.set_text_node_data(run, format!("{text} {i}"));
    }
    mutated
      .doc
      .set_inline_style_property(mutated.rows[round], "height", "60px");
    mutated.doc.layout();
  }

  let mut fresh = build_kind(LINEAR, "alpha", 16);
  for round in 0..4 {
    fresh
      .doc
      .set_inline_style_property(fresh.rows[round], "height", "60px");
  }
  fresh.doc.layout();
  assert_same_geometry(&mutated, &fresh);
}

#[test]
fn a_text_change_under_each_algorithm_matches_the_fresh_result() {
  for (name, kind) in [
    ("grid", GRID),
    ("grid-lanes", LANES),
    ("relative", RELATIVE),
    ("out-of-flow", BADGED),
  ] {
    let mut mutated = build_kind(kind, "alpha", 24);
    mutated.doc.layout();
    for (i, &run) in mutated.texts.iter().enumerate() {
      mutated.doc.set_text_node_data(run, format!("bravo {i}"));
    }
    mutated.doc.layout();

    let mut fresh = build_kind(kind, "bravo", 24);
    fresh.doc.layout();
    eprintln!("checking {name}");
    assert_same_geometry(&mutated, &fresh);
  }
}

#[test]
fn a_growing_subtree_under_each_algorithm_matches_the_fresh_result() {
  for (name, kind) in [
    ("grid", GRID),
    ("grid-lanes", LANES),
    ("relative", RELATIVE),
    ("out-of-flow", BADGED),
  ] {
    let mut mutated = build_kind(kind, "alpha", 24);
    mutated.doc.layout();
    let target = mutated.cells[7];
    let grown = mutated.doc.create_element("view");
    mutated.doc.set_classes(grown, "grown");
    mutated.doc.append_child(target, grown);
    mutated.doc.layout();

    let mut fresh = build_kind(kind, "alpha", 24);
    let target = fresh.cells[7];
    let grown = fresh.doc.create_element("view");
    fresh.doc.set_classes(grown, "grown");
    fresh.doc.append_child(target, grown);
    fresh.doc.layout();
    eprintln!("checking {name}");
    assert_same_geometry(&mutated, &fresh);
  }
}

#[test]
fn hiding_and_unhiding_a_row_matches_the_fresh_result() {
  let mut mutated = build("row", "alpha", 12);
  mutated.doc.layout();
  mutated
    .doc
    .set_inline_style_property(mutated.rows[5], "display", "none");
  mutated.doc.layout();
  mutated
    .doc
    .set_inline_style_property(mutated.rows[5], "display", "flex");
  mutated.doc.layout();

  let mut fresh = build("row", "alpha", 12);
  fresh.doc.layout();
  assert_same_geometry(&mutated, &fresh);

  let mut hidden = build("row", "alpha", 12);
  hidden
    .doc
    .set_inline_style_property(hidden.rows[5], "display", "none");
  hidden.doc.layout();
  let mut hidden_twice = build("row", "alpha", 12);
  hidden_twice
    .doc
    .set_inline_style_property(hidden_twice.rows[5], "display", "none");
  hidden_twice.doc.layout();
  hidden_twice
    .doc
    .set_text_node_data(hidden_twice.texts[0], "alpha 0".to_string());
  hidden_twice.doc.layout();
  assert_same_geometry(&hidden_twice, &hidden);
}

#[test]
fn minimal_grow_repro() {
  let mut a = build("row", "alpha", 2);
  a.doc.layout();
  eprintln!("== after initial layout ==");
  for (id, l) in geometry(&a.doc) {
    eprintln!("  {id}: {l}");
  }
  let grown = a.doc.create_element("view");
  a.doc.set_classes(grown, "grown");
  a.doc.append_child(a.cells[0], grown);
  a.doc.layout();
  eprintln!("== after grow+layout ==");
  for (id, l) in geometry(&a.doc) {
    eprintln!("  {id}: {l}");
  }
  let mut b = build("row", "alpha", 2);
  let grown = b.doc.create_element("view");
  b.doc.set_classes(grown, "grown");
  b.doc.append_child(b.cells[0], grown);
  b.doc.layout();
  eprintln!("== fresh ==");
  for (id, l) in geometry(&b.doc) {
    eprintln!("  {id}: {l}");
  }
  assert_same_geometry(&a, &b);
}

fn waterfall(
  container: &str,
  heights: &[f32],
) -> (
  Document,
  crate::tree::document::NodeId,
  Vec<crate::tree::document::NodeId>,
) {
  let mut doc = doc();
  let root = doc.document_element().id();
  let list = doc.create_element("view");
  doc.set_inline_style(list, container);
  doc.append_child(root, list);
  let mut items = Vec::with_capacity(heights.len());
  for &height in heights {
    let item = doc.create_element("view");
    doc.set_inline_style(item, &format!("height: {height}px"));
    doc.append_child(list, item);
    items.push(item);
  }
  (doc, list, items)
}

fn rect(doc: &Document, id: crate::tree::document::NodeId) -> (f32, f32, f32, f32) {
  let layout = doc.rounded_layout(id).expect("node id is live");
  (
    layout.location.x,
    layout.location.y,
    layout.size.width,
    layout.size.height,
  )
}

fn rects(doc: &Document, ids: &[crate::tree::document::NodeId]) -> Vec<(f32, f32, f32, f32)> {
  ids.iter().map(|&id| rect(doc, id)).collect()
}

const WATERFALL: &str = "display: grid-lanes; width: 200px; gap: 10px; fit-tolerance: 0;
                         grid-template-columns: repeat(2, minmax(0, 1fr))";

#[test]
fn a_grid_lanes_item_height_change_re_places_the_items_after_it() {
  let (mut mutated, list, items) = waterfall(WATERFALL, &[30.0, 50.0, 20.0, 60.0, 40.0, 10.0]);
  mutated.layout();
  assert_eq!(
    rects(&mutated, &items),
    vec![
      (0.0, 0.0, 95.0, 30.0),
      (105.0, 0.0, 95.0, 50.0),
      (0.0, 40.0, 95.0, 20.0),
      (105.0, 60.0, 95.0, 60.0),
      (0.0, 70.0, 95.0, 40.0),
      (0.0, 120.0, 95.0, 10.0),
    ],
  );

  mutated.set_inline_style_property(items[0], "height", "80px");
  mutated.layout();
  assert_eq!(
    rects(&mutated, &items),
    vec![
      (0.0, 0.0, 95.0, 80.0),
      (105.0, 0.0, 95.0, 50.0),
      (105.0, 60.0, 95.0, 20.0),
      (0.0, 90.0, 95.0, 60.0),
      (105.0, 90.0, 95.0, 40.0),
      (105.0, 140.0, 95.0, 10.0),
    ],
    "the four items after the taller one all moved",
  );
  assert_eq!(rect(&mutated, list), (0.0, 0.0, 200.0, 150.0));

  let (mut fresh, fresh_list, fresh_items) =
    waterfall(WATERFALL, &[80.0, 50.0, 20.0, 60.0, 40.0, 10.0]);
  fresh.layout();
  assert_eq!(rects(&mutated, &items), rects(&fresh, &fresh_items));
  assert_eq!(rect(&mutated, list), rect(&fresh, fresh_list));
}

#[test]
fn a_fit_tolerance_change_re_lays_the_container_out() {
  const TIGHT: &str = "display: grid-lanes; width: 200px; gap: 0px; fit-tolerance: 0;
                         grid-template-columns: repeat(2, minmax(0, 1fr))";
  let (mut mutated, list, items) = waterfall(TIGHT, &[50.0, 20.0, 20.0]);
  mutated.layout();
  assert_eq!(rect(&mutated, items[2]), (100.0, 20.0, 100.0, 20.0));
  assert_eq!(rect(&mutated, list), (0.0, 0.0, 200.0, 50.0));

  mutated.set_inline_style_property(list, "fit-tolerance", "40px");
  mutated.layout();
  assert_eq!(rect(&mutated, items[2]), (0.0, 50.0, 100.0, 20.0));
  assert_eq!(rect(&mutated, list), (0.0, 0.0, 200.0, 70.0));

  let (mut fresh, fresh_list, fresh_items) = waterfall(
    &TIGHT.replace("fit-tolerance: 0", "fit-tolerance: 40px"),
    &[50.0, 20.0, 20.0],
  );
  fresh.layout();
  assert_eq!(rects(&mutated, &items), rects(&fresh, &fresh_items));
  assert_eq!(rect(&mutated, list), rect(&fresh, fresh_list));
}

#[test]
fn a_content_change_inside_a_fixed_grid_lanes_item_relayouts_in_place() {
  fn build_fixed(
    text: &str,
  ) -> (
    Document,
    Vec<crate::tree::document::NodeId>,
    Vec<crate::tree::document::NodeId>,
  ) {
    let mut doc = doc();
    let root = doc.document_element().id();
    let list = doc.create_element("view");
    doc.set_inline_style(
      list,
      "display: grid-lanes; width: 200px; gap: 8px; fit-tolerance: 0;
             grid-template-columns: 96px 96px",
    );
    doc.append_child(root, list);
    let mut items = Vec::new();
    let mut runs = Vec::new();
    for index in 0..8 {
      let item = doc.create_element("view");
      doc.set_inline_style(item, &format!("height: {}px", 40 + index % 3 * 12));
      let label = doc.create_element("text");
      let run = doc.create_text_node(format!("{text} {index}"));
      doc.append_child(label, run);
      doc.append_child(item, label);
      doc.append_child(list, item);
      items.push(item);
      runs.push(run);
    }
    (doc, items, runs)
  }

  let (mut mutated, items, runs) = build_fixed("alpha");
  mutated.layout();
  let before = rects(&mutated, &items);
  for (index, &run) in runs.iter().enumerate() {
    mutated.set_text_node_data(run, format!("bravo bravo {index}"));
  }
  mutated.layout();
  assert_eq!(
    rects(&mutated, &items),
    before,
    "no item's box could move: its track and its height are both fixed",
  );

  let (mut fresh, fresh_items, _) = build_fixed("bravo bravo");
  fresh.layout();
  assert_eq!(rects(&mutated, &items), rects(&fresh, &fresh_items));
  assert_eq!(geometry(&mutated), geometry(&fresh));
}

#[test]
fn a_content_change_in_a_grid_item_keeps_a_hoisted_box_in_its_grid_area() {
  fn build_grid(
    text: &str,
  ) -> (
    Document,
    crate::tree::document::NodeId,
    crate::tree::document::NodeId,
  ) {
    let mut doc = doc();
    let root = doc.document_element().id();
    let grid = doc.create_element("view");
    doc.set_inline_style(
      grid,
      "display: grid; position: relative; width: 200px; height: 200px;
             grid-template-columns: 100px 100px; grid-template-rows: 100px 100px",
    );
    doc.append_child(root, grid);
    let item = doc.create_element("view");
    doc.set_inline_style(item, "display: flex");
    let wrapper = doc.create_element("view");
    doc.set_inline_style(wrapper, "display: flex");
    let label = doc.create_element("text");
    let run = doc.create_text_node(text);
    doc.append_child(label, run);
    doc.append_child(wrapper, label);
    doc.append_child(item, wrapper);
    let hoisted = doc.create_element("view");
    doc.set_inline_style(
      hoisted,
      "position: absolute; grid-column: 2; grid-row: 2 / 3; inset: 0",
    );
    doc.append_child(wrapper, hoisted);
    doc.append_child(grid, item);
    (doc, run, hoisted)
  }

  let (mut mutated, run, hoisted) = build_grid("alpha");
  mutated.layout();
  assert_eq!(rect(&mutated, hoisted), (100.0, 100.0, 100.0, 100.0));
  mutated.set_text_node_data(run, "bravo bravo");
  mutated.layout();
  assert_eq!(rect(&mutated, hoisted), (100.0, 100.0, 100.0, 100.0));

  let (mut fresh, _, _) = build_grid("bravo bravo");
  fresh.layout();
  assert_eq!(geometry(&mutated), geometry(&fresh));
}
