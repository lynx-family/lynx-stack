// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The steps of an event dispatch, for the engine's program to drive
//! (`crate::realm::DispatchStack`): begin one, take each call's arguments,
//! hand back what the realm's `__WebCoreWasmDispatchEvent` answered, end it.
//!
//! A routed event is one the main thread reported on a drawn node, with the
//! facts of the DOM event it saw: its target is the node's wire number, and
//! its payload one `EventDetail` shape per kind of input (a
//! press for `tap` and `longpress`, a pointer, a wheel, a touch, a key), built here from
//! primitives in the order `element-papi.ts` reads them to shape the Lynx
//! event. A key event whose target is outside the view is aimed at
//! the page element, so only `global-bindEvent` listeners and the page's
//! own hear it. A cloned event (the exposure records' own) carries its
//! `detail` as a JavaScript value that Rust never reads: the dispatch is
//! planned with a placeholder, and this module puts the value into each call
//! that opens the event, the last argument of a call whose mode has
//! `DISPATCH_BEGIN`. `details` keeps one entry per open dispatch, beside the
//! realm's stack.
//!
//! An exposure event (`uiappear`, `uidisappear`) carries no payload:
//! `element-papi.ts` reads the exposure attributes off the target. A node the
//! card has taken out of the document hears none, as an element out of
//! web-core's shadow root hears none: the main thread knows only that the
//! node lost its box, so the document decides here.
//!
//! A `longpress` is reported some time after its pointer went down. Nobody hears
//! one whose target has left the page since, as in native Lynx.
//!
//! The events the engine itself raises wait in `document_events` until the
//! program begins them one by one in an entry of their own, since what raises
//! them can run inside a listener: a component's (`Components::events`, a
//! text's `layout` among them), `layoutchange` for a box that changed its
//! size, an animation's or a transition's, and
//! `contentvisibilityautostatechange`, since the engine decides which
//! contents it skips. The browser's event of that name tells when it stops
//! drawing and is never listened for. A component event whose fields read
//! the layout lays the document out first.
//!
//! `followHover` and `followPress` set `:hover` and `:active` from a reported
//! pointer event (`src/engine/pointer_state.rs`). The program calls the first
//! before the event's dispatch and the second after it,
//! and neither depends on whether anything hears the event.
//!
//! A synthetic event is the realm's own `__DispatchEvent`, through the
//! `dispatchEvent` host member, on a node number, which this one realm walks
//! as the event it left pending.
//!
//! The arguments are `web_core_engine::lynx::page::dispatch`'s encoding, converted value by
//! value into a JavaScript array.

use std::sync::Arc;

use wasm_bindgen::JsValue;
use wasm_bindgen::prelude::{JsError, wasm_bindgen};
use web_core_engine::link::event::{EventDetail, TouchPoint};
use web_core_engine::link::input::{Modifiers, PointerKind};
use web_core_engine::link::{
  AnimationEvent, CONTENT_VISIBILITY_AUTO_STATE_CHANGE, ContentVisibilityChange, NodeId, Point2D,
  Vector2D,
};
use web_core_engine::lynx::page::dispatch::{DISPATCH_BEGIN, decode_outcome};
use web_core_engine::lynx::page::element::{parse_node_id_f64, validate_live_element};
use web_core_engine::lynx::page::value::HostArgument;
use web_core_engine::lynx::{ComponentEvent, Components, LAYOUT_CHANGE_EVENT};

use super::{Engine, host};
use crate::engine::RunOffset;
use crate::realm::{Event, LONG_PRESS, Payload};

fn value(argument: &HostArgument<'_>) -> JsValue {
  match *argument {
    HostArgument::Number(number) => JsValue::from_f64(number),
    HostArgument::String(text) => JsValue::from_str(text),
    HostArgument::Boolean(flag) => JsValue::from_bool(flag),
    HostArgument::Null => JsValue::NULL,
    HostArgument::Undefined => JsValue::UNDEFINED,
  }
}

pub(super) fn pointer_kind(name: &str) -> PointerKind {
  match name {
    "touch" => PointerKind::Touch,
    "pen" => PointerKind::Pen,
    _ => PointerKind::Mouse,
  }
}

#[derive(Debug)]
pub(super) enum DocumentEvent {
  Component(ComponentEvent),
  Resized { target: NodeId, host: NodeId },
  Animation(AnimationEvent),
  Skipping(ContentVisibilityChange),
}

impl Engine {
  fn in_page(&self, wire: u32) -> bool {
    self
      .inner
      .node_of(wire)
      .is_some_and(|node| self.inner.document().is_connected(node))
  }

  fn begin_routed(
    &mut self,
    name: &str,
    target: Option<u32>,
    bubbles: bool,
    timestamp: f64,
    detail: Payload,
    cloned: Option<JsValue>,
  ) -> bool {
    let target = match target {
      Some(wire) => self.inner.node_of(wire),
      None => Some(self.inner.document().document_element().id()),
    };
    target.is_some_and(|target| self.begin_at(target, name, bubbles, timestamp, detail, cloned))
  }

  fn begin_at(
    &mut self,
    target: NodeId,
    name: &str,
    bubbles: bool,
    timestamp: f64,
    detail: Payload,
    cloned: Option<JsValue>,
  ) -> bool {
    let event = Event {
      target,
      name: Box::from(name),
      bubbles,
      composed: true,
      timestamp,
      detail,
    };
    let begun = self.realm.dispatches().begin(self.inner.document(), event);
    if begun {
      self.details.push(cloned);
    }
    begun
  }

  fn begin_component(&mut self, event: ComponentEvent, timestamp: f64) -> bool {
    if Components::reads_layout(self.inner.document(), &event) {
      self.inner.document_mut().layout();
    }
    let begun = self
      .realm
      .dispatches()
      .begin_component(self.inner.document(), event, timestamp);
    if begun {
      self.details.push(None);
    }
    begun
  }
}

#[wasm_bindgen]
impl Engine {
  #[wasm_bindgen(js_name = beginPressEvent)]
  #[expect(
    clippy::too_many_arguments,
    reason = "one primitive per member of the DOM event, as the boundary takes primitives"
  )]
  pub fn begin_press_event(
    &mut self,
    name: &str,
    target: u32,
    bubbles: bool,
    x: f32,
    y: f32,
    client_x: f32,
    client_y: f32,
    page_x: f32,
    page_y: f32,
    after_long_press: bool,
    after_scroll: bool,
    timestamp: f64,
  ) -> bool {
    if !self
      .realm
      .dispatches()
      .admits_press(name, after_long_press, after_scroll)
      || (name == LONG_PRESS && !self.in_page(target))
    {
      return false;
    }
    let detail = EventDetail::Press {
      position: Point2D::new(x, y),
      client: Point2D::new(client_x, client_y),
      page: Point2D::new(page_x, page_y),
    };
    self.begin_routed(
      name,
      Some(target),
      bubbles,
      timestamp,
      Payload::Routed(detail),
      None,
    )
  }

  #[wasm_bindgen(js_name = beginPointerEvent)]
  #[expect(
    clippy::too_many_arguments,
    reason = "one primitive per member of the DOM event, as the boundary takes primitives"
  )]
  pub fn begin_pointer_event(
    &mut self,
    name: &str,
    target: u32,
    bubbles: bool,
    x: f32,
    y: f32,
    button: i16,
    buttons: u16,
    pointer_id: u32,
    pointer_type: &str,
    timestamp: f64,
  ) -> bool {
    let detail = EventDetail::Pointer {
      position: Point2D::new(x, y),
      id: pointer_id,
      device: pointer_kind(pointer_type),
      button,
      buttons,
    };
    self.begin_routed(
      name,
      Some(target),
      bubbles,
      timestamp,
      Payload::Routed(detail),
      None,
    )
  }

  #[wasm_bindgen(js_name = followHover)]
  pub fn follow_hover(&mut self, over: Option<u32>) {
    self.inner.follow_hover(over);
  }

  #[wasm_bindgen(js_name = followPress)]
  pub fn follow_press(&mut self, name: &str, pointer_id: u32, button: i16, target: Option<u32>) {
    self.inner.follow_press(name, pointer_id, button, target);
  }

  #[wasm_bindgen(js_name = beginWheelEvent)]
  pub fn begin_wheel_event(
    &mut self,
    name: &str,
    target: u32,
    bubbles: bool,
    x: f32,
    y: f32,
    delta_x: f32,
    delta_y: f32,
    timestamp: f64,
  ) -> bool {
    let detail = EventDetail::Wheel {
      position: Point2D::new(x, y),
      delta: Vector2D::new(delta_x, delta_y),
    };
    self.begin_routed(
      name,
      Some(target),
      bubbles,
      timestamp,
      Payload::Routed(detail),
      None,
    )
  }

  #[wasm_bindgen(js_name = beginTouchEvent)]
  pub fn begin_touch_event(
    &mut self,
    name: &str,
    target: u32,
    bubbles: bool,
    x: f32,
    y: f32,
    points: &[f64],
    timestamp: f64,
  ) -> bool {
    #[expect(
      clippy::cast_possible_truncation,
      clippy::cast_sign_loss,
      reason = "a touch identifier and its list flags are small non-negative integers"
    )]
    let points = points
      .as_chunks::<4>()
      .0
      .iter()
      .map(|&[identifier, x, y, flags]| TouchPoint {
        identifier: identifier as u32,
        position: Point2D::new(x as f32, y as f32),
        flags: flags as u8,
      })
      .collect();
    let detail = EventDetail::Touch {
      position: Point2D::new(x, y),
      points,
    };
    self.begin_routed(
      name,
      Some(target),
      bubbles,
      timestamp,
      Payload::Routed(detail),
      None,
    )
  }

  #[wasm_bindgen(js_name = beginKeyEvent)]
  #[expect(
    clippy::fn_params_excessive_bools,
    reason = "the four modifier booleans `KeyboardEvent` reports"
  )]
  #[expect(
    clippy::too_many_arguments,
    reason = "one primitive per member of the DOM event, as the boundary takes primitives"
  )]
  pub fn begin_key_event(
    &mut self,
    name: &str,
    target: Option<u32>,
    key: &str,
    code: &str,
    repeat: bool,
    alt: bool,
    ctrl: bool,
    meta: bool,
    shift: bool,
    timestamp: f64,
  ) -> bool {
    let detail = EventDetail::Key {
      key: Arc::from(key),
      code: Arc::from(code),
      repeat,
      modifiers: Modifiers {
        alt,
        ctrl,
        meta,
        shift,
      },
      text: None,
    };
    self.begin_routed(name, target, true, timestamp, Payload::Routed(detail), None)
  }

  #[wasm_bindgen(js_name = beginClonedEvent)]
  pub fn begin_cloned_event(
    &mut self,
    name: &str,
    target: u32,
    bubbles: bool,
    detail: JsValue,
    timestamp: f64,
  ) -> bool {
    self.begin_routed(
      name,
      Some(target),
      bubbles,
      timestamp,
      Payload::Cloned,
      Some(detail),
    )
  }

  #[wasm_bindgen(js_name = beginExposureEvent)]
  pub fn begin_exposure_event(&mut self, name: &str, target: u32, timestamp: f64) -> bool {
    self.in_page(target)
      && self.begin_routed(
        name,
        Some(target),
        false,
        timestamp,
        Payload::Routed(EventDetail::Exposure),
        None,
      )
  }

  #[wasm_bindgen(js_name = collectDocumentEvents)]
  pub fn collect_document_events(&mut self) -> bool {
    let components = self.inner.components().events.take();
    self
      .document_events
      .extend(components.into_iter().map(DocumentEvent::Component));
    let resized = self.inner.take_resized();
    self.document_events.extend(
      resized
        .into_iter()
        .map(|(target, host)| DocumentEvent::Resized { target, host }),
    );
    let document = self.inner.document_mut();
    let animations = document.take_animation_events();
    let skipping = document.take_content_visibility_changes();
    self
      .document_events
      .extend(animations.into_iter().map(DocumentEvent::Animation));
    self
      .document_events
      .extend(skipping.into_iter().map(DocumentEvent::Skipping));
    !self.document_events.is_empty()
  }

  #[wasm_bindgen(js_name = beginDocumentEvent)]
  pub fn begin_document_event(&mut self, timestamp: f64) -> Option<bool> {
    let event = self.document_events.pop_front()?;
    let (node, name, detail) = match event {
      DocumentEvent::Component(event) => {
        return Some(self.begin_component(event, timestamp));
      }
      DocumentEvent::Resized { target, host } => {
        let begun = self.inner.changed_box(target, host).is_some_and(|fields| {
          let detail = Payload::Fields(EventDetail::None, fields);
          self.begin_at(host, LAYOUT_CHANGE_EVENT, false, timestamp, detail, None)
        });
        return Some(begun);
      }
      DocumentEvent::Animation(event) => (
        event.node,
        event.kind.event_type(),
        EventDetail::Animation { name: event.name },
      ),
      DocumentEvent::Skipping(change) => (
        change.node,
        CONTENT_VISIBILITY_AUTO_STATE_CHANGE,
        EventDetail::ContentVisibility {
          skipped: change.skipped,
        },
      ),
    };
    let document = self.inner.document();
    let connected = document.get(node).is_some() && document.is_connected(node);
    Some(connected && self.begin_at(node, name, true, timestamp, Payload::Routed(detail), None))
  }

  #[wasm_bindgen(js_name = beginSyntheticEvent)]
  pub fn begin_synthetic_event(
    &mut self,
    node_id: f64,
    name: &str,
    bubbles: bool,
    composed: bool,
    timestamp: f64,
  ) -> Result<bool, JsError> {
    const NAME: &str = "web-core-wasm-internal:host.dispatchEvent";
    let target = host(parse_node_id_f64(NAME, node_id, 0))?;
    if !timestamp.is_finite() {
      return Err(JsError::new(&format!(
        "{NAME} expects a finite number for argument 4"
      )));
    }
    host(validate_live_element(self.inner.document(), NAME, target).map(|_| ()))?;
    let event = Event {
      target,
      name: Box::from(name),
      bubbles,
      composed,
      timestamp,
      detail: Payload::Dispatched,
    };
    let begun = self.realm.dispatches().begin(self.inner.document(), event);
    if begun {
      self.details.push(None);
    }
    Ok(begun)
  }

  #[wasm_bindgen(js_name = nextDispatchCall)]
  pub fn next_dispatch_call(&mut self) -> Option<Vec<JsValue>> {
    let document = self.inner.document_mut();
    let mut call = self.realm.dispatches().next_call(document, |arguments| {
      arguments.iter().map(value).collect::<Vec<_>>()
    })?;
    #[expect(
      clippy::cast_possible_truncation,
      clippy::cast_sign_loss,
      reason = "the mode is a non-negative 32-bit bitmask"
    )]
    let opens = call
      .first()
      .and_then(JsValue::as_f64)
      .is_some_and(|mode| (mode as u32) & DISPATCH_BEGIN != 0);
    if opens
      && let Some(Some(detail)) = self.details.last()
      && let Some(last) = call.last_mut()
    {
      *last = detail.clone();
    }
    Some(call)
  }

  #[wasm_bindgen(js_name = answerDispatchCall)]
  pub fn answer_dispatch_call(&mut self, outcome: Option<f64>) {
    let outcome = outcome.map(decode_outcome);
    self.realm.dispatches().answer(outcome);
  }

  #[wasm_bindgen(js_name = endDispatch)]
  pub fn end_dispatch(&mut self) {
    self.realm.dispatches().end();
    self.details.pop();
  }

  #[wasm_bindgen(js_name = listenerErrorStop)]
  pub fn listener_error_stop(&mut self, immediate: bool) {
    self.realm.dispatches().error_stop(immediate);
  }

  #[wasm_bindgen(js_name = adoptSelection)]
  pub fn adopt_selection(
    &mut self,
    target: Option<u32>,
    anchor_run: usize,
    anchor_offset: u32,
    focus_run: usize,
    focus_offset: u32,
  ) {
    let ends = [(anchor_run, anchor_offset), (focus_run, focus_offset)]
      .map(|(run, offset)| RunOffset { run, offset });
    self
      .inner
      .adopt_selection(target.map(|target| (target, ends)));
  }
}
