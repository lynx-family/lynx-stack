// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The non-atomic inline boxes of one inline formatting context: what each
//! box is — its font, direction and edges — and where its edges stand in the
//! text (`super::edge`).

use super::edge::BoxPlaces;
use crate::layout_engine::text::paragraph::{Direction, RunStyle};

#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct InlineEdges {
  pub start_margin: f32,
  pub start_inset: f32,
  pub end_inset: f32,
  pub end_margin: f32,
  pub top_inset: f32,
  pub bottom_inset: f32,
}

impl InlineEdges {
  pub(super) fn start(&self) -> f32 {
    self.start_margin + self.start_inset
  }

  pub(super) fn end(&self) -> f32 {
    self.end_inset + self.end_margin
  }

  pub(super) fn has_start(&self) -> bool {
    self.start_margin != 0.0 || self.start_inset != 0.0
  }

  pub(super) fn has_end(&self) -> bool {
    self.end_margin != 0.0 || self.end_inset != 0.0
  }
}

#[derive(Debug)]
pub(super) struct BoxSpec {
  pub(super) style: RunStyle,
  pub(super) direction: Direction,
  pub(super) edges: InlineEdges,
}

impl BoxSpec {
  pub(super) fn new(style: &RunStyle, direction: Direction, edges: InlineEdges) -> Self {
    Self {
      style: style.clone(),
      direction,
      edges,
    }
  }
}

#[derive(Debug, Default)]
pub(super) struct InlineBoxes {
  pub(super) specs: Vec<BoxSpec>,
  pub(super) places: BoxPlaces,
}
