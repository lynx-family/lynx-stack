// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The read-only offset bridge between a laid-out paragraph's layout bytes
//! and its source units, for a host that addresses the layout in offsets of
//! the text it was built from — an editor's caret and selection.
//!
//! A paragraph is laid out over the UTF-8 bytes of its normalized text with a
//! U+FFFC before each atomic box; the host's offsets are source UTF-16 units. [`OffsetMap`] is the one
//! conversion between the two, read off the paragraph's own source map, so
//! it agrees with the line reports and the range boxes.

use super::content::{BoxAt, SourceMap};
use crate::layout_engine::text::measured;

const OBJECT_LEN: usize = measured::OBJECT_LEN as usize;

#[derive(Clone, Copy)]
pub struct OffsetMap<'a> {
  text: &'a str,
  map: &'a SourceMap,
  cut_byte: usize,
  boxes: &'a [BoxAt],
  shown_boxes: usize,
  length_cut: bool,
}

impl core::fmt::Debug for OffsetMap<'_> {
  fn fmt(&self, formatter: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
    formatter
      .debug_struct("OffsetMap")
      .field("text", &self.text)
      .field("cut_byte", &self.cut_byte)
      .field("shown_boxes", &self.shown_boxes)
      .finish_non_exhaustive()
  }
}

impl<'a> OffsetMap<'a> {
  pub(in crate::layout_engine::text) fn new(
    text: &'a str,
    map: &'a SourceMap,
    cut_byte: usize,
    boxes: &'a [BoxAt],
    shown_boxes: usize,
  ) -> Self {
    Self {
      text,
      map,
      cut_byte,
      boxes,
      shown_boxes: shown_boxes.min(boxes.len()),
      length_cut: false,
    }
  }

  pub(in crate::layout_engine::text) const fn cut_for_length(mut self, cut: bool) -> Self {
    self.length_cut = cut;
    self
  }

  #[must_use]
  pub const fn source_len(&self) -> u32 {
    self.map.source_len()
  }

  #[must_use]
  pub fn boxes_before(&self, unit: u32) -> u32 {
    self.map.boxes_before(unit)
  }

  #[must_use]
  pub const fn cut_byte(&self) -> usize {
    self.cut_byte + OBJECT_LEN * self.shown_boxes
  }

  #[cfg(test)]
  pub(crate) const fn display_text(&self) -> &'a str {
    self.text
  }

  #[must_use]
  pub const fn truncated(&self) -> bool {
    self.length_cut || self.cut_byte < self.text.len() || self.shown_boxes < self.boxes.len()
  }

  #[must_use]
  pub(crate) fn unit_to_byte(&self, unit: u32) -> Option<usize> {
    let byte = self.map.unit_to_byte(self.text, unit)? as usize;
    let shown = &self.boxes[..self.shown_boxes];
    Some(
      match shown.binary_search_by_key(&unit, |entry| entry.unit) {
        Ok(slot) => self.object_byte(slot),
        Err(boxes_before) => byte + OBJECT_LEN * boxes_before,
      },
    )
  }

  #[must_use]
  pub fn unit_to_byte_or_end(&self, unit: u32) -> Option<usize> {
    let shown = self.map.shown_len();
    match unit.cmp(&shown) {
      core::cmp::Ordering::Less => self.unit_to_byte(unit),
      core::cmp::Ordering::Equal => Some(self.text.len() + OBJECT_LEN * self.shown_boxes),
      core::cmp::Ordering::Greater => None,
    }
  }

  #[must_use]
  pub fn byte_to_unit(&self, byte: usize) -> u32 {
    let (text_byte, object) = self.text_byte(byte);
    if let Some(slot) = object {
      return self.boxes[slot].unit;
    }
    let text_byte = self.floor(text_byte);
    if text_byte >= self.text.len() {
      return self.unit_before(byte);
    }
    self.map.byte_to_unit(self.text, Self::narrow(text_byte))
  }

  #[must_use]
  pub fn unit_before(&self, byte: usize) -> u32 {
    let (text_byte, object) = self.text_byte(byte);
    let boxes_before = object.unwrap_or_else(|| self.objects_before(byte));
    let text_byte = self.floor(text_byte).min(self.text.len());
    let unit = self.map.unit_before(self.text, Self::narrow(text_byte));
    boxes_before
      .checked_sub(1)
      .map(|slot| &self.boxes[slot])
      .filter(|entry| entry.byte as usize == text_byte)
      .map_or(unit, |entry| unit.max(entry.unit + 1))
  }

  fn object_byte(&self, slot: usize) -> usize {
    self.boxes[slot].byte as usize + OBJECT_LEN * slot
  }

  fn objects_before(&self, byte: usize) -> usize {
    let mut low = 0;
    let mut high = self.shown_boxes;
    while low < high {
      let mid = low + (high - low) / 2;
      if self.object_byte(mid) < byte {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    low
  }

  fn text_byte(&self, byte: usize) -> (usize, Option<usize>) {
    let before = self.objects_before(byte + 1);
    if let Some(slot) = before.checked_sub(1)
      && byte < self.object_byte(slot) + OBJECT_LEN
    {
      return (self.boxes[slot].byte as usize, Some(slot));
    }
    (byte - OBJECT_LEN * before, None)
  }

  fn floor(&self, byte: usize) -> usize {
    if byte >= self.text.len() {
      return byte;
    }
    let mut byte = byte;
    while !self.text.is_char_boundary(byte) {
      byte -= 1;
    }
    byte
  }

  fn narrow(byte: usize) -> u32 {
    u32::try_from(byte).expect("paragraph text fits u32")
  }
}
