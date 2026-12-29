// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What a flush says of scrolling, and what the page's reports do.
//!
//! The page is played by hand. `ScrollModel` keeps of the containers what the
//! ops of a flush say: their data, and the offset each one has once the
//! corrections and the jumps in the flush are applied and the range is kept.
//! After every flush of every test they are compared with the document. Where a
//! container goes besides, a test says itself, as the array of a report message.
//! `Page::read` answers each flush at once with a message that confirms its
//! commands, as if no message took any time.

use std::collections::BTreeMap;

use serde_json::Value;
use web_core_engine::link::event::ListenerKinds;
use web_core_engine::link::scroll::{
  AutoScrollState, ScrollAction, ScrollAxes, ScrollBehavior, ScrollCommand, ScrollData,
  ScrollReport, ScrollReports, ScrollRun, ScrollState,
};
use web_core_engine::link::{MethodCall, NodeId, Vector2D};
use web_core_engine::lynx::SCROLL_EVENT;

use super::super::Engine;
use super::model::ModelNode;
use super::{Page, ROOT, TestDocument as _};
use crate::ops::scroll::Sticky;
use crate::ops::{NONE, ScrollOp};

const ENDED: u32 = 1;
const USER_MOVED: u32 = 2;
const PRESSED: u32 = 4;
const SETTLES: u32 = 16;
const REQUESTED: u32 = 32;

#[derive(Debug)]
struct Shown {
  data: ScrollData,
  claimed: ScrollAxes,
  offset: Vector2D<f32>,
  settles: bool,
}

#[derive(Debug, Default)]
pub(crate) struct ScrollModel {
  containers: BTreeMap<u32, Shown>,
  commands: Vec<ScrollCommand<u32>>,
  sticky: BTreeMap<u32, Sticky>,
  applied: u32,
}

fn admitted(data: &ScrollData, offset: Vector2D<f32>) -> Vector2D<f32> {
  let (max, period) = (data.area.max_offset(), data.area.wrap_period());
  let axis = |offset: f32, max: f32, period: Option<f32>| match period {
    Some(period) => offset.rem_euclid(period),
    None => offset.clamp(0.0, max),
  };
  Vector2D::new(
    axis(offset.x, max.x, period.0),
    axis(offset.y, max.y, period.1),
  )
}

impl ScrollModel {
  pub(super) fn apply(&mut self, op: ScrollOp, nodes: &BTreeMap<u32, ModelNode>) {
    let known = |id| assert!(nodes.contains_key(&id), "an op of the unknown node {id}");
    match op {
      ScrollOp::SetContainer { claimed, container } => {
        known(container.id);
        let shown = self.containers.remove(&container.id);
        let shown = Shown {
          data: container.data,
          claimed,
          offset: shown
            .as_ref()
            .map_or(container.offset, |shown| shown.offset),
          settles: shown.is_some_and(|shown| shown.settles),
        };
        self.containers.insert(container.id, shown);
      }
      ScrollOp::Command(command) => self.commands.push(command),
      ScrollOp::SetSticky { id, sticky } => {
        known(id);
        self.sticky.insert(id, sticky);
      }
      ScrollOp::ClearSticky { id } => {
        known(id);
        self.sticky.remove(&id).expect("a sticky box");
      }
    }
  }

  pub(super) fn untrack(&mut self, id: u32) {
    self.containers.remove(&id);
  }

  pub(super) fn forget(&mut self, id: u32) {
    self.untrack(id);
    self.sticky.remove(&id);
  }

  pub(super) fn after_flush(&mut self) {
    for ScrollCommand { number, id, action } in self.commands.drain(..) {
      assert!(number > self.applied, "each command once and in order");
      self.applied = number;
      if let Some(shown) = self.containers.get_mut(&id) {
        match action {
          ScrollAction::Shift { by } => shown.offset += by,
          ScrollAction::Place { to } => shown.offset = to,
          ScrollAction::Glide { .. } | ScrollAction::AutoScroll { .. } => {}
        }
      }
    }
    for shown in self.containers.values_mut() {
      shown.offset = admitted(&shown.data, shown.offset);
    }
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
      let shown = self.containers.get(id);
      assert_eq!(shown.is_some(), extent, "scroller {id} is known");
      if let Some(shown) = shown {
        let container = document.scroll_container(element).expect("a scroller");
        assert_eq!(shown.offset, container.offset, "of {id}");
        assert_eq!(shown.data, container.data, "of {id}");
        let claimed = document.claimed_scroll_axes(element);
        assert_eq!(shown.claimed, claimed, "of {id}");
      }
      assert_eq!(
        self.sticky.contains_key(id),
        document.sticky_box(element).is_some(),
        "sticky {id}"
      );
    }
  }
}

impl Page {
  fn adopt_message(&mut self, reports: &[f64]) -> bool {
    let applied = f64::from(self.model.scrolls.applied);
    let message = [&[applied], reports].concat();
    let reports = ScrollReports::decode(&message).expect("well-formed reports");
    self.engine.adopt_scroll_reports(&reports)
  }

  pub(super) fn confirm_commands(&mut self) {
    self.adopt_message(&[]);
  }

  fn moved(&mut self, id: u32, to: Vector2D<f32>, flags: u32) -> bool {
    let shown = self.model.scrolls.containers.get_mut(&id);
    let shown = shown.expect("a container the page has");
    let delta = to - shown.offset;
    shown.offset = to;
    let [x, y, delta_x, delta_y] = [to.x, to.y, delta.x, delta.y].map(f64::from);
    let (id, flags) = (f64::from(id), f64::from(flags));
    self.adopt_message(&[id, x, y, delta_x, delta_y, flags, 0.0, 0.0])
  }

  pub(super) fn adopt_scroll_offset(&mut self, id: u32, x: f32, y: f32, at_rest: bool) -> bool {
    let Some(shown) = self.model.scrolls.containers.get_mut(&id) else {
      return false;
    };
    let to = admitted(&shown.data, Vector2D::new(x, y));
    let moves = to != shown.offset;
    let ends = shown.settles && at_rest;
    if !moves && !ends {
      return false;
    }
    shown.settles = !at_rest;
    let state = if at_rest { 0 } else { SETTLES };
    let by_the_user = if moves { USER_MOVED } else { 0 };
    self.moved(id, to, state | by_the_user)
  }
}

const COLUMN: &str = "display: flex; flex-direction: column; overflow: scroll; \
                      width: 100px; height: 100px";

fn row(height: u32) -> String {
  format!("height: {height}px; flex-shrink: 0")
}

fn scroll_lines(dump: &str) -> Vec<&str> {
  const NAMES: [&str; 7] = [
    "set-scroll-container",
    "shift-scroll",
    "place-scroll",
    "glide-scroll",
    "auto-scroll",
    "set-sticky",
    "clear-sticky",
  ];
  dump
    .lines()
    .filter(|line| NAMES.iter().any(|name| line.starts_with(name)))
    .collect()
}

fn claimed(dump: &str, id: u32) -> Option<&str> {
  let start = format!("set-scroll-container {id} ");
  let line = dump.lines().find(|line| line.starts_with(&start));
  let mut words = line.expect("the container").split(' ');
  words.find(|word| word.starts_with("claimed="))
}

impl Page {
  fn offset(&self, id: u32) -> (f32, f32) {
    let shown = self.model.scrolls.containers[&id].offset;
    let node = self.engine.node_of(id).expect("live");
    assert_eq!(self.engine.document().scroll_offset(node), shown, "{id}");
    shown.to_tuple()
  }
}

const fn down(y: f32) -> Vector2D<f32> {
  Vector2D::new(0.0, y)
}

#[test]
fn a_correction_of_the_offset_is_a_shift_on_top_of_what_the_page_reported() {
  let mut page = Page::new("");
  let scroller = page.el(ROOT, "view", COLUMN);
  let rows: Vec<NodeId> = (0..6)
    .map(|_| page.el(scroller, "view", &row(50)))
    .collect();
  let first = page.flush().expect("the first screen");
  assert_eq!(
    scroll_lines(&first),
    ["set-scroll-container 1 claimed=y at=0,0 port=100,100 size=100,300 user=xy chains=xy"]
  );
  assert!(first.contains("enable-event view \":scroll\""), "{first}");
  page.adopt_scroll_offset(1, 0.0, 120.0, true);
  page.expect("none");
  page.engine.document_mut().write_style(rows[0], &row(80));
  let dump = page.flush().expect("a row grew");
  assert_eq!(
    scroll_lines(&dump),
    [
      "set-scroll-container 1 claimed=y at=0,120 port=100,100 size=100,330 user=xy chains=xy",
      "shift-scroll 1 #1 0,30"
    ],
    "{dump}"
  );
  assert_eq!(page.offset(1), (0.0, 150.0));
  page.expect("none");
}

#[test]
fn what_the_page_moves_needs_no_op_and_no_frame_of_the_engine() {
  let mut page = Page::new("");
  let scroller = page.el(ROOT, "view", COLUMN);
  page.el(scroller, "view", &row(500));
  page.flush();
  for (y, flags) in [
    (40.0, PRESSED | USER_MOVED),
    (40.0, 0),
    (100.0, SETTLES | USER_MOVED),
    (100.0, 0),
  ] {
    assert!(page.moved(1, down(y), flags));
    assert_eq!(page.offset(1), (0.0, y));
    assert!(!page.engine.wants_frame());
    page.expect("none");
    assert_eq!(page.offset(1), (0.0, y));
    assert!(!page.engine.wants_frame());
  }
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
  assert_eq!(scroll_lines(&dump), ["place-scroll 1 #1 0,400"]);
  assert_eq!(page.offset(1), (0.0, 400.0));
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
  assert_eq!(
    scroll_lines(&dump),
    ["place-scroll 1 #1 0,130", "shift-scroll 1 #2 0,-30"]
  );
  assert_eq!(page.offset(1), (0.0, 100.0));
}

#[test]
fn a_snapping_container_the_page_left_at_rest_settles_in_the_flush_after() {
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
  assert!(
    first.contains(" snap-y=mandatory,0..0,100..100,200..200,300..300"),
    "{first}"
  );
  assert!(page.moved(1, down(130.0), PRESSED | USER_MOVED));
  page.expect("none");
  assert!(page.moved(1, down(100.0), ENDED));
  page.expect("none");
  assert_eq!(page.offset(1), (0.0, 100.0));
  assert!(!page.engine.wants_frame());
  assert!(page.moved(1, down(160.0), ENDED));
  assert!(page.engine.wants_frame(), "it stands on no position");
  let dump = page.flush().expect("an offset");
  assert_eq!(scroll_lines(&dump), ["shift-scroll 1 #1 0,40"]);
  assert_eq!(page.offset(1), (0.0, 200.0));
  assert!(!page.engine.wants_frame());
  page.expect("none");
}

#[test]
fn a_smooth_request_is_a_glide_the_page_runs() {
  let mut page = Page::new("");
  let scroller = page.el(ROOT, "view", COLUMN);
  page.el(scroller, "view", &row(500));
  page.flush();
  let document = page.engine.document_mut();
  document.scroll_to_with(scroller, Vector2D::new(0.0, 200.0), ScrollBehavior::Smooth);
  let dump = page.flush().expect("a command");
  assert_eq!(scroll_lines(&dump), ["glide-scroll 1 #1 0,200"]);
  assert!(!page.engine.wants_frame());
  assert!(page.moved(1, down(80.0), REQUESTED));
  page.expect("none");
  assert_eq!(page.offset(1), (0.0, 80.0));
  assert!(!page.engine.wants_frame());
  assert!(page.moved(1, down(200.0), ENDED));
  page.expect("none");
  assert_eq!(page.offset(1), (0.0, 200.0));
  assert!(!page.engine.wants_frame());
}

#[test]
fn a_container_that_stops_being_one_is_sent_again_when_it_is_one_again() {
  let mut page = Page::new("");
  let scroller = page.el(ROOT, "view", COLUMN);
  page.el(scroller, "view", &row(500));
  page.flush();
  let document = page.engine.document_mut();
  document.scroll_to_with(scroller, Vector2D::new(0.0, 200.0), ScrollBehavior::Smooth);
  page.flush();
  assert!(page.moved(1, down(30.0), REQUESTED));
  let hidden = format!("{COLUMN}; overflow: visible");
  page.engine.document_mut().write_style(scroller, &hidden);
  page.flush();
  assert!(page.model.scrolls.containers.is_empty());
  page.expect("none");
  page.engine.document_mut().write_style(scroller, COLUMN);
  let dump = page.flush().expect("a container");
  assert_eq!(claimed(&dump, 1), Some("claimed=y"));
  assert_eq!(page.offset(1), (0.0, 30.0));
  page.expect("none");
}

#[test]
fn a_command_of_a_node_without_a_number_is_sent_and_confirmed() {
  let mut page = Page::new("");
  let kept = page.el(ROOT, "view", COLUMN);
  page.el(kept, "view", &row(500));
  page.flush();
  let gone = page.el(ROOT, "view", COLUMN);
  page.el(gone, "view", &row(500));
  let document = page.engine.document_mut();
  document.layout_with_relevance();
  document.scroll_to(gone, Vector2D::new(0.0, 50.0));
  document.drop_subtree(gone);
  let dump = page.flush().expect("a command");
  assert_eq!(scroll_lines(&dump), [format!("place-scroll {NONE} #2 0,0")]);
  assert_eq!(page.model.scrolls.applied, 2);
}

#[test]
fn a_report_of_a_container_that_is_gone_is_dropped() {
  let mut page = Page::new("");
  let scroller = page.el(ROOT, "view", COLUMN);
  page.el(scroller, "view", &row(500));
  page.flush();
  page.engine.document_mut().drop_subtree(scroller);
  page
    .engine
    .flush()
    .expect("a flush the page does not have yet");
  assert!(!page.moved(1, down(50.0), USER_MOVED));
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
  assert_eq!(claimed(&dump, outer), Some("claimed=y"));
  assert_eq!(claimed(&dump, inner), Some("claimed=xy"));

  page.engine.document_mut().write_style(rest, &row(50));
  let dump = page.flush().expect("the outer one has no range");
  assert_eq!(claimed(&dump, outer), None);
  assert_eq!(claimed(&dump, inner), Some("claimed=x"));
  assert!(!dump.contains(":scroll"), "{dump}");
}

#[test]
fn a_page_with_nothing_to_scroll_hears_no_scroll_input() {
  let mut page = Page::new("");
  let scroller = page.el(ROOT, "view", COLUMN);
  let content = page.el(scroller, "view", &row(100));
  let dump = page.flush().expect("the first screen");
  assert_eq!(claimed(&dump, 1), None);
  assert!(!dump.contains(":scroll"), "{dump}");
  page.engine.document_mut().write_style(content, &row(200));
  let dump = page.flush().expect("a range");
  assert!(dump.contains("enable-event view \":scroll\""), "{dump}");
  page.engine.document_mut().write_style(content, &row(100));
  let dump = page.flush().expect("no range");
  assert!(dump.contains("disable-event view \":scroll\""), "{dump}");
}

#[test]
fn a_list_scroll_follows_its_cell() {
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
  assert_eq!(scroll_lines(&dump), ["place-scroll 1 #1 0,500"]);
  assert_eq!(page.offset(1), (0.0, 500.0));
  page
    .engine
    .document_mut()
    .write_style(cells[0], "height: 80px");
  let dump = page.flush().expect("the cell moved");
  assert_eq!(
    scroll_lines(&dump),
    [
      "set-scroll-container 1 claimed=y at=0,500 port=100,100 size=100,1030 user=y chains=xy",
      "shift-scroll 1 #2 0,30"
    ]
  );
  assert_eq!(page.offset(1), (0.0, 530.0));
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
    [
      "set-scroll-container 1 claimed=y at=0,150 port=100,100 size=100,450 user=xy chains=xy",
      "place-scroll 1 #1 0,150"
    ],
    "{dump}"
  );
  assert_eq!(page.offset(1), (0.0, 150.0));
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
    [
      "set-scroll-container 1 claimed=y at=0,0 port=100,100 size=100,620 user=xy chains=xy",
      "set-sticky 2 top=0 box=0,0,100,20 in=0,0,100,620"
    ]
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
  let period = |page: &Page| {
    let shown: Vec<_> = page.model.scrolls.containers.values().collect();
    let [shown] = shown[..] else {
      panic!("one container: {shown:?}");
    };
    shown.data.area.wrap_period()
  };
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
  assert!(dump.contains(" circular=x"), "{dump}");
  assert_eq!(period(&page), (Some(300.0), None));
  page
    .engine
    .document_mut()
    .set_attribute(swiper, "circular", "false");
  let dump = page.flush().expect("no longer");
  assert!(
    dump.contains("set-scroll-container") && !dump.contains(" circular="),
    "{dump}"
  );
  assert_eq!(period(&page), (None, None));
}

fn vector(of: &Value) -> Vector2D<f32> {
  let axis = |name: &str| {
    let text = of[name].to_string();
    text.parse().expect("a number")
  };
  Vector2D::new(axis("x"), axis("y"))
}

fn written_report(report: &Value) -> ScrollReport<u32> {
  let set = |of: &Value, name: &str| of[name].as_bool().expect("a flag");
  let state = &report["state"];
  ScrollReport {
    id: serde_json::from_value(report["id"].clone()).expect("a number"),
    offset: vector(&report["offset"]),
    delta: vector(&report["delta"]),
    ended: set(report, "ended"),
    user_moved: set(report, "userMoved"),
    state: ScrollState {
      pressed: set(state, "pressed"),
      flung: set(state, "flung"),
      run: match state["run"].as_str() {
        Some("none") => ScrollRun::None,
        Some("settles") => ScrollRun::Settles,
        Some("requested") => ScrollRun::Requested,
        run => panic!("{run:?}"),
      },
      auto_scroll: match state["autoScroll"].as_str() {
        Some("off") => AutoScrollState::Off,
        Some("waits") => AutoScrollState::Waits,
        Some("runs") => AutoScrollState::Runs,
        auto_scroll => panic!("{auto_scroll:?}"),
      },
      reach: vector(&state["reach"]),
    },
  }
}

#[test]
fn the_messages_the_page_writes_are_read_field_by_field() {
  let written = include_str!("../../../tests/data/scroll-reports.json");
  let messages: Vec<Value> = serde_json::from_str(written).expect("JSON");
  assert_eq!(messages.len(), 3);
  for message in messages {
    let fields: Vec<f64> = serde_json::from_value(message["fields"].clone()).expect("numbers");
    let expected = &message["reports"];
    let reports = expected["reports"].as_array().expect("a list");
    let expected = ScrollReports {
      applied: serde_json::from_value(expected["applied"].clone()).expect("a number"),
      reports: reports.iter().map(written_report).collect(),
    };
    assert_eq!(ScrollReports::decode(&fields), Some(expected));
  }
}
