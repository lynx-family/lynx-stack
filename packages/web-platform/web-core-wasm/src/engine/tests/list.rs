// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! A list whose cells are built lazily: which placeholders a flush finds
//! relevant before and after the main thread reports an offset, the boxes of
//! each `list-type`, what is sent of its cells, which of its unbuilt rows have
//! a node, and where a list stands after a jump and in a fling. `settle` builds cells as the list
//! protocol of `web-core-wasm-builtins/src/element-papi.ts` does (`fillAround`).

use web_core_engine::link::scroll::ScrollBehavior;
use web_core_engine::link::{NodeId, Vector2D};
use web_core_engine::lynx::page::element::{
  PLACEHOLDER_ATTRIBUTE, create_placeholders, scroll_relevance_span,
};

use super::{Page, ROOT, TestDocument as _};

const CSS: &str = "page { display: flex; flex-direction: column; }
list { width: 400px; height: 300px; }
.cell { width: 100%; height: 50px; }";

struct Built {
  page: Page,
  list: NodeId,
  cells: Vec<NodeId>,
}

impl Built {
  fn new(attributes: &[(&str, &str)], css: &str, count: usize, estimate: &str) -> Self {
    let mut page = Page::new(&format!("{CSS}{css}"));
    let list = page.el(ROOT, "list", "");
    let document = page.engine.document_mut();
    for (name, value) in attributes {
      document.set_attribute(list, name, value);
    }
    document.set_attribute(list, "l-lazy-cells", "");
    let cells = create_placeholders(
      document,
      "test",
      list,
      &vec![f64::MAX; count],
      &vec![None; count],
    )
    .expect("a live list");
    for &cell in &cells {
      document.set_attribute(cell, "estimated-main-axis-size-px", estimate);
    }
    Self { page, list, cells }
  }

  fn changes(&mut self) -> Vec<(usize, bool)> {
    let changes = self
      .page
      .engine
      .document_mut()
      .take_content_visibility_changes();
    let mut changes: Vec<_> = changes
      .into_iter()
      .map(|change| {
        let at = self.cells.iter().position(|cell| *cell == change.node);
        (at.expect("a cell of the list"), change.skipped)
      })
      .collect();
    changes.sort_unstable();
    changes
  }

  fn build(&mut self, at: usize) {
    let document = self.page.engine.document_mut();
    document.remove_attribute(self.cells[at], "l-list-placeholder");
    let child = document.create_element("view");
    document.set_attribute(child, "class", "cell");
    document.append_child(self.cells[at], child);
  }

  fn replace(&mut self, at: usize) {
    let document = self.page.engine.document_mut();
    let placeholder = self.cells[at];
    let estimate = document
      .get(placeholder)
      .and_then(|node| node.attribute("estimated-main-axis-size-px"))
      .map(std::borrow::Cow::into_owned);
    let cell = document.create_element("list-item");
    if let Some(estimate) = estimate {
      document.set_attribute(cell, "estimated-main-axis-size-px", &estimate);
    }
    let child = document.create_element("view");
    document.set_attribute(child, "class", "cell");
    document.append_child(cell, child);
    document.insert_before(self.list, cell, Some(placeholder));
    document.drop_subtree(placeholder);
    self.cells[at] = cell;
  }

  fn build_around(&mut self, at: usize) {
    let document = self.page.engine.document();
    let span = scroll_relevance_span(document, "test", self.list, self.cells[at]);
    let mut span = &span.expect("a scroller and its child")[..];
    let mut reach = Vec::new();
    while let Some((length, rest)) = span.split_once(':') {
      let (px, rest) = rest.split_at(length.parse().expect("a length"));
      reach.push(px.parse::<f32>().expect("a number"));
      span = rest;
    }
    let size = (0..self.cells.len())
      .filter(|near| !self.is_placeholder(*near))
      .filter_map(|near| document.layout_box_rect(self.cells[near], Some(self.list)))
      .map(|rect| rect.size.height)
      .find(|size| *size > 0.0);
    let count = |span: f32| {
      size.map_or(0, |size| {
        let sizes = std::iter::successors(Some(size), |covered| Some(covered + size));
        sizes.take_while(|covered| *covered < span).count()
      })
    };
    let (ahead, behind) = (count(reach[2]), count(reach[3]));
    let end = (at + ahead).min(self.cells.len() - 1);
    for near in at.saturating_sub(behind)..=end {
      if self.is_placeholder(near) {
        self.replace(near);
      }
    }
  }

  fn is_placeholder(&self, at: usize) -> bool {
    self
      .page
      .engine
      .document()
      .get(self.cells[at])
      .is_some_and(|node| node.attribute("l-list-placeholder").is_some())
  }

  fn settle(&mut self) -> usize {
    for deliveries in 0..8 {
      self.page.flush();
      let revealed: Vec<_> = self
        .changes()
        .into_iter()
        .filter(|(at, skipped)| !skipped && self.is_placeholder(*at))
        .collect();
      if revealed.is_empty() {
        return deliveries;
      }
      for (at, _) in revealed {
        if self.is_placeholder(at) {
          self.build_around(at);
        }
      }
    }
    panic!("the list builds on and on");
  }

  fn rect(&self, at: usize) -> [f32; 4] {
    let rect = self
      .page
      .engine
      .document()
      .layout_box_rect(self.cells[at], Some(self.list))
      .expect("a cell has a box");
    [
      rect.origin.x,
      rect.origin.y,
      rect.size.width,
      rect.size.height,
    ]
  }

  fn scroll(&mut self, y: f32) {
    let wire = self.page.engine.wire_id(self.list).expect("numbered");
    assert!(self.page.adopt_scroll_offset(wire, 0.0, y, false));
  }
}

#[test]
#[expect(clippy::float_cmp, reason = "the expected values are exact")]
fn a_flush_finds_the_placeholders_within_a_scrollport_of_the_window() {
  let mut list = Built::new(&[], "", 100, "100");
  list.page.flush();
  assert_eq!(list.rect(99), [0.0, 9900.0, 400.0, 100.0]);
  let revealed: Vec<_> = (0..7).map(|at| (at, false)).collect();
  assert_eq!(list.changes(), revealed);
  assert!(!list.page.engine.wants_frame());

  list.scroll(4950.0);
  assert!(list.page.flush().is_none(), "nothing is drawn differently");
  let mut expected: Vec<_> = (0..7).map(|at| (at, true)).collect();
  expected.extend((46..56).map(|at| (at, false)));
  assert_eq!(list.changes(), expected);

  list.scroll(4960.0);
  assert!(list.page.flush().is_none());
  assert_eq!(list.changes(), []);
}

#[test]
#[expect(clippy::float_cmp, reason = "the expected values are exact")]
fn a_built_cell_takes_its_own_size_and_keeps_it_while_it_is_skipped() {
  let mut list = Built::new(&[], "", 20, "100");
  list.page.flush();
  list.build(0);
  list.page.flush();
  assert_eq!(list.rect(0), [0.0, 0.0, 400.0, 50.0]);
  assert_eq!(list.rect(1)[1], 50.0);
  let nodes = list.page.engine.platform_node_count();

  list.scroll(1000.0);
  list.page.flush();
  assert_eq!(list.rect(0), [0.0, 0.0, 400.0, 50.0]);
  assert_eq!(
    list.page.engine.document().scroll_offset(list.list),
    Vector2D::new(0.0, 1000.0)
  );
  assert_eq!(list.page.engine.platform_node_count(), nodes);

  list.scroll(0.0);
  list.page.flush();
  assert_eq!(list.page.engine.platform_node_count(), nodes);
}

#[test]
#[expect(clippy::float_cmp, reason = "the expected values are exact")]
fn a_size_change_above_the_window_moves_the_offset_with_it() {
  let mut list = Built::new(&[], "", 100, "100");
  for at in 0..100 {
    list.build(at);
    let document = list.page.engine.document_mut();
    document.write_style(list.cells[at], "content-visibility: visible");
  }
  list.page.flush();
  list.scroll(1000.0);
  list.page.flush();
  let first = list.cells[0];
  list
    .page
    .engine
    .document_mut()
    .write_style(first, "content-visibility: visible; height: 90px");
  list.page.flush();
  assert_eq!(list.rect(1)[1], 90.0);
  assert_eq!(
    list.page.engine.document().scroll_offset(list.list),
    Vector2D::new(0.0, 1040.0)
  );
}

#[test]
#[expect(clippy::float_cmp, reason = "the expected values are exact")]
fn each_list_type_places_its_cells() {
  let gaps = "list { row-gap: 10px; column-gap: 5%; }";
  let cases = [
    ("single", [[0.0, 0.0], [0.0, 100.0], [0.0, 200.0]], 400.0),
    ("flow", [[0.0, 0.0], [210.0, 0.0], [0.0, 110.0]], 190.0),
    ("waterfall", [[0.0, 0.0], [210.0, 0.0], [0.0, 110.0]], 190.0),
  ];
  for (kind, places, width) in cases {
    let mut list = Built::new(&[("list-type", kind), ("span-count", "2")], gaps, 3, "100");
    list.page.flush().expect("the first screen");
    for (at, [x, y]) in places.into_iter().enumerate() {
      assert_eq!(list.rect(at), [x, y, width, 100.0], "{kind} {at}");
    }
  }
}

#[test]
fn the_browser_hears_nothing_of_lazy_cells() {
  let mut list = Built::new(&[], "", 3, "100");
  let document = list.page.engine.document_mut();
  document.set_attribute(list.list, "l-list-unanswered", "");
  let dump = list.page.flush().expect("the first screen");
  assert!(!dump.contains("l-list"), "{dump}");
  assert!(!dump.contains("l-lazy"), "{dump}");
}

#[test]
#[expect(clippy::float_cmp, reason = "the expected values are exact")]
fn a_jump_shows_built_cells() {
  for own in [80.0, 50.0, 120.0] {
    let css = format!("list {{ height: 100px; }} .cell {{ height: {own}px; }}");
    let mut list = Built::new(&[], &css, 100, "80");
    list.settle();
    for top in [3000.0, 1500.0, 3500.0, 0.0] {
      let case = format!("{own} {top}");
      list.scroll(top);
      let before: Vec<_> = (0..100).map(|at| list.rect(at)).collect();
      assert!(list.settle() <= 4, "{case}");
      let top = list.page.engine.document().scroll_offset(list.list).y;
      let shown: Vec<_> = (0..100)
        .filter(|&at| {
          let [_, y, _, height] = list.rect(at);
          y < top + 100.0 && y + height > top
        })
        .collect();
      for &at in &shown {
        assert!(!list.is_placeholder(at), "{case}: {at}");
        assert_eq!(list.rect(at)[3], own, "{case}: {at}");
      }
      if own > 60.0 && own < 100.0 {
        let after: Vec<_> = (0..100).map(|at| list.rect(at)).collect();
        assert_eq!(before, after, "{case}");
      }
    }
    let built = (0..100).filter(|&at| !list.is_placeholder(at)).count();
    assert!(built < 40, "{own}: {built} cells built");
  }
}

#[test]
#[expect(clippy::float_cmp, reason = "the expected values are exact")]
fn a_fling_goes_as_far_as_the_browser_scrolls_and_builds_what_it_passes() {
  for (estimate, own) in [("80", 50.0), ("", 20.0)] {
    for step in [40.0_f32, 290.0] {
      let case = format!("{estimate:?} {own} {step}");
      let css = format!(".cell {{ height: {own}px; }}");
      let mut list = Built::new(&[], &css, 250, estimate);
      if estimate.is_empty() {
        for &cell in &list.cells {
          let document = list.page.engine.document_mut();
          document.remove_attribute(cell, "estimated-main-axis-size-px");
        }
      }
      list.settle();
      for _ in 0..10 {
        let at = list.page.engine.document().scroll_offset(list.list).y;
        list.scroll(at + step);
        list.settle();
      }
      let offset = list.page.engine.document().scroll_offset(list.list).y;
      assert_eq!(offset, step * 10.0, "{case}");
      let furthest = (0..250).rfind(|&at| !list.is_placeholder(at));
      let end = list.rect(furthest.expect("cells were built"))[1];
      assert!(end < offset + 1000.0, "{case}: built to {end}");
    }
  }
}

#[expect(clippy::float_cmp, reason = "the expected values are exact")]
fn first_flush(count: usize, estimate: &str) -> Vec<u8> {
  let mut list = Built::new(&[], "", count, estimate);
  for at in 0..10 {
    list.replace(at);
  }
  let bytes = list.page.engine.flush().expect("the first screen");
  let document = list.page.engine.document();
  let extent = document.scroll_box(list.list).expect("a scroller");
  assert_eq!(extent.scroll_size.height, 10_490.0);
  bytes
}

#[test]
fn the_first_flush_is_the_same_for_a_hundred_rows_and_for_ten_thousand() {
  assert_eq!(first_flush(100, "111"), first_flush(10_000, "1"));
}

fn sent(dump: &str, op: &str) -> Vec<u32> {
  dump
    .lines()
    .filter_map(|line| line.strip_prefix(op)?.strip_prefix(' '))
    .map(|line| {
      let id = line.split(' ').next().expect("a number");
      id.parse().expect("a number")
    })
    .collect()
}

#[test]
fn no_op_names_an_unbuilt_row() {
  let mut list = Built::new(&[], "", 100, "100");
  let dump = list.page.flush().expect("the first screen");
  assert_eq!(list.page.engine.platform_node_count(), 2, "{dump}");
  assert!(dump.contains("extent=400,10000"), "{dump}");
  assert!(!dump.contains("contained"), "{dump}");
  list.build(3);
  list.page.flush();
  for (at, &cell) in list.cells.iter().enumerate() {
    let numbered = list.page.engine.wire_id(cell).is_some();
    assert_eq!(numbered, at == 3, "row {at}");
  }
}

#[test]
fn rows_built_out_of_order_stand_between_their_built_neighbours() {
  let mut list = Built::new(&[], "", 20, "100");
  list.page.flush();
  let mut inserted = Vec::new();
  for at in [7, 3, 5] {
    list.replace(at);
    let dump = list.page.flush().expect("a built row");
    let wire = |at: usize| list.page.engine.wire_id(list.cells[at]);
    let of = wire(at).expect("numbered");
    let before = wire(7).filter(|_| at != 7);
    let before = before.map_or_else(|| "none".to_owned(), |wire| wire.to_string());
    let list = list.page.engine.wire_id(list.list).expect("numbered");
    let op = format!("insert {list} {of} before={before}");
    assert!(dump.contains(&op), "{op} in {dump}");
    let parents = sent(&dump, "insert");
    inserted.push(parents.iter().filter(|&&parent| parent == list).count());
  }
  assert_eq!(inserted, [1, 1, 1]);
}

#[test]
fn a_height_change_reaches_only_built_rows_and_the_list() {
  let mut list = Built::new(&[], "", 100, "100");
  for at in [0, 1, 4] {
    list.build(at);
  }
  list.page.flush();
  let document = list.page.engine.document_mut();
  document.write_style(list.cells[1], "height: 70px");
  let dump = list.page.flush().expect("a taller row");
  let wire = |id: NodeId| list.page.engine.wire_id(id).expect("numbered");
  let mut expected = [list.list, list.cells[1], list.cells[4]].map(wire).to_vec();
  expected.sort_unstable();
  assert_eq!(sent(&dump, "set-layout"), expected, "{dump}");
  assert!(dump.contains("extent=400,9870"), "{dump}");
}

#[test]
fn an_unbuilt_row_changes_only_the_extent_of_its_list() {
  let mut list = Built::new(&[], "", 100, "100");
  list.page.flush();
  let wire = list.page.engine.wire_id(list.list).expect("numbered");
  let grown = format!(
    "flush 1
set-layout {wire} x=0 y=0 w=400 h=300 padding=0,0,0,0 border=0,0,0,0 extent=400,10100
set-scroll-container {wire} claimed=y at=0,0 port=400,300 size=400,10100 user=y chains=xy
finish 0"
  );
  let document = list.page.engine.document_mut();
  document.set_attribute(list.cells[99], "estimated-main-axis-size-px", "200");
  list.page.expect(&grown);
  let document = list.page.engine.document_mut();
  document.drop_subtree(list.cells[50]);
  let dump = list.page.flush().expect("a shorter list");
  assert!(dump.contains("extent=400,10000"), "{dump}");
  assert_eq!(dump.lines().count(), 4, "{dump}");
  let document = list.page.engine.document_mut();
  document.set_attribute(list.cells[98], "estimated-main-axis-size-px", "0");
  list.page.flush().expect("a shorter list");
  let document = list.page.engine.document_mut();
  document.drop_subtree(list.cells[98]);
  list.page.expect("none");
}

#[test]
fn a_row_in_a_wrapper_is_built_the_same_way() {
  let mut page = Page::new(CSS);
  let list = page.el(ROOT, "list", "");
  let wrapper = page.el(list, "wrapper", "");
  let document = page.engine.document_mut();
  document.set_attribute(list, "l-lazy-cells", "");
  let cells = [0, 1, 2].map(|_| {
    let cell = document.create_element("list-item");
    document.set_attribute(cell, PLACEHOLDER_ATTRIBUTE, "");
    document.set_attribute(cell, "estimated-main-axis-size-px", "100");
    document.append_child(wrapper, cell);
    cell
  });
  page.flush();
  let unbuilt = page.engine.platform_node_count();
  assert_eq!(cells.map(|cell| page.engine.wire_id(cell)), [None; 3]);
  for at in [2, 0] {
    let document = page.engine.document_mut();
    document.remove_attribute(cells[at], PLACEHOLDER_ATTRIBUTE);
    page.flush();
  }
  assert_eq!(page.engine.platform_node_count(), unbuilt + 2);
  assert_eq!(page.engine.wire_id(cells[1]), None);
}

#[test]
fn a_row_gets_its_node_by_the_attribute_alone() {
  let mut list = Built::new(&[], "list-item { height: 50px; }", 3, "50");
  let document = list.page.engine.document_mut();
  document.remove_attribute(list.list, "l-lazy-cells");
  list.page.flush();
  let nodes = list.page.engine.platform_node_count();
  let row = list.cells[1];
  let document = list.page.engine.document_mut();
  document.remove_attribute(row, PLACEHOLDER_ATTRIBUTE);
  let dump = list.page.flush().expect("a node");
  assert_eq!(sent(&dump, "create").len(), 1, "{dump}");
  assert_eq!(list.page.engine.platform_node_count(), nodes + 1);
  let document = list.page.engine.document_mut();
  document.set_attribute(row, PLACEHOLDER_ATTRIBUTE, "");
  let dump = list.page.flush().expect("no node");
  assert_eq!(sent(&dump, "destroy").len(), 1, "{dump}");
  assert_eq!(list.page.engine.platform_node_count(), nodes);
}

fn rows_with_a_node(list: &Built) -> Vec<NodeId> {
  let engine = &list.page.engine;
  let of = engine.wire_id(list.list).expect("numbered");
  let children = &list.page.model.nodes[&of].children;
  let row = |wire: &u32| {
    let mut cells = list.cells.iter();
    cells.find(|cell| engine.wire_id(**cell) == Some(*wire))
  };
  let rows = children.iter().map(|wire| *row(wire).expect("a row"));
  rows.collect()
}

#[test]
fn an_unbuilt_row_of_a_snap_list_has_no_node_and_the_list_ends_on_it() {
  let mut list = Built::new(&[("item-snap", "")], "", 100, "100");
  list.build(1);
  let first = list.page.flush().expect("the first screen");
  assert!(!first.contains("scroll-snap"), "{first}");
  assert_eq!(rows_with_a_node(&list), [list.cells[1]]);
  let document = list.page.engine.document_mut();
  document.scroll_to_with(
    list.list,
    Vector2D::new(0.0, 2_030.0),
    ScrollBehavior::Instant,
  );
  list.page.flush().expect("an offset");
  let offset = list.page.engine.document().scroll_offset(list.list);
  assert_eq!(offset, Vector2D::new(0.0, 2_050.0));
}
