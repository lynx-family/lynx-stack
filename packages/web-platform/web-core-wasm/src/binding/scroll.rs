// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The input the engine scrolls by, what it hears of the browser's own
//! scrolling, and the clock of the autoplays.
//!
//! The view sends each pointer and wheel event as a message, which the program
//! passes on here. A press is answered with two bits: the engine follows it, and
//! it scrolled something or stopped a scroll, after which it makes no `tap`. The
//! program asks for a frame by the answer. Times are the events' own, in
//! milliseconds on the engine's clock.
//!
//! The browser's moves arrive as the reports of `ts/scroll/scrollers.ts`, one
//! flat array for a whole message. The program waits for the autoplay deadlines
//! of the components with a timer.

use wasm_bindgen::prelude::wasm_bindgen;
use web_core_engine::link::clock::ClockInstant;
use web_core_engine::link::scroll::{PointerAnswer, WheelAnswer, WheelUnit};
use web_core_engine::link::{Point2D, Vector2D};

use super::Engine;
use super::dispatch::pointer_kind;
use crate::engine::ScrollReport;

const FIELDS: usize = 4;
const TRACKED: u32 = 1;
const SCROLLED: u32 = 2;

#[expect(
  clippy::cast_possible_truncation,
  clippy::cast_sign_loss,
  reason = "the main thread sends back node numbers the engine gave it, and CSS px"
)]
fn report(&[id, left, top, at_rest]: &[f64; FIELDS]) -> ScrollReport {
  ScrollReport {
    id: id as u32,
    offset: Vector2D::new(left as f32, top as f32),
    at_rest: at_rest != 0.0,
  }
}

fn answer_bits(answer: PointerAnswer) -> u32 {
  let tracked = if answer.tracked { TRACKED } else { 0 };
  let scrolled = if answer.consumed || answer.stopped {
    SCROLLED
  } else {
    0
  };
  tracked | scrolled
}

#[wasm_bindgen]
impl Engine {
  #[wasm_bindgen(js_name = pointerDown)]
  pub fn pointer_down(
    &mut self,
    target: u32,
    pointer_id: u32,
    pointer_type: &str,
    x: f32,
    y: f32,
    timestamp: f64,
    prevented: bool,
  ) -> u32 {
    answer_bits(self.inner.pointer_down(
      target,
      pointer_id,
      pointer_kind(pointer_type),
      Point2D::new(x, y),
      timestamp / 1000.0,
      prevented,
    ))
  }

  #[wasm_bindgen(js_name = pointerMove)]
  pub fn pointer_move(
    &mut self,
    pointer_id: u32,
    x: f32,
    y: f32,
    timestamp: f64,
    prevented: bool,
  ) -> u32 {
    let at = Point2D::new(x, y);
    answer_bits(
      self
        .inner
        .pointer_move(pointer_id, at, timestamp / 1000.0, prevented),
    )
  }

  #[wasm_bindgen(js_name = pointerEnd)]
  pub fn pointer_end(&mut self, pointer_id: u32, timestamp: f64, cancelled: bool) {
    self
      .inner
      .pointer_end(pointer_id, timestamp / 1000.0, cancelled);
  }

  #[wasm_bindgen]
  pub fn wheel(
    &mut self,
    target: u32,
    delta_x: f32,
    delta_y: f32,
    delta_mode: u32,
    timestamp: f64,
    prevented: bool,
  ) -> bool {
    let unit = match delta_mode {
      1 => WheelUnit::Line,
      2 => WheelUnit::Page,
      _ => WheelUnit::Pixel,
    };
    let delta = Vector2D::new(delta_x, delta_y);
    self
      .inner
      .wheel(target, delta, unit, timestamp / 1000.0, prevented)
      != WheelAnswer::NoContainer
  }

  #[wasm_bindgen(js_name = setMouseDragScrolls)]
  pub fn set_mouse_drag_scrolls(&mut self, scrolls: bool) {
    self.inner.set_mouse_drag_scrolls(scrolls);
  }

  #[wasm_bindgen(js_name = adoptScrolls)]
  pub fn adopt_scrolls(&mut self, reports: &[f64]) -> bool {
    let reports: Vec<ScrollReport> = reports.as_chunks().0.iter().map(report).collect();
    self.inner.adopt_scrolls(&reports)
  }

  #[wasm_bindgen(js_name = nextAutoplay)]
  #[must_use]
  pub fn next_autoplay(&self) -> Option<f64> {
    let deadline = self.inner.components().next_deadline()?;
    let wait = deadline.saturating_duration_since(ClockInstant::now());
    Some(wait.as_secs_f64() * 1000.0)
  }

  #[wasm_bindgen(js_name = runAutoplays)]
  pub fn run_autoplays(&mut self) {
    let (components, document) = self.inner.components_and_document();
    components.run_due_autoplays(document);
  }
}
