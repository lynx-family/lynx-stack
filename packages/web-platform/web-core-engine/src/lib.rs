// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

#![deny(unreachable_pub)]
#![warn(clippy::undocumented_unsafe_blocks)]

//! `web-core-engine` — [`layout_engine`], the layout algorithms
//! over a host's tree, which import nothing from the rest of the crate.

#[cfg(test)]
extern crate self as web_core_engine;

pub mod layout_engine;
