// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What `Engine::load_bundle` hands back of a decoded bundle: the
//! parts the engine itself does not read.
//!
//! The engine reads a bundle's page configuration and style sheets; the
//! main-thread script chunks (`lepus_code`) and the custom sections are the script runtime's, which
//! runs them later, so they are returned as the decoder produced them,
//! uninterpreted, with the named style sheets, which wait for a script to
//! ask for one by URL. `into_function_bodies` hands them to
//! `crate::bundle`, which writes each as the function body a realm loads and
//! names it by the URL the container registers it at.

use std::collections::BTreeMap;
use std::fmt;
use std::sync::Arc;

use crate::bundle::web::{DecodeError, WebTemplate};
use crate::bundle::{FunctionBodyTable, SectionConflict};
use serde_json::{Map, Value};
use url::Url;
use web_core_engine::lynx::page::{PageConfig, PreparsedStyleSheet};

#[derive(Debug)]
#[non_exhaustive]
pub(crate) struct LoadedBundle {
  pub(crate) page_config: PageConfig,
  pub(crate) config: Map<String, Value>,
  pub(crate) lepus_code: BTreeMap<String, String>,
  pub(crate) custom_sections: Option<Value>,
  pub(crate) named_style_sheets: BTreeMap<String, Arc<PreparsedStyleSheet>>,
}

impl LoadedBundle {
  pub(crate) fn from_template(template: WebTemplate, page_config: PageConfig) -> Self {
    Self {
      named_style_sheets: template.named_style_sheets,
      page_config,
      config: template.config,
      lepus_code: template.lepus_code,
      custom_sections: template.custom_sections,
    }
  }

  pub(crate) fn into_function_bodies(
    self,
    container: &Url,
  ) -> Result<FunctionBodyTable, SectionConflict> {
    WebTemplate {
      config: self.config,
      lepus_code: self.lepus_code,
      custom_sections: self.custom_sections,
      ..WebTemplate::default()
    }
    .function_body_table(container)
  }
}

#[derive(Debug)]
pub(crate) enum BundleError {
  Decode(DecodeError),
  DocumentInUse,
  NotLoaded,
}

impl fmt::Display for BundleError {
  fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    match self {
      Self::Decode(error) => write!(f, "the bundle could not be decoded: {error}"),
      Self::DocumentInUse => {
        f.write_str("a bundle loads only into an empty document before the first flush")
      }
      Self::NotLoaded => f.write_str("no bundle has been loaded"),
    }
  }
}

impl std::error::Error for BundleError {}
