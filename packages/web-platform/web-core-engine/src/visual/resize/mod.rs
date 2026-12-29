// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! W3C [Resize Observer](https://drafts.csswg.org/resize-observer-1/) as an
//! engine primitive: the observers a document holds, the spec's gather step
//! over them, and the broadcast loop that hands each observer's entries to
//! its handler.
//!
//! The choices this primitive is built on:
//! - **Rust only.** The Lynx `layoutchange` adapter and a W3C-shaped constructor for script are adapters
//!   over this primitive, not part of it.
//! - **Delivery is a posted entry, not the spec's in-rendering loop.** Entries are
//!   queued after the layout and the host delivers them from a task of its own, so a handler's
//!   writes land in the next update, which lays out and gathers again. No observation is ever held
//!   back for being shallower than one already delivered, so the depth filter, the skipped list and
//!   the loop error do not exist.
//! - **A handler per observer, as a trait object**: one
//!   document holds observers of any number of handler types and no host type is threaded through
//!   `Document`.
//! - **Horizontal writing mode only**, because every box is laid out horizontally.
//!
//! A target under an ancestor that skips its contents is left alone: no
//! compare, no entry, `lastReportedSizes` unchanged, so a target that comes
//! back at the size it last reported queues nothing. This is Chromium's
//! (`ResizeObservation::ObservationSizeOutOfSync` returns false in a
//! display-locked subtree), so web-core on Chrome fires no `layoutchange` for
//! an item of a `content-visibility: auto` list while it is skipped.
//!
//! `lastReportedSizes` starts at `-1 × -1`, the spec's initial value, as in
//! Chromium and `WebKit`: no box has a negative size, so the first update
//! after `observe` reports every target once. It is set at gather rather than
//! at broadcast because the entry is built there.
//!
//! The stale bit is set by layout passes, not by a scroll, because a scroll
//! resizes no box. No update runs before the first completed layout: a target read
//! before any pass has no box yet, and reporting that `0 × 0` would be an
//! entry the first layout immediately contradicts.
//!
//! Every target is observed through its border box, and an entry names its
//! target alone: `layoutchange`, the one consumer, reads its rect from the
//! document when it is delivered.
//!
//! Not in the primitive: the content box and the device-pixel content box,
//! SVG elements without a CSS box, scrollbar gutters (no box here has a
//! scrollbar that takes layout space) and vertical writing modes.

use std::num::NonZeroU32;

use crate::layout::{DisplayMode, Layout, Size, StyleView, box_parent, skips_contents};
use crate::tree::document::{DOCUMENT_ELEMENT_NODE_ID, Document, NodeId};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ResizeObserverId(NonZeroU32);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ResizeObserverEntry {
  pub target: NodeId,
}

pub trait ResizeEventHandler {
  fn notify(
    &mut self,
    document: &mut Document,
    observer: ResizeObserverId,
    entries: Vec<ResizeObserverEntry>,
  );
}

const INITIAL_REPORTED: Size<f32> = Size::new(-1.0, -1.0);

#[derive(Debug)]
struct Registration {
  target: NodeId,
  last_reported: Size<f32>,
}

pub(crate) struct ResizeObserver {
  id: ResizeObserverId,
  targets: Vec<Registration>,
  queue: Vec<ResizeObserverEntry>,
  handler: Option<Box<dyn ResizeEventHandler>>,
}

impl std::fmt::Debug for ResizeObserver {
  fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
    f.debug_struct("ResizeObserver")
      .field("id", &self.id)
      .field("targets", &self.targets)
      .field("queue", &self.queue)
      .field("notifying", &self.handler.is_none())
      .finish_non_exhaustive()
  }
}

pub(crate) struct ResizeObservers {
  observers: Vec<ResizeObserver>,
  next: NonZeroU32,
  stale: bool,
}

impl Default for ResizeObservers {
  fn default() -> Self {
    Self {
      observers: Vec::new(),
      next: NonZeroU32::MIN,
      stale: false,
    }
  }
}

impl ResizeObservers {
  pub(crate) fn is_empty(&self) -> bool {
    self.observers.is_empty()
  }

  pub(crate) fn note_layout(&mut self) {
    self.stale = true;
  }

  fn position(&self, id: ResizeObserverId) -> Option<usize> {
    self
      .observers
      .binary_search_by_key(&id, |observer| observer.id)
      .ok()
  }

  fn index(&self, id: ResizeObserverId) -> usize {
    self
      .position(id)
      .unwrap_or_else(|| panic!("{id:?} names no live resize observer"))
  }

  fn get_mut(&mut self, id: ResizeObserverId) -> &mut ResizeObserver {
    let index = self.index(id);
    &mut self.observers[index]
  }

  pub(crate) fn forget_node(&mut self, node: NodeId) {
    for observer in &mut self.observers {
      let observed = observer.targets.len();
      observer
        .targets
        .retain(|registration| registration.target != node);
      if observer.targets.len() != observed {
        self.stale = true;
      }
      observer.queue.retain(|entry| entry.target != node);
    }
  }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum BoxState<'a> {
  Rendered(&'a Layout),
  Skipped,
  NotRendered,
}

impl Document {
  pub(crate) fn observed_box_state(&self, id: NodeId) -> BoxState<'_> {
    let Some(node) = self.get(id) else {
      return BoxState::NotRendered;
    };
    let mut skipped = false;
    let mut boxed = true;
    let mut top = node;
    while let Some(ancestor) = box_parent(top) {
      let style = StyleView::of(ancestor);
      if style.display_mode() == DisplayMode::None || self.rounded_layout(ancestor.id()).is_none() {
        skipped = false;
        boxed = false;
      } else if skips_contents(ancestor, style.values()) {
        skipped = true;
      }
      top = ancestor;
    }
    if top.id() != DOCUMENT_ELEMENT_NODE_ID {
      return BoxState::NotRendered;
    }
    if skipped {
      return BoxState::Skipped;
    }
    if !boxed {
      return BoxState::NotRendered;
    }
    self
      .own_box(id)
      .map_or(BoxState::NotRendered, |(_, _, layout)| {
        BoxState::Rendered(layout)
      })
  }

  pub fn create_resize_observer(
    &mut self,
    handler: Box<dyn ResizeEventHandler>,
  ) -> ResizeObserverId {
    let resizes = &mut self.resizes;
    let id = ResizeObserverId(resizes.next);
    resizes.next = resizes
      .next
      .checked_add(1)
      .expect("a document cannot create u32::MAX resize observers");
    resizes.observers.push(ResizeObserver {
      id,
      targets: Vec::new(),
      queue: Vec::new(),
      handler: Some(handler),
    });
    id
  }

  pub fn observe_resize(&mut self, observer: ResizeObserverId, target: NodeId) {
    assert!(
      self
        .get(target)
        .is_some_and(crate::tree::node::Node::is_element),
      "a resize observer's target {target:?} must be a live element"
    );
    let resizes = &mut self.resizes;
    let observer = resizes.get_mut(observer);
    if observer
      .targets
      .iter()
      .any(|registration| registration.target == target)
    {
      return;
    }
    observer.targets.push(Registration {
      target,
      last_reported: INITIAL_REPORTED,
    });
    resizes.stale = true;
  }

  pub fn unobserve_resize(&mut self, observer: ResizeObserverId, target: NodeId) {
    self
      .resizes
      .get_mut(observer)
      .targets
      .retain(|registration| registration.target != target);
  }

  pub fn update_resize_observations(&mut self) -> bool {
    if self.resizes.observers.is_empty() || !self.resizes.stale || !self.has_laid_out() {
      return false;
    }
    self.resizes.stale = false;
    let mut observers = std::mem::take(&mut self.resizes.observers);
    let mut queued = false;
    for observer in &mut observers {
      for registration in &mut observer.targets {
        let size = match self.observed_box_state(registration.target) {
          BoxState::Rendered(layout) => layout.size,
          BoxState::NotRendered => Size::new(0.0, 0.0),
          BoxState::Skipped => continue,
        };
        if size == registration.last_reported {
          continue;
        }
        registration.last_reported = size;
        observer.queue.push(ResizeObserverEntry {
          target: registration.target,
        });
        queued = true;
      }
    }
    debug_assert!(
      self.resizes.observers.is_empty(),
      "nothing creates an observer during an update"
    );
    self.resizes.observers = observers;
    queued
  }

  pub fn notify_resize_observers(&mut self) {
    let notify_list: Vec<ResizeObserverId> = self
      .resizes
      .observers
      .iter()
      .filter(|observer| !observer.queue.is_empty())
      .map(|observer| observer.id)
      .collect();
    for id in notify_list {
      let Some(index) = self.resizes.position(id) else {
        continue;
      };
      let observer = &mut self.resizes.observers[index];
      if observer.queue.is_empty() {
        continue;
      }
      let Some(mut handler) = observer.handler.take() else {
        continue;
      };
      let entries = std::mem::take(&mut observer.queue);
      handler.notify(self, id, entries);
      if let Some(index) = self.resizes.position(id) {
        self.resizes.observers[index].handler = Some(handler);
      }
    }
  }
}

#[cfg(test)]
#[allow(clippy::float_cmp)]
mod tests;
