// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! A change of the document's rules while animations run.
//!
//! CSS Animations 2 §2 has a change of a `@keyframes` rule reach the running
//! animations that name it. An animation that takes the new keyframes keeps its
//! start time, its iteration and its play state, and gives no event for it.
//! An animation whose keyframes are the same after the change is left as it is:
//! no value, no event and no report of a change. One that is over does not
//! start again.
//!
//! The tests of the first part change the rules in each of the ways a
//! document has. The change in the second part is always the same, so that
//! the state of the animation is what differs.

use crate::style::animation_events::AnimationEventKind::{self, AnimationEnd, AnimationStart};
use crate::style::engine::{MountedSheet, UserAgentStylesheet};
use crate::test_common::Doc;
use crate::tree::document::NodeId;

fn slide(end: u32) -> String {
  format!(
    "@keyframes slide {{ from {{ transform: translateX(0px) }} to {{ transform: translateX({end}px) }} }}"
  )
}

fn page() -> Doc {
  let mut doc = Doc::with_css("view { width: 20px; height: 20px }");
  doc.dom.start_animation_event_reporting();
  doc.dom.start_animation_change_reporting();
  doc
}

fn mover(doc: &mut Doc, animation: &str) -> NodeId {
  let root = doc.root;
  let mover = doc.el(root, "view");
  doc.set_inline(mover, &format!("animation: {animation}"));
  mover
}

fn run(doc: &mut Doc, until: f64) {
  doc.flush();
  doc.dom.advance_animations(0.0);
  at(doc, until);
}

fn at(doc: &mut Doc, now: f64) {
  doc.dom.advance_animations(now);
  doc.flush();
}

fn events(doc: &mut Doc) -> Vec<AnimationEventKind> {
  let events = doc.dom.take_animation_events();
  events.into_iter().map(|event| event.kind).collect()
}

fn running(css: &str, animation: &str) -> (Doc, NodeId, MountedSheet) {
  let mut doc = page();
  let sheet = doc.dom.append_stylesheet(css);
  let mover = mover(&mut doc, animation);
  run(&mut doc, 5.0);
  assert_eq!(doc.value(mover, "transform"), "translateX(50px)");
  assert_eq!(events(&mut doc), [AnimationStart]);
  (doc, mover, sheet)
}

#[track_caller]
fn follows(mut doc: Doc, mover: NodeId) {
  doc.flush();
  assert_eq!(doc.value(mover, "transform"), "translateX(100px)");
  at(&mut doc, 6.0);
  assert_eq!(doc.value(mover, "transform"), "translateX(120px)");
  assert_eq!(events(&mut doc), [], "it did not start again");
  at(&mut doc, 10.0);
  assert_eq!(
    events(&mut doc),
    [AnimationEnd],
    "it ends when it would have"
  );
}

#[test]
fn a_replaced_sheet_reaches_a_running_animation() {
  let (mut doc, mover, sheet) = running(&slide(100), "slide 10s linear");
  doc.dom.replace_stylesheet(sheet, &slide(200));
  follows(doc, mover);
}

#[test]
fn an_appended_sheet_reaches_a_running_animation() {
  let (mut doc, mover, _) = running(&slide(100), "slide 10s linear");
  doc.dom.append_stylesheet(&slide(200));
  follows(doc, mover);
}

#[test]
fn an_adopted_sheet_reaches_a_running_animation() {
  let (mut doc, mover, _) = running(&slide(100), "slide 10s linear");
  doc.dom.add_adopted_stylesheet(&slide(200));
  follows(doc, mover);
}

#[test]
fn a_user_agent_sheet_reaches_a_running_animation() {
  let mut doc = page();
  doc.add_ua_css(&slide(100));
  let mover = mover(&mut doc, "slide 10s linear");
  run(&mut doc, 5.0);
  assert_eq!(doc.value(mover, "transform"), "translateX(50px)");
  assert_eq!(events(&mut doc), [AnimationStart]);
  let sheet = UserAgentStylesheet::parse(&slide(200));
  doc.dom.add_user_agent_stylesheet(&sheet);
  follows(doc, mover);
}

#[test]
fn a_removed_sheet_uncovers_an_earlier_rule_of_the_name() {
  let (mut doc, mover, _) = running(&slide(100), "slide 10s linear");
  let later = doc.dom.append_stylesheet(&slide(300));
  doc.flush();
  assert_eq!(doc.value(mover, "transform"), "translateX(150px)");
  doc.dom.append_stylesheet("@keyframes other {}");
  doc.dom.remove_rules(later);
  doc.flush();
  assert_eq!(doc.value(mover, "transform"), "translateX(50px)");
}

#[test]
fn a_media_query_that_starts_to_match_reaches_a_running_animation() {
  let css = format!(
    "{} @media (min-width: 5000px) {{ {} }}",
    slide(100),
    slide(200)
  );
  let (mut doc, mover, _) = running(&css, "slide 10s linear");
  doc.dom.set_viewport(6000.0, 600.0);
  follows(doc, mover);
}

fn change(animation: &str, until: f64) -> (Doc, NodeId) {
  let mut doc = page();
  let sheet = doc.dom.append_stylesheet(&slide(100));
  let mover = mover(&mut doc, animation);
  run(&mut doc, until);
  events(&mut doc);
  doc.dom.replace_stylesheet(sheet, &slide(200));
  doc.flush();
  assert_eq!(events(&mut doc), [], "{animation}");
  (doc, mover)
}

#[test]
fn the_new_keyframes_change_no_time_of_the_animation() {
  for (animation, until, before, later, after) in [
    ("slide 10s linear infinite", 25.0, "100px", 26.0, "120px"),
    ("slide 10s linear 4", 25.0, "100px", 26.0, "120px"),
    (
      "slide 10s linear infinite alternate",
      12.0,
      "160px",
      13.0,
      "140px",
    ),
    (
      "slide 10s linear infinite reverse",
      12.0,
      "160px",
      13.0,
      "140px",
    ),
    ("slide 10s linear -5s", 1.0, "120px", 2.0, "140px"),
    ("slide 10s linear 5s backwards", 1.0, "0px", 6.0, "20px"),
    ("slide 10s linear forwards", 12.0, "200px", 13.0, "200px"),
  ] {
    let (mut doc, mover) = change(animation, until);
    let value = |doc: &Doc| doc.value(mover, "transform");
    assert_eq!(value(&doc), format!("translateX({before})"), "{animation}");
    at(&mut doc, later);
    assert_eq!(value(&doc), format!("translateX({after})"), "{animation}");
  }
}

#[test]
fn a_paused_animation_takes_the_new_keyframes_where_it_is() {
  let mut doc = page();
  let sheet = doc.dom.append_stylesheet(&slide(100));
  let mover = mover(&mut doc, "slide 10s linear 9");
  run(&mut doc, 25.0);
  doc.set_inline(mover, "animation: slide 10s linear 9 paused");
  doc.flush();
  assert_eq!(doc.value(mover, "transform"), "translateX(50px)");
  events(&mut doc);
  doc.dom.replace_stylesheet(sheet, &slide(200));
  at(&mut doc, 40.0);
  assert_eq!(doc.value(mover, "transform"), "translateX(100px)");
  assert_eq!(events(&mut doc), []);
  doc.set_inline(mover, "animation: slide 10s linear 9");
  doc.flush();
  at(&mut doc, 41.0);
  assert_eq!(doc.value(mover, "transform"), "translateX(120px)");
  assert_eq!(events(&mut doc), []);
}

#[test]
fn each_animation_of_a_list_takes_its_new_keyframes() {
  let mut doc = page();
  let fade =
    |end: &str| format!("@keyframes fade {{ from {{ opacity: 0 }} to {{ opacity: {end} }} }}");
  let sheet = doc
    .dom
    .append_stylesheet(&format!("{} {}", slide(100), fade("0.5")));
  let mover = mover(&mut doc, "slide 10s linear, fade 10s linear");
  run(&mut doc, 5.0);
  assert_eq!(doc.value(mover, "opacity"), "0.25");
  doc
    .dom
    .replace_stylesheet(sheet, &format!("{} {}", slide(200), fade("1")));
  doc.flush();
  assert_eq!(doc.value(mover, "transform"), "translateX(100px)");
  assert_eq!(doc.value(mover, "opacity"), "0.5");
}

#[test]
fn an_animation_whose_keyframes_are_the_same_is_left_as_it_is() {
  let same = "@keyframes slide { to { transform: translateX(100px) } }";
  for (animation, until) in [
    ("slide 10s linear", 5.0),
    ("slide 10s linear infinite", 25.0),
    ("slide 10s linear infinite alternate", 35.0),
    ("slide 10s linear 2s", 1.0),
    ("slide 10s linear forwards", 12.0),
    ("slide 10s linear paused", 5.0),
    ("slide 1s linear", 5.0),
  ] {
    let mut doc = page();
    let sheet = doc
      .dom
      .append_stylesheet(&format!("{same} view {{ transform: translateX(0px) }}"));
    let mover = mover(&mut doc, animation);
    run(&mut doc, until);
    let drawn = doc.value(mover, "transform");
    let description = doc.dom.composite_animations(mover);
    events(&mut doc);
    let _ = doc.dom.take_animation_changes();
    doc.dom.replace_stylesheet(
      sheet,
      &format!("{same} view {{ transform: translateX(0px) }} .other {{ color: red }}"),
    );
    doc.flush();
    assert_eq!(events(&mut doc), [], "{animation}");
    assert_eq!(doc.value(mover, "transform"), drawn, "{animation}");
    assert_eq!(
      doc.dom.composite_animations(mover),
      description,
      "{animation}"
    );
    assert_eq!(doc.dom.take_animation_changes(), [], "{animation}");
  }
}

#[test]
fn an_animation_that_is_over_does_not_start_again_beside_one_that_goes_on() {
  let mut doc = page();
  let fade = "@keyframes fade { from { opacity: 0 } to { opacity: 1 } }";
  let sheet = doc.dom.append_stylesheet(&format!("{fade} {}", slide(100)));
  let mover = mover(&mut doc, "fade 1s linear, slide 10s linear");
  run(&mut doc, 5.0);
  events(&mut doc);
  let changed = "@keyframes fade { from { opacity: 0.5 } to { opacity: 1 } }";
  doc
    .dom
    .replace_stylesheet(sheet, &format!("{changed} {}", slide(200)));
  at(&mut doc, 5.0);
  assert_eq!(doc.value(mover, "opacity"), "1");
  assert_eq!(doc.value(mover, "transform"), "translateX(100px)");
  at(&mut doc, 5.5);
  assert_eq!(doc.value(mover, "opacity"), "1");
  assert_eq!(events(&mut doc), []);
}

#[test]
fn a_keyframe_that_leaves_a_property_out_follows_the_elements_own_value() {
  let css = |own: u32| {
    format!(
      "@keyframes slide {{ to {{ transform: translateX(100px) }} }}
       view {{ transform: translateX({own}px) }}"
    )
  };
  let mut doc = page();
  let sheet = doc.dom.append_stylesheet(&css(0));
  let mover = mover(&mut doc, "slide 10s linear");
  run(&mut doc, 5.0);
  assert_eq!(doc.value(mover, "transform"), "translateX(50px)");
  doc.dom.replace_stylesheet(sheet, &css(50));
  doc.flush();
  assert_eq!(doc.value(mover, "transform"), "translateX(75px)");
}

#[test]
fn the_new_keyframes_can_animate_another_property() {
  let mut doc = page();
  let sheet = doc.dom.append_stylesheet(&slide(100));
  let mover = mover(&mut doc, "slide 10s linear");
  run(&mut doc, 5.0);
  doc.dom.replace_stylesheet(
    sheet,
    "@keyframes slide { from { width: 0px } to { width: 200px } }",
  );
  doc.flush();
  assert_eq!(doc.value(mover, "transform"), "none");
  doc.dom.layout();
  let width = doc.dom.rounded_layout(mover).expect("laid out").size.width;
  assert_eq!(width.to_bits(), 100.0_f32.to_bits());
}
