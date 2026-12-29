// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The `x-swiper` and `x-swiper-item` tags: a row (or, with `vertical`, a
//! column) of items the user swipes through one item at a time, in one of
//! five layouts, with a strip of dots, autoplay, the `scrollTo` UI method and
//! the swiper's events.
//!
//! Translated from web-elements' `x-swiper.css` and its template, with a UA
//! shadow tree in web-core's roles. Only web-core's two tag names exist:
//! native registers `swiper`, but web-core's tag map has no entry for it, so
//! a compiled card that reaches web-core writes `x-swiper`. The main axis
//! lives in the shadow tree, which no author rule reaches, as in web-core.
//! Boolean attributes match as "present and not `"false"`" (`ua_sheet.rs`).
//!
//! `circular` wraps the scroll offset on a circle and keeps snapping,
//! where web-core re-slots items in its shadow tree and turns snapping off;
//! the mode margins are off under it, so the seam joins the last item to the
//! first. `current` is CSS, the [`super::viewpager`] recipe.
//!
//! `coverflow` is web-core's turn: `perspective: 200px` on `#content`, and
//! `rotateY`/`rotateX` keyframes with no 0% keyframe, so an item turns from
//! its own transform. Each item's animation is described to the browser, which
//! samples it at the scroll offset, so a scroll re-cascades no item. Two of web-core's
//! declarations are left out because either would take an item off that
//! path: the `z-index: 1` keyframe, since the curve export refuses an
//! animated `z-index`, and `transform-style: preserve-3d` on the items, which
//! makes an item an author gives `overflow: visible` the root of a 3D
//! rendering context. `carry` keeps `linear` timing; `coverflow` has the
//! initial `ease`, as web-core.
//!
//! The dots are background layers of one box, counted by a number the cascade
//! reads, rather than web-core's one element per item. A `"false"` strip drops
//! its `animation-name` as well as its box, because Stylo's Servo half starts
//! animations on a `display: none` element. The dots show by default and for
//! `"true"`: every other value agrees with web-core, and `"true"` with native.
//!
//! Autoplay starts and stops as web-core's does, to the letter: removing
//! `autoplay` does not stop it, only disconnection does. A turn due while a
//! finger holds the swiper is not carried out and the timer goes on unchanged.
//!
//! The component decides its events from the shadow scroll container and the
//! touches on the swiper: it reacts to W3C events, and the browser reports
//! nothing beyond them. `isDragged` is web-core's touch flag, standing in for
//! native's drag state. `transition` follows web-core, which has no throttle,
//! where native has one.
//!
//! Not built: Android's `finish-reset`, which web-core lacks; and
//! `page-margin`, `previous-margin`, `next-margin` and `duration`, which
//! change nothing on screen in web-core.

use std::cell::{OnceCell, RefCell};
use std::rc::Rc;
use std::time::Duration;

use crate::link::clock::ClockInstant;
use crate::link::event::{ElementEvent, EventPhase};
use crate::link::scroll::{
  ScrollBehavior, ScrollIntoViewContainer, ScrollIntoViewOptions, ScrollLogicalPosition,
};
use crate::link::stylo::values::specified::box_::ScrollSnapAlignKeyword;
use crate::link::{
  CustomElement, MethodCall, MethodError, MethodOutcome, Node, NodeId, ShadowSheet, Vector2D,
};
use rustc_hash::FxHashMap;
use serde_json::Value;
use smallvec::{SmallVec, smallvec};

use super::scroll_container::{
  SCROLL_END_EVENT, SCROLL_EVENT, nearest_snap_position, rendered_scroll_box,
};
use super::touch_count::{TOUCH_CANCEL, TOUCH_END, TOUCH_START, TouchCount};
use super::{
  ComponentDetail, ComponentEvents, Field, InvalidParams, LynxDocument, SLOT_CHANGE, element_child,
  element_child_index, is_truthy,
};

pub(super) const SWIPER_TAG: &str = "x-swiper";
pub(super) const SWIPER_ITEM_TAG: &str = "x-swiper-item";

pub(super) const BOX_UA_RULES: &str = r#"
@property --swiper-current { syntax: "<integer>"; inherits: true; initial-value: -1; }
@property --swiper-count { syntax: "<integer>"; inherits: true; initial-value: 0; }
x-swiper {
  --swiper-current: attr(current type(<integer>), -1);
  --indicator-color: attr(indicator-color type(<color>), #ffffff4d);
  --indicator-active-color: attr(indicator-active-color type(<color>), white);
}
x-swiper > x-swiper-item {
  height: 100%; flex: 0 0 auto; scroll-snap-align: start;
  scroll-initial-target:
    if(style(--swiper-current: calc(sibling-index() - 1)): nearest; else: none);
}
x-swiper > :not(x-swiper-item, wrapper) { display: none; }
x-swiper > x-swiper-item { width: 100% !important; }
x-swiper[vertical]:not([vertical="false"]) > x-swiper-item { height: 100% !important; }
x-swiper[mode="carousel"]:is(:not([vertical]), [vertical="false"]) > x-swiper-item { width: 80% !important; }
x-swiper[mode="carousel"][vertical]:not([vertical="false"]) > x-swiper-item { height: 80% !important; }
x-swiper:is([mode="flat-coverflow"], [mode="coverflow"]):is(:not([vertical]), [vertical="false"]) > x-swiper-item { width: 60% !important; }
x-swiper:is([mode="flat-coverflow"], [mode="coverflow"])[vertical]:not([vertical="false"]) > x-swiper-item { height: 60% !important; }
x-swiper:is([mode="flat-coverflow"], [mode="coverflow"]):is(:not([circular]), [circular="false"]):is(:not([vertical]), [vertical="false"])
  > x-swiper-item:first-child { margin-left: 20%; }
x-swiper:is([mode="flat-coverflow"], [mode="coverflow"]):is(:not([circular]), [circular="false"])[vertical]:not([vertical="false"])
  > x-swiper-item:first-child { margin-top: 20%; }
x-swiper:is([mode="carousel"], [mode="flat-coverflow"], [mode="coverflow"]):is(:not([circular]), [circular="false"]):is(:not([vertical]), [vertical="false"])
  > x-swiper-item:last-child { margin-right: 20%; }
x-swiper:is([mode="carousel"], [mode="flat-coverflow"], [mode="coverflow"]):is(:not([circular]), [circular="false"])[vertical]:not([vertical="false"])
  > x-swiper-item:last-child { margin-bottom: 20%; }
x-swiper:is([mode="flat-coverflow"], [mode="coverflow"], [mode="carry"]) > x-swiper-item {
  scroll-snap-align: center;
}
"#;

pub(super) const ANIMATION_UA_RULES: &str = r#"x-swiper:is([mode="coverflow"], [mode="carry"]) > x-swiper-item {
  animation-duration: auto; animation-fill-mode: both;
  animation-timeline: view(inline);
}
x-swiper:is([mode="coverflow"], [mode="carry"])[vertical]:not([vertical="false"]) > x-swiper-item {
  animation-timeline: view(block);
}
x-swiper[mode="coverflow"] > x-swiper-item {
  animation-name: x-swiper-coverflow-horizontal; z-index: 0;
}
x-swiper[mode="coverflow"][vertical]:not([vertical="false"]) > x-swiper-item {
  animation-name: x-swiper-coverflow-vertical;
}
x-swiper[mode="carry"] > x-swiper-item {
  animation-name: x-swiper-carry; animation-timing-function: linear;
}
@keyframes x-swiper-coverflow-horizontal {
  25% { transform: rotateY(-50deg) scale(0.8); }
  45%, 55% { transform: rotateY(0deg) scale(1); }
  100% { transform: rotateY(40deg) scale(0.8); }
}
@keyframes x-swiper-coverflow-vertical {
  25% { transform: rotateX(-50deg) scale(0.8); }
  45%, 55% { transform: rotateX(0deg) scale(1); }
  100% { transform: rotateX(40deg) scale(0.8); }
}
@keyframes x-swiper-carry {
  0% { transform: scale(0.6); }
  45%, 55% { transform: scale(1); }
  100% { transform: scale(0.6); }
}
"#;

const SHADOW_RULES: &str = r#"
:host { timeline-scope: --swiper-scroller; }
slot { display: contents; }
#content {
  display: flex; flex-direction: row; flex-wrap: nowrap; justify-content: flex-start;
  width: 100%; height: 100%; contain: content;
  overflow-x: scroll; overflow-y: clip;
  scroll-snap-type: x mandatory;
  scroll-timeline: --swiper-scroller inline;
}
:host([vertical]:not([vertical="false"])) #content {
  flex-direction: column; overflow-x: clip; overflow-y: scroll; scroll-snap-type: y mandatory;
  scroll-timeline-axis: block;
}
:host([mode="coverflow"]) #content { perspective: 200px; }
:host([bounces]:not([bounces="false"])) #content { overscroll-behavior-x: contain-bounce; }
:host([vertical]:not([vertical="false"])[bounces]:not([bounces="false"])) #content {
  overscroll-behavior-x: auto; overscroll-behavior-y: contain-bounce;
}
:host([circular]:not([circular="false"])) #content { overscroll-behavior-x: circular; }
:host([vertical]:not([vertical="false"])[circular]:not([circular="false"])) #content {
  overscroll-behavior-x: auto; overscroll-behavior-y: circular;
}
#indicator {
  --indicator-size: 0.6rem;
  --indicator-pitch: calc(var(--indicator-size) * 7 / 5);
  display: flex; position: absolute; z-index: 100;
  left: 50%; bottom: 0.5rem; transform: translateX(-50%);
  width: calc(var(--swiper-count) * var(--indicator-pitch)); height: var(--indicator-size);
  background-image:
    radial-gradient(circle closest-side,
      var(--indicator-active-color) 0%, var(--indicator-active-color) 95%, transparent 105%),
    radial-gradient(circle closest-side,
      var(--indicator-color) 0%, var(--indicator-color) 95%, transparent 105%);
  background-size: var(--indicator-pitch) var(--indicator-size);
  background-repeat: no-repeat, repeat-x;
  background-position: 0 0, 0 0;
  animation: swiper-active-dot auto linear both;
  animation-timeline: --swiper-scroller;
  animation-timing-function: steps(var(--swiper-count), jump-none);
}
:host([vertical]:not([vertical="false"])) #indicator {
  left: auto; bottom: auto; top: 50%; right: 0.5rem; transform: translateY(-50%);
  width: var(--indicator-size); height: calc(var(--swiper-count) * var(--indicator-pitch));
  background-size: var(--indicator-size) var(--indicator-pitch);
  background-repeat: no-repeat, repeat-y;
  animation-name: swiper-active-dot-vertical;
}
:host([indicator-dots]:not([indicator-dots="true"])) #indicator { display: none; animation-name: none; }
@keyframes swiper-active-dot {
  from { background-position-x: 0, 0; }
  to { background-position-x: calc((var(--swiper-count) - 1) * var(--indicator-pitch)), 0; }
}
@keyframes swiper-active-dot-vertical {
  from { background-position-y: 0, 0; }
  to { background-position-y: calc((var(--swiper-count) - 1) * var(--indicator-pitch)), 0; }
}
"#;

const CONTENT_ID: &str = "content";
const INDICATOR_ID: &str = "indicator";
const COUNT_PROPERTY: &str = "--swiper-count";

pub(super) const SCROLL_START_EVENT: &str = "scrollstart";
pub(super) const CHANGE_EVENT: &str = "change";
pub(super) const SWIPER_SCROLL_END_EVENT: &str = "scrollend";
pub(super) const TRANSITION_EVENT: &str = "transition";

pub(super) fn define(document: &mut LynxDocument, autoplays: Autoplays, events: ComponentEvents) {
  document.define(
    SWIPER_TAG,
    Box::new(Swiper {
      autoplays,
      events,
      touch_count: TouchCount::default(),
      states: RefCell::default(),
      shadow_sheet: OnceCell::new(),
    }),
  );
}

const DEFAULT_AUTOPLAY_INTERVAL: Duration = Duration::from_secs(5);

const LEAST_AUTOPLAY_MILLISECONDS: f64 = 4.0;

const LONGEST_AUTOPLAY_MILLISECONDS: f64 = 2_147_483_647.0;

#[derive(Clone, Debug, Default)]
pub(crate) struct Autoplays(Rc<RefCell<Vec<Autoplay>>>);

#[derive(Debug)]
struct Autoplay {
  swiper: NodeId,
  period: Duration,
  due: ClockInstant,
}

impl Autoplays {
  pub(crate) fn clear(&self) {
    self.0.borrow_mut().clear();
  }

  fn start(&self, swiper: NodeId, period: Duration, now: ClockInstant) {
    let mut timers = self.0.borrow_mut();
    let timer = Autoplay {
      swiper,
      period,
      due: now + period,
    };
    match timers.iter_mut().find(|armed| armed.swiper == swiper) {
      Some(armed) => *armed = timer,
      None => timers.push(timer),
    }
  }

  fn stop(&self, swiper: NodeId) {
    self.0.borrow_mut().retain(|armed| armed.swiper != swiper);
  }

  pub(crate) fn next_deadline(&self) -> Option<ClockInstant> {
    self.0.borrow().iter().map(|armed| armed.due).min()
  }

  pub(crate) fn run_due(&self, document: &mut LynxDocument, now: ClockInstant) {
    let due: SmallVec<[NodeId; 1]> = self
      .0
      .borrow_mut()
      .iter_mut()
      .filter(|armed| armed.due <= now)
      .map(|armed| {
        armed.due = now + armed.period;
        armed.swiper
      })
      .collect();
    for swiper in due {
      turn(document, swiper);
    }
  }
}

fn autoplay_period(interval: Option<&str>) -> Duration {
  let Some(milliseconds) = interval.and_then(parse_float) else {
    return DEFAULT_AUTOPLAY_INTERVAL;
  };
  let milliseconds = milliseconds.clamp(LEAST_AUTOPLAY_MILLISECONDS, LONGEST_AUTOPLAY_MILLISECONDS);
  #[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "clamped just above to a positive range far inside u64"
  )]
  let microseconds = (milliseconds * 1000.0).round() as u64;
  Duration::from_micros(microseconds)
}

fn parse_float(text: &str) -> Option<f64> {
  let text = text.trim_start();
  let numeric = text
    .find(|character: char| !matches!(character, '0'..='9' | '+' | '-' | '.' | 'e' | 'E'))
    .map_or(text, |end| &text[..end]);
  (1..=numeric.len())
    .rev()
    .find_map(|end| numeric[..end].parse::<f64>().ok())
    .filter(|value| value.is_finite())
}

struct Swiper {
  autoplays: Autoplays,
  events: ComponentEvents,
  touch_count: TouchCount,
  states: RefCell<FxHashMap<NodeId, SwiperState>>,
  shadow_sheet: OnceCell<ShadowSheet>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct SwiperState {
  current: f64,
  scrolling: bool,
}

impl SwiperState {
  fn connected(document: &LynxDocument, swiper: NodeId) -> Self {
    Self {
      current: document
        .get(swiper)
        .and_then(|element| element.attribute("current"))
        .and_then(|value| parse_float(&value))
        .unwrap_or(0.0),
      scrolling: false,
    }
  }
}

impl Swiper {
  fn handle_autoplay(&self, document: &LynxDocument, swiper: NodeId) {
    let Some(element) = document.get(swiper) else {
      return;
    };
    if flag(element, "autoplay") {
      self.autoplays.start(
        swiper,
        autoplay_period(element.attribute("interval").as_deref()),
        ClockInstant::now(),
      );
    }
  }

  fn scrolled(&self, document: &LynxDocument, swiper: NodeId, content: NodeId) {
    let Some(scroll_box) = rendered_scroll_box(document, content) else {
      return;
    };
    let shown = shown_item(document, swiper, content, scroll_box.offset);
    let (before, started, changed) = {
      let mut states = self.states.borrow_mut();
      let state = states
        .entry(swiper)
        .or_insert_with(|| SwiperState::connected(document, swiper));
      let before = state.current;
      let started = !state.scrolling;
      state.scrolling = true;
      #[expect(
        clippy::cast_precision_loss,
        clippy::float_cmp,
        reason = "an element child's index, far below 2^52, compared as web-core's `!==` \
                          compares it with the number last reported"
      )]
      let changed = shown
        .map(|index| index as f64)
        .filter(|&index| index != state.current);
      if let Some(index) = changed {
        state.current = index;
      }
      (before, started, changed)
    };
    let dragged = self.touch_count.is_down(swiper);
    if started && document.has_listener(swiper, SCROLL_START_EVENT) {
      self.events.queue_detailed(
        swiper,
        SCROLL_START_EVENT,
        ComponentDetail::Fields(smallvec![
          ("current", Field::Number(before)),
          ("isDragged", Field::Bool(dragged)),
        ]),
      );
    }
    if let Some(current) = changed
      && document.has_listener(swiper, CHANGE_EVENT)
    {
      self.events.queue_detailed(
        swiper,
        CHANGE_EVENT,
        ComponentDetail::Fields(smallvec![
          ("current", Field::Number(current)),
          ("isDragged", Field::Bool(dragged)),
        ]),
      );
    }
    if document.has_listener(swiper, TRANSITION_EVENT) {
      self.events.queue_detailed(
        swiper,
        TRANSITION_EVENT,
        ComponentDetail::Fields(smallvec![
          ("dx", Field::Number(f64::from(scroll_box.offset.x))),
          ("dy", Field::Number(f64::from(scroll_box.offset.y))),
        ]),
      );
    }
  }

  fn scroll_ended(&self, document: &LynxDocument, swiper: NodeId) {
    let current = {
      let mut states = self.states.borrow_mut();
      let Some(state) = states.get_mut(&swiper) else {
        return;
      };
      state.scrolling = false;
      state.current
    };
    if document.has_listener(swiper, SWIPER_SCROLL_END_EVENT) {
      self.events.queue_detailed(
        swiper,
        SWIPER_SCROLL_END_EVENT,
        ComponentDetail::Fields(smallvec![("current", Field::Number(current))]),
      );
    }
  }
}

fn shown_item(
  document: &LynxDocument,
  swiper: NodeId,
  content: NodeId,
  offset: Vector2D<f32>,
) -> Option<usize> {
  let positions = document.snap_positions(content)?;
  let (axis, at) = if is_vertical(document, swiper) {
    (positions.y()?, offset.y)
  } else {
    (positions.x()?, offset.x)
  };
  let nearest = nearest_snap_position(&axis, at)?;
  element_child_index(document, swiper, axis.area(nearest))
}

impl CustomElement for Swiper {
  fn observed_attributes(&self) -> Vec<String> {
    vec!["autoplay".to_owned(), "interval".to_owned()]
  }

  fn observed_events(&self) -> &'static [&'static str] {
    &[
      SLOT_CHANGE,
      SCROLL_EVENT,
      SCROLL_END_EVENT,
      TOUCH_START,
      TOUCH_END,
      TOUCH_CANCEL,
    ]
  }

  fn connected_callback(&self, document: &mut LynxDocument, element: NodeId) {
    self.handle_autoplay(document, element);
    let state = SwiperState::connected(document, element);
    self.states.borrow_mut().insert(element, state);
  }

  fn disconnected_callback(&self, _document: &LynxDocument, element: NodeId) {
    self.autoplays.stop(element);
    self.touch_count.forget(element);
  }

  fn freed(&self, element: NodeId) {
    self.states.borrow_mut().remove(&element);
    self.touch_count.forget(element);
  }

  fn attribute_changed_callback(
    &self,
    document: &mut LynxDocument,
    element: NodeId,
    _name: &str,
    _old: Option<&str>,
    _new: Option<&str>,
  ) {
    if document.is_connected(element) {
      self.handle_autoplay(document, element);
    }
  }

  fn constructed(&self, document: &mut LynxDocument, element: NodeId) {
    let shadow = document.attach_shadow(element);
    let sheet = self
      .shadow_sheet
      .get_or_init(|| document.parse_shadow_stylesheet(SHADOW_RULES));
    document.add_shadow_sheet(shadow, sheet);
    let content = document.create_element("div");
    document.set_id_attribute(content, Some(CONTENT_ID));
    let slot = document.create_element("slot");
    document.append_child(content, slot);
    document.append_child(shadow, content);
    let indicator = document.create_element("div");
    document.set_id_attribute(indicator, Some(INDICATOR_ID));
    document.append_child(shadow, indicator);
    count_items(document, element);
  }

  fn handle_event(&self, document: &mut LynxDocument, element: NodeId, event: &ElementEvent<'_>) {
    match event.type_name() {
      SLOT_CHANGE => {
        if event.phase() == EventPhase::Bubbling && slot(document, element) == Some(event.target())
        {
          count_items(document, element);
        }
      }
      name @ (SCROLL_EVENT | SCROLL_END_EVENT) => {
        let Some(content) = content(document, element) else {
          return;
        };
        if event.target() != content {
          return;
        }
        if name == SCROLL_EVENT {
          self.scrolled(document, element, content);
        } else {
          self.scroll_ended(document, element);
        }
      }
      _ => {
        self.touch_count.observe(element, event);
      }
    }
  }

  fn invoke(
    &self,
    document: &mut LynxDocument,
    element: NodeId,
    call: MethodCall<'_>,
  ) -> MethodOutcome {
    match call.name {
      "scrollTo" => match scroll_to(document, element, call.params) {
        Ok(()) => MethodOutcome::Done,
        Err(InvalidParams) => MethodOutcome::Failed(MethodError::InvalidParams),
      },
      _ => MethodOutcome::NotFound,
    }
  }
}

pub(super) fn scroll_to(
  document: &mut LynxDocument,
  swiper: NodeId,
  params: &str,
) -> Result<(), InvalidParams> {
  let params: Value = serde_json::from_str(params).map_err(|_| InvalidParams)?;
  let index = params
    .get("index")
    .and_then(Value::as_f64)
    .ok_or(InvalidParams)?
    .trunc();
  let behavior = if params.get("smooth").is_none_or(is_truthy) {
    ScrollBehavior::Smooth
  } else {
    ScrollBehavior::Instant
  };
  let item = element_child(document, swiper, index).ok_or(InvalidParams)?;
  let vertical = is_vertical(document, swiper);
  let align = document.get(item).and_then(Node::computed_style).map_or(
    ScrollSnapAlignKeyword::None,
    |style| {
      let align = style.get_scroll_snap_align();
      if vertical {
        align.block()
      } else {
        align.inline()
      }
    },
  );
  let main = match align {
    ScrollSnapAlignKeyword::None | ScrollSnapAlignKeyword::Start => ScrollLogicalPosition::Start,
    ScrollSnapAlignKeyword::Center => ScrollLogicalPosition::Center,
    ScrollSnapAlignKeyword::End => ScrollLogicalPosition::End,
  };
  let (block, inline) = if vertical {
    (main, ScrollLogicalPosition::Nearest)
  } else {
    (ScrollLogicalPosition::Nearest, main)
  };
  document.scroll_into_view(
    item,
    ScrollIntoViewOptions {
      behavior,
      block,
      inline,
      container: ScrollIntoViewContainer::Nearest,
    },
  );
  Ok(())
}

fn is_vertical(document: &LynxDocument, swiper: NodeId) -> bool {
  document
    .get(swiper)
    .is_some_and(|node| flag(node, "vertical"))
}

fn flag(element: &Node, name: &str) -> bool {
  element
    .attribute(name)
    .is_some_and(|value| value != "false")
}

fn turn(document: &mut LynxDocument, swiper: NodeId) {
  let Some(element) = document.get(swiper) else {
    return;
  };
  let vertical = flag(element, "vertical");
  let circular = flag(element, "circular");
  let behavior = if element.attribute("smooth-scroll").is_some() {
    ScrollBehavior::Instant
  } else {
    ScrollBehavior::Smooth
  };
  let Some(content) = content(document, swiper) else {
    return;
  };
  let (Some(scroll_box), Some(positions)) = (
    document.scroll_box(content),
    document.snap_positions(content),
  ) else {
    return;
  };
  let offset = scroll_box.offset;
  let (axis, at) = if vertical {
    (positions.y(), offset.y)
  } else {
    (positions.x(), offset.x)
  };
  let Some(axis) = axis else {
    return;
  };
  let points = axis.points;
  let Some(current) = nearest_snap_position(&axis, at) else {
    return;
  };
  let next = if current + 1 < points.len() {
    current + 1
  } else if circular {
    0
  } else {
    return;
  };
  let target = points[next].min;
  let to = if vertical {
    Vector2D::new(offset.x, target)
  } else {
    Vector2D::new(target, offset.y)
  };
  document.scroll_to_yielding(content, to, behavior);
}

fn count_items(document: &mut LynxDocument, swiper: NodeId) {
  let count = slot(document, swiper).map_or(0, |slot| {
    document
      .assigned_nodes(slot)
      .iter()
      .filter(|&&node| document.get(node).is_some_and(Node::is_element))
      .count()
  });
  document.set_presentational_hint(swiper, COUNT_PROPERTY, &count.to_string());
}

fn slot(document: &LynxDocument, swiper: NodeId) -> Option<NodeId> {
  let content = content(document, swiper)?;
  document
    .get(content)?
    .children()
    .find(|child| child.is_element())
    .map(Node::id)
}

pub(crate) fn content(document: &LynxDocument, swiper: NodeId) -> Option<NodeId> {
  let root = document.shadow_root(swiper)?;
  document
    .get(root)?
    .children()
    .find(|child| child.is_element())
    .map(Node::id)
}

#[cfg(test)]
mod tests {
  #![allow(clippy::float_cmp)]

  use std::time::Duration;

  use crate::link::clock::ClockInstant;
  use crate::link::scroll::ScrollBehavior;
  use crate::link::stylo::properties::PropertyId;
  use crate::link::stylo::values::computed::{Display, Overflow};
  use crate::link::{MethodCall, MethodError, MethodOutcome, NodeId, Vector2D};

  use super::super::test_support::{
    TestDocument as _, child, display, document, element_under, overflow, style_of, with_autoplays,
  };
  use super::super::{InvalidParams, LynxDocument};
  use super::{
    Autoplays, SWIPER_ITEM_TAG, SWIPER_TAG, autoplay_period, nearest_snap_position, scroll_to,
  };

  fn value(document: &LynxDocument, element: NodeId, property: &str) -> String {
    let id = PropertyId::parse_enabled_for_all_content(property)
      .unwrap_or_else(|()| panic!("unknown property `{property}`"));
    let declaration = id
      .as_shorthand()
      .err()
      .unwrap_or_else(|| panic!("`{property}` is a shorthand"));
    style_of(document, element).computed_value_to_string(declaration)
  }

  fn rect(document: &LynxDocument, element: NodeId) -> (f32, f32, f32, f32) {
    let layout = document.rounded_layout(element).expect("a live element");
    (
      layout.location.x,
      layout.location.y,
      layout.size.width,
      layout.size.height,
    )
  }

  fn build(
    document: &mut LynxDocument,
    style: &str,
    attributes: &[(&str, &str)],
    count: usize,
  ) -> (NodeId, Vec<NodeId>) {
    let swiper = child(document, SWIPER_TAG, style);
    for (name, value) in attributes {
      document.set_attribute(swiper, name, value);
    }
    let items = (0..count)
      .map(|_| element_under(document, swiper, SWIPER_ITEM_TAG, ""))
      .collect();
    (swiper, items)
  }

  fn scroller(document: &LynxDocument, swiper: NodeId) -> NodeId {
    super::content(document, swiper).expect("every swiper has a shadow `#content`")
  }

  fn indicator(document: &LynxDocument, swiper: NodeId) -> NodeId {
    let shadow = document
      .shadow_root(swiper)
      .expect("a swiper has a shadow tree");
    document
      .get(shadow)
      .expect("a live shadow root")
      .child_ids()[1]
  }

  fn snap_points(document: &LynxDocument, swiper: NodeId, vertical: bool) -> Vec<f32> {
    let positions = document
      .snap_positions(scroller(document, swiper))
      .expect("a snapping swiper");
    let axis = if vertical {
      positions.y().expect("snaps on y")
    } else {
      positions.x().expect("snaps on x")
    };
    axis
      .points
      .iter()
      .map(|point| {
        assert_eq!(point.min, point.max, "an item is no larger than its port");
        point.min
      })
      .collect()
  }

  #[test]
  fn a_swiper_scrolls_x_snapping_mandatory_in_a_row() {
    let mut document = document();
    let (swiper, _) = build(&mut document, "width: 200px; height: 100px", &[], 0);
    document.layout();
    for (property, expected) in [
      ("box-sizing", "border-box"),
      ("position", "relative"),
      ("contain", "none"),
      ("scroll-snap-type", "none"),
      ("timeline-scope", "--swiper-scroller"),
      ("--swiper-current", "-1"),
      ("--swiper-count", "0"),
    ] {
      assert_eq!(value(&document, swiper, property), expected, "{property}");
    }
    assert_eq!(
      overflow(&document, swiper),
      (Overflow::Clip, Overflow::Clip)
    );
    assert_eq!(
      style_of(&document, swiper).slow_clone_display(),
      Display::Linear
    );

    let content = scroller(&document, swiper);
    assert_eq!(
      overflow(&document, content),
      (Overflow::Scroll, Overflow::Hidden),
      "the clipped y computes to `hidden` beside a scrolling x"
    );
    for (property, expected) in [
      ("width", "100%"),
      ("height", "100%"),
      ("contain", "content"),
      ("justify-content", "flex-start"),
      ("scroll-snap-type", "x mandatory"),
      ("flex-direction", "row"),
      ("flex-wrap", "nowrap"),
      ("overscroll-behavior-x", "auto"),
      ("overscroll-behavior-y", "auto"),
      ("scroll-timeline-name", "--swiper-scroller"),
      ("scroll-timeline-axis", "inline"),
    ] {
      assert_eq!(value(&document, content, property), expected, "{property}");
    }
    assert_eq!(
      style_of(&document, content).slow_clone_display(),
      Display::Flex
    );
    assert_eq!(rect(&document, content), (0.0, 0.0, 200.0, 100.0));
  }

  #[test]
  fn a_vertical_swiper_scrolls_y_in_a_column_unless_it_says_false() {
    for (attribute, vertical) in [("", true), ("true", true), ("false", false)] {
      let mut document = document();
      let (swiper, _) = build(&mut document, "", &[("vertical", attribute)], 0);
      document.layout();
      let (overflows, snap, direction, axis) = if vertical {
        (
          (Overflow::Hidden, Overflow::Scroll),
          "y mandatory",
          "column",
          "block",
        )
      } else {
        (
          (Overflow::Scroll, Overflow::Hidden),
          "x mandatory",
          "row",
          "inline",
        )
      };
      let content = scroller(&document, swiper);
      assert_eq!(overflow(&document, content), overflows, "{attribute:?}");
      assert_eq!(value(&document, content, "scroll-snap-type"), snap);
      assert_eq!(value(&document, content, "flex-direction"), direction);
      assert_eq!(value(&document, content, "scroll-timeline-axis"), axis);
    }
  }

  #[test]
  fn a_later_vertical_turns_the_shadow_scroller() {
    let (mut document, swiper, items) = mode_swiper("normal", false, 2);
    document.layout();
    document.set_attribute(swiper, "vertical", "");
    document.write_style(swiper, "width: 100px; height: 200px");
    document.layout();
    let content = scroller(&document, swiper);
    assert_eq!(value(&document, content, "flex-direction"), "column");
    assert_eq!(rect(&document, items[1]), (0.0, 200.0, 100.0, 200.0));
  }

  #[test]
  fn an_item_fills_the_main_axis_and_snaps_at_its_start() {
    let mut document = document();
    let (_, items) = build(&mut document, "", &[], 1);
    document.layout();
    for (property, expected) in [
      ("width", "100%"),
      ("height", "100%"),
      ("flex-grow", "0"),
      ("flex-shrink", "0"),
      ("flex-basis", "auto"),
      ("scroll-snap-align", "start"),
      ("scroll-initial-target", "none"),
      ("animation-name", "none"),
      ("position", "relative"),
      ("box-sizing", "border-box"),
    ] {
      assert_eq!(value(&document, items[0], property), expected, "{property}");
    }
  }

  #[test]
  fn author_styles_cannot_move_the_main_axis_or_resize_an_item() {
    let mut document = document();
    document.add_adopted_stylesheet(
      ".swiper { display: flex; flex-direction: column !important; flex-wrap: wrap !important; }
             .item { width: 50px !important; }",
    );
    let (swiper, items) = build(&mut document, "width: 200px; height: 100px", &[], 3);
    document.add_class_name(swiper, "swiper");
    for item in &items {
      document.add_class_name(*item, "item");
    }
    document.layout();
    let placed: Vec<_> = items.iter().map(|item| rect(&document, *item)).collect();
    assert_eq!(
      placed,
      [
        (0.0, 0.0, 200.0, 100.0),
        (200.0, 0.0, 200.0, 100.0),
        (400.0, 0.0, 200.0, 100.0),
      ]
    );
  }

  #[test]
  fn a_child_that_is_no_item_generates_no_box() {
    let mut document = document();
    let (swiper, items) = build(&mut document, "width: 200px; height: 100px", &[], 1);
    let view = element_under(&mut document, swiper, "view", "width: 10px; height: 10px");
    let wrapper = element_under(&mut document, swiper, "wrapper", "");
    document.layout();
    assert_eq!(
      style_of(&document, view).slow_clone_display(),
      Display::None
    );
    assert_eq!(
      style_of(&document, wrapper).slow_clone_display(),
      Display::Contents
    );
    assert_eq!(rect(&document, items[0]), (0.0, 0.0, 200.0, 100.0));
    assert_eq!(snap_points(&document, swiper, false), [0.0]);
  }

  #[test]
  fn an_item_outside_a_swiper_is_an_ordinary_container() {
    let mut document = document();
    let item = child(&mut document, SWIPER_ITEM_TAG, "");
    document.layout();
    assert_eq!(
      style_of(&document, item).slow_clone_display(),
      Display::Linear
    );
    assert_eq!(value(&document, item, "width"), "auto");
    assert_eq!(value(&document, item, "scroll-snap-align"), "none");
  }

  #[test]
  fn bounces_stretches_the_main_axis_unless_it_says_false() {
    for (attribute, bounces) in [
      (None, false),
      (Some(""), true),
      (Some("true"), true),
      (Some("false"), false),
    ] {
      for vertical in [false, true] {
        let mut document = document();
        let (swiper, _) = build(&mut document, "", &[], 0);
        if vertical {
          document.set_attribute(swiper, "vertical", "");
        }
        if let Some(attribute) = attribute {
          document.set_attribute(swiper, "bounces", attribute);
        }
        document.layout();
        let main = if bounces { "contain-bounce" } else { "auto" };
        let (x, y) = if vertical {
          ("auto", main)
        } else {
          (main, "auto")
        };
        assert_eq!(
          value(
            &document,
            scroller(&document, swiper),
            "overscroll-behavior-x"
          ),
          x,
          "bounces={attribute:?} vertical={vertical}"
        );
        assert_eq!(
          value(
            &document,
            scroller(&document, swiper),
            "overscroll-behavior-y"
          ),
          y,
          "bounces={attribute:?} vertical={vertical}"
        );
      }
    }
  }

  #[test]
  fn circular_wraps_the_main_axis_unless_it_says_false() {
    for (circular, bounces, main) in [
      (None, false, "auto"),
      (Some(""), false, "circular"),
      (Some("true"), false, "circular"),
      (Some("false"), false, "auto"),
      (Some(""), true, "circular"),
      (Some("false"), true, "contain-bounce"),
    ] {
      for vertical in [false, true] {
        let mut document = document();
        let (swiper, _) = build(&mut document, "", &[], 0);
        if vertical {
          document.set_attribute(swiper, "vertical", "");
        }
        if bounces {
          document.set_attribute(swiper, "bounces", "");
        }
        if let Some(circular) = circular {
          document.set_attribute(swiper, "circular", circular);
        }
        document.layout();
        let (x, y) = if vertical {
          ("auto", main)
        } else {
          (main, "auto")
        };
        let content = scroller(&document, swiper);
        let case = format!("circular={circular:?} bounces={bounces} vertical={vertical}");
        assert_eq!(
          value(&document, content, "overscroll-behavior-x"),
          x,
          "{case}"
        );
        assert_eq!(
          value(&document, content, "overscroll-behavior-y"),
          y,
          "{case}"
        );
      }
    }
  }

  struct Geometry {
    mode: &'static str,
    vertical: bool,
    rects: [(f32, f32, f32, f32); 3],
    snaps: [f32; 3],
  }

  const GEOMETRY: [Geometry; 10] = [
    Geometry {
      mode: "normal",
      vertical: false,
      rects: [
        (0.0, 0.0, 200.0, 100.0),
        (200.0, 0.0, 200.0, 100.0),
        (400.0, 0.0, 200.0, 100.0),
      ],
      snaps: [0.0, 200.0, 400.0],
    },
    Geometry {
      mode: "normal",
      vertical: true,
      rects: [
        (0.0, 0.0, 100.0, 200.0),
        (0.0, 200.0, 100.0, 200.0),
        (0.0, 400.0, 100.0, 200.0),
      ],
      snaps: [0.0, 200.0, 400.0],
    },
    Geometry {
      mode: "carousel",
      vertical: false,
      rects: [
        (0.0, 0.0, 160.0, 100.0),
        (160.0, 0.0, 160.0, 100.0),
        (320.0, 0.0, 160.0, 100.0),
      ],
      snaps: [0.0, 160.0, 320.0],
    },
    Geometry {
      mode: "carousel",
      vertical: true,
      rects: [
        (0.0, 0.0, 100.0, 160.0),
        (0.0, 160.0, 100.0, 160.0),
        (0.0, 320.0, 100.0, 160.0),
      ],
      snaps: [0.0, 160.0, 300.0],
    },
    Geometry {
      mode: "flat-coverflow",
      vertical: false,
      rects: [
        (40.0, 0.0, 120.0, 100.0),
        (160.0, 0.0, 120.0, 100.0),
        (280.0, 0.0, 120.0, 100.0),
      ],
      snaps: [0.0, 120.0, 240.0],
    },
    Geometry {
      mode: "flat-coverflow",
      vertical: true,
      rects: [
        (0.0, 20.0, 100.0, 120.0),
        (0.0, 140.0, 100.0, 120.0),
        (0.0, 260.0, 100.0, 120.0),
      ],
      snaps: [0.0, 100.0, 200.0],
    },
    Geometry {
      mode: "coverflow",
      vertical: false,
      rects: [
        (40.0, 0.0, 120.0, 100.0),
        (160.0, 0.0, 120.0, 100.0),
        (280.0, 0.0, 120.0, 100.0),
      ],
      snaps: [0.0, 120.0, 240.0],
    },
    Geometry {
      mode: "coverflow",
      vertical: true,
      rects: [
        (0.0, 20.0, 100.0, 120.0),
        (0.0, 140.0, 100.0, 120.0),
        (0.0, 260.0, 100.0, 120.0),
      ],
      snaps: [0.0, 100.0, 200.0],
    },
    Geometry {
      mode: "carry",
      vertical: false,
      rects: [
        (0.0, 0.0, 200.0, 100.0),
        (200.0, 0.0, 200.0, 100.0),
        (400.0, 0.0, 200.0, 100.0),
      ],
      snaps: [0.0, 200.0, 400.0],
    },
    Geometry {
      mode: "carry",
      vertical: true,
      rects: [
        (0.0, 0.0, 100.0, 200.0),
        (0.0, 200.0, 100.0, 200.0),
        (0.0, 400.0, 100.0, 200.0),
      ],
      snaps: [0.0, 200.0, 400.0],
    },
  ];

  fn mode_swiper(mode: &str, vertical: bool, count: usize) -> (LynxDocument, NodeId, Vec<NodeId>) {
    let mut document = document();
    let style = if vertical {
      "width: 100px; height: 200px"
    } else {
      "width: 200px; height: 100px"
    };
    let mut attributes = vec![("mode", mode)];
    if vertical {
      attributes.push(("vertical", ""));
    }
    let (swiper, items) = build(&mut document, style, &attributes, count);
    (document, swiper, items)
  }

  #[test]
  fn each_mode_lays_its_items_out_on_the_main_axis() {
    for case in &GEOMETRY {
      let (mut document, swiper, items) = mode_swiper(case.mode, case.vertical, 3);
      document.layout();
      let placed: Vec<_> = items.iter().map(|item| rect(&document, *item)).collect();
      assert_eq!(
        placed, case.rects,
        "{} vertical={}",
        case.mode, case.vertical
      );
      assert_eq!(
        snap_points(&document, swiper, case.vertical),
        case.snaps,
        "{} vertical={}",
        case.mode,
        case.vertical
      );
      let centred = matches!(case.mode, "flat-coverflow" | "coverflow" | "carry");
      assert_eq!(
        value(&document, items[0], "scroll-snap-align"),
        if centred { "center" } else { "start" },
        "{}",
        case.mode
      );
    }
  }

  #[test]
  fn an_unknown_mode_is_normal() {
    let (mut document, swiper, items) = mode_swiper("cube", false, 2);
    document.layout();
    assert_eq!(rect(&document, items[1]), (200.0, 0.0, 200.0, 100.0));
    assert_eq!(snap_points(&document, swiper, false), [0.0, 200.0]);
  }

  #[test]
  fn circular_packs_the_items_without_the_mode_margins() {
    for (mode, vertical, item, packed_max, margined_max) in [
      ("carousel", false, 160.0, 280.0, 320.0),
      ("carousel", true, 160.0, 280.0, 300.0),
      ("flat-coverflow", false, 120.0, 160.0, 240.0),
      ("flat-coverflow", true, 120.0, 160.0, 200.0),
      ("coverflow", false, 120.0, 160.0, 240.0),
      ("coverflow", true, 120.0, 160.0, 200.0),
    ] {
      for (circular, packed) in [("", true), ("true", true), ("false", false)] {
        let (mut document, swiper, items) = mode_swiper(mode, vertical, 3);
        document.set_attribute(swiper, "circular", circular);
        document.layout();
        let case = format!("{mode} vertical={vertical} circular={circular:?}");
        let placed: Vec<_> = items.iter().map(|item| rect(&document, *item)).collect();
        let expected: Vec<_> = if packed {
          [0.0, 1.0, 2.0]
            .map(|k: f32| {
              let at = k * item;
              if vertical {
                (0.0, at, 100.0, item)
              } else {
                (at, 0.0, item, 100.0)
              }
            })
            .to_vec()
        } else {
          GEOMETRY
            .iter()
            .find(|case| case.mode == mode && case.vertical == vertical)
            .expect("a listed mode")
            .rects
            .to_vec()
        };
        assert_eq!(placed, expected, "{case}");
        let max = document
          .scroll_box(scroller(&document, swiper))
          .expect("a scroll container")
          .max_offset();
        let along = if packed { packed_max } else { margined_max };
        let expected_max = if vertical {
          Vector2D::new(0.0, along)
        } else {
          Vector2D::new(along, 0.0)
        };
        assert_eq!(max, expected_max, "{case}");
      }
    }
  }

  fn exported(document: &LynxDocument, items: &[NodeId]) -> Vec<NodeId> {
    items
      .iter()
      .copied()
      .filter(|&item| document.composite_animations(item).is_some())
      .collect()
  }

  #[test]
  fn the_animated_modes_export_a_scroll_driven_transform() {
    for vertical in [false, true] {
      for circular in [false, true] {
        for (mode, animated) in [
          ("normal", false),
          ("carousel", false),
          ("flat-coverflow", false),
          ("coverflow", true),
          ("carry", true),
        ] {
          let (mut document, swiper, items) = mode_swiper(mode, vertical, 3);
          if circular {
            document.set_attribute(swiper, "circular", "");
          }
          document.layout_with_relevance();
          let case = format!("{mode} vertical={vertical} circular={circular}");
          let expected = if animated { items.clone() } else { Vec::new() };
          assert_eq!(exported(&document, &items), expected, "{case}");
        }
      }
    }
  }

  #[test]
  fn a_coverflow_item_the_author_makes_overflow_visible_still_has_its_animation_exported() {
    for vertical in [false, true] {
      let (mut document, _, items) = mode_swiper("coverflow", vertical, 3);
      document.write_style(items[1], "overflow: visible");
      document.layout_with_relevance();
      assert_eq!(
        overflow(&document, items[1]),
        (Overflow::Visible, Overflow::Visible)
      );
      assert_eq!(
        value(&document, items[1], "transform-style"),
        "flat",
        "vertical={vertical}: no item declares preserve-3d"
      );
      assert_eq!(exported(&document, &items), items, "vertical={vertical}");
    }
  }

  #[test]
  fn carry_scales_the_items_beside_the_current_one() {
    for vertical in [false, true] {
      let (mut document, swiper, items) = mode_swiper("carry", vertical, 3);
      document.layout_with_relevance();
      assert_eq!(value(&document, items[0], "transform"), "scale(1)");
      assert_eq!(value(&document, items[1], "transform"), "scale(0.6)");
      let offset = if vertical {
        Vector2D::new(0.0, 200.0)
      } else {
        Vector2D::new(200.0, 0.0)
      };
      document.scroll_to(scroller(&document, swiper), offset);
      document.layout_with_relevance();
      assert_eq!(value(&document, items[1], "transform"), "scale(1)");
      assert_eq!(value(&document, items[0], "transform"), "scale(0.6)");
    }
  }

  fn snap_as_the_host_does(document: &mut LynxDocument, swiper: NodeId, vertical: bool) {
    let content = scroller(document, swiper);
    let at = document.scroll_offset(content);
    let positions = document.snap_positions(content).expect("a snap container");
    let (axis, at) = if vertical {
      (positions.y(), at.y)
    } else {
      (positions.x(), at.x)
    };
    let axis = axis.expect("the main axis snaps");
    let index = nearest_snap_position(&axis, at).expect("a snap position");
    let settled = axis.points[index].min;
    document.scroll_to(content, main_axis(vertical, settled));
  }

  #[test]
  fn current_starts_on_the_items_snap_position_in_every_mode() {
    for case in &GEOMETRY {
      for (current, index) in [("1", 1), ("2", 2)] {
        let (mut document, swiper, items) = mode_swiper(case.mode, case.vertical, 3);
        document.set_attribute(swiper, "current", current);
        document.layout_with_relevance();
        let targets: Vec<_> = items
          .iter()
          .map(|item| value(&document, *item, "scroll-initial-target"))
          .collect();
        let mut expected = ["none"; 3];
        expected[index] = "nearest";
        assert_eq!(targets, expected, "{} current={current}", case.mode);
        snap_as_the_host_does(&mut document, swiper, case.vertical);
        let settled = document.scroll_offset(scroller(&document, swiper));
        let expected = if case.vertical {
          Vector2D::new(0.0, case.snaps[index])
        } else {
          Vector2D::new(case.snaps[index], 0.0)
        };
        assert_eq!(
          settled, expected,
          "{} vertical={} current={current}",
          case.mode, case.vertical
        );
        let content = scroller(&document, swiper);
        document.advance_scroll_timelines(&[content]);
        document.layout_with_relevance();
        #[expect(clippy::cast_precision_loss, reason = "index < 3")]
        let dot = index as f32 * 13.44;
        assert!(
          (active_offset(&document, swiper, case.vertical) - dot).abs() < 0.01,
          "the settled active dot: {} vertical={} current={current}",
          case.mode,
          case.vertical
        );
      }
    }
  }

  #[test]
  fn current_and_scroll_to_land_across_the_seam_under_circular() {
    for (mode, snaps, cases) in [
      (
        "carousel",
        [0.0, 160.0, 320.0],
        [(1_usize, 160.0), (2, 320.0)],
      ),
      (
        "flat-coverflow",
        [80.0, 200.0, 320.0],
        [(0_usize, 320.0), (2, 200.0)],
      ),
    ] {
      for vertical in [false, true] {
        for (index, position) in cases {
          let label = format!("{mode} vertical={vertical} index={index}");
          let (mut document, swiper, _) = mode_swiper(mode, vertical, 3);
          document.set_attribute(swiper, "circular", "");
          document.set_attribute(swiper, "current", &index.to_string());
          document.layout_with_relevance();
          let content = scroller(&document, swiper);
          assert_eq!(snap_points(&document, swiper, vertical), snaps, "{label}");
          snap_as_the_host_does(&mut document, swiper, vertical);
          assert_eq!(
            document.scroll_offset(content),
            main_axis(vertical, position),
            "current settles on the item: {label}"
          );
          document.advance_scroll_timelines(&[content]);
          document.layout_with_relevance();
          #[expect(clippy::cast_precision_loss, reason = "index < 3")]
          let dot = index as f32 * 13.44;
          assert!(
            (active_offset(&document, swiper, vertical) - dot).abs() < 0.01,
            "the active dot: {label}"
          );

          let (mut document, swiper, _) = mode_swiper(mode, vertical, 3);
          document.set_attribute(swiper, "circular", "");
          document.layout();
          let params = format!(r#"{{"index":{index},"smooth":false}}"#);
          assert_eq!(scroll_to(&mut document, swiper, &params), Ok(()), "{label}");
          assert_eq!(
            document.scroll_offset(scroller(&document, swiper)),
            main_axis(vertical, position),
            "scrollTo lands on the item: {label}"
          );
        }
      }
    }
  }

  #[test]
  fn a_current_naming_no_item_starts_on_the_first() {
    for current in ["-1", "3", "abc", "1.5", ""] {
      let (mut document, swiper, items) = mode_swiper("normal", false, 3);
      document.set_attribute(swiper, "current", current);
      document.layout_with_relevance();
      for item in &items {
        assert_eq!(value(&document, *item, "scroll-initial-target"), "none");
      }
      assert_eq!(
        document.scroll_offset(scroller(&document, swiper)),
        Vector2D::zero(),
        "{current:?}"
      );
    }
  }

  #[test]
  fn changing_current_turns_the_swiper_instantly() {
    let (mut document, swiper, _) = mode_swiper("normal", false, 3);
    document.set_attribute(swiper, "current", "1");
    document.layout_with_relevance();
    assert_eq!(
      document.scroll_offset(scroller(&document, swiper)),
      Vector2D::new(200.0, 0.0)
    );
    document.set_attribute(swiper, "current", "2");
    assert_eq!(
      pending(&mut document, swiper),
      Some((Vector2D::new(400.0, 0.0), ScrollBehavior::Instant))
    );
  }

  fn pending(
    document: &mut LynxDocument,
    swiper: NodeId,
  ) -> Option<(Vector2D<f32>, ScrollBehavior)> {
    let content = scroller(document, swiper);
    document.layout_with_relevance();
    document.requested_scroll(content)
  }

  #[test]
  fn the_shadow_tree_is_content_with_a_slot_then_the_indicator() {
    let mut document = document();
    let (swiper, items) = build(&mut document, "width: 200px; height: 100px", &[], 2);
    document.layout();
    let shadow = document.shadow_root(swiper).expect("constructed with one");
    let parts = document
      .get(shadow)
      .expect("a live shadow root")
      .child_ids()
      .to_vec();
    assert_eq!(parts.len(), 2);
    let [content, indicator] = [parts[0], parts[1]];
    assert_eq!(content, scroller(&document, swiper));
    for (part, id) in [(content, "content"), (indicator, "indicator")] {
      let node = document.get(part).expect("a live part");
      assert_eq!(node.tag_name(), Some("div"));
      assert_eq!(node.attribute("id").as_deref(), Some(id));
    }
    let slot = document.get(content).expect("live").child_ids()[0];
    assert_eq!(document.get(slot).expect("live").tag_name(), Some("slot"));
    assert_eq!(document.assigned_nodes(slot), items.as_slice());
    assert_eq!(display(&document, slot), Display::Contents);

    assert_eq!(document.get(swiper).expect("live").child_ids(), items);
    for item in &items {
      assert_eq!(document.get(*item).expect("live").parent_id(), Some(swiper));
    }
    let page = document.document_element().id();
    for selector in ["div", "slot", "#content", "#indicator", "x-swiper > *"] {
      let found = document
        .query_selector_all(page, selector)
        .expect("a valid selector");
      let expected = if selector == "x-swiper > *" {
        items.clone()
      } else {
        Vec::new()
      };
      assert_eq!(found, expected, "{selector}");
    }
    assert_eq!(
      document.scroll_box(swiper),
      None,
      "the host does not scroll"
    );
    assert!(document.scroll_box(content).is_some());
  }

  #[test]
  fn the_count_follows_the_element_children() {
    let mut document = document();
    let (swiper, items) = build(&mut document, "", &[], 0);
    document.layout();
    assert_eq!(value(&document, swiper, "--swiper-count"), "0");
    let items: Vec<_> = items
      .into_iter()
      .chain((0..4).map(|_| element_under(&mut document, swiper, SWIPER_ITEM_TAG, "")))
      .collect();
    element_under(&mut document, swiper, "view", "");
    let text = document.create_text_node("x");
    document.append_child(swiper, text);
    document.layout();
    assert_eq!(value(&document, swiper, "--swiper-count"), "5");
    let indicator = indicator(&document, swiper);
    assert_eq!(
      value(&document, indicator, "--swiper-count"),
      "5",
      "inherited"
    );
    document.remove_element(items[0]);
    document.drop_element(items[1]);
    document.layout();
    assert_eq!(value(&document, swiper, "--swiper-count"), "3");
  }

  #[test]
  fn the_strip_is_one_pitch_per_item_centred_on_the_main_axis() {
    for (vertical, count, length, rect_expected) in [
      (false, 0, "0px", (100.0, 82.0, 0.0, 10.0)),
      (false, 1, "13.44px", (100.0, 82.0, 13.0, 10.0)),
      (false, 5, "67.2px", (100.0, 82.0, 67.0, 10.0)),
      (true, 0, "0px", (182.0, 100.0, 10.0, 0.0)),
      (true, 1, "13.44px", (182.0, 100.0, 10.0, 13.0)),
      (true, 5, "67.2px", (182.0, 100.0, 10.0, 67.0)),
    ] {
      let (mut document, swiper, _) = mode_swiper("normal", vertical, count);
      if vertical {
        document.write_style(swiper, "width: 200px; height: 200px");
      }
      document.layout();
      let indicator = indicator(&document, swiper);
      let case = format!("vertical={vertical} count={count}");
      assert_eq!(display(&document, indicator), Display::Flex, "{case}");
      for (property, expected) in [
        ("position", "absolute"),
        ("z-index", "100"),
        ("pointer-events", "auto"),
      ] {
        assert_eq!(value(&document, indicator, property), expected, "{case}");
      }
      let (main, cross, repeat, transform) = if vertical {
        ("height", "width", "no-repeat, repeat-y", "translateY(-50%)")
      } else {
        ("width", "height", "no-repeat, repeat-x", "translateX(-50%)")
      };
      assert_eq!(value(&document, indicator, main), length, "{case}");
      assert_eq!(value(&document, indicator, cross), "9.6px", "{case}");
      assert_eq!(
        value(&document, indicator, "background-repeat"),
        repeat,
        "{case}"
      );
      assert_eq!(
        value(&document, indicator, "transform"),
        transform,
        "{case}"
      );
      assert_eq!(rect(&document, indicator), rect_expected, "{case}");
    }
  }

  #[test]
  fn the_dot_colours_come_from_the_attributes() {
    for (attributes, active, inactive) in [
      (vec![], "rgb(255, 255, 255)", "rgba(255, 255, 255, 0.3)"),
      (
        vec![
          ("indicator-color", "red"),
          ("indicator-active-color", "#0000ff"),
        ],
        "rgb(0, 0, 255)",
        "rgb(255, 0, 0)",
      ),
      (
        vec![
          ("indicator-color", "nonsense"),
          ("indicator-active-color", ""),
        ],
        "rgb(255, 255, 255)",
        "rgba(255, 255, 255, 0.3)",
      ),
    ] {
      let mut document = document();
      let (swiper, _) = build(&mut document, "width: 200px; height: 100px", &attributes, 3);
      document.layout();
      let image = value(&document, indicator(&document, swiper), "background-image");
      assert_eq!(
        image,
        format!(
          "radial-gradient(circle closest-side, {active} 0%, {active} 95%, \
                     rgba(0, 0, 0, 0) 105%), radial-gradient(circle closest-side, {inactive} 0%, \
                     {inactive} 95%, rgba(0, 0, 0, 0) 105%)"
        ),
        "{attributes:?}"
      );
    }
  }

  #[test]
  fn indicator_dots_hides_the_strip_unless_absent_or_true() {
    for (attribute, shown) in [
      (None, true),
      (Some("true"), true),
      (Some(""), false),
      (Some("false"), false),
      (Some("{{false}}"), false),
    ] {
      let mut document = document();
      let (swiper, _) = build(&mut document, "width: 200px; height: 100px", &[], 3);
      if let Some(attribute) = attribute {
        document.set_attribute(swiper, "indicator-dots", attribute);
      }
      document.layout();
      let expected = if shown { Display::Flex } else { Display::None };
      assert_eq!(
        display(&document, indicator(&document, swiper)),
        expected,
        "{attribute:?}"
      );
    }
  }

  fn active_offset(document: &LynxDocument, swiper: NodeId, vertical: bool) -> f32 {
    let property = if vertical {
      "background-position-y"
    } else {
      "background-position-x"
    };
    let positions = value(document, indicator(document, swiper), property);
    let (active, inactive) = positions.split_once(", ").expect("two layers");
    assert_eq!(inactive, "0px", "the inactive layer stays");
    active
      .strip_suffix("px")
      .and_then(|px| px.parse().ok())
      .unwrap_or_else(|| panic!("a px offset: {positions}"))
  }

  #[test]
  fn the_active_dot_sits_on_the_current_pages_dot() {
    const PITCH: f32 = 13.44;
    for vertical in [false, true] {
      for mode in ["normal", "carousel", "flat-coverflow"] {
        let (mut document, swiper, _) = mode_swiper(mode, vertical, 5);
        document.layout_with_relevance();
        let content = scroller(&document, swiper);
        let snaps = snap_points(&document, swiper, vertical);
        assert_eq!(snaps.len(), 5, "{mode}");
        for (k, snap) in snaps.into_iter().enumerate() {
          let to = if vertical {
            Vector2D::new(0.0, snap)
          } else {
            Vector2D::new(snap, 0.0)
          };
          document.scroll_to(content, to);
          document.advance_scroll_timelines(&[content]);
          document.layout_with_relevance();
          #[expect(clippy::cast_precision_loss, reason = "k < 5")]
          let expected = k as f32 * PITCH;
          let at = active_offset(&document, swiper, vertical);
          assert!(
            (at - expected).abs() < 0.01,
            "{mode} vertical={vertical} page {k}: {at} != {expected}"
          );
        }
      }
    }
  }

  #[test]
  fn a_hidden_strip_samples_nothing() {
    for hidden in [false, true] {
      let (mut document, swiper, _) = mode_swiper("normal", false, 3);
      if hidden {
        document.set_attribute(swiper, "indicator-dots", "false");
      }
      document.layout_with_relevance();
      let content = scroller(&document, swiper);
      document.scroll_to(content, Vector2D::new(400.0, 0.0));
      document.advance_scroll_timelines(&[content]);
      document.layout_with_relevance();
      let expected = if hidden { 0.0 } else { 2.0 * 13.44 };
      assert!(
        (active_offset(&document, swiper, false) - expected).abs() < 0.01,
        "hidden={hidden}"
      );
    }
  }

  fn main_axis(vertical: bool, offset: f32) -> Vector2D<f32> {
    if vertical {
      Vector2D::new(0.0, offset)
    } else {
      Vector2D::new(offset, 0.0)
    }
  }

  fn row(count: usize) -> (LynxDocument, NodeId, Vec<NodeId>) {
    let (mut document, swiper, items) = mode_swiper("normal", false, count);
    document.layout();
    (document, swiper, items)
  }

  #[test]
  fn scroll_to_lands_on_the_items_snap_position_in_every_mode() {
    for case in &GEOMETRY {
      for index in [1, 2] {
        let (mut document, swiper, _) = mode_swiper(case.mode, case.vertical, 3);
        document.layout();
        let params = format!(r#"{{"index":{index},"smooth":false}}"#);
        let label = format!("{} vertical={} index={index}", case.mode, case.vertical);
        assert_eq!(scroll_to(&mut document, swiper, &params), Ok(()), "{label}");
        let content = scroller(&document, swiper);
        let expected = main_axis(case.vertical, case.snaps[index]);
        assert_eq!(document.scroll_offset(content), expected, "{label}");
      }
    }
  }

  #[test]
  fn scroll_to_is_smooth_by_default() {
    let (mut document, swiper, _) = row(3);
    assert_eq!(scroll_to(&mut document, swiper, r#"{"index":2}"#), Ok(()));
    assert_eq!(
      document.scroll_offset(scroller(&document, swiper)),
      Vector2D::zero(),
      "a glide moves it"
    );
    assert_eq!(
      pending(&mut document, swiper),
      Some((Vector2D::new(400.0, 0.0), ScrollBehavior::Smooth))
    );
  }

  #[test]
  fn scroll_to_reads_smooth_with_javascript_truthiness() {
    for (smooth, behavior) in [
      ("true", ScrollBehavior::Smooth),
      ("1", ScrollBehavior::Smooth),
      ("\"no\"", ScrollBehavior::Smooth),
      ("{}", ScrollBehavior::Smooth),
      ("false", ScrollBehavior::Instant),
      ("0", ScrollBehavior::Instant),
      ("\"\"", ScrollBehavior::Instant),
      ("null", ScrollBehavior::Instant),
    ] {
      let (mut document, swiper, _) = row(3);
      let params = format!(r#"{{"index":1,"smooth":{smooth}}}"#);
      assert_eq!(
        scroll_to(&mut document, swiper, &params),
        Ok(()),
        "{smooth}"
      );
      let instant = behavior == ScrollBehavior::Instant;
      assert_eq!(
        document.scroll_offset(scroller(&document, swiper)),
        if instant {
          Vector2D::new(200.0, 0.0)
        } else {
          Vector2D::zero()
        },
        "{smooth}"
      );
      assert_eq!(
        pending(&mut document, swiper),
        Some((Vector2D::new(200.0, 0.0), behavior)),
        "{smooth}"
      );
    }
  }

  #[test]
  fn scroll_to_truncates_a_fraction_and_refuses_an_index_naming_no_item() {
    for (index, expected) in [("1.9", 200.0), ("-0.5", 0.0)] {
      let (mut document, swiper, _) = row(3);
      let content = scroller(&document, swiper);
      document.scroll_to(content, Vector2D::new(400.0, 0.0));
      let params = format!(r#"{{"index":{index},"smooth":false}}"#);
      assert_eq!(scroll_to(&mut document, swiper, &params), Ok(()), "{index}");
      assert_eq!(
        document.scroll_offset(content),
        Vector2D::new(expected, 0.0),
        "{index}"
      );
    }
    for index in ["3", "9", "-1", "1e308", "-1e308"] {
      let (mut document, swiper, _) = row(3);
      let content = scroller(&document, swiper);
      let params = format!(r#"{{"index":{index},"smooth":false}}"#);
      assert_eq!(
        scroll_to(&mut document, swiper, &params),
        Err(InvalidParams),
        "{index}"
      );
      assert_eq!(document.scroll_offset(content), Vector2D::zero(), "{index}");
      assert_eq!(document.requested_scroll(content), None, "{index}");
    }
  }

  #[test]
  fn scroll_to_refuses_params_without_a_numeric_index() {
    for params in [
      "{}",
      r#"{"index":"1"}"#,
      r#"{"index":null}"#,
      r#"{"index":true}"#,
      r#"{"smooth":false}"#,
      "null",
      "[1]",
      "1",
      "not json",
    ] {
      let (mut document, swiper, _) = row(3);
      let content = scroller(&document, swiper);
      assert_eq!(
        scroll_to(&mut document, swiper, params),
        Err(InvalidParams),
        "{params}"
      );
      assert_eq!(
        document.scroll_offset(content),
        Vector2D::zero(),
        "{params}"
      );
      assert_eq!(document.requested_scroll(content), None, "{params}");
    }
  }

  #[test]
  fn scroll_to_counts_element_children_only() {
    let mut document = document();
    let (swiper, _) = build(&mut document, "width: 200px; height: 100px", &[], 1);
    let text = document.create_text_node(" \n ");
    document.append_child(swiper, text);
    for _ in 0..2 {
      element_under(&mut document, swiper, SWIPER_ITEM_TAG, "");
    }
    document.layout();
    assert_eq!(
      scroll_to(&mut document, swiper, r#"{"index":2,"smooth":false}"#),
      Ok(())
    );
    assert_eq!(
      document.scroll_offset(scroller(&document, swiper)),
      Vector2D::new(400.0, 0.0)
    );
    assert_eq!(
      scroll_to(&mut document, swiper, r#"{"index":3,"smooth":false}"#),
      Err(InvalidParams),
      "three element children, whatever else the swiper holds"
    );
  }

  #[test]
  fn scroll_to_follows_the_items_scroll_margin() {
    for (mode, unmargined) in [("carousel", 160.0), ("flat-coverflow", 120.0)] {
      let (mut document, swiper, items) = mode_swiper(mode, false, 3);
      document.write_style(items[1], "scroll-margin-left: 10px");
      document.layout();
      let snap = snap_points(&document, swiper, false)[1];
      assert_eq!(
        snap,
        unmargined - if mode == "carousel" { 10.0 } else { 5.0 }
      );
      assert_eq!(
        scroll_to(&mut document, swiper, r#"{"index":1,"smooth":false}"#),
        Ok(()),
        "{mode}"
      );
      assert_eq!(
        document.scroll_offset(scroller(&document, swiper)),
        Vector2D::new(snap, 0.0),
        "{mode}"
      );
    }
  }

  #[test]
  fn scroll_to_aligns_as_the_items_own_scroll_snap_align() {
    for (align, expected) in [("none", 160.0), ("end", 80.0), ("center", 120.0)] {
      let (mut document, swiper, items) = mode_swiper("flat-coverflow", false, 3);
      document.write_style(items[1], &format!("scroll-snap-align: {align}"));
      document.layout();
      assert_eq!(rect(&document, items[1]), (160.0, 0.0, 120.0, 100.0));
      assert_eq!(
        scroll_to(&mut document, swiper, r#"{"index":1,"smooth":false}"#),
        Ok(()),
        "{align}"
      );
      assert_eq!(
        document.scroll_offset(scroller(&document, swiper)),
        Vector2D::new(expected, 0.0),
        "{align}"
      );
    }
  }

  #[test]
  fn scroll_to_on_a_swiper_with_no_box_moves_nothing() {
    let mut document = document();
    let (swiper, _) = build(&mut document, "display: none", &[], 3);
    document.layout();
    let content = scroller(&document, swiper);
    assert_eq!(
      scroll_to(&mut document, swiper, r#"{"index":1,"smooth":false}"#),
      Ok(())
    );
    assert_eq!(document.scroll_offset(content), Vector2D::zero());
    assert_eq!(document.requested_scroll(content), None);
  }

  #[test]
  fn scroll_to_counts_a_wrapper_which_has_no_box_to_scroll_to() {
    let mut document = document();
    let (swiper, _) = build(&mut document, "width: 200px; height: 100px", &[], 1);
    let wrapper = element_under(&mut document, swiper, "wrapper", "");
    element_under(&mut document, wrapper, SWIPER_ITEM_TAG, "");
    let last = element_under(&mut document, swiper, SWIPER_ITEM_TAG, "");
    document.layout();
    let content = scroller(&document, swiper);
    assert_eq!(
      scroll_to(&mut document, swiper, r#"{"index":1,"smooth":false}"#),
      Ok(())
    );
    assert_eq!(document.scroll_offset(content), Vector2D::zero());
    assert_eq!(document.requested_scroll(content), None);

    let (start, ..) = rect(&document, last);
    assert!(start > 0.0, "the last item lies past the first");
    assert_eq!(
      scroll_to(&mut document, swiper, r#"{"index":2,"smooth":false}"#),
      Ok(())
    );
    assert_eq!(document.scroll_offset(content), Vector2D::new(start, 0.0));
  }

  #[test]
  fn invoke_answers_scroll_to_and_nothing_else() {
    let (mut document, swiper, _) = row(3);
    let mut invoke = |name: &str, params: &str| {
      document.invoke_element_method(swiper, MethodCall { name, params })
    };
    assert_eq!(
      invoke("scrollTo", r#"{"index":1,"smooth":false}"#),
      MethodOutcome::Done
    );
    assert_eq!(
      invoke("scrollTo", r#"{"index":3}"#),
      MethodOutcome::Failed(MethodError::InvalidParams)
    );
    assert_eq!(
      invoke("scrollTo", "{}"),
      MethodOutcome::Failed(MethodError::InvalidParams)
    );
    for name in ["selectTab", "scrollBy", "scrollToNext", "getScrollInfo"] {
      assert_eq!(
        invoke(name, r#"{"index":1}"#),
        MethodOutcome::NotFound,
        "{name}"
      );
    }
    assert_eq!(
      document.scroll_offset(scroller(&document, swiper)),
      Vector2D::new(200.0, 0.0)
    );
  }

  fn turned(
    document: &mut LynxDocument,
    swiper: NodeId,
  ) -> Option<(Vector2D<f32>, ScrollBehavior)> {
    super::turn(document, swiper);
    let content = scroller(document, swiper);
    let requested = document.requested_scroll(content)?;
    document.scroll_to_with(content, requested.0, ScrollBehavior::Instant);
    document.layout_with_relevance();
    let _ = document.take_scroll_moves();
    Some(requested)
  }

  #[test]
  fn a_turn_goes_to_the_next_items_snap_position_and_stays_on_the_last() {
    for case in &GEOMETRY {
      let (mut document, swiper, _) = mode_swiper(case.mode, case.vertical, 3);
      document.layout_with_relevance();
      let [_, second, third] = case.snaps;
      let label = format!("{} vertical={}", case.mode, case.vertical);
      assert_eq!(
        turned(&mut document, swiper),
        Some((main_axis(case.vertical, second), ScrollBehavior::Smooth)),
        "{label}"
      );
      assert_eq!(
        turned(&mut document, swiper),
        Some((main_axis(case.vertical, third), ScrollBehavior::Smooth)),
        "{label}"
      );
      assert_eq!(turned(&mut document, swiper), None, "{label}: the last");
    }
  }

  #[test]
  fn a_turn_from_the_last_item_asks_for_the_first_only_when_circular() {
    for (circular, expected) in [("", Some(0.0)), ("true", Some(0.0)), ("false", None)] {
      let mut document = document();
      let (swiper, _) = build(
        &mut document,
        "width: 200px; height: 100px",
        &[("circular", circular)],
        3,
      );
      document.layout_with_relevance();
      document.scroll_to(scroller(&document, swiper), Vector2D::new(400.0, 0.0));
      assert_eq!(
        turned(&mut document, swiper).map(|(target, _)| target.x),
        expected,
        "circular={circular:?}"
      );
    }
  }

  #[test]
  fn a_turn_counts_from_the_nearest_item() {
    for (from, to) in [(90.0, 200.0), (110.0, 400.0), (100.0, 200.0)] {
      let (mut document, swiper, _) = row(3);
      document.scroll_to(scroller(&document, swiper), Vector2D::new(from, 0.0));
      assert_eq!(
        turned(&mut document, swiper).map(|(target, _)| target.x),
        Some(to),
        "from {from}"
      );
    }
  }

  #[test]
  fn smooth_scroll_makes_the_turn_instant() {
    for value in ["", "true", "false"] {
      let (mut document, swiper, _) = row(3);
      document.set_attribute(swiper, "smooth-scroll", value);
      document.layout_with_relevance();
      super::turn(&mut document, swiper);
      assert_eq!(
        document.scroll_offset(scroller(&document, swiper)),
        Vector2D::new(200.0, 0.0),
        "{value:?}"
      );
    }
  }

  #[test]
  fn a_turn_does_not_replace_a_scroll_a_script_asked_for() {
    let (mut document, swiper, _) = row(3);
    scroll_to(&mut document, swiper, r#"{"index":2}"#).expect("valid params");
    super::turn(&mut document, swiper);
    assert_eq!(
      pending(&mut document, swiper),
      Some((Vector2D::new(400.0, 0.0), ScrollBehavior::Smooth)),
      "the script's turn to the last item stands"
    );
  }

  #[test]
  fn a_swiper_with_no_box_or_no_items_turns_nothing() {
    let (mut document, swiper, _) = row(3);
    document.write_style(swiper, "display: none");
    document.layout_with_relevance();
    super::turn(&mut document, swiper);
    let content = scroller(&document, swiper);
    assert_eq!(document.requested_scroll(content), None);

    let (mut document, swiper, _) = row(0);
    super::turn(&mut document, swiper);
    let content = scroller(&document, swiper);
    assert_eq!(document.requested_scroll(content), None);
  }

  #[test]
  fn the_period_is_the_interval_in_milliseconds() {
    for (interval, milliseconds) in [
      (None, 5000),
      (Some(""), 5000),
      (Some("fast"), 5000),
      (Some("Infinity"), 5000),
      (Some("1000"), 1000),
      (Some("  250.5"), 250),
      (Some("2500ms"), 2500),
      (Some("1e3"), 1000),
      (Some("12e"), 12),
      (Some("0"), 4),
      (Some("-300"), 4),
      (Some("1e300"), 2_147_483_647),
    ] {
      assert_eq!(
        autoplay_period(interval).as_millis(),
        milliseconds,
        "{interval:?}"
      );
    }
  }

  fn due_in(autoplays: &Autoplays) -> Option<u64> {
    let now = ClockInstant::now();
    let deadline = autoplays.next_deadline()?;
    (0..=60_000).find(|&wait| now + Duration::from_millis(wait) >= deadline)
  }

  fn detached_swiper(attributes: &[(&str, &str)]) -> (LynxDocument, Autoplays, NodeId) {
    let (mut document, autoplays) = with_autoplays();
    let swiper = document.create_element(SWIPER_TAG);
    for (name, value) in attributes {
      document.set_attribute(swiper, name, value);
    }
    (document, autoplays, swiper)
  }

  #[test]
  fn autoplay_runs_from_connection_to_disconnection() {
    let (mut document, autoplays, swiper) = detached_swiper(&[("autoplay", "")]);
    assert_eq!(due_in(&autoplays), None, "not connected yet");
    let page = document.document_element().id();
    document.append_child(page, swiper);
    let due = due_in(&autoplays).expect("started on connection");
    assert!((4900..=5000).contains(&due), "one interval away, got {due}");

    document.remove_element(swiper);
    assert_eq!(due_in(&autoplays), None, "ended on disconnection");
    document.append_child(page, swiper);
    assert!(due_in(&autoplays).is_some(), "and started again");

    document.drop_light_subtree(swiper);
    assert_eq!(due_in(&autoplays), None, "a freed swiper keeps none");
  }

  #[test]
  fn a_swiper_without_autoplay_keeps_no_timer() {
    for attributes in [&[][..], &[("autoplay", "false")], &[("interval", "100")]] {
      let (mut document, autoplays, swiper) = detached_swiper(attributes);
      let page = document.document_element().id();
      document.append_child(page, swiper);
      assert_eq!(due_in(&autoplays), None, "{attributes:?}");
    }
  }

  #[test]
  fn a_change_of_autoplay_or_interval_starts_the_timer_over() {
    let (mut document, autoplays, swiper) = detached_swiper(&[]);
    let page = document.document_element().id();
    document.append_child(page, swiper);
    document.set_attribute(swiper, "interval", "60000");
    assert_eq!(due_in(&autoplays), None, "no autoplay yet");

    document.set_attribute(swiper, "autoplay", "true");
    let due = due_in(&autoplays).expect("started");
    assert!((59_900..=60_000).contains(&due), "got {due}");

    document.set_attribute(swiper, "interval", "1000");
    let due = due_in(&autoplays).expect("started over");
    assert!((900..=1000).contains(&due), "the new period, got {due}");

    document.remove_attribute(swiper, "interval");
    let due = due_in(&autoplays).expect("started over");
    assert!((4900..=5000).contains(&due), "the default, got {due}");
  }

  #[test]
  fn removing_autoplay_leaves_the_timer_running() {
    for stop in [None, Some("false")] {
      let (mut document, autoplays, swiper) =
        detached_swiper(&[("autoplay", ""), ("interval", "60000")]);
      let page = document.document_element().id();
      document.append_child(page, swiper);
      let armed = autoplays.next_deadline().expect("started");

      match stop {
        None => document.remove_attribute(swiper, "autoplay"),
        Some(value) => document.set_attribute(swiper, "autoplay", value),
      }
      assert_eq!(autoplays.next_deadline(), Some(armed), "{stop:?}: running");
      document.set_attribute(swiper, "interval", "100");
      assert_eq!(
        autoplays.next_deadline(),
        Some(armed),
        "{stop:?}: and at its old period"
      );
    }
  }

  #[test]
  fn a_run_turns_what_is_due_and_arms_the_next_turn() {
    let (mut document, autoplays) = with_autoplays();
    let (swiper, _) = build(
      &mut document,
      "width: 200px; height: 100px",
      &[("autoplay", ""), ("interval", "1000")],
      3,
    );
    document.layout_with_relevance();
    let content = scroller(&document, swiper);
    let armed = autoplays.next_deadline().expect("started");

    autoplays.run_due(&mut document, ClockInstant::now());
    assert_eq!(document.requested_scroll(content), None, "not due");
    assert_eq!(autoplays.next_deadline(), Some(armed));

    let late = armed + Duration::from_millis(30);
    autoplays.run_due(&mut document, late);
    assert_eq!(
      pending(&mut document, swiper),
      Some((Vector2D::new(200.0, 0.0), ScrollBehavior::Smooth)),
      "turned to the second item"
    );
    assert_eq!(
      autoplays.next_deadline(),
      Some(late + Duration::from_secs(1)),
      "one period after the run"
    );
  }

  use crate::link::event::EventDetail;

  use super::super::scroll_container::tests::{listen, scrolled};
  use super::super::test_support::{fields_heard, touched, with_component_events};
  use super::super::touch_count::{TOUCH_END, TOUCH_START};
  use super::super::{ComponentEvents, Field, PageConfig};
  use super::{CHANGE_EVENT, SCROLL_START_EVENT, SWIPER_SCROLL_END_EVENT, TRANSITION_EVENT};

  fn evented(attributes: &[(&str, &str)]) -> (LynxDocument, ComponentEvents, NodeId, Vec<NodeId>) {
    let (mut document, events) = with_component_events(PageConfig::default());
    let vertical = attributes.iter().any(|(name, _)| *name == "vertical");
    let style = if vertical {
      "width: 100px; height: 200px"
    } else {
      "width: 200px; height: 100px"
    };
    let (swiper, items) = build(&mut document, style, attributes, 3);
    document.layout();
    (document, events, swiper, items)
  }

  fn content_scroll_ended(document: &mut LynxDocument, swiper: NodeId) {
    let content = scroller(document, swiper);
    document.dispatch_element_event(content, "scrollend", &EventDetail::None, false, false);
  }

  fn x(offset: f32) -> Vector2D<f32> {
    Vector2D::new(offset, 0.0)
  }

  fn current(index: f64, dragged: bool) -> Vec<(&'static str, Field)> {
    vec![
      ("current", Field::Number(index)),
      ("isDragged", Field::Bool(dragged)),
    ]
  }

  #[test]
  fn a_swiper_with_no_listener_queues_nothing_and_still_tracks_its_item() {
    let (mut document, events, swiper, _) = evented(&[]);
    let content = scroller(&document, swiper);
    for offset in [100.0, 250.0, 400.0] {
      scrolled(&mut document, content, x(offset));
    }
    content_scroll_ended(&mut document, swiper);
    assert_eq!(fields_heard(&events, swiper), [], "nobody listens");

    listen(&mut document, swiper, CHANGE_EVENT);
    scrolled(&mut document, content, x(390.0));
    assert_eq!(fields_heard(&events, swiper), []);
    scrolled(&mut document, content, x(200.0));
    assert_eq!(
      fields_heard(&events, swiper),
      [(CHANGE_EVENT, current(1.0, false))]
    );
  }

  #[test]
  fn scrollstart_fires_once_per_run_of_scrolls() {
    let (mut document, events, swiper, _) = evented(&[]);
    let content = scroller(&document, swiper);
    listen(&mut document, swiper, SCROLL_START_EVENT);
    scrolled(&mut document, content, x(50.0));
    assert_eq!(
      fields_heard(&events, swiper),
      [(SCROLL_START_EVENT, current(0.0, false))]
    );
    scrolled(&mut document, content, x(150.0));
    scrolled(&mut document, content, x(200.0));
    assert_eq!(fields_heard(&events, swiper), [], "the same run");
    content_scroll_ended(&mut document, swiper);
    scrolled(&mut document, content, x(300.0));
    assert_eq!(
      fields_heard(&events, swiper),
      [(SCROLL_START_EVENT, current(1.0, false))],
      "a new run, from the item the last one changed to"
    );
  }

  #[test]
  fn change_fires_when_the_nearest_item_changes() {
    let (mut document, events, swiper, _) = evented(&[]);
    let content = scroller(&document, swiper);
    listen(&mut document, swiper, CHANGE_EVENT);
    for offset in [40.0, 99.0, 100.0] {
      scrolled(&mut document, content, x(offset));
    }
    assert_eq!(fields_heard(&events, swiper), [], "still nearest the first");
    scrolled(&mut document, content, x(101.0));
    assert_eq!(
      fields_heard(&events, swiper),
      [(CHANGE_EVENT, current(1.0, false))]
    );
    scrolled(&mut document, content, x(150.0));
    assert_eq!(fields_heard(&events, swiper), [], "a small move");
    scrolled(&mut document, content, x(400.0));
    scrolled(&mut document, content, x(390.0));
    assert_eq!(
      fields_heard(&events, swiper),
      [(CHANGE_EVENT, current(2.0, false))]
    );
  }

  #[test]
  fn the_connected_item_is_the_current_attribute() {
    for (value, first) in [("2", 2.0), ("2.5", 2.5), ("abc", 0.0), ("1e400", 0.0)] {
      let (mut document, events) = with_component_events(PageConfig::default());
      let swiper = document.create_element(SWIPER_TAG);
      document.write_style(swiper, "width: 200px; height: 100px");
      document.set_attribute(swiper, "current", value);
      for _ in 0..3 {
        element_under(&mut document, swiper, SWIPER_ITEM_TAG, "");
      }
      let page = document.document_element().id();
      document.append_child(page, swiper);
      document.layout();
      let content = scroller(&document, swiper);
      listen(&mut document, swiper, SCROLL_START_EVENT);
      listen(&mut document, swiper, CHANGE_EVENT);
      scrolled(&mut document, content, x(400.0));
      let mut expected = vec![(SCROLL_START_EVENT, current(first, false))];
      if first != 2.0 {
        expected.push((CHANGE_EVENT, current(2.0, false)));
      }
      assert_eq!(fields_heard(&events, swiper), expected, "current={value:?}");
    }
  }

  #[test]
  fn scrollend_reports_the_current_item_at_the_swiper() {
    let (mut document, events, swiper, _) = evented(&[]);
    let content = scroller(&document, swiper);
    listen(&mut document, swiper, SWIPER_SCROLL_END_EVENT);
    scrolled(&mut document, content, x(210.0));
    assert_eq!(fields_heard(&events, swiper), [], "no scrollend yet");
    content_scroll_ended(&mut document, swiper);
    assert_eq!(
      fields_heard(&events, swiper),
      [(
        SWIPER_SCROLL_END_EVENT,
        vec![("current", Field::Number(1.0))]
      )]
    );
    document.dispatch_element_event(
      swiper,
      SWIPER_SCROLL_END_EVENT,
      &EventDetail::None,
      false,
      true,
    );
    assert_eq!(fields_heard(&events, swiper), []);
  }

  #[test]
  fn transition_reports_the_contents_offset_at_each_scroll() {
    let (mut document, events, swiper, _) = evented(&[]);
    let content = scroller(&document, swiper);
    listen(&mut document, swiper, TRANSITION_EVENT);
    for offset in [30.0, 230.5] {
      scrolled(&mut document, content, x(offset));
      assert_eq!(
        fields_heard(&events, swiper),
        [(
          TRANSITION_EVENT,
          vec![
            ("dx", Field::Number(f64::from(offset))),
            ("dy", Field::Number(0.0)),
          ]
        )]
      );
    }
  }

  #[test]
  fn a_vertical_swiper_reads_its_y_offset() {
    let (mut document, events, swiper, _) = evented(&[("vertical", "")]);
    let content = scroller(&document, swiper);
    assert_eq!(snap_points(&document, swiper, true), [0.0, 200.0, 400.0]);
    listen(&mut document, swiper, CHANGE_EVENT);
    listen(&mut document, swiper, TRANSITION_EVENT);
    scrolled(&mut document, content, Vector2D::new(0.0, 210.0));
    assert_eq!(
      fields_heard(&events, swiper),
      [
        (CHANGE_EVENT, current(1.0, false)),
        (
          TRANSITION_EVENT,
          vec![("dx", Field::Number(0.0)), ("dy", Field::Number(210.0))]
        ),
      ]
    );
  }

  #[test]
  fn a_circular_swiper_reports_the_item_across_the_seam() {
    let (mut document, events, swiper, _) = evented(&[("circular", "")]);
    let content = scroller(&document, swiper);
    listen(&mut document, swiper, CHANGE_EVENT);
    scrolled(&mut document, content, x(400.0));
    assert_eq!(
      fields_heard(&events, swiper),
      [(CHANGE_EVENT, current(2.0, false))]
    );
    scrolled(&mut document, content, x(550.0));
    assert_eq!(
      document.scroll_offset(content),
      x(550.0),
      "the offset stands across the seam"
    );
    assert_eq!(
      fields_heard(&events, swiper),
      [(CHANGE_EVENT, current(0.0, false))]
    );

    let (mut document, events) = with_component_events(PageConfig::default());
    let (swiper, _) = build(
      &mut document,
      "width: 200px; height: 100px",
      &[("mode", "flat-coverflow"), ("circular", "")],
      3,
    );
    document.layout();
    let content = scroller(&document, swiper);
    assert_eq!(
      snap_points(&document, swiper, false),
      [80.0, 200.0, 320.0],
      "the first item's centre, -40, stands at 320 on the circle"
    );
    listen(&mut document, swiper, CHANGE_EVENT);
    scrolled(&mut document, content, x(320.0));
    assert_eq!(fields_heard(&events, swiper), [], "the first item");
    scrolled(&mut document, content, x(80.0));
    scrolled(&mut document, content, x(10.0));
    assert_eq!(
      fields_heard(&events, swiper),
      [
        (CHANGE_EVENT, current(1.0, false)),
        (CHANGE_EVENT, current(0.0, false)),
      ],
      "10 is 50 past the first item's position, -40, and 70 short of the second's"
    );
  }

  #[test]
  fn is_dragged_is_whether_a_finger_is_down() {
    let (mut document, events, swiper, items) = evented(&[]);
    let content = scroller(&document, swiper);
    listen(&mut document, swiper, SCROLL_START_EVENT);
    listen(&mut document, swiper, CHANGE_EVENT);
    touched(&mut document, items[0], TOUCH_START);
    scrolled(&mut document, content, x(150.0));
    assert_eq!(
      fields_heard(&events, swiper),
      [
        (SCROLL_START_EVENT, current(0.0, true)),
        (CHANGE_EVENT, current(1.0, true)),
      ]
    );
    touched(&mut document, items[0], TOUCH_END);
    scrolled(&mut document, content, x(350.0));
    assert_eq!(
      fields_heard(&events, swiper),
      [(CHANGE_EVENT, current(2.0, false))],
      "the finger lifted and the glide went on"
    );
  }

  #[test]
  fn a_scroller_inside_an_item_is_not_the_swipers() {
    let (mut document, events, swiper, items) = evented(&[]);
    let inner = element_under(
      &mut document,
      items[1],
      "scroll-view",
      "width: 100px; height: 50px",
    );
    element_under(
      &mut document,
      inner,
      "view",
      "height: 300px; flex-shrink: 0",
    );
    document.layout();
    listen(&mut document, swiper, SCROLL_START_EVENT);
    listen(&mut document, swiper, TRANSITION_EVENT);
    scrolled(&mut document, inner, Vector2D::new(0.0, 100.0));
    assert_eq!(fields_heard(&events, swiper), []);
  }
}
