// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What each kind of change notes, and what notes nothing. Every flush here
//! also asks for `animation_wake`, whose kept answer a debug build compares
//! with one computed from every ticking element.

use crate::link::CompositeTimeline;
use crate::test_common::Doc;
use crate::tree::document::NodeId;

const CSS: &str = "
    page, view { display: flex; flex-direction: column; flex-shrink: 0; }
    page { width: 800px; height: 600px; }
    .box { width: 120px; height: 40px; }
    .scroller { width: 200px; height: 200px; overflow: scroll; }
    .tail { height: 400px; }
    .hold { opacity: 0.5 !important; }
    @keyframes shift { to { transform: translateX(2em); } }
    @keyframes fade { from { opacity: 0; } to { opacity: 1; } }";

fn reporting() -> Doc {
  let mut doc = Doc::with_css(CSS);
  doc.dom.start_animation_change_reporting();
  doc
}

fn boxed(doc: &mut Doc, parent: NodeId, inline: &str) -> NodeId {
  let id = doc.el(parent, "view.box");
  doc.set_inline(id, inline);
  id
}

fn flushed(doc: &mut Doc) -> Vec<NodeId> {
  doc.flush();
  let _ = doc.dom.animation_wake();
  let mut changed = doc.dom.take_animation_changes();
  changed.sort_unstable_by_key(|id| id.arena_key());
  changed
}

fn ticked(doc: &mut Doc, now: f64) -> Vec<NodeId> {
  doc.dom.advance_animations(now);
  flushed(doc)
}

fn sorted(mut ids: Vec<NodeId>) -> Vec<NodeId> {
  ids.sort_unstable_by_key(|id| id.arena_key());
  ids
}

fn starts(doc: &Doc, id: NodeId) -> Vec<f64> {
  let effects = doc.dom.composite_animations(id).map(|set| set.effects);
  let start = |timeline| match timeline {
    CompositeTimeline::Running { start_time } => start_time,
    other => panic!("not running: {other:?}"),
  };
  let effects = effects.into_iter().flatten();
  effects.map(|effect| start(effect.timeline)).collect()
}

#[test]
fn nothing_is_kept_with_the_record_off() {
  let mut doc = Doc::with_css(CSS);
  let root = doc.root;
  boxed(&mut doc, root, "animation: fade 1s linear");
  assert_eq!(ticked(&mut doc, 1.0), []);
}

#[test]
fn a_start_and_an_end_are_noted_and_an_iteration_is_not() {
  let mut doc = reporting();
  let root = doc.root;
  let id = boxed(&mut doc, root, "animation: fade 1s linear 3");
  assert_eq!(flushed(&mut doc), [id]);
  assert_eq!(ticked(&mut doc, 1.0), [id]);
  for now in [1.5, 2.25, 3.25] {
    assert_eq!(ticked(&mut doc, now), []);
  }
  assert_eq!(ticked(&mut doc, 4.5), [id]);
}

#[test]
fn only_the_element_whose_animation_changed_is_noted() {
  let mut doc = reporting();
  let root = doc.root;
  let first = boxed(&mut doc, root, "animation: shift 4s linear infinite");
  let second = boxed(&mut doc, root, "animation: fade 4s linear infinite");
  let plain = boxed(&mut doc, root, "");
  ticked(&mut doc, 1.0);
  ticked(&mut doc, 1.1);

  doc.set_inline(plain, "width: 7px");
  assert_eq!(flushed(&mut doc), []);
  doc.set_inline(first, "color: red; animation: shift 4s linear infinite");
  assert_eq!(flushed(&mut doc), []);

  doc.set_inline(
    first,
    "font-size: 40px; animation: shift 5s linear infinite",
  );
  assert_eq!(flushed(&mut doc), [first]);
  doc.set_inline(second, "animation: fade 4s linear infinite paused");
  assert_eq!(flushed(&mut doc), [second]);
  doc.dom.set_classes(second, "box hold");
  assert_eq!(flushed(&mut doc), [second]);
  doc.dom.set_classes(second, "box");
  assert_eq!(flushed(&mut doc), [second]);
  doc.set_inline(first, "");
  assert_eq!(flushed(&mut doc), [first]);
  doc.dom.remove_element(second);
  assert_eq!(flushed(&mut doc), [second]);
}

#[test]
fn a_progress_animation_is_noted_when_layout_moves_its_range() {
  let mut doc = reporting();
  let root = doc.root;
  let scroller = doc.el(root, "view.scroller");
  let before = boxed(&mut doc, scroller, "");
  let id = boxed(
    &mut doc,
    scroller,
    "animation: fade auto linear both; animation-timeline: view()",
  );
  doc.el(scroller, "view.tail");
  assert_eq!(flushed(&mut doc), [id]);
  ticked(&mut doc, 1.0);
  assert_eq!(flushed(&mut doc), []);
  doc.set_inline(before, "height: 90px");
  assert_eq!(flushed(&mut doc), [id]);
}

#[test]
fn a_re_inserted_and_a_moved_subtree_are_noted_and_start_again() {
  let mut doc = reporting();
  let root = doc.root;
  let other = boxed(&mut doc, root, "");
  let outer = boxed(&mut doc, root, "animation: shift 40s linear infinite");
  let inner = boxed(&mut doc, outer, "animation: fade 40s linear infinite");
  let host = boxed(&mut doc, outer, "");
  let shadow = doc.dom.attach_shadow(host);
  doc.dom.add_shadow_stylesheet(shadow, CSS);
  let hidden = boxed(&mut doc, shadow, "animation: fade 40s linear infinite");
  let still = boxed(&mut doc, root, "animation: fade 40s linear infinite");
  let subtree = sorted(vec![outer, inner, hidden]);
  flushed(&mut doc);
  ticked(&mut doc, 1.0);
  assert_eq!(ticked(&mut doc, 2.0), []);

  doc.dom.remove_element(outer);
  assert_eq!(flushed(&mut doc), subtree, "forgotten");
  for &id in &subtree {
    assert_eq!(doc.dom.composite_animations(id), None);
  }
  doc.dom.append_child(root, outer);
  assert_eq!(flushed(&mut doc), subtree, "made again");
  assert_eq!(ticked(&mut doc, 3.0), subtree, "started");
  assert_eq!(ticked(&mut doc, 4.0), []);
  for &id in &subtree {
    assert_eq!(starts(&doc, id), [3.0]);
  }

  for (parent, before, now) in [(root, Some(other), 5.0), (other, None, 7.0)] {
    doc.dom.insert_before(parent, outer, before);
    assert_eq!(flushed(&mut doc), subtree);
    assert_eq!(ticked(&mut doc, now), subtree);
    assert_eq!(ticked(&mut doc, now + 1.0), []);
    for &id in &subtree {
      assert_eq!(starts(&doc, id), [now]);
    }
  }
  assert_eq!(starts(&doc, still), [1.0]);
}

#[test]
fn a_move_that_cancels_a_transition_is_noted() {
  let mut doc = reporting();
  let root = doc.root;
  let other = boxed(&mut doc, root, "");
  let id = boxed(&mut doc, root, "opacity: 0; transition: opacity 4s linear");
  ticked(&mut doc, 1.0);
  doc.set_inline(id, "opacity: 1; transition: opacity 4s linear");
  assert_eq!(flushed(&mut doc), [id]);
  ticked(&mut doc, 2.0);
  ticked(&mut doc, 3.0);
  assert_eq!(starts(&doc, id), [2.0]);
  doc.dom.append_child(other, id);
  assert_eq!(flushed(&mut doc), [id]);
  assert_eq!(doc.dom.composite_animations(id), None);
  assert_eq!(doc.value(id, "opacity"), "1");
}

#[test]
fn an_important_value_is_known_after_a_move() {
  for (held_before, tick_first) in [(true, false), (true, true), (false, false), (false, true)] {
    let mut doc = reporting();
    let root = doc.root;
    let other = boxed(&mut doc, root, "animation: shift 40s linear infinite");
    let id = boxed(&mut doc, root, "");
    if held_before {
      doc.dom.set_classes(id, "box hold");
    }
    flushed(&mut doc);
    ticked(&mut doc, 1.0);
    doc.dom.append_child(other, id);
    doc.dom.set_classes(id, "box hold");
    if tick_first {
      doc.dom.advance_animations(2.0);
    }
    flushed(&mut doc);
    doc.set_inline(id, "animation: fade 9s linear");
    flushed(&mut doc);
    ticked(&mut doc, 3.0);
    ticked(&mut doc, 4.0);
    assert_eq!(doc.dom.composite_animations(id), None);
    doc.dom.set_classes(id, "box");
    let case = (held_before, tick_first);
    assert_eq!(flushed(&mut doc), [id], "held before, tick first: {case:?}");
    assert_eq!(starts(&doc, id), [3.0]);
  }
}
