// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What the two paragraph kinds share: the content vocabulary, white-space
//! processing, the parameters of a run, and the lines a host reads.
//!
//! The kinds are the Lynx `<text>` block ([`crate::layout_engine::text::block`])
//! and the CSS block container's inline formatting context
//! ([`crate::layout_engine::text::inline`]). Both are laid out by
//! [`crate::layout_engine::text::measured`]; what a kind does with the lines —
//! truncation, line reports, box placement — is its own.
//!
//! White-space processing is decided in one place, `content::normalize`.
//! Everything after it reads only the `NormalizedBlock` it returns, so a
//! consumer that processes white space differently needs a different processing
//! value behind that one call, not a different layout path.
//!
//! Every reader of a laid-out paragraph — the runs a host writes out, the
//! range boxes — positions a line through its [`LineGeometry`], the CSS 2.2
//! §10.8.1 line box.

pub(in crate::layout_engine::text) mod content;
mod lines;
pub(in crate::layout_engine::text) mod memo;
mod offsets;
pub(in crate::layout_engine::text) mod style;
pub(in crate::layout_engine::text) mod tab;

pub use content::{InlineBoxSpec, InlineItem, TextRunItem};
pub use lines::{LineItem, LineRun, ParagraphLines, TextLine};
pub use memo::{BlockConstraint, BlockMetrics};
pub use offsets::OffsetMap;
pub use style::{
  BreakStyle, Direction, OverflowWrap, RunStyle, TextAlign, TextSecurity, VerticalAlign,
  WhiteSpaceCollapse, WordBreak,
};
pub(crate) use style::{IndentKeywords, LineHeight, TextWrap};

use crate::layout_engine::text::{TextContext, measured};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LineGeometry {
  pub top: f32,
  pub height: f32,
  pub baseline: f32,
}

#[derive(Debug, Clone, Copy)]
pub(in crate::layout_engine::text) enum RunBreaking<'a> {
  Uniform(BreakStyle),
  PerItem(&'a [BreakStyle]),
}

impl RunBreaking<'_> {
  pub(in crate::layout_engine::text) fn of(self, item: u32) -> BreakStyle {
    match self {
      Self::Uniform(breaking) => breaking,
      Self::PerItem(values) => values[item as usize],
    }
  }
}

#[must_use]
pub fn used_line_height(context: &TextContext, style: &RunStyle) -> f32 {
  measured::used_line_height(style, context.measures().metrics_of(style))
}
