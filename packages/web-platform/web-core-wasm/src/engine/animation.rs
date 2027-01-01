// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Which animations the browser runs, and what the main thread is told of
//! them (`docs/ui-ops.md`, "Animations").
//!
//! The browser runs the `opacity` and `transform` effects of an element, the
//! ones on the document's clock and the ones on a scroll or view progress
//! timeline, so that every frame shows the value of its own instant or
//! offset, whatever the engine and the page's script are doing. Every other
//! property is the engine's, also in the same keyframes. An element's effects
//! go together or not at all: they override each other, and a browser's
//! animation wins over any value the engine writes.
//!
//! These stay with the engine, because the browser would read another
//! timeline or none, or has no form for them:
//!
//! - a progress timeline whose interface the browser lacks;
//! - a keyframe offset outside `[0, 1]`, which Web Animations refuses;
//! - a scroll timeline of a circular scroller, whose offset in the browser counts periods over a
//!   long room (`ts/scroll/circular.ts`);
//! - a view timeline whose scroller is not the first one above the subject among the elements the
//!   browser has.
//!
//! What was sent is kept per element, and a set goes out again when it is
//! another one or when an element it names is a new one. A set is read again
//! only where the document noted a change of its animations
//! (`Document::take_animation_changes`) or its element was created, destroyed,
//! hidden or revealed; whether the browser can run a set on a progress
//! timeline depends on elements above it too, so that is asked of the kept set
//! in every flush (`progress`). The document is told that the host runs these, so
//! a scroll report recascades none of them and `Document::animation_wake` asks
//! for no frame for them, only for a tick where one ends or an event is due. A
//! tick or a layout still samples them, and those values are not sent: the
//! element has inline the `opacity` and `transform` of the flush that sent its
//! set. So what the document holds for them may be old: it is sampled again
//! where a set ends without a restyle (contents that begin to be skipped) and
//! where a script reads it.
//!
//! The times are the document's clock, the page's `performance.now()`. The
//! host moves it (`Engine::sync_clock`) before anything that may change a
//! style, because with no frame ticking it would stand where it last stood,
//! and a transition reversed in flight or a pause would start from there. A
//! new animation gets its start at the next tick, and is described then.

use rustc_hash::{FxHashMap, FxHashSet};
use web_core_engine::link::{
  CompositeAnimations, CompositeEffect, CompositeProperty, CompositeTimeline, CompositeTrack,
  NodeId,
};
use web_core_engine::lynx::LynxDocument;

use super::Engine;
use super::ids::WireIds;
use super::platform::{PlatformTree, Reconciled};
use super::style::{HeldStyles, held};
use crate::ops::animation::{Effect, Keyframe, Timeline, Timing, Track};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct ProgressTimelines {
  pub(crate) scroll: bool,
  pub(crate) view: bool,
}

#[derive(Debug, Default)]
pub(crate) struct ExportedAnimations {
  browser: ProgressTimelines,
  sent: FxHashMap<NodeId, CompositeAnimations>,
  refused: FxHashMap<NodeId, CompositeAnimations>,
  progress: FxHashSet<NodeId>,
  changed: Vec<NodeId>,
  #[cfg(test)]
  pub(super) described: Vec<NodeId>,
}

fn named(timeline: &CompositeTimeline) -> Option<NodeId> {
  match *timeline {
    CompositeTimeline::Running { .. } | CompositeTimeline::Held { .. } => None,
    CompositeTimeline::Scroll { source, .. } => Some(source),
    CompositeTimeline::View { subject, .. } => Some(subject),
  }
}

fn takes_offsets(track: &CompositeTrack) -> bool {
  let mut offsets = track.keyframes.iter().map(|keyframe| keyframe.offset);
  offsets.all(|offset| (0.0..=1.0).contains(&offset))
}

fn describe(
  document: &LynxDocument,
  tree: &PlatformTree,
  node: NodeId,
) -> Option<CompositeAnimations> {
  (document.is_animated(node) && tree.shows(node))
    .then(|| document.composite_animations(node))
    .flatten()
}

impl ExportedAnimations {
  fn runs_in_browser(
    &self,
    document: &LynxDocument,
    tree: &PlatformTree,
    timeline: &CompositeTimeline,
  ) -> bool {
    match *timeline {
      CompositeTimeline::Running { .. } | CompositeTimeline::Held { .. } => true,
      CompositeTimeline::Scroll { source, .. } => {
        self.browser.scroll
          && tree.shows(source)
          && document
            .scroll_box(source)
            .is_some_and(|scroll| scroll.wrap_period() == (None, None))
      }
      CompositeTimeline::View {
        source, subject, ..
      } => {
        let mut above = tree.parent_of(subject);
        while let Some(node) = above.filter(|node| !document.is_scroll_container(*node)) {
          above = tree.parent_of(node);
        }
        self.browser.view && tree.shows(subject) && above == Some(source)
      }
    }
  }

  fn runs(&self, document: &LynxDocument, tree: &PlatformTree, set: &CompositeAnimations) -> bool {
    let runs = |effect: &CompositeEffect| {
      self.runs_in_browser(document, tree, &effect.timeline)
        && effect.tracks.iter().all(takes_offsets)
    };
    !set.effects.is_empty() && set.effects.iter().all(runs)
  }

  fn update(&mut self, document: &mut LynxDocument, tree: &PlatformTree, reconciled: &Reconciled) {
    self.changed.clear();
    #[cfg(test)]
    self.described.clear();
    #[cfg(test)]
    let expected = tests::from_scratch(self, document, tree, reconciled);
    let created: FxHashSet<NodeId> = reconciled.created.iter().copied().collect();
    let mut stale: FxHashSet<NodeId> = document.take_animation_changes().into_iter().collect();
    let moved = [
      &reconciled.created,
      &reconciled.revealed,
      &reconciled.hidden,
      &reconciled.destroyed,
    ];
    stale.extend(moved.into_iter().flatten());
    let mut ended = Vec::new();
    let mut started = Vec::new();
    let progress: Vec<NodeId> = self.progress.difference(&stale).copied().collect();
    for (node, read) in stale
      .into_iter()
      .map(|node| (node, true))
      .chain(progress.into_iter().map(|node| (node, false)))
    {
      let sent = self.sent.remove(&node);
      let refused = self.refused.remove(&node);
      let was_sent = sent.is_some();
      let (present, continues) = if read {
        #[cfg(test)]
        if document.is_animated(node) && tree.shows(node) {
          self.described.push(node);
        }
        let present = describe(document, tree, node);
        let continues = present
          .as_ref()
          .zip(sent)
          .is_some_and(|(set, sent)| set.continues(&sent));
        (present, continues)
      } else {
        (sent.or(refused), was_sent)
      };
      let Some(present) = present else {
        self.progress.remove(&node);
        if was_sent {
          ended.push(node);
        }
        continue;
      };
      let names: Vec<NodeId> = present
        .effects
        .iter()
        .filter_map(|effect| named(&effect.timeline))
        .collect();
      if names.is_empty() {
        self.progress.remove(&node);
      } else {
        self.progress.insert(node);
      }
      if !self.runs(document, tree, &present) {
        if was_sent {
          ended.push(node);
        }
        if !names.is_empty() {
          self.refused.insert(node, present);
        }
        continue;
      }
      let same =
        continues && !created.contains(&node) && !names.iter().any(|named| created.contains(named));
      if !same {
        started.push(node);
      }
      self.sent.insert(node, present);
    }
    for node in &ended {
      document.set_animations_run_by_host(*node, false);
    }
    let resampled: Vec<NodeId> = ended
      .iter()
      .copied()
      .filter(|node| document.is_animated(*node))
      .collect();
    document.resample_animations(&resampled);
    for node in &started {
      document.set_animations_run_by_host(*node, true);
    }
    self.changed.extend(ended);
    self.changed.extend(started);
    #[cfg(test)]
    expected.assert(self);
  }

  pub(super) fn changed(&self) -> &[NodeId] {
    &self.changed
  }

  pub(super) fn held_styles(&self, node: NodeId) -> HeldStyles {
    let Some(set) = self.sent.get(&node) else {
      return HeldStyles::default();
    };
    held(set.opacity, set.transform, self.changed.contains(&node))
  }
}

fn milliseconds(seconds: f64) -> f64 {
  seconds * 1000.0
}

fn range([start, end]: &[String; 2]) -> [&str; 2] {
  [start, end]
}

fn wire_timeline<'a>(timeline: &'a CompositeTimeline, ids: &WireIds) -> Timeline<'a> {
  let wire = |node| ids.get(node).expect("a shown node has a number");
  match timeline {
    CompositeTimeline::Running { start_time } => Timeline::Running {
      start_time: milliseconds(*start_time),
    },
    CompositeTimeline::Held { local_time } => Timeline::Held {
      local_time: milliseconds(*local_time),
    },
    CompositeTimeline::Scroll {
      source,
      axis,
      range: ends,
    } => Timeline::Scroll {
      source: wire(*source),
      axis: axis.name(),
      range: range(ends),
    },
    CompositeTimeline::View {
      subject,
      axis,
      inset,
      range: ends,
      ..
    } => Timeline::View {
      subject: wire(*subject),
      axis: axis.name(),
      inset: inset.map(f64::from),
      range: range(ends),
    },
  }
}

fn wire_track(track: &CompositeTrack) -> Track<'_> {
  Track {
    property: CompositeProperty::name(track.property),
    keyframes: track
      .keyframes
      .iter()
      .map(|keyframe| Keyframe {
        offset: keyframe.offset,
        easing: &keyframe.easing,
        value: &keyframe.value,
      })
      .collect(),
  }
}

fn wire_effect<'a>(effect: &'a CompositeEffect, ids: &WireIds) -> Effect<'a> {
  let timing = &effect.timing;
  Effect {
    timeline: wire_timeline(&effect.timeline, ids),
    timing: Timing {
      duration: timing.duration.map(milliseconds),
      delay: milliseconds(timing.delay),
      iterations: timing.iterations,
      direction: timing.direction.as_idl(),
      fill: timing.fill.as_idl(),
      easing: "linear",
    },
    tracks: effect.tracks.iter().map(wire_track).collect(),
  }
}

impl Engine {
  pub(crate) fn set_progress_timelines(&mut self, browser: ProgressTimelines) {
    self.animations.browser = browser;
  }

  pub(crate) fn resample(&mut self, node: NodeId) {
    if self.animations.sent.contains_key(&node) {
      self.document.resample_animations(&[node]);
    }
  }

  pub(super) fn update_animations(&mut self, reconciled: &Reconciled) {
    self
      .animations
      .update(&mut self.document, &self.tree, reconciled);
  }

  pub(super) fn write_animations(&mut self) {
    let mut changed: Vec<(u32, NodeId)> = self
      .animations
      .changed
      .iter()
      .filter(|node| self.tree.contains(**node))
      .filter_map(|node| Some((self.ids.get(*node)?, *node)))
      .collect();
    changed.sort_unstable_by_key(|(wire, _)| *wire);
    for (wire, node) in changed {
      let effects: Vec<Effect<'_>> = self
        .animations
        .sent
        .get(&node)
        .into_iter()
        .flat_map(|set| &set.effects)
        .map(|effect| wire_effect(effect, &self.ids))
        .collect();
      self.writer.set_animations(wire, &effects);
    }
  }
}

#[cfg(test)]
mod tests {
  use rustc_hash::{FxHashMap, FxHashSet};

  use super::{
    CompositeAnimations, ExportedAnimations, LynxDocument, NodeId, PlatformTree, Reconciled, named,
  };

  pub(super) struct Expected {
    sent: FxHashMap<NodeId, CompositeAnimations>,
    changed: FxHashSet<NodeId>,
  }

  pub(super) fn from_scratch(
    exported: &ExportedAnimations,
    document: &LynxDocument,
    tree: &PlatformTree,
    reconciled: &Reconciled,
  ) -> Expected {
    let sent: FxHashMap<NodeId, CompositeAnimations> = tree
      .shown()
      .filter_map(|node| Some((node, document.composite_animations(node)?)))
      .filter(|(_, set)| exported.runs(document, tree, set))
      .collect();
    let made = |node: &NodeId| reconciled.created.contains(node);
    let ended = exported.sent.keys().filter(|node| !sent.contains_key(node));
    let started = sent.iter().filter(|(node, set)| {
      let before = exported.sent.get(node);
      !before.is_some_and(|before| set.continues(before))
        || made(node)
        || set
          .effects
          .iter()
          .filter_map(|effect| named(&effect.timeline))
          .any(|named| made(&named))
    });
    let changed = ended
      .chain(started.map(|(node, _)| node))
      .copied()
      .collect();
    Expected { sent, changed }
  }

  impl Expected {
    pub(super) fn assert(&self, exported: &ExportedAnimations) {
      let changed: FxHashSet<NodeId> = exported.changed.iter().copied().collect();
      assert_eq!(changed.len(), exported.changed.len(), "one op for each");
      assert_eq!(changed, self.changed, "the sets to send");
      assert_eq!(
        exported.sent.len(),
        self.sent.len(),
        "the elements with one"
      );
      for (node, set) in &self.sent {
        assert!(set.continues(&exported.sent[node]), "the set of {node:?}");
      }
    }
  }
}
