// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! An opt-in record of the elements whose exported animations may have
//! changed, for a host that runs them (`composite_animations`) and must not
//! read every animated element after every flush to find the ones to send.
//!
//! An element is listed when an input of its description changes, at the
//! place that changes it:
//!
//! - the style flush created or updated an animation or a transition (stylo's `is_new`, cleared
//!   once read), cancelled one, or a finished one was put back into its set
//!   (`sync_animation_state`);
//! - a clock step started, ended, stopped or shifted one (`step_animation_states`). An iteration
//!   alone lists nothing: a description counts from the first;
//! - layout gave a progress timeline another source, range, subject or inset, or its sample
//!   appeared, went, or is all that is described (`resolve_timelines`, `advance_scroll_timelines`);
//! - the element was or is given an `!important` `opacity` or `transform`, or a style at all (the
//!   harvest of a style flush);
//! - its animations were forgotten (at an unlink), or whether it has any changed. An unlink forgets
//!   the `!important` values too, so the harvest that styles the element again reads them, that of
//!   a tick included.
//!
//! Whether an element lies in skipped contents is the box tree's to say, and
//! the reader hears it from there. The list may name an element whose
//! description is the same after all; it never leaves one out.
//!
//! The same points keep the answer of [`Document::animation_wake`]: what each
//! ticking element asks for is read once and again after its next change, and
//! the fold over them once after any. The set of ticking elements is the one
//! every animation flush collects (`refresh_animation_activity`); a flip of
//! relevance, an insertion or a removal changes it between two of those. With
//! the record off nothing is kept and the answer is computed at each call.
//! Debug builds compare the two.

use std::sync::{Mutex, PoisonError};

use rustc_hash::{FxHashMap, FxHashSet};
use stylo::properties::LonghandId;
use stylo::servo::animation::ElementAnimationSet;

use crate::style::animation::has_cancelled;
use crate::style::animation::wake::AnimationWake;
use crate::tree::document::{Document, NodeId};
use crate::tree::node::StyleRefresh;

#[derive(Default)]
pub(crate) struct AnimationChanges {
  changed: FxHashSet<NodeId>,
  overridden: FxHashSet<NodeId>,
  wake: Mutex<Wake>,
}

#[derive(Default)]
struct Wake {
  ticking: Option<Vec<(NodeId, bool)>>,
  elements: FxHashMap<NodeId, AnimationWake>,
  answer: Option<AnimationWake>,
}

impl AnimationChanges {
  fn wake(&mut self) -> &mut Wake {
    self.wake.get_mut().unwrap_or_else(PoisonError::into_inner)
  }

  pub(crate) fn set_ticking(&mut self, ticking: Vec<(NodeId, bool)>) {
    let wake = self.wake();
    if wake.ticking.as_ref() != Some(&ticking) {
      wake.ticking = Some(ticking);
      wake.answer = None;
    }
  }

  pub(crate) fn forget_ticking(&mut self) {
    let wake = self.wake();
    wake.ticking = None;
    wake.answer = None;
  }

  pub(crate) fn forget_wake(&mut self) {
    *self.wake() = Wake::default();
  }

  pub(crate) fn forget(&mut self, ids: &[NodeId]) {
    for id in ids {
      self.overridden.remove(id);
    }
  }

  pub(crate) fn changed(&mut self, id: NodeId) {
    self.changed.insert(id);
    self.moved(id);
  }

  pub(crate) fn moved(&mut self, id: NodeId) {
    let wake = self.wake();
    wake.elements.remove(&id);
    wake.answer = None;
  }
}

fn take_new(set: &mut ElementAnimationSet) -> bool {
  let mut new = false;
  for animation in &mut set.animations {
    new |= std::mem::take(&mut animation.is_new);
  }
  for transition in &mut set.transitions {
    new |= std::mem::take(&mut transition.is_new);
  }
  new
}

pub(crate) fn has_news(set: &mut ElementAnimationSet) -> bool {
  take_new(set) || has_cancelled(set)
}

impl Document {
  pub(crate) fn record_animation_cascade(
    &mut self,
    id: NodeId,
    refresh: StyleRefresh,
    styled_again: bool,
  ) {
    let Some(node) = self.get(id) else {
      return;
    };
    let style = node.layout_computed_style();
    let overrides = style.is_some_and(|style| {
      let guards = self.style_engine().rule_guards();
      let (overriding, _) = style
        .rules()
        .get_properties_overriding_animations(&guards.guards());
      overriding.contains(LonghandId::Opacity) || overriding.contains(LonghandId::Transform)
    });
    let redrawn = (refresh.first || styled_again || style.is_none()) && node.may_have_animations();
    let Some(changes) = &mut self.animations_mut().output.changes else {
      return;
    };
    let overrode = changes.overridden.remove(&id);
    if overrides {
      changes.overridden.insert(id);
    }
    if redrawn || overrides || overrode {
      changes.changed(id);
    }
  }
}

impl Document {
  pub fn start_animation_change_reporting(&mut self) {
    self.animations_mut().output.changes.get_or_insert_default();
  }

  #[must_use]
  pub fn take_animation_changes(&mut self) -> Vec<NodeId> {
    self
      .animations_mut()
      .output
      .changes
      .as_mut()
      .map(|changes| changes.changed.drain().collect())
      .unwrap_or_default()
  }

  pub(super) fn recorded_wake(&self) -> Option<AnimationWake> {
    let driver = self.animations();
    let changes = driver.output.changes.as_ref()?;
    let mut wake = changes.wake.lock().unwrap_or_else(PoisonError::into_inner);
    let Wake {
      ticking,
      elements,
      answer,
    } = &mut *wake;
    if answer.is_none() {
      let ticking = ticking.get_or_insert_with(|| self.ticking_elements());
      *answer = Some(AnimationWake::of(ticking.iter().map(|&(id, of_pseudo)| {
        if of_pseudo {
          AnimationWake::EVERY_FRAME
        } else {
          *elements.entry(id).or_insert_with(|| self.element_wake(id))
        }
      })));
    }
    *answer
  }
}

#[cfg(test)]
mod tests;
