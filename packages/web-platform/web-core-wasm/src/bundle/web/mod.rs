// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What the WebAssembly engine reads of a Lynx **web** binary template
//! (`.web.bundle`): its binary `StyleInfo` and `CustomSectionsStyleInfo`
//! sections, checked and lowered into [`PreparsedStyleSheet`]s, plus the four
//! [`PageConfig`] switches extracted by the caller.

mod error;
#[cfg(test)]
mod tests;

use std::collections::BTreeMap;
use std::sync::Arc;

pub(crate) use error::DecodeError;
use web_core_engine::lynx::page::{PageConfig, PreparsedStyleSheet};
use web_core_style_info::validation::{AlignedSection, check_style_info, check_style_info_map};

use crate::bundle::lower_style::to_preparsed_style_sheet;

#[derive(Clone, Debug, Default)]
pub(crate) struct BundleSections {
  pub(crate) config: PageConfig,
  pub(crate) style_info: Option<Vec<u8>>,
  pub(crate) custom_sections_style_info: Option<Vec<u8>>,
}

#[derive(Debug, Default)]
#[non_exhaustive]
pub(crate) struct DecodedStyleSections {
  pub(crate) style_sheet: Option<PreparsedStyleSheet>,
  pub(crate) named_style_sheets: BTreeMap<String, Arc<PreparsedStyleSheet>>,
}

pub(crate) fn read_style_info(bytes: &[u8]) -> Result<PreparsedStyleSheet, DecodeError> {
  let section = AlignedSection::new(bytes);
  check_style_info(&section)
    .map(to_preparsed_style_sheet)
    .map_err(DecodeError::StyleInfo)
}

pub(crate) fn decode_styles(
  style_info: Option<&[u8]>,
  custom_sections_style_info: Option<&[u8]>,
) -> Result<DecodedStyleSections, DecodeError> {
  let style_sheet = style_info.map(read_style_info).transpose()?;
  let style_info_map = custom_sections_style_info.map(AlignedSection::new);
  let style_info_map = style_info_map
    .as_ref()
    .map(check_style_info_map)
    .transpose()
    .map_err(DecodeError::CustomSectionsStyleInfo)?;
  let named_style_sheets = style_info_map
    .into_iter()
    .flat_map(|map| map.name_to_style_info.iter())
    .map(|(name, info)| {
      (
        name.as_str().to_owned(),
        Arc::new(to_preparsed_style_sheet(info)),
      )
    })
    .collect();
  Ok(DecodedStyleSections {
    style_sheet,
    named_style_sheets,
  })
}
