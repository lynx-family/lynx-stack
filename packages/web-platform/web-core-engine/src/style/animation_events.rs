// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The CSS animation and transition events of css-animations-2 §4.1 and
//! css-transitions-2 §7.1: an opt-in list a host drains and dispatches.
//!
//! The specifications define the events by comparing an animation's phase
//! and iteration with the ones of the last sample, so this module keeps
//! that last sample per animation and compares it wherever the driver has
//! just moved the states: after a tick's step and after a flush, before the
//! cancelled animations are dropped. Nothing in the driver has to say which
//! change it made.
//!
//! One pass that takes an animation from before its start to after its end
//! gives a start and an end, and one that passes several iterations gives
//! one iteration event, as the specification's table has it. An iteration
//! event is not given in the pass that ends the animation. Script
//! animations (`Element.animate()`) and scroll-driven animations give no
//! events; an animation that is paused before it ever ran gives its start
//! when it first runs. An element taken out of the document gives no
//! cancel event: its animations are dropped with it. Two more events a
//! browser gives are missing because Stylo's Servo driver never makes the
//! change: it starts no animation with a zero duration, and keeps the
//! animations of an element that becomes `display: none`.
//!
//! A host that does not tick every frame asks for the next instant at which
//! this comparison would find something ([`next_event_instant`]).
//!
//! The list holds facts and no `Event`: which names a listener is filed
//! under, and when the dispatch runs, are the host's.

use std::sync::Arc;

use rustc_hash::FxHashMap;
use stylo::servo::animation::{
  AnimationSetKey, AnimationState, ElementAnimationSet, KeyframesIterationState,
};

use crate::style::animation::{AnchoredAnimation, AnchoredKind};
use crate::style::curve_export::transition_end;
use crate::tree::document::{Document, NodeId};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AnimationEventKind {
  AnimationStart,
  AnimationIteration,
  AnimationEnd,
  AnimationCancel,
  TransitionRun,
  TransitionStart,
  TransitionEnd,
  TransitionCancel,
}

impl AnimationEventKind {
  #[must_use]
  pub const fn event_type(self) -> &'static str {
    match self {
      Self::AnimationStart => "animationstart",
      Self::AnimationIteration => "animationiteration",
      Self::AnimationEnd => "animationend",
      Self::AnimationCancel => "animationcancel",
      Self::TransitionRun => "transitionrun",
      Self::TransitionStart => "transitionstart",
      Self::TransitionEnd => "transitionend",
      Self::TransitionCancel => "transitioncancel",
    }
  }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AnimationEvent {
  pub node: NodeId,
  pub kind: AnimationEventKind,
  pub name: Arc<str>,
}

#[derive(Clone, Copy, PartialEq)]
enum Sample {
  Waiting,
  Active(f64),
  Ended,
}

struct Kinds {
  run: Option<AnimationEventKind>,
  start: AnimationEventKind,
  end: AnimationEventKind,
  cancel: AnimationEventKind,
}

const ANIMATION: Kinds = Kinds {
  run: None,
  start: AnimationEventKind::AnimationStart,
  end: AnimationEventKind::AnimationEnd,
  cancel: AnimationEventKind::AnimationCancel,
};

const TRANSITION: Kinds = Kinds {
  run: Some(AnimationEventKind::TransitionRun),
  start: AnimationEventKind::TransitionStart,
  end: AnimationEventKind::TransitionEnd,
  cancel: AnimationEventKind::TransitionCancel,
};

#[derive(Default)]
pub(crate) struct AnimationEvents {
  last: FxHashMap<AnchoredAnimation, Sample>,
  pending: Vec<AnimationEvent>,
}

impl AnimationEvents {
  pub(crate) fn observe(&mut self, node: NodeId, key: &AnimationSetKey, set: &ElementAnimationSet) {
    for animation in &set.animations {
      if animation.is_progress_driven() {
        continue;
      }
      let iteration = match animation.iteration_state {
        KeyframesIterationState::Infinite(current)
        | KeyframesIterationState::Finite(current, _) => current,
      };
      let entry = AnchoredAnimation {
        set: key.clone(),
        what: AnchoredKind::Keyframes(animation.name.clone()),
      };
      self.compare(
        node,
        entry,
        &animation.state,
        iteration,
        &ANIMATION,
        &|| Arc::from(&*animation.name),
      );
    }
    for transition in &set.transitions {
      let property = transition.property_animation.property_id();
      let entry = AnchoredAnimation {
        set: key.clone(),
        what: AnchoredKind::Transition(property.to_owned()),
      };
      self.compare(node, entry, &transition.state, 0.0, &TRANSITION, &|| {
        Arc::from(&*property.name())
      });
    }
  }

  fn compare(
    &mut self,
    node: NodeId,
    entry: AnchoredAnimation,
    state: &AnimationState,
    iteration: f64,
    kinds: &Kinds,
    name: &dyn Fn() -> Arc<str>,
  ) {
    let last = self
      .last
      .get(&entry)
      .copied()
      .filter(|last| *last != Sample::Ended || *state == AnimationState::Finished);
    let next = match state {
      AnimationState::Canceled => {
        if self
          .last
          .remove(&entry)
          .is_some_and(|last| last != Sample::Ended)
        {
          self.push(node, kinds.cancel, name());
        }
        return;
      }
      AnimationState::Pending | AnimationState::Paused(_) => last.unwrap_or(Sample::Waiting),
      AnimationState::Running => Sample::Active(iteration),
      AnimationState::Finished => Sample::Ended,
    };
    if last == Some(next) {
      return;
    }
    if last.is_none()
      && let Some(run) = kinds.run
    {
      self.push(node, run, name());
    }
    match (last, next) {
      (Some(Sample::Active(_)), Sample::Active(_)) => {
        self.push(node, AnimationEventKind::AnimationIteration, name());
      }
      (_, Sample::Active(_)) => self.push(node, kinds.start, name()),
      (last, Sample::Ended) => {
        if !matches!(last, Some(Sample::Active(_))) {
          self.push(node, kinds.start, name());
        }
        self.push(node, kinds.end, name());
      }
      (_, Sample::Waiting) => {}
    }
    self.last.insert(entry, next);
  }

  fn push(&mut self, node: NodeId, kind: AnimationEventKind, name: Arc<str>) {
    self.pending.push(AnimationEvent { node, kind, name });
  }

  pub(crate) fn forget(&mut self, ids: &[NodeId]) {
    self
      .last
      .retain(|entry, _| !ids.iter().any(|id| id.arena_key() == entry.set.node.0));
  }
}

pub(crate) fn next_event_instant(set: &ElementAnimationSet) -> Option<f64> {
  let animations = set
    .animations
    .iter()
    .filter(|animation| !animation.is_progress_driven())
    .filter_map(|animation| match animation.state {
      AnimationState::Pending => Some(animation.started_at),
      AnimationState::Running => Some(animation.duration.mul_add(
        animation.current_iteration_end_progress(),
        animation.started_at,
      )),
      _ => None,
    });
  let transitions = set
    .transitions
    .iter()
    .filter_map(|transition| match transition.state {
      AnimationState::Pending => Some(transition.start_time),
      AnimationState::Running => Some(transition_end(transition)),
      _ => None,
    });
  animations.chain(transitions).reduce(f64::min)
}

impl Document {
  pub fn start_animation_event_reporting(&mut self) {
    let output = &mut self.animations_mut().output;
    output.events.get_or_insert_default();
    output.forget_wake();
  }

  #[must_use]
  pub fn take_animation_events(&mut self) -> Vec<AnimationEvent> {
    self
      .animations_mut()
      .output
      .events
      .as_mut()
      .map(|events| std::mem::take(&mut events.pending))
      .unwrap_or_default()
  }
}

#[cfg(test)]
mod tests {
  use super::AnimationEventKind::{
    AnimationCancel, AnimationEnd, AnimationIteration, AnimationStart, TransitionCancel,
    TransitionEnd, TransitionRun, TransitionStart,
  };
  use super::{AnimationEventKind, Document};
  use crate::test_common::Doc;
  use crate::tree::document::NodeId;

  const CSS: &str = "
        page { display: flex; width: 800px; height: 600px; }
        .card { width: 100px; height: 100px; }
        @keyframes fade { from { opacity: 1; } to { opacity: 0; } }";

  fn card(inline: &str) -> (Doc, NodeId) {
    let mut doc = Doc::with_css(CSS);
    doc.dom.start_animation_event_reporting();
    let root = doc.root;
    let card = doc.el(root, "view.card");
    doc.set_inline(card, inline);
    doc.flush();
    (doc, card)
  }

  fn taken(document: &mut Document, node: NodeId, name: &str) -> Vec<AnimationEventKind> {
    document
      .take_animation_events()
      .into_iter()
      .map(|event| {
        assert_eq!((event.node, &*event.name), (node, name));
        event.kind
      })
      .collect()
  }

  fn at(doc: &mut Doc, now: f64) {
    doc.dom.advance_animations(now);
    doc.flush();
  }

  #[test]
  fn an_animation_gives_its_start_each_iteration_and_its_end() {
    let (mut doc, card) = card("animation: fade 1s linear 2 forwards");
    assert_eq!(taken(&mut doc.dom, card, "fade"), []);
    at(&mut doc, 0.0);
    assert_eq!(taken(&mut doc.dom, card, "fade"), [AnimationStart]);
    at(&mut doc, 0.5);
    assert_eq!(taken(&mut doc.dom, card, "fade"), []);
    at(&mut doc, 1.5);
    assert_eq!(taken(&mut doc.dom, card, "fade"), [AnimationIteration]);
    at(&mut doc, 2.5);
    assert_eq!(taken(&mut doc.dom, card, "fade"), [AnimationEnd]);
    doc.set_inline(card, "");
    doc.flush();
    assert_eq!(
      taken(&mut doc.dom, card, "fade"),
      [],
      "an ended animation is not cancelled"
    );
  }

  #[test]
  fn one_pass_over_a_whole_animation_gives_its_start_and_its_end() {
    let (mut doc, card) = card("animation: fade 1s linear -5s");
    at(&mut doc, 0.0);
    assert_eq!(
      taken(&mut doc.dom, card, "fade"),
      [AnimationStart, AnimationEnd]
    );
    at(&mut doc, 1.0);
    assert_eq!(taken(&mut doc.dom, card, "fade"), []);
  }

  #[test]
  fn a_cancelled_animation_gives_a_cancel_and_a_new_one_starts_again() {
    let (mut doc, card) = card("animation: fade 10s linear");
    at(&mut doc, 0.0);
    at(&mut doc, 1.0);
    assert_eq!(taken(&mut doc.dom, card, "fade"), [AnimationStart]);
    doc.set_inline(card, "");
    doc.flush();
    assert_eq!(taken(&mut doc.dom, card, "fade"), [AnimationCancel]);
    doc.set_inline(card, "animation: fade 10s linear");
    doc.flush();
    at(&mut doc, 2.0);
    assert_eq!(taken(&mut doc.dom, card, "fade"), [AnimationStart]);
  }

  #[test]
  fn a_transition_gives_run_start_and_end_and_a_retarget_cancels_it() {
    const EASED: &str = "transition: opacity 1s linear 1s";
    let (mut doc, card) = card(&format!("opacity: 1; {EASED}"));
    doc.set_inline(card, &format!("opacity: 0; {EASED}"));
    doc.flush();
    at(&mut doc, 0.0);
    assert_eq!(taken(&mut doc.dom, card, "opacity"), [TransitionRun]);
    at(&mut doc, 1.5);
    assert_eq!(taken(&mut doc.dom, card, "opacity"), [TransitionStart]);
    doc.set_inline(card, &format!("opacity: 1; {EASED}"));
    doc.flush();
    assert_eq!(
      taken(&mut doc.dom, card, "opacity"),
      [TransitionCancel, TransitionRun]
    );
    at(&mut doc, 1.5);
    at(&mut doc, 2.6);
    at(&mut doc, 9.0);
    assert_eq!(
      taken(&mut doc.dom, card, "opacity"),
      [TransitionStart, TransitionEnd]
    );
    doc.set_inline(card, &format!("opacity: 0; {EASED}"));
    doc.flush();
    assert_eq!(taken(&mut doc.dom, card, "opacity"), [TransitionRun]);
  }
}
