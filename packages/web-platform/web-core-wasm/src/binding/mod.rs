// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The wasm-bindgen surface the engine's program (`ts/engine-realm/`) calls:
//! an `Engine` class, and `FontFile`, the bytes of a font the page holds for
//! every engine of the instance that registers it.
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
//! The module never calls JavaScript: every call goes from the program into
//! wasm and returns. One instance holds the engines of every view of a page. A
//! call that trapped leaves its `Engine` borrowed, by which `check_intact`, an
//! empty call, tells the page that the instance is no longer to be used
//! (`ts/runtime/engine-instance.ts`). The class is split by topic: this file holds the life of
//! a card (built for the viewport the view measured, the fonts, the
//! bundle, the containers fetched later, the boot text and the function
//! bodies the realms load, resize, animation ticks); `members.rs` holds the
//! exports the main-thread realm's host members (`ts/engine-realm/host/`) wrap, one
//! per member; `text_field.rs` what a text field's control reports;
//! `dispatch.rs` the steps of an event dispatch the program drives;
//! `animation.rs` the checks of an `Element.animate()` the browser runs;
//! `inspect.rs` what an inspector of the card reads and the sheets it writes.

mod animation;
mod dispatch;
mod inspect;
mod members;
mod scroll;
mod text_field;

use std::collections::VecDeque;
use std::sync::Arc;

use url::Url;
use wasm_bindgen::prelude::{JsError, wasm_bindgen};
use web_core_engine::link::{FontBlob, ImageEvent};
use web_core_engine::lynx::page::PageConfig;

use self::dispatch::DocumentEvent;
use crate::bundle::web::BundleSections;
use crate::engine::{Engine as Inner, MISSING_ALIAS, MISSING_FONT, ProgressTimelines, Viewport};
use crate::realm::{CardSources, Realm, Screen, StyleSheetAt};

#[wasm_bindgen]
#[derive(Debug)]
pub struct FontFile {
  blob: FontBlob,
}

#[wasm_bindgen]
impl FontFile {
  #[wasm_bindgen(constructor)]
  #[must_use]
  pub fn new(bytes: Vec<u8>) -> Self {
    Self { blob: bytes.into() }
  }

  #[wasm_bindgen(js_name = missingAlias)]
  #[must_use]
  pub fn missing_alias() -> String {
    MISSING_ALIAS.to_owned()
  }

  #[wasm_bindgen(js_name = missingBytes)]
  #[must_use]
  pub fn missing_bytes() -> Vec<u8> {
    MISSING_FONT.as_ref().to_vec()
  }
}

#[wasm_bindgen]
#[derive(Debug)]
pub struct Engine {
  inner: Inner,
  realm: Realm,
  details: Vec<Option<wasm_bindgen::JsValue>>,
  document_events: VecDeque<DocumentEvent>,
}

fn host<T>(result: Result<T, String>) -> Result<T, JsError> {
  result.map_err(|message| JsError::new(&message))
}

#[wasm_bindgen]
impl Engine {
  #[wasm_bindgen(constructor)]
  #[must_use]
  pub fn new(width: f32, height: f32, snap_ratio: f32, auto_height: bool) -> Self {
    Self {
      inner: Inner::new(
        Viewport {
          width,
          height,
          snap_ratio,
          auto_height,
        },
        PageConfig::default(),
      ),
      realm: Realm::default(),
      details: Vec::new(),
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

  #[wasm_bindgen(js_name = registerFont)]
  pub fn register_font(&mut self, alias: &str, file: &FontFile) -> Result<u32, JsError> {
    let faces = self.inner.register_font(alias, &file.blob)?;
    Ok(u32::try_from(faces).unwrap_or(u32::MAX))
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
  pub fn load_bundle(
    &mut self,
    url: &str,
    config: Option<String>,
    style_info: Option<Vec<u8>>,
    custom_sections_style_info: Option<Vec<u8>>,
    lepus_code: Option<Vec<u8>>,
    custom_sections: Option<Vec<u8>>,
  ) -> Result<(), JsError> {
    let container = host(Url::parse(url).map_err(|error| format!("{url}: {error}")))?;
    let mut loaded = self.inner.load_bundle(&BundleSections {
      config,
      style_info,
      custom_sections_style_info,
      lepus_code,
      custom_sections,
    })?;
    let config = loaded.page_config;
    let sheets = std::mem::take(&mut loaded.named_style_sheets);
    let bodies = loaded.into_function_bodies(&container)?;
    self
      .realm
      .set_sources(CardSources::new(container, config, bodies, sheets));
    Ok(())
  }

  #[wasm_bindgen(js_name = installContainer)]
  pub fn install_container(
    &mut self,
    url: &str,
    config: Option<String>,
    style_info: Option<Vec<u8>>,
    custom_sections_style_info: Option<Vec<u8>>,
    lepus_code: Option<Vec<u8>>,
    custom_sections: Option<Vec<u8>>,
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
      &BundleSections {
        config,
        style_info,
        custom_sections_style_info,
        lepus_code,
        custom_sections,
      },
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

  #[wasm_bindgen(js_name = bootText)]
  pub fn boot_text(
    &self,
    pixel_ratio: f32,
    pixel_width: f32,
    pixel_height: f32,
  ) -> Result<String, JsError> {
    let sources = host(self.loaded())?;
    host(sources.boot_text(Screen {
      ratio: pixel_ratio,
      width: pixel_width,
      height: pixel_height,
    }))
  }

  #[wasm_bindgen(js_name = mainThreadBody)]
  #[must_use]
  pub fn main_thread_body(&self, url: &str) -> Option<String> {
    self
      .realm
      .sources()?
      .main_thread_body(url)
      .map(str::to_owned)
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

  #[wasm_bindgen(js_name = adoptInjectedStyle)]
  pub fn adopt_injected_style(&mut self, css: &str) {
    self.inner.document_mut().add_adopted_stylesheet(css);
  }

  #[must_use]
  pub fn flush(&mut self) -> Option<Vec<u8>> {
    self.inner.flush()
  }

  #[wasm_bindgen(js_name = takeFontLoads)]
  #[must_use]
  pub fn take_font_loads(&mut self) -> Vec<wasm_bindgen::JsValue> {
    self
      .inner
      .take_font_loads()
      .into_iter()
      .flat_map(|load| {
        load
          .urls
          .into_iter()
          .flat_map(move |url| [load.key.into(), url.into()])
      })
      .collect()
  }

  #[wasm_bindgen(js_name = takeFallbackRequests)]
  #[must_use]
  pub fn take_fallback_requests(&mut self) -> Vec<wasm_bindgen::JsValue> {
    self
      .inner
      .take_fallback_requests()
      .into_iter()
      .flat_map(|(key, request)| {
        let scripts: Vec<&str> = request.scripts().collect();
        [
          key.into(),
          scripts.join(" ").into(),
          request.characters().into(),
          request.locale().unwrap_or_default().into(),
          request.bold().into(),
        ]
      })
      .collect()
  }

  #[wasm_bindgen(js_name = addFallbackFont)]
  pub fn add_fallback_font(&mut self, key: u32, alias: &str, file: &FontFile) {
    self.inner.add_fallback_font(key, alias, &file.blob);
  }

  #[wasm_bindgen(js_name = answerFallback)]
  pub fn answer_fallback(&mut self, key: u32) -> Vec<String> {
    self.inner.answer_fallback(key)
  }

  #[wasm_bindgen(js_name = answerFontLoad)]
  pub fn answer_font_load(&mut self, key: u32, alias: &str, file: &FontFile) -> bool {
    self.inner.answer_font_load(key, alias, &file.blob)
  }

  #[wasm_bindgen(js_name = failFontLoad)]
  pub fn fail_font_load(&mut self, key: u32) {
    self.inner.fail_font_load(key);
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
  pub fn tick(&mut self, now: f64, input_now: f64) -> Option<Vec<u8>> {
    self.inner.tick(now, input_now)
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
