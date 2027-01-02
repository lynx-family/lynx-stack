// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The wasm-bindgen surface the engine's program (`ts/engine-realm/`) calls:
//! an `Engine` class.
//!
//! Compiled only for wasm32, so the engine itself stays plain Rust that
//! native `cargo test` runs. Each method that can change the page returns a
//! flush as `Vec<u8>`, which wasm-bindgen hands to JavaScript as a new
//! `Uint8Array` copied out of linear memory: that copy is the one the
//! boundary costs, and it leaves the program a buffer of its own, of exactly
//! the flush's length, that the applier reads after later calls may have
//! moved or overwritten the engine's memory. A
//! call that changes nothing returns `undefined`.
//!
//! The module calls JavaScript for fonts alone (`font_host.rs`): every other
//! call goes from the program into wasm and returns. One instance holds the engines of every view of a page. A
//! call that trapped leaves its `Engine` borrowed, by which `check_intact`, an
//! empty call, tells the Worker that the instance is no longer to be used
//! (`ts/engine-worker/instance.ts`). The class is split by topic: this file holds the life of
//! a card (built for the viewport the view measured, the
//! bundle, the containers fetched later, the function bodies the realms load, resize, animation ticks); `members.rs` holds the
//! exports the main-thread realm's host members (`ts/engine-realm/host/`) wrap, one
//! per member; `text_field.rs` what a text field's control reports;
//! `dispatch.rs` the steps of an event dispatch the program drives;
//! `animation.rs` the checks of an `Element.animate()` the browser runs;
//! `inspect.rs` what an inspector of the card reads and the sheets it writes.

mod animation;
mod dispatch;
mod font_host;
mod inspect;
mod members;
mod scroll;
mod text_field;

use std::collections::VecDeque;
use std::rc::Rc;
use std::sync::Arc;

use url::Url;
use wasm_bindgen::prelude::{JsError, wasm_bindgen};
use web_core_engine::link::ImageEvent;
use web_core_engine::lynx::page::PageConfig;

use self::dispatch::DocumentEvent;
use self::font_host::FontHost;
use crate::bundle::web::BundleSections;
use crate::engine::{Engine as Inner, ProgressTimelines, Viewport};
use crate::realm::{CardSources, Realm, StyleSheetAt};

#[wasm_bindgen]
#[derive(Debug)]
pub struct Engine {
  inner: Inner,
  realm: Realm,
  detail: Option<wasm_bindgen::JsValue>,
  document_events: VecDeque<DocumentEvent>,
}

fn host<T>(result: Result<T, String>) -> Result<T, JsError> {
  result.map_err(|message| JsError::new(&message))
}

#[wasm_bindgen(js_name = warmupEngine)]
#[expect(
  unreachable_pub,
  reason = "wasm-bindgen requires pub on exported functions"
)]
pub fn warmup_engine() {
  Inner::warmup();
}

#[wasm_bindgen]
impl Engine {
  #[wasm_bindgen(constructor)]
  #[must_use]
  #[expect(
    clippy::needless_pass_by_value,
    reason = "wasm-bindgen requires owned Option<String> parameters across the ABI"
  )]
  pub fn new(
    width: f32,
    height: f32,
    snap_ratio: f32,
    auto_height: bool,
    fonts: FontHost,
    host_font_family: Option<String>,
    default_display_linear: Option<bool>,
    default_overflow_visible: Option<bool>,
    enable_css_selector: Option<bool>,
    enable_css_inheritance: Option<bool>,
  ) -> Self {
    let defaults = PageConfig::default();
    let config = PageConfig {
      default_display_linear: default_display_linear.unwrap_or(defaults.default_display_linear),
      default_overflow_visible: default_overflow_visible
        .unwrap_or(defaults.default_overflow_visible),
      enable_css_selector: enable_css_selector.unwrap_or(defaults.enable_css_selector),
      enable_css_inheritance: enable_css_inheritance.unwrap_or(defaults.enable_css_inheritance),
    };
    Self {
      inner: Inner::with_host_font(
        Viewport {
          width,
          height,
          snap_ratio,
          auto_height,
        },
        config,
        Rc::new(fonts),
        host_font_family.as_deref(),
      ),
      realm: Realm::default(),
      detail: None,
      document_events: VecDeque::new(),
    }
  }

  #[expect(
    clippy::unused_self,
    clippy::needless_pass_by_ref_mut,
    reason = "taking the borrow is the call's whole effect"
  )]
  #[wasm_bindgen(js_name = checkIntact)]
  pub fn check_intact(&mut self) {}

  #[wasm_bindgen(js_name = setHostFontFamily)]
  pub fn set_host_font_family(&mut self, css: &str) {
    self.inner.set_host_font_family(css);
  }

  #[wasm_bindgen(js_name = fontsChanged)]
  pub fn fonts_changed(&mut self, family: &str) {
    self.inner.fonts_changed(&[family]);
  }

  #[wasm_bindgen(js_name = setProgressTimelines)]
  pub fn set_progress_timelines(&mut self, scroll: bool, view: bool) {
    self
      .inner
      .set_progress_timelines(ProgressTimelines { scroll, view });
  }

  #[wasm_bindgen(js_name = setBaseUrl)]
  pub fn set_base_url(&mut self, url: &str) -> Result<(), JsError> {
    let base = host(Url::parse(url).map_err(|error| format!("{url}: {error}")))?;
    self.inner.set_base_url(base);
    Ok(())
  }

  #[wasm_bindgen(js_name = loadBundle)]
  #[expect(
    clippy::fn_params_excessive_bools,
    reason = "four Lynx PageConfig switches passed across the wasm boundary without JSON serialization"
  )]
  pub fn load_bundle(
    &mut self,
    url: &str,
    default_display_linear: bool,
    default_overflow_visible: bool,
    enable_css_selector: bool,
    enable_css_inheritance: bool,
    style_info: Option<Vec<u8>>,
    custom_sections_style_info: Option<Vec<u8>>,
  ) -> Result<(), JsError> {
    let container = host(Url::parse(url).map_err(|error| format!("{url}: {error}")))?;
    let loaded = self.inner.load_bundle(&BundleSections {
      config: PageConfig {
        default_display_linear,
        default_overflow_visible,
        enable_css_selector,
        enable_css_inheritance,
      },
      style_info,
      custom_sections_style_info,
    })?;
    self
      .realm
      .set_sources(CardSources::new(container, loaded.named_style_sheets));
    Ok(())
  }

  #[wasm_bindgen(js_name = installContainer)]
  #[expect(
    clippy::needless_pass_by_value,
    reason = "wasm-bindgen requires owned Option<Vec<u8>> parameters across the ABI"
  )]
  pub fn install_container(
    &mut self,
    url: &str,
    style_info: Option<Vec<u8>>,
    custom_sections_style_info: Option<Vec<u8>>,
  ) -> Result<bool, JsError> {
    let container = host(Url::parse(url).map_err(|error| format!("{url}: {error}")))?;
    let sources = host(
      self
        .realm
        .sources_mut()
        .ok_or_else(|| "no bundle has been loaded".to_owned()),
    )?;
    let sheet = host(sources.install_container(
      &container,
      style_info.as_deref(),
      custom_sections_style_info.as_deref(),
    ))?;
    if let Some(sheet) = &sheet {
      self.inner.mount_style_sheet(sheet);
    }
    Ok(sheet.is_some())
  }

  #[wasm_bindgen(js_name = replaceEntrySheet)]
  pub fn replace_entry_sheet(&mut self, style_info: &[u8]) -> Result<(), JsError> {
    Ok(self.inner.replace_entry_sheet(style_info)?)
  }

  #[wasm_bindgen(js_name = hasStyleSheet)]
  #[must_use]
  pub fn has_style_sheet(&self, url: &str) -> bool {
    self
      .realm
      .sources()
      .is_some_and(|sources| sources.style_sheet_at(url).is_some())
  }

  #[wasm_bindgen(js_name = adoptStyleSheet)]
  pub fn adopt_style_sheet(&mut self, url: &str) -> Result<(), JsError> {
    let sources = host(self.loaded())?;
    let sheet = match sources.style_sheet_at(url) {
      Some(StyleSheetAt::Mounted) => return Ok(()),
      Some(StyleSheetAt::Named(sheet)) => Arc::clone(sheet),
      None => {
        return Err(JsError::new(&format!(
          "web-core-wasm-internal:host.adoptStyleSheet: loading stylesheet {url}: \
                     no style sheet of an installed container is at that URL"
        )));
      }
    };
    self.inner.mount_style_sheet(&sheet);
    Ok(())
  }

  #[must_use]
  pub fn flush(&mut self) -> Option<Vec<u8>> {
    self.inner.flush()
  }

  #[must_use]
  pub fn resize(
    &mut self,
    width: f32,
    height: f32,
    snap_ratio: f32,
    auto_height: bool,
  ) -> Option<Vec<u8>> {
    self.inner.set_viewport(Viewport {
      width,
      height,
      snap_ratio,
      auto_height,
    });
    self.inner.flush()
  }

  #[wasm_bindgen(js_name = setFrameHeight)]
  #[must_use]
  pub fn set_frame_height(&mut self, frame: u32, height: f32) -> Option<Vec<u8>> {
    self.inner.set_frame_height(frame, height);
    self.inner.flush()
  }

  #[wasm_bindgen(js_name = pictureLoaded)]
  pub fn picture_loaded(&mut self, source: &str, width: u32, height: u32) {
    self.inner.apply_picture_event(ImageEvent::Loaded {
      source: Arc::from(source),
      width,
      height,
    });
  }

  #[wasm_bindgen(js_name = pictureReady)]
  pub fn picture_ready(&mut self, source: &str) {
    self.inner.apply_picture_event(ImageEvent::Ready {
      source: Arc::from(source),
    });
  }

  #[wasm_bindgen(js_name = pictureFailed)]
  pub fn picture_failed(&mut self, source: &str) {
    self.inner.apply_picture_event(ImageEvent::Failed {
      source: Arc::from(source),
    });
  }

  #[must_use]
  pub fn tick(&mut self, now: f64) -> Option<Vec<u8>> {
    self.inner.tick(now)
  }

  #[wasm_bindgen(js_name = syncClock)]
  pub fn sync_clock(&mut self, now: f64) {
    self.inner.sync_clock(now);
  }

  #[wasm_bindgen(js_name = nextTick)]
  #[must_use]
  pub fn next_tick(&self) -> Option<f64> {
    self.inner.next_tick()
  }

  #[wasm_bindgen(js_name = wantsFrame)]
  #[must_use]
  pub fn wants_frame(&self) -> bool {
    self.inner.wants_frame()
  }
}

impl Engine {
  fn loaded(&self) -> Result<&CardSources, String> {
    self
      .realm
      .sources()
      .ok_or_else(|| "no bundle has been loaded".to_owned())
  }
}
