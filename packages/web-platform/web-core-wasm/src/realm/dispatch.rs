// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The event dispatch the realm has open. There is at most one: the engine's
//! program begins each in an entry of its own into the realm, and nothing a
//! listener calls begins another.
//!
//! The module never calls JavaScript (every call goes from JavaScript into
//! wasm and returns), so the engine's program drives each dispatch: it begins
//! one, asks for the next call's arguments, calls the realm's
//! `__WebCoreWasmDispatchEvent` with them, and hands back whether the
//! propagation was stopped. Between two of those wasm calls the realm runs
//! listeners, which call host members, so nothing here borrows the document
//! across a call: every method takes it as an argument, and [`DispatchRun`]
//! owns its event path, name and detail directly without self-referential
//! wrappers.

use web_core_engine::link::NodeId;
use web_core_engine::link::event::EventDetail;
use web_core_engine::lynx::page::dispatch::{
  Dispatch, DispatchDetail, DispatchRun, OwnedExtraValue,
};
use web_core_engine::lynx::page::value::HostArgument;
use web_core_engine::lynx::{ComponentEvent, Components, LynxDocument};

pub(crate) const LONG_PRESS: &str = "longpress";

#[derive(Debug)]
pub(crate) enum Payload {
  Routed(EventDetail),
  Fields(EventDetail, [(&'static str, HostArgument<'static>); 4]),
  Cloned,
}

#[derive(Debug)]
pub(crate) struct Event {
  pub(crate) target: NodeId,
  pub(crate) name: Box<str>,
  pub(crate) bubbles: bool,
  pub(crate) timestamp: f64,
  pub(crate) detail: Payload,
}

#[derive(Debug)]
struct Entry {
  run: DispatchRun,
  pending_folds_end: Option<bool>,
  posted: bool,
  finished: bool,
  long_press: bool,
}

#[derive(Debug, Default)]
pub(crate) struct Dispatches {
  open: Option<Entry>,
  long_press_heard: bool,
}

impl Dispatches {
  pub(crate) fn admits_press(
    &mut self,
    name: &str,
    after_long_press: bool,
    after_scroll: bool,
  ) -> bool {
    if name == LONG_PRESS {
      self.long_press_heard = false;
    }
    !(after_scroll || (after_long_press && self.long_press_heard))
  }

  pub(crate) fn begin(&mut self, document: &LynxDocument, event: Event) -> bool {
    let long_press = matches!(
      &event,
      Event { name, detail: Payload::Routed(EventDetail::Press { .. }), .. }
        if **name == *LONG_PRESS
    );
    let dispatch = Dispatch {
      target: event.target,
      name: &event.name,
      bubbles: event.bubbles,
      composed: true,
      timestamp: event.timestamp,
    };
    let detail = match event.detail {
      Payload::Routed(detail) => DispatchDetail::Routed {
        detail,
        extras: Vec::new(),
      },
      Payload::Fields(detail, fields) => DispatchDetail::Routed {
        detail,
        extras: fields
          .into_iter()
          .map(|(k, v)| (k, OwnedExtraValue::from(v)))
          .collect(),
      },
      Payload::Cloned => DispatchDetail::Cloned,
    };
    self.start_run(document, &dispatch, detail, long_press)
  }

  pub(crate) fn begin_component(
    &mut self,
    document: &LynxDocument,
    event: &ComponentEvent,
    timestamp: f64,
  ) -> bool {
    let Some(of) = Components::dispatch_of(document, event) else {
      return false;
    };
    let dispatch = Dispatch {
      target: of.target,
      name: of.name,
      bubbles: false,
      composed: of.composed,
      timestamp,
    };
    let extras = of
      .extras
      .into_iter()
      .map(|(k, v)| (k, OwnedExtraValue::from(v)))
      .collect();
    let detail = DispatchDetail::Routed {
      detail: EventDetail::None,
      extras,
    };
    self.start_run(document, &dispatch, detail, false)
  }

  fn start_run(
    &mut self,
    document: &LynxDocument,
    dispatch: &Dispatch<'_>,
    detail: DispatchDetail,
    long_press: bool,
  ) -> bool {
    let Some(run) = DispatchRun::start(document, dispatch, detail) else {
      return false;
    };
    self.open = Some(Entry {
      run,
      pending_folds_end: None,
      posted: false,
      finished: false,
      long_press,
    });
    true
  }

  pub(crate) fn next_call<R>(
    &mut self,
    document: &mut LynxDocument,
    write: impl FnOnce(&[HostArgument<'_>]) -> R,
  ) -> Option<R> {
    let entry = self.open.as_mut()?;
    if entry.finished || entry.posted {
      return None;
    }
    if let Some(segment) = entry.run.next_segment(document) {
      self.long_press_heard |= entry.long_press;
      let answer = write(&segment.arguments);
      entry.pending_folds_end = Some(segment.folds_end);
      return Some(answer);
    }
    entry.posted = true;
    let arguments = entry.run.post_call(document)?;
    Some(write(&arguments))
  }

  pub(crate) fn answer(&mut self, stopped: bool) {
    let Some(entry) = &mut self.open else {
      return;
    };
    let Some(folds_end) = entry.pending_folds_end.take() else {
      return;
    };
    if entry.run.answer(folds_end, stopped) {
      entry.finished = true;
    }
  }

  pub(crate) fn end(&mut self) {
    self.open = None;
  }

  #[cfg(test)]
  #[must_use]
  pub(crate) const fn is_open(&self) -> bool {
    self.open.is_some()
  }
}
