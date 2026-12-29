// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The interface to the host that measures text, and the cache of its answers.
//!
//! The only facts about fonts are the ones the host answers through
//! [`TextMeasurer`]: how wide a string is, and a font's ascent and descent.
//!
//! `samples` has measurers with known answers for tests and benchmarks.
//!
//! [`TextMeasurer`]: font::TextMeasurer

mod cache;
mod font;
#[cfg(any(test, feature = "layout-test-utils"))]
mod samples;

pub use cache::{FontRef, Measures};
pub use font::{FontDescription, FontMetrics, FontSlant, TextMeasurer};
#[cfg(any(test, feature = "layout-test-utils"))]
pub use samples::{Asked, Counted, EmSquares, Kerned};
