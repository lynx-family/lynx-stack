// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The `content-visibility: auto` rendering update
//! ([css-contain-2 §4.1](https://drafts.csswg.org/css-contain-2/#relevant-to-the-user)):
//! which `auto` boxes are relevant to the user.
//!
//! The spec's margin around the viewport is implementation-defined. Here it is
//! what a scroll can bring in before the runtime lays the page out again, one
//! scrollport in each direction, stretched toward where each container is
//! going (a pending programmatic scroll, a fling's remaining travel). The
//! stretch only grows the region, and a fling's landing is decided relevant
//! early enough that the boxes it is about to show have their real sizes
//! before it gets there.
//!
//! The element's own border box is asked about, because `content-visibility:
//! auto` implies `contain: paint`. Anything the test cannot decide counts as
//! relevant ([`CullPlan::admits`]). Every `auto` element the build reached is
//! asked, a `visibility: hidden` one too: its contents may be visible.
//!
//! Of the spec's other conditions only the top layer and the focused editing
//! host exist here; their clauses sit beside the geometric test, where a new
//! condition belongs too.
//!
//! A pass that flips nothing ends the update, so an idle document builds once, and so does a
//! pass whose flips are all of boxes skipping cannot change (sized by their own containment,
//! empty, clipped: `skipping_moves_nothing`), which queue their changes and invalidate nothing.
//! A reveal moves every box after it, so a later pass asks the skipped boxes again, but nothing
//! this update revealed or newly skipped is asked again ([`Freshness`]): each bit moves at most
//! once per update and the loop ends. [`RELEVANCE_PASSES`] caps the builds; an update that ends at
//! the cap says so ([`Document::relevance_pending`]) and the next frame tick continues, as HTML's
//! rendering update lets a determination "take[s] effect at the next rendering opportunity".
//!
//! The `contentvisibilityautostatechange` event (§4.4) reports a change in
//! skipping, not in relevance, which makes the spec's initial state fall out
//! rather than need a rule of its own: an undetermined box skips. The host
//! dispatches the queued changes ("by posting a task").

use crate::layout_engine::style::containment::effective_containment;
use crate::layout_engine::style::{Contain, MaxSize, Overflow, StyleSize};
use smallvec::SmallVec;

use crate::layout::relevance::{Freshness, Relevance};
use crate::layout::{DisplayMode, StyleView, lays_out_as_empty_leaf};
use crate::tree::document::{Document, NodeId, NodeSlot, TreeArenas};
use crate::visual::cull::CullPlan;
use crate::visual::{AutoBox, VisualOrder, VisualState};

pub(super) const RELEVANCE_PASSES: u32 = 4;

pub const CONTENT_VISIBILITY_AUTO_STATE_CHANGE: &str = "contentvisibilityautostatechange";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ContentVisibilityChange {
  pub node: NodeId,
  pub skipped: bool,
}

#[derive(Debug, Default)]
pub(super) struct RelevanceScratch {
  plan: CullPlan,
  flips: Vec<NodeId>,
  focused_ancestors: SmallVec<[NodeId; 16]>,
}

impl Document {
  pub(super) fn determine_relevance(
    &mut self,
    VisualState {
      order,
      relevance: scratch,
      ..
    }: &mut VisualState,
  ) -> bool {
    if order.auto_boxes.is_empty() {
      return false;
    }
    scratch.plan.resolve(self, order);
    self.populate_focused_ancestors(scratch);
    scratch.flips.clear();
    for auto in &order.auto_boxes {
      let Some(slot) = self.slot(auto.node) else {
        continue;
      };
      let freshness = self.arenas().relevance_freshness(slot);
      if freshness == Freshness::Final {
        continue;
      }
      let relevant = self.is_relevant(&scratch.plan, order, auto, &scratch.focused_ancestors);
      if freshness == Freshness::Revealable && !relevant {
        continue;
      }
      let state = Relevance::of(relevant);
      if self.arenas_mut().determine_relevance(slot, state) {
        self.animations_mut().output.note_ticking_changed();
        if !skipping_moves_nothing(self.arenas(), slot) {
          scratch.flips.push(auto.node);
        }
        self
          .content_visibility_changes
          .push(ContentVisibilityChange {
            node: auto.node,
            skipped: state.skips(),
          });
      }
    }
    if scratch.flips.is_empty() {
      return false;
    }
    for &node in &scratch.flips {
      self.invalidate_layout(node);
    }
    true
  }

  pub(super) fn relevance_pending(
    &mut self,
    VisualState {
      order,
      relevance: scratch,
      ..
    }: &mut VisualState,
  ) -> bool {
    if order.auto_boxes.is_empty() {
      return false;
    }
    scratch.plan.resolve(self, order);
    self.populate_focused_ancestors(scratch);
    order.auto_boxes.iter().any(|auto| {
      self.slot(auto.node).is_some_and(|slot| {
        self.arenas().relevance_freshness(slot) != Freshness::Final
          && self.arenas().relevance(slot).skips()
          && self.is_relevant(&scratch.plan, order, auto, &scratch.focused_ancestors)
      })
    })
  }

  fn populate_focused_ancestors(&self, scratch: &mut RelevanceScratch) {
    scratch.focused_ancestors.clear();
    let mut current = self.focused().and_then(|focused| self.get(focused));
    while let Some(node) = current {
      scratch.focused_ancestors.push(node.id());
      current = node.flat_parent();
    }
  }

  fn is_relevant(
    &self,
    plan: &CullPlan,
    order: &VisualOrder,
    auto: &AutoBox,
    focused_ancestors: &[NodeId],
  ) -> bool {
    plan.admits(order, auto)
      || self.anchor_keeps_relevant(auto.node)
      || self.in_top_layer(auto.node)
      || focused_ancestors.contains(&auto.node)
  }
}

fn skipping_moves_nothing(tree: &TreeArenas, slot: NodeSlot) -> bool {
  let node = tree.at(slot);
  let Some(view) = StyleView::try_of(node) else {
    return false;
  };
  let style = view.values();
  let position = style.get_position();
  let auto = |size: &StyleSize| matches!(size, StyleSize::Auto);
  let floorless = |size: &StyleSize| match size {
    StyleSize::Auto => true,
    StyleSize::LengthPercentage(length) => length
      .0
      .to_length()
      .is_some_and(|length| length.px() == 0.0),
    _ => false,
  };
  !node.is_replaced()
    && !node.animates_transform()
    && matches!(
      view.display_mode(),
      DisplayMode::Flex | DisplayMode::Linear | DisplayMode::Relative
    )
    && lays_out_as_empty_leaf(tree, slot)
    && auto(&position.width)
    && auto(&position.height)
    && floorless(&position.min_width)
    && floorless(&position.min_height)
    && matches!(position.max_width, MaxSize::None)
    && matches!(position.max_height, MaxSize::None)
    && *style.get_overflow_x() == Overflow::Clip
    && *style.get_overflow_y() == Overflow::Clip
    && effective_containment(
      *style.get_contain(),
      *style.get_content_visibility(),
      false,
      *style.get_container_type(),
    )
    .contains(Contain::SIZE)
    && tree.committed_box(slot).remembered.is_empty()
}

impl Document {
  #[must_use]
  pub fn take_content_visibility_changes(&mut self) -> Vec<ContentVisibilityChange> {
    if self.content_visibility_changes.is_empty() {
      return Vec::new();
    }
    std::mem::take(&mut self.content_visibility_changes)
  }

  #[must_use]
  pub fn has_pending_content_visibility_changes(&self) -> bool {
    !self.content_visibility_changes.is_empty()
  }
}
