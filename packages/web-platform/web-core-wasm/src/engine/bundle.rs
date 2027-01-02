// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What `Engine::load_bundle` hands back of a decoded bundle: the named
//! style sheets that wait for a script to adopt them by URL.

use std::collections::BTreeMap;
use std::fmt;
use std::sync::Arc;

use crate::bundle::web::DecodeError;
use web_core_engine::lynx::page::PreparsedStyleSheet;

#[derive(Debug)]
#[non_exhaustive]
pub(crate) struct LoadedBundle {
  pub(crate) named_style_sheets: BTreeMap<String, Arc<PreparsedStyleSheet>>,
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
