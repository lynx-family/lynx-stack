// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The one conversion between the two offset spaces editing speaks.
//!
//! Every offset that crosses `web-core-engine`'s public editing surface — a command's
//! range, [`super::TextInputState`]'s selection and composition — is a count
//! of UTF-16 code units into the host's value, the unit the DOM, the Input
//! Events specification and every platform input method use. Everything
//! inside — the value's `String`, the paragraph's carets — is a UTF-8 byte offset.
//! These functions are the only place one becomes the other, so a surrogate
//! pair is decided once.

pub(crate) fn unit_of_byte(text: &str, byte: usize) -> usize {
  let mut units = 0;
  for (start, character) in text.char_indices() {
    if start + character.len_utf8() > byte {
      break;
    }
    units += character.len_utf16();
  }
  units
}

pub(crate) fn byte_of_unit_floor(text: &str, unit: usize) -> usize {
  let mut units = 0;
  for (start, character) in text.char_indices() {
    units += character.len_utf16();
    if units > unit {
      return start;
    }
  }
  text.len()
}

pub(crate) fn floor_char_boundary(text: &str, byte: usize) -> usize {
  if byte >= text.len() {
    return text.len();
  }
  let mut byte = byte;
  while !text.is_char_boundary(byte) {
    byte -= 1;
  }
  byte
}

#[cfg(test)]
mod tests {
  use super::*;

  const MIXED: &str = "a😀👩\u{200d}💻e\u{301}中\r\nz";

  #[test]
  fn every_boundary_round_trips() {
    let mut unit = 0;
    for (byte, character) in MIXED.char_indices() {
      assert_eq!(byte_of_unit_floor(MIXED, unit), byte);
      assert_eq!(unit_of_byte(MIXED, byte), unit);
      unit += character.len_utf16();
    }
    assert_eq!(byte_of_unit_floor(MIXED, unit), MIXED.len());
    assert_eq!(unit_of_byte(MIXED, MIXED.len()), unit);
  }

  #[test]
  fn a_unit_inside_a_surrogate_pair_is_rounded_down() {
    assert_eq!(byte_of_unit_floor("a😀", 2), 1);
    assert_eq!(byte_of_unit_floor("a😀", 3), 5);
    let zwj = "👩\u{200d}💻";
    assert_eq!(byte_of_unit_floor(zwj, 1), 0);
    assert_eq!(byte_of_unit_floor(zwj, 2), 4);
    assert_eq!(byte_of_unit_floor(zwj, 3), 7);
    assert_eq!(byte_of_unit_floor(zwj, 4), 7);
  }

  #[test]
  fn combining_marks_and_crlf_are_ordinary_code_units() {
    let text = "e\u{301}";
    assert_eq!(byte_of_unit_floor(text, 1), 1);
    assert_eq!(unit_of_byte(text, 3), 2);
    assert_eq!(byte_of_unit_floor("\r\n", 1), 1);
  }

  #[test]
  fn offsets_past_the_end_are_clamped() {
    assert_eq!(byte_of_unit_floor("ab", 3), 2);
    assert_eq!(unit_of_byte("ab", 9), 2);
    assert_eq!(unit_of_byte("中z", 1), 0);
    assert_eq!(floor_char_boundary("中z", 2), 0);
    assert_eq!(floor_char_boundary("中z", 9), 4);
  }
}
