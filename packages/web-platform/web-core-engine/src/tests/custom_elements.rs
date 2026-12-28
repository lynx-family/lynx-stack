// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Custom elements end to end: the definition-before-creation contract, the
//! lifecycle callbacks, `:defined`, and what happens when a callback mutates
//! the tree it is being called about.
//!
//! The behavior asserted here is the W3C one (HTML §4.13 custom elements plus
//! the DOM algorithms that raise its reactions) within this crate's narrowed
//! scope — user-agent components rather than script-defined elements, so the
//! standard's upgrade half is absent by contract. See `tree::custom`'s module
//! doc for what that removes.

use std::sync::{Arc, Mutex};

use crate::event::{ElementEvent, EventDetail, EventPhase};
use crate::input::PointerKind;
use crate::test_common::Doc;
use crate::tree::custom::{CustomElement, MethodCall, MethodError, MethodOutcome};
use crate::tree::document::{Document, NodeId};

type Log = Arc<Mutex<Vec<String>>>;

fn log() -> Log {
  Arc::new(Mutex::new(Vec::new()))
}

fn take(log: &Log) -> Vec<String> {
  std::mem::take(&mut *log.lock().expect("the log is never poisoned"))
}

type Action = Box<dyn Fn(&mut Document, NodeId) + Send + Sync>;
type ReadAction = Box<dyn Fn(&Document, NodeId) + Send + Sync>;

struct Probe {
  tag: &'static str,
  log: Log,
  observed: Vec<String>,
  on_constructed: Option<Action>,
  on_connected: Option<Action>,
  on_disconnected: Option<ReadAction>,
  on_attribute: Option<Action>,
  records_freed: bool,
}

impl Probe {
  fn new(tag: &'static str, log: &Log) -> Self {
    Self {
      tag,
      log: Arc::clone(log),
      observed: Vec::new(),
      on_constructed: None,
      on_connected: None,
      on_disconnected: None,
      on_attribute: None,
      records_freed: false,
    }
  }

  fn recording_freed(mut self) -> Self {
    self.records_freed = true;
    self
  }

  fn observing(mut self, names: &[&str]) -> Self {
    self.observed = names.iter().map(|name| (*name).to_owned()).collect();
    self
  }

  fn on_constructed(mut self, action: Action) -> Self {
    self.on_constructed = Some(action);
    self
  }

  fn on_connected(mut self, action: Action) -> Self {
    self.on_connected = Some(action);
    self
  }

  fn on_disconnected(mut self, action: ReadAction) -> Self {
    self.on_disconnected = Some(action);
    self
  }

  fn on_attribute(mut self, action: Action) -> Self {
    self.on_attribute = Some(action);
    self
  }

  fn record(&self, what: &str) {
    self
      .log
      .lock()
      .expect("the log is never poisoned")
      .push(format!("{}:{what}", self.tag));
  }
}

impl CustomElement for Probe {
  fn observed_attributes(&self) -> Vec<String> {
    self.observed.clone()
  }

  fn constructed(&self, document: &mut Document, element: NodeId) {
    self.record(&format!("constructed#{element}"));
    if let Some(action) = &self.on_constructed {
      action(document, element);
    }
  }

  fn connected_callback(&self, document: &mut Document, element: NodeId) {
    self.record(&format!("connected#{element}"));
    if let Some(action) = &self.on_connected {
      action(document, element);
    }
  }

  fn disconnected_callback(&self, document: &Document, element: NodeId) {
    self.record(&format!("disconnected#{element}"));
    if let Some(action) = &self.on_disconnected {
      action(document, element);
    }
  }

  fn attribute_changed_callback(
    &self,
    document: &mut Document,
    element: NodeId,
    name: &str,
    old: Option<&str>,
    new: Option<&str>,
  ) {
    self.record(&format!(
      "attr#{element} {name}: {} -> {}",
      old.unwrap_or("<none>"),
      new.unwrap_or("<none>")
    ));
    if let Some(action) = &self.on_attribute {
      action(document, element);
    }
  }

  fn freed(&self, element: NodeId) {
    if self.records_freed {
      self.record(&format!("freed#{element}"));
    }
  }
}

fn define(doc: &mut Doc, probe: Probe) {
  let tag = probe.tag;
  doc.dom.define(tag, Box::new(probe));
}

#[test]
fn create_element_after_define_constructs_before_returning_the_id() {
  let log = log();
  let mut doc = Doc::new();
  define(&mut doc, Probe::new("x-item", &log));

  let created = doc.dom.create_element("x-item");

  assert_eq!(
    take(&log),
    vec![format!("x-item:constructed#{created}")],
    "the standard creates elements with synchronous custom elements"
  );
  assert!(
    !doc.dom.is_connected(created),
    "and does not connect one that was never inserted"
  );
}

#[test]
#[should_panic(expected = "already has a definition")]
fn redefining_a_local_name_panics() {
  let log = log();
  let mut doc = Doc::new();
  define(&mut doc, Probe::new("x-item", &log));
  define(&mut doc, Probe::new("x-item", &log));
}

#[test]
#[should_panic(expected = "local name cannot be empty")]
fn defining_an_empty_local_name_panics() {
  let mut doc = Doc::new();
  doc.dom.define("", Box::new(Probe::new("x-item", &log())));
}

#[test]
#[should_panic(expected = "already has elements")]
fn defining_a_tag_that_already_has_elements_panics() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  doc.el(root, "x-item");
  define(&mut doc, Probe::new("x-item", &log));
}

#[test]
#[should_panic(expected = "already has elements")]
fn defining_a_tag_that_a_detached_element_already_uses_panics() {
  let log = log();
  let mut doc = Doc::new();
  doc.dom.create_element("x-item");
  define(&mut doc, Probe::new("x-item", &log));
}

#[test]
fn defining_the_document_element_tag_constructs_and_connects_it() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;

  define(&mut doc, Probe::new("page", &log));

  assert_eq!(
    take(&log),
    vec![
      format!("page:constructed#{root}"),
      format!("page:connected#{root}"),
    ]
  );
}

#[test]
fn re_inserting_a_constructed_element_never_constructs_it_twice() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(&mut doc, Probe::new("x-item", &log));
  let element = doc.el(root, "x-item");
  assert_eq!(
    take(&log),
    vec![
      format!("x-item:constructed#{element}"),
      format!("x-item:connected#{element}"),
    ]
  );

  doc.dom.append_child(root, element);

  assert_eq!(
    take(&log),
    vec![
      format!("x-item:disconnected#{element}"),
      format!("x-item:connected#{element}"),
    ]
  );
}

#[test]
fn a_definition_installed_from_a_callback_governs_what_it_then_creates() {
  let log = log();
  let inner_log = log.clone();
  let mut doc = Doc::new();
  let root = doc.root;
  let inner_id: Arc<Mutex<Option<NodeId>>> = Arc::new(Mutex::new(None));
  let recorded = Arc::clone(&inner_id);
  define(
    &mut doc,
    Probe::new("x-outer", &log).on_constructed(Box::new(move |document, element| {
      document.define("x-inner", Box::new(Probe::new("x-inner", &inner_log)));
      let inner = document.create_element("x-inner");
      *recorded.lock().unwrap() = Some(inner);
      document.append_child(element, inner);
    })),
  );

  let outer = doc.el(root, "x-outer");
  let inner = inner_id.lock().unwrap().expect("the constructor built one");

  assert_eq!(
    take(&log),
    vec![
      format!("x-outer:constructed#{outer}"),
      format!("x-inner:constructed#{inner}"),
      format!("x-outer:connected#{outer}"),
      format!("x-inner:connected#{inner}"),
    ]
  );
}

#[test]
fn every_element_matches_defined_including_undefined_hyphenated_tags() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  let plain = doc.el(root, "view");
  let hyphenated = doc.el(root, "x-nobody");
  define(&mut doc, Probe::new("x-item", &log));
  let defined = doc.el(root, "x-item");
  doc.flush();

  for element in [plain, hyphenated, defined] {
    assert!(doc.matches(element, ":defined"));
    assert!(!doc.matches(element, ":not(:defined)"));
  }
}

#[test]
fn attributes_set_after_creation_report_normally() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(
    &mut doc,
    Probe::new("x-item", &log).observing(&["value", "other"]),
  );
  let element = doc.el(root, "x-item");
  let _ = take(&log);

  doc.set_attr(element, "value", "7");
  doc.set_attr(element, "other", "x");
  doc.set_attr(element, "unwatched", "-");

  assert_eq!(
    take(&log),
    vec![
      format!("x-item:attr#{element} value: <none> -> 7"),
      format!("x-item:attr#{element} other: <none> -> x"),
    ]
  );
}

#[test]
fn unobserved_attribute_changes_never_reach_the_handler() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(&mut doc, Probe::new("x-item", &log).observing(&["value"]));
  let element = doc.el(root, "x-item");
  let _ = take(&log);

  doc.set_attr(element, "unwatched", "1");
  doc.set_attr(element, "value", "2");

  assert_eq!(
    take(&log),
    vec![format!("x-item:attr#{element} value: <none> -> 2")]
  );
}

#[test]
fn class_id_and_style_fire_like_any_other_attribute() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(
    &mut doc,
    Probe::new("x-item", &log).observing(&["class", "id", "style"]),
  );
  let element = doc.el(root, "x-item");
  let _ = take(&log);

  doc.dom.set_classes(element, "one");
  doc.add_class(element, "two");
  doc.remove_class(element, "one");
  doc.set_id(element, Some("hero"));
  doc.set_inline(element, "width: 1px");

  assert_eq!(
    take(&log),
    vec![
      format!("x-item:attr#{element} class: <none> -> one"),
      format!("x-item:attr#{element} class: one -> one two"),
      format!("x-item:attr#{element} class: one two -> two"),
      format!("x-item:attr#{element} id: <none> -> hero"),
      format!("x-item:attr#{element} style: <none> -> width: 1px"),
    ]
  );
}

#[test]
fn style_property_and_record_writes_report_the_text_before_and_after() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(&mut doc, Probe::new("x-item", &log).observing(&["style"]));
  let element = doc.el(root, "x-item");
  doc.set_inline(element, "width: 1px");
  let _ = take(&log);

  doc.dom.set_inline_style_property(element, "height", "2px");
  doc
    .dom
    .set_inline_style_property(element, "height", "not-a-length");
  doc.dom.set_inline_style_property(element, "top", "");
  doc
    .dom
    .set_inline_style_declarations(element, [("color", "red")]);

  assert_eq!(
    take(&log),
    vec![
      format!("x-item:attr#{element} style: width: 1px -> width: 1px; height: 2px;"),
      format!("x-item:attr#{element} style: width: 1px; height: 2px; -> color: red;"),
    ]
  );
}

#[test]
fn removing_an_attribute_reports_none_as_the_new_value() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(&mut doc, Probe::new("x-item", &log).observing(&["value"]));
  let element = doc.el(root, "x-item");
  doc.set_attr(element, "value", "7");
  let _ = take(&log);

  doc.remove_attr(element, "value");

  assert_eq!(
    take(&log),
    vec![format!("x-item:attr#{element} value: 7 -> <none>")]
  );
}

#[test]
fn an_attribute_written_inside_the_constructor_reports_nothing() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(
    &mut doc,
    Probe::new("x-item", &log)
      .observing(&["value"])
      .on_constructed(Box::new(|document, element| {
        document.set_attribute(element, "value", "from-constructor");
      })),
  );
  let element = doc.el(root, "x-item");

  assert_eq!(
    take(&log),
    vec![
      format!("x-item:constructed#{element}"),
      format!("x-item:connected#{element}"),
    ],
    "a precustomized element is not custom, so its own writes raise nothing"
  );
  assert_eq!(
    doc.dom.get(element).unwrap().attribute("value").as_deref(),
    Some("from-constructor")
  );
}

#[test]
fn connected_fires_once_per_insertion_never_doubled_with_the_construction() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(&mut doc, Probe::new("x-item", &log));
  let element = doc.dom.create_element("x-item");
  assert_eq!(take(&log), vec![format!("x-item:constructed#{element}")]);

  doc.dom.append_child(root, element);

  assert_eq!(
    take(&log),
    vec![format!("x-item:connected#{element}")],
    "already custom, so the insertion connects rather than upgrading again"
  );
}

#[test]
fn inserting_into_a_disconnected_parent_raises_nothing_until_it_connects() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(&mut doc, Probe::new("x-item", &log));
  let holder = doc.dom.create_element("holder");
  let child = doc.dom.create_element("x-item");
  let _ = take(&log);

  doc.dom.append_child(holder, child);
  assert!(
    take(&log).is_empty(),
    "the subtree is not in the document yet"
  );

  doc.dom.append_child(root, holder);
  assert_eq!(take(&log), vec![format!("x-item:connected#{child}")]);

  doc.dom.remove_element(holder);
  assert_eq!(
    take(&log),
    vec![format!("x-item:disconnected#{child}")],
    "removing an ordinary subtree root still reaches its custom descendant"
  );
}

#[test]
fn disconnect_is_gated_on_the_old_parents_connectedness() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(&mut doc, Probe::new("x-item", &log));
  let detached_parent = doc.dom.create_element("holder");
  let inside = doc.dom.create_element("x-item");
  doc.dom.append_child(detached_parent, inside);
  let connected = doc.el(root, "x-item");
  let _ = take(&log);

  doc.dom.remove_element(inside);
  assert!(
    take(&log).is_empty(),
    "its old parent was never connected, so nothing was ever connected"
  );

  doc.dom.remove_element(connected);
  assert_eq!(take(&log), vec![format!("x-item:disconnected#{connected}")]);
}

#[test]
fn moving_a_two_element_subtree_runs_its_reactions_in_enqueue_order() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(&mut doc, Probe::new("x-item", &log));
  let first = doc.el(root, "x-item");
  let second = doc.el(first, "x-item");
  let destination = doc.el(root, "holder");
  let _ = take(&log);

  doc.dom.append_child(destination, first);

  assert_eq!(
    take(&log),
    vec![
      format!("x-item:disconnected#{first}"),
      format!("x-item:disconnected#{second}"),
      format!("x-item:connected#{first}"),
      format!("x-item:connected#{second}"),
    ],
    "one queue in enqueue order, not the standard's per-element grouping"
  );
}

#[test]
fn drop_subtree_delivers_disconnect_while_the_subtree_is_still_readable() {
  let log = log();
  let seen = Arc::new(Mutex::new(Vec::new()));
  let mut doc = Doc::new();
  let root = doc.root;
  let recorded = Arc::clone(&seen);
  define(
    &mut doc,
    Probe::new("x-item", &log).on_disconnected(Box::new(move |document, element| {
      let tag = document
        .get(element)
        .and_then(|node| node.tag_name().map(str::to_owned));
      recorded.lock().unwrap().push(tag);
    })),
  );
  let element = doc.el(root, "x-item");
  let _ = take(&log);

  doc.dom.drop_subtree(element);

  assert_eq!(take(&log), vec![format!("x-item:disconnected#{element}")]);
  assert_eq!(
    &*seen.lock().unwrap(),
    &[Some("x-item".to_owned())],
    "the disconnected element is still readable when its callback runs"
  );
  assert!(
    doc.dom.get(element).is_none(),
    "and freed immediately after"
  );
}

#[test]
fn freed_fires_once_per_defined_element_the_free_takes() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(&mut doc, Probe::new("x-host", &log).recording_freed());
  define(&mut doc, Probe::new("x-item", &log).recording_freed());
  let host = doc.el(root, "x-host");
  let shadow = doc.dom.attach_shadow(host);
  let inside = doc.el(shadow, "x-item");
  let light = doc.el(host, "x-item");
  let _ = take(&log);

  doc.dom.remove_element(host);
  let removed = take(&log);
  assert!(
    removed.iter().all(|entry| !entry.contains("freed")),
    "a removal keeps the nodes: {removed:?}"
  );
  doc.dom.append_child(root, host);
  let _ = take(&log);

  doc.dom.drop_subtree(host);
  let mut freed: Vec<String> = take(&log)
    .into_iter()
    .filter(|entry| entry.contains("freed"))
    .collect();
  freed.sort();
  let mut expected = vec![
    format!("x-host:freed#{host}"),
    format!("x-item:freed#{inside}"),
    format!("x-item:freed#{light}"),
  ];
  expected.sort();
  assert_eq!(freed, expected);
  assert!(doc.dom.get(host).is_none() && doc.dom.get(inside).is_none());

  let host = doc.el(root, "x-host");
  let shadow = doc.dom.attach_shadow(host);
  let inside = doc.el(shadow, "x-item");
  let light = doc.el(host, "x-item");
  let _ = take(&log);
  doc.dom.drop_element(host);
  let mut freed: Vec<String> = take(&log)
    .into_iter()
    .filter(|entry| entry.contains("freed"))
    .collect();
  freed.sort();
  let mut expected = vec![
    format!("x-host:freed#{host}"),
    format!("x-item:freed#{inside}"),
  ];
  expected.sort();
  assert_eq!(freed, expected);
  assert!(doc.dom.get(light).is_some());
}

#[test]
fn drop_element_disconnects_the_subtree_that_survives_it() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(&mut doc, Probe::new("x-item", &log));
  let parent = doc.el(root, "x-item");
  let child = doc.el(parent, "x-item");
  let _ = take(&log);

  doc.dom.drop_element(parent);

  assert_eq!(
    take(&log),
    vec![
      format!("x-item:disconnected#{parent}"),
      format!("x-item:disconnected#{child}"),
    ],
    "the child left the document with its parent, so it disconnects too — even though only \
         the parent is freed"
  );
  assert!(doc.dom.get(parent).is_none());
  assert!(
    doc
      .dom
      .get(child)
      .is_some_and(|node| node.parent_id().is_none()),
    "the child stays allocated, unlinked from the node that was freed"
  );
}

#[test]
fn drop_element_delivers_disconnect_while_the_children_are_still_attached() {
  let log = log();
  let seen = Arc::new(Mutex::new(Vec::new()));
  let mut doc = Doc::new();
  let root = doc.root;
  let recorded = Arc::clone(&seen);
  define(
    &mut doc,
    Probe::new("x-item", &log).on_disconnected(Box::new(move |document, element| {
      let children = document
        .get(element)
        .map(|node| node.child_ids().to_vec())
        .unwrap_or_default();
      recorded.lock().unwrap().push((element, children));
    })),
  );
  let parent = doc.el(root, "x-item");
  let child = doc.el(parent, "x-item");
  let _ = take(&log);

  doc.dom.drop_element(parent);

  assert_eq!(
    &*seen.lock().unwrap(),
    &[(parent, vec![child]), (child, Vec::new())],
    "the subtree is intact while the callbacks read it; the children are unlinked afterwards"
  );
  assert_eq!(doc.dom.get(child).unwrap().parent_id(), None);
}

#[test]
fn subtree_insertion_delivers_callbacks_in_tree_order() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(&mut doc, Probe::new("x-item", &log));
  let parent = doc.dom.create_element("x-item");
  let first = doc.dom.create_element("x-item");
  let second = doc.dom.create_element("x-item");
  doc.dom.append_child(parent, first);
  doc.dom.append_child(parent, second);
  let _ = take(&log);

  doc.dom.append_child(root, parent);

  assert_eq!(
    take(&log),
    vec![
      format!("x-item:connected#{parent}"),
      format!("x-item:connected#{first}"),
      format!("x-item:connected#{second}"),
    ]
  );
}

#[test]
fn a_constructor_that_attaches_a_shadow_root_and_a_stylesheet_renders() {
  let log = log();
  let mut doc = Doc::new();
  doc.add_css("page { display: linear; } x-card { display: linear; }");
  let root = doc.root;
  define(
    &mut doc,
    Probe::new("x-card", &log).on_constructed(Box::new(|document, element| {
      let shadow = document.attach_shadow(element);
      document.add_shadow_stylesheet(
        shadow,
        "frame { display: linear; width: 24px; height: 8px; }",
      );
      let frame = document.create_element("frame");
      document.append_child(shadow, frame);
    })),
  );

  let card = doc.el(root, "x-card");
  doc.flush();

  let shadow = doc
    .dom
    .shadow_root(card)
    .expect("the constructor attached one");
  let frame = doc
    .dom
    .get(shadow)
    .and_then(|node| node.child_ids().first().copied())
    .expect("the constructor built its template");
  let layout = doc
    .dom
    .rounded_layout(frame)
    .expect("the frame is laid out");
  assert_eq!((layout.size.width, layout.size.height), (24.0, 8.0));
}

#[test]
fn an_element_inside_a_shadow_tree_is_constructed_and_connected() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(&mut doc, Probe::new("x-item", &log));
  let host = doc.el(root, "host");
  let shadow = doc.dom.attach_shadow(host);

  let inside = doc.el(shadow, "x-item");

  assert_eq!(
    take(&log),
    vec![
      format!("x-item:constructed#{inside}"),
      format!("x-item:connected#{inside}"),
    ],
    "a shadow tree of a connected host is connected"
  );

  doc.dom.remove_element(host);
  assert_eq!(
    take(&log),
    vec![format!("x-item:disconnected#{inside}")],
    "the custom-subtree summary propagates through the shadow root to its host"
  );
}

#[test]
fn an_unassigned_light_child_is_still_constructed_and_still_connects() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(&mut doc, Probe::new("x-item", &log));
  let host = doc.el(root, "host");
  doc.dom.attach_shadow(host);

  let orphan = doc.el(host, "x-item");
  doc.flush();

  assert_eq!(
    take(&log),
    vec![
      format!("x-item:constructed#{orphan}"),
      format!("x-item:connected#{orphan}"),
    ]
  );
  assert!(
    doc.dom.get(orphan).unwrap().computed_style().is_none(),
    "and is still out of the flat tree"
  );
}

#[test]
#[should_panic(expected = "owned by the custom element state machine")]
fn clearing_defined_through_the_element_state_api_panics() {
  let mut doc = Doc::new();
  let root = doc.root;
  let element = doc.el(root, "view");
  doc
    .dom
    .remove_element_state(element, stylo_dom::ElementState::DEFINED);
}

#[test]
#[should_panic(expected = "owned by the custom element state machine")]
fn setting_defined_through_the_element_state_api_panics() {
  let mut doc = Doc::new();
  let root = doc.root;
  let element = doc.el(root, "view");
  doc
    .dom
    .add_element_state(element, stylo_dom::ElementState::DEFINED);
}

#[test]
fn insert_before_a_reference_node_delivers_the_same_reactions() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(&mut doc, Probe::new("x-item", &log));
  let anchor = doc.el(root, "x-item");
  let _ = take(&log);

  let inserted = doc.dom.create_element("x-item");
  assert_eq!(
    take(&log),
    vec![format!("x-item:constructed#{inserted}")],
    "creation constructs but does not connect"
  );

  doc.dom.insert_before(root, inserted, Some(anchor));

  assert_eq!(take(&log), vec![format!("x-item:connected#{inserted}")]);
  assert_eq!(
    doc.dom.get(root).unwrap().child_ids(),
    &[inserted, anchor],
    "and it landed in front of the reference node"
  );
}

#[test]
fn an_attribute_change_on_a_detached_element_still_reports() {
  let log = log();
  let mut doc = Doc::new();
  define(&mut doc, Probe::new("x-item", &log).observing(&["value"]));
  let detached = doc.dom.create_element("x-item");
  let _ = take(&log);

  doc.dom.set_attribute(detached, "value", "7");

  assert_eq!(
    take(&log),
    vec![format!("x-item:attr#{detached} value: <none> -> 7")]
  );
}

#[test]
fn setting_an_attribute_to_its_current_value_still_reports() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(&mut doc, Probe::new("x-item", &log).observing(&["value"]));
  let element = doc.el(root, "x-item");
  doc.set_attr(element, "value", "7");
  let _ = take(&log);

  doc.set_attr(element, "value", "7");

  assert_eq!(
    take(&log),
    vec![format!("x-item:attr#{element} value: 7 -> 7")]
  );
}

#[test]
fn a_no_op_class_mutation_reports_nothing_unlike_dom_token_list() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(&mut doc, Probe::new("x-item", &log).observing(&["class"]));
  let element = doc.el(root, "x-item");
  doc.dom.add_class(element, "one");
  let _ = take(&log);

  doc.dom.add_class(element, "one");
  doc.dom.remove_class(element, "absent");

  assert_eq!(take(&log), [] as [String; 0]);
}

#[test]
fn a_callback_that_creates_another_element_of_its_own_tag_does_not_panic() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  let depth = Arc::new(Mutex::new(0u32));
  let counter = Arc::clone(&depth);
  define(
    &mut doc,
    Probe::new("x-row", &log).on_constructed(Box::new(move |document, _| {
      let mut guard = counter.lock().unwrap();
      if *guard >= 3 {
        return;
      }
      *guard += 1;
      drop(guard);
      document.create_element("x-row");
    })),
  );

  let outer = doc.el(root, "x-row");

  let transcript = take(&log);
  assert_eq!(
    transcript.len(),
    5,
    "the outer element plus three nested creations, each constructed once: {transcript:?}"
  );
  assert!(transcript.contains(&format!("x-row:connected#{outer}")));
}

#[test]
fn removing_a_later_sibling_from_a_callback_runs_its_disconnect_before_its_pending_connect() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  let victim: Arc<Mutex<Option<NodeId>>> = Arc::new(Mutex::new(None));
  let target = Arc::clone(&victim);
  define(
    &mut doc,
    Probe::new("x-item", &log).on_connected(Box::new(move |document, _| {
      let doomed = target.lock().unwrap().take();
      if let Some(id) = doomed {
        document.drop_subtree(id);
      }
    })),
  );
  let holder = doc.dom.create_element("holder");
  let first = doc.dom.create_element("x-item");
  let second = doc.dom.create_element("x-item");
  doc.dom.append_child(holder, first);
  doc.dom.append_child(holder, second);
  *victim.lock().unwrap() = Some(second);
  let _ = take(&log);

  doc.dom.append_child(root, holder);

  assert_eq!(
    take(&log),
    vec![
      format!("x-item:connected#{first}"),
      format!("x-item:disconnected#{second}"),
    ],
    "the nested scope runs its own reaction first, and the \
         sibling's pending connect then finds it freed and runs nothing"
  );
  assert!(doc.dom.get(second).is_none());
}

#[test]
fn a_node_taking_freed_storage_receives_no_stale_reaction() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(&mut doc, Probe::new("x-item", &log));
  let element = doc.el(root, "x-item");
  doc.dom.drop_subtree(element);
  let _ = take(&log);

  let replacement = doc.dom.create_element("plain");
  assert_ne!(
    replacement, element,
    "the freed id is retired, so the replacement gets a new one"
  );
  doc.dom.append_child(root, replacement);

  assert!(
    take(&log).is_empty(),
    "the node that took the freed storage inherits nothing from its predecessor"
  );
  assert!(
    doc.dom.get(element).is_none(),
    "and the freed id still names nothing"
  );
}

#[test]
#[should_panic(expected = "freeing it is not")]
fn a_constructor_that_frees_the_element_being_created_panics() {
  let log = log();
  let mut doc = Doc::new();
  define(
    &mut doc,
    Probe::new("x-item", &log).on_constructed(Box::new(|document, element| {
      document.drop_subtree(element);
    })),
  );
  doc.dom.create_element("x-item");
}

#[test]
fn a_caught_pin_panic_leaves_the_subtree_intact() {
  let log = log();
  let mut doc = Doc::new();
  let caught = Arc::new(Mutex::new(false));
  let recorded = Arc::clone(&caught);
  define(
    &mut doc,
    Probe::new("x-item", &log).on_constructed(Box::new(move |document, element| {
      let hit = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        document.drop_subtree(element);
      }));
      *recorded.lock().unwrap() = hit.is_err();
    })),
  );

  let created = doc.dom.create_element("x-item");

  assert!(*caught.lock().unwrap(), "the guard fired");
  assert!(
    doc.dom.get(created).is_some(),
    "and fired before anything was freed, so the id still names its element"
  );
  assert_eq!(doc.dom.get(created).unwrap().tag_name(), Some("x-item"));
}

#[test]
#[should_panic(expected = "freeing it is not")]
fn a_constructor_that_frees_its_own_id_and_creates_a_replacement_panics() {
  let log = log();
  let mut doc = Doc::new();
  define(
    &mut doc,
    Probe::new("x-item", &log).on_constructed(Box::new(|document, element| {
      document.drop_subtree(element);
      document.create_element("view");
    })),
  );
  doc.dom.create_element("x-item");
}

#[test]
fn a_depth_guard_panic_leaves_the_document_usable() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(
    &mut doc,
    Probe::new("x-deep", &log).on_constructed(Box::new(|document, _| {
      document.create_element("x-deep");
    })),
  );

  let hit_the_guard = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
    doc.dom.create_element("x-deep");
  }));
  assert!(hit_the_guard.is_err(), "the nesting guard fires");

  let survivor = doc.dom.create_element("view");
  doc.dom.append_child(root, survivor);
  doc.flush();
  assert!(doc.matches(survivor, ":defined"));
}

#[test]
fn clearing_an_id_that_was_never_set_reports_nothing() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(&mut doc, Probe::new("x-item", &log).observing(&["id"]));
  let element = doc.el(root, "x-item");
  let _ = take(&log);

  doc.set_id(element, None);
  assert!(
    take(&log).is_empty(),
    "removing an absent attribute changes nothing, so it reports nothing"
  );

  doc.set_id(element, Some("hero"));
  doc.set_id(element, None);
  assert_eq!(
    take(&log),
    vec![
      format!("x-item:attr#{element} id: <none> -> hero"),
      format!("x-item:attr#{element} id: hero -> <none>"),
    ],
    "a real removal still reports"
  );
}

#[test]
#[should_panic(expected = "cannot flush styles")]
fn a_callback_that_commits_layout_panics() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(
    &mut doc,
    Probe::new("x-item", &log).on_connected(Box::new(|document, _| {
      document.layout();
    })),
  );
  doc.el(root, "x-item");
}

#[test]
#[should_panic(expected = "nested more than")]
fn unbounded_reaction_recursion_panics_instead_of_hanging() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(
    &mut doc,
    Probe::new("x-item", &log).on_constructed(Box::new(|document, _| {
      document.create_element("x-item");
    })),
  );
  doc.el(root, "x-item");
}

#[test]
fn an_attribute_callback_that_mutates_the_tree_drains_in_its_own_scope() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  define(
    &mut doc,
    Probe::new("x-item", &log)
      .observing(&["value"])
      .on_attribute(Box::new(|document, element| {
        let child = document.create_element("x-item");
        document.append_child(element, child);
      })),
  );
  let element = doc.el(root, "x-item");
  let _ = take(&log);

  doc.set_attr(element, "value", "1");

  let transcript = take(&log);
  assert_eq!(
    transcript.first(),
    Some(&format!("x-item:attr#{element} value: <none> -> 1")),
    "the attribute reaction is first: {transcript:?}"
  );
  assert_eq!(
    transcript.len(),
    3,
    "then the nested child's construction and connection: {transcript:?}"
  );
  assert_eq!(
    doc.dom.get(element).unwrap().child_ids().len(),
    1,
    "and the mutation itself landed"
  );
}

#[test]
fn a_document_with_no_definitions_behaves_exactly_as_before() {
  let mut doc = Doc::with_css("view { width: 5px; }");
  let root = doc.root;
  let element = doc.el(root, "view");
  let child = doc.el(element, "view");
  doc.dom.remove_element(child);
  doc.dom.append_child(element, child);
  doc.flush();

  assert_eq!(doc.value(child, "width"), "5px");
  assert!(doc.matches(child, ":defined"));
}

struct SlotHost {
  who: &'static str,
  log: Log,
  slots: &'static [&'static str],
  inner: Option<&'static str>,
}

impl CustomElement for SlotHost {
  fn observed_events(&self) -> &'static [&'static str] {
    &["slotchange"]
  }

  fn constructed(&self, document: &mut Document, element: NodeId) {
    let shadow = document.attach_shadow(element);
    for &name in self.slots {
      let slot = document.create_element("slot");
      if !name.is_empty() {
        document.set_attribute(slot, "name", name);
      }
      document.append_child(shadow, slot);
    }
    if let Some(inner) = self.inner {
      let inner = document.create_element(inner);
      document.append_child(shadow, inner);
    }
  }

  fn handle_event(&self, document: &mut Document, _element: NodeId, event: &ElementEvent<'_>) {
    let phase = match event.phase() {
      EventPhase::Capturing => "capture",
      EventPhase::AtTarget => "at-target",
      EventPhase::Bubbling => "bubble",
    };
    let target = event.target();
    let slot = document
      .get(target)
      .and_then(|node| node.attribute("name"))
      .map_or_else(|| "default".to_owned(), std::borrow::Cow::into_owned);
    let count = document.assigned_nodes(target).len();
    self
      .log
      .lock()
      .expect("the log is never poisoned")
      .push(format!(
        "{}:{}:{phase}:{slot}:{count}",
        self.who,
        event.type_name()
      ));
  }
}

fn slot_host(who: &'static str, log: &Log, slots: &'static [&'static str]) -> SlotHost {
  SlotHost {
    who,
    log: Arc::clone(log),
    slots,
    inner: None,
  }
}

fn slotchange(who: &str, slot: &str, count: usize) -> Vec<String> {
  vec![
    format!("{who}:slotchange:capture:{slot}:{count}"),
    format!("{who}:slotchange:bubble:{slot}:{count}"),
  ]
}

#[test]
fn a_host_hears_slotchange_when_its_slots_assigned_nodes_change() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  doc
    .dom
    .define("x-host", Box::new(slot_host("host", &log, &["", "b"])));
  define(&mut doc, Probe::new("x-item", &log));
  let host = doc.el(root, "x-host");
  assert!(take(&log).is_empty(), "two empty slots changed nothing");

  let first = doc.el(host, "x-item");
  let expected: Vec<String> = [
    format!("x-item:constructed#{first}"),
    format!("x-item:connected#{first}"),
  ]
  .into_iter()
  .chain(slotchange("host", "default", 1))
  .collect();
  assert_eq!(
    take(&log),
    expected,
    "an append: after the connected reaction, the host hears both passes at its shadow root"
  );

  let text = doc.dom.create_text_node("t");
  doc.dom.append_child(host, text);
  assert_eq!(
    take(&log),
    slotchange("host", "default", 2),
    "a text node is a slottable"
  );

  let second = doc.dom.create_element("view");
  doc.dom.set_attribute(second, "slot", "b");
  doc.dom.insert_before(host, second, Some(first));
  assert_eq!(
    take(&log),
    slotchange("host", "b", 1),
    "only the slot that changed"
  );

  doc.dom.set_attribute(first, "slot", "b");
  let expected: Vec<String> = slotchange("host", "default", 1)
    .into_iter()
    .chain(slotchange("host", "b", 2))
    .collect();
  assert_eq!(
    take(&log),
    expected,
    "a move between slots signals both, in tree order, once each"
  );

  let shadow = doc
    .dom
    .shadow_root(host)
    .expect("the constructor attached one");
  doc.el(shadow, "view");
  assert!(
    take(&log).is_empty(),
    "a shadow-internal insertion assigns nothing"
  );

  doc.dom.remove_element(text);
  assert_eq!(
    take(&log),
    slotchange("host", "default", 0),
    "a slot emptying"
  );

  doc.dom.drop_element(second);
  assert_eq!(
    take(&log),
    slotchange("host", "b", 1),
    "a freeing removal, once the node is gone"
  );

  doc.dom.drop_subtree(first);
  let expected: Vec<String> = [format!("x-item:disconnected#{first}")]
    .into_iter()
    .chain(slotchange("host", "b", 0))
    .collect();
  assert_eq!(take(&log), expected, "after the disconnected reaction");
}

#[test]
fn a_slot_inserted_into_a_populated_host_signals_its_first_assignment() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  doc
    .dom
    .define("x-host", Box::new(slot_host("host", &log, &[])));
  let host = doc.el(root, "x-host");
  doc.els(host, &["view", "view"]);
  assert!(take(&log).is_empty(), "no slot, so nothing is assigned");

  let shadow = doc
    .dom
    .shadow_root(host)
    .expect("the constructor attached one");
  let slot = doc.el(shadow, "slot");
  assert_eq!(take(&log), slotchange("host", "default", 2));

  doc.el(slot, "view");
  assert!(
    take(&log).is_empty(),
    "fallback content of a slot that has assigned nodes is not rendered"
  );
}

#[test]
fn a_slot_showing_fallback_content_signals_when_that_content_changes() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  doc
    .dom
    .define("x-host", Box::new(slot_host("host", &log, &["b"])));
  let host = doc.el(root, "x-host");
  let shadow = doc
    .dom
    .shadow_root(host)
    .expect("the constructor attached one");
  let slot = doc.dom.get(shadow).unwrap().child_ids()[0];

  let fallback = doc.el(slot, "view");
  assert_eq!(take(&log), slotchange("host", "b", 0));
  doc.dom.remove_element(fallback);
  assert_eq!(take(&log), slotchange("host", "b", 0));
}

#[test]
fn slotchange_does_not_leave_a_nested_components_shadow_tree() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  doc
    .dom
    .define("x-inner", Box::new(slot_host("inner", &log, &[""])));
  doc.dom.define(
    "x-outer",
    Box::new(SlotHost {
      who: "outer",
      log: Arc::clone(&log),
      slots: &[""],
      inner: Some("x-inner"),
    }),
  );
  let outer = doc.el(root, "x-outer");
  assert_eq!(take(&log), [] as [String; 0]);

  let outer_shadow = doc
    .dom
    .shadow_root(outer)
    .expect("the constructor attached one");
  let inner = doc
    .dom
    .get(outer_shadow)
    .unwrap()
    .child_ids()
    .last()
    .copied()
    .expect("the inner component");
  doc.el(inner, "view");
  assert_eq!(
    take(&log),
    slotchange("inner", "default", 1),
    "composed: false — the outer host, past the inner shadow root, hears nothing"
  );

  doc.el(outer, "view");
  assert_eq!(take(&log), slotchange("outer", "default", 1));
}

struct TapHost {
  who: &'static str,
  log: Log,
  inner: Option<&'static str>,
}

impl CustomElement for TapHost {
  fn observed_events(&self) -> &'static [&'static str] {
    &["tap"]
  }

  fn constructed(&self, document: &mut Document, element: NodeId) {
    let shadow = document.attach_shadow(element);
    let frame = document.create_element("frame");
    document.append_child(shadow, frame);
    for tag in ["a", "slot"].into_iter().chain(self.inner) {
      let child = document.create_element(tag);
      document.append_child(frame, child);
    }
  }

  fn handle_event(&self, document: &mut Document, _element: NodeId, event: &ElementEvent<'_>) {
    assert_eq!(event.type_name(), "tap", "the only type it observes");
    let EventDetail::Pointer { position, .. } = event.detail() else {
      panic!("a tap carries a position: {:?}", event.detail());
    };
    let (x, y) = (position.x, position.y);
    let phase = match event.phase() {
      EventPhase::Capturing => "capture",
      EventPhase::AtTarget => "at-target",
      EventPhase::Bubbling => "bubble",
    };
    let tag = document
      .get(event.target())
      .and_then(|node| node.tag_name())
      .unwrap_or("?")
      .to_owned();
    self
      .log
      .lock()
      .expect("the log is never poisoned")
      .push(format!("{}:{phase}:{tag}:{x},{y}", self.who));
  }
}

fn shadow_child(doc: &Doc, host: NodeId, tag: &str) -> NodeId {
  let shadow = doc
    .dom
    .shadow_root(host)
    .expect("the constructor attached one");
  let frame = doc.dom.get(shadow).unwrap().child_ids()[0];
  doc
    .dom
    .get(frame)
    .unwrap()
    .child_ids()
    .iter()
    .copied()
    .find(|&child| doc.dom.get(child).and_then(|node| node.tag_name()) == Some(tag))
    .expect("the constructor built it")
}

fn tap(doc: &mut Doc, target: NodeId) {
  let detail = EventDetail::Pointer {
    position: euclid::default::Point2D::new(3.0, 4.5),
    id: 1,
    device: PointerKind::Touch,
    button: 0,
    buttons: 0,
  };
  doc
    .dom
    .dispatch_element_event(target, "tap", &detail, true, false);
}

#[test]
fn a_non_composed_tap_inside_a_shadow_tree_reaches_the_host_with_the_inner_target() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  doc.dom.define(
    "x-tap",
    Box::new(TapHost {
      who: "host",
      log: Arc::clone(&log),
      inner: None,
    }),
  );
  let host = doc.el(root, "x-tap");
  let link = shadow_child(&doc, host, "a");

  tap(&mut doc, link);
  assert_eq!(
    take(&log),
    ["host:capture:a:3,4.5", "host:bubble:a:3,4.5"],
    "the shadow root's step, in both passes, with the node the tap hit as the target"
  );

  let slotted = doc.el(host, "view");
  tap(&mut doc, slotted);
  assert_eq!(
    take(&log),
    ["host:capture:view:3,4.5", "host:bubble:view:3,4.5"]
  );
}

#[test]
fn a_tap_inside_a_nested_components_shadow_tree_stays_there() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  doc.dom.define(
    "x-inner",
    Box::new(TapHost {
      who: "inner",
      log: Arc::clone(&log),
      inner: None,
    }),
  );
  doc.dom.define(
    "x-outer",
    Box::new(TapHost {
      who: "outer",
      log: Arc::clone(&log),
      inner: Some("x-inner"),
    }),
  );
  let outer = doc.el(root, "x-outer");
  let inner = shadow_child(&doc, outer, "x-inner");

  let inner_link = shadow_child(&doc, inner, "a");
  tap(&mut doc, inner_link);
  assert_eq!(
    take(&log),
    ["inner:capture:a:3,4.5", "inner:bubble:a:3,4.5"],
    "composed: false — the outer host, past the inner shadow root, hears nothing"
  );

  let outer_link = shadow_child(&doc, outer, "a");
  tap(&mut doc, outer_link);
  assert_eq!(
    take(&log),
    ["outer:capture:a:3,4.5", "outer:bubble:a:3,4.5"]
  );

  tap(&mut doc, inner);
  assert_eq!(
    take(&log),
    [
      "outer:capture:x-inner:3,4.5",
      "inner:at-target:x-inner:3,4.5",
      "outer:bubble:x-inner:3,4.5",
    ],
    "a defined element inside the outer shadow tree is on the path as itself"
  );
}

#[test]
fn a_slot_signalled_by_a_slotchange_handler_fires_after_the_current_set() {
  struct Mover {
    log: Log,
  }
  impl CustomElement for Mover {
    fn observed_events(&self) -> &'static [&'static str] {
      &["slotchange"]
    }

    fn constructed(&self, document: &mut Document, element: NodeId) {
      let shadow = document.attach_shadow(element);
      for name in ["a", "b"] {
        let slot = document.create_element("slot");
        document.set_attribute(slot, "name", name);
        document.append_child(shadow, slot);
      }
    }

    fn handle_event(&self, document: &mut Document, _element: NodeId, event: &ElementEvent<'_>) {
      if event.type_name() != "slotchange" || event.phase() != EventPhase::Bubbling {
        return;
      }
      let slot = event.target();
      let name = document
        .get(slot)
        .and_then(|node| node.attribute("name"))
        .map(std::borrow::Cow::into_owned)
        .unwrap_or_default();
      self
        .log
        .lock()
        .expect("the log is never poisoned")
        .push(format!("enter {name}"));
      if name == "a" {
        let moved: Vec<NodeId> = document.assigned_nodes(slot).to_vec();
        for node in moved {
          document.set_attribute(node, "slot", "b");
        }
      }
      self
        .log
        .lock()
        .expect("the log is never poisoned")
        .push(format!("leave {name}"));
    }
  }

  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  doc.dom.define(
    "x-mover",
    Box::new(Mover {
      log: Arc::clone(&log),
    }),
  );
  let host = doc.el(root, "x-mover");
  let child = doc.dom.create_element("view");
  doc.dom.set_attribute(child, "slot", "a");
  doc.dom.append_child(host, child);
  assert_eq!(
    take(&log),
    [
      "enter a", "leave a", "enter a", "leave a", "enter b", "leave b"
    ],
    "a's handler moves the child; a (emptied) and b fire after it returns"
  );
}

struct Silent;

impl CustomElement for Silent {}

struct Methods {
  log: Log,
}

impl CustomElement for Methods {
  fn observed_attributes(&self) -> Vec<String> {
    vec!["marked".to_owned()]
  }

  fn attribute_changed_callback(
    &self,
    _document: &mut Document,
    element: NodeId,
    name: &str,
    _old: Option<&str>,
    new: Option<&str>,
  ) {
    self
      .log
      .lock()
      .expect("the log is never poisoned")
      .push(format!("attr#{element} {name}={}", new.unwrap_or("<none>")));
  }

  fn invoke(
    &self,
    document: &mut Document,
    element: NodeId,
    call: MethodCall<'_>,
  ) -> MethodOutcome {
    self
      .log
      .lock()
      .expect("the log is never poisoned")
      .push(format!("invoke#{element} {}({})", call.name, call.params));
    match call.name {
      "done" => MethodOutcome::Done,
      "data" => MethodOutcome::Data(format!("echo:{}", call.params)),
      "refuse" => MethodOutcome::Failed(MethodError::InvalidState),
      "mark" => {
        document.set_attribute(element, "marked", call.params);
        self
          .log
          .lock()
          .expect("the log is never poisoned")
          .push("mark returns".to_owned());
        MethodOutcome::Done
      }
      _ => MethodOutcome::NotFound,
    }
  }
}

fn call<'a>(name: &'a str, params: &'a str) -> MethodCall<'a> {
  MethodCall { name, params }
}

#[test]
fn a_definition_that_overrides_no_method_answers_not_found() {
  let mut doc = Doc::new();
  let root = doc.root;
  doc.dom.define("x-silent", Box::new(Silent));
  let element = doc.el(root, "x-silent");

  assert_eq!(
    doc.dom.invoke_element_method(element, call("show", "{}")),
    MethodOutcome::NotFound
  );
}

#[test]
fn a_definition_answers_each_of_its_methods_by_name() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  doc.dom.define(
    "x-methods",
    Box::new(Methods {
      log: Arc::clone(&log),
    }),
  );
  let element = doc.el(root, "x-methods");

  assert_eq!(
    doc.dom.invoke_element_method(element, call("done", "")),
    MethodOutcome::Done
  );
  assert_eq!(
    doc
      .dom
      .invoke_element_method(element, call("data", r#"{"a":1}"#)),
    MethodOutcome::Data(r#"echo:{"a":1}"#.to_owned()),
    "the params reach the method as the text the caller passed"
  );
  assert_eq!(
    doc.dom.invoke_element_method(element, call("refuse", "")),
    MethodOutcome::Failed(MethodError::InvalidState)
  );
  assert_eq!(
    doc.dom.invoke_element_method(element, call("missing", "")),
    MethodOutcome::NotFound
  );
  assert_eq!(
    take(&log),
    [
      format!("invoke#{element} done()"),
      format!(r#"invoke#{element} data({{"a":1}})"#),
      format!("invoke#{element} refuse()"),
      format!("invoke#{element} missing()"),
    ]
  );
}

#[test]
fn an_element_without_a_definition_answers_not_found() {
  let mut doc = Doc::new();
  let root = doc.root;
  let element = doc.el(root, "view");
  let freed = doc.el(root, "view");
  doc.dom.drop_element(freed);

  assert_eq!(
    doc.dom.invoke_element_method(element, call("show", "")),
    MethodOutcome::NotFound
  );
  assert_eq!(
    doc.dom.invoke_element_method(freed, call("show", "")),
    MethodOutcome::NotFound,
    "and so does a freed node"
  );
}

#[test]
fn a_method_s_reactions_have_run_when_the_call_returns() {
  let log = log();
  let mut doc = Doc::new();
  let root = doc.root;
  doc.dom.define(
    "x-methods",
    Box::new(Methods {
      log: Arc::clone(&log),
    }),
  );
  let element = doc.el(root, "x-methods");

  let outcome = doc.dom.invoke_element_method(element, call("mark", "1"));

  assert_eq!(outcome, MethodOutcome::Done);
  assert_eq!(
    take(&log),
    [
      format!("invoke#{element} mark(1)"),
      format!("attr#{element} marked=1"),
      "mark returns".to_owned(),
    ],
    "the attribute reaction runs inside the method, at the mutation's own boundary, \
         and nothing is left queued once the call returns"
  );
}
