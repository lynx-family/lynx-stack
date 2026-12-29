// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Text layout: the paragraph core over the host's text measurer
//! ([`measured`]), the two paragraph kinds built on it — the Lynx text block
//! and a CSS block container's inline formatting context — and the context
//! they are measured in.

pub mod block;
mod context;
pub mod inline;
pub mod measured;
pub mod paragraph;

pub use context::TextContext;
pub(crate) use context::needs_no_glyph;
pub use measured::TextMeasurer;
pub(crate) use measured::{Affinity, Caret, LaidOut, family_names, names_any};
