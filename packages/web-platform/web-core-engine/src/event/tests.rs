// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Path-construction behavior, asserted against the WHATWG algorithm. The
//! shadow cases live here rather than in `tree::shadow` because what they
//! exercise is retargeting, which only the event path performs.

use super::EventStep;
use crate::tree::document::tests::device;
use crate::tree::document::{Document, NodeId};
use crate::tree::node::Node;

fn nested() -> (Document, NodeId, NodeId, NodeId) {
  let mut document: Document = Document::new(device(), "page");
  let page = document.document_element().id();
  let outer = document.create_element("view");
  let inner = document.create_element("view");
  document.append_child(page, outer);
  document.append_child(outer, inner);
  (document, page, outer, inner)
}

fn document_node(document: &Document) -> NodeId {
  document.root_node().id()
}

fn nodes(steps: &[EventStep]) -> Vec<NodeId> {
  steps.iter().map(|step| step.node).collect()
}

#[test]
fn a_bubbling_event_walks_root_inward_then_target_outward() {
  let (document, page, outer, inner) = nested();
  let root = document_node(&document);
  let steps = document.event_steps(inner, true, false);

  assert_eq!(
    nodes(steps.steps()),
    vec![root, page, outer, inner, inner, outer, page, root],
    "capture runs root first, bubble runs target first, and the target is in both"
  );
}

#[test]
fn the_target_appears_once_per_pass_at_target_phase() {
  let (document, _page, _outer, inner) = nested();
  let steps = document.event_steps(inner, true, false);

  let at_target: Vec<EventStep> = steps
    .steps()
    .iter()
    .copied()
    .filter(|step| step.node == inner)
    .collect();
  assert_eq!(at_target.len(), 2);
  assert!(
    at_target.iter().all(|step| step.node == step.target),
    "an at-target step is one whose target is itself"
  );
  assert_eq!(
    at_target
      .iter()
      .map(|step| step.capture)
      .collect::<Vec<_>>(),
    vec![true, false],
    "the capture pass reaches the target before the bubble pass does"
  );
}

#[test]
fn a_non_bubbling_event_still_captures_but_bubbles_only_at_the_target() {
  let (document, page, outer, inner) = nested();
  let root = document_node(&document);
  let steps = document.event_steps(inner, false, false);

  assert_eq!(
    nodes(steps.steps()),
    vec![root, page, outer, inner, inner],
    "the bubble pass drops every non-target step, and the target keeps both turns"
  );
}

#[test]
fn a_detached_subtree_ends_at_its_topmost_ancestor() {
  let mut document: Document = Document::new(device(), "page");
  let orphan = document.create_element("view");
  let child = document.create_element("view");
  document.append_child(orphan, child);

  let steps = document.event_steps(child, true, false);
  assert_eq!(
    nodes(steps.steps()),
    vec![orphan, child, child, orphan],
    "a detached target still produces a path, ending where the parent chain does"
  );
}

#[test]
fn a_step_that_outlived_its_node_names_nothing_rather_than_a_stranger() {
  let (mut document, _page, outer, inner) = nested();
  let steps = document.event_steps(inner, true, false);

  document.remove_element(outer);
  assert!(
    steps
      .steps()
      .iter()
      .all(|step| document.get(step.node).is_some())
  );

  document.drop_subtree(outer);
  assert!(document.get(outer).is_none() && document.get(inner).is_none());
  let live = steps
    .steps()
    .iter()
    .filter(|step| document.get(step.node).is_some())
    .count();
  assert_eq!(live, 4, "only the page and document steps still resolve");
}

#[test]
#[should_panic(expected = "stale target NodeId")]
fn a_path_from_a_freed_node_is_refused() {
  let (mut document, _page, _outer, inner) = nested();
  document.drop_element(inner);
  let _ = document.event_steps(inner, true, false);
}

fn shadow_tree() -> (Document, NodeId, NodeId, NodeId) {
  let mut document: Document = Document::new(device(), "page");
  let page = document.document_element().id();
  let host = document.create_element("view");
  document.append_child(page, host);
  let root = document.attach_shadow(host);
  let button = document.create_element("view");
  document.append_child(root, button);
  (document, host, root, button)
}

#[test]
fn a_composed_event_retargets_to_the_host_outside_the_shadow_tree() {
  let (document, host, shadow_root, button) = shadow_tree();
  let page = document.document_element().id();
  let root = document_node(&document);
  let steps = document.event_steps(button, true, true);

  let bubble: Vec<EventStep> = steps
    .steps()
    .iter()
    .copied()
    .filter(|step| !step.capture)
    .collect();
  assert_eq!(nodes(&bubble), vec![button, shadow_root, host, page, root]);
  assert_eq!(
    bubble.iter().map(|step| step.target).collect::<Vec<_>>(),
    vec![button, button, host, host, host],
    "the outer tree sees the host, never the node inside the shadow tree"
  );
  assert_eq!(
    bubble
      .iter()
      .map(|step| step.node == step.target)
      .collect::<Vec<_>>(),
    vec![true, false, true, false, false],
    "the host is an at-target step: it is the target the outer tree sees"
  );
}

#[test]
fn a_closed_shadow_root_retargets_the_same_way() {
  let (document, host, _shadow_root, button) = shadow_tree();
  let page = document.document_element().id();
  let root = document_node(&document);
  let steps = document.event_steps(button, true, true);

  for node in [host, page, root] {
    let targets: Vec<NodeId> = steps
      .steps()
      .iter()
      .filter(|step| step.node == node)
      .map(|step| step.target)
      .collect();
    assert!(
      !targets.is_empty() && targets.iter().all(|target| *target == host),
      "node {node} was told the target is {targets:?}, not the host"
    );
  }
}

#[test]
fn a_non_composed_event_stops_at_the_shadow_root_it_started_under() {
  let (document, _host, shadow_root, button) = shadow_tree();
  let steps = document.event_steps(button, true, false);

  assert_eq!(
    nodes(steps.steps()),
    vec![shadow_root, button, button, shadow_root],
    "without `composed` the path never reaches the host"
  );
}

#[test]
fn a_slotted_node_walks_up_through_its_slot_without_retargeting() {
  let mut document: Document = Document::new(device(), "page");
  let page = document.document_element().id();
  let host = document.create_element("view");
  document.append_child(page, host);
  let shadow_root = document.attach_shadow(host);
  let wrapper = document.create_element("view");
  document.append_child(shadow_root, wrapper);
  let slot = document.create_element("slot");
  document.append_child(wrapper, slot);
  let light = document.create_element("view");
  document.append_child(host, light);
  assert_eq!(document.assigned_slot(light), Some(slot));

  let steps = document.event_steps(light, true, false);
  let bubble: Vec<EventStep> = steps
    .steps()
    .iter()
    .copied()
    .filter(|step| !step.capture)
    .collect();
  assert_eq!(
    nodes(&bubble),
    vec![
      light,
      slot,
      wrapper,
      shadow_root,
      host,
      page,
      document_node(&document)
    ]
  );
  assert!(
    bubble.iter().all(|step| step.target == light),
    "nothing is retargeted: the target never left the tree it started in"
  );
}

#[test]
fn retargeting_chains_across_two_shadow_boundaries() {
  let mut document: Document = Document::new(device(), "page");
  let page = document.document_element().id();
  let outer_host = document.create_element("view");
  document.append_child(page, outer_host);
  let outer_root = document.attach_shadow(outer_host);
  let inner_host = document.create_element("view");
  document.append_child(outer_root, inner_host);
  let inner_root = document.attach_shadow(inner_host);
  let button = document.create_element("view");
  document.append_child(inner_root, button);

  let steps = document.event_steps(button, true, true);
  let bubble: Vec<EventStep> = steps
    .steps()
    .iter()
    .copied()
    .filter(|step| !step.capture)
    .collect();

  assert_eq!(
    nodes(&bubble),
    vec![
      button,
      inner_root,
      inner_host,
      outer_root,
      outer_host,
      page,
      document_node(&document)
    ]
  );
  assert_eq!(
    bubble.iter().map(|step| step.target).collect::<Vec<_>>(),
    vec![
      button, button, inner_host, inner_host, outer_host, outer_host, outer_host
    ],
    "each boundary re-targets again: the outer tree learns only the outermost host"
  );
}

#[test]
fn a_shadow_host_keeps_its_bubble_turn_when_the_event_does_not_bubble() {
  let (document, host, _shadow_root, button) = shadow_tree();
  let steps = document.event_steps(button, false, true);

  let bubble: Vec<NodeId> = steps
    .steps()
    .iter()
    .filter(|step| !step.capture)
    .map(|step| step.node)
    .collect();
  assert_eq!(bubble, vec![button, host]);
}

fn literally_is_ancestor(document: &Document, ancestor: NodeId, node: NodeId) -> bool {
  let mut current = Some(node);
  while let Some(id) = current {
    if id == ancestor {
      return true;
    }
    current = document.get(id).and_then(Node::parent_id);
  }
  false
}

fn literal_path(
  document: &Document,
  target: NodeId,
  composed: bool,
) -> Vec<(NodeId, NodeId, bool)> {
  let mut path = vec![(target, target, true)];
  let target_root = document.tree_root(target);
  let mut current_target = target;
  let mut current_root = target_root;
  let mut node = target;
  while let Some(parent) = document.event_parent(node, composed, target_root) {
    let at_target = !literally_is_ancestor(document, current_root, parent);
    if at_target {
      current_target = parent;
      current_root = document.tree_root(parent);
    }
    path.push((parent, current_target, at_target));
    node = parent;
  }
  path
}

fn shapes() -> Vec<(&'static str, Document, Vec<NodeId>)> {
  let mut shapes = Vec::new();

  let mut flat: Document = Document::new(device(), "page");
  let page = flat.document_element().id();
  let mut parent = page;
  for _ in 0..3 {
    let child = flat.create_element("view");
    flat.append_child(parent, child);
    parent = child;
  }
  let roots = vec![flat.root_node().id()];
  shapes.push(("flat chain", flat, roots));

  let (shadow, ..) = shadow_tree();
  let roots = vec![shadow.root_node().id()];
  shapes.push(("one shadow root", shadow, roots));
  let (closed, ..) = shadow_tree();
  let roots = vec![closed.root_node().id()];
  shapes.push(("one closed shadow root", closed, roots));

  let mut slotted: Document = Document::new(device(), "page");
  let page = slotted.document_element().id();
  let host = slotted.create_element("view");
  slotted.append_child(page, host);
  let root = slotted.attach_shadow(host);
  let wrapper = slotted.create_element("view");
  slotted.append_child(root, wrapper);
  let slot = slotted.create_element("slot");
  slotted.append_child(wrapper, slot);
  let light = slotted.create_element("view");
  slotted.append_child(host, light);
  let light_child = slotted.create_element("view");
  slotted.append_child(light, light_child);
  let roots = vec![slotted.root_node().id()];
  shapes.push(("slotted light content", slotted, roots));

  let mut nested: Document = Document::new(device(), "page");
  let page = nested.document_element().id();
  let outer_host = nested.create_element("view");
  nested.append_child(page, outer_host);
  let outer_root = nested.attach_shadow(outer_host);
  let inner_host = nested.create_element("view");
  nested.append_child(outer_root, inner_host);
  let inner_root = nested.attach_shadow(inner_host);
  let button = nested.create_element("view");
  nested.append_child(inner_root, button);
  let roots = vec![nested.root_node().id()];
  shapes.push(("nested shadow roots", nested, roots));

  let mut both: Document = Document::new(device(), "page");
  let page = both.document_element().id();
  let outer_host = both.create_element("view");
  both.append_child(page, outer_host);
  let outer_root = both.attach_shadow(outer_host);
  let slot = both.create_element("slot");
  both.append_child(outer_root, slot);
  let inner_host = both.create_element("view");
  both.append_child(outer_host, inner_host);
  let inner_root = both.attach_shadow(inner_host);
  let deep = both.create_element("view");
  both.append_child(inner_root, deep);
  let roots = vec![both.root_node().id()];
  shapes.push(("a slotted element that is itself a host", both, roots));

  let mut orphan: Document = Document::new(device(), "page");
  let top = orphan.create_element("view");
  let child = orphan.create_element("view");
  orphan.append_child(top, child);
  let host = orphan.create_element("view");
  orphan.append_child(child, host);
  orphan.attach_shadow(host);
  let roots = vec![orphan.root_node().id(), top];
  shapes.push(("a detached subtree", orphan, roots));

  shapes
}

fn every_node(document: &Document, roots: &[NodeId]) -> Vec<NodeId> {
  let mut found = Vec::new();
  let mut stack = roots.to_vec();
  while let Some(id) = stack.pop() {
    let Some(node) = document.get(id) else {
      continue;
    };
    found.push(id);
    stack.extend_from_slice(node.child_ids());
    if let Some(root) = document.shadow_root(id) {
      stack.push(root);
    }
  }
  found
}

#[test]
fn the_one_comparison_retargeting_rule_agrees_with_the_standards_predicate() {
  let mut checked = 0;
  for (name, document, roots) in shapes() {
    for target in every_node(&document, &roots) {
      for composed in [false, true] {
        let actual: Vec<(NodeId, NodeId, bool)> = document
          .event_path(target, composed)
          .0
          .into_iter()
          .map(|entry| (entry.node, entry.target, entry.at_target))
          .collect();
        assert_eq!(
          actual,
          literal_path(&document, target, composed),
          "{name}: target {target}, composed {composed}"
        );
        for (node, entry_target, at_target) in &actual {
          assert_eq!(
            *at_target,
            node == entry_target,
            "{name}: entry {node} claims at_target {at_target} with target {entry_target}"
          );
        }
        checked += 1;
      }
    }
  }
  assert!(checked > 80, "only {checked} paths compared");
}

mod rust_walk {
  use std::sync::{Arc, Mutex};

  use euclid::default::Point2D;

  use super::super::{ElementEvent, EventDetail, EventPhase, ListenerKinds};
  use crate::input::PointerKind;
  use crate::tree::custom::CustomElement;
  use crate::tree::document::tests::device;
  use crate::tree::document::{Document, NodeId};

  type Log = Arc<Mutex<Vec<String>>>;

  struct Listener {
    who: &'static str,
    log: Log,
  }

  impl CustomElement for Listener {
    fn observed_events(&self) -> &'static [&'static str] {
      &["pointerdown"]
    }

    fn handle_event(&self, _document: &mut Document, _element: NodeId, event: &ElementEvent<'_>) {
      let phase = match event.phase() {
        EventPhase::Capturing => "capture",
        EventPhase::AtTarget => "at-target",
        EventPhase::Bubbling => "bubble",
      };
      let EventDetail::Pointer { position, .. } = event.detail() else {
        panic!("only a pointer event is dispatched here")
      };
      self.log.lock().expect("never poisoned").push(format!(
        "{}:{}:{phase}:{}",
        self.who,
        event.type_name(),
        position.x
      ));
    }
  }

  fn page(log: &Log) -> (Document, NodeId, NodeId) {
    let mut document: Document = Document::new(device(), "page");
    document.define(
      "probe-outer",
      Box::new(Listener {
        who: "outer",
        log: Arc::clone(log),
      }),
    );
    document.define(
      "probe-inner",
      Box::new(Listener {
        who: "inner",
        log: Arc::clone(log),
      }),
    );
    let page = document.document_element().id();
    let outer = document.create_element("probe-outer");
    let inner = document.create_element("probe-inner");
    document.append_child(page, outer);
    document.append_child(outer, inner);
    (document, outer, inner)
  }

  fn pointer(x: f32) -> EventDetail {
    EventDetail::Pointer {
      position: Point2D::new(x, 0.0),
      id: 1,
      device: PointerKind::Touch,
      button: 0,
      buttons: 1,
    }
  }

  fn take(log: &Log) -> Vec<String> {
    std::mem::take(&mut *log.lock().expect("never poisoned"))
  }

  #[test]
  fn a_type_no_definition_observes_walks_nothing() {
    let log = Log::default();
    let (mut document, _outer, inner) = page(&log);
    assert!(document.observes_event("pointerdown"));
    assert!(!document.observes_event("click"));
    document.dispatch_element_event(inner, "click", &pointer(1.0), true, true);
    assert!(
      take(&log).is_empty(),
      "a defined element on the path hears only what its definition observes"
    );
  }

  #[test]
  fn an_observed_name_is_live_while_an_element_observing_it_exists() {
    let mut document: Document = Document::new(device(), "page");
    let log = Log::default();
    for name in ["probe-outer", "probe-inner"] {
      document.define(
        name,
        Box::new(Listener {
          who: name,
          log: Arc::clone(&log),
        }),
      );
    }
    assert!(
      document.take_observed_name_changes().is_empty(),
      "a definition alone makes nothing live"
    );
    assert!(document.observes_event("pointerdown"));

    let page = document.document_element().id();
    let outer = document.create_element("probe-outer");
    assert_eq!(
      document.take_observed_name_changes(),
      [("pointerdown", true)]
    );
    let inner = document.create_element("probe-inner");
    let second = document.create_element("probe-inner");
    document.append_child(page, outer);
    document.append_child(outer, inner);
    assert!(
      document.take_observed_name_changes().is_empty(),
      "already live: connecting and more instances change nothing"
    );

    document.drop_element(inner);
    document.drop_element(outer);
    assert!(
      document.take_observed_name_changes().is_empty(),
      "`second` still observes it, unconnected"
    );
    document.drop_element(second);
    assert_eq!(
      document.take_observed_name_changes(),
      [("pointerdown", false)]
    );
    assert!(document.observes_event("pointerdown"));

    let brief = document.create_element("probe-outer");
    document.drop_element(brief);
    assert!(
      document.take_observed_name_changes().is_empty(),
      "a change undone before the drain is not reported"
    );
    assert_eq!(take(&log), [] as [String; 0]);
  }

  #[test]
  fn a_walk_delivers_in_order_and_a_non_bubbling_one_skips_the_bubble_pass() {
    let log = Log::default();
    let (mut document, _outer, inner) = page(&log);
    document.dispatch_element_event(inner, "pointerdown", &pointer(3.0), true, true);
    assert_eq!(
      take(&log),
      [
        "outer:pointerdown:capture:3",
        "inner:pointerdown:at-target:3",
        "outer:pointerdown:bubble:3",
      ],
      "capture root-inward, the target once, bubble outward, with the caller's detail"
    );
    document.dispatch_element_event(inner, "pointerdown", &pointer(0.0), false, true);
    assert_eq!(
      take(&log),
      [
        "outer:pointerdown:capture:0",
        "inner:pointerdown:at-target:0"
      ]
    );
  }

  #[test]
  fn a_step_freed_mid_walk_is_skipped_unreported() {
    let log = Log::default();
    let (mut document, outer, inner) = page(&log);
    let page = document.document_element().id();
    for node in [page, inner] {
      document.add_listener(node, "pointerdown", ListenerKinds::from_bits(3));
    }
    let steps = document.event_steps(inner, true, true);
    let detail = pointer(0.0);
    let mut walk = document.event_walk(&steps, "pointerdown", &detail);
    let first = document
      .advance_segment(&mut walk)
      .expect("the page's capture listener");
    assert_eq!((first[0].node, first.len()), (page, 1));

    document.drop_subtree(outer);
    assert!(
      document.advance_segment(&mut walk).is_none(),
      "a step whose node or target was freed resolves to nothing"
    );
    assert_eq!(take(&log), [] as [String; 0]);
  }
}

mod listener_table {
  use super::{nested, shadow_tree};
  use crate::event::{ElementEvent, EventDetail, ListenerKinds};
  use crate::tree::custom::CustomElement;
  use crate::tree::document::tests::device;
  use crate::tree::document::{Document, NodeId};

  const BUBBLE: ListenerKinds = ListenerKinds::PATH_BUBBLE;
  const CAPTURE: ListenerKinds = ListenerKinds::PATH_CAPTURE;
  const GLOBAL: ListenerKinds = ListenerKinds::GLOBAL;
  const BUBBLE_AND_CAPTURE: ListenerKinds = ListenerKinds::from_bits(3);

  fn reached(document: &mut Document, target: NodeId, name: &str) -> (Vec<NodeId>, bool) {
    let steps = document.event_steps(target, true, true);
    let mut walk = document.event_walk(&steps, name, &EventDetail::None);
    let path = document
      .advance_segment(&mut walk)
      .into_iter()
      .flatten()
      .map(|step| step.node)
      .collect();
    (path, document.has_global_listener(name))
  }

  #[test]
  fn a_repeated_add_replaces_the_kinds_and_moves_the_counts_by_the_difference() {
    let (mut document, _page, _outer, inner) = nested();
    document.add_listener(inner, "tap", BUBBLE);
    assert_eq!(reached(&mut document, inner, "tap"), (vec![inner], false));
    document.add_listener(inner, "tap", ListenerKinds::from_bits(5));
    assert_eq!(reached(&mut document, inner, "tap"), (vec![inner], true));
    document.add_listener(inner, "tap", GLOBAL);
    assert_eq!(reached(&mut document, inner, "tap"), (vec![], true));
    document.add_listener(inner, "tap", ListenerKinds::default());
    assert_eq!(reached(&mut document, inner, "tap"), (vec![], false));
    assert!(!document.hears("tap"), "an empty set is a removal");
  }

  #[test]
  fn a_name_is_heard_until_its_last_registration_is_removed() {
    let (mut document, _page, outer, inner) = nested();
    document.add_listener(outer, "tap", BUBBLE);
    document.add_listener(inner, "tap", CAPTURE);
    document.add_listener(inner, "scroll", BUBBLE);

    document.remove_listener(inner, "unheard");
    document.remove_listener(outer, "scroll");
    document.remove_listener(outer, "tap");
    assert!(document.hears("tap"));
    document.remove_listener(inner, "tap");
    assert!(!document.hears("tap"));
    assert!(document.hears("scroll"));
    document.add_listener(inner, "tap", BUBBLE);
    assert!(document.hears("tap"));
  }

  #[test]
  fn a_stale_node_registers_nothing() {
    let (mut document, _page, _outer, inner) = nested();
    document.drop_element(inner);
    document.add_listener(inner, "tap", BUBBLE);
    assert!(!document.hears("tap"));
  }

  #[test]
  fn a_freed_node_takes_its_registrations() {
    let (mut document, _page, outer, inner) = nested();
    document.add_listener(inner, "tap", BUBBLE);
    document.add_listener(inner, "scroll", GLOBAL);
    document.add_listener(outer, "scroll", BUBBLE);

    document.remove_element(inner);
    assert!(document.has_listener(inner, "tap"));

    document.drop_element(inner);
    assert!(!document.has_listener(inner, "tap"));
    assert!(!document.hears("tap"));
    assert_eq!(
      reached(&mut document, outer, "scroll"),
      (vec![outer], false)
    );
  }

  #[test]
  fn a_shadow_tree_freed_with_its_host_takes_its_registrations() {
    let (mut document, host, _root, button) = shadow_tree();
    document.add_listener(button, "tap", BUBBLE);
    document.drop_element(host);
    assert!(document.get(button).is_none());
    assert!(!document.hears("tap"));
  }

  #[test]
  fn has_listener_is_per_node_and_per_name() {
    let (mut document, page, outer, inner) = nested();
    document.add_listener(outer, "layout", GLOBAL);
    assert!(document.has_listener(outer, "layout"), "any kind counts");
    assert!(!document.has_listener(inner, "layout"));
    assert!(!document.has_listener(page, "layout"));
    assert!(!document.has_listener(outer, "tap"));
  }

  struct Observer;

  impl CustomElement for Observer {
    fn observed_events(&self) -> &'static [&'static str] {
      &["pointerdown"]
    }

    fn handle_event(&self, _: &mut Document, _: NodeId, _: &ElementEvent<'_>) {}
  }

  #[test]
  fn a_name_is_heard_by_a_registration_or_an_observing_definition() {
    let mut document: Document = Document::new(device(), "page");
    let page = document.document_element().id();
    assert!(!document.hears("pointerdown"));
    document.define("probe-observer", Box::new(Observer));
    assert!(
      document.hears("pointerdown"),
      "a definition that observes the name hears it, with no registration"
    );
    assert!(!document.hears("tap"));
    document.add_listener(page, "tap", CAPTURE);
    assert!(document.hears("tap"));
    document.remove_listener(page, "tap");
    assert!(!document.hears("tap"));
    assert!(
      !document.has_listeners_for("pointerdown"),
      "a definition is no registration"
    );
    document.add_listener(page, "pointerdown", GLOBAL);
    assert!(document.has_listeners_for("pointerdown"));
    document.remove_listener(page, "pointerdown");
    assert!(!document.has_listeners_for("pointerdown"));
    assert!(document.hears("pointerdown"));
    document.dispatch_element_event(page, "pointerdown", &EventDetail::None, true, true);
  }

  #[test]
  fn the_path_reaches_capture_registrations_on_capture_steps_and_bubble_ones_on_bubble_steps() {
    let (mut document, page, outer, inner) = nested();
    document.add_listener(outer, "tap", BUBBLE_AND_CAPTURE);
    document.add_listener(inner, "tap", BUBBLE);
    document.add_listener(page, "tap", GLOBAL);
    document.add_listener(page, "scroll", CAPTURE);

    let run = |document: &mut Document, target: NodeId, bubbles: bool, name: &str| {
      let steps = document.event_steps(target, bubbles, false);
      let mut walk = document.event_walk(&steps, name, &EventDetail::None);
      document
        .advance_segment(&mut walk)
        .into_iter()
        .flatten()
        .map(|step| (step.node, step.capture))
        .collect::<Vec<_>>()
    };
    assert_eq!(
      run(&mut document, inner, true, "tap"),
      [(outer, true), (inner, false), (outer, false)],
      "a global registration is not a path one"
    );
    assert_eq!(
      run(&mut document, inner, false, "tap"),
      [(outer, true), (inner, false)],
      "an ancestor's bubble registration is not reached; the target keeps its bubble turn"
    );
    assert_eq!(
      run(&mut document, outer, false, "tap"),
      [(outer, true), (outer, false)],
      "at the target both kinds run"
    );
    assert_eq!(run(&mut document, inner, true, "unheard"), []);
    assert_eq!(
      run(&mut document, inner, true, "scroll"),
      [(page, true)],
      "the path is probed for its own name alone"
    );
  }

  #[test]
  fn a_global_registration_in_a_shadow_tree_is_reached_only_through_its_shadow_root() {
    let (mut document, _host, _root, button) = shadow_tree();
    let page = document.document_element().id();
    let outside = document.create_element("view");
    document.append_child(page, outside);
    let inner = document.create_element("view");
    document.append_child(button, inner);
    document.add_listener(button, "tap", GLOBAL);

    for composed in [true, false] {
      let steps = document.event_steps(inner, true, composed);
      assert!(
        document.has_global_listener_on_path(&steps, "tap"),
        "composed {composed}"
      );
    }
    for (target, path) in [
      (outside, "a path outside the shadow tree"),
      (page, "the page's"),
    ] {
      let steps = document.event_steps(target, true, true);
      assert!(
        !document.has_global_listener_on_path(&steps, "tap"),
        "{path}"
      );
    }
    assert!(document.has_global_listener("tap"), "held all the same");
  }

  #[test]
  fn a_light_tree_global_registration_is_reached_by_every_connected_path() {
    let (mut document, _host, _root, button) = shadow_tree();
    let page = document.document_element().id();
    let view = document.create_element("view");
    document.append_child(page, view);
    let loose = document.create_element("view");
    document.add_listener(view, "tap", GLOBAL);
    document.add_listener(page, "longpress", GLOBAL);

    for target in [page, view, button] {
      let steps = document.event_steps(target, true, true);
      assert!(
        document.has_global_listener_on_path(&steps, "tap"),
        "{target:?}"
      );
    }
    let steps = document.event_steps(loose, true, true);
    assert!(
      !document.has_global_listener_on_path(&steps, "tap"),
      "a detached tree's path"
    );
    let steps = document.event_steps(button, true, false);
    assert!(
      !document.has_global_listener_on_path(&steps, "tap"),
      "a non-composed path that ends at a shadow root"
    );
  }

  #[test]
  fn the_global_rows_follow_every_removal() {
    let (mut document, page, outer, inner) = nested();
    let steps = document.event_steps(outer, true, true);
    let reached = |document: &Document| {
      let held = document.has_global_listener("tap");
      assert_eq!(document.has_global_listener_on_path(&steps, "tap"), held);
      held
    };
    document.add_listener(outer, "tap", GLOBAL);
    document.add_listener(page, "tap", GLOBAL);
    document.add_listener(outer, "tap", BUBBLE);
    assert!(reached(&document), "the page's is left");
    document.remove_listener(page, "tap");
    assert!(!reached(&document), "the kinds of `outer`'s were replaced");
    document.add_listener(outer, "tap", GLOBAL);
    assert!(reached(&document), "filed again");
    document.remove_listener(outer, "tap");

    document.add_listener(inner, "tap", GLOBAL);
    assert!(reached(&document));
    document.remove_element(inner);
    document.drop_element(inner);
    assert!(!reached(&document), "a freed node's row left with it");
  }

  #[test]
  fn would_reach_listener_answers_by_name_then_global_then_the_path() {
    let (mut document, page, outer, inner) = nested();
    let sibling = document.create_element("view");
    document.append_child(page, sibling);
    for composed in [false, true] {
      assert!(
        !document.would_reach_listener(inner, "tap", composed),
        "no registration of the name"
      );
    }

    document.add_listener(outer, "tap", BUBBLE);
    for composed in [false, true] {
      assert!(document.would_reach_listener(outer, "tap", composed));
      assert!(
        !document.would_reach_listener(inner, "tap", composed),
        "a non-bubbling event misses an ancestor's bubble registration"
      );
    }

    document.add_listener(outer, "tap", BUBBLE_AND_CAPTURE);
    for composed in [false, true] {
      assert!(
        document.would_reach_listener(inner, "tap", composed),
        "a capture registration hears it on the way in"
      );
      assert!(
        !document.would_reach_listener(sibling, "tap", composed),
        "not on the sibling's path"
      );
    }

    document.add_listener(inner, "scroll", GLOBAL);
    assert!(
      document.would_reach_listener(sibling, "scroll", false),
      "a global registration hears the name on any path"
    );
  }

  #[test]
  fn a_composed_non_bubbling_probe_still_walks_to_the_hosts_bubble_turn() {
    let (mut document, host, _root, button) = shadow_tree();
    document.add_listener(host, "scroll", BUBBLE);
    assert!(
      document.would_reach_listener(button, "scroll", true),
      "the host is at target for a composed event leaving its shadow tree"
    );
    assert!(
      !document.would_reach_listener(button, "scroll", false),
      "a non-composed one stops at the shadow root"
    );
  }

  #[test]
  fn node_has_listeners_flag_tracks_registrations_and_cleanup() {
    let (mut document, _page, outer, inner) = nested();
    let flag = |document: &Document, node| document.get(node).unwrap().has_listeners();
    assert!(!flag(&document, outer) && !flag(&document, inner));

    document.add_listener(outer, "tap", BUBBLE);
    document.add_listener(outer, "scroll", CAPTURE);
    document.remove_listener(outer, "tap");
    assert!(
      flag(&document, outer),
      "set while another registration remains"
    );
    document.remove_listener(outer, "scroll");
    assert!(
      !flag(&document, outer),
      "clears once the last registration on the node is removed"
    );

    document.add_listener(inner, "tap", BUBBLE);
    assert!(flag(&document, inner));
    document.drop_subtree(inner);
    assert!(!document.has_listeners_for("tap"));
  }

  #[test]
  fn listener_bits_only_select_delivery_passes() {
    assert_eq!(
      ListenerKinds::from_bits(u8::MAX),
      ListenerKinds::from_bits(7)
    );
    assert!(ListenerKinds::from_bits(8).is_empty());
  }
}

mod segmented_walk {
  use std::sync::{Arc, Mutex};

  use super::nested;
  use crate::event::{ElementEvent, EventDetail, HostStep, ListenerKinds};
  use crate::tree::custom::CustomElement;
  use crate::tree::document::{Document, NodeId};

  const BUBBLE: ListenerKinds = ListenerKinds::PATH_BUBBLE;
  const CAPTURE: ListenerKinds = ListenerKinds::PATH_CAPTURE;
  const BUBBLE_AND_CAPTURE: ListenerKinds = ListenerKinds::from_bits(3);

  struct Probe {
    log: Arc<Mutex<Vec<String>>>,
  }

  impl CustomElement for Probe {
    fn observed_events(&self) -> &'static [&'static str] {
      &["tap"]
    }

    fn handle_event(&self, _document: &mut Document, _element: NodeId, event: &ElementEvent<'_>) {
      self
        .log
        .lock()
        .unwrap()
        .push(format!("rust:{:?}", event.phase()));
    }
  }

  fn at(segment: &[HostStep]) -> Vec<(NodeId, bool)> {
    segment
      .iter()
      .map(|step| (step.node, step.capture))
      .collect()
  }

  #[test]
  fn coalesces_steps_across_capture_and_bubble() {
    let (mut document, page, outer, inner) = nested();
    document.add_listener(page, "tap", CAPTURE);
    document.add_listener(inner, "tap", BUBBLE);
    document.add_listener(outer, "tap", BUBBLE);

    let steps = document.event_steps(inner, true, true);
    let mut walk = document.event_walk(&steps, "tap", &EventDetail::None);
    let segment = document.advance_segment(&mut walk).expect("one segment");
    assert_eq!(at(&segment), [(page, true), (inner, false), (outer, false)]);
    assert!(walk.is_exhausted());
    assert!(document.advance_segment(&mut walk).is_none());
  }

  #[test]
  fn splits_across_an_intervening_component() {
    let (mut document, page, _outer, _inner) = nested();
    let log = Arc::new(Mutex::new(Vec::new()));
    document.define(
      "x-probe",
      Box::new(Probe {
        log: Arc::clone(&log),
      }),
    );
    let wrapper = document.create_element("x-probe");
    let card = document.create_element("view");
    document.append_child(page, wrapper);
    document.append_child(wrapper, card);
    for node in [page, wrapper, card] {
      document.add_listener(node, "tap", BUBBLE_AND_CAPTURE);
    }

    let steps = document.event_steps(card, true, true);
    let mut walk = document.event_walk(&steps, "tap", &EventDetail::None);
    let segment = document.advance_segment(&mut walk).expect("page capture");
    assert_eq!(at(&segment), [(page, true)]);
    assert!(log.lock().unwrap().is_empty());

    let segment = document.advance_segment(&mut walk).expect("the target");
    assert_eq!(
      *log.lock().unwrap(),
      ["rust:Capturing"],
      "the component ran before the listeners of its own element"
    );
    assert_eq!(at(&segment), [(wrapper, true), (card, true), (card, false)]);

    let segment = document.advance_segment(&mut walk).expect("the bubble");
    assert_eq!(*log.lock().unwrap(), ["rust:Capturing", "rust:Bubbling"]);
    assert_eq!(at(&segment), [(wrapper, false), (page, false)]);
    assert!(document.advance_segment(&mut walk).is_none());
  }

  #[test]
  fn a_stopped_walk_stays_stopped() {
    let (mut document, page, outer, inner) = nested();
    document.define(
      "x-probe",
      Box::new(Probe {
        log: Arc::default(),
      }),
    );
    let probe = document.create_element("x-probe");
    document.append_child(inner, probe);
    for node in [page, outer, probe] {
      document.add_listener(node, "tap", BUBBLE_AND_CAPTURE);
    }
    let steps = document.event_steps(probe, true, true);
    let mut walk = document.event_walk(&steps, "tap", &EventDetail::None);
    let segment = document
      .advance_segment(&mut walk)
      .expect("the capture pass");
    assert_eq!(segment.len(), 3);
    assert!(!walk.is_exhausted());
    walk.stop();
    assert!(walk.is_exhausted());
    assert!(document.advance_segment(&mut walk).is_none());
  }

  #[test]
  fn rewind_after_discovers_mid_dispatch_listener_addition() {
    let (mut document, _page, outer, inner) = nested();
    document.add_listener(inner, "tap", BUBBLE);

    let steps = document.event_steps(inner, true, true);
    let mut walk = document.event_walk(&steps, "tap", &EventDetail::None);
    let segment = document.advance_segment(&mut walk).expect("inner bubble");
    assert_eq!(segment.len(), 1);
    assert!(walk.is_exhausted());

    document.add_listener(outer, "tap", BUBBLE);
    walk.rewind_after(segment[0].step_index);
    let segment = document
      .advance_segment(&mut walk)
      .expect("newly added outer bubble");
    assert_eq!(at(&segment), [(outer, false)]);
    assert!(document.advance_segment(&mut walk).is_none());
  }
}
