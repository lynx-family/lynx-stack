// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

#![forbid(unsafe_code)]
#![deny(unreachable_pub)]

//! A trait-first, statically-dispatched Flexbox, Grid, and Starlight
//! Linear/Relative engine for host-owned trees.
//!
//! The module imports nothing from the rest of the crate: every path from the
//! crate root in it starts with `crate::layout_engine::`. The rest of the crate
//! is one host of it.
//!
//! The crate's lints set `unsafe_code = "warn"`, which a module can silence
//! with a local `allow`. This module holds no `unsafe`, and `forbid` cannot be
//! overridden from below it, so introducing `unsafe` here takes an edit of that
//! line.

pub(crate) mod cache;
pub mod compute;
pub mod geometry;
pub mod invalidate;
pub mod style;
#[cfg(test)]
mod tests;
pub mod text;
pub mod tree;
