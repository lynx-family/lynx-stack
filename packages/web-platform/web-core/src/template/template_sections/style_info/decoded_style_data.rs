/*
 * Copyright 2025 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */

use super::raw_style_info::RawStyleInfo;
use super::style_info_decoder::{DecodeOptions, StyleInfoDecoder};
use rkyv::{AlignedVec, Archive, Deserialize, Serialize};
use wasm_bindgen::prelude::*;

#[derive(Archive, Deserialize, Serialize)]
pub struct DecodedStyleData {
  pub(super) style_content: Option<String>,
  // the font face should be placed at the head of the css content, therefore we use a separate buffer
  pub(super) font_face_content: Option<String>,
  // if we are processing font_face, the declaration should be pushed to font_face_content for generating
  pub(super) css_og_css_id_to_class_selector_name_to_declarations_map:
    Option<super::CssOgCssIdToClassSelectorNameToDeclarationsMap>,
}

impl From<StyleInfoDecoder> for DecodedStyleData {
  fn from(decoder: StyleInfoDecoder) -> Self {
    DecodedStyleData {
      style_content: Some(decoder.style_content),
      font_face_content: Some(decoder.font_face_content),
      css_og_css_id_to_class_selector_name_to_declarations_map: decoder
        .css_og_css_id_to_class_selector_name_to_declarations_map,
    }
  }
}

impl TryFrom<js_sys::Uint8Array> for DecodedStyleData {
  type Error = wasm_bindgen::JsError;
  fn try_from(buffer: js_sys::Uint8Array) -> Result<DecodedStyleData, Self::Error> {
    let buf = buffer.to_vec();
    let data = unsafe { rkyv::from_bytes_unchecked::<DecodedStyleData>(&buf) }.map_err(|e| {
      wasm_bindgen::JsError::new(&format!("Failed to decode DecodedStyleData: {e:?}"))
    })?;
    Ok(data)
  }
}

/// Copies a JS buffer into linear memory with the alignment rkyv's archived
/// types need, so that it can be read in place with `rkyv::archived_root`.
pub(super) fn copy_to_aligned_vec(buffer: &js_sys::Uint8Array) -> AlignedVec {
  let mut bytes = AlignedVec::with_capacity(buffer.length() as usize);
  bytes.resize(buffer.length() as usize, 0);
  buffer.copy_to(bytes.as_mut_slice());
  bytes
}

/// Serializes the CSS OG map alone, as a `DecodedStyleData` without its style
/// content, which is what `StyleSheetResource` keeps.
pub(super) fn serialize_css_og_map(
  map: super::CssOgCssIdToClassSelectorNameToDeclarationsMap,
) -> Result<AlignedVec, wasm_bindgen::JsError> {
  rkyv::to_bytes::<_, 1024>(&DecodedStyleData {
    style_content: None,
    font_face_content: None,
    css_og_css_id_to_class_selector_name_to_declarations_map: Some(map),
  })
  .map_err(|e| wasm_bindgen::JsError::new(&format!("Failed to encode the CSS OG map: {e:?}")))
}

/// Decodes the `StyleInfo` section of a bundle.
///
/// The section is read in place and its rules are deserialized one at a time,
/// so that the whole `RawStyleInfo` (several times the size of the section) is
/// never alive in linear memory, which never shrinks.
fn decode_raw_style_info(
  buffer: &js_sys::Uint8Array,
  options: DecodeOptions,
) -> Result<StyleInfoDecoder, wasm_bindgen::JsError> {
  let bytes = copy_to_aligned_vec(buffer);
  // SAFETY: the buffer is a `StyleInfo` section written by `RawStyleInfo::encode`.
  let archived = unsafe { rkyv::archived_root::<RawStyleInfo>(&bytes) };
  StyleInfoDecoder::from_archived(archived, options)
}

#[wasm_bindgen]
pub fn decode_style_info(
  buffer: js_sys::Uint8Array,
  entry_name: Option<String>,
  config_enable_css_selector: bool,
  transform_vw: bool,
  transform_vh: bool,
  transform_rem: bool,
  transform_sp: bool,
) -> Result<js_sys::Uint8Array, wasm_bindgen::JsError> {
  let decode_data: DecodedStyleData = decode_raw_style_info(
    &buffer,
    DecodeOptions {
      entry_name,
      config_enable_css_selector,
      transform_vw,
      transform_vh,
      transform_rem,
      transform_sp,
      chunk_style_content: false,
    },
  )?
  .into();

  let serialized = rkyv::to_bytes::<_, 1024>(&decode_data).map_err(|e| {
    wasm_bindgen::JsError::new(&format!("Failed to encode DecodedStyleData: {e:?}"))
  })?;

  Ok(js_sys::Uint8Array::from(serialized.as_slice()))
}

#[cfg(feature = "client")]
#[wasm_bindgen(typescript_custom_section)]
const DECODED_STYLE_SHEET_TYPE: &'static str = r#"
/**
 * A decoded `StyleInfo` section, in the shape the main thread consumes it: the
 * style content as strings, which never enter the main thread's linear memory,
 * and the CSS OG map (only without `enableCSSSelector`) as serialized bytes.
 */
export interface DecodedStyleSheet {
  styleContent: string;
  fontFaceContent: string;
  cssOgMap?: Uint8Array;
}
"#;

#[cfg(feature = "client")]
#[wasm_bindgen]
extern "C" {
  #[wasm_bindgen(typescript_type = "DecodedStyleSheet")]
  pub type DecodedStyleSheet;
}

#[cfg(feature = "client")]
impl TryFrom<StyleInfoDecoder> for DecodedStyleSheet {
  type Error = wasm_bindgen::JsError;
  fn try_from(mut decoder: StyleInfoDecoder) -> Result<DecodedStyleSheet, Self::Error> {
    let result = js_sys::Object::new();
    let set = |key: &str, value: &JsValue| {
      js_sys::Reflect::set(&result, &JsValue::from_str(key), value)
        .map(|_| ())
        .map_err(|e| wasm_bindgen::JsError::new(&format!("Failed to set {key}: {e:?}")))
    };
    set("styleContent", &decoder.take_style_content())?;
    let StyleInfoDecoder {
      font_face_content,
      css_og_css_id_to_class_selector_name_to_declarations_map: css_og_map,
      ..
    } = decoder;
    set(
      "fontFaceContent",
      &js_sys::JsString::from(font_face_content.as_str()),
    )?;
    // Released before the CSS OG map is serialized, so that the two are not
    // alive at the same time.
    drop(font_face_content);
    if let Some(map) = css_og_map {
      let serialized = serialize_css_og_map(map)?;
      set("cssOgMap", &js_sys::Uint8Array::from(serialized.as_slice()))?;
    }
    Ok(result.unchecked_into())
  }
}

/// Decodes the `StyleInfo` section of a bundle for the main thread's
/// `StyleSheetResource.fromDecodedStyleSheet`.
#[cfg(feature = "client")]
#[wasm_bindgen]
pub fn decode_style_sheet(
  buffer: js_sys::Uint8Array,
  entry_name: Option<String>,
  config_enable_css_selector: bool,
  transform_vw: bool,
  transform_vh: bool,
  transform_rem: bool,
  transform_sp: bool,
) -> Result<DecodedStyleSheet, wasm_bindgen::JsError> {
  decode_raw_style_info(
    &buffer,
    DecodeOptions {
      entry_name,
      config_enable_css_selector,
      transform_vw,
      transform_vh,
      transform_rem,
      transform_sp,
      chunk_style_content: true,
    },
  )?
  .try_into()
}

/// Decodes the style info of a JSON template, built in JS as a `RawStyleInfo`,
/// in the shape `decode_style_sheet` returns.
#[cfg(feature = "client")]
#[wasm_bindgen]
pub fn decode_legacy_json_style_sheet(
  raw_style_info: RawStyleInfo,
  config_enable_css_selector: bool,
  entry_name: Option<String>,
  transform_vw: bool,
  transform_vh: bool,
  transform_rem: bool,
  transform_sp: bool,
) -> Result<DecodedStyleSheet, wasm_bindgen::JsError> {
  StyleInfoDecoder::from_raw_style_info(
    raw_style_info,
    DecodeOptions {
      entry_name,
      config_enable_css_selector,
      transform_vw,
      transform_vh,
      transform_rem,
      transform_sp,
      chunk_style_content: true,
    },
  )?
  .try_into()
}

#[wasm_bindgen]
pub fn get_style_content(buffer: js_sys::Uint8Array) -> Result<String, wasm_bindgen::JsError> {
  let decode_data = DecodedStyleData::try_from(buffer).map_err(|e| {
    wasm_bindgen::JsError::new(&format!("Failed to decode from Uint8Array: {e:?}",))
  })?;
  Ok(decode_data.style_content.unwrap_or_default())
}

#[wasm_bindgen]
pub fn get_font_face_content(buffer: js_sys::Uint8Array) -> Result<String, wasm_bindgen::JsError> {
  let decode_data = DecodedStyleData::try_from(buffer).map_err(|e| {
    wasm_bindgen::JsError::new(&format!("Failed to decode from Uint8Array: {e:?}",))
  })?;
  Ok(decode_data.font_face_content.unwrap_or_default())
}
