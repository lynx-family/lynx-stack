// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What the engine holds of a card's scripts: every function body of
//! each decoded container under the URL its realm loads it by, and the text
//! of the main-thread boot.
//!
//! A synchronous load is answered from here or refused (no thread
//! waits on another), so a container has to be
//! installed before a script names a section of it. The card's own bundle is
//! the first container; `lynx.fetchBundle` installs the others, each under
//! the URL it was fetched from, with the text and the URLs a page's own
//! sections have. The page installs a URL once (`ts/engine-worker/containers.ts`), so
//! nothing here is ever replaced and the sections of every container share one map.
//!
//! A container's page configuration is decoded and not kept: page policy is the
//! card's. Its `StyleInfo` is handed back for the engine to mount.
//!
//! The boot text is `web_core_engine::lynx::page`'s `boot_module`, written with the bundle's page configuration, the screen the main thread
//! measured and the entry's URL.
//!
//! A style sheet is named by URL too: the bundle's own sheet, which the
//! engine mounted when it loaded the bundle, or a named sheet of any
//! container, kept here until a realm adopts it. The encoder writes the rules of
//! a fetched container's `CSS` sections to its `StyleInfo` as well, so a named
//! sheet whose rules stand there in one run counts as mounted with it and is not
//! kept: a script that adopts it adds nothing.

use std::collections::BTreeMap;
use std::sync::Arc;

use crate::bundle::FunctionBodyTable;
use crate::bundle::section_url::{bundle_style_url, named_style_url};
use crate::bundle::web::{self, BundleSections};
use rustc_hash::FxHashMap;
use url::Url;
use web_core_engine::lynx::page::script::{BootModule, boot_module};
use web_core_engine::lynx::page::{PageConfig, PreparsedStyleSheet};

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Screen {
  pub(crate) ratio: f32,
  pub(crate) width: f32,
  pub(crate) height: f32,
}

#[derive(Clone, Copy, Debug)]
pub(crate) enum StyleSheetAt<'a> {
  Mounted,
  Named(&'a Arc<PreparsedStyleSheet>),
}

#[derive(Debug)]
pub(crate) struct CardSources {
  card: Url,
  config: PageConfig,
  main_thread: FxHashMap<String, String>,
  style_sheets: FxHashMap<String, Option<Arc<PreparsedStyleSheet>>>,
  entry: Option<Url>,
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
  pub(crate) fn new(
    card: Url,
    config: PageConfig,
    table: FunctionBodyTable,
    style_sheets: BTreeMap<String, Arc<PreparsedStyleSheet>>,
  ) -> Self {
    let container = card.clone();
    let mut sources = Self {
      card,
      config,
      main_thread: FxHashMap::default(),
      style_sheets: FxHashMap::default(),
      entry: table.entry,
    };
    sources.hold(&container, table.main_thread, style_sheets, None);
    sources
  }

  fn hold(
    &mut self,
    container: &Url,
    main_thread: Vec<(Url, String)>,
    style_sheets: BTreeMap<String, Arc<PreparsedStyleSheet>>,
    mounted: Option<&PreparsedStyleSheet>,
  ) {
    self
      .main_thread
      .extend(main_thread.into_iter().map(|(at, body)| (at.into(), body)));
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
    sections: &BundleSections,
  ) -> Result<Option<PreparsedStyleSheet>, String> {
    let mut template =
      web::decode(sections).map_err(|error| format!("{url} could not be decoded: {error}"))?;
    let style_sheet = template.style_sheet.take();
    let named = std::mem::take(&mut template.named_style_sheets);
    let table = template
      .function_body_table(url)
      .map_err(|conflict| conflict.to_string())?;
    self.hold(url, table.main_thread, named, style_sheet.as_ref());
    Ok(style_sheet.filter(|sheet| !sheet.rules.is_empty()))
  }

  #[must_use]
  pub(crate) fn main_thread_body(&self, url: &str) -> Option<&str> {
    self.main_thread.get(url).map(String::as_str)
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

  pub(crate) fn boot_text(&self, screen: Screen) -> Result<String, String> {
    let entry = self.entry.as_ref().ok_or_else(|| {
      format!(
        "the bundle at {} has no main-thread entry (`root`)",
        self.card
      )
    })?;
    Ok(boot_module(&BootModule {
      config: self.config,
      pixel_ratio: screen.ratio,
      pixel_width: screen.width,
      pixel_height: screen.height,
      entry: entry.as_str(),
    }))
  }
}
