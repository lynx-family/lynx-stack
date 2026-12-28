// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! css-anchor-position-1's default scroll shift (§3.3) in the visual order.
//!
//! Layout places an anchor-positioned box against its anchors' *remembered*
//! scroll offsets, so between two anchor recalculation points nothing re-lays
//! it out when a scroller between its default anchor and its containing block
//! moves. The box follows its anchor by a shift outside its own sticky,
//! animation and scroll nodes, "as if affected by a transform (before any
//! other transforms)"; [`AnchoredSlot::range`] is how far that shift can go
//! while the scrollers and sticky boxes between the two move within their own
//! ranges.
//!
//! The shift is a sum over the default anchor's scroll adjustment containers,
//! each a link to the scroll or sticky slot the order holds for it. A
//! container with no slot, one the build did not reach, contributes its
//! current offset as a constant.
//!
//! A box whose `position-visibility` can hide it has a slot even when nothing
//! shifts it, and a node of its own for the descendants that escape its
//! containing-block chain.

use std::ops::Range;

use crate::layout_engine::tree::AnchorOutcome;
use euclid::default::{Transform3D, Vector2D};
use rustc_hash::FxHashMap;
use stylo::values::specified::position::PositionVisibility;

use super::{VisualOrder, space};
use crate::layout::anchors::{ScrollAdjust, mask, scroll_adjustment_ancestors};
use crate::tree::document::{Document, NodeId};

#[derive(Debug)]
pub(super) struct AnchoredSlot {
  node: NodeId,
  linear: [Vector2D<f32>; 2],
  outcome: AnchorOutcome,
  visibility: PositionVisibility,
  default: Option<(NodeId, Vector2D<f32>)>,
  links: Range<usize>,
  fixed: Vector2D<f32>,
}

#[derive(Debug, Clone, Copy)]
pub(super) enum AnchorLink {
  Scroll(usize),
  Sticky(usize),
}

fn needs_slot(outcome: &AnchorOutcome, visibility: PositionVisibility, has_default: bool) -> bool {
  let compensates = outcome.compensates.width || outcome.compensates.height;
  (has_default && (compensates || visibility.contains(PositionVisibility::ANCHORS_VISIBLE)))
    || (visibility.contains(PositionVisibility::ANCHORS_VALID) && outcome.default_anchor_missing)
    || visibility.contains(PositionVisibility::NO_OVERFLOW)
}

impl AnchoredSlot {
  pub(super) fn allocate(
    document: &Document,
    node: NodeId,
    style: &stylo::properties::ComputedValues,
    parent_world: &Transform3D<f32>,
  ) -> Option<Self> {
    let outcome = *document.anchor_outcome(node)?;
    let visibility = *style.get_position_visibility();
    let default = document
      .remembered_scroll(node)
      .and_then(|remembered| remembered.default);
    needs_slot(&outcome, visibility, default.is_some()).then(|| Self {
      node,
      linear: [
        Vector2D::new(parent_world.m11, parent_world.m12),
        Vector2D::new(parent_world.m21, parent_world.m22),
      ],
      outcome,
      visibility,
      default,
      links: 0..0,
      fixed: Vector2D::zero(),
    })
  }

  pub(super) fn can_hide(&self) -> bool {
    !self.visibility.is_empty()
  }

  pub(super) fn range(
    &self,
    order: &VisualOrder,
    windows: &[(Vector2D<f32>, Vector2D<f32>)],
  ) -> (Vector2D<f32>, Vector2D<f32>) {
    let remembered = self
      .default
      .map_or(Vector2D::zero(), |(_, displacement)| displacement);
    let base = self.fixed - remembered;
    let mut low = base - Vector2D::splat(1.0);
    let mut high = base + Vector2D::splat(1.0);
    for link in &order.anchor_links[self.links.clone()] {
      match *link {
        AnchorLink::Scroll(slot) => {
          let (window_low, window_high) = windows[slot];
          low -= window_high;
          high -= window_low;
        }
        AnchorLink::Sticky(slot) => {
          let axes = &order.stickies[slot].axes;
          let (x0, x1) = axes[0].offset_bounds();
          let (y0, y1) = axes[1].offset_bounds();
          low += Vector2D::new(x0, y0);
          high += Vector2D::new(x1, y1);
        }
      }
    }
    let compensates = self.outcome.compensates;
    space::linear_range(self.linear, mask(compensates, low), mask(compensates, high))
  }
}

impl VisualOrder {
  pub(super) fn bind_anchored(&mut self, document: &Document) {
    let Self {
      anchored,
      anchor_links,
      slots,
      stickies,
      ..
    } = self;
    if anchored.is_empty() {
      return;
    }
    let scrollers: FxHashMap<NodeId, usize> = slots
      .iter()
      .enumerate()
      .map(|(index, slot)| (slot.node, index))
      .collect();
    let sticky: FxHashMap<NodeId, usize> = stickies
      .iter()
      .enumerate()
      .map(|(index, slot)| (slot.node, index))
      .collect();
    for slot in anchored {
      let compensates = slot.outcome.compensates;
      let Some((anchor, _)) = slot
        .default
        .filter(|_| compensates.width || compensates.height)
      else {
        continue;
      };
      let start = anchor_links.len();
      let mut sampled = Vec::new();
      for (id, adjust) in scroll_adjustment_ancestors(
        document,
        anchor,
        document.anchor_containing_block(slot.node),
      ) {
        match adjust {
          ScrollAdjust::Scroll => match scrollers.get(&id) {
            Some(&slot) => anchor_links.push(AnchorLink::Scroll(slot)),
            None => slot.fixed -= document.scroll_offset(id),
          },
          ScrollAdjust::Sticky => match sticky.get(&id) {
            Some(&slot) => anchor_links.push(AnchorLink::Sticky(slot)),
            None => {
              slot.fixed += super::sticky::live_offset(document, id, &mut sampled);
            }
          },
        }
      }
      slot.links = start..anchor_links.len();
    }
  }
}
