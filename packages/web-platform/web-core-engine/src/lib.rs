// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

#![deny(unreachable_pub)]
#![warn(clippy::undocumented_unsafe_blocks)]

//! `web-core-engine` — a generic, stylo-integrated W3C-DOM-subset document tree.
//!
//! Three modules are public: [`link`], the paths an embedder names;
//! [`lynx`], the Lynx elements and the page contract, which reach the rest of
//! the crate through `link` alone; and [`layout_engine`], the layout algorithms
//! over a host's tree, which import nothing from the rest of the crate. Every
//! other module is private.

#[cfg(test)]
extern crate self as web_core_engine;

mod clock;
mod editing;
mod event;
mod html;
mod input;
mod layout;
pub mod layout_engine;
mod layout_output;
pub mod link;
pub mod lynx;
mod observe;
mod render;
mod scroll;
mod style;
#[cfg(test)]
mod test_common;
#[cfg(any(test, feature = "layout-test-utils"))]
mod test_utils;
#[cfg(test)]
mod tests;
mod tree;
mod visual;
