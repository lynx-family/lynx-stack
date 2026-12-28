// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Tests of the scrolling elements in a document that drives its scrolls,
//! with the calls a runtime makes in their order: input or a frame, the
//! events it caused, and a flush that follows the lists' targets.

use euclid::default::Point2D;

use super::refresh_view::container;
use super::test_support::{TestDocument as _, child, element_under};
use super::{
  AdoptedScroll, ComponentEvent, Components, HeardScrolls, LynxDocument, PageConfig, Viewport,
};
use crate::input::PointerKind;
use crate::link::event::EventDetail;
use crate::link::scroll::{PointerAnswer, WheelUnit};
use crate::link::{MethodCall, MethodOutcome, NodeId, Vector2D};

const FRAME: f64 = 1.0 / 60.0;

const HEARD: HeardScrolls = HeardScrolls {
  scroll: true,
  scroll_end: true,
};

struct Page {
  components: Components,
  document: LynxDocument,
  now: f64,
  heard: Vec<(NodeId, &'static str, f32)>,
}

impl Page {
  fn new() -> Self {
    let components = Components::default();
    let document = components.new_document(Viewport::new(400.0, 800.0), PageConfig::default());
    Self {
      components,
      document,
      now: 1.0,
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

  fn frame(&mut self) -> bool {
    self.now += FRAME;
    self.document.advance_scrolls(self.now);
    self.report();
    self.flush();
    self.document.scrolls_move()
  }

  fn run(&mut self) {
    for _ in 0..600 {
      if !self.frame() {
        return;
      }
    }
    panic!("never came to rest");
  }

  fn down(&mut self, target: NodeId, kind: PointerKind, at: (f32, f32)) -> PointerAnswer {
    let answer = self
      .document
      .pointer_down(target, 1, kind, at.into(), self.now, false);
    self.report();
    answer
  }

  fn drag_to(&mut self, x: f32, y: f32) -> PointerAnswer {
    self.now += FRAME;
    let answer = self
      .document
      .pointer_move(1, Point2D::new(x, y), self.now, false);
    self.report();
    self.flush();
    answer
  }

  fn quiet_release(&mut self) {
    self.now += 1.0;
    self.document.pointer_up(1, self.now);
    self.report();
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

  fn heard(&mut self) -> Vec<(NodeId, &'static str, f32)> {
    std::mem::take(&mut self.heard)
  }
}

fn close(value: f32, expected: f32) {
  assert!((value - expected).abs() < 0.01, "{value} for {expected}");
}

fn scroll_view(page: &mut Page, content: &str) -> (NodeId, NodeId) {
  let view = child(
    &mut page.document,
    "scroll-view",
    "width: 100px; height: 100px",
  );
  page.document.set_attribute(view, "scroll-y", "");
  let content = element_under(&mut page.document, view, "view", content);
  page.flush();
  page.heard();
  (view, content)
}

#[test]
fn a_drag_fires_scroll_for_each_move_and_one_scrollend_after_its_release() {
  let mut page = Page::new();
  let (view, content) = scroll_view(&mut page, "height: 1000px; flex-shrink: 0");
  page.down(content, PointerKind::Touch, (50.0, 90.0));
  page.drag_to(50.0, 72.0);
  page.drag_to(50.0, 62.0);
  assert_eq!(
    page.heard(),
    [(view, "scroll", 10.0), (view, "scroll", 10.0)]
  );
  page.quiet_release();
  assert_eq!(page.heard(), [(view, "scrollend", 0.0)]);
  page.frame();
  assert_eq!(page.heard(), []);
}

#[test]
fn an_instant_scroll_request_fires_scroll_then_scrollend_at_once() {
  let mut page = Page::new();
  let (view, _) = scroll_view(&mut page, "height: 1000px; flex-shrink: 0");
  page.invoke(view, "scrollTo", r#"{"offset":40}"#);
  assert_eq!(
    page.heard(),
    [(view, "scroll", 40.0), (view, "scrollend", 0.0)]
  );
}

#[test]
fn a_move_the_browser_made_fires_once_and_its_echo_nothing() {
  let mut page = Page::new();
  let (view, _) = scroll_view(&mut page, "height: 1000px; flex-shrink: 0");
  let adopted = |at_rest: bool| AdoptedScroll {
    offset: Vector2D::new(0.0, 40.0),
    at_rest,
  };
  for at_rest in [false, false, true, true] {
    page
      .components
      .adopt_scroll(&mut page.document, view, adopted(at_rest));
    page.report();
  }
  assert_eq!(
    page.heard(),
    [(view, "scroll", 40.0), (view, "scrollend", 0.0)]
  );
}

#[test]
fn a_mouse_drag_on_selectable_text_does_not_scroll_and_a_touch_drag_does() {
  for (kind, selectable, scrolls) in [
    (PointerKind::Mouse, true, false),
    (PointerKind::Mouse, false, true),
    (PointerKind::Touch, true, true),
  ] {
    let mut page = Page::new();
    page.document.set_mouse_drag_scrolls(true);
    let (view, content) = scroll_view(&mut page, "height: 1000px; flex-shrink: 0");
    let text = element_under(&mut page.document, content, "text", "");
    if selectable {
      page.document.set_attribute(text, "text-selection", "true");
    }
    let raw = element_under(&mut page.document, text, "raw-text", "");
    page.document.set_attribute(raw, "text", "words");
    page.flush();
    page.down(text, kind, (50.0, 90.0));
    page.drag_to(50.0, 40.0);
    assert_eq!(page.offset(view).1 > 0.0, scrolls, "{kind:?} {selectable}");
  }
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
fn a_scroll_in_the_slot_folds_the_header_first_and_unfolds_it_last() {
  let mut page = Page::new();
  let (coordinator, inner) = coordinator(&mut page, "");
  for (step, folded, scrolled) in [
    (150.0, 150.0, 0.0),
    (150.0, 200.0, 100.0),
    (-50.0, 200.0, 50.0),
    (-150.0, 100.0, 0.0),
  ] {
    page.document.scroll_wheel(
      inner,
      Vector2D::new(0.0, step),
      WheelUnit::Pixel,
      page.now,
      false,
    );
    page.flush();
    close(page.offset(coordinator).1, folded);
    close(page.offset(inner).1, scrolled);
  }
}

#[test]
fn a_fling_folds_the_header_and_goes_on_into_the_content() {
  let mut page = Page::new();
  let (coordinator, inner) = coordinator(&mut page, "");
  page.down(inner, PointerKind::Touch, (50.0, 500.0));
  for step in 1_u8..=5 {
    page.drag_to(50.0, 500.0 - 30.0 * f32::from(step));
  }
  close(page.offset(coordinator).1, 142.0);
  page.document.pointer_up(1, page.now);
  page.run();
  close(page.offset(coordinator).1, 200.0);
  assert!(page.offset(inner).1 > 200.0);
}

#[test]
fn a_coordinator_that_is_not_user_scrollable_never_folds() {
  let mut page = Page::new();
  let (coordinator, inner) = coordinator(&mut page, "enable-scroll");
  let step = Vector2D::new(0.0, 150.0);
  page
    .document
    .scroll_wheel(inner, step, WheelUnit::Pixel, page.now, false);
  close(page.offset(coordinator).1, 0.0);
  close(page.offset(inner).1, 150.0);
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
fn a_viewpager_drag_returns_under_half_a_page_and_turns_past_it() {
  for (to, dragged, rest) in [(100.0, 42.0, 0.0), (30.0, 112.0, 200.0)] {
    let Pager {
      mut page,
      scroller: pager,
      inner,
    } = viewpager(&[]);
    page.down(inner, PointerKind::Touch, (150.0, 50.0));
    page.drag_to(to, 50.0);
    close(page.offset(pager).0, dragged);
    page.quiet_release();
    page.frame();
    page.frame();
    assert!((page.offset(pager).0 - rest).abs() > 1.0, "a glide");
    page.run();
    close(page.offset(pager).0, rest);
    close(page.offset(inner).1, 0.0);
  }
}

#[test]
fn a_viewpager_flick_over_a_vertical_scroller_turns_exactly_one_page() {
  let Pager {
    mut page,
    scroller: pager,
    inner,
  } = viewpager(&[]);
  page.down(inner, PointerKind::Touch, (190.0, 50.0));
  for x in [170.0, 150.0, 130.0] {
    page.drag_to(x, 50.0);
  }
  page.document.pointer_up(1, page.now);
  while page.frame() {
    assert!(page.offset(pager).0 <= 200.0, "passed the next page");
  }
  close(page.offset(pager).0, 200.0);
}

#[test]
fn a_viewpager_at_its_end_does_not_stretch_whether_it_bounces_or_not() {
  for attributes in [&[][..], &[("bounces", "true")][..]] {
    let Pager {
      mut page,
      scroller: pager,
      inner,
    } = viewpager(attributes);
    page.down(inner, PointerKind::Touch, (50.0, 50.0));
    assert!(!page.drag_to(150.0, 50.0).consumed);
    close(page.offset(pager).0, 0.0);
  }
}

#[test]
fn a_viewpager_opens_on_its_selected_page_and_a_disabled_one_turns_only_by_a_call() {
  let Pager {
    mut page,
    scroller: pager,
    inner,
  } = viewpager(&[("select-index", "2"), ("enable-scroll", "false")]);
  close(page.offset(pager).0, 400.0);
  assert!(!page.document.scrolls_move());
  page.down(inner, PointerKind::Touch, (190.0, 50.0));
  page.drag_to(30.0, 50.0);
  close(page.offset(pager).0, 400.0);
  page.quiet_release();
  page.invoke(pager, "selectTab", r#"{"index":3,"smooth":true}"#);
  assert!(page.document.scrolls_move());
  page.run();
  close(page.offset(pager).0, 600.0);
}

#[test]
fn a_viewpager_resized_at_rest_stays_on_its_page() {
  let Pager {
    mut page,
    scroller: pager,
    ..
  } = viewpager(&[("select-index", "2")]);
  page
    .document
    .write_style(pager, "width: 300px; height: 200px");
  page.flush();
  close(page.offset(pager).0, 600.0);
  assert!(!page.document.scrolls_move());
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
    let (_, container, inner) = refresh_view(&mut page);
    let content = page.offset(container).1;
    assert!(content >= 50.0 && !page.document.scrolls_move());
    page.down(inner, PointerKind::Touch, (100.0, 200.0));
    page.drag_to(100.0, 208.0 + pull);
    close(page.offset(container).1, content - pull);
    page.flush();
    close(page.offset(container).1, content - pull);
    page.quiet_release();
    page.run();
    let rest = if on_header { content - 50.0 } else { content };
    close(page.offset(container).1, rest);
  }
}

#[test]
fn a_started_refresh_rests_on_the_header_and_a_finished_one_glides_back() {
  let mut page = Page::new();
  let (view, container, _) = refresh_view(&mut page);
  let content = page.offset(container).1;
  page.invoke(view, "autoStartRefresh", "{}");
  page.run();
  close(page.offset(container).1, content - 50.0);
  page.invoke(view, "finishRefresh", "{}");
  assert!(page.document.scrolls_move(), "a glide, not a jump");
  page.run();
  close(page.offset(container).1, content);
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
  for _ in 0..6 {
    page.frame();
  }
  let before = page.offset(list).1;
  page.frame();
  let at = page.offset(list).1;
  let step = at - before;
  assert!(step > 5.0);
  size(&mut page, &cells[25..30], 60.0);
  page.flush();
  close(page.offset(list).1, at);
  page.frame();
  let next = page.offset(list).1 - at;
  assert!(next > step * 0.6, "{next} after {step}");
  page.run();
  close(page.offset(list).1, 1550.0);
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
  close(page.offset(list).1, 1350.0);
}

#[test]
fn a_press_leaves_a_list_target_and_a_drag_ends_it() {
  let mut page = Page::new();
  let (list, cells) = list(&mut page, "overflow-anchor: none");
  page.invoke(list, "scrollToPosition", SMOOTH);
  for _ in 0..4 {
    page.frame();
  }
  let answer = page.down(cells[4], PointerKind::Touch, (50.0, 100.0));
  assert!(answer.tracked && !answer.stopped);
  size(&mut page, &cells[25..26], 60.0);
  page.frame();
  assert!(page.document.is_scroll_aimed(list));
  assert!(page.drag_to(50.0, 60.0).consumed);
  let at = page.offset(list).1;
  size(&mut page, &cells[25..26], 80.0);
  page.flush();
  page.quiet_release();
  page.run();
  close(page.offset(list).1, at);
}
