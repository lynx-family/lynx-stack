// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The Rust side of `element-papi.ts`'s `dispatchHostEvent`: the walk of one
//! event over the document's listeners, segment by segment, and the one
//! encoding of the argument list each call into a realm receives.
//!
//! A runtime makes one call per segment of listeners, in the order the
//! document engine's event walk yields them (a component between two listeners
//! ends a segment), then one more call when the realm still has a JavaScript
//! event open or a `global-bindEvent` listener to run. Between two calls
//! JavaScript runs, and its listeners call back into the host: they add and
//! remove listeners and change the tree. So the run cannot hold the document
//! across a call. A [`DispatchRun`] holds what lives across the calls (the
//! steps, the walk, whether the realm has the event open), and borrows the
//! document only inside [`DispatchRun::next_segment`] and
//! [`DispatchRun::post_call`]; the runtime that owns the document drives it
//! and makes the calls.
//!
//! Each argument list starts with the mode: `DISPATCH_BEGIN` when the realm
//! has no event open for this dispatch yet, `DISPATCH_END` when the call is
//! its last (a segment folds the end in when nothing comes after it),
//! `DISPATCH_GLOBAL` when the call also runs the realm's global listeners.
//! The realm answers whether the propagation was stopped, which ends the walk;
//! the call that ends the dispatch is still made then.
//!
//! The detail encoding gives each kind of `EventDetail` that a card's
//! listener can hear a tag number and a fixed field order, which
//! `element-papi.ts` reads in the same order. An event whose payload no rule
//! in Rust reads (an exposure record) is `DispatchDetail::Cloned`: the last
//! argument is `undefined`, and the binding puts the JavaScript value in its
//! place.

use crate::link::event::{EventDetail, EventSteps, HostStep};
use crate::link::{Document, NodeId};
use smallvec::SmallVec;

use crate::lynx::page::element::packed_node_id;
use crate::lynx::page::value::HostArgument;

const DOCUMENT_LEVEL_EVENTS: [&str; 2] = ["keydown", "keyup"];

const DETAIL_POSITION: f64 = 0.0;
const DETAIL_EMPTY: f64 = 2.0;
const DETAIL_EXPOSURE: f64 = 3.0;
const DETAIL_KEY: f64 = 4.0;
const DETAIL_CLONED: f64 = 8.0;
const DETAIL_CONTENT_VISIBILITY: f64 = 10.0;
const DETAIL_ANIMATION: f64 = 11.0;
const DETAIL_PRESS: f64 = 12.0;

const MODIFIER_ALT: u8 = 1;
const MODIFIER_CTRL: u8 = 2;
const MODIFIER_META: u8 = 4;
const MODIFIER_SHIFT: u8 = 8;

pub const DISPATCH_BEGIN: u32 = 1;
const DISPATCH_END: u32 = 2;
const DISPATCH_GLOBAL: u32 = 4;

type Arguments<'a> = SmallVec<[HostArgument<'a>; 32]>;

#[derive(Debug)]
pub struct Dispatch<'a> {
  pub target: NodeId,
  pub name: &'a str,
  pub bubbles: bool,
  pub composed: bool,
  pub timestamp: f64,
}

#[derive(Clone, Debug)]
pub enum OwnedExtraValue {
  Undefined,
  Null,
  Boolean(bool),
  Number(f64),
  String(Box<str>),
}

impl<'a> From<HostArgument<'a>> for OwnedExtraValue {
  fn from(value: HostArgument<'a>) -> Self {
    match value {
      HostArgument::Undefined => Self::Undefined,
      HostArgument::Null => Self::Null,
      HostArgument::Boolean(flag) => Self::Boolean(flag),
      HostArgument::Number(number) => Self::Number(number),
      HostArgument::String(text) => Self::String(text.into()),
    }
  }
}

impl OwnedExtraValue {
  fn as_host_argument(&self) -> HostArgument<'_> {
    match self {
      Self::Undefined => HostArgument::Undefined,
      Self::Null => HostArgument::Null,
      Self::Boolean(flag) => HostArgument::Boolean(*flag),
      Self::Number(number) => HostArgument::Number(*number),
      Self::String(text) => HostArgument::String(text),
    }
  }
}

#[derive(Clone, Debug)]
pub enum DispatchDetail {
  Routed {
    detail: EventDetail,
    extras: Vec<(&'static str, OwnedExtraValue)>,
  },
  Cloned,
}

#[must_use]
fn registered_name(name: &str) -> Box<str> {
  if name.bytes().any(|byte| byte.is_ascii_uppercase()) {
    name.to_ascii_lowercase().into_boxed_str()
  } else {
    name.into()
  }
}

fn hears_at_target(document: &Document, target: NodeId, registered: &str) -> bool {
  document.get(target).is_some()
    && (document.observes_event(registered)
      || document.would_reach_listener(target, registered, false))
}

fn hears_globally(
  document: &Document,
  steps: &EventSteps,
  registered: &str,
  bubbles: bool,
) -> bool {
  if !bubbles {
    return false;
  }
  if DOCUMENT_LEVEL_EVENTS.contains(&registered) {
    document.has_global_listener(registered)
  } else {
    document.has_global_listener_on_path(steps, registered)
  }
}

#[must_use]
fn collect_target_pairs(
  document: &Document,
  steps: &EventSteps,
) -> SmallVec<[(NodeId, Option<NodeId>); 4]> {
  let mut pairs: SmallVec<[(NodeId, Option<NodeId>); 4]> = SmallVec::new();
  for step in steps.steps().iter().rev() {
    if !step.capture {
      continue;
    }
    let Some(node) = document.get(step.node) else {
      continue;
    };
    if node.is_shadow_root() {
      continue;
    }
    let Some(target_node) = document.get(step.target) else {
      continue;
    };
    if !pairs.iter().any(|&(id, _)| id == step.target) {
      pairs.push((step.target, target_node.parent_id()));
    }
  }
  pairs
}

#[derive(Debug)]
pub struct Segment<'p> {
  pub arguments: Arguments<'p>,
  pub folds_end: bool,
}

#[derive(Debug)]
pub struct DispatchRun {
  steps: EventSteps,
  name: Box<str>,
  registered: Box<str>,
  bubbles: bool,
  timestamp: f64,
  detail: DispatchDetail,
  at: usize,
  component_ran_at: Option<usize>,
  type_name: Option<&'static str>,
  opened: bool,
}

impl DispatchRun {
  #[must_use]
  pub fn start(document: &Document, event: &Dispatch<'_>, detail: DispatchDetail) -> Option<Self> {
    let &Dispatch {
      target,
      name,
      bubbles,
      composed,
      timestamp,
    } = event;
    let registered = registered_name(name);
    let heard = if bubbles || composed {
      document.get(target).is_some() && document.hears(&registered)
    } else {
      hears_at_target(document, target, &registered)
    };
    if !heard {
      return None;
    }
    let steps = document.event_steps(target, bubbles, composed);
    let type_name = document.observed_custom_element_event(&registered);
    Some(Self {
      steps,
      name: name.into(),
      registered,
      bubbles,
      timestamp,
      detail,
      at: 0,
      component_ran_at: None,
      type_name,
      opened: false,
    })
  }

  pub fn next_segment<'p>(&'p mut self, document: &mut Document) -> Option<Segment<'p>> {
    let heard = match &self.detail {
      DispatchDetail::Routed { detail, .. } => detail,
      DispatchDetail::Cloned => &EventDetail::None,
    };
    let segment = document.advance_event_segment(
      &self.steps,
      &mut self.at,
      &mut self.component_ran_at,
      self.type_name,
      &self.registered,
      heard,
    )?;
    Some(self.encode_segment(document, &segment))
  }

  pub fn answer(&mut self, folds_end: bool, stopped: bool) -> bool {
    if folds_end {
      return true;
    }
    self.opened = true;
    if stopped {
      self.at = self.steps.steps().len();
    }
    false
  }

  #[must_use]
  pub fn post_call(&self, document: &Document) -> Option<Arguments<'_>> {
    let needs_global = self.hears_globally(document);
    if !self.opened && !needs_global {
      return None;
    }
    let mut mode = DISPATCH_END;
    if !self.opened {
      mode |= DISPATCH_BEGIN;
    }
    if needs_global {
      mode |= DISPATCH_GLOBAL;
    }
    Some(self.encode_for(document, mode, &[]))
  }

  fn hears_globally(&self, document: &Document) -> bool {
    hears_globally(document, &self.steps, &self.registered, self.bubbles)
  }

  fn encode_segment(&self, document: &Document, steps: &[HostStep]) -> Segment<'_> {
    let folds_end = self.at >= self.steps.steps().len();
    let mut mode = 0;
    if !self.opened {
      mode |= DISPATCH_BEGIN;
    }
    if folds_end {
      mode |= DISPATCH_END;
      if self.hears_globally(document) {
        mode |= DISPATCH_GLOBAL;
      }
    }
    Segment {
      arguments: self.encode_for(document, mode, steps),
      folds_end,
    }
  }

  fn encode_for(&self, document: &Document, mode: u32, steps: &[HostStep]) -> Arguments<'_> {
    let (targets, detail) = if self.opened {
      (SmallVec::new(), None)
    } else {
      (
        collect_target_pairs(document, &self.steps),
        Some(&self.detail),
      )
    };
    encode_segment_call(
      mode,
      &self.name,
      self.bubbles,
      self.timestamp,
      &targets,
      steps,
      detail,
    )
  }
}

fn encode_segment_call<'a>(
  mode: u32,
  name: &'a str,
  bubbles: bool,
  timestamp: f64,
  targets: &[(NodeId, Option<NodeId>)],
  steps: &[HostStep],
  detail: Option<&'a DispatchDetail>,
) -> Arguments<'a> {
  let mut arguments = Arguments::new();
  arguments.push(HostArgument::Number(f64::from(mode)));
  arguments.push(HostArgument::String(name));
  arguments.push(HostArgument::Boolean(bubbles));
  arguments.push(HostArgument::Number(timestamp));
  #[expect(
    clippy::cast_precision_loss,
    reason = "target count on a path is well inside an f64's exact integers"
  )]
  arguments.push(HostArgument::Number(targets.len() as f64));
  for &(target_id, parent_id) in targets {
    arguments.push(HostArgument::Number(packed_node_id(target_id)));
    arguments.push(HostArgument::Number(parent_id.map_or(0.0, packed_node_id)));
  }
  #[expect(
    clippy::cast_precision_loss,
    reason = "segment step count is well inside an f64's exact integers"
  )]
  arguments.push(HostArgument::Number(steps.len() as f64));
  for step in steps {
    arguments.push(HostArgument::Number(packed_node_id(step.node)));
    arguments.push(HostArgument::Number(packed_node_id(step.target)));
    arguments.push(HostArgument::Number(f64::from(u8::from(step.capture))));
  }
  if let Some(detail) = detail {
    match detail {
      DispatchDetail::Routed { detail, extras } => {
        encode_owned_extras(extras, &mut arguments);
        encode_detail(detail, &mut arguments);
      }
      DispatchDetail::Cloned => {
        encode_owned_extras(&[], &mut arguments);
        arguments.push(HostArgument::Number(DETAIL_CLONED));
        arguments.push(HostArgument::Undefined);
      }
    }
  }
  arguments
}

fn encode_owned_extras<'a>(
  extras: &'a [(&'static str, OwnedExtraValue)],
  arguments: &mut Arguments<'a>,
) {
  #[expect(
    clippy::cast_precision_loss,
    reason = "a handful of extras, far inside an f64's integers"
  )]
  arguments.push(HostArgument::Number(extras.len() as f64));
  for (name, value) in extras {
    arguments.push(HostArgument::String(name));
    arguments.push(value.as_host_argument());
  }
}

fn pointer_type(device: crate::link::input::PointerKind) -> &'static str {
  match device {
    crate::link::input::PointerKind::Touch => "touch",
    crate::link::input::PointerKind::Pen => "pen",
    _ => "mouse",
  }
}

fn encode_detail<'a>(detail: &'a EventDetail, arguments: &mut Arguments<'a>) {
  let (position, delta, pointer, points): (_, _, _, &[crate::link::event::TouchPoint]) =
    match detail {
      EventDetail::Pointer {
        position,
        id,
        device,
        button,
        buttons,
      } => (
        *position,
        None,
        Some((*button, *buttons, *id, pointer_type(*device))),
        &[],
      ),
      EventDetail::Wheel { position, delta } => (*position, Some(*delta), None, &[]),
      EventDetail::Touch { position, points } => (*position, None, None, points),
      EventDetail::Press {
        position,
        client,
        page,
      } => {
        arguments.push(HostArgument::Number(DETAIL_PRESS));
        for point in [position, client, page] {
          arguments.push(HostArgument::Number(f64::from(point.x)));
          arguments.push(HostArgument::Number(f64::from(point.y)));
        }
        return;
      }
      EventDetail::Exposure => {
        arguments.push(HostArgument::Number(DETAIL_EXPOSURE));
        return;
      }
      EventDetail::Key {
        key,
        code,
        repeat,
        modifiers,
        text: _,
      } => {
        let mut bits = 0;
        for (held, bit) in [
          (modifiers.alt, MODIFIER_ALT),
          (modifiers.ctrl, MODIFIER_CTRL),
          (modifiers.meta, MODIFIER_META),
          (modifiers.shift, MODIFIER_SHIFT),
        ] {
          if held {
            bits |= bit;
          }
        }
        arguments.push(HostArgument::Number(DETAIL_KEY));
        arguments.push(HostArgument::String(key));
        arguments.push(HostArgument::String(code));
        arguments.push(HostArgument::Boolean(*repeat));
        arguments.push(HostArgument::Number(f64::from(bits)));
        return;
      }
      EventDetail::ContentVisibility { skipped } => {
        arguments.push(HostArgument::Number(DETAIL_CONTENT_VISIBILITY));
        arguments.push(HostArgument::Boolean(*skipped));
        return;
      }
      EventDetail::Animation { name } => {
        arguments.push(HostArgument::Number(DETAIL_ANIMATION));
        arguments.push(HostArgument::String(name));
        return;
      }
      _ => {
        arguments.push(HostArgument::Number(DETAIL_EMPTY));
        return;
      }
    };
  let number = |value: Option<f64>| value.map_or(HostArgument::Undefined, HostArgument::Number);
  arguments.push(HostArgument::Number(DETAIL_POSITION));
  arguments.push(HostArgument::Number(f64::from(position.x)));
  arguments.push(HostArgument::Number(f64::from(position.y)));
  arguments.push(number(delta.map(|delta| f64::from(delta.x))));
  arguments.push(number(delta.map(|delta| f64::from(delta.y))));
  arguments.push(number(pointer.map(|(button, ..)| f64::from(button))));
  arguments.push(number(pointer.map(|(_, buttons, ..)| f64::from(buttons))));
  arguments.push(number(pointer.map(|(_, _, id, _)| f64::from(id))));
  arguments.push(pointer.map_or(HostArgument::Undefined, |(.., kind)| {
    HostArgument::String(kind)
  }));
  for point in points {
    arguments.push(HostArgument::Number(f64::from(point.identifier)));
    arguments.push(HostArgument::Number(f64::from(point.position.x)));
    arguments.push(HostArgument::Number(f64::from(point.position.y)));
    arguments.push(HostArgument::Number(f64::from(point.flags)));
  }
}
