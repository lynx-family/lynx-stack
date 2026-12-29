// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What the engine reads of a Lynx **web** binary template (`.web.bundle`).
//!
//! The page's decode worker takes the container apart
//! (`ts/runtime/resource-loader.ts`), so what arrives here is one
//! `BundleSections`: the page configuration as JSON text, and the bytes of the
//! other sections as the bundle has them, the background scripts excepted, which
//! the page keeps. `decode` reads each. The style
//! sections are read by `web-core-style-info`, which checks the bytes, and
//! lowered in place. A section that is absent leaves its part empty; one that
//! does not decode refuses the whole bundle. `read_style_info` is the read of the
//! `StyleInfo` section alone, for a sheet that takes the place of a card's own.

mod error;
mod reader;
mod sections;
#[cfg(test)]
mod tests;

use std::collections::BTreeMap;
use std::sync::Arc;

pub(crate) use error::DecodeError;
use serde_json::{Map, Value};
use web_core_engine::lynx::page::{PageConfig, PreparsedStyleSheet};
use web_core_style_info::validation::{AlignedSection, check_style_info, check_style_info_map};

use crate::bundle::custom_style::named_style_sheets;
use crate::bundle::lower_style::to_preparsed_style_sheet;

#[derive(Clone, Debug, Default)]
pub(crate) struct BundleSections {
  pub(crate) config: Option<String>,
  pub(crate) style_info: Option<Vec<u8>>,
  pub(crate) custom_sections_style_info: Option<Vec<u8>>,
  pub(crate) lepus_code: Option<Vec<u8>>,
  pub(crate) custom_sections: Option<Vec<u8>>,
}

fn read_config(text: &str) -> Result<Map<String, Value>, DecodeError> {
  const SECTION: &str = "Configurations";
  match sections::decode_json(text, SECTION)? {
    Value::Object(map) => Ok(map),
    _ => Err(DecodeError::InvalidSection {
      section: SECTION,
      reason: "expected a JSON object".to_owned(),
    }),
  }
}

#[derive(Debug, Default)]
#[non_exhaustive]
pub(crate) struct WebTemplate {
  pub(crate) config: Map<String, Value>,
  pub lepus_code: BTreeMap<String, String>,
  pub custom_sections: Option<Value>,
  pub(crate) style_sheet: Option<PreparsedStyleSheet>,
  pub(crate) named_style_sheets: BTreeMap<String, Arc<PreparsedStyleSheet>>,
}

impl WebTemplate {
  #[must_use]
  pub(crate) fn page_config(&self) -> PageConfig {
    let on = |key: &str| self.config.get(key).and_then(Value::as_str) == Some("true");
    PageConfig {
      default_display_linear: on("defaultDisplayLinear"),
      default_overflow_visible: on("defaultOverflowVisible"),
      enable_css_selector: on("enableCSSSelector"),
      enable_js_data_processor: on("enableJSDataProcessor"),
      enable_css_inheritance: on("enableCSSInheritance"),
    }
  }
}

pub(crate) fn read_style_info(bytes: &[u8]) -> Result<PreparsedStyleSheet, DecodeError> {
  let section = AlignedSection::new(bytes);
  check_style_info(&section)
    .map(to_preparsed_style_sheet)
    .map_err(DecodeError::StyleInfo)
}

pub(crate) fn decode(sections: &BundleSections) -> Result<WebTemplate, DecodeError> {
  let config = sections.config.as_deref().map(read_config).transpose()?;
  let lepus_code = sections
    .lepus_code
    .as_deref()
    .map(|bytes| sections::decode_string_map(bytes, "LepusCode"))
    .transpose()?;
  let custom_sections = sections
    .custom_sections
    .as_deref()
    .map(|bytes| sections::decode_utf16_json(bytes, "CustomSections"))
    .transpose()?;
  let style_sheet = sections
    .style_info
    .as_deref()
    .map(read_style_info)
    .transpose()?;
  let style_info_map = sections
    .custom_sections_style_info
    .as_deref()
    .map(AlignedSection::new);
  let style_info_map = style_info_map
    .as_ref()
    .map(check_style_info_map)
    .transpose()
    .map_err(DecodeError::CustomSectionsStyleInfo)?;
  Ok(WebTemplate {
    config: config.unwrap_or_default(),
    lepus_code: lepus_code.unwrap_or_default(),
    style_sheet,
    named_style_sheets: named_style_sheets(custom_sections.as_ref(), style_info_map),
    custom_sections,
  })
}
