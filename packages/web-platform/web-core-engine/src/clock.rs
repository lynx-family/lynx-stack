// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The monotonic instant a component's own motion is timed with.
//!
//! `std::time::Instant` panics on `wasm32-unknown-unknown`, so that target
//! reads `web_time::Instant`, which has the same methods.

#[cfg(not(target_arch = "wasm32"))]
pub use std::time::Instant as ClockInstant;

#[cfg(target_arch = "wasm32")]
pub use web_time::Instant as ClockInstant;
