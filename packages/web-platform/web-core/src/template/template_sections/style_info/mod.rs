/*
 * Copyright 2025 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */

pub(crate) mod decoded_style_data;
pub(crate) mod flattened_style_info;
pub(crate) mod style_info_decoder;
#[cfg(feature = "encode")]
pub(crate) mod style_info_encoder;
use fnv::FnvHashMap;
use raw_style_info::RawStyleInfo;
pub(crate) use web_core_style_info::{css_property, raw_style_info, raw_style_info_map};
type CssOgClassSelectorNameToDeclarationsMap = FnvHashMap<String, String>;
type CssOgCssIdToClassSelectorNameToDeclarationsMap =
  FnvHashMap<i32, CssOgClassSelectorNameToDeclarationsMap>;

#[cfg(any(feature = "client", feature = "server"))]
pub(crate) mod style_sheet_resource;
#[cfg(any(feature = "client", feature = "server"))]
pub use style_sheet_resource::StyleSheetResource;

#[cfg(test)]
use raw_style_info::*;
