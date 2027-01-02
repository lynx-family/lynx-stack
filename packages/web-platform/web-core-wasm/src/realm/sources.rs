// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The style sheets of each installed container under the URLs a card's
//! realm loads them by.
//!
//! Script chunks (`LepusCode` and `CustomSections`) are held directly in the
//! JavaScript realm's `Map<string, string>`, so WebAssembly linear memory holds
//! only the parsed style sheets.

use std::collections::BTreeMap;
use std::sync::Arc;

use crate::bundle::section_url::{bundle_style_url, named_style_url};
use crate::bundle::web;
use rustc_hash::FxHashMap;
use url::Url;
use web_core_engine::lynx::page::PreparsedStyleSheet;

#[derive(Clone, Copy, Debug)]
pub(crate) enum StyleSheetAt<'a> {
  Mounted,
  Named(&'a Arc<PreparsedStyleSheet>),
}

#[derive(Debug)]
pub(crate) struct CardSources {
  card: Url,
  style_sheets: FxHashMap<String, Option<Arc<PreparsedStyleSheet>>>,
}

fn has_rules_of(sheet: &PreparsedStyleSheet, named: &PreparsedStyleSheet) -> bool {
  named.rules.is_empty()
    || sheet
      .rules
      .windows(named.rules.len())
      .any(|run| run == named.rules)
}

impl CardSources {
  #[must_use]
  pub(crate) fn new(card: Url, style_sheets: BTreeMap<String, Arc<PreparsedStyleSheet>>) -> Self {
    let container = card.clone();
    let mut sources = Self {
      card,
      style_sheets: FxHashMap::default(),
    };
    sources.hold(&container, style_sheets, None);
    sources
  }

  fn hold(
    &mut self,
    container: &Url,
    style_sheets: BTreeMap<String, Arc<PreparsedStyleSheet>>,
    mounted: Option<&PreparsedStyleSheet>,
  ) {
    self
      .style_sheets
      .extend(style_sheets.into_iter().map(|(name, sheet)| {
        let waits = !mounted.is_some_and(|mounted| has_rules_of(mounted, &sheet));
        (
          named_style_url(container, &name).into(),
          waits.then_some(sheet),
        )
      }));
  }

  pub(crate) fn install_container(
    &mut self,
    url: &Url,
    style_info: Option<&[u8]>,
    custom_sections_style_info: Option<&[u8]>,
  ) -> Result<Option<PreparsedStyleSheet>, String> {
    let mut decoded = web::decode_styles(style_info, custom_sections_style_info)
      .map_err(|error| format!("{url} could not be decoded: {error}"))?;
    let style_sheet = decoded.style_sheet.take();
    let named = std::mem::take(&mut decoded.named_style_sheets);
    self.hold(url, named, style_sheet.as_ref());
    Ok(style_sheet.filter(|sheet| !sheet.rules.is_empty()))
  }

  #[must_use]
  pub(crate) fn style_sheet_at(&self, url: &str) -> Option<StyleSheetAt<'_>> {
    if bundle_style_url(&self.card).as_str() == url {
      return Some(StyleSheetAt::Mounted);
    }
    let sheet = self.style_sheets.get(url)?;
    Some(
      sheet
        .as_ref()
        .map_or(StyleSheetAt::Mounted, StyleSheetAt::Named),
    )
  }
}
