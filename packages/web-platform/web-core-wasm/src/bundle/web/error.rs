// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Style section decode errors.

use core::fmt;
use web_core_style_info::validation::CheckError;

#[derive(Debug)]
pub(crate) enum DecodeError {
  StyleInfo(CheckError),
  CustomSectionsStyleInfo(CheckError),
}

impl fmt::Display for DecodeError {
  fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    match self {
      Self::StyleInfo(err) => write!(f, "invalid StyleInfo section: {err}"),
      Self::CustomSectionsStyleInfo(err) => {
        write!(f, "invalid CustomSectionsStyleInfo section: {err}")
      }
    }
  }
}

impl std::error::Error for DecodeError {}
