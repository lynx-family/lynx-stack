// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The JavaScript object an `Engine` measures text with and gives the card's
//! `@font-face` rules to (`ts/engine-worker/fonts.ts`).
//!
//! These are the only calls the module makes to JavaScript. Each batch of
//! strings the engine asks for in one font is one call: the strings go as one
//! text with their lengths in UTF-16 units, which is what a JavaScript string is
//! cut by, and the widths are written into the engine's own slice. That slice
//! is a view of the linear memory, so the object must neither keep it nor call
//! into the module while it has it. The engine is borrowed during such a call,
//! so an answer that comes later (a file that has loaded) is a new call of the
//! program, `Engine::fonts_changed`.

use wasm_bindgen::prelude::wasm_bindgen;
use web_core_engine::link::layout::Direction;
use web_core_engine::link::{
  DeclaredFontFace, FontDescription, FontFaceId, FontMetrics, TextMeasurer,
};

use crate::engine::{FontHost as Host, font_shorthand, source_text, stretch_keyword};

#[wasm_bindgen(typescript_custom_section)]
const FONT_HOST: &str = r#"
/** What an `Engine` measures text with and gives the card's `@font-face` rules to. */
export interface FontHost {
  /** Writes the width of each string of `text`, which are `lengths` units long. */
  advances(
    font: string,
    stretch: string,
    letterSpacing: number,
    rtl: boolean,
    text: string,
    lengths: Uint32Array,
    advances: Float32Array,
  ): void;
  /** Writes the ascent, the descent and the height of an "x". */
  metrics(font: string, stretch: string, metrics: Float32Array): void;
  declareFace(
    face: number,
    family: string,
    source: string,
    weight?: string,
    style?: string,
    stretch?: string,
    unicodeRange?: string,
  ): void;
  removeFace(face: number): void;
}
"#;

#[wasm_bindgen]
extern "C" {
  #[wasm_bindgen(typescript_type = "FontHost")]
  #[derive(Clone, Debug)]
  pub type FontHost;

  #[wasm_bindgen(method)]
  fn advances(
    this: &FontHost,
    font: &str,
    stretch: &str,
    letter_spacing: f32,
    rtl: bool,
    text: &str,
    lengths: &[u32],
    advances: &mut [f32],
  );

  #[wasm_bindgen(method)]
  fn metrics(this: &FontHost, font: &str, stretch: &str, metrics: &mut [f32]);

  #[wasm_bindgen(method, js_name = declareFace)]
  fn declare_face(
    this: &FontHost,
    face: u32,
    family: &str,
    source: &str,
    weight: Option<&str>,
    style: Option<&str>,
    stretch: Option<&str>,
    unicode_range: Option<&str>,
  );

  #[wasm_bindgen(method, js_name = removeFace)]
  fn remove_face(this: &FontHost, face: u32);
}

impl TextMeasurer for FontHost {
  fn advances(&self, font: &FontDescription, strings: &[&str], advances: &mut [f32]) {
    let lengths: smallvec::SmallVec<[u32; 16]> = strings
      .iter()
      .map(|string| {
        let units = if string.is_ascii() {
          string.len()
        } else {
          string.encode_utf16().count()
        };
        u32::try_from(units).unwrap_or(u32::MAX)
      })
      .collect();
    let joined;
    let text = match strings {
      [] => "",
      [single] => single,
      many => {
        joined = many.concat();
        &joined
      }
    };
    self.advances(
      &font_shorthand(font),
      stretch_keyword(font.stretch),
      font.letter_spacing,
      font.direction == Direction::Rtl,
      text,
      &lengths,
      advances,
    );
  }

  fn metrics(&self, font: &FontDescription) -> FontMetrics {
    let mut answer = [0.0; 3];
    self.metrics(
      &font_shorthand(font),
      stretch_keyword(font.stretch),
      &mut answer,
    );
    let [ascent, descent, x_height] = answer;
    FontMetrics {
      ascent,
      descent,
      x_height,
    }
  }
}

impl Host for FontHost {
  fn measurer(&self) -> Box<dyn TextMeasurer> {
    Box::new(self.clone())
  }

  fn declare(&self, face: &DeclaredFontFace) {
    self.declare_face(
      face.id.number(),
      &face.family,
      &source_text(&face.sources),
      face.weight.as_deref(),
      face.style.as_deref(),
      face.stretch.as_deref(),
      face.unicode_range.as_deref(),
    );
  }

  fn remove(&self, face: FontFaceId) {
    self.remove_face(face.number());
  }
}
