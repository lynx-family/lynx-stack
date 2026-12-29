// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Little-endian byte cursor over a section.

use super::DecodeError;

pub(super) struct Reader<'a> {
  bytes: &'a [u8],
  pos: usize,
}

impl<'a> Reader<'a> {
  pub(super) fn new(bytes: &'a [u8]) -> Self {
    Self { bytes, pos: 0 }
  }

  pub(super) fn remaining(&self) -> usize {
    self.bytes.len() - self.pos
  }

  pub(super) fn is_empty(&self) -> bool {
    self.remaining() == 0
  }

  pub(super) fn read_bytes(&mut self, len: usize) -> Result<&'a [u8], DecodeError> {
    if self.remaining() < len {
      return Err(DecodeError::UnexpectedEof {
        offset: self.pos,
        needed: len - self.remaining(),
      });
    }
    let slice = &self.bytes[self.pos..self.pos + len];
    self.pos += len;
    Ok(slice)
  }

  pub(super) fn read_u32(&mut self) -> Result<u32, DecodeError> {
    let bytes = self.read_bytes(4)?;
    Ok(u32::from_le_bytes(
      bytes.try_into().expect("length checked"),
    ))
  }
}
