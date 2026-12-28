// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Which animations a flush gives to the browser, when it sends a set again,
//! that `opacity` and `transform` are written with the set and at no other
//! time, and when the engine asks for a tick (`engine/animation.rs`).
//!
//! `Clocked` drives an engine as its program does: the clock is moved before a
//! change and before its flush, and a tick comes in the next frame while
//! `wants_frame` holds, else at `next_tick`.

use web_core_engine::link::NodeId;

use super::super::ProgressTimelines;
use super::{Page, ROOT, TestDocument as _};

const BOTH: ProgressTimelines = ProgressTimelines {
  scroll: true,
  view: true,
};

const CSS: &str = "
    .port { width: 100px; height: 100px; overflow: scroll; display: flex; flex-direction: column; }
    .item { width: 100px; height: 100px; flex-shrink: 0; }
    @keyframes turn { 0% { transform: rotate(0deg); } 100% { transform: rotate(90deg); } }
    @keyframes early { entry 0% { transform: none; } 100% { transform: rotate(90deg); } }
    @keyframes rise { 0%, 50% { transform: none; } 100% { transform: translateY(9px); } }
    @keyframes fade { from { opacity: 0; } to { opacity: 1; } }
    .hold { opacity: 0.5 !important; }
    .turned { animation: turn auto linear both; }
    .viewed { animation-timeline: view(); }
    .scrolled { animation-timeline: scroll(); }";

struct Scroller {
  page: Page,
  port: NodeId,
  items: Vec<NodeId>,
}

fn scroller(browser: ProgressTimelines, classes: &str, style: &str) -> Scroller {
  let mut page = Page::new(CSS);
  page.engine.set_progress_timelines(browser);
  let port = page.el(ROOT, "view", "");
  let document = page.engine.document_mut();
  document.set_classes(port, "port");
  let mut items = Vec::new();
  for _ in 0..4 {
    items.push(page.el(port, "view", ""));
  }
  let document = page.engine.document_mut();
  for item in &items {
    document.set_classes(*item, "item");
  }
  document.set_classes(items[1], &format!("item {classes}"));
  document.write_style(items[1], style);
  Scroller { page, port, items }
}

impl Scroller {
  fn scroll(&mut self, y: f32) -> Option<String> {
    let id = self.page.engine.wire_id(self.port).expect("numbered");
    assert!(self.page.adopt_scroll_offset(id, 0.0, y, true));
    self.page.flush()
  }

  fn animations(&self, item: usize) -> &[String] {
    let id = self
      .page
      .engine
      .wire_id(self.items[item])
      .expect("numbered");
    &self.page.model.nodes[&id].animations
  }

  fn style(&self, item: usize, property: &str) -> Option<&str> {
    let id = self
      .page
      .engine
      .wire_id(self.items[item])
      .expect("numbered");
    let styles = &self.page.model.nodes[&id].styles;
    styles.get(property).map(String::as_str)
  }

  fn computed(&self, item: usize, property: &str) -> Option<String> {
    let document = self.page.engine.document();
    document.computed_style_text(self.items[item], property, false)
  }
}

#[test]
fn a_view_timeline_goes_to_the_browser_and_a_scroll_sends_nothing() {
  let mut scroller = scroller(BOTH, "turned viewed", "");
  let first = scroller.page.flush().expect("the first screen");
  let id = scroller.page.engine.wire_id(scroller.items[1]).unwrap();
  let line = format!(
    "set-animations {id} | view {id} y inset=0,0 \"normal\"..\"normal\" duration=auto delay=0 \
         iterations=1 normal both \"linear\" transform [0 \"linear\" \"rotate(0deg)\"] \
         [1 \"linear\" \"rotate(90deg)\"]"
  );
  assert!(first.lines().any(|sent| sent == line), "{first}");
  let sent = scroller.style(1, "transform").map(str::to_owned);
  assert_eq!(sent, scroller.computed(1, "transform"));
  let effects = scroller.animations(1).to_vec();
  assert_eq!(scroller.scroll(50.0), None, "the browser has the offset");
  assert_ne!(sent, scroller.computed(1, "transform"));

  let mut grow = |style: &str| {
    let (item, engine) = (scroller.items[1], &mut scroller.page.engine);
    engine.document_mut().write_style(item, style);
    scroller.page.flush().expect("a change")
  };
  let dump = grow("background-color: red");
  assert!(!dump.contains("transform") && !dump.contains("set-animations"));
  let dump = grow("animation-timeline: view(y 10px)");
  assert!(dump.contains("inset=10,10"), "{dump}");
  assert_eq!(
    scroller.style(1, "transform").map(str::to_owned),
    scroller.computed(1, "transform")
  );
  assert_ne!(scroller.animations(1), effects);
}

#[test]
fn an_ended_export_states_the_values_of_its_flush() {
  let mut scroller = scroller(BOTH, "turned viewed", "transform: none");
  scroller.page.flush();
  assert_eq!(scroller.animations(1).len(), 1);
  scroller.scroll(50.0);
  let item = scroller.items[1];
  let document = scroller.page.engine.document_mut();
  document.set_classes(item, "item turned viewed other");
  document.write_style(item, "animation-play-state: paused");
  scroller.page.flush();
  assert!(
    scroller.animations(1)[0].starts_with("held "),
    "{:?}",
    scroller.animations(1)
  );
  assert_eq!(
    scroller.style(1, "transform").map(str::to_owned),
    scroller.computed(1, "transform")
  );
  let document = scroller.page.engine.document_mut();
  document.set_classes(item, "item");
  scroller.page.flush();
  assert_eq!(scroller.style(1, "transform"), None);
}

#[test]
fn a_transform_is_stated_while_it_is_animated() {
  let mut scroller = scroller(
    BOTH,
    "",
    "animation: early auto linear both; animation-timeline: view(); \
         animation-range: entry 50% normal",
  );
  scroller.page.flush();
  let document = scroller.page.engine.document();
  let early = document.composite_animations(scroller.items[1]);
  assert!(early.expect("exported").effects[0].tracks[0].keyframes[0].offset < 0.0);
  assert!(
    scroller.animations(1).is_empty(),
    "an offset below 0 stays with the engine"
  );
  let item = scroller.items[1];
  let document = scroller.page.engine.document_mut();
  document.write_style(
    item,
    "animation: rise auto linear both; animation-timeline: view()",
  );
  scroller.page.flush();
  assert_eq!(scroller.animations(1).len(), 1);
  assert_eq!(scroller.style(1, "transform"), Some("none"));
}

#[test]
fn a_browser_without_the_timeline_leaves_it_to_the_engine() {
  for (browser, exported) in [
    (ProgressTimelines::default(), [0, 0]),
    (
      ProgressTimelines {
        scroll: true,
        view: false,
      },
      [1, 0],
    ),
    (BOTH, [1, 1]),
  ] {
    for (kind, exported) in ["turned scrolled", "turned viewed"]
      .into_iter()
      .zip(exported)
    {
      let mut scroller = scroller(browser, kind, "");
      scroller.page.flush();
      assert_eq!(scroller.animations(1).len(), exported, "{browser:?} {kind}");
      let sent = scroller.scroll(50.0).is_some();
      assert_eq!(sent, exported == 0, "{browser:?} {kind}");
    }
  }
}

#[test]
fn a_circular_scroller_runs_its_view_timelines_only() {
  for (kind, exported) in [("turned scrolled", 0), ("turned viewed", 1)] {
    let mut scroller = scroller(BOTH, kind, "");
    let port = scroller.port;
    let document = scroller.page.engine.document_mut();
    document.write_style(port, "overscroll-behavior-y: circular");
    scroller.page.flush();
    assert_eq!(scroller.animations(1).len(), exported, "{kind}");
  }
}

#[test]
fn a_new_element_gets_its_set_again() {
  let mut scroller = scroller(BOTH, "turned viewed", "");
  scroller.page.flush();
  let item = scroller.items[1];
  let mut display = |value: &str| {
    let document = scroller.page.engine.document_mut();
    document.write_style(item, &format!("display: {value}"));
    scroller.page.flush().expect("a change")
  };
  assert!(!display("none").contains("set-animations"));
  assert!(display("flex").contains("set-animations"));
  assert_eq!(scroller.animations(1).len(), 1);
}

#[test]
fn a_view_timeline_goes_on_with_the_changed_keyframes() {
  let mut scroller = scroller(BOTH, "turned viewed", "");
  scroller.page.flush();
  scroller.scroll(40.0);
  let before = scroller.animations(1).to_vec();
  assert!(before[0].contains("rotate(90deg)"), "{before:?}");
  scroller.page.engine.document_mut().add_adopted_stylesheet(
    "@keyframes turn { 0% { transform: rotate(0deg); } 100% { transform: rotate(50deg); } }",
  );
  let sent = scroller.page.flush().expect("the change");
  assert_eq!(sent.matches("set-animations").count(), 1, "{sent}");
  let after = [before[0].replace("rotate(90deg)", "rotate(50deg)")];
  assert_eq!(scroller.animations(1), after);
  assert_eq!(scroller.scroll(60.0), None);
}

struct Clocked {
  page: Page,
  item: NodeId,
  now: f64,
  ticks: usize,
  events: Vec<(&'static str, f64)>,
}

const FRAME: f64 = 16.0;

impl Clocked {
  fn new(style: &str) -> Self {
    Self::styled("", style)
  }

  fn styled(css: &str, style: &str) -> Self {
    let mut page = Page::new(&(CSS.to_owned() + css));
    page.engine.set_progress_timelines(BOTH);
    let item = page.el(ROOT, "view", style);
    let mut clocked = Self {
      page,
      item,
      now: 1000.0,
      ticks: 0,
      events: Vec::new(),
    };
    clocked.flush();
    clocked
  }

  fn collect(&mut self) {
    let events = self.page.engine.document_mut().take_animation_events();
    let made = events.iter().map(|event| event.kind.event_type());
    self.events.extend(made.map(|event| (event, self.now)));
  }

  fn flush(&mut self) -> Option<String> {
    self.page.engine.sync_clock(self.now);
    let sent = self.page.flush();
    self.collect();
    sent
  }

  fn style(&mut self, style: &str) -> Option<String> {
    self.page.engine.sync_clock(self.now);
    let document = self.page.engine.document_mut();
    document.write_style(self.item, style);
    self.flush()
  }

  fn run(&mut self, until: f64) -> Vec<(f64, String)> {
    let mut sent = Vec::new();
    loop {
      let engine = &self.page.engine;
      let next = if engine.wants_frame() {
        Some(self.now + FRAME)
      } else {
        engine.next_tick().map(|at| at.max(self.now + 1.0))
      };
      let Some(next) = next.filter(|next| *next <= until) else {
        self.now = until;
        return sent;
      };
      self.now = next;
      self.ticks += 1;
      let buffer = self.page.engine.tick(next, next);
      self.collect();
      if let Some(buffer) = buffer {
        self.page.model.apply(&buffer);
        self.page.model.assert_matches(&self.page.engine);
        sent.push((next, crate::ops::dump(&buffer)));
      }
    }
  }

  fn node(&self) -> &super::model::ModelNode {
    let id = self.page.engine.wire_id(self.item).expect("numbered");
    &self.page.model.nodes[&id]
  }

  fn animations(&self) -> &[String] {
    &self.node().animations
  }

  #[expect(
    clippy::cast_possible_truncation,
    reason = "the tests' instants are whole milliseconds"
  )]
  fn timeline(&self, effect: usize) -> (&str, i64) {
    let mut words = self.animations()[effect].split([' ', '=']);
    let kind = words.next().expect("a timeline");
    let at: f64 = words.nth(1).and_then(|at| at.parse().ok()).expect("a time");
    (kind, at.round() as i64)
  }

  fn sent(&self, property: &str) -> Option<&str> {
    self.node().styles.get(property).map(String::as_str)
  }
}

#[test]
fn an_infinite_animation_is_sent_once_and_ticks_at_its_iterations() {
  let mut page = Clocked::new("animation: turn 2s linear infinite, fade 2s linear infinite");
  assert!(page.animations().is_empty() && page.page.engine.wants_frame());
  let sent = page.run(1016.0);
  assert_eq!(sent.len(), 1, "{sent:?}");
  let animations = page.animations().to_vec();
  assert_eq!(animations.len(), 2);
  assert_eq!(page.timeline(0), ("running", 1016));
  assert!(!page.page.engine.wants_frame());
  assert_eq!(page.page.engine.next_tick(), Some(3016.0));
  page.ticks = 0;
  let sent = page.run(21_000.0);
  assert!(sent.is_empty(), "{sent:?}");
  assert!(page.ticks <= 20, "{} ticks for 9 iterations", page.ticks);
  let iterations = page
    .events
    .iter()
    .filter(|(event, _)| *event == "animationiteration");
  assert_eq!(iterations.count(), 18, "nine of each");
  assert_eq!(page.animations(), animations);
}

#[test]
fn an_unfilled_animation_ends_with_the_elements_own_value() {
  let mut page = Clocked::new("opacity: 0.25; animation: fade 1s linear 0.5s 2");
  page.run(1016.0);
  assert_eq!(page.timeline(0), ("running", 1516));
  assert_eq!(page.sent("opacity"), Some("0.25"), "shown during the delay");
  let sent = page.run(3000.0);
  assert!(sent.is_empty(), "{sent:?}");
  let sent = page.run(5000.0);
  assert_eq!(sent.len(), 1, "{sent:?}");
  assert!((sent[0].0 - 3516.0).abs() < 1.5, "{sent:?}");
  assert_eq!(page.animations(), [] as [String; 0]);
  assert_eq!(page.sent("opacity"), Some("0.25"));
  let kinds: Vec<_> = page.events.iter().map(|(event, _)| *event).collect();
  assert_eq!(
    kinds,
    ["animationstart", "animationiteration", "animationend"]
  );
  for ((_, at), due) in page.events.iter().zip([1516.0, 2516.0, 3516.0]) {
    assert!((at - due).abs() < 2.5, "{:?}", page.events);
  }
  assert!(!page.page.engine.wants_frame() && page.page.engine.next_tick().is_none());
}

#[test]
fn a_paused_animation_holds_where_the_clock_is_and_resumes_from_there() {
  let mut page = Clocked::new("animation: fade 4s linear");
  page.run(2016.0);
  assert_eq!(page.ticks, 1);
  page.style("animation: fade 4s linear paused");
  assert_eq!(page.timeline(0), ("held", 1000));
  assert_eq!(page.sent("opacity"), Some("0.25"), "not the last tick's");
  assert!(!page.page.engine.wants_frame() && page.page.engine.next_tick().is_none());
  page.run(9016.0);
  page.style("animation: fade 4s linear");
  assert_eq!(page.timeline(0), ("running", 8016));
}

#[test]
fn a_transition_reversed_in_flight_starts_from_the_value_of_its_instant() {
  const EASED: &str = "transition: opacity 1s linear";
  let mut page = Clocked::new(&format!("opacity: 0; {EASED}"));
  page.now = 5000.0;
  page.style(&format!("opacity: 1; {EASED}"));
  assert_eq!(page.sent("opacity"), Some("0"), "it waits for a frame");
  page.run(5400.0);
  assert_eq!(page.ticks, 1);
  assert_eq!(page.timeline(0), ("running", 5016));
  page.now = 5516.0;
  page.style(&format!("opacity: 0; {EASED}"));
  assert_eq!(page.sent("opacity"), Some("0.5"), "half of the way");
  page.run(5532.0);
  assert_eq!(page.timeline(0), ("running", 5532));
  assert!(
    page.animations()[0].contains("duration=500 "),
    "{:?}",
    page.animations()
  );
  page.run(7000.0);
  assert_eq!(page.animations(), [] as [String; 0]);
  assert_eq!(page.sent("opacity"), Some("0"));
  let kinds: Vec<_> = page.events.iter().map(|(event, _)| *event).collect();
  assert_eq!(
    kinds,
    [
      "transitionrun",
      "transitionstart",
      "transitioncancel",
      "transitionrun",
      "transitionstart",
      "transitionend"
    ]
  );
}

#[test]
fn another_property_of_the_same_element_is_sent_each_frame() {
  let mut page = Clocked::styled(
    "@keyframes grow { from { opacity: 0; width: 10px; } to { opacity: 1; width: 110px; } }",
    "animation: grow 1s linear",
  );
  page.run(1016.0);
  assert_eq!(page.animations().len(), 1);
  assert!(!page.animations()[0].contains("width"));
  assert!(page.page.engine.wants_frame());
  let sent = page.run(1500.0);
  assert_eq!(sent.len(), 30, "{sent:?}");
  for (at, dump) in sent {
    assert!(!dump.contains("opacity"), "{at}: {dump}");
    assert!(dump.contains("set-layout"), "{at}: {dump}");
  }
}

#[test]
fn a_clock_effect_stays_with_one_only_the_engine_can_place() {
  let mut scroller = scroller(
    BOTH,
    "",
    "animation: early auto linear both, fade 1s linear infinite; \
         animation-timeline: view(), auto; animation-range: entry 50% normal, normal",
  );
  scroller.page.flush();
  scroller.page.engine.tick(100.0, 100.0);
  scroller.page.engine.tick(200.0, 200.0);
  let document = scroller.page.engine.document();
  let set = document.composite_animations(scroller.items[1]);
  assert_eq!(set.expect("described").effects.len(), 2);
  assert!(scroller.page.engine.wants_frame());
}

#[test]
fn an_element_made_again_gets_a_new_start() {
  let mut page = Clocked::new("animation: turn 10s linear infinite");
  page.run(2000.0);
  let first = page.item;
  page.page.engine.sync_clock(page.now);
  page.page.engine.document_mut().remove_element(first);
  page.flush();
  assert!(!page.page.engine.wants_frame() && page.page.engine.next_tick().is_none());
  page.now = 7000.0;
  page.item = page
    .page
    .el(ROOT, "view", "animation: turn 10s linear infinite");
  page.flush();
  page.run(7016.0);
  assert_eq!(page.timeline(0), ("running", 7016));
}

#[test]
fn a_re_inserted_and_a_moved_element_start_again_in_the_browser() {
  let mut page = Clocked::new("animation: turn 10s linear infinite");
  let outer = page.item;
  let inner = page
    .page
    .el(outer, "view", "animation: fade 10s linear infinite");
  let other = page.page.el(ROOT, "view", "");
  page.flush();
  page.run(2000.0);
  for turn in 0..3 {
    page.page.engine.sync_clock(page.now);
    let document = page.page.engine.document_mut();
    match turn {
      0 => {
        document.remove_element(outer);
        document.append_child(ROOT, outer);
      }
      1 => document.insert_before(ROOT, outer, Some(other)),
      _ => {
        document.remove_element(outer);
        page.flush();
        let document = page.page.engine.document_mut();
        document.append_child(other, outer);
      }
    }
    page.flush();
    for (item, property, from) in [
      (outer, "transform", "rotate(0deg)"),
      (inner, "opacity", "0"),
    ] {
      page.item = item;
      assert_eq!(page.sent(property), Some(from), "turn {turn}");
      assert!(page.animations().is_empty(), "turn {turn}: it ended");
    }
    let started = page.now + FRAME;
    let sent = page.run(page.now + 1000.0);
    assert_eq!(sent.len(), 1, "turn {turn}: {sent:?}");
    for item in [outer, inner] {
      page.item = item;
      assert_eq!(page.animations().len(), 1);
      #[expect(clippy::cast_possible_truncation, reason = "a whole instant")]
      let started = started as i64;
      assert_eq!(page.timeline(0), ("running", started), "turn {turn}");
    }
  }
}

#[test]
fn a_move_cancels_a_transition_and_shows_its_end() {
  const EASED: &str = "transition: opacity 1s linear";
  let mut page = Clocked::new(&format!("opacity: 0.2; {EASED}"));
  let other = page.page.el(ROOT, "view", "");
  page.flush();
  page.now = 5000.0;
  page.style(&format!("opacity: 0.8; {EASED}"));
  page.run(5400.0);
  assert_eq!(page.animations().len(), 1);
  page.page.engine.sync_clock(page.now);
  let item = page.item;
  page.page.engine.document_mut().append_child(other, item);
  let sent = page.flush().expect("a change");
  assert_eq!(sent.matches("set-animations").count(), 1, "{sent}");
  assert!(page.animations().is_empty(), "{sent}");
  assert_eq!(page.sent("opacity"), Some("0.8"));
  assert_eq!(page.run(7000.0), [], "no transition follows");
}

#[test]
fn a_moved_element_gets_its_set_when_an_important_value_goes() {
  let mut page = Clocked::new("");
  let other = page
    .page
    .el(ROOT, "view", "animation: turn 10s linear infinite");
  let item = page.item;
  page.page.engine.document_mut().set_classes(item, "hold");
  page.flush();
  page.run(2000.0);
  let document = page.page.engine.document_mut();
  document.append_child(other, item);
  page.flush();
  let document = page.page.engine.document_mut();
  document.write_style(item, "animation: fade 9s linear");
  page.flush();
  page.run(3000.0);
  assert!(page.animations().is_empty(), "the value wins");
  page.page.engine.document_mut().set_classes(item, "");
  page.flush();
  assert_eq!(page.animations().len(), 1);
}

#[test]
fn skipped_contents_stop_and_go_on_where_they_stopped() {
  let mut page = Clocked::new("width: 100px; height: 100px");
  let outer = page.item;
  page.item = page
    .page
    .el(outer, "view", "animation: fade 4s linear infinite");
  page.flush();
  page.run(2016.0);
  assert_eq!(page.timeline(0), ("running", 1016));
  let skip = |page: &mut Clocked, value: &str| {
    page.page.engine.sync_clock(page.now);
    let style = format!("width: 100px; height: 100px; content-visibility: {value}");
    let document = page.page.engine.document_mut();
    document.write_style(outer, &style);
    page.flush();
  };
  skip(&mut page, "hidden");
  assert!(page.animations().is_empty(), "it stands");
  assert!(!page.page.engine.wants_frame() && page.page.engine.next_tick().is_none());
  page.run(5000.0);
  skip(&mut page, "visible");
  assert_eq!(page.sent("opacity"), Some("0.25"), "where it stopped");
  page.run(5016.0);
  assert_eq!(page.timeline(0), ("running", 4016));
}

#[test]
fn a_clock_effect_beside_a_scroll_driven_one() {
  let mut scroller = scroller(
    BOTH,
    "",
    "animation: turn auto linear both, fade 1s linear; animation-timeline: view(), auto",
  );
  scroller.page.flush();
  assert!(scroller.animations(1).is_empty(), "the fade has no start");
  let tick = |scroller: &mut Scroller, now| {
    let buffer = scroller.page.engine.tick(now, now)?;
    scroller.page.model.apply(&buffer);
    Some(crate::ops::dump(&buffer))
  };
  tick(&mut scroller, 100.0);
  let kinds: Vec<&str> = scroller
    .animations(1)
    .iter()
    .filter_map(|effect| effect.split(' ').next())
    .collect();
  assert_eq!(kinds, ["view", "running"]);
  assert_eq!(scroller.scroll(50.0), None, "the browser has the offset");
  assert!(!scroller.page.engine.wants_frame());
  let end = scroller.page.engine.next_tick().expect("the fade ends");
  assert!((end - 1100.0).abs() < 1e-6);
  tick(&mut scroller, end).expect("the fade is over");
  assert_eq!(scroller.animations(1).len(), 1);
  assert_eq!(scroller.style(1, "opacity"), None);
}

#[test]
fn a_browser_without_the_timelines_still_runs_the_clocks() {
  let mut page = Clocked::new("");
  page
    .page
    .engine
    .set_progress_timelines(ProgressTimelines::default());
  page.style("animation: fade 1s linear infinite");
  page.run(1100.0);
  assert_eq!(page.animations().len(), 1);
}

#[test]
fn a_set_is_read_again_only_after_a_change_of_its_own() {
  let css = "@keyframes shift { to { transform: translateX(var(--far)); } }
               @keyframes sized { to { transform: translateX(2em); } }";
  let mut page = Clocked::styled(css, "width: 100px; height: 100px");
  let outer = page.item;
  let mut child = |style: &str| page.page.el(outer, "view", style);
  let shifted = child("--far: 10px; animation: shift 4s linear infinite");
  let sized = child("font-size: 10px; animation: sized 4s linear infinite");
  let quiet = child("animation: fade 4s linear infinite");
  let plain = child("width: 5px; height: 5px");
  page.flush();
  page.run(1100.0);
  let mut change = |node: NodeId, style: &str| {
    page.page.engine.sync_clock(page.now);
    let document = page.page.engine.document_mut();
    document.write_style(node, style);
    let sent = page.flush().unwrap_or_default();
    let _ = page.page.engine.wants_frame();
    let read = page.page.engine.animations.described.clone();
    let sets = |line: &&str| line.starts_with("set-animations");
    (
      read,
      sent.lines().filter(sets).collect::<Vec<_>>().join(" "),
    )
  };
  let nothing = (Vec::new(), String::new());
  assert_eq!(change(plain, "width: 6px; height: 5px"), nothing);
  assert_eq!(change(plain, "display: none"), nothing);

  let shift = "animation: shift 4s linear infinite";
  let moved = format!("--far: 20px; {shift}");
  assert_eq!(change(shifted, &moved), nothing, "the keyframes stay");
  let (read, sent) = change(shifted, &format!("{moved} alternate"));
  assert_eq!(read, [shifted]);
  assert!(sent.contains("translateX(20px)"), "{sent}");
  let (read, sent) = change(
    sized,
    "font-size: 20px; animation: sized 5s linear infinite",
  );
  assert_eq!(read, [sized]);
  assert!(sent.contains("translateX(40px)"), "{sent}");
  let (read, sent) = change(quiet, "animation: fade 4s linear infinite paused");
  assert_eq!(read, [quiet]);
  assert!(sent.contains("held"), "{sent}");

  let (read, sent) = change(
    outer,
    "width: 100px; height: 100px; content-visibility: hidden",
  );
  assert_eq!(read, [], "none is shown");
  assert_eq!(sent.matches("set-animations").count(), 3, "{sent}");
  let (read, sent) = change(outer, "width: 100px; height: 100px");
  assert_eq!(read.len(), 3);
  assert_eq!(sent.matches("held").count(), 1, "{sent}");
  assert_eq!(change(plain, "width: 7px; height: 5px").1, "");
}

#[test]
fn an_iteration_is_no_change_of_a_set() {
  let mut page = Clocked::new("animation: turn 2s linear infinite, fade 2s linear infinite");
  page.run(1016.0);
  for until in [3100.0, 5100.0, 7100.0] {
    page.run(until);
    assert_eq!(page.page.engine.animations.described, []);
  }
}

struct Rng(u64);

impl Rng {
  fn below(&mut self, limit: usize) -> usize {
    self.0 ^= self.0 << 13;
    self.0 ^= self.0 >> 7;
    self.0 ^= self.0 << 17;
    usize::try_from(self.0 >> 33).expect("31 bits") % limit
  }

  fn pick<'a>(&mut self, from: &[&'a str]) -> &'a str {
    from[self.below(from.len())]
  }
}

const RANDOM_CSS: &str = "
    @keyframes shift { to { transform: translateX(var(--far, 3px)); } }
    @keyframes grow { from { width: 10px; } to { width: 50px; } }
    @keyframes wide { from { width: 10px; opacity: 0; } to { width: 50px; opacity: 1; } }
    .hold { opacity: 0.5 !important; } .far { --far: 40px; } .big { font-size: 30px; }
    .named { scroll-timeline: --port y; } .seen { view-timeline: --seen y; }
    .padded { scroll-padding: 10px; } .flat { opacity: 0.2; transition: opacity 90ms linear 20ms; }
    .away { display: none; } .cut { content-visibility: hidden; }";

fn random_style(rng: &mut Rng) -> String {
  let animation = rng.pick(&[
    "",
    "animation: turn 100ms linear infinite;",
    "animation: fade 60ms linear 40ms 2 alternate both;",
    "animation: shift 80ms ease 3;",
    "animation: turn 70ms linear infinite, wide 90ms linear 2;",
    "animation: grow 50ms linear infinite;",
    "animation: turn auto linear both; animation-timeline: view();",
    "animation: early auto linear both; animation-timeline: view(y 5px);",
    "animation: fade auto linear; animation-timeline: scroll();",
    "animation: fade auto linear both; animation-timeline: --port;",
    "animation: fade auto linear; animation-timeline: --seen;",
    "animation: rise 1s linear 2 both; animation-timeline: view(); \
         animation-range: contain 10% exit 50%;",
  ]);
  let state = rng.pick(&["", "", "animation-play-state: paused;"]);
  let own = rng.pick(&[
    "",
    "transition: transform 80ms; transform: translateX(9px);",
    "transition: transform 80ms; transform: none;",
    "height: 60px;",
    "content-visibility: auto;",
    "color: red;",
    "position: sticky; top: 0;",
  ]);
  format!("{animation} {state} {own}")
}

fn random_run(seed: u64) {
  let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
  let mut page = Clocked::styled(RANDOM_CSS, "width: 200px");
  let ports = [0, 1].map(|_| page.page.el(ROOT, "view", ""));
  let mut items = Vec::new();
  for port in ports {
    page.page.engine.document_mut().set_classes(port, "port");
    for _ in 0..4 {
      let item = page.page.el(port, "view", &random_style(&mut rng));
      page.page.engine.document_mut().set_classes(item, "item");
      items.push(item);
    }
  }
  for _ in 0..60 {
    let node = items[rng.below(items.len())];
    let port = ports[rng.below(2)];
    page.page.engine.sync_clock(page.now);
    for _ in 0..=rng.below(2) {
      let document = page.page.engine.document_mut();
      match rng.below(12) {
        0..=2 => document.write_style(node, &random_style(&mut rng)),
        3 | 4 => {
          let class = rng.pick(&["", "hold", "far", "big", "seen", "flat", "away"]);
          document.set_classes(node, &format!("item {class}"));
        }
        5 => {
          let class = rng.pick(&["", "far", "big", "named", "padded", "cut"]);
          document.set_classes(port, &format!("port {class}"));
        }
        6 => document.append_child(port, node),
        7 => {
          document.remove_element(node);
          document.append_child(port, node);
        }
        8 | 9 => {
          let number = page.page.engine.wire_id(port);
          #[expect(clippy::cast_precision_loss, reason = "a small offset")]
          let offset = (rng.below(7) * 50) as f32;
          if let Some(number) = number {
            page.page.adopt_scroll_offset(number, 0.0, offset, true);
          }
        }
        _ => document.write_style(
          node,
          "animation: fade 70ms linear, turn 90ms linear infinite;",
        ),
      }
      let engine = &page.page.engine;
      let _ = (engine.wants_frame(), engine.next_tick());
    }
    page.flush();
    let engine = &page.page.engine;
    let _ = (engine.wants_frame(), engine.next_tick());
    let step = [0.0, 5.0, 16.0, 60.0, 200.0][rng.below(5)];
    if rng.below(2) == 0 {
      page.run(page.now + step);
    } else {
      page.now += step;
    }
  }
}

#[test]
fn whatever_changes_the_sets_sent_are_those_read_from_scratch() {
  for seed in 1..=10 {
    random_run(seed);
  }
}
