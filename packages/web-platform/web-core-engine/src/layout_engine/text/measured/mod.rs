// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Paragraph layout from measured string widths.
//!
//! White-space processing, bidi, line breaking, line boxes, alignment and
//! every query over the lines are computed here. The only facts about fonts
//! are the ones the host answers through [`TextMeasurer`]: how wide a string
//! is, and a font's ascent and descent. The engine therefore runs where it has
//! no font files, and a line is as wide as the host will draw it, because
//! what the host measured is the string it draws.
//!
//! The stages, each a module, and what each may depend on:
//!
//! - `content`, `edge`: normalized text, styles, boxes, tabs and edges.
//! - `analysis`, `paragraph`: levels, opportunities, segments and chunks. No font and no width, so
//!   they last as long as the content.
//! - `font`, `cache`: the host's interface and what it answered, shared by a document's paragraphs.
//! - `stretch`, `breaker`: the strings of a line, and which content goes on which line.
//! - `vertical`, `line`: line boxes, item positions, alignment.
//! - `query`, `caret`: positions, ranges, truncation points and carets.
//!
//! `samples` has measurers with known answers for tests and benchmarks.
//!
//! [`TextMeasurer`]: font::TextMeasurer

mod analysis;
mod breaker;
mod cache;
mod caret;
mod content;
mod edge;
mod font;
mod line;
mod paragraph;
mod query;
#[cfg(any(test, feature = "layout-test-utils"))]
mod samples;
mod stretch;
#[cfg(test)]
mod tests;
mod vertical;

pub use cache::{FontRef, Measures};
pub use font::{FontDescription, FontMetrics, FontSlant, TextMeasurer};
#[cfg(any(test, feature = "layout-test-utils"))]
pub use samples::{Asked, Counted, EmSquares, Kerned};
