// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The fonts of a host that has no platform fonts and registers its own.
//! What each means is `layout_engine`'s (`text/context/host_fonts.rs`); a change here
//! lays every paragraph out again.

use crate::layout_engine::text::{FontBlob, TextContext};

use crate::tree::document::Document;

impl Document {
  pub fn register_fonts_as(&mut self, data: FontBlob, family: &str) -> usize {
    let context = self
      .layout_state_mut()
      .text_context
      .get_or_insert_with(|| Box::new(TextContext::new()));
    let registered = context.register_fonts_as(data, family);
    if registered != 0 {
      self.invalidate_layout_all();
    }
    registered
  }

  pub fn register_covering_fallback_fonts(&mut self, data: FontBlob) -> usize {
    let registered = self
      .text_context_mut()
      .register_covering_fallback_fonts(data);
    if registered != 0 {
      self.invalidate_layout_all();
    }
    registered
  }

  pub fn register_last_resort_font(&mut self, data: FontBlob) -> usize {
    let registered = self.text_context_mut().register_last_resort_font(data);
    if registered != 0 {
      self.invalidate_layout_all();
    }
    registered
  }

  pub fn set_last_font_family(&mut self, family: &str) -> bool {
    let context = self
      .layout_state_mut()
      .text_context
      .get_or_insert_with(|| Box::new(TextContext::new()));
    let configured = context.set_last_family(family);
    if configured {
      self.invalidate_layout_all();
    }
    configured
  }
}
