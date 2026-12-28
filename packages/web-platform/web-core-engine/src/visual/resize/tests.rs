// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Resize observers through a real document: the registry, the gather step
//! ([`Document::update_resize_observations`]), the broadcast loop
//! ([`Document::notify_resize_observers`]) over boxed handlers, the stale
//! bit, and node lifetime.

use std::cell::RefCell;
use std::rc::Rc;

use euclid::default::Vector2D;

use super::*;
use crate::test_common::Doc;

const BASE: &str = "page { display: flex; flex-direction: column; } \
                    view { display: flex; flex-shrink: 0; } \
                    .cell { box-sizing: border-box; width: 100px; height: 50px; \
                            padding: 5px 10px; border: 2px solid black; }";

type Log = Rc<RefCell<Vec<(ResizeObserverId, Vec<ResizeObserverEntry>)>>>;

struct Recorder {
  log: Log,
}

impl ResizeEventHandler for Recorder {
  fn notify(
    &mut self,
    document: &mut Document,
    observer: ResizeObserverId,
    entries: Vec<ResizeObserverEntry>,
  ) {
    assert!(
      observed_by(document, observer).handler.is_none(),
      "a handler is out of its observer while its notification runs"
    );
    self.log.borrow_mut().push((observer, entries));
  }
}

struct Renotifier {
  log: Log,
  target: NodeId,
}

impl ResizeEventHandler for Renotifier {
  fn notify(
    &mut self,
    document: &mut Document,
    observer: ResizeObserverId,
    entries: Vec<ResizeObserverEntry>,
  ) {
    self.log.borrow_mut().push((observer, entries));
    document.set_inline_style(self.target, "width: 300px");
    document.layout();
    assert!(document.update_resize_observations());
    document.notify_resize_observers();
  }
}

fn page(css: &str) -> Doc {
  let mut doc = Doc::with_css(&format!("{BASE}\n{css}"));
  doc.flush();
  doc
}

fn recording(doc: &mut Doc, log: &Log) -> ResizeObserverId {
  doc.dom.create_resize_observer(Box::new(Recorder {
    log: Rc::clone(log),
  }))
}

fn observed_by(document: &Document, observer: ResizeObserverId) -> &ResizeObserver {
  &document.resizes.observers[document.resizes.index(observer)]
}

fn queued(doc: &Doc, observer: ResizeObserverId) -> Vec<NodeId> {
  let queue = &observed_by(&doc.dom, observer).queue;
  queue.iter().map(|entry| entry.target).collect()
}

fn is_observed(doc: &Doc, observer: ResizeObserverId, target: NodeId) -> bool {
  let targets = &observed_by(&doc.dom, observer).targets;
  targets
    .iter()
    .any(|registration| registration.target == target)
}

fn taken(doc: &mut Doc, observer: ResizeObserverId) -> Vec<NodeId> {
  let entries = std::mem::take(&mut doc.dom.resizes.get_mut(observer).queue);
  entries.iter().map(|entry| entry.target).collect()
}

#[test]
fn the_first_update_after_observe_reports_each_target_once_a_zero_sized_one_included() {
  let mut doc = page(".empty { width: 0; height: 0; }");
  let cell = doc.el(doc.root, "view.cell");
  let empty = doc.el(doc.root, "view.empty");
  let log = Log::default();
  let observer = recording(&mut doc, &log);
  doc.dom.observe_resize(observer, cell);
  doc.dom.observe_resize(observer, empty);
  doc.flush();

  assert!(doc.dom.update_resize_observations());
  assert_eq!(
    queued(&doc, observer),
    vec![cell, empty],
    "the initial lastReportedSizes is -1 × -1, which no box has"
  );
  doc.dom.notify_resize_observers();
  assert_eq!(log.borrow().len(), 1, "one notification for the observer");
  assert_eq!(log.borrow()[0].1.len(), 2);
  assert_eq!(queued(&doc, observer), []);

  doc.flush();
  assert!(
    !doc.dom.update_resize_observations(),
    "each is reported once"
  );
}

#[test]
fn a_width_change_queues_one_entry() {
  let mut doc = page("");
  let cell = doc.el(doc.root, "view.cell");
  let observer = recording(&mut doc, &Log::default());
  doc.dom.observe_resize(observer, cell);
  doc.flush();
  assert!(doc.dom.update_resize_observations());
  assert_eq!(taken(&mut doc, observer), vec![cell]);

  doc.set_inline(cell, "width: 200px");
  doc.flush();
  assert!(doc.dom.update_resize_observations());
  assert_eq!(taken(&mut doc, observer), vec![cell]);
}

#[test]
fn observing_a_target_again_keeps_its_registration() {
  let mut doc = page("");
  let cell = doc.el(doc.root, "view.cell");
  let observer = recording(&mut doc, &Log::default());
  doc.dom.observe_resize(observer, cell);
  doc.flush();
  assert!(doc.dom.update_resize_observations());
  let _ = taken(&mut doc, observer);

  doc.dom.observe_resize(observer, cell);
  assert!(!doc.dom.update_resize_observations());
}

#[test]
fn a_layout_that_moves_no_observed_size_queues_nothing() {
  let mut doc = page(".tall { height: 10px; }");
  let above = doc.el(doc.root, "view.tall");
  let cell = doc.el(doc.root, "view.cell");
  let observer = recording(&mut doc, &Log::default());
  doc.dom.observe_resize(observer, cell);
  doc.flush();
  assert!(doc.dom.update_resize_observations());
  let _ = taken(&mut doc, observer);

  doc.set_inline(above, "height: 40px");
  doc.flush();
  assert!(doc.dom.resizes.stale, "a pass that ran sets the bit");
  assert!(!doc.dom.update_resize_observations());
  assert!(!doc.dom.resizes.stale, "an update that ran clears it");

  doc.flush();
  assert!(
    !doc.dom.resizes.stale,
    "a layout() with nothing to lay out runs no pass and sets nothing"
  );
}

#[test]
fn a_target_that_stops_being_rendered_reports_zero_once() {
  let mut doc = page(".gone { display: none; }");
  let cell = doc.el(doc.root, "view.cell");
  let observer = recording(&mut doc, &Log::default());
  doc.dom.observe_resize(observer, cell);
  doc.flush();
  assert!(doc.dom.update_resize_observations());
  let _ = taken(&mut doc, observer);

  doc.add_class(cell, "gone");
  doc.flush();
  assert!(doc.dom.update_resize_observations());
  assert_eq!(taken(&mut doc, observer), vec![cell]);
  doc.set_inline(doc.root, "padding: 1px");
  doc.flush();
  assert!(!doc.dom.update_resize_observations(), "and only once");

  doc.remove_class(cell, "gone");
  doc.flush();
  assert!(doc.dom.update_resize_observations());
  assert_eq!(queued(&doc, observer), vec![cell]);
}

#[test]
fn a_target_a_skipping_ancestor_hides_is_left_alone() {
  let mut doc = page(
    ".holder { width: 120px; height: 60px; } \
         .skip { content-visibility: hidden; } .gone { display: none; }",
  );
  let outer = doc.el(doc.root, "view");
  let holder = doc.el(outer, "view.holder");
  let inner = doc.el(holder, "view.cell");
  let observer = recording(&mut doc, &Log::default());
  for target in [holder, inner] {
    doc.dom.observe_resize(observer, target);
  }
  doc.flush();
  assert!(doc.dom.update_resize_observations());
  let _ = taken(&mut doc, observer);

  doc.add_class(holder, "skip");
  doc.flush();
  assert_eq!(
    doc.dom.observed_box_state(inner),
    BoxState::Skipped,
    "an ancestor skips it"
  );
  assert!(
    !doc.dom.update_resize_observations(),
    "no entry while skipped, and the skipping box kept its size"
  );

  doc.set_inline(holder, "width: 130px");
  doc.flush();
  assert!(doc.dom.update_resize_observations());
  assert_eq!(
    taken(&mut doc, observer),
    vec![holder],
    "the skipping element's own box is observed"
  );

  doc.remove_class(holder, "skip");
  doc.flush();
  assert!(
    !doc.dom.update_resize_observations(),
    "back at the size it last reported: nothing"
  );

  doc.add_class(holder, "skip");
  doc.set_inline(inner, "width: 150px");
  doc.flush();
  let late = recording(&mut doc, &Log::default());
  doc.dom.observe_resize(late, inner);
  assert!(
    !doc.dom.update_resize_observations(),
    "a resize under a skipping ancestor waits, as does a new observation"
  );
  doc.remove_class(holder, "skip");
  doc.flush();
  assert!(doc.dom.update_resize_observations());
  assert_eq!(queued(&doc, observer), vec![inner]);
  assert_eq!(queued(&doc, late), vec![inner]);
  let _ = taken(&mut doc, observer);

  doc.add_class(holder, "skip");
  doc.add_class(outer, "gone");
  doc.flush();
  assert_eq!(doc.dom.observed_box_state(inner), BoxState::NotRendered);
  assert!(doc.dom.update_resize_observations());
  assert_eq!(taken(&mut doc, observer), vec![holder, inner]);
}

#[test]
fn an_unlinked_live_target_reports_zero() {
  let mut doc = page("");
  let cell = doc.el(doc.root, "view.cell");
  let observer = recording(&mut doc, &Log::default());
  doc.dom.observe_resize(observer, cell);
  doc.flush();
  assert!(doc.dom.update_resize_observations());
  let _ = taken(&mut doc, observer);

  doc.dom.remove_element(cell);
  doc.flush();
  assert!(doc.dom.update_resize_observations());
  assert_eq!(taken(&mut doc, observer), vec![cell]);
  assert!(
    is_observed(&doc, observer, cell),
    "a live node stays observed"
  );
}

#[test]
fn a_scroll_resizes_nothing_and_leaves_the_bit_clear() {
  let mut doc = page(
    ".scroller { overflow: scroll; width: 100px; height: 100px; } \
         .content { width: 100px; height: 400px; }",
  );
  let scroller = doc.el(doc.root, "view.scroller");
  let content = doc.el(scroller, "view.content");
  let observer = recording(&mut doc, &Log::default());
  for target in [scroller, content] {
    doc.dom.observe_resize(observer, target);
  }
  doc.dom.layout_with_relevance();
  assert!(doc.dom.update_resize_observations());
  let _ = taken(&mut doc, observer);

  assert_eq!(
    doc.dom.scroll_to(scroller, Vector2D::new(0.0, 120.0)),
    Vector2D::new(0.0, 120.0)
  );
  doc.dom.layout_with_relevance();
  assert!(
    !doc.dom.resizes.stale,
    "neither the scroll nor a render that laid nothing out sets the bit"
  );
  assert!(!doc.dom.update_resize_observations());
}

#[test]
fn no_update_runs_before_the_first_layout() {
  let mut doc = Doc::with_css(BASE);
  let cell = doc.el(doc.root, "view.cell");
  let observer = recording(&mut doc, &Log::default());
  doc.dom.observe_resize(observer, cell);
  assert!(!doc.dom.update_resize_observations());
  assert!(doc.dom.resizes.stale, "the bit waits for the first layout");

  doc.flush();
  assert!(doc.dom.update_resize_observations());
  assert_eq!(
    queued(&doc, observer),
    vec![cell],
    "no 0 × 0 entry from before the layout"
  );
}

#[test]
fn freeing_an_observed_node_drops_its_registrations_and_entries() {
  let mut doc = page("");
  let kept = doc.el(doc.root, "view.cell");
  let freed = doc.el(doc.root, "view.cell");
  let log = Log::default();
  let observer = recording(&mut doc, &log);
  doc.dom.observe_resize(observer, kept);
  doc.dom.observe_resize(observer, freed);
  doc.flush();
  assert!(doc.dom.update_resize_observations());

  doc.dom.drop_element(freed);
  assert!(!is_observed(&doc, observer, freed));
  assert!(is_observed(&doc, observer, kept));
  assert_eq!(
    queued(&doc, observer),
    vec![kept],
    "no entry names a freed node"
  );
  doc.dom.notify_resize_observers();
  assert_eq!(log.borrow().len(), 1);
}

#[test]
fn a_loop_run_from_inside_a_notification_leaves_its_own_entries_queued() {
  let mut doc = page("");
  let cell = doc.el(doc.root, "view.cell");
  let log = Log::default();
  let observer = doc.dom.create_resize_observer(Box::new(Renotifier {
    log: Rc::clone(&log),
    target: cell,
  }));
  doc.dom.observe_resize(observer, cell);
  doc.flush();
  assert!(doc.dom.update_resize_observations());
  doc.dom.notify_resize_observers();

  assert_eq!(log.borrow().len(), 1, "the inner loop skipped the observer");
  assert_eq!(queued(&doc, observer), vec![cell]);
  assert!(
    observed_by(&doc.dom, observer).handler.is_some(),
    "its handler is back"
  );
}

#[test]
fn unobserve_keeps_the_queue() {
  let mut doc = page("");
  let cell = doc.el(doc.root, "view.cell");
  let observer = recording(&mut doc, &Log::default());
  doc.dom.observe_resize(observer, cell);
  doc.flush();
  assert!(doc.dom.update_resize_observations());

  doc.dom.unobserve_resize(observer, cell);
  assert!(!is_observed(&doc, observer, cell));
  assert_eq!(taken(&mut doc, observer), vec![cell]);
}
