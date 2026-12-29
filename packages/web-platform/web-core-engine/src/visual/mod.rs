// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The visual order: what can move, clip, group or project the boxes of the
//! laid-out tree on the screen, which `content-visibility: auto` needs to
//! decide what is relevant to the user.
//!
//! The runtime draws nothing itself: a browser composites the elements it
//! places. What it still has to know is which `auto` boxes the viewport can
//! show, and CSS defines that over the same structure painting uses. A
//! [`VisualOrder`] is that structure for the boxes that can have changed and
//! their ancestors: clips and scroll containers in containing-block order,
//! sticky and anchored boxes, transform animations, group layers and
//! projective planes. [`build`] records it, [`cull`] reads a box's place in
//! it, and [`relevance`] decides from the answer.
//!
//! The order is built unscrolled, unstuck and at committed transforms. Each
//! scroll container, sticky box, anchored box and transform curve is a node of
//! its space tree ([`space`]) and contributes the range it can move its
//! content by.
//!
//! `Layout.location` is relative to the box parent's border box for every box,
//! hoisted absolute and fixed boxes included, and the build walks the same
//! flattened box tree, so plain offset accumulation along it is sound. The
//! subtrees layout zeroes are the subtrees this module skips.
//!
//! `content-visibility: auto` boxes moved into or out of the region by a
//! reveal are determined again by the next update, not this one: not re-asking
//! a box within an update is what bounds the pass loop. Browsers have the same
//! one-update lag.

pub(crate) mod anchored;
mod build;
mod cull;
pub(crate) mod curves;
mod motion;
pub(crate) mod reach;
pub(crate) mod relevance;
pub(crate) mod relevance_reads;
pub(crate) mod resize;
mod space;
mod stacking;
pub(crate) mod sticky;
#[cfg(test)]
mod tests;
mod transform;

use std::ops::Range;

use euclid::default::{Rect, Size2D, Transform3D, Vector2D};
use rustc_hash::FxHashSet;

pub use self::relevance::{CONTENT_VISIBILITY_AUTO_STATE_CHANGE, ContentVisibilityChange};
use self::space::{Space, SpaceKind};
use self::sticky::StickySlot;
use crate::scroll::ScrollAxes;
use crate::tree::document::{Document, NodeId};

#[derive(Debug, Default)]
pub(crate) struct VisualState {
  order: VisualOrder,
  build: build::BuildScratch,
  relevance: relevance::RelevanceScratch,
}

#[derive(Debug, Default)]
struct VisualOrder {
  clips: Vec<ClipNode>,
  layers: Vec<Layer>,
  content: Vec<LayerContent>,
  slots: Vec<ScrollSlot>,
  animations: Vec<AnimationSlot>,
  stickies: Vec<StickySlot>,
  spaces: Vec<Space>,
  anchored: Vec<anchored::AnchoredSlot>,
  anchor_links: Vec<anchored::AnchorLink>,
  auto_boxes: Vec<AutoBox>,
}

impl VisualOrder {
  fn clear(&mut self) {
    self.clips.clear();
    self.layers.clear();
    self.content.clear();
    self.slots.clear();
    self.animations.clear();
    self.stickies.clear();
    self.spaces.clear();
    self.anchored.clear();
    self.anchor_links.clear();
    self.auto_boxes.clear();
  }

  fn is_within(&self, layer: usize, ancestor: usize) -> bool {
    std::iter::successors(Some(layer), |&index| self.layers[index].parent)
      .any(|index| index == ancestor)
  }

  fn resolve_auto_layers(&mut self) {
    let Self {
      layers,
      content,
      auto_boxes,
      ..
    } = self;
    let holds_content = |layer: usize| {
      content[layers[layer].content.clone()].iter().any(|held| {
        std::iter::successors(Some(held.layer), |&index| layers[index].parent)
          .any(|index| index == layer)
      })
    };
    for auto in auto_boxes {
      while let Some(layer) = auto.layer
        && !holds_content(layer)
      {
        auto.layer = layers[layer].parent;
      }
    }
  }
}

#[derive(Debug)]
struct ScrollSlot {
  node: NodeId,
  parent: Option<u32>,
  bounce: ScrollAxes,
  circular: ScrollAxes,
  offset: Vector2D<f32>,
  max_offset: Vector2D<f32>,
  viewport_axes: [Vector2D<f32>; 2],
}

impl ScrollSlot {
  fn is_fixed_at_zero(&self) -> bool {
    self.offset == Vector2D::zero()
      && self.max_offset == Vector2D::zero()
      && self.bounce == ScrollAxes::NONE
      && self.circular == ScrollAxes::NONE
  }
}

const REACH_SCROLLPORTS: f32 = 3.0;

pub(crate) fn offset_window_axis(offset: f32, max: f32, extent: f32, wraps: bool) -> (f32, f32) {
  if wraps {
    return (0.0, max);
  }
  let slack = if max > 0.0 { extent } else { 0.0 };
  ((offset - slack).max(0.0), (offset + slack).min(max))
}

pub(crate) fn relevance_window_axis(
  window: (f32, f32),
  toward: f32,
  max: f32,
  extent: f32,
  wraps: bool,
) -> (f32, f32) {
  let (low, high) = window;
  if wraps || max <= 0.0 || !toward.is_finite() {
    return window;
  }
  let cap = (REACH_SCROLLPORTS * extent).max(0.0);
  let toward = toward.clamp(-cap, cap);
  if toward > 0.0 {
    (low, (high + toward).min(max).max(high))
  } else if toward < 0.0 {
    ((low + toward).max(0.0).min(low), high)
  } else {
    window
  }
}

#[derive(Debug)]
struct AnimationSlot {
  transform: Option<curves::TransformTrack>,
}

#[derive(Debug)]
struct Layer {
  parent: Option<usize>,
  node: NodeId,
  transform: Transform3D<f32>,
  size: Size2D<f32>,
  space: Option<u32>,
  clip: Option<usize>,
  plane: bool,
  content: Range<usize>,
}

#[derive(Debug, Clone, Copy)]
struct LayerContent {
  layer: usize,
  space: Option<u32>,
}

#[derive(Debug)]
struct ClipNode {
  parent: Option<usize>,
  transform: Transform3D<f32>,
  rect: Rect<f32>,
  space: Option<u32>,
}

#[derive(Debug)]
struct AutoBox {
  node: NodeId,
  transform: Transform3D<f32>,
  size: Size2D<f32>,
  clip: Option<usize>,
  space: Option<u32>,
  layer: Option<usize>,
}

impl Document {
  fn build_visual_order(&mut self, visual: &mut VisualState, asked: &FxHashSet<NodeId>) {
    let mut reached = FxHashSet::default();
    for &id in asked {
      let mut current = self.get(id);
      while let Some(node) = current {
        if !reached.insert(node.id()) || self.in_top_layer(node.id()) {
          break;
        }
        current = crate::layout::box_parent(node);
      }
    }
    build::build(self, &mut visual.build, &mut visual.order, &reached);
  }
}
