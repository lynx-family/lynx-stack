/*
 * Copyright 2026 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */

use super::raw_style_info::RawStyleInfo;
use super::raw_style_info_map::RawStyleInfoMap;
use super::style_info_decoder::StyleInfoDecoder;
use wasm_bindgen::prelude::*;

/// Encodes a `RawStyleInfo` into the bytes of a `StyleInfo` section.
#[wasm_bindgen]
pub fn encode_style_info(style_info: &mut RawStyleInfo) -> Result<js_sys::Uint8Array, JsError> {
  update_style_content_str_size_hint(style_info)?;
  let serialized = style_info
    .to_bytes()
    .map_err(|e| JsError::new(&format!("Failed to encode RawStyleInfo: {e:?}")))?;
  Ok(js_sys::Uint8Array::from(serialized.as_slice()))
}

/// Encodes a `RawStyleInfoMap` into the bytes of a `CustomSectionsStyleInfo`
/// section.
#[wasm_bindgen]
pub fn encode_style_info_map(
  style_info_map: &mut RawStyleInfoMap,
) -> Result<js_sys::Uint8Array, JsError> {
  for style_info in style_info_map.name_to_style_info.values_mut() {
    update_style_content_str_size_hint(style_info)?;
  }
  let serialized = style_info_map
    .to_bytes()
    .map_err(|e| JsError::new(&format!("Failed to encode RawStyleInfoMap: {e:?}")))?;
  Ok(js_sys::Uint8Array::from(serialized.as_slice()))
}

fn update_style_content_str_size_hint(style_info: &mut RawStyleInfo) -> Result<(), JsError> {
  let decoded_style_info =
    StyleInfoDecoder::new(style_info.clone(), None, true, false, false, false, false)?;
  style_info.style_content_str_size_hint = decoded_style_info.style_content.len();
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::super::raw_style_info::{Rule, RulePrelude, Selector};
  use super::*;
  use wasm_bindgen_test::*;

  fn build_style_info(class_name: &str, value: &str) -> RawStyleInfo {
    let mut raw = RawStyleInfo::new();
    let mut rule = Rule::new("StyleRule".to_string()).expect("rule should build");
    let mut selector = Selector::new();
    selector
      .push_one_selector_section("ClassSelector".to_string(), class_name.to_string())
      .expect("selector section should build");
    let mut prelude = RulePrelude::new();
    prelude.push_selector(selector);
    rule.set_prelude(prelude);
    rule.push_declaration("background-color".to_string(), value.to_string());
    raw.push_rule(0, rule);
    raw
  }

  #[wasm_bindgen_test]
  fn test_raw_style_info_map_roundtrip() {
    let mut map = RawStyleInfoMap::new();
    map.insert("foo".to_string(), build_style_info("foo", "red"));
    map.insert("bar".to_string(), build_style_info("bar", "green"));
    // the later one wins
    map.insert("foo".to_string(), build_style_info("foo", "blue"));

    let bytes = encode_style_info_map(&mut map).expect("Should encode");
    let mut buf = vec![0u8; bytes.length() as usize];
    bytes.copy_to(&mut buf);
    let mut decoded = unsafe { rkyv::from_bytes_unchecked::<RawStyleInfoMap>(&buf) }
      .expect("RawStyleInfoMap decode should succeed");

    assert_eq!(decoded.name_to_style_info.len(), 2);
    for (name, value) in [("foo", "blue"), ("bar", "green")] {
      let style_info = decoded
        .name_to_style_info
        .remove(name)
        .expect("section should exist");
      assert!(style_info.style_content_str_size_hint > 0);
      let style_content = StyleInfoDecoder::new(style_info, None, true, false, false, false, false)
        .expect("StyleInfoDecoder should succeed")
        .style_content;
      assert!(style_content.contains(&format!(".{name}")));
      assert!(style_content.contains(&format!("background-color:{value};")));
    }
  }
}
