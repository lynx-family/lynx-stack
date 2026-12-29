// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The events a dispatch has open in the realm, one per nesting level.
//!
//! The module never calls JavaScript (every call goes from JavaScript into
//! wasm and returns), so the engine's program drives each dispatch: it begins one, asks for the next call's arguments, calls the
//! realm's `__WebCoreWasmDispatchEvent` with them, and hands back the outcome.
//! Between two of those wasm calls the realm runs listeners, which call host
//! members, so nothing here borrows the document across a call: every
//! method takes it as an argument, as `web_core_engine::lynx::page::dispatch::DispatchRun`
//! is written to be driven.
//!
//! A `DispatchRun` borrows the `DispatchPlan` it was started from, and the
//! plan borrows the event's name and detail. All of them live as long as the
//! dispatch, across many calls into the module, so each open dispatch keeps
//! them together in `self_cell` cells, each the owner of the next: the event,
//! the facts read from it, the plan, the run. A listener that dispatches an
//! event of its own opens a second entry above the first; its depth is the
//! entry's index, which is the nesting level `element-papi.ts` keeps its
//! events under.
//!
//! An event's payload is an `EventDetail` (an input event the
//! main thread reported), the realm's own synthetic event, an event a
//! component queued (`Components::dispatch_of` gives its target, name and
//! fields), or a value only JavaScript reads (the entries of an exposure
//! event). The last is planned as `DispatchDetail::Cloned` with `undefined`
//! in the value's place: the module holds no JavaScript value, so the binding
//! puts the value there in each call that opens the event.
//!
//! A `longpress` a listener on its path heard takes the place of the `tap` its
//! press makes, as in native Lynx, where a `global-bindEvent` listener does not
//! count either. Which `click` ends that press only the page knows, and says so
//! with the `tap`. `admits_press` puts that beside `long_press_heard`: whether
//! `next_call` gave the realm listeners for the last `longpress` the page
//! reported. A press that scrolled a container, or that stopped one, makes
//! neither a `longpress` nor a `tap`. The page knows it, since the press can
//! have been that of a view inside this one.
//!
//! After the segments run out, the realm is called once more when it still
//! has the event open or a `global-bindEvent` listener to run (`post_call`).
//! A call that threw is answered with the stop the throwing listener asked
//! for (`listenerErrorStop`), which is kept per entry.

use web_core_engine::link::NodeId;
use web_core_engine::link::event::EventDetail;
use web_core_engine::lynx::page::dispatch::{
  Dispatch, DispatchDetail, DispatchPlan, DispatchRun, OUTCOME_IMMEDIATE, OUTCOME_STOPPED, Segment,
};
use web_core_engine::lynx::page::value::HostArgument;
use web_core_engine::lynx::{ComponentEvent, Components, LynxDocument};

pub(crate) const LONG_PRESS: &str = "longpress";

#[derive(Debug)]
pub(crate) enum Payload {
  Routed(EventDetail),
  Fields(EventDetail, [(&'static str, HostArgument<'static>); 4]),
  Cloned,
  Dispatched,
}

#[derive(Debug)]
pub(crate) struct Event {
  pub(crate) target: NodeId,
  pub(crate) name: Box<str>,
  pub(crate) bubbles: bool,
  pub(crate) composed: bool,
  pub(crate) timestamp: f64,
  pub(crate) detail: Payload,
}

#[derive(Debug)]
enum Source {
  Event(Event),
  Component {
    event: ComponentEvent,
    timestamp: f64,
  },
}

#[derive(Debug)]
struct Facts<'a> {
  dispatch: Dispatch<'a>,
  detail: Detail<'a>,
}

#[derive(Debug)]
enum Detail<'a> {
  Routed(&'a EventDetail, Vec<(&'static str, HostArgument<'a>)>),
  Cloned,
  Dispatched,
}

impl<'a> Facts<'a> {
  fn of(source: &'a Source, document: &LynxDocument) -> Option<Self> {
    match source {
      Source::Event(event) => Some(Self {
        dispatch: Dispatch {
          target: event.target,
          name: &event.name,
          bubbles: event.bubbles,
          composed: event.composed,
          timestamp: event.timestamp,
        },
        detail: match &event.detail {
          Payload::Routed(detail) => Detail::Routed(detail, Vec::new()),
          Payload::Fields(detail, fields) => Detail::Routed(detail, fields.to_vec()),
          Payload::Cloned => Detail::Cloned,
          Payload::Dispatched => Detail::Dispatched,
        },
      }),
      Source::Component { event, timestamp } => {
        let of = Components::dispatch_of(document, event)?;
        Some(Self {
          dispatch: Dispatch {
            target: of.target,
            name: of.name,
            bubbles: false,
            composed: of.composed,
            timestamp: *timestamp,
          },
          detail: Detail::Routed(&EventDetail::None, of.extras.into_vec()),
        })
      }
    }
  }
}

self_cell::self_cell!(
    struct FactsCell {
        owner: Source,
        #[covariant]
        dependent: Facts,
    }
    impl {Debug}
);

#[derive(Debug)]
struct PlanParts<'a> {
  plan: DispatchPlan<'a>,
  detail: DispatchDetail<'a>,
}

self_cell::self_cell!(
    struct PlanCell {
        owner: FactsCell,
        #[covariant]
        dependent: PlanParts,
    }
    impl {Debug}
);

#[derive(Debug)]
struct Open<'p> {
  run: DispatchRun<'p>,
  pending: Option<Segment<'p>>,
  posted: bool,
  finished: bool,
}

self_cell::self_cell!(
    struct OpenDispatch {
        owner: PlanCell,
        #[not_covariant]
        dependent: Open,
    }
    impl {Debug}
);

#[derive(Debug)]
struct Entry {
  cell: OpenDispatch,
  error_stop: u32,
  long_press: bool,
}

#[derive(Debug, Default)]
pub(crate) struct DispatchStack {
  open: Vec<Entry>,
  long_press_heard: bool,
}

impl DispatchStack {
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
    self.open(document, Source::Event(event))
  }

  pub(crate) fn begin_component(
    &mut self,
    document: &LynxDocument,
    event: ComponentEvent,
    timestamp: f64,
  ) -> bool {
    self.open(document, Source::Component { event, timestamp })
  }

  fn open(&mut self, document: &LynxDocument, source: Source) -> bool {
    let depth = u32::try_from(self.open.len()).unwrap_or(u32::MAX);
    let long_press = matches!(
      &source,
      Source::Event(Event { name, detail: Payload::Routed(EventDetail::Press { .. }), .. })
        if **name == *LONG_PRESS
    );
    let Ok(facts) = FactsCell::try_new(source, |source| Facts::of(source, document).ok_or(()))
    else {
      return false;
    };
    let Ok(plan) = PlanCell::try_new(facts, |facts| {
      let facts = facts.borrow_dependent();
      let plan = DispatchPlan::new(document, &facts.dispatch).ok_or(())?;
      let detail = match &facts.detail {
        Detail::Routed(detail, extras) => DispatchDetail::Routed { detail, extras },
        Detail::Cloned => DispatchDetail::Cloned,
        Detail::Dispatched => DispatchDetail::Dispatched,
      };
      Ok::<_, ()>(PlanParts { plan, detail })
    }) else {
      return false;
    };
    let cell = OpenDispatch::new(plan, |plan| {
      let parts = plan.borrow_dependent();
      Open {
        run: parts.plan.start(document, depth, parts.detail),
        pending: None,
        posted: false,
        finished: false,
      }
    });
    self.open.push(Entry {
      cell,
      error_stop: 0,
      long_press,
    });
    true
  }

  pub(crate) fn next_call<R>(
    &mut self,
    document: &mut LynxDocument,
    write: impl FnOnce(&[HostArgument<'_>]) -> R,
  ) -> Option<R> {
    let entry = self.open.last_mut()?;
    let heard = &mut self.long_press_heard;
    let long_press = entry.long_press;
    entry.cell.with_dependent_mut(|_, open| {
      if open.finished || open.posted {
        return None;
      }
      if let Some(segment) = open.run.next_segment(document) {
        *heard |= long_press;
        let answer = write(&segment.arguments);
        open.pending = Some(segment);
        return Some(answer);
      }
      open.posted = true;
      let arguments = open.run.post_call(document)?;
      Some(write(&arguments))
    })
  }

  pub(crate) fn answer(&mut self, outcome: Option<u32>) {
    let Some(entry) = self.open.last_mut() else {
      return;
    };
    let stop = &mut entry.error_stop;
    entry.cell.with_dependent_mut(|_, open| {
      let Some(segment) = open.pending.take() else {
        return;
      };
      let outcome = outcome.ok_or_else(|| std::mem::take(stop));
      if open.run.answer(&segment, outcome) {
        open.finished = true;
      }
    });
  }

  pub(crate) fn error_stop(&mut self, immediate: bool) {
    if let Some(entry) = self.open.last_mut() {
      entry.error_stop = if immediate {
        OUTCOME_IMMEDIATE
      } else {
        OUTCOME_STOPPED
      };
    }
  }

  pub(crate) fn end(&mut self) {
    self.open.pop();
  }

  #[cfg(test)]
  #[must_use]
  pub(crate) fn depth(&self) -> usize {
    self.open.len()
  }
}
