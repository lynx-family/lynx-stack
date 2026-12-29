// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What a text field's control reports (`docs/text-field.md`), one export per
//! report; the flush each returns is the answer.

use wasm_bindgen::prelude::wasm_bindgen;

use super::Engine;
use crate::engine::FieldEdit;
use crate::ops::FieldBasis;

#[wasm_bindgen]
impl Engine {
  #[wasm_bindgen(js_name = editField)]
  pub fn edit_field(
    &mut self,
    field: u32,
    version: u32,
    seq: u32,
    value: String,
    start: u32,
    end: u32,
    line_break: bool,
    composing: bool,
  ) -> Option<Vec<u8>> {
    let edit = FieldEdit {
      version,
      seq,
      value,
      selection: start..end,
      line_break,
      composing,
    };
    self.inner.edit_field(field, &edit);
    self.inner.flush()
  }

  #[wasm_bindgen(js_name = selectInField)]
  pub fn select_in_field(
    &mut self,
    field: u32,
    version: u32,
    seen: u32,
    start: u32,
    end: u32,
  ) -> Option<Vec<u8>> {
    self
      .inner
      .select_in_field(field, FieldBasis { version, seen }, start..end);
    self.inner.flush()
  }

  #[wasm_bindgen(js_name = focusField)]
  pub fn focus_field(&mut self, field: u32, focused: bool) -> Option<Vec<u8>> {
    self.inner.focus_field(field, focused);
    self.inner.flush()
  }
}
