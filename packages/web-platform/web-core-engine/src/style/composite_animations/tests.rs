// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The description against web-core-engine's own cascade, and the file a test in
//! a browser reads.
//!
//! `composite_animations.json` holds, per case, a description in the shape
//! the runtime's `exported-animations.ts` takes (times in
//! milliseconds, an infinite number as `null` where a number is due) and the
//! `opacity` and `transform` web-core-engine computes at later instants or scroll
//! offsets. `web-core-e2e/tests/web-core-wasm/exported-animations.spec.ts`
//! plays the descriptions in a browser on the same boxes and compares.
//! `WEB_CORE_ENGINE_UPDATE_FIXTURES=1` writes the file again.

use std::fmt::Write as _;
use std::path::Path;

use euclid::default::Vector2D;

use super::{CompositeAnimations, CompositeEffectKind, CompositeTimeline};
use crate::style::animation::wake::AnimationWake;
use crate::style::curve_export::OtherProperties;
use crate::test_common::Doc;
use crate::tree::document::NodeId;

const CSS: &str = "
    page, view { display: flex; flex-direction: column; flex-shrink: 0; box-sizing: border-box; }
    page { width: 800px; height: 600px; }
    .box { width: 120px; height: 40px; }
    .scroller { width: 200px; height: 200px; overflow: scroll; }
    .tail { height: 400px; }
    @keyframes move { from { transform: translate(0px, 0px); }
                      to { transform: translate(50%, 30px); } }
    @keyframes turn { from { transform: rotate(0deg) scale(1); }
                      to { transform: rotate(90deg) scale(2); } }
    @keyframes fade { 0% { opacity: 1; } 25% { opacity: 0.2; animation-timing-function: linear; }
                      100% { opacity: 0.8; } }
    @keyframes rise { to { opacity: 0.9; } }
    @keyframes enter { from { opacity: 0; transform: translateX(10px); }
                      to { opacity: 1; transform: none; } }
    @keyframes ranged { entry 0% { opacity: 0; } entry 100% { opacity: 1; }
                        exit 0% { opacity: 1; } exit 100% { opacity: 0.4; } }
    @keyframes grow { from { width: 10px; } to { width: 50px; } }
    @keyframes wide { from { width: 10px; opacity: 0; } to { width: 50px; opacity: 1; } }";

fn boxed(inline: &str) -> (Doc, NodeId) {
  let mut doc = Doc::with_css(CSS);
  let root = doc.root;
  let id = doc.el(root, "view.box");
  doc.set_inline(id, inline);
  doc.flush();
  (doc, id)
}

fn at(doc: &mut Doc, now: f64) {
  doc.dom.advance_animations(now);
  doc.flush();
}

fn started(inline: &str, now: f64) -> (Doc, NodeId) {
  let (mut doc, id) = boxed(inline);
  at(&mut doc, 0.0);
  at(&mut doc, now);
  (doc, id)
}

fn scroller(target: &str) -> (Doc, NodeId, NodeId) {
  let mut doc = Doc::with_css(CSS);
  let root = doc.root;
  let scroller = doc.el(root, "view.scroller");
  doc.el(scroller, "view.tail");
  let id = doc.el(scroller, "view.box");
  doc.el(scroller, "view.tail");
  doc.set_inline(id, target);
  doc.flush();
  (doc, scroller, id)
}

fn described(doc: &Doc, id: NodeId) -> CompositeAnimations {
  doc
    .dom
    .composite_animations(id)
    .expect("the element is exported")
}

fn number(value: f64) -> String {
  if value.is_finite() {
    format!("{value}")
  } else {
    "null".to_owned()
  }
}

fn milliseconds(seconds: f64) -> String {
  number((seconds * 1e6).round() / 1e3)
}

fn ends(range: &[String; 2]) -> String {
  format!("[{:?}, {:?}]", range[0], range[1])
}

fn timeline(timeline: &CompositeTimeline) -> String {
  match timeline {
    CompositeTimeline::Running { start_time } => {
      format!(
        r#"{{ "type": "running", "startTime": {} }}"#,
        milliseconds(*start_time)
      )
    }
    CompositeTimeline::Held { local_time } => format!(
      r#"{{ "type": "held", "localTime": {} }}"#,
      milliseconds(*local_time)
    ),
    CompositeTimeline::Scroll { axis, range, .. } => format!(
      r#"{{ "type": "scroll", "source": 1, "axis": "{}", "range": {} }}"#,
      axis.name(),
      ends(range)
    ),
    CompositeTimeline::View {
      axis, inset, range, ..
    } => format!(
      r#"{{ "type": "view", "subject": 2, "axis": "{}", "inset": [{}, {}], "range": {} }}"#,
      axis.name(),
      inset[0],
      inset[1],
      ends(range)
    ),
  }
}

fn effects(described: &CompositeAnimations, out: &mut String) {
  for (index, effect) in described.effects.iter().enumerate() {
    let timing = &effect.timing;
    let direction = timing.direction.as_idl();
    let fill = timing.fill.as_idl();
    let comma = if index == 0 { "" } else { "," };
    let _ = write!(
      out,
      r#"{comma}
      {{ "timeline": {},
        "timing": {{ "duration": {}, "delay": {}, "iterations": {}, "direction": "{direction}", "fill": "{fill}", "easing": "linear" }},
        "tracks": ["#,
      timeline(&effect.timeline),
      timing
        .duration
        .map_or_else(|| r#""auto""#.to_owned(), milliseconds),
      milliseconds(timing.delay),
      number(timing.iterations),
    );
    for (index, track) in effect.tracks.iter().enumerate() {
      let comma = if index == 0 { "" } else { ", " };
      let keyframes: Vec<String> = track
        .keyframes
        .iter()
        .map(|keyframe| {
          format!(
            r#"{{ "offset": {}, "easing": {:?}, "value": {:?} }}"#,
            keyframe.offset, keyframe.easing, keyframe.value
          )
        })
        .collect();
      let _ = write!(
        out,
        r#"{comma}{{ "property": "{}", "keyframes": [{}] }}"#,
        track.property.name(),
        keyframes.join(", ")
      );
    }
    out.push_str("] }");
  }
}

struct Case {
  name: &'static str,
  inline: &'static str,
  now: f64,
  later: &'static [f64],
}

const CLOCK: &[Case] = &[
  Case {
    name: "a percentage translate, half way",
    inline: "animation: move 1s linear",
    now: 0.25,
    later: &[0.25, 0.5, 0.96875],
  },
  Case {
    name: "the default easing",
    inline: "animation: move 1s",
    now: 0.25,
    later: &[0.25, 0.5, 0.75],
  },
  Case {
    name: "keyframe easings over an infinite fade",
    inline: "animation: fade 2s ease-in infinite",
    now: 5.0,
    later: &[5.125, 5.25, 6.25, 7.5],
  },
  Case {
    name: "steps",
    inline: "animation: turn 1s steps(4, jump-end) infinite",
    now: 0.125,
    later: &[0.125, 0.375, 0.875],
  },
  Case {
    name: "alternate, in its third iteration",
    inline: "animation: turn 1s linear infinite alternate",
    now: 2.25,
    later: &[2.25, 3.25, 4.75],
  },
  Case {
    name: "alternate-reverse",
    inline: "animation: move 1s linear infinite alternate-reverse",
    now: 0.25,
    later: &[0.25, 1.25, 2.25],
  },
  Case {
    name: "reverse",
    inline: "animation: move 1s linear 3 reverse",
    now: 1.25,
    later: &[1.25, 2.75],
  },
  Case {
    name: "a delay not yet over, unfilled",
    inline: "opacity: 0.5; animation: rise 1s linear 1s",
    now: 0.5,
    later: &[0.5, 0.75, 1.5],
  },
  Case {
    name: "a delay filled backwards",
    inline: "animation: move 1s linear 1s backwards reverse",
    now: 0.5,
    later: &[0.5, 1.25],
  },
  Case {
    name: "a negative delay",
    inline: "animation: move 4s linear -2.5s infinite",
    now: 0.25,
    later: &[0.25, 1.0, 3.0],
  },
  Case {
    name: "a fractional count held forwards",
    inline: "animation: move 1s linear 1.5 forwards",
    now: 4.0,
    later: &[4.0, 5.0],
  },
  Case {
    name: "an alternate end held forwards",
    inline: "animation: move 1s linear 2 alternate forwards",
    now: 4.0,
    later: &[4.0, 5.0],
  },
  Case {
    name: "the later of two on one property",
    inline: "animation: enter 4s linear infinite, rise 2s linear 1s infinite",
    now: 0.5,
    later: &[0.5, 0.75, 1.5, 2.25],
  },
  Case {
    name: "a missing first keyframe",
    inline: "opacity: 0.25; animation: rise 1s linear infinite",
    now: 0.25,
    later: &[0.25, 0.75],
  },
  Case {
    name: "two properties, delayed, alternating and filled both ways",
    inline: "animation: enter 1s ease-in-out 0.25s 3 alternate both",
    now: 0.125,
    later: &[0.125, 0.5, 1.0, 1.625, 2.5],
  },
];

struct ScrollCase {
  name: &'static str,
  inline: &'static str,
  offsets: &'static [f32],
}

const SCROLL: &[ScrollCase] = &[
  ScrollCase {
    name: "a scroll timeline",
    inline: "animation: move linear both; animation-timeline: scroll()",
    offsets: &[0.0, 160.0, 480.0, 640.0],
  },
  ScrollCase {
    name: "a scroll timeline with a range, alternating",
    inline: "animation: enter linear 2 alternate both; animation-timeline: scroll();
                 animation-range: 10% 420px",
    offsets: &[0.0, 64.0, 100.0, 242.0, 300.0, 420.0, 640.0],
  },
  ScrollCase {
    name: "a scroll timeline with a delay in proportion",
    inline: "animation: move 3s linear 1s both; animation-timeline: scroll()",
    offsets: &[0.0, 100.0, 160.0, 400.0, 640.0],
  },
  ScrollCase {
    name: "a view timeline",
    inline: "animation: turn linear both; animation-timeline: view()",
    offsets: &[0.0, 200.0, 260.0, 320.0, 440.0, 640.0],
  },
  ScrollCase {
    name: "a view timeline with insets and a range",
    inline: "animation: move linear both; animation-timeline: view(20px 10%);
                 animation-range: entry 50% exit 25%",
    offsets: &[0.0, 239.0, 241.0, 300.0, 350.0, 389.0, 391.0, 640.0],
  },
  ScrollCase {
    name: "range keyframes inside the attachment range",
    inline: "animation: ranged linear both; animation-timeline: view()",
    offsets: &[0.0, 220.0, 300.0, 420.0, 640.0],
  },
];

fn sample(doc: &Doc, id: NodeId, key: &str, at: &str) -> String {
  format!(
    r#"{{ "{key}": {at}, "opacity": {:?}, "transform": {:?} }}"#,
    doc.value(id, "opacity"),
    doc.value(id, "transform")
  )
}

fn case(name: &str, now: f64, described: &CompositeAnimations, samples: &[String]) -> String {
  let mut out = format!(
    r#"  {{ "name": {name:?}, "now": {},
    "effects": ["#,
    milliseconds(now)
  );
  effects(described, &mut out);
  let _ = write!(
    out,
    "],\n    \"samples\": [\n      {}] }}",
    samples.join(",\n      ")
  );
  out
}

fn clock_case(name: &str, mut doc: Doc, id: NodeId, now: f64, later: &[f64]) -> String {
  let described = described(&doc, id);
  assert!(
    described
      .expires_at
      .is_none_or(|end| later.iter().all(|at| *at < end)),
    "{name}: the samples lie before {:?}",
    described.expires_at
  );
  let samples: Vec<String> = later
    .iter()
    .map(|&instant| {
      at(&mut doc, instant);
      if let Some(later) = doc.dom.composite_animations(id) {
        assert!(
          later.continues(&described),
          "{name} at {instant}: {later:#?} does not continue {described:#?}"
        );
      }
      sample(&doc, id, "at", &milliseconds(instant))
    })
    .collect();
  case(name, now, &described, &samples)
}

fn retargeted() -> (Doc, NodeId, f64) {
  let rest = "transition: transform 1s linear";
  let (mut doc, id) = boxed(&format!("transform: translateX(0px); {rest}"));
  at(&mut doc, 0.0);
  doc.set_inline(id, &format!("transform: translateX(80px); {rest}"));
  doc.flush();
  at(&mut doc, 0.0);
  doc.dom.sync_animation_clock(0.75);
  doc.set_inline(id, &format!("transform: translateX(0px); {rest}"));
  doc.flush();
  at(&mut doc, 0.75);
  (doc, id, 0.75)
}

fn fixture() -> String {
  let mut cases = Vec::new();
  for clock in CLOCK {
    let (doc, id) = started(clock.inline, clock.now);
    cases.push(clock_case(clock.name, doc, id, clock.now, clock.later));
  }

  let (mut doc, id) = started("animation: move 1s linear infinite alternate", 1.25);
  doc.set_inline(id, "animation: move 1s linear infinite alternate paused");
  doc.flush();
  cases.push(clock_case(
    "paused in a reversed iteration",
    doc,
    id,
    1.25,
    &[1.5, 9.0],
  ));

  let (doc, id, now) = retargeted();
  cases.push(clock_case(
    "a transition reversed in flight",
    doc,
    id,
    now,
    &[0.75, 1.0, 1.25],
  ));

  for scroll in SCROLL {
    let (mut doc, scroller, id) = scroller(scroll.inline);
    let described = described(&doc, id);
    let samples: Vec<String> = scroll
      .offsets
      .iter()
      .map(|&offset| {
        doc.dom.scroll_to(scroller, Vector2D::new(0.0, offset));
        doc.dom.advance_scroll_timelines(&[scroller]);
        doc.flush();
        sample(&doc, id, "offset", &offset.to_string())
      })
      .collect();
    cases.push(case(scroll.name, 0.0, &described, &samples));
  }
  format!("[\n{}\n]\n", cases.join(",\n"))
}

#[test]
fn the_descriptions_and_values_the_browser_check_reads_are_current() {
  let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/composite_animations.json");
  let current = fixture();
  if std::env::var_os("WEB_CORE_ENGINE_UPDATE_FIXTURES").is_some() {
    std::fs::write(&path, &current).expect("the fixture is writable");
  }
  let kept = std::fs::read_to_string(&path).unwrap_or_default();
  assert_eq!(
    kept, current,
    "write it again with WEB_CORE_ENGINE_UPDATE_FIXTURES=1"
  );
}

#[test]
fn a_description_leaves_out_what_the_export_refuses() {
  for (inline, exported, properties) in [
    ("opacity: 0.5", false, [false, false]),
    ("animation: move 1s linear infinite", true, [false, true]),
    ("animation: wide 1s linear infinite", false, [true, false]),
    ("animation: grow 1s linear infinite", false, [false, false]),
    (
      "animation: move 1s linear infinite, grow 1s linear infinite",
      false,
      [false, true],
    ),
    (
      "transform: none !important; animation: move 1s linear infinite",
      false,
      [false, false],
    ),
    ("animation: move 1s linear forwards", true, [false, true]),
  ] {
    let (doc, id) = started(inline, 0.5);
    let node = doc.dom.get(id).expect("live");
    assert_eq!(
      doc
        .dom
        .composite_export(node, OtherProperties::Refused)
        .is_some(),
      exported,
      "{inline}"
    );
    let described = doc.dom.composite_animations(id);
    assert_eq!(
      described
        .as_ref()
        .map_or([false; 2], |set| [set.opacity, set.transform]),
      properties,
      "{inline}"
    );
    let effects = described.iter().flat_map(|set| &set.effects);
    assert!(
      effects.clone().all(|effect| effect.tracks.len() == 1),
      "{inline}"
    );
    assert_eq!(effects.count(), usize::from(properties != [false; 2]));
  }

  let (doc, id) = boxed("animation: move 1s linear infinite");
  assert_eq!(
    doc.dom.composite_animations(id),
    None,
    "no tick has anchored its start"
  );

  let (mut doc, id) = started("animation: move 1s linear", 0.5);
  at(&mut doc, 1.0);
  assert_eq!(doc.dom.composite_animations(id), None, "it ended unfilled");
}

#[test]
fn an_element_in_skipped_contents_has_no_description() {
  let mut doc = Doc::with_css(CSS);
  let root = doc.root;
  let outer = doc.el(root, "view");
  let id = doc.el(outer, "view.box");
  doc.set_inline(id, "animation: move 1s linear infinite");
  doc.flush();
  at(&mut doc, 0.0);
  at(&mut doc, 0.25);
  assert!(doc.dom.composite_animations(id).is_some());
  doc.set_inline(outer, "content-visibility: hidden");
  doc.flush();
  assert_eq!(doc.dom.composite_animations(id), None, "before the tick");
  at(&mut doc, 0.5);
  assert_eq!(doc.dom.composite_animations(id), None, "frozen");
}

#[test]
fn effects_are_in_cascade_order_with_the_earliest_end() {
  let (mut doc, id) = boxed("opacity: 1; animation: move 8s linear; transition: opacity 2s");
  doc.set_inline(
    id,
    "opacity: 0; animation: move 8s linear; transition: opacity 2s",
  );
  doc.flush();
  at(&mut doc, 0.0);
  at(&mut doc, 0.5);
  let described = described(&doc, id);
  let kinds: Vec<_> = described.effects.iter().map(|effect| effect.kind).collect();
  assert_eq!(
    kinds,
    [
      CompositeEffectKind::Animation,
      CompositeEffectKind::Transition,
    ]
  );
  assert_eq!(described.expires_at, Some(2.0));
  assert!(described.opacity && described.transform);
  assert!(doc.dom.is_animated(id));
}

#[test]
fn a_restyle_that_changes_an_animation_does_not_continue_it() {
  let (mut doc, id) = started("animation: move 1s linear infinite", 1.25);
  let before = described(&doc, id);
  doc.set_inline(
    id,
    "color: red; animation: move 1s linear infinite alternate",
  );
  doc.flush();
  assert!(!described(&doc, id).continues(&before));
}

fn wakes(inline: &str, reporting: bool, instants: &[(f64, bool, Option<f64>)]) {
  let (mut doc, id) = boxed("animation: turn 1s linear infinite paused");
  if reporting {
    doc.dom.start_animation_event_reporting();
  }
  assert_eq!(doc.dom.animation_wake(), AnimationWake::default());
  doc.dom.set_animations_run_by_host(id, true);
  doc.set_inline(id, inline);
  doc.flush();
  assert!(doc.dom.animation_wake().every_frame, "{inline}: unanchored");
  for &(now, every_frame, expected) in instants {
    at(&mut doc, now);
    let AnimationWake {
      every_frame: frames,
      at,
    } = doc.dom.animation_wake();
    assert_eq!(frames, every_frame, "{inline} at {now}");
    assert_eq!(
      at.is_some(),
      expected.is_some(),
      "{inline} at {now}: {at:?}"
    );
    if let (Some(at), Some(expected)) = (at, expected) {
      assert!((at - expected).abs() < 1e-9, "{inline} at {now}: {at}");
    }
  }
}

#[test]
fn the_host_wakes_the_document_at_the_ends_and_the_events_only() {
  let two = "animation: move 1s linear 0.5s 2";
  wakes(
    two,
    true,
    &[
      (0.0, false, Some(0.5)),
      (0.6, false, Some(1.5)),
      (1.6, false, Some(2.5)),
      (2.6, false, None),
    ],
  );
  wakes(
    two,
    false,
    &[
      (0.0, false, Some(2.5)),
      (1.6, false, Some(2.5)),
      (2.6, false, None),
    ],
  );
  let forever = "animation: move 1s linear infinite";
  wakes(
    forever,
    true,
    &[(0.0, false, Some(1.0)), (7.5, false, Some(8.0))],
  );
  wakes(forever, false, &[(0.0, false, None), (7.5, false, None)]);
  wakes(
    "animation: move 2s linear, grow 1s linear",
    true,
    &[(0.0, true, None), (1.5, false, Some(2.0))],
  );
  wakes(
    "animation: wide 1s linear",
    true,
    &[(0.0, true, None), (1.5, false, None)],
  );
}

#[test]
fn a_transition_the_host_runs_wakes_the_document_at_its_start_and_its_end() {
  const EASED: &str = "transition: opacity 1s linear 1s";
  let (mut doc, id) = boxed(&format!("opacity: 1; {EASED}"));
  doc.dom.start_animation_event_reporting();
  at(&mut doc, 0.0);
  assert_eq!(doc.dom.animation_wake(), AnimationWake::default());
  doc.set_inline(id, &format!("opacity: 0; {EASED}"));
  doc.flush();
  doc.dom.set_animations_run_by_host(id, true);
  for (now, expected) in [(0.25, 1.25), (1.5, 2.25)] {
    at(&mut doc, now);
    let wake = doc.dom.animation_wake();
    assert_eq!((wake.every_frame, wake.at), (false, Some(expected)));
  }
  doc.dom.set_animations_run_by_host(id, false);
  let ticked = AnimationWake {
    every_frame: true,
    at: None,
  };
  assert_eq!(doc.dom.animation_wake(), ticked, "the host runs none");
}

#[test]
fn frozen_animations_wake_nothing_and_a_reveal_asks_for_a_tick() {
  let mut doc = Doc::with_css(CSS);
  let root = doc.root;
  let outer = doc.el(root, "view");
  let id = doc.el(outer, "view.box");
  doc.set_inline(id, "animation: move 1s linear infinite");
  doc.flush();
  doc.dom.set_animations_run_by_host(id, true);
  at(&mut doc, 0.0);
  assert_eq!(doc.dom.animation_wake(), AnimationWake::default());
  doc.set_inline(outer, "content-visibility: hidden");
  doc.flush();
  assert_eq!(doc.dom.animation_wake(), AnimationWake::default());
  doc.dom.sync_animation_clock(5.0);
  doc.set_inline(outer, "");
  doc.flush();
  assert!(doc.dom.animation_wake().every_frame, "the tick thaws it");
  at(&mut doc, 5.25);
  assert_eq!(doc.dom.animation_wake(), AnimationWake::default());
  let CompositeTimeline::Running { start_time } = described(&doc, id).effects[0].timeline else {
    panic!("it runs");
  };
  assert!(
    (start_time - 5.25).abs() < 1e-9,
    "frozen until {start_time}"
  );
}

#[test]
fn a_scroll_recascades_what_else_the_host_does_not_run() {
  let mut doc = Doc::with_css(CSS);
  let root = doc.root;
  let scroller = doc.el(root, "view.scroller");
  let id = doc.el(scroller, "view.box");
  doc.set_inline(
    id,
    "animation: wide auto linear both; animation-timeline: scroll()",
  );
  doc.el(scroller, "view.tail");
  doc.flush();
  doc.dom.set_animations_run_by_host(id, true);
  let before = doc.value(id, "width");
  doc.dom.scroll_to(scroller, Vector2D::new(0.0, 100.0));
  doc.dom.advance_scroll_timelines(&[scroller]);
  assert_ne!(doc.value(id, "width"), before);
}
