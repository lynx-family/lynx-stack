// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Writes one flush of UI ops at a time into reused buffers.
//!
//! The op section, the string index, the UTF-8 bytes and the intern table
//! keep their capacity across flushes, so once a page has warmed up an op
//! costs no allocation; `finish` allocates only the buffer it hands to
//! the engine's program. The intern table is an open-addressing table of
//! string numbers whose keys are the bytes already in the UTF-8 section, so
//! looking up a string is one hash and one probe sequence and never copies
//! the string to make a key. A `SetText` record has a length known only at
//! its end, so `TextWriter` reserves the head word and the line and run
//! counts and patches them when it is dropped, after appending the line
//! heights and the runs' content heights and inline elements it kept in
//! reused buffers.

use core::ops::Range;

use super::{
  FieldBasis, HEADER_WORDS, Kind, Layout, LineEnd, MAGIC, NONE, NodeId, PictureRequest, Placement,
  ScrollOp, VERSION, animation, opcode,
};
use crate::ops::animation::Effect;

#[derive(Clone, Copy, Debug)]
struct Interned {
  offset: u32,
  len: u32,
  hash: u32,
}

#[derive(Debug, Default)]
pub(crate) struct OpWriter {
  ops: Vec<u32>,
  strings: Vec<Interned>,
  utf8: Vec<u8>,
  slots: Vec<u32>,
  line_heights: Vec<u32>,
  run_tails: Vec<u32>,
  pub(super) sequence: u32,
}

fn hash(bytes: &[u8]) -> u32 {
  let mut state: u32 = 0x811C_9DC5;
  for &byte in bytes {
    state ^= u32::from(byte);
    state = state.wrapping_mul(0x0100_0193);
  }
  state
}

pub(super) fn word_count(len: usize) -> u32 {
  u32::try_from(len).expect("a flush section exceeds u32::MAX")
}

impl OpWriter {
  #[must_use]
  pub(crate) fn new() -> Self {
    Self::default()
  }

  #[must_use]
  pub(crate) fn sequence(&self) -> u32 {
    self.sequence
  }

  #[must_use]
  pub(crate) fn is_empty(&self) -> bool {
    self.ops.is_empty()
  }

  fn intern(&mut self, text: &str) -> u32 {
    if (self.strings.len() + 1) * 2 > self.slots.len() {
      self.grow();
    }
    let bytes = text.as_bytes();
    let hash = hash(bytes);
    let mask = self.slots.len() - 1;
    let mut slot = hash as usize & mask;
    loop {
      let number = self.slots[slot];
      if number == NONE {
        let number = word_count(self.strings.len());
        self.strings.push(Interned {
          offset: word_count(self.utf8.len()),
          len: word_count(bytes.len()),
          hash,
        });
        self.utf8.extend_from_slice(bytes);
        self.slots[slot] = number;
        return number;
      }
      let entry = self.strings[number as usize];
      if entry.hash == hash
        && &self.utf8[entry.offset as usize..(entry.offset + entry.len) as usize] == bytes
      {
        return number;
      }
      slot = (slot + 1) & mask;
    }
  }

  fn intern_optional(&mut self, text: Option<&str>) -> u32 {
    text.map_or(NONE, |text| self.intern(text))
  }

  fn grow(&mut self) {
    let capacity = (self.slots.len() * 2).max(64);
    self.slots.clear();
    self.slots.resize(capacity, NONE);
    let mask = capacity - 1;
    for (number, entry) in self.strings.iter().enumerate() {
      let mut slot = entry.hash as usize & mask;
      while self.slots[slot] != NONE {
        slot = (slot + 1) & mask;
      }
      self.slots[slot] = word_count(number);
    }
  }

  fn record(&mut self, code: u8, operands: &[u32]) {
    self
      .ops
      .push(u32::from(code) | (word_count(operands.len()) << 8));
    self.ops.extend_from_slice(operands);
  }

  pub(crate) fn create(&mut self, id: NodeId, kind: Kind) {
    self.record(opcode::CREATE, &[id, kind as u32]);
  }

  pub(crate) fn insert(&mut self, parent: NodeId, child: NodeId, before: Option<NodeId>) {
    self.record(opcode::INSERT, &[parent, child, before.unwrap_or(NONE)]);
  }

  pub(crate) fn remove(&mut self, parent: NodeId, child: NodeId) {
    self.record(opcode::REMOVE, &[parent, child]);
  }

  pub(crate) fn destroy(&mut self, id: NodeId) {
    self.record(opcode::DESTROY, &[id]);
  }

  pub(crate) fn set_attribute(&mut self, id: NodeId, name: &str, value: &str) {
    let name = self.intern(name);
    let value = self.intern(value);
    self.record(opcode::SET_ATTRIBUTE, &[id, name, value]);
  }

  pub(crate) fn remove_attribute(&mut self, id: NodeId, name: &str) {
    let name = self.intern(name);
    self.record(opcode::REMOVE_ATTRIBUTE, &[id, name]);
  }

  pub(crate) fn set_style(&mut self, id: NodeId, property: &str, value: &str) {
    let property = self.intern(property);
    let value = self.intern(value);
    self.record(opcode::SET_STYLE, &[id, property, value]);
  }

  pub(crate) fn remove_style(&mut self, id: NodeId, property: &str) {
    let property = self.intern(property);
    self.record(opcode::REMOVE_STYLE, &[id, property]);
  }

  pub(crate) fn set_layout(&mut self, id: NodeId, layout: &Layout, placement: Placement) {
    let flags = placement.flags();
    let (scroll_width, scroll_height) = placement.scroll_extent.unwrap_or_default();
    let Layout {
      x,
      y,
      width,
      height,
      padding: p,
      border: b,
    } = *layout;
    self.record(
      opcode::SET_LAYOUT,
      &[
        id,
        x.to_bits(),
        y.to_bits(),
        width.to_bits(),
        height.to_bits(),
        p.top.to_bits(),
        p.right.to_bits(),
        p.bottom.to_bits(),
        p.left.to_bits(),
        b.top.to_bits(),
        b.right.to_bits(),
        b.bottom.to_bits(),
        b.left.to_bits(),
        flags,
        scroll_width.to_bits(),
        scroll_height.to_bits(),
      ][..match (flags, placement.scroll_extent) {
        (0, _) => 13,
        (_, None) => 14,
        (_, Some(_)) => 16,
      }],
    );
  }

  pub(crate) fn set_text(&mut self, id: NodeId) -> TextWriter<'_> {
    let head = self.ops.len();
    self.ops.extend_from_slice(&[0, id, 0]);
    self.line_heights.clear();
    self.run_tails.clear();
    TextWriter {
      writer: self,
      head,
      lines: 0,
      run_count_at: None,
    }
  }

  pub(crate) fn set_loose_text(&mut self, id: NodeId, text: &str, ends: &[LineEnd]) {
    let mut operands = vec![id, self.intern(text), word_count(ends.len())];
    for end in ends {
      operands.extend([end.at, end.held, u32::from(end.breaks)]);
    }
    self.record(opcode::SET_LOOSE_TEXT, &operands);
  }

  pub(crate) fn scroll(&mut self, op: &ScrollOp) {
    op.encode(|code, operands| self.record(code, operands));
  }

  pub(crate) fn set_animations(&mut self, id: NodeId, effects: &[Effect<'_>]) {
    let operands = animation::encode(id, effects, |text| self.intern(text));
    self.record(opcode::SET_ANIMATIONS, &operands);
  }

  pub(crate) fn enable_event(&mut self, id: NodeId, name: &str) {
    let name = self.intern(name);
    self.record(opcode::ENABLE_EVENT, &[id, name]);
  }

  pub(crate) fn disable_event(&mut self, id: NodeId, name: &str) {
    let name = self.intern(name);
    self.record(opcode::DISABLE_EVENT, &[id, name]);
  }

  pub(crate) fn set_root(&mut self, id: NodeId) {
    self.record(opcode::SET_ROOT, &[id]);
  }

  pub(crate) fn set_inline(&mut self, id: NodeId, parent: NodeId) {
    self.record(opcode::SET_INLINE, &[id, parent]);
  }

  pub(crate) fn load_picture(&mut self, source: &str, request: PictureRequest<'_>) {
    let source = self.intern(source);
    let [markup, crossorigin, referrerpolicy] =
      [request.markup, request.crossorigin, request.referrerpolicy]
        .map(|text| self.intern_optional(text));
    self.record(
      opcode::LOAD_PICTURE,
      &[source, markup, crossorigin, referrerpolicy],
    );
  }

  pub(crate) fn forget_picture(&mut self, source: &str) {
    let source = self.intern(source);
    self.record(opcode::FORGET_PICTURE, &[source]);
  }

  pub(crate) fn set_picture(&mut self, id: NodeId, source: Option<&str>) {
    let source = self.intern_optional(source);
    self.record(opcode::SET_PICTURE, &[id, source]);
  }

  pub(crate) fn set_parameter(&mut self, id: NodeId, name: &str, value: Option<&str>) {
    let name = self.intern(name);
    let value = self.intern_optional(value);
    self.record(opcode::SET_PARAMETER, &[id, name, value]);
  }

  pub(crate) fn set_field_value(
    &mut self,
    id: NodeId,
    basis: FieldBasis,
    value: &str,
    selection: &Range<u32>,
  ) {
    let value = self.intern(value);
    self.record(
      opcode::SET_FIELD_VALUE,
      &[
        id,
        basis.version,
        basis.seen,
        selection.start,
        selection.end,
        value,
      ],
    );
  }

  pub(crate) fn set_field_selection(
    &mut self,
    id: NodeId,
    basis: FieldBasis,
    selection: &Range<u32>,
  ) {
    self.record(
      opcode::SET_FIELD_SELECTION,
      &[
        id,
        basis.version,
        basis.seen,
        selection.start,
        selection.end,
      ],
    );
  }

  pub(crate) fn set_field_focus(&mut self, id: NodeId, focused: bool) {
    self.record(opcode::SET_FIELD_FOCUS, &[id, u32::from(focused)]);
  }

  #[must_use]
  pub(crate) fn finish(&mut self, flags: u32) -> Vec<u8> {
    self.record(opcode::FINISH, &[flags]);
    let padded = self.utf8.len().next_multiple_of(4);
    let words = HEADER_WORDS + self.ops.len() + self.strings.len() * 2;
    let mut out = Vec::with_capacity(words * 4 + padded);
    let header = [
      MAGIC,
      VERSION,
      self.sequence,
      word_count(self.ops.len()),
      word_count(self.strings.len()),
      word_count(self.utf8.len()),
    ];
    for word in header.iter().chain(&self.ops) {
      out.extend_from_slice(&word.to_le_bytes());
    }
    for entry in &self.strings {
      out.extend_from_slice(&entry.offset.to_le_bytes());
      out.extend_from_slice(&entry.len.to_le_bytes());
    }
    out.extend_from_slice(&self.utf8);
    out.resize(words * 4 + padded, 0);
    self.ops.clear();
    if self.ops.capacity() > 4096 {
      self.ops.shrink_to(2048);
    }
    self.strings.clear();
    if self.strings.capacity() > 1024 {
      self.strings.shrink_to(512);
    }
    self.utf8.clear();
    if self.utf8.capacity() > 16384 {
      self.utf8.shrink_to(8192);
    }
    if self.slots.len() > 2048 {
      self.slots.clear();
      self.slots.resize(1024, NONE);
      self.slots.shrink_to_fit();
    } else {
      self.slots.fill(NONE);
    }
    self.sequence = self.sequence.wrapping_add(1);
    out
  }
}

#[derive(Debug)]
pub(crate) struct TextWriter<'w> {
  writer: &'w mut OpWriter,
  head: usize,
  lines: u32,
  run_count_at: Option<usize>,
}

impl TextWriter<'_> {
  pub(crate) fn line(&mut self, baseline: f32, height: f32) -> &mut Self {
    self.lines += 1;
    self.run_count_at = Some(self.writer.ops.len() + 1);
    self.writer.ops.extend_from_slice(&[baseline.to_bits(), 0]);
    self.writer.line_heights.push(height.to_bits());
    self
  }

  pub(crate) fn run(&mut self, x: f32, width: f32, text: &str, style: &str) -> &mut Self {
    let at = self
      .run_count_at
      .expect("TextWriter::run before the first line");
    let text = self.writer.intern(text);
    let style = self.writer.intern(style);
    self.writer.ops[at] += 1;
    self
      .writer
      .ops
      .extend_from_slice(&[x.to_bits(), width.to_bits(), text, style]);
    self.writer.run_tails.extend_from_slice(&[0, NONE]);
    self
  }

  pub(crate) fn within(&mut self, content_height: f32, inline: Option<NodeId>) -> &mut Self {
    let tail = self
      .writer
      .run_tails
      .last_chunk_mut::<2>()
      .expect("TextWriter::within before the first run");
    *tail = [content_height.to_bits(), inline.unwrap_or(NONE)];
    self
  }
}

impl Drop for TextWriter<'_> {
  fn drop(&mut self) {
    let writer = &mut *self.writer;
    writer.ops.extend_from_slice(&writer.line_heights);
    writer.ops.extend_from_slice(&writer.run_tails);
    let operands = word_count(self.writer.ops.len() - self.head - 1);
    assert!(
      operands <= 0x00FF_FFFF,
      "a SetText record exceeds 2^24 operand words"
    );
    self.writer.ops[self.head] = u32::from(opcode::SET_TEXT) | (operands << 8);
    self.writer.ops[self.head + 2] = self.lines;
  }
}
