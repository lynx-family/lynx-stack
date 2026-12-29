/*
 * Copyright 2026 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */

use crate::raw_style_info::RawStyleInfo;
use fnv::FnvHashMap;
#[cfg(feature = "encode")]
use rkyv::Serialize;
use rkyv::{Archive, Deserialize};
#[cfg(feature = "wasm-bindgen")]
use wasm_bindgen::prelude::*;

/**
 * The style sheets carried by the custom sections of a template.
 * Each custom section whose encoding is `CSS` is keyed by its section name.
 */
#[derive(Clone, Default, Archive, Deserialize)]
#[cfg_attr(feature = "encode", derive(Serialize))]
#[cfg_attr(feature = "validation", archive(check_bytes))]
#[cfg_attr(feature = "wasm-bindgen", wasm_bindgen)]
pub struct RawStyleInfoMap {
  #[cfg_attr(feature = "wasm-bindgen", wasm_bindgen(skip))]
  pub name_to_style_info: FnvHashMap<String, RawStyleInfo>,
}

#[cfg_attr(feature = "wasm-bindgen", wasm_bindgen)]
impl RawStyleInfoMap {
  #[cfg_attr(feature = "wasm-bindgen", wasm_bindgen(constructor))]
  pub fn new() -> Self {
    Self::default()
  }

  /**
   * Sets the style info of the custom section identified by `name`.
   * An existing style info with the same name is replaced.
   * @param name - The name of the custom section.
   * @param style_info - The style info of the custom section.
   */
  pub fn insert(&mut self, name: String, style_info: RawStyleInfo) {
    self.name_to_style_info.insert(name, style_info);
  }
}

#[cfg(feature = "encode")]
impl RawStyleInfoMap {
  /// Serializes the map into the bytes of a `CustomSectionsStyleInfo` section.
  ///
  /// The `style_content_str_size_hint` of each style info is written as it is:
  /// set them first.
  // Inlined so that the serializers are instantiated in the calling crate, and
  // not a second time next to the ones it already has: it keeps the Wasm small.
  #[inline]
  pub fn to_bytes(&self) -> Result<rkyv::AlignedVec, crate::SerializeError> {
    rkyv::to_bytes::<_, 1024>(self)
  }
}
