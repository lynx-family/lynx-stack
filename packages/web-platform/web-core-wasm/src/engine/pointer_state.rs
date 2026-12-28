// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! `:active` and `:hover` of the card's rules, from the pointer events the
//! view reports.
//!
//! A flush asks for a state by its name, which no event has, as `EnableEvent`
//! of the view, while some style data selects on the state
//! (`Document::depends_on_element_state`, one test per origin), and takes the
//! name back once none does. The view turns the name into the DOM events
//! the state follows (`ts/runtime/events.ts`), so a page with no such rule
//! attaches no listener and reports nothing for it.
//!
//! Which press is active is `web-core-engine`'s rule (`ActivePress`). A mouse keeps one pointer id. A
//! browser may fire no `pointerup` for a press (a context menu that opens at the press),
//! and it fires no second `pointerdown` while a button is held. So a
//! `pointerdown` of a pointer that is still down here cancels the press it
//! began first.
//!
//! A press that scrolled a container, or that stopped one, is no active press.
//! The document says so at the event itself (`scroll.rs`), which can be before
//! the view's report of the `pointerdown` is handled: `scrolled` keeps it.
//!
//! The browser decides what a pointer is over: the view names the node with
//! each `pointerover` and `pointerout`. There is one hovered node per document
//! and the last report wins.

use web_core_engine::link::ElementState;
use web_core_engine::link::input::{ActivePress, PointerId, PointerPhase};
use web_core_engine::link::scroll::PointerAnswer;

use super::Engine;
use crate::ops::NONE;

const ACTIVE: &str = ":active";
const HOVER: &str = ":hover";
const PRESS_PHASES: [PointerPhase; 3] =
  [PointerPhase::Down, PointerPhase::Up, PointerPhase::Cancel];

#[derive(Debug, Default)]
pub(super) struct PointerStates {
  press: Option<ActivePress>,
  hover: bool,
  pub(super) scrolled: Option<PointerId>,
}

impl Engine {
  pub(super) fn forward_pointer_states(&mut self) {
    let active = self.document.depends_on_element_state(ElementState::ACTIVE);
    if active != self.pointer_states.press.is_some() {
      self.pointer_states.press = active.then(ActivePress::default);
      if active {
        self.writer.enable_event(NONE, ACTIVE);
      } else {
        self.writer.disable_event(NONE, ACTIVE);
        self.document.set_active_target(None);
      }
    }
    let hover = self.document.depends_on_element_state(ElementState::HOVER);
    if hover != self.pointer_states.hover {
      self.pointer_states.hover = hover;
      if hover {
        self.writer.enable_event(NONE, HOVER);
      } else {
        self.writer.disable_event(NONE, HOVER);
        self.document.set_hover_target(None);
      }
    }
  }

  pub(crate) fn follow_press(
    &mut self,
    event: &str,
    pointer: PointerId,
    button: i16,
    target: Option<u32>,
  ) {
    let Some(press) = self.pointer_states.press.as_mut() else {
      return;
    };
    let Some(phase) = PRESS_PHASES
      .into_iter()
      .find(|phase| phase.event_name() == event)
    else {
      return;
    };
    let hit = target
      .filter(|_| self.pointer_states.scrolled != Some(pointer))
      .and_then(|wire| self.ids.node(wire));
    let lost = (phase == PointerPhase::Down)
      .then(|| press.on_pointer(None, pointer, PointerPhase::Cancel, button))
      .flatten();
    if let Some(change) = press.on_pointer(hit, pointer, phase, button).or(lost) {
      self.document.set_active_target(change.target);
    }
  }

  pub(super) fn end_scrolled_press(&mut self, pointer: PointerId, answer: PointerAnswer) {
    if !(answer.consumed || answer.stopped) || self.pointer_states.scrolled == Some(pointer) {
      return;
    }
    self.pointer_states.scrolled = Some(pointer);
    let press = self.pointer_states.press.as_mut();
    if let Some(change) = press.and_then(|press| press.end(pointer)) {
      self.document.set_active_target(change.target);
    }
  }

  pub(crate) fn follow_hover(&mut self, over: Option<u32>) {
    if self.pointer_states.hover {
      let node = over.and_then(|wire| self.ids.node(wire));
      self.document.set_hover_target(node);
    }
  }
}
