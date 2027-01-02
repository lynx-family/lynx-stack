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
//! - `content`: normalized text, styles, boxes, tabs and edges.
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

pub(in crate::layout_engine::text) use analysis::BaseDirection;
pub(in crate::layout_engine::text) use analysis::is_mandatory_break;
pub use analysis::warmup_segmenters;
pub(in crate::layout_engine::text) use breaker::FIT_SLACK;
pub(in crate::layout_engine::text) use cache::Measures;
pub(crate) use caret::{Affinity, Caret};
pub(in crate::layout_engine::text) use content::{
  Content, Edge, EdgeSide, OBJECT_LEN, StyledRun, small,
};
pub use font::{FontDescription, FontMetrics, FontSlant, TextMeasurer};
pub(crate) use font::{family_names, names_any};
pub(in crate::layout_engine::text) use line::{
  ContentWidths, ItemKind, LineRequest, MeasuredItem, MeasuredLines,
};
pub(in crate::layout_engine::text) use paragraph::{MeasuredParagraph, Root};
pub(crate) use query::LaidOut;
pub(in crate::layout_engine::text) use query::{ContentEnd, NaturalLine};
#[cfg(test)]
pub(crate) use samples::Arriving;
#[cfg(any(test, feature = "layout-test-utils"))]
pub use samples::{Asked, Counted, EmSquares, Kerned};
pub(in crate::layout_engine::text) use vertical::used_line_height;
