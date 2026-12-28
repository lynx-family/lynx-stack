// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The text of the main-thread boot module.
//!
//! The names a card's scripts use are globals of its realm, which the runtime's
//! built-in TypeScript assigns; this text runs before any of them is read by
//! the card.
//!
//! The text is the body of an async function with the parameters `require` and
//! `exports`: it takes the built-in modules from the first and leaves the
//! document on the second.
//!
//! [`boot_module`] is a function of its inputs and of nothing else: a runtime
//! reads its own configuration, metrics and entry URLs and evaluates the text
//! as its boot module.

use crate::lynx::page::config::PageConfig;

const HOST_MODULE_SPECIFIER: &str = "web-core-wasm-internal:host";

const MAIN_THREAD_BUNDLE_SPECIFIER: &str = "web-core-wasm:main-thread";

#[derive(Clone, Copy, Debug)]
pub struct BootModule<'a> {
  pub config: PageConfig,
  pub pixel_ratio: f32,
  pub pixel_width: f32,
  pub pixel_height: f32,
  pub entry: &'a str,
}

fn require(names: &[&str], specifier: &str) -> String {
  let names = names.join(", ");
  format!("const {{ {names} }} = require(\"{specifier}\");")
}

fn boot_imports() -> String {
  const IMPORTS: [&str; 9] = [
    "lynx",
    "__WebCoreWasmConnectBackground",
    "__WebCoreWasmInitializeMTS",
    "__WebCoreWasmProcessInitData",
    "__WebCoreWasmRenderPage",
    "Document",
    "__FlushElementTree",
    "__WebCoreWasmEntryAnswered",
    "__WebCoreWasmRunEntry",
  ];
  format!(
    "{}\n{}\n",
    require(&IMPORTS, MAIN_THREAD_BUNDLE_SPECIFIER),
    require(&["markLoadTiming"], HOST_MODULE_SPECIFIER),
  )
}

fn string_literal(text: &str) -> String {
  serde_json::to_string(text).expect("a string serializes")
}

#[must_use]
pub fn boot_module(inputs: &BootModule<'_>) -> String {
  let &BootModule {
    config:
      PageConfig {
        default_display_linear,
        default_overflow_visible,
        enable_css_selector,
        enable_js_data_processor,
        enable_css_inheritance,
      },
    pixel_ratio,
    pixel_width,
    pixel_height,
    entry,
  } = inputs;
  let entry = string_literal(entry);
  let imports = boot_imports();
  format!(
    r#"{imports}
const config = {{
  defaultDisplayLinear: {default_display_linear},
  defaultOverflowVisible: {default_overflow_visible},
  enableCssSelector: {enable_css_selector},
  enableJSDataProcessor: {enable_js_data_processor},
  enableCssInheritance: {enable_css_inheritance},
}};

// The realm's document, created out of that configuration and held by this
// exported binding for the realm's life. Nothing in the realm releases it: it
// goes when the realm does. The document behind it is the engine's, which has
// made it and mounted the bundle's style sheet before this text runs.
exports.document = new Document(config);

__WebCoreWasmInitializeMTS({{
  enableJSDataProcessor: config.enableJSDataProcessor,
  systemInfo: {{pixelRatio: {pixel_ratio}, pixelWidth: {pixel_width}, pixelHeight: {pixel_height}}},
}});
// React's entry clears lynx.__initData during initialization. The host's
// first-screen argument belongs to boot, independently of that mutable slot.
let data = lynx.__initData;

// The entry, by its URL. `__Card__`, which the runtime sets right after this
// text has started, is what is waited for here.
//
// The entry is app code. What its evaluation throws is raised again as a
// rejection nothing handles, which the checkpoint of this entry into the
// realm reports, and boot goes on past it: the BTS is connected, the page
// rendered and flushed, as a native MTS renders a page whose script threw.
markLoadTiming("vmExecuteStart", {entry});
try {{ await __WebCoreWasmEntryAnswered(); __WebCoreWasmRunEntry({entry}); }} catch (error) {{ void Promise.reject(error); }}
markLoadTiming("vmExecuteEnd");
// The jobs the entry queued run before the card's processor.
await Promise.resolve().then(() => {{}});
data = __WebCoreWasmProcessInitData(data);
__WebCoreWasmConnectBackground(data);

// In the same job as the connect, so what the render sends reaches the BTS
// before its script runs. Queue the flush after jobs already scheduled by the
// lifecycle hooks.
__WebCoreWasmRenderPage(data);
await Promise.resolve().then(() => __FlushElementTree());
"#
  )
}

#[cfg(test)]
mod tests {
  use super::{BootModule, boot_module};
  use crate::lynx::page::config::STANDARD_PAGE_CONFIG;

  #[test]
  fn the_boot_module_runs_the_entry_as_a_function_body() {
    let body = boot_module(&BootModule {
      config: STANDARD_PAGE_CONFIG,
      pixel_ratio: 2.0,
      pixel_width: 750.0,
      pixel_height: 1334.0,
      entry: "app:///root.js",
    });
    assert!(body.starts_with("const { lynx, "), "{body}");
    assert!(body.contains(
      "try { await __WebCoreWasmEntryAnswered(); __WebCoreWasmRunEntry(\"app:///root.js\"); }"
    ));
    assert!(body.contains("exports.document = new Document(config);"));
    assert!(body.contains("__WebCoreWasmConnectBackground(data);"));
  }
}
