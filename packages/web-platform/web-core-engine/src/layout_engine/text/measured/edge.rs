// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Where the edges of non-atomic inline boxes go among the characters.
//!
//! The places are the ones [`crate::layout_engine::text::inline::edge`]
//! derives from the box boundaries: an end edge sits before the collapsible
//! space the box ends with and before a forced break the box ends with. What
//! is different here is what is put there. An [`Edge`] is an entry of its own
//! next to the text, so it takes no byte, joins no letters, and cannot change
//! what the line-break and bidi analyses see.
//!
//! An edge belongs to the content next to it. At one place in the text the
//! edges before the first start edge belong to the content before them and
//! the rest to the content after them, so an empty box, whose end edge
//! follows its start edge, goes whole with what follows it.
//! [`belongs_after`] is that rule, and a line that breaks at the place
//! breaks there.

use super::content::{Content, Edge};
use crate::layout_engine::text::inline::edge::{Boundaries, EdgeSide, Event, events_in_order};
use crate::layout_engine::text::inline::{InlineBoxOpen, InlineFlowItem};
use crate::layout_engine::text::paragraph::content::{MarkerPlaces, NormalizedBlock};

pub(super) fn belongs_after(edges: &[Edge]) -> usize {
  edges
    .iter()
    .position(|edge| edge.side == EdgeSide::Start)
    .unwrap_or(edges.len())
}

impl Content {
  pub(in crate::layout_engine::text) fn place_edges(
    &mut self,
    block: &NormalizedBlock,
    places: MarkerPlaces,
    items: &[InlineFlowItem<'_>],
  ) {
    let boxes: Vec<&InlineBoxOpen<'_>> = items
      .iter()
      .filter_map(|item| match item {
        InlineFlowItem::Open(open) => Some(open),
        _ => None,
      })
      .collect();
    let boundaries = Boundaries::of(places, items);
    let mut atoms_before = 0;
    for (byte, event) in events_in_order(&boundaries, block) {
      let marker = match event {
        Event::Marker(marker) => marker,
        Event::Atom(slot) => {
          atoms_before = slot + 1;
          continue;
        }
      };
      let marker = boundaries.markers[marker as usize];
      let open = boxes[marker.span as usize];
      let (side, has, width) = if marker.open {
        (EdgeSide::Start, open.edges.has_start(), open.edges.start())
      } else {
        (EdgeSide::End, open.edges.has_end(), open.edges.end())
      };
      if has {
        self.edges.push(Edge {
          byte,
          atoms_before,
          side,
          direction: open.direction,
          width,
          span: marker.span,
        });
      }
    }
  }
}
