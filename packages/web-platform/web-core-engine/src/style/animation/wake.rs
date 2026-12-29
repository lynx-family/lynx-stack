// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! When a host that runs the animations itself must tick the document again.
//!
//! The host names the elements it runs. An element is left to it while its
//! animations can be exported and none of them moves another property than
//! the host does ([`Document::animation_wake`]). The answer adds the next end
//! or event, where the document must be ticked all the same. While the host takes the
//! changes of its animations the answer is kept between two of them
//! (`style::animation_changes`).

use stylo::dom::OpaqueNode;
use stylo::servo::animation::{AnimationSetKey, AnimationState, ElementAnimationSet};

use crate::style::animation_events::next_event_instant;
use crate::style::curve_export::{ExportedComposite, OtherProperties, is_composite};
use crate::tree::document::{Document, NodeId};

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct AnimationWake {
  pub every_frame: bool,
  pub at: Option<f64>,
}

impl AnimationWake {
  pub(crate) const EVERY_FRAME: Self = Self {
    every_frame: true,
    at: None,
  };

  pub(crate) fn of(elements: impl IntoIterator<Item = Self>) -> Self {
    let mut at = None;
    for element in elements {
      if element.every_frame {
        return Self::EVERY_FRAME;
      }
      at = earliest([at, element.at]);
    }
    Self {
      every_frame: false,
      at,
    }
  }
}

fn earliest(instants: [Option<f64>; 2]) -> Option<f64> {
  instants.into_iter().flatten().reduce(f64::min)
}

fn ticks_other_properties(set: &ElementAnimationSet) -> bool {
  let ticks =
    |state: &AnimationState| matches!(state, AnimationState::Pending | AnimationState::Running);
  set.animations.iter().any(|animation| {
    !animation.is_progress_driven()
      && ticks(&animation.state)
      && animation
        .animating_properties()
        .any(|(_, property)| !is_composite(property))
  }) || set.transitions.iter().any(|transition| {
    ticks(&transition.state) && !is_composite(transition.property_animation.property_id())
  })
}

impl Document {
  #[must_use]
  pub fn animation_wake(&self) -> AnimationWake {
    let recorded = self.recorded_wake();
    debug_assert!(
      recorded.is_none_or(|recorded| recorded == self.computed_wake()),
      "the kept wake diverged from the animations: a change was not noted"
    );
    recorded.unwrap_or_else(|| self.computed_wake())
  }

  fn computed_wake(&self) -> AnimationWake {
    let ticking = self.ticking_elements();
    AnimationWake::of(ticking.into_iter().map(|(id, of_pseudo)| {
      if of_pseudo {
        AnimationWake::EVERY_FRAME
      } else {
        self.element_wake(id)
      }
    }))
  }

  pub(crate) fn ticking_elements(&self) -> Vec<(NodeId, bool)> {
    let mut ticking = Vec::new();
    self.visit_ticking_elements(|id, of_pseudo| ticking.push((id, of_pseudo)));
    ticking
  }

  pub(crate) fn element_wake(&self, id: NodeId) -> AnimationWake {
    self
      .export_run_by_host(id)
      .map_or(AnimationWake::EVERY_FRAME, |export| AnimationWake {
        every_frame: false,
        at: earliest([export.curve.expires_at, self.next_event(id)]),
      })
  }

  fn export_run_by_host(&self, id: NodeId) -> Option<ExportedComposite> {
    let driver = self.animations();
    if !driver.timelines.sampled_elsewhere.contains(&id)
      || driver
        .sets
        .sets
        .read()
        .get(&AnimationSetKey::new_for_non_pseudo(OpaqueNode(
          id.arena_key(),
        )))
        .is_some_and(ticks_other_properties)
    {
      return None;
    }
    self.composite_export(self.get(id)?, OtherProperties::LeftOut)
  }

  fn next_event(&self, id: NodeId) -> Option<f64> {
    let driver = self.animations();
    driver.output.events.as_ref()?;
    let sets = driver.sets.sets.read();
    next_event_instant(sets.get(&AnimationSetKey::new_for_non_pseudo(OpaqueNode(
      id.arena_key(),
    )))?)
  }
}
