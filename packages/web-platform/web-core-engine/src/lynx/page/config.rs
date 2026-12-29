// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! A page's configuration switches, as its bundle declares them.
//!
//! The standard configuration is what a page gets when its bundle names
//! none.

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[expect(
  clippy::struct_excessive_bools,
  reason = "independent Lynx page configuration switches"
)]
pub struct PageConfig {
  pub default_display_linear: bool,
  pub default_overflow_visible: bool,
  pub enable_css_selector: bool,
  pub enable_js_data_processor: bool,
  pub enable_css_inheritance: bool,
}

pub(crate) const STANDARD_PAGE_CONFIG: PageConfig = PageConfig {
  default_display_linear: true,
  default_overflow_visible: true,
  enable_css_selector: true,
  enable_js_data_processor: false,
  enable_css_inheritance: false,
};

impl Default for PageConfig {
  fn default() -> Self {
    STANDARD_PAGE_CONFIG
  }
}
