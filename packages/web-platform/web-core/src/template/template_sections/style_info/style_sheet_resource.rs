/*
 * Copyright 2025 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */

use super::decoded_style_data::{copy_to_aligned_vec, serialize_css_og_map, DecodedStyleData};
use rkyv::{AlignedVec, Deserialize};
use std::rc::Rc;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
#[derive(Clone)]
pub struct StyleSheetResource {
  #[cfg(feature = "client")]
  pub(crate) style_content_element: Option<web_sys::Element>,
  #[cfg(feature = "client")]
  pub(crate) font_face_element: Option<web_sys::Element>,

  #[cfg(feature = "server")]
  pub(crate) style_content_str: Option<String>,
  #[cfg(feature = "server")]
  pub(crate) font_face_content_str: Option<String>,

  /// The CSS OG map (only without `enableCSSSelector`), kept as the archived
  /// bytes of a `DecodedStyleData` without style content and read in place:
  /// deserializing it into hash maps of owned strings takes several times the
  /// memory.
  css_og_map: Option<Rc<AlignedVec>>,
}

#[cfg(feature = "client")]
fn create_style_element(
  document: &web_sys::Document,
) -> Result<web_sys::Element, wasm_bindgen::JsError> {
  document
    .create_element("style")
    .map_err(|e| wasm_bindgen::JsError::new(&format!("Failed to create style element: {e:?}")))
}

#[wasm_bindgen]
impl StyleSheetResource {
  /// Creates a resource from the output of `decode_style_info`.
  #[wasm_bindgen(constructor)]
  pub fn new(
    buffer: js_sys::Uint8Array,
    _document: JsValue,
  ) -> Result<StyleSheetResource, wasm_bindgen::JsError> {
    let bytes = copy_to_aligned_vec(&buffer);
    // SAFETY: the buffer is the output of `decode_style_info`.
    let archived = unsafe { rkyv::archived_root::<DecodedStyleData>(&bytes) };
    let style_content = archived.style_content.as_ref().map(|s| s.as_str());
    let font_face_content = archived.font_face_content.as_ref().map(|s| s.as_str());

    #[cfg(feature = "client")]
    let (style_content_element, font_face_element) = {
      let document = _document.unchecked_ref::<web_sys::Document>();
      let create = |content: Option<&str>| -> Result<_, wasm_bindgen::JsError> {
        content
          .map(|content| {
            let element = create_style_element(document)?;
            element.set_text_content(Some(content));
            Ok(element)
          })
          .transpose()
      };
      (create(style_content)?, create(font_face_content)?)
    };

    let css_og_map = match archived
      .css_og_css_id_to_class_selector_name_to_declarations_map
      .as_ref()
    {
      Some(map) => {
        let map = map.deserialize(&mut rkyv::Infallible).map_err(|e| {
          wasm_bindgen::JsError::new(&format!("Failed to decode the CSS OG map: {e:?}"))
        })?;
        Some(Rc::new(serialize_css_og_map(map)?))
      }
      None => None,
    };

    Ok(Self {
      #[cfg(feature = "client")]
      style_content_element,
      #[cfg(feature = "client")]
      font_face_element,
      #[cfg(feature = "server")]
      style_content_str: style_content.map(str::to_owned),
      #[cfg(feature = "server")]
      font_face_content_str: font_face_content.map(str::to_owned),
      css_og_map,
    })
  }

  /// Creates a resource from the parts of a `DecodedStyleSheet`.
  ///
  /// The style content stays a JS string from the decode worker to the
  /// `<style>` element, and only the CSS OG map is copied into linear memory.
  #[cfg(feature = "client")]
  #[wasm_bindgen(js_name = fromDecodedStyleSheet)]
  pub fn from_decoded_style_sheet(
    style_content: Option<js_sys::JsString>,
    font_face_content: Option<js_sys::JsString>,
    css_og_map: Option<js_sys::Uint8Array>,
    document: &web_sys::Document,
  ) -> Result<StyleSheetResource, wasm_bindgen::JsError> {
    let create = |content: Option<js_sys::JsString>| -> Result<_, wasm_bindgen::JsError> {
      content
        .map(|content| {
          let element = create_style_element(document)?;
          // Through `Reflect` rather than `set_text_content`, which takes a
          // `&str` and would copy the string into linear memory and back.
          js_sys::Reflect::set(&element, &JsValue::from_str("textContent"), &content).map_err(
            |e| wasm_bindgen::JsError::new(&format!("Failed to set textContent: {e:?}")),
          )?;
          Ok(element)
        })
        .transpose()
    };
    Ok(Self {
      style_content_element: create(style_content)?,
      font_face_element: create(font_face_content)?,
      #[cfg(feature = "server")]
      style_content_str: None,
      #[cfg(feature = "server")]
      font_face_content_str: None,
      css_og_map: css_og_map.map(|buffer| Rc::new(copy_to_aligned_vec(&buffer))),
    })
  }
}

impl StyleSheetResource {
  pub(crate) fn query_css_og_declarations_by_css_id(
    &self,
    css_id: i32,
    class_name: Vec<String>,
  ) -> String {
    let mut result = String::new();
    if let Some(bytes) = &self.css_og_map {
      // SAFETY: the bytes are a `DecodedStyleData` written by `serialize_css_og_map`.
      let archived = unsafe { rkyv::archived_root::<DecodedStyleData>(bytes) };
      if let Some(map) = archived
        .css_og_css_id_to_class_selector_name_to_declarations_map
        .as_ref()
      {
        if let Some(class_selector_map) = map.get(&css_id) {
          for class_name in class_name.iter() {
            if let Some(declarations) = class_selector_map.get(class_name.as_str()) {
              result.push_str(declarations);
            }
          }
        }
      }
    }
    result
  }
}

#[cfg(test)]
mod tests {
  use super::super::decoded_style_data::serialize_css_og_map;
  use super::StyleSheetResource;
  use fnv::FnvHashMap;
  use std::rc::Rc;

  #[test]
  fn queries_the_archived_css_og_map() {
    let mut class_selector_map = FnvHashMap::default();
    class_selector_map.insert("a".to_string(), "color:red;".to_string());
    class_selector_map.insert("b".to_string(), "width:1px;".to_string());
    let mut map = FnvHashMap::default();
    map.insert(1, class_selector_map);
    let resource = StyleSheetResource {
      #[cfg(feature = "client")]
      style_content_element: None,
      #[cfg(feature = "client")]
      font_face_element: None,
      #[cfg(feature = "server")]
      style_content_str: None,
      #[cfg(feature = "server")]
      font_face_content_str: None,
      css_og_map: Some(Rc::new(
        serialize_css_og_map(map).unwrap_or_else(|_| panic!("serializable")),
      )),
    };

    let query = |css_id: i32, class_names: &[&str]| {
      resource.query_css_og_declarations_by_css_id(
        css_id,
        class_names.iter().map(|name| name.to_string()).collect(),
      )
    };
    // In the order of the class names, skipping the ones without declarations.
    assert_eq!(query(1, &["b", "missing", "a"]), "width:1px;color:red;");
    assert_eq!(query(2, &["a"]), "");
  }
}
