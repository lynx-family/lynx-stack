// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Tests of the scrolling elements in a document whose page is played by hand
//! ([`crate::scroll::played_page`]), with the calls a runtime makes in their
//! order: a report, the events it caused, and a flush that follows the lists'
//! targets.

use super::refresh_view::container;
use super::test_support::{TestDocument as _, child, element_under};
use super::{ComponentEvent, Components, HeardScrolls, PageConfig, Viewport};
use crate::link::event::EventDetail;
use crate::link::scroll::{
  CaptureAxes, ScrollAction, ScrollArea, ScrollAxes, ScrollCapture, ScrollData, ScrollRun,
  ScrollState,
};
use crate::link::{MethodCall, MethodOutcome, NodeId, Vector2D};
use crate::scroll::played_page::{PRESSED, PlayedPage, REQUESTED, SETTLES};

const HEARD: HeardScrolls = HeardScrolls {
  scroll: true,
  scroll_end: true,
};

struct Page {
  components: Components,
  document: PlayedPage,
  heard: Vec<(NodeId, &'static str, f32)>,
}

impl Page {
  fn new() -> Self {
    let components = Components::default();
    let document = components.new_document(Viewport::new(400.0, 800.0), PageConfig::default());
    Self {
      components,
      document: PlayedPage::new(document),
      heard: Vec::new(),
    }
  }

  fn report(&mut self) {
    self.components.report_scrolls(&mut self.document, HEARD);
    for event in self.components.events.take() {
      if let ComponentEvent::Scroll { node, name, delta } = event {
        self.heard.push((node, name, delta.x + delta.y));
        self
          .document
          .dispatch_element_event(node, name, &EventDetail::None, false, false);
      }
    }
  }

  fn flush(&mut self) {
    self.document.layout_with_relevance();
    let _ = self.document.take_content_visibility_changes();
    if self.components.follow_list_targets(&mut self.document) {
      self.document.layout_with_relevance();
    }
    self.report();
    self.document.layout_with_relevance();
    self.report();
  }

  fn user_moves(&mut self, element: NodeId, to: Vector2D<f32>, state: ScrollState) {
    self.document.user_moves(element, to, state);
    self.report();
    self.flush();
  }

  fn comes_to_rest(&mut self, element: NodeId, at: Vector2D<f32>) {
    self.document.comes_to_rest(element, at);
    self.report();
    self.flush();
  }

  fn hand_over(&mut self) -> Vec<(NodeId, ScrollAction)> {
    let commands = self.document.take_commands();
    self.document.confirm();
    commands
      .into_iter()
      .map(|command| (command.id, command.action))
      .collect()
  }

  fn invoke(&mut self, element: NodeId, name: &str, params: &str) {
    let outcome = self
      .document
      .invoke_element_method(element, MethodCall { name, params });
    assert!(!matches!(outcome, MethodOutcome::Failed(_)), "{outcome:?}");
    self.flush();
  }

  fn offset(&self, element: NodeId) -> (f32, f32) {
    self.document.scroll_offset(element).to_tuple()
  }

  fn data(&self, element: NodeId) -> ScrollData {
    let data = self.document.scroll_data(element);
    data.expect("a scroll container")
  }

  fn area(&self, element: NodeId) -> ScrollArea {
    self.data(element).area
  }

  fn heard(&mut self) -> Vec<(NodeId, &'static str, f32)> {
    std::mem::take(&mut self.heard)
  }
}

fn x(x: f32) -> Vector2D<f32> {
  Vector2D::new(x, 0.0)
}

fn y(y: f32) -> Vector2D<f32> {
  Vector2D::new(0.0, y)
}

const fn glide(to: Vector2D<f32>, keeps_speed: bool) -> ScrollAction {
  ScrollAction::Glide {
    to,
    yields_to_pointer: false,
    keeps_speed,
  }
}

fn scroll_view(page: &mut Page) -> NodeId {
  let view = child(
    &mut page.document,
    "scroll-view",
    "width: 100px; height: 100px",
  );
  page.document.set_attribute(view, "scroll-y", "");
  element_under(
    &mut page.document,
    view,
    "view",
    "height: 1000px; flex-shrink: 0",
  );
  page.flush();
  page.heard();
  view
}

#[test]
fn a_drag_fires_scroll_for_each_move_and_one_scrollend_after_its_release() {
  let mut page = Page::new();
  let view = scroll_view(&mut page);
  page.user_moves(view, y(10.0), PRESSED);
  page.user_moves(view, y(20.0), PRESSED);
  assert_eq!(
    page.heard(),
    [(view, "scroll", 10.0), (view, "scroll", 10.0)]
  );
  page.document.lets_go(view);
  page.report();
  assert_eq!(page.heard(), [(view, "scrollend", 0.0)]);
  page.flush();
  assert_eq!(page.heard(), []);
}

#[test]
fn an_instant_scroll_request_fires_scroll_then_scrollend_at_once() {
  let mut page = Page::new();
  let view = scroll_view(&mut page);
  page.invoke(view, "scrollTo", r#"{"offset":40}"#);
  assert_eq!(
    page.heard(),
    [(view, "scroll", 40.0), (view, "scrollend", 0.0)]
  );
  assert_eq!(
    page.hand_over(),
    [(view, ScrollAction::Place { to: y(40.0) })]
  );
}

#[test]
fn a_move_the_browser_made_fires_once_and_a_report_without_travel_nothing() {
  let mut page = Page::new();
  let view = scroll_view(&mut page);
  for state in [
    SETTLES,
    SETTLES,
    ScrollState::default(),
    ScrollState::default(),
  ] {
    page.document.user_moves(view, y(40.0), state);
    page.report();
  }
  assert_eq!(
    page.heard(),
    [(view, "scroll", 40.0), (view, "scrollend", 0.0)]
  );
}

fn coordinator(page: &mut Page, attribute: &str) -> (NodeId, NodeId) {
  let coordinator = child(
    &mut page.document,
    "scroll-coordinator",
    "width: 400px; height: 600px",
  );
  if !attribute.is_empty() {
    page.document.set_attribute(coordinator, attribute, "false");
  }
  element_under(
    &mut page.document,
    coordinator,
    "scroll-coordinator-header",
    "height: 200px",
  );
  let slot = element_under(
    &mut page.document,
    coordinator,
    "scroll-coordinator-slot",
    "",
  );
  let inner = element_under(
    &mut page.document,
    slot,
    "scroll-view",
    "width: 100%; height: 100%",
  );
  page.document.set_attribute(inner, "scroll-y", "");
  element_under(
    &mut page.document,
    inner,
    "view",
    "height: 3000px; flex-shrink: 0",
  );
  page.flush();
  (coordinator, inner)
}

#[test]
fn a_coordinator_goes_first_forward_and_its_slot_first_backward() {
  let mut page = Page::new();
  let (coordinator, inner) = coordinator(&mut page, "");
  let (outer, slotted) = (page.area(coordinator), page.area(inner));
  assert_eq!(outer.max_offset(), y(200.0));
  assert!(outer.user_scrollable.y);
  assert_eq!(slotted.max_offset(), y(2400.0));
  assert!(slotted.user_scrollable.y && slotted.chains.y);
  assert_eq!(slotted.capture.y, ScrollCapture::NearestForward);
}

#[test]
fn a_coordinator_that_is_not_user_scrollable_takes_no_scroll_of_its_slot() {
  let mut page = Page::new();
  let (coordinator, inner) = coordinator(&mut page, "enable-scroll");
  assert_eq!(page.area(coordinator).user_scrollable, ScrollAxes::NONE);
  assert!(page.area(inner).user_scrollable.y);
}

struct Pager {
  page: Page,
  scroller: NodeId,
  inner: NodeId,
}

fn viewpager(attributes: &[(&str, &str)]) -> Pager {
  let mut page = Page::new();
  let pager = child(
    &mut page.document,
    "viewpager",
    "width: 200px; height: 200px",
  );
  for (name, value) in attributes {
    page.document.set_attribute(pager, name, value);
  }
  let mut first = None;
  for _ in 0..5 {
    let item = element_under(&mut page.document, pager, "viewpager-item", "");
    first.get_or_insert(item);
  }
  let first = first.expect("five items");
  let inner = element_under(
    &mut page.document,
    first,
    "scroll-view",
    "width: 100%; height: 100%",
  );
  page.document.set_attribute(inner, "scroll-y", "");
  element_under(
    &mut page.document,
    inner,
    "view",
    "height: 1000px; flex-shrink: 0",
  );
  page.flush();
  Pager {
    page,
    scroller: pager,
    inner,
  }
}

#[test]
fn a_viewpager_stops_on_each_page_and_leaves_the_other_axis_to_its_content() {
  let Pager {
    page,
    scroller: pager,
    inner,
  } = viewpager(&[]);
  let data = page.data(pager);
  assert!(data.area.user_scrollable.x);
  assert_eq!(data.area.max_offset(), x(800.0));
  assert_eq!(data.area.capture, CaptureAxes::default());
  let table = data.x.expect("it snaps on x");
  assert!(table.mandatory && data.y.is_none());
  let points: Vec<_> = table
    .points
    .iter()
    .map(|point| (point.min, point.max, point.stop))
    .collect();
  let starts = [0.0, 200.0, 400.0, 600.0, 800.0];
  assert_eq!(points, starts.map(|at| (at, at, true)));
  let inner = page.area(inner);
  assert_eq!(inner.max_offset(), y(800.0));
  assert!(inner.user_scrollable.y && inner.chains.x);
}

#[test]
fn a_viewpager_left_between_two_pages_settles_on_the_nearest() {
  for (dragged, rest) in [(42.0, 0.0), (112.0, 200.0)] {
    let Pager {
      mut page,
      scroller: pager,
      ..
    } = viewpager(&[]);
    page.user_moves(pager, x(dragged), PRESSED);
    assert_eq!(page.offset(pager), (dragged, 0.0));
    page.document.lets_go(pager);
    page.comes_to_rest(pager, x(dragged));
    assert_eq!(page.offset(pager), (rest, 0.0));
  }
}

#[test]
fn a_viewpager_that_bounces_ends_the_chain_and_keeps_its_range() {
  let data = |attributes: &[(&str, &str)]| {
    let pager = viewpager(attributes);
    pager.page.data(pager.scroller)
  };
  let mut plain = data(&[]);
  assert!(plain.area.chains.x);
  plain.area.chains.x = false;
  assert_eq!(data(&[("bounces", "true")]), plain);
}

#[test]
fn a_viewpager_opens_on_its_selected_page_and_a_disabled_one_turns_only_by_a_call() {
  let Pager {
    mut page,
    scroller: pager,
    ..
  } = viewpager(&[("select-index", "2"), ("enable-scroll", "false")]);
  assert_eq!(page.offset(pager), (400.0, 0.0));
  assert!(!page.document.is_scroll_moving(pager));
  assert_eq!(page.area(pager).user_scrollable, ScrollAxes::NONE);
  page.hand_over();
  page.invoke(pager, "selectTab", r#"{"index":3,"smooth":true}"#);
  assert!(page.document.is_scroll_moving(pager));
  assert_eq!(page.offset(pager), (400.0, 0.0));
  assert_eq!(page.hand_over(), [(pager, glide(x(600.0), false))]);
  page.comes_to_rest(pager, x(600.0));
  assert_eq!(page.offset(pager), (600.0, 0.0));
  assert!(!page.document.is_scroll_moving(pager));
}

#[test]
fn a_viewpager_resized_at_rest_stays_on_its_page() {
  let Pager {
    mut page,
    scroller: pager,
    ..
  } = viewpager(&[("select-index", "2")]);
  page.hand_over();
  page
    .document
    .write_style(pager, "width: 300px; height: 200px");
  page.flush();
  assert_eq!(page.offset(pager), (600.0, 0.0));
  assert!(!page.document.is_scroll_moving(pager));
  page.hand_over();
  assert_eq!(page.document.shown_offset(pager), x(600.0));
}

fn refresh_view(page: &mut Page) -> (NodeId, NodeId, NodeId) {
  let view = child(
    &mut page.document,
    "x-refresh-view",
    "width: 200px; height: 400px",
  );
  element_under(&mut page.document, view, "x-refresh-header", "height: 50px");
  let inner = element_under(
    &mut page.document,
    view,
    "scroll-view",
    "width: 100%; height: 100%",
  );
  page.document.set_attribute(inner, "scroll-y", "");
  element_under(
    &mut page.document,
    inner,
    "view",
    "height: 1000px; flex-shrink: 0",
  );
  element_under(&mut page.document, view, "x-refresh-footer", "height: 50px");
  page.flush();
  let container = container(&page.document, view).expect("the container");
  (view, container, inner)
}

#[test]
fn a_pull_on_a_refresh_view_rests_on_the_header_only_when_it_is_shown_far_enough() {
  for (pull, on_header) in [(50.0, true), (20.0, false)] {
    let mut page = Page::new();
    let (_, container, _) = refresh_view(&mut page);
    let content = page.offset(container).1;
    assert!(content >= 50.0 && !page.document.is_scroll_moving(container));
    page.hand_over();
    let pulled = y(content - pull);
    page.user_moves(container, pulled, PRESSED);
    assert_eq!(page.offset(container), pulled.to_tuple());
    page.flush();
    assert_eq!(page.offset(container), pulled.to_tuple());
    page.document.lets_go(container);
    page.comes_to_rest(container, pulled);
    let rest = if on_header { content - 50.0 } else { content };
    assert_eq!(page.offset(container), (0.0, rest));
  }
}

#[test]
fn a_started_refresh_rests_on_the_header_and_a_finished_one_glides_back() {
  let mut page = Page::new();
  let (view, container, _) = refresh_view(&mut page);
  let content = page.offset(container).1;
  page.hand_over();
  page.invoke(view, "autoStartRefresh", "{}");
  let on_header = y(content - 50.0);
  let place = ScrollAction::Place { to: on_header };
  assert_eq!(page.hand_over(), [(container, place)]);
  assert_eq!(page.offset(container), on_header.to_tuple());
  assert!(!page.document.is_scroll_moving(container));
  page.invoke(view, "finishRefresh", "{}");
  assert_eq!(page.offset(container), on_header.to_tuple());
  assert!(page.document.is_scroll_moving(container), "no jump");
  assert_eq!(page.hand_over(), [(container, glide(y(content), false))]);
  page.comes_to_rest(container, y(content));
  assert_eq!(page.offset(container), (0.0, content));
}

fn list(page: &mut Page, css: &str) -> (NodeId, Vec<NodeId>) {
  let style = format!("width: 100px; height: 200px; {css}");
  let list = child(&mut page.document, "list", &style);
  let cells = (0..40)
    .map(|_| element_under(&mut page.document, list, "list-item", "height: 50px"))
    .collect();
  page.flush();
  page.heard();
  (list, cells)
}

const SMOOTH: &str = r#"{"position":30,"smooth":true}"#;

fn size(page: &mut Page, cells: &[NodeId], height: f32) {
  for cell in cells {
    page
      .document
      .write_style(*cell, &format!("height: {height}px"));
  }
}

#[test]
fn a_reaimed_list_scroll_keeps_its_speed_and_ends_on_its_cell() {
  let mut page = Page::new();
  let (list, cells) = list(&mut page, "overflow-anchor: none");
  page.invoke(list, "scrollToPosition", SMOOTH);
  assert_eq!(page.hand_over(), [(list, glide(y(1500.0), false))]);
  page.document.moves(list, y(300.0), REQUESTED);
  page.flush();
  assert_eq!(page.hand_over(), []);
  size(&mut page, &cells[25..30], 60.0);
  page.flush();
  assert_eq!(page.offset(list), (0.0, 300.0));
  assert_eq!(page.hand_over(), [(list, glide(y(1550.0), true))]);
  page.comes_to_rest(list, y(1550.0));
  assert_eq!(page.offset(list), (0.0, 1550.0));
  assert!(!page.document.is_scroll_moving(list));
}

#[test]
fn an_instant_list_scroll_is_reaimed_at_the_flush_that_moved_its_cell() {
  let mut page = Page::new();
  let (list, cells) = list(&mut page, "overflow-anchor: none");
  let outcome = page.document.invoke_element_method(
    list,
    MethodCall {
      name: "scrollToPosition",
      params: r#"{"position":30}"#,
    },
  );
  assert!(!matches!(outcome, MethodOutcome::Failed(_)));
  size(&mut page, &cells[0..5], 20.0);
  page.flush();
  assert_eq!(page.offset(list), (0.0, 1350.0));
}

#[test]
fn a_press_leaves_a_list_target_and_a_drag_ends_it() {
  let mut page = Page::new();
  let (list, cells) = list(&mut page, "overflow-anchor: none");
  page.invoke(list, "scrollToPosition", SMOOTH);
  page.hand_over();
  let pressed = ScrollState {
    run: ScrollRun::Requested,
    ..PRESSED
  };
  page.document.moves(list, y(120.0), pressed);
  size(&mut page, &cells[25..26], 60.0);
  page.flush();
  assert!(page.document.is_scroll_aimed(list));
  assert_eq!(page.hand_over(), [(list, glide(y(1510.0), true))]);
  page.user_moves(list, y(152.0), PRESSED);
  assert!(!page.document.is_scroll_aimed(list));
  size(&mut page, &cells[25..26], 80.0);
  page.flush();
  page.document.lets_go(list);
  page.flush();
  assert_eq!(page.hand_over(), []);
  assert_eq!(page.offset(list), (0.0, 152.0));
}
