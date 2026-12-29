// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! DOM events: the path one event resolves to, the table of who listens
//! where, and the walk over a path that this crate runs and a host drives.
//!
//! This crate does not call script. A listener's callback is a JavaScript
//! value in a realm this crate knows nothing about, and reaching one means
//! releasing the document first. It does everything around that call that
//! needs the tree: the path is computed in one borrow and owns no reference
//! to the document, the listener table records registrations without
//! their callbacks, and the walk visits one step at a time with the document
//! released in between, so a listener can mutate the tree.
//!
//! A shadow root has no handler, yet a component listens there for its own
//! shadow tree's non-composed events, so the shadow root such a path ends at
//! is delivered to its host's handler. When that event also does not bubble,
//! the host's only delivery is the capture-phase one: a handler that filters
//! on the bubbling phase never sees it.
//!
//! Crossing out of a shadow tree retargets to the host, because the outer
//! tree may not learn the identity of a node inside a shadow tree.
//!
//! The path is a snapshot and needs no staleness protocol: a [`NodeId`] is
//! never reused, so a step that outlived its node reaches no one.
//!
//! Not built: `composedPath()` (its closed-tree bookkeeping has no other
//! consumer), `relatedTarget` and touch target lists (their interfaces are
//! not modelled), and a script event object, callbacks, propagation and `preventDefault`,
//! which belong to the layer above.

mod detail;
mod element;
pub(crate) mod listeners;
mod queued;

use smallvec::SmallVec;

pub use self::detail::{EventDetail, TouchPoint};
pub use self::element::{ElementEvent, EventPhase, EventWalk, HostStep};
pub use self::listeners::ListenerKinds;
pub use self::queued::QueuedEventSink;
use crate::tree::document::{Document, NodeId};
use crate::tree::node::Node;

const INLINE_STEPS: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub struct EventStep {
  pub node: NodeId,
  pub target: NodeId,
  pub capture: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventSteps {
  steps: SmallVec<[EventStep; INLINE_STEPS]>,
  boundary: Option<NodeId>,
}

impl EventSteps {
  #[must_use]
  pub fn steps(&self) -> &[EventStep] {
    &self.steps
  }
}

#[derive(Debug, Clone, Copy)]
struct PathEntry {
  node: NodeId,
  target: NodeId,
  at_target: bool,
}

impl Document {
  #[must_use]
  pub fn event_steps(&self, target: NodeId, bubbles: bool, composed: bool) -> EventSteps {
    assert!(
      self.contains_node(target),
      "Document::event_steps: stale target NodeId"
    );
    let (path, target_root) = self.event_path(target, composed);
    let boundary = (!composed && self.is_shadow_root(target_root)).then_some(target_root);
    let mut steps = SmallVec::new();

    for entry in path.iter().rev() {
      steps.push(EventStep {
        node: entry.node,
        target: entry.target,
        capture: true,
      });
    }
    for entry in &path {
      if !entry.at_target && !bubbles {
        continue;
      }
      steps.push(EventStep {
        node: entry.node,
        target: entry.target,
        capture: false,
      });
    }

    EventSteps { steps, boundary }
  }

  fn event_path(
    &self,
    target: NodeId,
    composed: bool,
  ) -> (SmallVec<[PathEntry; INLINE_STEPS]>, NodeId) {
    let mut path = SmallVec::new();
    path.push(PathEntry {
      node: target,
      target,
      at_target: true,
    });

    let target_root = self.tree_root(target);
    let mut current_target = target;
    let mut current_root = target_root;
    let mut node = target;

    while let Some(parent) = self.event_parent(node, composed, target_root) {
      let at_target = node == current_root && self.is_shadow_root(node);
      if at_target {
        current_target = parent;
        current_root = self.tree_root(parent);
      }
      path.push(PathEntry {
        node: parent,
        target: current_target,
        at_target,
      });
      node = parent;
    }
    (path, target_root)
  }

  fn is_shadow_root(&self, node: NodeId) -> bool {
    self.get(node).is_some_and(Node::is_shadow_root)
  }

  fn event_parent(&self, node: NodeId, composed: bool, target_root: NodeId) -> Option<NodeId> {
    let live = self.get(node)?;
    if live.is_shadow_root() {
      if !composed && node == target_root {
        return None;
      }
      return self.shadow_host(node);
    }
    if let Some(slot) = self.assigned_slot(node) {
      return Some(slot);
    }
    live.parent_id()
  }

  fn tree_root(&self, node: NodeId) -> NodeId {
    if self.is_shadow_root(node) {
      return node;
    }
    if let Some(root) = self.containing_shadow_root(node) {
      return root;
    }
    let mut current = node;
    while let Some(parent) = self.get(current).and_then(Node::parent_id) {
      current = parent;
    }
    current
  }
}

#[cfg(test)]
mod tests;
