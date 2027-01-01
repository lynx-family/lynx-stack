// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Payload encodings shared by several sections.

use std::collections::BTreeMap;

use super::DecodeError;
use super::reader::Reader;

pub(super) fn decode_string_map(
  bytes: &[u8],
  section: &'static str,
) -> Result<BTreeMap<String, String>, DecodeError> {
  let mut reader = Reader::new(bytes);
  let count = reader.read_u32()?;
  let mut map = BTreeMap::new();
  for _ in 0..count {
    let key = decode_utf8_field(&mut reader, section)?;
    let value = decode_utf8_field(&mut reader, section)?;
    map.insert(key.to_owned(), value.to_owned());
  }
  if !reader.is_empty() {
    return Err(DecodeError::InvalidSection {
      section,
      reason: format!("{} trailing bytes after string map", reader.remaining()),
    });
  }
  Ok(map)
}

fn decode_utf8_field<'a>(
  reader: &mut Reader<'a>,
  section: &'static str,
) -> Result<&'a str, DecodeError> {
  let len = reader.read_u32()? as usize;
  let bytes = reader.read_bytes(len)?;
  std::str::from_utf8(bytes).map_err(|e| DecodeError::InvalidSection {
    section,
    reason: format!("invalid UTF-8: {e}"),
  })
}

fn decode_utf16_text(bytes: &[u8], section: &'static str) -> Result<String, DecodeError> {
  if !bytes.len().is_multiple_of(2) {
    return Err(DecodeError::InvalidSection {
      section,
      reason: format!("UTF-16 payload has odd length {}", bytes.len()),
    });
  }
  let units = bytes.as_chunks::<2>().0;
  if units.iter().all(|&[low, high]| high == 0 && low.is_ascii()) {
    let ascii = units.iter().map(|&[low, _]| low).collect();
    return Ok(String::from_utf8(ascii).expect("ASCII is UTF-8"));
  }
  let units: Vec<u16> = units.iter().map(|pair| u16::from_le_bytes(*pair)).collect();
  String::from_utf16(&units).map_err(|e| DecodeError::InvalidSection {
    section,
    reason: format!("invalid UTF-16: {e}"),
  })
}

pub(super) fn decode_utf16_json(
  bytes: &[u8],
  section: &'static str,
) -> Result<serde_json::Value, DecodeError> {
  decode_json(&decode_utf16_text(bytes, section)?, section)
}

pub(super) fn decode_json(
  text: &str,
  section: &'static str,
) -> Result<serde_json::Value, DecodeError> {
  serde_json::from_str(text).map_err(|source| DecodeError::Json { section, source })
}
