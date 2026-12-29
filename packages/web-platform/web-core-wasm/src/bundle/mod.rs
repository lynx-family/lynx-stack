// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Decode the sections of a Lynx web binary template (`.web.bundle`) into what a runtime
//! mounts and runs: the page's configuration, its style sheets in the
//! engine's pre-parsed vocabulary, and each script section as a function body
//! under the URL it is loaded by.
//!
//! The model of the style sections is `web-core-style-info`'s. This module does
//! no IO and launches no view.
#![deny(unsafe_code)]
#![warn(clippy::undocumented_unsafe_blocks)]

mod custom_style;
mod function_body;
mod lower_style;
mod placement;
pub(crate) mod section_url;
pub(crate) mod web;
pub(crate) use function_body::FunctionBodyTable;
pub(crate) use placement::SectionConflict;
