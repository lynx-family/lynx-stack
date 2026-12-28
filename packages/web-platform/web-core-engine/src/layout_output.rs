// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What shared code writes down for a host that draws the page with its own
//! elements.
//!
//! Such a host mirrors what layout, the cascade and the animation driver
//! decided, so the places that decide note it: a style harvest, the rounding
//! of layout, an unlink, a scroll, each step of the animations. The notes and
//! the settings such a host makes are state inside the structures of the
//! document. Each of those structures holds one value of a type defined here,
//! so the state and the methods that write it are in one file, and nothing is
//! noted until the host asks for it.
//!
//! What reads the notes is in `style::report`, `style::animation_changes`,
//! `style::animation_events`, `layout::boxes` and `visual::relevance_reads`.

use stylo::servo::animation::{AnimationSetKey, ElementAnimationSet};
use stylo::stylesheets::DocumentStyleSheet;

use crate::layout::boxes::BoxReports;
use crate::style::animation_changes::{AnimationChanges, has_news};
use crate::style::animation_events::AnimationEvents;
use crate::style::damage::StyleDamage;
use crate::style::report::StyleChange;
use crate::tree::document::{Document, NodeId};
use crate::tree::node::StyleRefresh;
use crate::visual::relevance_reads::RelevanceReads;

pub(crate) type Noted = Vec<NodeId>;

#[derive(Default)]
pub(crate) struct DocumentOutput {
  pub(crate) style_changes: Option<Vec<(NodeId, StyleChange)>>,
  pub(crate) layout_grid: Option<f32>,
  pub(crate) indefinite_viewport_height: bool,
}

impl DocumentOutput {
  pub(crate) const fn layout_grid(&self) -> Option<f32> {
    self.layout_grid
  }

  pub(crate) const fn indefinite_viewport_height(&self) -> bool {
    self.indefinite_viewport_height
  }
}

impl Document {
  #[inline]
  pub(crate) fn note_style_change(
    &mut self,
    id: NodeId,
    damage: Option<StyleDamage>,
    refresh: StyleRefresh,
  ) {
    if self.output.style_changes.is_some() {
      self.record_style_change(id, damage, refresh.first, refresh.rules_changed);
    }
  }

  #[inline]
  pub(crate) fn note_animation_cascade(
    &mut self,
    id: NodeId,
    refresh: StyleRefresh,
    styled_again: bool,
  ) {
    if (refresh.rules_changed || styled_again) && self.animations().output.changes.is_some() {
      self.record_animation_cascade(id, refresh, styled_again);
    }
  }
}

#[derive(Default)]
pub(crate) struct EngineOutput {
  pub(crate) first_adopted: Option<DocumentStyleSheet>,
}

impl EngineOutput {
  pub(crate) const fn first_adopted(&self) -> Option<&DocumentStyleSheet> {
    self.first_adopted.as_ref()
  }
}

#[derive(Default)]
pub(crate) struct LayoutOutput {
  pub(crate) box_reports: Option<Box<BoxReports>>,
  pub(crate) relevance_reads: Option<Box<RelevanceReads>>,
}

impl LayoutOutput {
  #[inline]
  pub(crate) fn note_rounded(&mut self, node: NodeId, is_auto: impl FnOnce() -> bool) {
    if let Some(reports) = self.box_reports.as_deref_mut() {
      reports.note_written(node);
    }
    if let Some(reads) = self.relevance_reads.as_deref_mut()
      && is_auto()
    {
      reads.written.push(node);
    }
  }

  #[inline]
  pub(crate) fn note_relevance_moved(&mut self, node: NodeId) {
    if let Some(reads) = self.relevance_reads.as_deref_mut() {
      reads.moved.insert(node);
    }
  }

  pub(crate) fn forget(&mut self, node: NodeId) {
    if let Some(reports) = self.box_reports.as_deref_mut() {
      reports.forget(node);
    }
    if let Some(reads) = self.relevance_reads.as_deref_mut() {
      reads.forget(node);
    }
  }
}

#[derive(Default)]
pub(crate) struct AnimationOutput {
  pub(crate) events: Option<AnimationEvents>,
  pub(crate) changes: Option<Box<AnimationChanges>>,
  pub(crate) circular_items_drawn_once: bool,
}

impl AnimationOutput {
  pub(crate) const fn circular_items_drawn_once(&self) -> bool {
    self.circular_items_drawn_once
  }

  pub(crate) fn observe(&mut self, id: NodeId, key: &AnimationSetKey, set: &ElementAnimationSet) {
    if let Some(events) = &mut self.events {
      events.observe(id, key, set);
    }
  }

  pub(crate) fn note_step(&mut self, id: NodeId, moved: bool, changed: impl FnOnce() -> bool) {
    if let Some(changes) = &mut self.changes {
      if changed() {
        changes.changed(id);
      } else if moved {
        changes.moved(id);
      }
    }
  }

  pub(crate) fn note_news(&self, id: NodeId, set: &mut ElementAnimationSet, noted: &mut Noted) {
    if self.changes.is_some() && has_news(set) {
      noted.push(id);
    }
  }

  pub(crate) fn note_changed(&mut self, ids: impl IntoIterator<Item = NodeId>) {
    if let Some(changes) = &mut self.changes {
      for id in ids {
        changes.changed(id);
      }
    }
  }

  pub(crate) fn note_moved(&mut self, ids: impl IntoIterator<Item = NodeId>) {
    if let Some(changes) = &mut self.changes {
      for id in ids {
        changes.moved(id);
      }
    }
  }

  pub(crate) fn ticking(&self) -> Ticking {
    Ticking(self.changes.is_some().then(Vec::new))
  }

  pub(crate) fn note_ticking(&mut self, ticking: Ticking) {
    if let (Some(changes), Some(ticking)) = (&mut self.changes, ticking.0) {
      changes.set_ticking(ticking);
    }
  }

  pub(crate) fn note_ticking_changed(&mut self) {
    if let Some(changes) = &mut self.changes {
      changes.forget_ticking();
    }
  }

  pub(crate) fn forget_wake(&mut self) {
    if let Some(changes) = &mut self.changes {
      changes.forget_wake();
    }
  }

  pub(crate) fn forget(&mut self, ids: &[NodeId]) {
    if let Some(changes) = &mut self.changes {
      changes.forget(ids);
    }
    if let Some(events) = &mut self.events {
      events.forget(ids);
    }
  }
}

pub(crate) struct Ticking(Option<Vec<(NodeId, bool)>>);

impl Ticking {
  pub(crate) fn note(&mut self, id: NodeId, of_pseudo: bool) {
    if let Some(ticking) = &mut self.0 {
      ticking.push((id, of_pseudo));
    }
  }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct ViewReading {
  subject: NodeId,
  insets: [f32; 2],
}

impl ViewReading {
  pub(crate) const fn new(subject: NodeId, insets: [f32; 2]) -> Self {
    Self { subject, insets }
  }
}
