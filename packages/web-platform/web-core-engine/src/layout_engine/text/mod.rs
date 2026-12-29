// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Parley text layout: the shared paragraph core, the two paragraph kinds
//! built on it — the Lynx text block and a CSS block container's inline
//! formatting context — and the context they shape in.

pub mod block;
mod context;
mod covered;
mod faces;
mod font;
pub mod inline;
#[allow(dead_code, reason = "the paragraph kinds are not built on this module")]
pub mod measured;
pub mod paragraph;

pub use context::TextContext;
pub use faces::{FontFaceDescriptor, FontFaceId, FontRequest};
pub use font::FontBlob;
