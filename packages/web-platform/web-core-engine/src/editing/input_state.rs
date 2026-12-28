// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! [`TextInputState`]: the value of the focused host, its selection and its
//! composition, in one value.
//!
//! Offsets are value offsets, read back through the paragraph's source map.
//! While that paragraph is not built from the value alone (generated
//! `content`, an element child's text) and the selection is one placed in it,
//! or an end of it lies past a truncation cut, the selection is reported
//! collapsed at the value's end ([`crate::editing`]).

use core::ops::Range;

use super::offsets::unit_of_byte;
use crate::tree::document::Document;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct TextInputState {
  pub value: String,
  pub selection: Range<u32>,
  pub composition: Option<Range<u32>>,
}

impl Document {
  #[must_use]
  pub fn text_input_state(&self) -> TextInputState {
    let Some(session) = self.focused_session() else {
      return TextInputState::default();
    };
    let value = self.host_value(session.host);
    let range = session
      .bytes(self.editable_paragraph(session.host).as_ref(), &value)
      .map_or(value.len()..value.len(), super::ByteSelection::range);
    let to_units = |range: &Range<usize>| {
      let unit = |byte| u32::try_from(unit_of_byte(&value, byte)).unwrap_or(u32::MAX);
      unit(range.start)..unit(range.end)
    };
    TextInputState {
      selection: to_units(&range),
      composition: session.composition.as_ref().map(to_units),
      value,
    }
  }
}
