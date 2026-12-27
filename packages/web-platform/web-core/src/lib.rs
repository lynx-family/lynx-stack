/*
 * Copyright 2025 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */

mod constants;
#[cfg(feature = "client")]
mod js_binding;
mod main_thread;

mod style_transformer;

mod template;
pub mod utils;

pub use web_core_style_info::css_tokenizer;

#[cfg(feature = "client")]
pub use main_thread::{
  client::{
    element_apis::event_apis::EventInfo, main_thread_context::MainThreadWasmContext,
    style_manager::StyleManager,
  },
  element_data::LynxElementData,
};
pub use style_transformer::{Generator, StyleTransformer};
pub use template::template_sections::style_info::{
  css_property::{ParsedDeclaration, ValueToken},
  decoded_style_data::DecodedStyleData,
  flattened_style_info::{FlattenedStyleInfo, FlattenedStyleSheet},
  raw_style_info::{RawStyleInfo, Rule, RulePrelude, Selector, StyleSheet},
  raw_style_info_map::RawStyleInfoMap,
  style_info_decoder::StyleInfoDecoder,
};

#[cfg(feature = "encode")]
pub use template::template_sections::style_info::style_info_encoder::{
  encode_style_info, encode_style_info_map,
};

#[cfg(feature = "client")]
pub use template::template_sections::style_info::style_sheet_resource::StyleSheetResource;
