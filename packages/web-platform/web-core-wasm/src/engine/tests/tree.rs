// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The platform tree: first screen, insertion, removal, moves, `display`
//! toggles, wrappers, absolute and fixed boxes, resize, the grids boxes and
//! borders lie on, no-op flushes, attributes, listeners and frees.

use web_core_engine::link::NodeId;

use super::{Page, ROOT, TestDocument as _};
use crate::engine::Viewport;
use crate::engine::platform::layout_of;

const CSS: &str = "page { display: flex; flex-direction: column; align-items: flex-start; }
view { display: flex; flex-direction: column; align-items: flex-start; }
.box { width: 100px; height: 20px; }";

#[test]
fn the_first_screen_creates_every_box_and_marks_the_first_screen() {
  let mut page = Page::new(CSS);
  let root = ROOT;
  let card = page.el(
    root,
    "view",
    "padding: 4px; border: 2px solid red; width: 200px",
  );
  page.el(card, "view", "width: 50px; height: 10px");
  page.el(card, "view", "width: 60px; height: 12px; margin-left: 3px");
  page.expect(
    r#"flush 0
create 0 box
create 1 box
create 2 box
create 3 box
insert 0 1 before=none
insert 1 3 before=none
insert 1 2 before=3
set-root 0
set-layout 0 x=0 y=0 w=400 h=300 padding=0,0,0,0 border=0,0,0,0
set-layout 1 x=0 y=0 w=200 h=34 padding=4,4,4,4 border=2,2,2,2 contained
set-layout 2 x=4 y=4 w=50 h=10 padding=0,0,0,0 border=0,0,0,0
set-layout 3 x=7 y=14 w=60 h=12 padding=0,0,0,0 border=0,0,0,0
set-style 0 "overflow-x" "clip"
set-style 0 "overflow-y" "clip"
set-style 1 "border-top-color" "rgb(255, 0, 0)"
set-style 1 "border-right-color" "rgb(255, 0, 0)"
set-style 1 "border-bottom-color" "rgb(255, 0, 0)"
set-style 1 "border-left-color" "rgb(255, 0, 0)"
finish 1"#,
  );
  page.expect("none");
}

#[test]
fn insert_remove_move_and_reparent() {
  let mut page = Page::new(CSS);
  let root = ROOT;
  let a = page.el(root, "view", "width: 100px; height: 20px");
  let b = page.el(root, "view", "width: 100px; height: 30px");
  page.flush();

  let c = page.el(a, "view", "width: 10px; height: 10px");
  page.expect(
    r"flush 1
create 3 box
insert 1 3 before=none
set-layout 1 x=0 y=0 w=100 h=20 padding=0,0,0,0 border=0,0,0,0 contained
set-layout 3 x=0 y=0 w=10 h=10 padding=0,0,0,0 border=0,0,0,0
finish 0",
  );

  page.engine.document_mut().append_child(b, c);
  page.expect(
    r"flush 2
remove 1 3
insert 2 3 before=none
set-layout 1 x=0 y=0 w=100 h=20 padding=0,0,0,0 border=0,0,0,0
set-layout 2 x=0 y=20 w=100 h=30 padding=0,0,0,0 border=0,0,0,0 contained
finish 0",
  );

  page.engine.document_mut().insert_before(root, b, Some(a));
  page.expect(
    r"flush 3
insert 0 1 before=none
set-layout 1 x=0 y=30 w=100 h=20 padding=0,0,0,0 border=0,0,0,0
set-layout 2 x=0 y=0 w=100 h=30 padding=0,0,0,0 border=0,0,0,0 contained
finish 0",
  );

  page.engine.document_mut().remove_element(c);
  page.expect(
    r"flush 4
remove 2 3
destroy 3
set-layout 2 x=0 y=0 w=100 h=30 padding=0,0,0,0 border=0,0,0,0
finish 0",
  );
}

#[test]
fn display_none_toggles_destroy_and_recreate_the_subtree() {
  let mut page = Page::new(CSS);
  let root = ROOT;
  let outer = page.el(root, "view", "width: 100px; height: 40px");
  page.el(outer, "view", "width: 10px; height: 10px");
  page.flush();

  page
    .engine
    .document_mut()
    .write_style(outer, "width: 100px; height: 40px; display: none");
  page.expect(
    r"flush 1
remove 0 1
destroy 1
destroy 2
finish 0",
  );

  page
    .engine
    .document_mut()
    .write_style(outer, "width: 100px; height: 40px");
  page.expect(
    r"flush 2
create 1 box
create 2 box
insert 0 1 before=none
insert 1 2 before=none
set-layout 1 x=0 y=0 w=100 h=40 padding=0,0,0,0 border=0,0,0,0 contained
set-layout 2 x=0 y=0 w=10 h=10 padding=0,0,0,0 border=0,0,0,0
finish 0",
  );
}

#[test]
fn a_wrapper_hands_its_children_to_the_box_above_it() {
  let mut page = Page::new(CSS);
  let root = ROOT;
  let outer = page.el(root, "view", "padding: 5px; width: 100px; height: 60px");
  let wrapper = page.el(outer, "wrapper", "");
  page.el(wrapper, "view", "width: 10px; height: 10px");
  page.el(wrapper, "view", "width: 20px; height: 10px");
  page.el(outer, "view", "width: 30px; height: 10px");
  page.expect(
    r#"flush 0
create 0 box
create 1 box
create 2 box
create 3 box
create 4 box
insert 0 1 before=none
insert 1 4 before=none
insert 1 3 before=4
insert 1 2 before=3
set-root 0
set-layout 0 x=0 y=0 w=400 h=300 padding=0,0,0,0 border=0,0,0,0
set-layout 1 x=0 y=0 w=100 h=60 padding=5,5,5,5 border=0,0,0,0 contained
set-layout 2 x=5 y=5 w=10 h=10 padding=0,0,0,0 border=0,0,0,0
set-layout 3 x=5 y=15 w=20 h=10 padding=0,0,0,0 border=0,0,0,0
set-layout 4 x=5 y=25 w=30 h=10 padding=0,0,0,0 border=0,0,0,0
set-style 0 "overflow-x" "clip"
set-style 0 "overflow-y" "clip"
finish 1"#,
  );

  page
    .engine
    .document_mut()
    .write_style(wrapper, "display: flex; flex-direction: row");
  let dump = page.flush().expect("the wrapper gained a box");
  assert!(dump.contains("create 5 box"), "{dump}");
  assert!(dump.contains("insert 5 2 before=3"), "{dump}");
}

#[test]
fn absolute_and_fixed_boxes() {
  let mut page = Page::new(
    &(CSS.to_owned()
      + ".rel { position: relative; margin: 10px; width: 200px; height: 200px; }
               .scroller { overflow: scroll; height: 100px; width: 150px; }
               .abs { position: absolute; left: 7px; top: 9px; width: 5px; height: 5px; }
               .fixed { position: fixed; left: 11px; top: 13px; width: 6px; height: 6px; }"),
  );
  let root = ROOT;
  let relative = page.el(root, "view", "");
  page
    .engine
    .document_mut()
    .set_attribute(relative, "class", "rel");
  let scroller = page.el(relative, "view", "");
  page
    .engine
    .document_mut()
    .set_attribute(scroller, "class", "scroller");
  let absolute = page.el(scroller, "view", "");
  page
    .engine
    .document_mut()
    .set_attribute(absolute, "class", "abs");
  let fixed = page.el(scroller, "view", "");
  page
    .engine
    .document_mut()
    .set_attribute(fixed, "class", "fixed");
  let dump = page.flush().expect("first screen");
  assert!(
    dump.contains("set-layout 3 x=7 y=9 w=5 h=5"),
    "the absolute box is placed against its platform parent, the scroller, which the UA sheet makes position: relative: {dump}"
  );
  assert!(
    dump.contains("set-layout 4 x=11 y=13 w=6 h=6 padding=0,0,0,0 border=0,0,0,0 fixed"),
    "{dump}"
  );
  assert!(dump.contains("set-attribute 1 \"class\" \"rel\""), "{dump}");

  page
    .engine
    .document_mut()
    .write_style(relative, "transform: translateX(1px); top: 5px");
  let dump = page
    .flush()
    .expect("the fixed box changed containing block");
  assert!(
    !dump.contains("set-layout 4"),
    "against its new containing block the fixed box keeps its numbers: {dump}"
  );
}

#[test]
fn a_resize_moves_only_what_depends_on_the_viewport() {
  let mut page = Page::new(CSS);
  let root = ROOT;
  page.el(root, "view", "width: 50%; height: 20px");
  page.el(root, "view", "width: 30px; height: 20px");
  page.flush();
  page.engine.set_viewport(Viewport {
    width: 600.0,
    height: 300.0,
    snap_ratio: 1.0,
    auto_height: false,
  });
  page.expect(
    r"flush 1
set-layout 0 x=0 y=0 w=600 h=300 padding=0,0,0,0 border=0,0,0,0
set-layout 1 x=0 y=0 w=300 h=20 padding=0,0,0,0 border=0,0,0,0
finish 0",
  );
}

#[test]
fn attributes_are_forwarded_and_withheld() {
  let mut page = Page::new(CSS);
  let root = ROOT;
  let image = page.el(root, "image", "width: 10px; height: 10px");
  page
    .engine
    .document_mut()
    .set_attribute(image, "src", "a.png");
  page
    .engine
    .document_mut()
    .set_attribute(image, "mode", "aspectFit");
  page.flush();
  page
    .engine
    .document_mut()
    .set_attribute(image, "src", "b.png");
  page
    .engine
    .document_mut()
    .set_attribute(image, "auto-size", "");
  page.engine.document_mut().remove_attribute(image, "mode");
  page.expect(
    r#"flush 1
load-picture "b.png" markup=none crossorigin=none referrerpolicy=none
set-picture 1 "b.png"
remove-style 1 "contain"
remove-style 1 "object-fit"
finish 0"#,
  );
}

#[test]
fn listeners_reach_nodes_with_and_without_a_box_and_end_with_the_node() {
  use web_core_engine::link::event::ListenerKinds;
  let mut page = Page::new(CSS);
  let root = ROOT;
  let view = page.el(root, "view", "width: 10px; height: 10px");
  let hidden = page.el(root, "view", "display: none");
  page.flush();
  let document = page.engine.document_mut();
  document.add_listener(view, "tap", ListenerKinds::from_bits(1));
  document.add_listener(hidden, "tap", ListenerKinds::from_bits(1));
  page.expect(
    r#"flush 1
enable-event 1 "tap"
enable-event 2 "tap"
finish 0"#,
  );
  page.engine.document_mut().remove_element(hidden);
  page.engine.document_mut().drop_element(hidden);
  let dump = page.flush().expect("the freed node's listener ends");
  assert!(dump.contains("disable-event 2 \"tap\""), "{dump}");
  assert_eq!(page.engine.node_of(2), None);
}

#[test]
fn a_freed_platform_node_ends_its_listeners_before_its_number_goes() {
  use web_core_engine::link::event::ListenerKinds;
  let mut page = Page::new(CSS);
  let view = page.el(ROOT, "view", "width: 10px; height: 10px");
  page.flush();
  page
    .engine
    .document_mut()
    .add_listener(view, "tap", ListenerKinds::from_bits(1));
  page.flush();
  page.engine.document_mut().remove_element(view);
  page.engine.document_mut().drop_element(view);
  let dump = page.flush().expect("the node is gone");
  assert!(dump.contains("disable-event 1 \"tap\""), "{dump}");
  assert!(dump.find("disable-event").unwrap() < dump.find("finish").unwrap());
  assert_eq!(page.engine.node_of(1), None);
  assert!(page.model.events.is_empty(), "{:?}", page.model.events);
}

#[test]
fn a_number_given_before_the_first_flush_is_the_one_the_element_gets() {
  let mut page = Page::new("");
  let shown = page.el(ROOT, "view", "width: 10px; height: 10px");
  let boxless = page.el(ROOT, "view", "display: none");
  let numbers = [page.engine.number(shown), page.engine.number(boxless)];
  page.flush();
  assert_eq!(page.engine.wire_id(shown), Some(numbers[0]));
  assert!(page.model.nodes.contains_key(&numbers[0]));
  assert!(!page.model.nodes.contains_key(&numbers[1]));

  page
    .engine
    .document_mut()
    .set_inline_style_property(boxless, "display", "flex");
  page.flush();
  assert!(page.model.nodes.contains_key(&numbers[1]));

  let gone = page.el(ROOT, "view", "display: none");
  let number = page.engine.number(gone);
  page.engine.document_mut().drop_element(gone);
  assert_eq!(page.flush(), None);
  assert_eq!(page.engine.node_of(number), None);
}

#[test]
fn a_freed_subtree_is_destroyed_node_by_node() {
  let mut page = Page::new(CSS);
  let root = ROOT;
  let outer = page.el(root, "view", "width: 100px; height: 40px");
  let inner = page.el(outer, "view", "width: 10px; height: 10px");
  page.flush();
  page.engine.document_mut().remove_element(outer);
  page.engine.document_mut().drop_subtree(outer);
  page.expect(
    r"flush 1
remove 0 1
destroy 1
destroy 2
finish 0",
  );
  assert_eq!(page.engine.wire_id(inner), None);
  assert_eq!(page.engine.platform_node_count(), 1);
}

#[test]
fn an_incremental_sequence_matches_a_fresh_first_screen() {
  let mut page = Page::new(CSS);
  let root = ROOT;
  let mut views = Vec::new();
  for index in 0..6 {
    let parent = if index % 2 == 0 {
      root
    } else {
      views[index - 1]
    };
    views.push(page.el(parent, "view", "width: 20px; height: 10px; padding: 1px"));
  }
  page.flush();
  let document = page.engine.document_mut();
  document.append_child(views[0], views[4]);
  document.write_style(views[2], "display: contents");
  document.write_style(views[1], "display: none");
  page.flush();
  let document = page.engine.document_mut();
  document.insert_before(root, views[3], Some(views[0]));
  document.append_child(views[2], views[5]);
  page.flush();
  let document = page.engine.document_mut();
  document.write_style(views[1], "width: 30px; height: 10px");
  document.write_style(views[2], "position: absolute; left: 3px; top: 4px");
  page.flush();
}

#[test]
fn a_scroller_sends_its_scrollable_extent() {
  let mut page = Page::new(CSS);
  let root = ROOT;
  let scroller = page.el(
    root,
    "scroll-view",
    "width: 100px; height: 50px; padding: 2px",
  );
  for _ in 0..4 {
    page.el(
      scroller,
      "view",
      "width: 80px; height: 30px; margin-bottom: 4px; flex-shrink: 0",
    );
  }
  let dump = page.flush().expect("the first screen");
  let line = dump
    .lines()
    .find(|line| line.starts_with("set-layout 1 "))
    .expect("the scroller's layout");
  assert!(line.ends_with("extent=100,138"), "{line}");
}

fn scroller(page: &mut Page) -> (NodeId, Vec<NodeId>) {
  let scroller = page.el(ROOT, "scroll-view", "width: 100px; height: 50px");
  let rows = (0..3)
    .map(|_| {
      page.el(
        scroller,
        "view",
        "width: 80px; height: 30px; flex-shrink: 0",
      )
    })
    .collect();
  page.flush();
  (scroller, rows)
}

#[test]
fn a_scroller_extent_follows_a_child_that_grows() {
  let mut page = Page::new(CSS);
  let (_, rows) = scroller(&mut page);
  page
    .engine
    .document_mut()
    .write_style(rows[1], "width: 80px; height: 70px; flex-shrink: 0");
  let dump = page.flush().expect("the row grew");
  assert!(dump.contains("extent=100,130"), "{dump}");
}

#[test]
fn a_scroller_extent_follows_its_last_child_leaving() {
  let mut page = Page::new(CSS);
  let (_, rows) = scroller(&mut page);
  page.engine.document_mut().remove_element(rows[2]);
  let dump = page.flush().expect("the row left");
  assert!(dump.contains("extent=100,60"), "{dump}");
}

#[test]
fn a_scroller_extent_follows_a_grandchild_that_overflows() {
  let mut page = Page::new(CSS);
  let (_, rows) = scroller(&mut page);
  page.engine.document_mut().write_style(
    rows[2],
    "width: 80px; height: 30px; flex-shrink: 0; overflow: visible",
  );
  let inner = page.el(rows[2], "view", "width: 10px; height: 10px");
  page.flush();
  page
    .engine
    .document_mut()
    .write_style(inner, "width: 10px; height: 100px; flex-shrink: 0");
  let dump = page.flush().expect("the grandchild grew");
  assert!(dump.contains("extent=100,160"), "{dump}");
}

#[test]
fn a_reordered_sibling_list_inserts_only_the_children_that_left_their_place() {
  let mut page = Page::new(CSS);
  let children: Vec<NodeId> = (0..8)
    .map(|at| page.el(ROOT, "view", &format!("width: 10px; height: {}px", at + 1)))
    .collect();
  page.flush();
  let document = page.engine.document_mut();
  document.insert_before(ROOT, children[1], Some(children[0]));
  document.insert_before(ROOT, children[7], Some(children[3]));
  document.insert_before(ROOT, children[2], None);
  let added = document.create_element("view");
  document.insert_before(ROOT, added, Some(children[5]));
  let dump = page.flush().expect("a reorder");
  let tree_ops: Vec<&str> = dump
    .lines()
    .filter(|line| !line.starts_with("set-layout") && !line.starts_with("set-style"))
    .collect();
  assert_eq!(
    tree_ops,
    [
      "flush 1",
      r"create 9 box",
      "insert 0 3 before=none",
      "insert 0 7 before=3",
      "insert 0 6 before=7",
      "insert 0 9 before=6",
      "insert 0 5 before=9",
      "insert 0 4 before=5",
      "insert 0 1 before=8",
      "finish 0",
    ]
  );
}

#[test]
fn an_adopted_scroll_offset_is_stored_and_sends_nothing() {
  let mut page = Page::new(CSS);
  let (scroller, rows) = scroller(&mut page);
  let wire = page
    .engine
    .wire_id(scroller)
    .expect("the scroller has a number");
  assert!(page.adopt_scroll_offset(wire, 0.0, 25.0, false));
  assert_eq!(
    page.engine.document().scroll_offset(scroller),
    web_core_engine::link::Vector2D::new(0.0, 25.0)
  );
  page.expect("none");
  let row = page.engine.wire_id(rows[0]).expect("a row has a number");
  assert!(
    !page.adopt_scroll_offset(row, 0.0, 5.0, false),
    "a box that is not a scroll container adopts no offset"
  );
  page
    .engine
    .document_mut()
    .write_style(rows[1], "width: 80px; height: 40px; flex-shrink: 0");
  let dump = page.flush().expect("the row grew");
  assert!(
    dump.lines().all(|line| !line.starts_with("set-layout 2 ")),
    "the row above the change keeps its place in the scroller: {dump}"
  );
  assert_eq!(
    page.engine.document().scroll_offset(scroller),
    web_core_engine::link::Vector2D::new(0.0, 25.0)
  );
}

#[test]
#[expect(clippy::float_cmp, reason = "the expected values are exact")]
fn boxes_lie_on_the_layout_grid_and_borders_on_device_pixels() {
  let mut page = Page::in_viewport(
    Viewport {
      width: 393.0,
      height: 300.0,
      snap_ratio: 2.75,
      auto_height: false,
    },
    CSS,
  );
  let half = page.el(ROOT, "view", "width: 50%; height: 50px");
  let bordered = page.el(
    ROOT,
    "view",
    "width: 50px; height: 0.02px; box-sizing: content-box; padding: 0.1px; \
         border: 5px solid; border-left-width: 0.01px; border-bottom-width: 0",
  );
  page.flush();
  let layout = |page: &Page, id| {
    layout_of(page.engine.document(), id, Some(ROOT), Some(ROOT))
      .expect("laid out")
      .layout
  };
  let box_of = layout(&page, half);
  assert_eq!((box_of.width, box_of.height), (196.5, 50.0));

  let box_of = layout(&page, bordered);
  assert_eq!(box_of.y, 50.0);
  assert_eq!(box_of.padding.top, 6.0 / 64.0);
  let device_pixels = |width: f32| f64::from(width) * 2.75;
  let near = |width: f32, count: f64| (count..count + 1e-5).contains(&device_pixels(width));
  assert!(device_pixels(13.0 / 2.75) < 13.0);
  assert!(near(box_of.border.top, 13.0), "{}", box_of.border.top);
  assert!(near(box_of.border.left, 1.0), "{}", box_of.border.left);
  assert_eq!(box_of.border.bottom, 0.0);
}
