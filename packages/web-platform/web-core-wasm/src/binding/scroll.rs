// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What the engine hears of the scrolling the page runs, and the clock of the
//! autoplays.
//!
//! The page moves the containers on its own thread, in TypeScript
//! (`ts/scroll/machine/`). Its reports arrive as the array `encodeReports` of
//! `ts/scroll/machine/wire.ts` made, passed on as it is, one for a whole
//! message; the program flushes when the answer is true. The indexes of its
//! fields are in `web-core-engine/src/scroll/wire.rs` as well. A press that scrolled something
//! or stopped a scroll is told once, by its pointer.
//!
//! The program waits for the autoplay deadlines of the components with a timer.

use wasm_bindgen::prelude::wasm_bindgen;
use web_core_engine::link::clock::ClockInstant;
use web_core_engine::link::scroll::ScrollReports;

use super::Engine;

#[wasm_bindgen]
impl Engine {
  #[wasm_bindgen(js_name = pressScrolled)]
  pub fn press_scrolled(&mut self, pointer_id: u32) {
    self.inner.press_scrolled(pointer_id);
  }

  #[wasm_bindgen(js_name = adoptScrollReports)]
  pub fn adopt_scroll_reports(&mut self, reports: &[f64]) -> bool {
    let reports = ScrollReports::decode(reports).expect("reports as `encodeReports` wrote them");
    self.inner.adopt_scroll_reports(&reports)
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
