// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Decode errors, and the bound every diagnostic that quotes input text
//! is cut to.

use web_core_style_info::validation::CheckError;

#[derive(Debug, thiserror::Error)]
pub(crate) enum DecodeError {
  #[error("unexpected end of input at offset {offset} (needed {needed} more bytes)")]
  UnexpectedEof { offset: usize, needed: usize },
  #[error("invalid {section} section: {reason}")]
  InvalidSection {
    section: &'static str,
    reason: String,
  },
  #[error("invalid JSON in {section} section")]
  Json {
    section: &'static str,
    #[source]
    source: serde_json::Error,
  },
  #[error("invalid StyleInfo section: {0}")]
  StyleInfo(CheckError),
  #[error("invalid CustomSectionsStyleInfo section: {0}")]
  CustomSectionsStyleInfo(CheckError),
}
