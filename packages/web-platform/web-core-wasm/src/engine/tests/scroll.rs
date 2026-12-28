// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What a flush says of scrolling: `ScrollModel` is the main thread's record
//! of it, compared with the document after every flush of every test, and the
//! tests here pin the order of the ops and what a report does.
//!
//! `Page::adopt_scroll_offset` plays a move the browser made.

use std::collections::BTreeMap;

use web_core_engine::link::event::ListenerKinds;
use web_core_engine::link::input::PointerKind;
use web_core_engine::link::scroll::{ScrollBehavior, WheelAnswer, WheelUnit};
use web_core_engine::link::{MethodCall, NodeId, Point2D, Vector2D};
use web_core_engine::lynx::{SCROLL_EVENT, control_of_field};

use super::super::Engine;
use super::super::scroll::ScrollReport;
use super::model::ModelNode;
use super::{Page, ROOT, TestDocument as _};
use crate::ops::ScrollOp;
use crate::ops::scroll::{Point, Sticky};

impl Page {
  pub(super) fn adopt_scroll_offset(&mut self, id: u32, x: f32, y: f32, at_rest: bool) -> bool {
    if let Some(tracked) = self.model.scrolls.trackers.get_mut(&id) {
      tracked.offset = Point { x, y };
    }
    self.engine.adopt_scrolls(&[ScrollReport {
      id,
      offset: Vector2D::new(x, y),
      at_rest,
    }])
  }
}

#[derive(Debug, Default)]
struct Tracked {
  claimed: (bool, bool),
  offset: Point,
  circular: Option<(bool, f32)>,
}

#[derive(Debug, Default)]
pub(crate) struct ScrollModel {
  trackers: BTreeMap<u32, Tracked>,
  sticky: BTreeMap<u32, Sticky>,
}

impl ScrollOp {
  pub(super) fn node(&self) -> u32 {
    match *self {
      Self::Track { id, .. }
      | Self::SetCircular { id, .. }
      | Self::SetOffset { id, .. }
      | Self::SetSticky { id, .. }
      | Self::ClearSticky { id } => id,
    }
  }
}

impl ScrollModel {
  pub(super) fn apply(&mut self, op: ScrollOp, known: bool) {
    assert!(known, "an op of an unknown node: {op}");
    let id = op.node();
    match op {
      ScrollOp::Track { x, y, .. } => {
        self.trackers.entry(id).or_default().claimed = (x, y);
      }
      ScrollOp::SetSticky { sticky, .. } => {
        self.sticky.insert(id, sticky);
      }
      ScrollOp::ClearSticky { .. } => {
        self.sticky.remove(&id).expect("a sticky box");
      }
      ScrollOp::SetCircular {
        horizontal, period, ..
      } => {
        let tracked = self.trackers.get_mut(&id).expect("a tracked scroller");
        tracked.circular = period.map(|period| (horizontal, period));
      }
      ScrollOp::SetOffset { offset, .. } => {
        self
          .trackers
          .get_mut(&id)
          .expect("a tracked scroller")
          .offset = offset;
      }
    }
  }

  pub(super) fn forget(&mut self, id: u32) {
    self.trackers.remove(&id);
    self.sticky.remove(&id);
  }

  pub(super) fn assert_matches(&self, engine: &Engine, nodes: &BTreeMap<u32, ModelNode>) {
    let document = engine.document();
    for (id, node) in nodes {
      let element = engine.node_of(*id).expect("live");
      if !document.has_layout_box(element) {
        continue;
      }
      let extent = node
        .layout
        .is_some_and(|(_, placement)| placement.scroll_extent.is_some());
      let tracked = self.trackers.get(id);
      assert!(!extent || tracked.is_some(), "scroller {id} is tracked");
      if let Some(tracked) = tracked.filter(|_| extent) {
        let offset = document.scroll_offset(element).to_tuple();
        assert_eq!((tracked.offset.x, tracked.offset.y), offset, "of {id}");
        let claimed = document.claimed_scroll_axes(element);
        assert_eq!(tracked.claimed, (claimed.x, claimed.y), "of {id}");
        let period = document.scroll_box(element).expect("a scroller");
        let (x, y) = period.wrap_period();
        assert_eq!(tracked.circular.map(|(_, period)| period), x.or(y));
      }
      assert_eq!(
        self.sticky.contains_key(id),
        document.sticky_box(element).is_some(),
        "sticky {id}"
      );
    }
  }
}

const COLUMN: &str = "display: flex; flex-direction: column; overflow: scroll; \
                      width: 100px; height: 100px";

fn row(height: u32) -> String {
  format!("height: {height}px; flex-shrink: 0")
}

fn scroll_lines(dump: &str) -> Vec<&str> {
  const NAMES: [&str; 5] = [
    "track-scroller",
    "set-circular",
    "set-scroll-offset",
    "set-sticky",
    "clear-sticky",
  ];
  dump
    .lines()
    .filter(|line| NAMES.iter().any(|name| line.starts_with(name)))
    .collect()
}

impl Page {
  fn drag(&mut self, id: u32, from: f32, to: f32) -> bool {
    let at = |y| Point2D::new(50.0, y);
    let touch = PointerKind::Touch;
    self.engine.pointer_down(id, 1, touch, at(from), 0.0, false);
    let answer = self.engine.pointer_move(1, at(to), 0.016, false);
    self.engine.pointer_end(1, 1.0, false);
    answer.consumed
  }

  fn frame(&mut self, now_ms: f64) -> Vec<String> {
    let buffer = self.engine.tick(now_ms, now_ms);
    let dump = buffer.map_or_else(String::new, |buffer| self.read(&buffer));
    scroll_lines(&dump).into_iter().map(str::to_owned).collect()
  }
}

#[test]
fn an_offset_is_sent_when_it_is_not_the_one_the_page_has() {
  let mut page = Page::new("");
  let scroller = page.el(ROOT, "view", COLUMN);
  let rows: Vec<NodeId> = (0..6)
    .map(|_| page.el(scroller, "view", &row(50)))
    .collect();
  let first = page.flush().expect("the first screen");
  assert_eq!(scroll_lines(&first), ["track-scroller 1 y"]);
  assert!(first.contains("enable-event view \":scroll\""), "{first}");
  page.adopt_scroll_offset(1, 0.0, 120.0, true);
  page.expect("none");
  page.engine.document_mut().write_style(rows[0], &row(80));
  let dump = page.flush().expect("a row grew");
  assert_eq!(scroll_lines(&dump), ["set-scroll-offset 1 0,150"], "{dump}");
  page.expect("none");
}

#[test]
fn a_drag_is_sent_in_the_frame_after_it_and_ends_with_its_rest() {
  let mut page = Page::new("");
  let scroller = page.el(ROOT, "view", COLUMN);
  page.el(scroller, "view", &row(500));
  page.flush();
  assert!(page.drag(1, 90.0, 42.0));
  assert_eq!(page.frame(1016.0), ["set-scroll-offset 1 0,40"]);
  assert!(!page.engine.wants_frame());

  let down = Vector2D::new(0.0, 60.0);
  let answer = page.engine.wheel(1, down, WheelUnit::Pixel, 2.0, false);
  assert_eq!(answer, WheelAnswer::Moved);
  assert_eq!(page.frame(2016.0), ["set-scroll-offset 1 0,100 moving"]);
  assert!(page.engine.wants_frame());
  assert_eq!(page.frame(2200.0), ["set-scroll-offset 1 0,100"]);
  assert!(!page.engine.wants_frame());
}

#[test]
fn an_instant_scroll_is_sent_and_heard_in_one_flush() {
  let mut page = Page::new("");
  let scroller = page.el(ROOT, "view", COLUMN);
  page.el(scroller, "view", &row(500));
  page.flush();
  page
    .engine
    .open_listener(scroller, SCROLL_EVENT, ListenerKinds::from_bits(1));
  page.flush();
  let document = page.engine.document_mut();
  document.scroll_to_with(scroller, Vector2D::new(0.0, 900.0), ScrollBehavior::Instant);
  let dump = page.flush().expect("an offset");
  assert_eq!(scroll_lines(&dump), ["set-scroll-offset 1 0,400"]);
  assert_eq!(page.engine.components().events.take().len(), 1);
  page.expect("none");
}

#[test]
fn a_flush_sends_where_a_container_settled_after_it_came_to_rest() {
  let mut page = Page::new("");
  let scroller = page.el(
    ROOT,
    "view",
    &format!("{COLUMN}; scroll-snap-type: y mandatory"),
  );
  for _ in 0..4 {
    let style = format!("{}; scroll-snap-align: start", row(100));
    page.el(scroller, "view", &style);
  }
  let first = page.flush().expect("the first screen");
  assert!(!first.contains("scroll-snap"), "{first}");
  let document = page.engine.document_mut();
  document.scroll_to_with(scroller, Vector2D::new(0.0, 130.0), ScrollBehavior::Instant);
  let dump = page.flush().expect("an offset");
  assert_eq!(scroll_lines(&dump), ["set-scroll-offset 1 0,100"]);
}

#[test]
fn the_claimed_axes_of_a_container_are_its_own_and_those_above_it() {
  let mut page = Page::new("");
  let outer = page.el(ROOT, "view", COLUMN);
  let inner = page.el(
    outer,
    "view",
    "display: flex; overflow: scroll; width: 100px; height: 50px; flex-shrink: 0",
  );
  page.el(inner, "view", "width: 300px; height: 20px; flex-shrink: 0");
  let rest = page.el(outer, "view", &row(100));
  let dump = page.flush().expect("the first screen");
  let wire = |page: &Page, id| page.engine.wire_id(id).expect("numbered");
  let (outer, inner) = (wire(&page, outer), wire(&page, inner));
  let mut expected = [
    (outer, format!("track-scroller {outer} y")),
    (inner, format!("track-scroller {inner} x y")),
  ];
  expected.sort();
  assert_eq!(scroll_lines(&dump), expected.map(|(_, line)| line));

  page.engine.document_mut().write_style(rest, &row(50));
  let dump = page.flush().expect("the outer one has no range");
  let mut expected = [
    (outer, format!("track-scroller {outer}")),
    (inner, format!("track-scroller {inner} x")),
  ];
  expected.sort();
  assert_eq!(scroll_lines(&dump), expected.map(|(_, line)| line));
  assert!(!dump.contains(":scroll"), "{dump}");
}

#[test]
fn a_page_with_nothing_to_scroll_hears_no_scroll_input() {
  let mut page = Page::new("");
  let scroller = page.el(ROOT, "view", COLUMN);
  let content = page.el(scroller, "view", &row(100));
  let dump = page.flush().expect("the first screen");
  assert_eq!(scroll_lines(&dump), ["track-scroller 1"]);
  assert!(!dump.contains(":scroll"), "{dump}");
  page.engine.document_mut().write_style(content, &row(200));
  let dump = page.flush().expect("a range");
  assert!(dump.contains("enable-event view \":scroll\""), "{dump}");
  page.engine.document_mut().write_style(content, &row(100));
  let dump = page.flush().expect("no range");
  assert!(dump.contains("disable-event view \":scroll\""), "{dump}");
}

#[test]
fn a_press_on_a_control_is_the_browsers() {
  let mut page = Page::new("");
  let scroller = page.el(ROOT, "view", COLUMN);
  page.el(scroller, "view", &row(500));
  let input = page.el(scroller, "x-input", "height: 20px; flex-shrink: 0");
  let area = page.el(scroller, "x-textarea", "height: 20px; flex-shrink: 0");
  page.flush();
  page.engine.set_mouse_drag_scrolls(true);
  let control = |page: &Page, field| {
    let control = control_of_field(page.engine.document(), field).expect("a control");
    page.engine.wire_id(control).expect("numbered")
  };
  let (input, area) = (control(&page, input), control(&page, area));
  for (target, kind, tracked) in [
    (input, PointerKind::Touch, true),
    (input, PointerKind::Pen, true),
    (input, PointerKind::Mouse, false),
    (area, PointerKind::Touch, false),
    (area, PointerKind::Mouse, false),
    (1, PointerKind::Mouse, true),
  ] {
    let at = Point2D::new(50.0, 50.0);
    let answer = page.engine.pointer_down(target, 1, kind, at, 0.0, false);
    assert_eq!(answer.tracked, tracked, "{kind:?} on {target}");
    page.engine.pointer_end(1, 0.0, true);
  }
}

#[test]
fn a_list_scroll_follows_its_cell_until_the_user_takes_over() {
  let mut page = Page::new("");
  let list = page.el(ROOT, "list", "width: 100px; height: 100px");
  let cells: Vec<NodeId> = (0..20)
    .map(|_| page.el(list, "list-item", "height: 50px"))
    .collect();
  page.flush();
  page.engine.document_mut().invoke_element_method(
    list,
    MethodCall {
      name: "scrollToPosition",
      params: r#"{"position":10,"smooth":false}"#,
    },
  );
  let dump = page.flush().expect("an offset");
  assert_eq!(scroll_lines(&dump), ["set-scroll-offset 1 0,500"]);
  page
    .engine
    .document_mut()
    .write_style(cells[0], "height: 80px");
  let dump = page.flush().expect("the cell moved");
  assert_eq!(scroll_lines(&dump), ["set-scroll-offset 1 0,530"]);
}

#[test]
fn an_initial_target_is_an_offset_of_the_first_screen() {
  let mut page = Page::new("");
  let scroller = page.el(ROOT, "view", COLUMN);
  page.el(scroller, "view", &row(150));
  page.el(
    scroller,
    "view",
    "height: 300px; flex-shrink: 0; scroll-initial-target: nearest",
  );
  let dump = page.flush().expect("the first screen");
  assert_eq!(
    scroll_lines(&dump),
    ["track-scroller 1 y", "set-scroll-offset 1 0,150"],
    "{dump}"
  );
}

#[test]
fn a_sticky_box_is_sent_after_its_place_and_released_before_it() {
  let mut page = Page::new("");
  let scroller = page.el(ROOT, "view", COLUMN);
  let sticky = page.el(
    scroller,
    "view",
    "position: sticky; top: 0; height: 20px; flex-shrink: 0",
  );
  let rest = page.el(scroller, "view", &row(500));
  let dump = page.flush().expect("the first screen");
  let at = |start: &str| dump.lines().position(|line| line.starts_with(start));
  assert!(at("set-layout 2 ") < at("set-sticky 2 "), "{dump}");
  assert!(dump.contains("set-sticky 2 top=0 box=0,0,100,20 in=0,0,100,520"));
  page.engine.document_mut().write_style(rest, &row(600));
  let dump = page.flush().expect("the content grew");
  assert_eq!(
    scroll_lines(&dump),
    ["set-sticky 2 top=0 box=0,0,100,20 in=0,0,100,620"]
  );
  page
    .engine
    .document_mut()
    .write_style(sticky, "height: 20px; flex-shrink: 0");
  let dump = page.flush().expect("it sticks no longer");
  let at = |start: &str| dump.lines().position(|line| line.starts_with(start));
  assert!(at("clear-sticky 2") < at("set-layout 2 "), "{dump}");
}

#[test]
fn a_circular_swiper_sends_its_period() {
  let mut page = Page::new("");
  let swiper = page.el(ROOT, "x-swiper", "width: 100px; height: 50px");
  for _ in 0..3 {
    page.el(swiper, "x-swiper-item", "");
  }
  page
    .engine
    .document_mut()
    .set_attribute(swiper, "circular", "true");
  let dump = page.flush().expect("the first screen");
  assert!(dump.contains(" x 300"), "{dump}");
  page
    .engine
    .document_mut()
    .set_attribute(swiper, "circular", "false");
  let dump = page.flush().expect("no longer");
  assert!(
    dump.contains("set-circular") && dump.contains(" none"),
    "{dump}"
  );
}
