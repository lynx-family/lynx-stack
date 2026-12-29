// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The checks of `Element.animate()`, for a call the browser runs.
//!
//! The main thread animates the element it draws with its own Web Animations
//! API, but the realm that made the call is owed its `TypeError` in the call,
//! and no message can answer that soon. So the engine reads the call with
//! `web_core_engine::lynx::page::animation` and checks it with `Document::check_animation`,
//! so the refusals are that function's. Nothing is animated in
//! the document.

use wasm_bindgen::JsValue;
use wasm_bindgen::prelude::{JsError, wasm_bindgen};
use web_core_engine::link::EffectTiming;
use web_core_engine::lynx::page::animation::parse_animate_call;
use web_core_engine::lynx::page::value::HostArgument;

use super::{Engine, host};

#[wasm_bindgen]
impl Engine {
  #[wasm_bindgen(js_name = checkAnimation)]
  pub fn check_animation(&self, arguments: Vec<JsValue>) -> Result<Option<String>, JsError> {
    const NAME: &str = "web-core-wasm-internal:host.animateElement";
    let values: Vec<(Option<String>, JsValue)> = arguments
      .into_iter()
      .map(|value| (value.as_string(), value))
      .collect();
    let arguments: Vec<HostArgument<'_>> = values
      .iter()
      .map(|(text, value)| match (text, value.as_f64()) {
        (Some(text), _) => HostArgument::String(text),
        (None, Some(number)) => HostArgument::Number(number),
        (None, None) if value.is_null() => HostArgument::Null,
        (None, None) => HostArgument::Undefined,
      })
      .collect();
    Ok(match host(parse_animate_call(NAME, &arguments))? {
      Ok(call) => self
        .inner
        .document()
        .check_animation(&call.keyframes, &call.timing)
        .err()
        .map(|error| error.to_string()),
      Err(refusal) => Some(refusal),
    })
  }

  #[wasm_bindgen(js_name = checkFinish)]
  #[must_use]
  pub fn check_finish(duration: f64, iterations: f64) -> Option<String> {
    EffectTiming {
      duration,
      iterations,
      ..EffectTiming::default()
    }
    .check_finish()
    .err()
    .map(|error| error.to_string())
  }
}
