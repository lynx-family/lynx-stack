// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Dispatch to the engine's own components: the walk this crate runs
//! itself, one step at a time, over the same path a script dispatch uses.
//!
//! A [`CustomElement`](crate::tree::custom::CustomElement) handler is Rust, it is owned by
//! this document, and it is already called from inside mutations this crate
//! runs. Handing the path up so the layer above can call back down per step
//! would buy nothing and cost a crossing per node. A script listener is the
//! other case: its callback lives in a realm, and the host must release the
//! document before it calls one. So the walk is here and the host drives it;
//! the host's per-step work and the components share one path, and one
//! order. All handlers are passive by default. Neither the
//! component nor host protocol needs to negotiate or return a default action.
//!
//! Whether an element's component hears an event is its definition's answer
//! alone (`observed_events`, the analogue of `observed_attributes`); a script
//! registration on the element changes nothing about it.
//!
//! The target hears an event once. The standard visits it in both passes
//! because each pass runs a different registration set; a component has one
//! `handle_event`, so the at-target capture step is skipped.
//!
//! The path is taken once, up front, and every hook runs with `&mut
//! Document`, so a handler may free nodes the rest of the path names:
//! liveness is re-checked per step, not per dispatch.
//!
//! A shadow root has no handler, yet a component listens there for its own
//! shadow tree's non-composed events, such as `slotchange`. So the step at
//! which such a path ends, its target's own shadow root, calls the host's
//! handler, with `element` and `currentTarget` both the host. Only that step,
//! so a host never hears one event twice. When the event also does not
//! bubble, the host's one delivery is [`EventPhase::Capturing`]: a handler
//! that filters on [`EventPhase::Bubbling`] never sees it.
//!
//! Each hook call is its own `[CEReactions]` scope, as a browser wraps every
//! listener invocation in one, so lifecycle callbacks run between listeners.
//! The scope is empty today, because every public mutation drains its own; it
//! makes "nothing a handler raised outlives its step" true by construction
//! rather than by inspecting every mutation method.

use std::rc::Rc;

use smallvec::SmallVec;

use super::{EventDetail, EventStep, EventSteps};
use crate::tree::custom::CustomElement;
use crate::tree::document::{Document, NodeId};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum EventPhase {
  Capturing = 1,
  AtTarget = 2,
  Bubbling = 3,
}

#[derive(Debug)]
pub struct ElementEvent<'a> {
  type_name: &'static str,
  detail: &'a EventDetail,
  target: NodeId,
  phase: EventPhase,
}

impl ElementEvent<'_> {
  #[must_use]
  pub fn type_name(&self) -> &'static str {
    self.type_name
  }

  #[must_use]
  pub fn detail(&self) -> &EventDetail {
    self.detail
  }

  #[must_use]
  pub fn target(&self) -> NodeId {
    self.target
  }

  #[must_use]
  pub fn phase(&self) -> EventPhase {
    self.phase
  }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct HostStep {
  pub node: NodeId,
  pub target: NodeId,
  pub capture: bool,
}

#[derive(Debug)]
pub struct EventWalk<'a> {
  steps: &'a EventSteps,
  at: usize,
  component_ran_at: Option<usize>,
  type_name: Option<&'static str>,
  listener_type_name: &'a str,
  detail: &'a EventDetail,
}

impl EventWalk<'_> {
  pub fn stop(&mut self) {
    self.at = self.steps.steps().len();
  }

  #[must_use]
  pub fn is_exhausted(&self) -> bool {
    self.at >= self.steps.steps().len()
  }
}

impl Document {
  pub fn dispatch_element_event(
    &mut self,
    target: NodeId,
    type_name: &'static str,
    detail: &EventDetail,
    bubbles: bool,
    composed: bool,
  ) {
    if !self.observes_event(type_name) || self.get(target).is_none() {
      return;
    }
    let steps = self.event_steps(target, bubbles, composed);
    self.dispatch_element_event_over(&steps, type_name, detail);
  }

  pub fn dispatch_focus_events(&mut self) {
    while self.has_focus_events() {
      for event in self.take_focus_events() {
        let detail = EventDetail::Focus {
          related_target: event.related_target,
        };
        let bubbles = event.kind.bubbles();
        self.dispatch_element_event(event.target, event.kind.name(), &detail, bubbles, false);
      }
    }
  }

  fn dispatch_element_event_over(
    &mut self,
    steps: &EventSteps,
    type_name: &'static str,
    detail: &EventDetail,
  ) {
    for &step in steps.steps() {
      if self.get(step.node).is_some()
        && let Some((element, handler)) = self.component_at(steps, type_name, step)
      {
        self.deliver_to_component(element, &*handler, type_name, detail, step);
      }
    }
  }

  #[must_use]
  pub fn observed_custom_element_event(&self, type_name: &str) -> Option<&'static str> {
    self.custom_elements_observed_event(type_name).copied()
  }

  #[must_use]
  pub fn event_walk<'a>(
    &self,
    steps: &'a EventSteps,
    type_name: &'a str,
    detail: &'a EventDetail,
  ) -> EventWalk<'a> {
    EventWalk {
      steps,
      at: 0,
      component_ran_at: None,
      type_name: self.observed_custom_element_event(type_name),
      listener_type_name: type_name,
      detail,
    }
  }

  pub fn advance_segment(&mut self, walk: &mut EventWalk<'_>) -> Option<SmallVec<[HostStep; 8]>> {
    self.advance_event_segment(
      walk.steps,
      &mut walk.at,
      &mut walk.component_ran_at,
      walk.type_name,
      walk.listener_type_name,
      walk.detail,
    )
  }

  pub fn advance_event_segment(
    &mut self,
    steps: &EventSteps,
    at: &mut usize,
    component_ran_at: &mut Option<usize>,
    type_name: Option<&'static str>,
    listener_type_name: &str,
    detail: &EventDetail,
  ) -> Option<SmallVec<[HostStep; 8]>> {
    let mut segment = SmallVec::new();
    while let Some(&step) = steps.steps().get(*at) {
      if self.get(step.node).is_none() || self.get(step.target).is_none() {
        *at += 1;
        continue;
      }
      if *component_ran_at != Some(*at)
        && let Some(type_name) = type_name
        && let Some((element, handler)) = self.component_at(steps, type_name, step)
      {
        if !segment.is_empty() {
          break;
        }
        *component_ran_at = Some(*at);
        self.deliver_to_component(element, &*handler, type_name, detail, step);
        continue;
      }
      if self.listener_runs_at(listener_type_name, step) {
        segment.push(HostStep {
          node: step.node,
          target: step.target,
          capture: step.capture,
        });
      }
      *at += 1;
    }
    (!segment.is_empty()).then_some(segment)
  }

  fn listener_runs_at(&self, name: &str, step: EventStep) -> bool {
    self
      .get(step.node)
      .is_some_and(|node| node.has_listeners() && !node.is_shadow_root())
      && self
        .listeners
        .id(name)
        .is_some_and(|id| self.listeners.runs_at_step(id, step.node, step.capture))
  }

  fn component_at(
    &self,
    steps: &EventSteps,
    type_name: &'static str,
    step: EventStep,
  ) -> Option<(NodeId, Rc<dyn CustomElement>)> {
    if step.node == step.target && step.capture {
      return None;
    }
    if let Some(handler) = self.custom_element_hearing(step.node, type_name) {
      return Some((step.node, handler));
    }
    let host = (steps.boundary == Some(step.node))
      .then(|| self.shadow_host(step.node))
      .flatten()?;
    let handler = self.custom_element_hearing(host, type_name)?;
    Some((host, handler))
  }

  fn deliver_to_component(
    &mut self,
    element: NodeId,
    handler: &dyn CustomElement,
    type_name: &'static str,
    detail: &EventDetail,
    step: EventStep,
  ) {
    let event = ElementEvent {
      type_name,
      detail,
      target: step.target,
      phase: if step.node == step.target {
        EventPhase::AtTarget
      } else if step.capture {
        EventPhase::Capturing
      } else {
        EventPhase::Bubbling
      },
    };
    let base = self.begin_reactions();
    handler.handle_event(self, element, &event);
    self.drain_reactions(base);
  }
}
