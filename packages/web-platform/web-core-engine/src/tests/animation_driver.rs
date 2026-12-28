// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The `@keyframes` driver: Stylo owns the animation, the document owns the
//! timeline, and the caller owns the clock.
#![allow(clippy::float_cmp, reason = "Ahem gives exact integral layout numbers")]

use euclid::default::Vector2D;
use stylo::properties::PropertyDeclarationBlock;
use stylo::rule_tree::CascadeOrigin;
use stylo::servo_arc::Arc;
use stylo::shared_lock::Locked;

use crate::test_common::{Doc, device};

fn animated(css: &str, spec: &str) -> (Doc, crate::tree::document::NodeId) {
  let mut doc = Doc::with_css(css);
  let root = doc.root;
  let node = doc.el(root, spec);
  doc.flush();
  (doc, node)
}

fn box_of(
  doc: &Doc,
  id: crate::tree::document::NodeId,
) -> (
  crate::layout_engine::geometry::Point<f32>,
  crate::layout_engine::geometry::Size<f32>,
) {
  let layout = doc.dom.rounded_layout(id).expect("the element is laid out");
  (layout.location, layout.size)
}

const SLIDE: &str = "
    @keyframes slide {
        from { transform: translateX(0px); }
        to { transform: translateX(100px); }
    }
    .mover { animation: slide 10s linear; width: 20px; height: 20px; }
";

#[test]
fn an_animated_font_size_remeasures_the_text_it_scales() {
  const AHEM: &[u8] = include_bytes!("../../tests/fixtures/Ahem.ttf");

  let mut doc = Doc::with_css(
    "@keyframes grow { from { font-size: 16px; } to { font-size: 32px; } }
         page { display: flex; width: 400px; height: 100px; align-items: flex-start;
                font-family: Ahem; }
         .label { animation: grow 10s linear; }",
  );
  doc.define_lynx_text("text");
  assert_eq!(
    doc
      .dom
      .register_fonts(crate::layout_engine::text::FontBlob::from_static(AHEM)),
    1,
    "Ahem gives every glyph an exact one-em advance"
  );
  let root = doc.root;
  let label = doc.el(root, "text.label");
  let run = doc.dom.create_text_node("hello");
  doc.dom.append_child(label, run);

  doc.flush();
  doc.dom.advance_animations(0.0);
  let start = box_of(&doc, label).1;
  assert_eq!(start.width, 80.0, "five Ahem glyphs at 16px");

  let tick = doc.dom.advance_animations(5.0);
  assert!(tick.relayout, "an animated font-size is not a repaint");
  doc.flush();

  assert_eq!(
    box_of(&doc, label).1.width,
    120.0,
    "the text re-measures at the animated 24px"
  );
}

#[test]
fn a_keyframes_animation_starts_without_being_ticked() {
  let (doc, _) = animated(SLIDE, "view.mover");
  assert!(
    doc.dom.has_active_animations(),
    "the style flush that first sees `animation-name` starts the animation"
  );
}

#[test]
fn a_transform_animation_advances_between_samples() {
  let (mut doc, mover) = animated(SLIDE, "view.mover");

  doc.dom.advance_animations(0.0);
  let start = doc.value(mover, "transform");
  doc.dom.advance_animations(5.0);
  let middle = doc.value(mover, "transform");
  doc.dom.advance_animations(10.0);
  let end = doc.value(mover, "transform");

  assert_ne!(start, middle, "the animation moved between samples");
  assert_ne!(middle, end, "and kept moving");
  assert_eq!(start, "translateX(0px)", "t=0 is the `from` keyframe");
  assert_eq!(
    middle, "translateX(50px)",
    "a linear animation is halfway at half its duration"
  );
  assert_eq!(
    end, "none",
    "past the end, `animation-fill-mode: none` gives the base style back"
  );
}

#[test]
fn an_animation_created_while_the_timeline_was_idle_starts_at_the_first_tick() {
  let (mut doc, mover) = animated(SLIDE, "view.mover");

  let tick = doc.dom.advance_animations(10.0);
  assert!(tick.needs_next_frame, "a 10s animation has not run out");
  assert_eq!(
    doc.value(mover, "transform"),
    "translateX(0px)",
    "the first frame after the animation was created is its start"
  );

  doc.dom.advance_animations(15.0);
  assert_eq!(
    doc.value(mover, "transform"),
    "translateX(50px)",
    "and five seconds later it is halfway, not over"
  );
  assert!(
    doc.dom.advance_animations(19.9).needs_next_frame,
    "still inside its duration, measured from the first frame"
  );
  assert!(
    !doc.dom.advance_animations(20.1).needs_next_frame,
    "and it ends one whole duration after that frame"
  );
}

const DELAYED: &str = "
    @keyframes slide {
        from { transform: translateX(0px); }
        to { transform: translateX(100px); }
    }
    .mover { animation: slide 10s linear 5s; width: 20px; height: 20px; }
    .wide { width: 90px; }
";

#[test]
fn a_delayed_animation_is_anchored_once_and_waits_from_there() {
  let (mut doc, mover) = animated(DELAYED, "view.mover");

  doc.dom.advance_animations(10.0);
  doc.dom.advance_animations(11.0);
  doc.dom.advance_animations(14.9);
  assert_eq!(
    doc.value(mover, "transform"),
    "none",
    "inside its delay the animation contributes nothing"
  );

  doc.dom.advance_animations(15.0);
  assert_eq!(
    doc.value(mover, "transform"),
    "translateX(0px)",
    "it starts one delay after the frame that anchored it"
  );
  doc.dom.advance_animations(20.0);
  assert_eq!(
    doc.value(mover, "transform"),
    "translateX(50px)",
    "and runs its whole duration from there"
  );
}

#[test]
fn a_negative_delay_keeps_its_head_start_at_the_first_tick() {
  let (mut doc, mover) = animated(
    "
        @keyframes slide {
            from { transform: translateX(0px); }
            to { transform: translateX(100px); }
        }
        .mover { animation: slide 10s linear -2s; width: 20px; height: 20px; }
        ",
    "view.mover",
  );

  doc.dom.advance_animations(10.0);
  assert_eq!(
    doc.value(mover, "transform"),
    "translateX(20px)",
    "the first frame finds the animation two of its ten seconds in"
  );
  assert!(
    doc.dom.advance_animations(17.9).needs_next_frame,
    "the head start comes off its end, not its start"
  );
  assert!(!doc.dom.advance_animations(18.1).needs_next_frame);
}

#[test]
fn a_restyle_while_a_delayed_animation_waits_does_not_postpone_it() {
  let (mut doc, mover) = animated(DELAYED, "view.mover");

  doc.dom.advance_animations(10.0);
  doc.add_class(mover, "wide");
  doc.flush();
  doc.dom.advance_animations(11.0);
  doc.remove_class(mover, "wide");
  doc.flush();

  doc.dom.advance_animations(15.0);
  assert_eq!(
    doc.value(mover, "transform"),
    "translateX(0px)",
    "the restyles kept the animation's delay running rather than restarting it"
  );
}

#[test]
fn a_transition_created_while_the_timeline_was_idle_starts_at_the_first_tick() {
  let (mut doc, fader) = animated(
    "
        .fader { width: 20px; height: 20px; opacity: 1; transition: opacity 10s linear; }
        .dim { opacity: 0; }
        ",
    "view.fader",
  );
  doc.add_class(fader, "dim");
  doc.flush();
  assert!(
    doc.dom.has_active_animations(),
    "the class change started a transition"
  );

  let tick = doc.dom.advance_animations(10.0);
  assert!(tick.needs_next_frame, "a 10s transition has not run out");
  assert_eq!(
    doc.value(fader, "opacity"),
    "1",
    "the first frame after the transition was created is its start"
  );

  doc.dom.advance_animations(15.0);
  assert_eq!(
    doc.value(fader, "opacity"),
    "0.5",
    "and five seconds later it is halfway"
  );
  assert!(
    !doc.dom.advance_animations(20.1).needs_next_frame,
    "ending one whole duration after that frame"
  );
}

const TRANSITION_ALL: &str = "
    .card { width: 100px; height: 20px; opacity: 1; background-color: rgb(0, 0, 0);
            flex-direction: row; transition: all 1s linear; }
    .card.on { width: 200px; opacity: 0; background-color: rgb(200, 0, 0);
               flex-direction: column; }
    ";

fn taken_events(doc: &mut Doc, node: crate::tree::document::NodeId) -> Vec<(&'static str, String)> {
  let mut events: Vec<_> = doc
    .dom
    .take_animation_events()
    .into_iter()
    .map(|event| {
      assert_eq!(event.node, node);
      (event.kind.event_type(), event.name.to_string())
    })
    .collect();
  events.sort();
  events
}

fn values<const N: usize>(
  doc: &Doc,
  node: crate::tree::document::NodeId,
  names: [&str; N],
) -> [String; N] {
  names.map(|name| doc.value(node, name))
}

#[test]
fn transition_all_transitions_each_changed_animatable_property_and_no_other() {
  let (mut doc, card) = animated(TRANSITION_ALL, "view.card");
  doc.dom.start_animation_event_reporting();
  doc.add_class(card, "on");
  doc.flush();
  doc.dom.advance_animations(0.0);
  let changed = ["background-color", "opacity", "width"];
  let each = |kinds: &[&'static str]| -> Vec<(&'static str, String)> {
    kinds
      .iter()
      .flat_map(|kind| changed.map(|name| (*kind, name.to_owned())))
      .collect()
  };
  assert_eq!(
    taken_events(&mut doc, card),
    each(&["transitionrun", "transitionstart"])
  );

  doc.dom.advance_animations(0.5);
  let read = [
    "width",
    "opacity",
    "background-color",
    "height",
    "flex-direction",
  ];
  assert_eq!(
    values(&doc, card, read),
    ["150px", "0.5", "rgb(100, 0, 0)", "20px", "column"]
  );

  let tick = doc.dom.advance_animations(1.1);
  assert!(!tick.needs_next_frame);
  doc.flush();
  assert_eq!(taken_events(&mut doc, card), each(&["transitionend"]));
  assert_eq!(
    values(&doc, card, read),
    ["200px", "0", "rgb(200, 0, 0)", "20px", "column"]
  );
}

#[test]
fn the_last_item_naming_a_property_times_it_beside_transition_all() {
  for (transition, half_a_second_in) in [
    ("all 1s linear, width 2s linear", ["125px", "0.5"]),
    ("width 2s linear, all 1s linear", ["150px", "0.5"]),
    ("all 1s linear, width 0s", ["200px", "0.5"]),
  ] {
    let (mut doc, card) = animated(TRANSITION_ALL, "view.card");
    doc.set_inline(card, &format!("transition: {transition}"));
    doc.flush();
    doc.add_class(card, "on");
    doc.flush();
    doc.dom.advance_animations(0.0);
    doc.dom.advance_animations(0.5);
    assert_eq!(
      values(&doc, card, ["width", "opacity"]),
      half_a_second_in,
      "`{transition}`"
    );
  }
}

#[test]
fn a_transform_animation_never_relayouts() {
  let (mut doc, mover) = animated(SLIDE, "view.mover");
  doc.dom.advance_animations(0.0);
  doc.flush();
  let before = box_of(&doc, mover);

  for sample in [2.5, 5.0, 7.5] {
    let tick = doc.dom.advance_animations(sample);
    assert!(
      !tick.relayout,
      "a `transform` animation carries no relayout damage (t={sample})"
    );
    assert!(tick.restyled > 0, "but it does re-cascade (t={sample})");
  }

  doc.flush();
  let after = box_of(&doc, mover);
  assert_eq!(before, after, "and it never moves the box");
}

#[test]
fn a_width_animation_does_relayout() {
  let (mut doc, _) = animated(
    "
        @keyframes grow { from { width: 20px; } to { width: 120px; } }
        .mover { animation: grow 10s linear; height: 20px; }
        ",
    "view.mover",
  );
  doc.dom.advance_animations(0.0);
  let tick = doc.dom.advance_animations(5.0);
  assert!(
    tick.relayout,
    "an animation of a geometry property has to reach layout"
  );
}

#[test]
fn a_finished_animation_stops_asking_for_frames() {
  let (mut doc, _) = animated(SLIDE, "view.mover");
  doc.dom.advance_animations(0.0);
  assert!(doc.dom.advance_animations(5.0).needs_next_frame);

  let tick = doc.dom.advance_animations(10.5);
  assert!(
    !tick.needs_next_frame,
    "past its only iteration the animation is finished"
  );
  assert!(
    !doc.dom.has_active_animations(),
    "and the document parks until something else animates"
  );
}

#[test]
fn an_element_with_no_animation_costs_one_bool() {
  let mut doc = Doc::with_css(".plain { width: 10px; }");
  let root = doc.root;
  doc.el(root, "view.plain");
  doc.flush();

  assert!(!doc.dom.has_active_animations());
  assert_eq!(
    doc.dom.advance_animations(1.0),
    crate::style::animation::AnimationTick::default()
  );
}

#[test]
fn an_infinite_animation_keeps_iterating() {
  let (mut doc, spinner) = animated(
    "
        @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        .spinner { animation: spin 1s linear infinite; width: 20px; height: 20px; }
        ",
    "view.spinner",
  );
  doc.dom.advance_animations(0.0);
  let first = doc.value(spinner, "transform");
  doc.dom.advance_animations(3.5);
  let later = doc.value(spinner, "transform");

  assert_ne!(first, later, "an infinite animation is still moving");
  assert!(
    doc.dom.advance_animations(9.0).needs_next_frame,
    "and never stops asking for frames"
  );
}

fn animation_block(
  doc: &Doc,
  id: crate::tree::document::NodeId,
) -> Arc<Locked<PropertyDeclarationBlock>> {
  let style = doc.style(id);
  let node = style
    .rules()
    .self_and_ancestors()
    .find(|node| node.cascade_level().origin() == CascadeOrigin::Animations)
    .expect("a running animation has a rule node");
  node
    .style_source()
    .expect("an animation rule node has a declaration block")
    .get()
    .clone()
}

#[test]
fn animation_ticks_free_the_rule_nodes_they_replace() {
  const SPINNERS: usize = 100;
  const TICKS: u32 = 20;
  let mut doc = Doc::with_css(
    "@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
         .spinner { animation: spin 1s linear infinite; width: 20px; height: 20px; }",
  );
  let root = doc.root;
  let spinners: Vec<_> = (0..SPINNERS)
    .map(|_| doc.el(root, "view.spinner"))
    .collect();
  doc.flush();

  let mut ticks = Vec::new();
  for tick in 0..TICKS {
    doc.dom.advance_animations(f64::from(tick) / 100.0);
    let blocks: Vec<_> = spinners
      .iter()
      .map(|&id| animation_block(&doc, id))
      .collect();
    ticks.push(blocks);
  }

  let (early, late) = ticks.split_at(ticks.len() / 2);
  let current = late.last().expect("the last tick");
  assert!(
    current.iter().all(|block| !block.is_unique()),
    "the current styles keep their rule nodes"
  );
  let held = early
    .iter()
    .flatten()
    .filter(|block| !block.is_unique())
    .count();
  assert_eq!(
    held,
    0,
    "the rule tree frees the nodes of the first {} ticks",
    early.len()
  );
}

#[test]
fn a_stalled_alternating_animation_lands_on_its_current_iteration() {
  let (mut doc, fader) = animated(
    "
        @keyframes fade { from { opacity: 1; } to { opacity: 0; } }
        .fader { animation: fade 1s linear infinite alternate; width: 20px; height: 20px; }
        ",
    "view.fader",
  );
  doc.dom.advance_animations(0.0);
  doc.dom.advance_animations(3.25);
  assert_eq!(doc.value(fader, "opacity"), "0.25");
  doc.dom.advance_animations(7.75);
  assert_eq!(doc.value(fader, "opacity"), "0.75");
}

#[test]
fn animation_time_never_runs_backwards() {
  let (mut doc, mover) = animated(SLIDE, "view.mover");
  doc.dom.advance_animations(0.0);
  doc.dom.advance_animations(5.0);
  let forward = doc.value(mover, "transform");
  assert_eq!(forward, "translateX(50px)", "halfway through");
  doc.dom.advance_animations(1.0);
  assert_eq!(
    doc.value(mover, "transform"),
    forward,
    "a sample behind the timeline is clamped, not rewound"
  );
}

#[test]
fn a_removed_element_leaves_no_animation_behind() {
  let (mut doc, mover) = animated(SLIDE, "view.mover");
  doc.dom.advance_animations(1.0);
  assert!(doc.dom.has_active_animations());

  doc.dom.remove_element(mover);
  doc.flush();
  assert!(
    !doc.dom.has_active_animations(),
    "a freed arena slot must not hand its animations to whatever reuses it"
  );
}

fn assert_slides_from_its_start(doc: &mut Doc, mover: crate::tree::document::NodeId, now: f64) {
  assert!(
    doc.dom.has_active_animations(),
    "the flush after the insertion creates the animation again"
  );
  doc.dom.advance_animations(now);
  assert_eq!(
    doc.value(mover, "transform"),
    "translateX(0px)",
    "the first tick after the insertion is the `from` keyframe"
  );
  doc.dom.advance_animations(now + 5.0);
  assert_eq!(
    doc.value(mover, "transform"),
    "translateX(50px)",
    "and five seconds later the animation is halfway"
  );
  assert!(
    !doc.dom.advance_animations(now + 10.1).needs_next_frame,
    "ending one whole duration after that first tick"
  );
}

#[test]
fn an_animation_starts_again_when_its_removed_element_is_inserted() {
  let (mut doc, mover) = animated(SLIDE, "view.mover");
  let root = doc.root;
  doc.dom.advance_animations(0.0);
  doc.dom.advance_animations(5.0);
  assert_eq!(doc.value(mover, "transform"), "translateX(50px)");

  doc.dom.remove_element(mover);
  doc.flush();
  doc.dom.append_child(root, mover);
  doc.flush();
  assert_slides_from_its_start(&mut doc, mover, 6.0);
}

#[test]
fn an_animation_starts_again_after_a_removal_and_insertion_with_no_flush_between() {
  let (mut doc, mover) = animated(SLIDE, "view.mover");
  let root = doc.root;
  doc.dom.advance_animations(0.0);
  doc.dom.advance_animations(5.0);
  assert_eq!(doc.value(mover, "transform"), "translateX(50px)");

  doc.dom.remove_element(mover);
  doc.dom.append_child(root, mover);
  doc.flush();
  assert_slides_from_its_start(&mut doc, mover, 6.0);
}

#[test]
fn an_animation_starts_again_when_its_attached_element_moves_before_a_sibling() {
  let mut doc = Doc::with_css(SLIDE);
  let root = doc.root;
  let sibling = doc.el(root, "view");
  let mover = doc.el(root, "view.mover");
  doc.flush();
  doc.dom.advance_animations(0.0);
  doc.dom.advance_animations(5.0);
  assert_eq!(doc.value(mover, "transform"), "translateX(50px)");

  doc.dom.insert_before(root, mover, Some(sibling));
  doc.flush();
  assert_slides_from_its_start(&mut doc, mover, 6.0);
}

#[test]
fn an_animation_starts_again_when_its_attached_element_moves_to_another_parent() {
  let mut doc = Doc::with_css(SLIDE);
  let root = doc.root;
  let other = doc.el(root, "view");
  let mover = doc.el(root, "view.mover");
  doc.flush();
  doc.dom.advance_animations(0.0);
  doc.dom.advance_animations(5.0);
  assert_eq!(doc.value(mover, "transform"), "translateX(50px)");

  doc.dom.insert_before(other, mover, None);
  doc.flush();
  assert_slides_from_its_start(&mut doc, mover, 6.0);
}

#[test]
fn an_animation_of_a_descendant_starts_again_when_its_ancestor_is_inserted() {
  let mut doc = Doc::with_css(SLIDE);
  let root = doc.root;
  let ancestor = doc.el(root, "view");
  let mover = doc.el(ancestor, "view.mover");
  doc.flush();
  doc.dom.advance_animations(0.0);
  doc.dom.advance_animations(5.0);
  assert_eq!(doc.value(mover, "transform"), "translateX(50px)");

  doc.dom.remove_element(ancestor);
  doc.flush();
  doc.dom.append_child(root, ancestor);
  doc.flush();
  assert_slides_from_its_start(&mut doc, mover, 6.0);
}

#[test]
fn an_animation_that_holds_its_fill_value_starts_again_after_a_re_insertion() {
  let (mut doc, mover) = animated(
    &format!("{SLIDE} .held {{ animation-fill-mode: forwards; }}"),
    "view.mover.held",
  );
  let root = doc.root;
  doc.dom.advance_animations(0.0);
  doc.dom.advance_animations(11.0);
  assert!(!doc.dom.has_active_animations());
  assert_eq!(doc.value(mover, "transform"), "translateX(100px)");

  doc.dom.remove_element(mover);
  doc.flush();
  doc.dom.append_child(root, mover);
  doc.flush();
  assert_slides_from_its_start(&mut doc, mover, 12.0);
  assert_eq!(
    doc.value(mover, "transform"),
    "translateX(100px)",
    "and the second run holds its last keyframe too"
  );
}

#[test]
fn an_animation_in_a_moved_shadow_tree_starts_again() {
  let mut doc = Doc::new();
  let root = doc.root;
  let other = doc.el(root, "view");
  let wrapper = doc.el(root, "view");
  let host = doc.el(wrapper, "view");
  let shadow = doc.dom.attach_shadow(host);
  doc.dom.add_shadow_stylesheet(shadow, SLIDE);
  let mover = doc.el(shadow, "view.mover");
  doc.flush();
  doc.dom.advance_animations(0.0);
  doc.dom.advance_animations(5.0);
  assert_eq!(doc.value(mover, "transform"), "translateX(50px)");

  doc.dom.append_child(other, wrapper);
  doc.flush();
  assert_slides_from_its_start(&mut doc, mover, 6.0);
}

#[test]
fn an_animation_moved_under_a_hidden_parent_starts_again_when_the_parent_is_shown() {
  let mut doc = Doc::with_css(&format!(
    "{SLIDE} page, view {{ display: flex; }} .hidden {{ display: none; }}"
  ));
  let root = doc.root;
  let parent = doc.el(root, "view.hidden");
  let wrapper = doc.el(root, "view");
  let mover = doc.el(wrapper, "view.mover");
  doc.flush();
  doc.dom.advance_animations(0.0);
  doc.dom.advance_animations(5.0);
  assert_eq!(doc.value(mover, "transform"), "translateX(50px)");

  doc.dom.append_child(parent, wrapper);
  doc.flush();
  assert!(
    !doc.dom.has_active_animations(),
    "an element under `display: none` has no animation"
  );

  doc.remove_class(parent, "hidden");
  doc.flush();
  assert_eq!(
    box_of(&doc, mover).1,
    crate::layout_engine::geometry::Size::new(20.0, 20.0)
  );
  assert_slides_from_its_start(&mut doc, mover, 6.0);
}

const ROCKING: &str = "
    @keyframes rock { from { transform: rotate(0deg); } to { transform: rotate(90deg); } }
    page, view { display: flex; align-items: flex-start; }
    .parent { animation: rock 10s linear; }
";

#[test]
fn a_tick_between_a_move_and_the_flush_lays_out_what_changed() {
  let mut doc = Doc::with_css(&format!(
    "{ROCKING} .child {{ width: 10px; height: 20px; }} .wide {{ width: 90px; }}"
  ));
  let root = doc.root;
  let parent = doc.el(root, "view.parent");
  let moved = doc.el(parent, "view");
  let wrap = doc.el(moved, "view");
  let child = doc.el(wrap, "view.child");
  doc.flush();
  doc.dom.advance_animations(0.0);

  doc.dom.append_child(parent, moved);
  doc.add_class(child, "wide");
  doc.dom.advance_animations(5.0);
  doc.flush();
  assert_eq!(
    box_of(&doc, child).1,
    crate::layout_engine::geometry::Size::new(90.0, 20.0)
  );
  assert_eq!(
    box_of(&doc, wrap).1,
    crate::layout_engine::geometry::Size::new(90.0, 20.0)
  );
}

#[test]
fn a_tick_between_a_move_and_the_flush_keeps_a_named_scroll_timeline() {
  let mut doc = Doc::with_css(&format!(
    "{ROCKING}
         @keyframes fade {{ from {{ opacity: 0; }} to {{ opacity: 1; }} }}
         .scroller {{ overflow: scroll; width: 100px; height: 100px; scroll-timeline: --track; }}
         .filler {{ flex-shrink: 0; width: 100px; height: 1100px; }}
         .driven {{ animation: fade linear both; animation-timeline: --track; }}"
  ));
  let root = doc.root;
  let parent = doc.el(root, "view.parent");
  let scroller = doc.el(parent, "view.scroller");
  doc.el(scroller, "view.filler");
  let driven = doc.el(root, "view.driven");
  doc.flush();
  doc.dom.advance_animations(0.0);
  scroll(&mut doc, scroller, 250.0);
  assert_eq!(doc.value(driven, "opacity"), "0.25");

  doc.dom.append_child(parent, scroller);
  doc.dom.advance_animations(5.0);
  doc.flush();
  scroll(&mut doc, scroller, 500.0);
  assert_eq!(doc.value(driven, "opacity"), "0.5");
}

const FADER: &str = "
    .fader { width: 20px; height: 20px; opacity: 1; transition: opacity 10s linear; }
    .dim { opacity: 0; }
";

fn assert_holds_its_end_value(doc: &mut Doc, fader: crate::tree::document::NodeId, now: f64) {
  assert_eq!(
    doc.value(fader, "opacity"),
    "0",
    "the flush after the insertion gives the element its end value"
  );
  assert!(
    !doc.dom.has_active_animations(),
    "an insertion starts no transition"
  );
  assert_eq!(
    doc.dom.advance_animations(now),
    crate::style::animation::AnimationTick::default(),
    "so a later tick has nothing to sample"
  );
  assert_eq!(doc.value(fader, "opacity"), "0");
}

#[test]
fn a_running_transition_is_cancelled_by_a_removal_and_stays_cancelled_after_an_insertion() {
  let (mut doc, fader) = animated(FADER, "view.fader");
  let root = doc.root;
  doc.add_class(fader, "dim");
  doc.flush();
  doc.dom.advance_animations(0.0);
  doc.dom.advance_animations(5.0);
  assert_eq!(doc.value(fader, "opacity"), "0.5");

  doc.dom.remove_element(fader);
  doc.flush();
  doc.dom.append_child(root, fader);
  doc.flush();
  assert_holds_its_end_value(&mut doc, fader, 6.0);
}

#[test]
fn a_class_added_while_an_element_is_detached_starts_no_transition_at_its_insertion() {
  let (mut doc, fader) = animated(FADER, "view.fader");
  let root = doc.root;

  doc.dom.remove_element(fader);
  doc.flush();
  doc.add_class(fader, "dim");
  doc.dom.append_child(root, fader);
  doc.flush();
  assert_holds_its_end_value(&mut doc, fader, 1.0);
}

#[test]
fn an_inline_style_set_while_an_element_is_detached_starts_no_transition_at_its_insertion() {
  let (mut doc, fader) = animated(FADER, "view.fader");
  let root = doc.root;

  doc.dom.remove_element(fader);
  doc.flush();
  doc.set_inline(fader, "opacity: 0");
  doc.dom.append_child(root, fader);
  doc.flush();
  assert_holds_its_end_value(&mut doc, fader, 1.0);
}

#[test]
fn an_animated_element_still_answers_normal_restyles() {
  let (mut doc, mover) = animated(
    "
        @keyframes fade { from { opacity: 1; } to { opacity: 0; } }
        .mover { animation: fade 10s linear; width: 20px; height: 20px; }
        .wide { width: 90px; }
        ",
    "view.mover",
  );
  doc.dom.advance_animations(5.0);
  doc.add_class(mover, "wide");
  doc.flush();

  assert_eq!(
    doc.value(mover, "width"),
    "90px",
    "an animation tick must not consume the dirty bits a real restyle needs"
  );
  assert!(
    doc.dom.has_active_animations(),
    "and the restyle must not lose the running animation"
  );
}

const NESTED: &str = "
    @keyframes fade { from { opacity: 1; } to { opacity: 0; } }
    @keyframes tint { from { color: rgb(0, 0, 0); } to { color: rgb(200, 0, 0); } }
    @keyframes slide {
        from { transform: translateX(0px); }
        to { transform: translateX(100px); }
    }
    view { width: 20px; height: 20px; }
    .fader { animation: fade 1s linear; }
    .tinter { animation: tint 1s linear; }
    .mover { animation: slide 8s linear; }
    .wide { width: 90px; }
";

fn mover_below_an_ended_animation(
  ancestor: &str,
  plain_between: bool,
) -> (
  Doc,
  crate::tree::document::NodeId,
  crate::tree::document::NodeId,
) {
  let mut doc = Doc::with_css(NESTED);
  let root = doc.root;
  let outer = doc.el(root, ancestor);
  let parent = if plain_between {
    doc.el(outer, "view")
  } else {
    outer
  };
  let inner = doc.el(parent, "view");
  doc.flush();
  doc.dom.advance_animations(0.0);
  doc.dom.advance_animations(0.5);

  doc.add_class(inner, "mover");
  doc.flush();
  doc.dom.advance_animations(1.0);
  assert!(
    doc.dom.has_active_animations(),
    "the ancestor's animation ended and the inner one runs"
  );
  (doc, parent, inner)
}

#[test]
fn an_animation_below_an_ended_animation_keeps_advancing() {
  for (ancestor, plain_between) in [("view.fader", false), ("view.tinter", true)] {
    let (mut doc, _, inner) = mover_below_an_ended_animation(ancestor, plain_between);
    assert_eq!(doc.value(inner, "transform"), "translateX(0px)");
    for (now, expected) in [
      (3.0, "translateX(25px)"),
      (5.0, "translateX(50px)"),
      (7.0, "translateX(75px)"),
    ] {
      let tick = doc.dom.advance_animations(now);
      assert_eq!(
        doc.value(inner, "transform"),
        expected,
        "below {ancestor} at {now}s, with no flush between the ticks"
      );
      assert_eq!(tick.restyled, 1, "one element moved at {now}s");
    }
  }
}

#[test]
fn a_flush_after_nested_animation_ticks_finds_no_animation_hint() {
  let (mut doc, parent, inner) = mover_below_an_ended_animation("view.fader", false);
  doc.dom.advance_animations(3.0);
  doc.dom.advance_animations(5.0);

  doc.dom.remove_element(inner);
  doc.dom.append_child(parent, inner);
  doc.add_class(inner, "wide");
  doc.flush();
  assert_eq!(
    doc.value(inner, "width"),
    "90px",
    "the re-inserted element takes an ordinary restyle"
  );
}

#[test]
fn fill_mode_forwards_holds_its_value_across_a_later_restyle() {
  let (mut doc, mover) = animated(
    "
        @keyframes fade { from { opacity: 1; } to { opacity: 0.25; } }
        .mover { animation: fade 10s linear forwards; width: 20px; height: 20px; }
        .wide { width: 90px; }
        ",
    "view.mover",
  );
  doc.dom.advance_animations(0.0);
  doc.dom.advance_animations(11.0);
  assert_eq!(
    doc.value(mover, "opacity"),
    "0.25",
    "`forwards` holds the last keyframe after the animation ends"
  );

  doc.add_class(mover, "wide");
  doc.flush();
  assert_eq!(
    doc.value(mover, "opacity"),
    "0.25",
    "and an unrelated restyle must not drop the held value"
  );
}

#[test]
fn replacing_the_animation_releases_a_held_fill_value() {
  let (mut doc, mover) = animated(
    "
        @keyframes fade { from { opacity: 1; } to { opacity: 0.25; } }
        .mover { animation: fade 10s linear forwards; width: 20px; height: 20px; }
        .still { animation: none; }
        ",
    "view.mover",
  );
  doc.dom.advance_animations(0.0);
  doc.dom.advance_animations(11.0);
  assert_eq!(doc.value(mover, "opacity"), "0.25");

  doc.add_class(mover, "still");
  doc.flush();
  assert_eq!(
    doc.value(mover, "opacity"),
    "1",
    "an animation the new style no longer names is cancelled, and a \
         cancelled animation stops filling"
  );
  assert!(
    !doc.dom.has_active_animations(),
    "and nothing is left to tick"
  );
}

#[test]
fn a_held_fill_value_costs_no_frames() {
  let (mut doc, _) = animated(
    "
        @keyframes fade { from { opacity: 1; } to { opacity: 0.25; } }
        .mover { animation: fade 10s linear forwards; width: 20px; height: 20px; }
        ",
    "view.mover",
  );
  doc.dom.advance_animations(0.0);
  let tick = doc.dom.advance_animations(11.0);
  assert!(
    !tick.needs_next_frame,
    "holding a value is not the same as still animating"
  );
  assert_eq!(
    doc.dom.advance_animations(12.0),
    crate::style::animation::AnimationTick::default(),
    "and later frames do no work at all"
  );
}

#[test]
fn cancelling_a_running_animation_restores_the_un_animated_style() {
  let (mut doc, mover) = animated(
    "
        @keyframes fade { from { opacity: 1; } to { opacity: 0.2; } }
        .mover { animation: fade 10s linear; width: 20px; height: 20px; }
        .still { animation: none; }
        ",
    "view.mover",
  );
  doc.dom.advance_animations(0.0);
  doc.dom.advance_animations(5.0);
  assert_eq!(doc.value(mover, "opacity"), "0.6", "halfway through");

  doc.add_class(mover, "still");
  doc.flush();
  assert_eq!(
    doc.value(mover, "opacity"),
    "1",
    "a cancelled animation stops contributing to the cascade at once, not \
         at whatever restyle happens next"
  );
  assert!(!doc.dom.has_active_animations());
}

#[test]
fn a_viewport_change_survives_an_animation_tick_before_the_next_flush() {
  let (mut doc, mover) = animated(
    "
        @keyframes slide {
            from { transform: translateX(0px); }
            to { transform: translateX(100px); }
        }
        page { font-size: 5vw; }
        .mover { animation: slide 10s linear; width: 20px; height: 20px; }
        ",
    "view.mover",
  );
  let root = doc.root;
  doc.flush();
  assert_eq!(
    doc.value(root, "font-size"),
    "40px",
    "5vw of the initial 800px viewport"
  );

  doc.dom.advance_animations(0.0);
  doc.dom.set_viewport(400.0, 600.0);
  doc.dom.advance_animations(5.0);
  doc.flush();

  assert_eq!(
    doc.value(root, "font-size"),
    "20px",
    "the document element's own 5vw must follow the new viewport even \
         though an animation ticked between the resize and the flush"
  );
  assert_eq!(
    doc.value(mover, "transform"),
    "translateX(50px)",
    "and the animation itself still advanced"
  );
}

const SKIPPING: &str = "
    @keyframes slide {
        from { transform: translateX(0px); }
        to { transform: translateX(100px); }
    }
    page { display: flex; width: 200px; height: 200px; align-items: flex-start; }
    .box { width: 100px; height: 100px; }
    .box.skipping { content-visibility: hidden; }
    .mover { width: 20px; height: 20px; }
    .mover.animating { animation: slide 10s linear both; }
";

struct Skipping {
  doc: Doc,
  boxed: crate::tree::document::NodeId,
  mover: crate::tree::document::NodeId,
}

impl Skipping {
  fn new(skipping: bool, animating: bool) -> Self {
    let mut doc = Doc::with_css(SKIPPING);
    let root = doc.root;
    let boxed = doc.el(
      root,
      if skipping {
        "view.box.skipping"
      } else {
        "view.box"
      },
    );
    let mover = doc.el(
      boxed,
      if animating {
        "view.mover.animating"
      } else {
        "view.mover"
      },
    );
    Self { doc, boxed, mover }
  }

  fn update(&mut self) {
    self.doc.dom.layout_with_relevance();
  }

  fn tick(&mut self, now: f64) {
    self.doc.dom.advance_animations(now);
  }

  fn transform(&self) -> String {
    self.doc.value(self.mover, "transform")
  }

  fn animating(&self) -> bool {
    self.doc.dom.has_active_animations()
  }

  fn skip(&mut self, skipping: bool) {
    let boxed = self.boxed;
    if skipping {
      self.doc.add_class(boxed, "skipping");
    } else {
      self.doc.remove_class(boxed, "skipping");
    }
  }
}

#[test]
fn an_animation_under_content_visibility_hidden_neither_advances_nor_owes_frames() {
  let mut skipped = Skipping::new(true, true);
  skipped.update();
  assert!(
    !skipped.animating(),
    "the document's only animation is skipped, so nothing owes a frame"
  );

  skipped.tick(0.0);
  skipped.tick(5.0);
  skipped.tick(9.0);
  assert_eq!(
    skipped.transform(),
    "translateX(0px)",
    "nine seconds of timeline moved past a frozen animation"
  );
  assert!(
    !skipped.animating(),
    "and ticking it did not wake the timeline up"
  );

  let mut shown = Skipping::new(false, true);
  shown.update();
  assert!(shown.animating(), "the control animates");
  shown.tick(0.0);
  shown.tick(5.0);
  assert_eq!(
    shown.transform(),
    "translateX(50px)",
    "half a duration in, at the same five seconds the skipped one ignored"
  );
}

#[test]
fn a_revealed_subtree_resumes_its_animation_where_it_was_frozen() {
  let mut page = Skipping::new(false, true);
  page.update();
  page.tick(0.0);
  page.tick(3.0);
  assert_eq!(
    page.transform(),
    "translateX(30px)",
    "three of its ten seconds"
  );

  page.skip(true);
  page.update();
  assert!(
    !page.animating(),
    "the box started skipping its contents in this very commit"
  );
  page.tick(8.0);
  page.tick(100.0);
  assert_eq!(
    page.transform(),
    "translateX(30px)",
    "ninety-seven seconds of timeline went by without it"
  );

  page.skip(false);
  page.update();
  assert!(
    page.animating(),
    "and the reveal starts it again in the commit that revealed it"
  );

  page.tick(101.0);
  assert_eq!(
    page.transform(),
    "translateX(30px)",
    "the first tick after a reveal is the point it resumes from, not a \
         ninety-seven-second jump"
  );
  page.tick(105.0);
  assert_eq!(
    page.transform(),
    "translateX(70px)",
    "four seconds on from the three it had when it froze"
  );
}

#[test]
fn an_animation_started_inside_a_skipped_subtree_is_frozen_at_its_start() {
  let mut page = Skipping::new(true, false);
  page.update();
  page.tick(0.0);
  page.tick(5.0);
  assert!(!page.animating(), "nothing animates yet");

  let mover = page.mover;
  page.doc.add_class(mover, "animating");
  page.update();
  assert!(
    !page.animating(),
    "created and immediately frozen, owing no frames"
  );
  page.tick(20.0);
  assert_eq!(page.transform(), "translateX(0px)");

  page.skip(false);
  page.update();
  assert!(page.animating());
  page.tick(21.0);
  assert_eq!(
    page.transform(),
    "translateX(0px)",
    "the reveal plays it from zero, not from the fifteen seconds it spent \
         frozen"
  );
  page.tick(26.0);
  assert_eq!(
    page.transform(),
    "translateX(50px)",
    "and half a duration on from there it is halfway"
  );
}

#[test]
fn the_element_that_skips_its_contents_keeps_its_own_animation() {
  let mut doc = Doc::with_css(
    "@keyframes slide {
             from { transform: translateX(0px); }
             to { transform: translateX(100px); }
         }
         page { display: flex; width: 200px; height: 200px; align-items: flex-start; }
         .box { width: 100px; height: 100px; content-visibility: hidden;
                animation: slide 10s linear both; }",
  );
  let root = doc.root;
  let boxed = doc.el(root, "view.box");
  doc.el(boxed, "view.child");

  doc.dom.layout_with_relevance();
  assert!(
    doc.dom.has_active_animations(),
    "the spec skips an element's *contents* — its flat tree descendants — \
         not the element"
  );
  doc.dom.advance_animations(0.0);
  doc.dom.advance_animations(4.0);
  assert_eq!(
    doc.value(boxed, "transform"),
    "translateX(40px)",
    "the skipping box's own animation runs as normal"
  );
  assert!(
    doc.dom.has_active_animations(),
    "and keeps asking for frames"
  );
}

#[test]
fn an_animation_in_a_scrolled_away_auto_row_freezes_and_resumes() {
  const ROWS: usize = 20;

  let mut doc = Doc::with_device(device(200.0, 100.0));
  doc.add_css(
    "@keyframes slide {
             from { transform: translateX(0px); }
             to { transform: translateX(100px); }
         }
         page { display: flex; width: 200px; height: 100px; align-items: flex-start; }
         .scroller { display: flex; flex-direction: column; overflow: hidden;
                     width: 200px; height: 100px; align-items: flex-start; }
         .row { display: flex; width: 200px; height: 20px; flex-shrink: 0;
                content-visibility: auto; contain-intrinsic-size: 200px 20px; }
         .mover { width: 20px; height: 20px; animation: slide 10s linear both; }",
  );
  let root = doc.root;
  let scroller = doc.el(root, "view.scroller");
  let rows: Vec<crate::tree::document::NodeId> =
    (0..ROWS).map(|_| doc.el(scroller, "view.row")).collect();
  let mover = doc.el(rows[0], "view.mover");

  doc.dom.layout_with_relevance();
  assert!(
    doc.dom.has_active_animations(),
    "row 0 is on screen, so the rendering update found it relevant"
  );
  doc.dom.advance_animations(0.0);
  doc.dom.advance_animations(2.0);
  assert_eq!(doc.value(mover, "transform"), "translateX(20px)");

  doc.dom.scroll_to(scroller, Vector2D::new(0.0, 300.0));
  doc.dom.layout_with_relevance();
  assert!(
    !doc.dom.has_active_animations(),
    "the row stopped being relevant, so its contents' animation froze"
  );
  doc.dom.advance_animations(8.0);
  doc.dom.advance_animations(40.0);
  assert_eq!(
    doc.value(mover, "transform"),
    "translateX(20px)",
    "thirty-eight seconds off screen move it nowhere"
  );

  doc.dom.scroll_to(scroller, Vector2D::new(0.0, 0.0));
  doc.dom.layout_with_relevance();
  assert!(
    doc.dom.has_active_animations(),
    "scrolling back reveals the row in the same commit"
  );
  doc.dom.advance_animations(41.0);
  assert_eq!(doc.value(mover, "transform"), "translateX(20px)");
  doc.dom.advance_animations(44.0);
  assert_eq!(
    doc.value(mover, "transform"),
    "translateX(50px)",
    "three seconds on from the two it had when it froze"
  );
}

#[test]
fn a_reveal_by_a_scroll_resumes_an_animation() {
  let mut doc = Doc::with_device(device(200.0, 100.0));
  doc.add_css(
    "@keyframes slide {
             from { transform: translateX(0px); }
             to { transform: translateX(100px); }
         }
         page { display: flex; width: 200px; height: 100px; align-items: flex-start; }
         .scroller { display: flex; flex-direction: column; overflow: hidden;
                     width: 200px; height: 100px; align-items: flex-start; }
         .row { display: flex; width: 200px; height: 20px; flex-shrink: 0;
                content-visibility: auto; contain-intrinsic-size: 200px 20px; }
         .mover { width: 20px; height: 20px; animation: slide 10s linear both; }",
  );
  let root = doc.root;
  let scroller = doc.el(root, "view.scroller");
  let rows: Vec<crate::tree::document::NodeId> =
    (0..20).map(|_| doc.el(scroller, "view.row")).collect();
  doc.el(rows[0], "view.mover");

  doc.dom.layout_with_relevance();
  doc.dom.advance_animations(0.0);
  doc.dom.advance_animations(2.0);

  doc.dom.scroll_to(scroller, Vector2D::new(0.0, 300.0));
  doc.dom.layout_with_relevance();
  doc.dom.advance_animations(8.0);
  doc.dom.advance_animations(40.0);

  doc.dom.scroll_to(scroller, Vector2D::new(0.0, 0.0));
  doc.dom.layout_with_relevance();
  assert!(
    doc.dom.has_active_animations(),
    "the reveal resumes the slide"
  );
}

const SCROLL_DRIVEN: &str = "
    @keyframes fade { from { opacity: 0; } to { opacity: 1; } }
    @keyframes grow { from { width: 100px; } to { width: 300px; } }
    page { display: flex; width: 800px; height: 600px; align-items: flex-start; }
    .scroller { display: flex; flex-direction: column; align-items: flex-start;
                overflow: scroll; width: 200px; height: 200px; }
    .filler { flex-shrink: 0; width: 200px; height: 1180px; }
    .mover { flex-shrink: 0; width: 20px; height: 20px; }
    .driven { animation: fade linear both; animation-timeline: scroll(); }
    .paused { animation-play-state: paused; }
    .hidden { content-visibility: hidden; }
    .wrapper { display: flex; flex-shrink: 0; width: 200px; height: 20px; }";

fn scroll_driven(
  classes: &str,
) -> (
  Doc,
  crate::tree::document::NodeId,
  crate::tree::document::NodeId,
) {
  let mut doc = Doc::with_css(SCROLL_DRIVEN);
  let root = doc.root;
  let scroller = doc.el(root, "view.scroller");
  let mover = doc.el(scroller, &format!("view.mover{classes}"));
  doc.el(scroller, "view.filler");
  doc.flush();
  (doc, scroller, mover)
}

fn scroll(doc: &mut Doc, scroller: crate::tree::document::NodeId, y: f32) {
  doc.dom.scroll_to(scroller, Vector2D::new(0.0, y));
  doc.dom.advance_scroll_timelines(&[scroller]);
}

#[test]
fn a_scroll_driven_animation_follows_its_scroller() {
  let (mut doc, scroller, mover) = scroll_driven(".driven");
  assert_eq!(
    doc.value(mover, "opacity"),
    "0",
    "the first layout samples offset 0"
  );
  assert!(!doc.dom.has_active_animations(), "no clock frames");
  scroll(&mut doc, scroller, 250.0);
  assert_eq!(doc.value(mover, "opacity"), "0.25", "no flush needed");
  doc.flush();
  assert_eq!(doc.value(mover, "opacity"), "0.25");
  scroll(&mut doc, scroller, 1000.0);
  assert_eq!(doc.value(mover, "opacity"), "1");
  scroll(&mut doc, scroller, 100.0);
  assert_eq!(
    doc.value(mover, "opacity"),
    "0.1",
    "scrolling back un-finishes it"
  );
}

#[test]
fn a_scroll_driven_animation_starts_at_the_offset_it_finds() {
  let (mut doc, scroller, mover) = scroll_driven("");
  doc.dom.scroll_to(scroller, Vector2D::new(0.0, 500.0));
  doc.add_class(mover, "driven");
  doc.flush();
  assert_eq!(doc.value(mover, "opacity"), "0.5");
}

#[test]
fn a_paused_scroll_driven_animation_holds_and_resumes_aligned() {
  let (mut doc, scroller, mover) = scroll_driven("");
  doc.dom.scroll_to(scroller, Vector2D::new(0.0, 300.0));
  doc.add_class(mover, "driven");
  doc.add_class(mover, "paused");
  doc.flush();
  assert_eq!(doc.value(mover, "opacity"), "0.3", "created paused at 300");
  scroll(&mut doc, scroller, 600.0);
  doc.flush();
  assert_eq!(doc.value(mover, "opacity"), "0.3", "held while paused");
  doc.remove_class(mover, "paused");
  doc.flush();
  assert_eq!(
    doc.value(mover, "opacity"),
    "0.6",
    "resumed at the scroll position"
  );
  doc.add_class(mover, "paused");
  doc.flush();
  scroll(&mut doc, scroller, 900.0);
  assert_eq!(doc.value(mover, "opacity"), "0.6", "paused again");
}

#[test]
fn a_scroll_driven_animation_in_skipped_contents_holds() {
  let mut doc = Doc::with_css(SCROLL_DRIVEN);
  let root = doc.root;
  let scroller = doc.el(root, "view.scroller");
  let wrapper = doc.el(scroller, "view.wrapper");
  let mover = doc.el(wrapper, "view.mover.driven");
  doc.el(scroller, "view.filler");
  doc.flush();
  scroll(&mut doc, scroller, 200.0);
  assert_eq!(doc.value(mover, "opacity"), "0.2");
  doc.add_class(wrapper, "hidden");
  doc.flush();
  scroll(&mut doc, scroller, 700.0);
  doc.flush();
  assert_eq!(doc.value(mover, "opacity"), "0.2", "frozen while skipped");
  doc.remove_class(wrapper, "hidden");
  doc.flush();
  assert_eq!(doc.value(mover, "opacity"), "0.7", "revealed at the offset");
}

#[test]
fn an_inactive_scroll_timeline_leaves_the_base_value() {
  let mut doc = Doc::with_css(SCROLL_DRIVEN);
  let root = doc.root;
  let unscrolled = doc.el(root, "view.mover.driven");
  let scroller = doc.el(root, "view.scroller");
  let short = doc.el(scroller, "view.mover.driven");
  doc.flush();
  assert_eq!(doc.value(unscrolled, "opacity"), "1", "no scroll container");
  assert_eq!(doc.value(short, "opacity"), "1", "nothing to scroll");
}

#[test]
fn a_scroll_driven_width_reaches_layout() {
  let (mut doc, scroller, mover) = scroll_driven("");
  doc.set_inline(
    mover,
    "animation: grow linear both; animation-timeline: scroll()",
  );
  doc.flush();
  assert_eq!(box_of(&doc, mover).1.width, 100.0);
  scroll(&mut doc, scroller, 500.0);
  doc.flush();
  assert_eq!(box_of(&doc, mover).1.width, 200.0);
}

#[test]
fn scroll_driven_values_match_the_keyframes_they_name() {
  for (animation, offset, expected) in [
    ("fade linear both reverse", 250.0, "0.75"),
    ("fade linear both alternate 2", 100.0, "0.2"),
    ("fade linear both alternate 2", 600.0, "0.8"),
    ("fade steps(2, jump-start) both", 0.0, "0.5"),
    ("fade steps(4) 3 both", 1000.0, "1"),
    ("fade 1s 1s linear both", 250.0, "0"),
    ("fade 1s 1s linear both", 750.0, "0.5"),
  ] {
    let (mut doc, scroller, mover) = scroll_driven("");
    doc.set_inline(
      mover,
      &format!("animation: {animation}; animation-timeline: scroll()"),
    );
    doc.flush();
    scroll(&mut doc, scroller, offset);
    assert_eq!(
      doc.value(mover, "opacity"),
      expected,
      "{animation} at {offset}"
    );
  }
  let (mut doc, scroller, mover) = scroll_driven("");
  doc.set_inline(
    mover,
    "animation: fade steps(2, jump-start) both; animation-timeline: scroll();
         animation-range: 50% 100%",
  );
  doc.flush();
  assert_eq!(doc.value(mover, "opacity"), "0", "before the range");
  scroll(&mut doc, scroller, 600.0);
  assert_eq!(
    doc.value(mover, "opacity"),
    "0.5",
    "the first step inside it"
  );
}

#[test]
fn a_paused_scroll_driven_animation_holds_when_its_set_shrinks() {
  let mut doc = Doc::with_css(&format!(
    "{SCROLL_DRIVEN}
         @keyframes pulse {{ from {{ color: red; }} to {{ color: blue; }} }}"
  ));
  let root = doc.root;
  let scroller = doc.el(root, "view.scroller");
  let mover = doc.el(scroller, "view.mover");
  doc.el(scroller, "view.filler");
  doc.set_inline(
    mover,
    "animation: pulse 10s, fade linear both; animation-timeline: auto, scroll();
         animation-play-state: running, paused",
  );
  doc.flush();
  assert_eq!(doc.value(mover, "opacity"), "0", "created paused at 0");
  scroll(&mut doc, scroller, 500.0);
  doc.flush();
  assert_eq!(doc.value(mover, "opacity"), "0", "held");
  doc.set_inline(
    mover,
    "animation: fade linear both; animation-timeline: scroll();
         animation-play-state: paused",
  );
  doc.flush();
  assert_eq!(doc.value(mover, "opacity"), "0", "still held");
}
