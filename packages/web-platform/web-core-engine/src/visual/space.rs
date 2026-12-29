// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The space tree: the scroll, sticky, anchored and animation nodes of a
//! visual order, as one tree in containing-block order.
//!
//! An element's own box, clip and group layer take its box space, after its
//! own sticky and animation nodes and before its own scroll node; its content
//! takes its content space, after its scroll node. An anchor-positioned box's
//! anchored node encloses its box space. Its descendants that escape its
//! containing-block chain take a visibility node instead, because
//! `position-visibility` hides them with it and nothing shifts them.
//!
//! [`ScrollSlot::parent`](super::ScrollSlot) is another relation, the scroll
//! containers of a box's containing-block chain.

use euclid::default::Vector2D;

use super::reach::Reach;
use super::{AnimationSlot, VisualOrder};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Space {
  pub(super) parent: Option<u32>,
  pub(super) kind: SpaceKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SpaceKind {
  Scroll(u32),
  Sticky(u32),
  Animation(u32),
  Anchored(u32),
  AnchoredVisibility,
}

pub(super) fn common_ancestor(
  spaces: &[Space],
  mut a: Option<u32>,
  mut b: Option<u32>,
) -> Option<u32> {
  while a != b {
    if a > b {
      a = a.and_then(|index| spaces[index as usize].parent);
    } else {
      b = b.and_then(|index| spaces[index as usize].parent);
    }
  }
  a
}

pub(super) fn path_below(
  spaces: &[Space],
  space: Option<u32>,
  outer: Option<u32>,
) -> impl Iterator<Item = Space> + '_ {
  std::iter::successors(space, |&index| spaces[index as usize].parent)
    .take_while(move |&index| Some(index) != outer)
    .map(|index| spaces[index as usize])
}

pub(super) fn curves_within<'a>(
  spaces: &'a [Space],
  animations: &'a [AnimationSlot],
  content: Option<u32>,
  group: Option<u32>,
) -> impl Iterator<Item = &'a Reach> + 'a {
  let common = common_ancestor(spaces, content, group);
  path_below(spaces, content, common).filter_map(move |node| node.reach(animations))
}

impl Space {
  fn reach(self, animations: &[AnimationSlot]) -> Option<&Reach> {
    match self.kind {
      SpaceKind::Animation(slot) => animations[slot as usize]
        .transform
        .as_ref()
        .map(|track| &track.reach),
      _ => None,
    }
  }
}

impl VisualOrder {
  pub(super) fn movers_bounded(&self, clip: Option<usize>, group: Option<u32>) -> bool {
    let (spaces, clips) = (&self.spaces, &self.clips);
    let outer = std::iter::successors(clip, |&index| clips[index].parent)
      .find(|&index| {
        curves_within(spaces, &self.animations, clips[index].space, group)
          .next()
          .is_none()
      })
      .and_then(|index| common_ancestor(spaces, clips[index].space, group));
    path_below(spaces, group, outer).all(|node| {
      node
        .reach(&self.animations)
        .is_none_or(|reach| reach.inverse_norm().is_some())
    })
  }
}

pub(super) fn linear_range(
  m: [Vector2D<f32>; 2],
  low: Vector2D<f32>,
  high: Vector2D<f32>,
) -> (Vector2D<f32>, Vector2D<f32>) {
  let (x0, x1) = (m[0] * low.x, m[0] * high.x);
  let (y0, y1) = (m[1] * low.y, m[1] * high.y);
  (
    Vector2D::new(
      x0.x.min(x1.x) + y0.x.min(y1.x),
      x0.y.min(x1.y) + y0.y.min(y1.y),
    ),
    Vector2D::new(
      x0.x.max(x1.x) + y0.x.max(y1.x),
      x0.y.max(x1.y) + y0.y.max(y1.y),
    ),
  )
}
