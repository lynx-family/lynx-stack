// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The document's event listener table: which event types the script listens
//! for on which node, minus the callbacks themselves.
//!
//! A script listener's callback is a JavaScript value in a realm this crate
//! knows nothing about, so it stays in the realm; the realm reports here that
//! a node has at least one listener of a name, and of which kinds. That is
//! enough for this crate to answer what no layer above can answer without
//! walking the tree: whether anything would hear an event, so an event that
//! is costly to produce is produced only when someone hears it, and which
//! steps of one dispatch reach a listener.
//!
//! The standard keeps the listener list on every node; this table sits
//! beside the tree rather than on [`Node`](crate::tree::node::Node) because
//! registrations are sparse: a page registers on a small fraction of its nodes. A field on `Node` would
//! make every node pay for an empty list, while the table costs the free
//! path one probe per freed node, and none when it is empty.
//!
//! Rows are keyed by node alone rather than by (node, name) so a freed
//! node's rows leave in one removal. Global registrations are also listed
//! per name, so whether a path reaches one is a scan of the name's few
//! global rows rather than of the table. A name's id is not recycled: the
//! set of names is the page's event vocabulary, a few dozen strings for the
//! life of the document.

use std::sync::Arc;

use rustc_hash::FxHashMap;
use smallvec::SmallVec;

use super::EventSteps;
use crate::tree::document::{Document, NodeId};
use crate::tree::node::Node;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct ListenerKinds(u8);

impl ListenerKinds {
  pub(crate) const PATH_BUBBLE: Self = Self(1);
  pub(crate) const PATH_CAPTURE: Self = Self(1 << 1);
  pub(crate) const GLOBAL: Self = Self(1 << 2);

  const PATH: u8 = Self::PATH_BUBBLE.0 | Self::PATH_CAPTURE.0;
  const ALL: u8 = Self::PATH | Self::GLOBAL.0;

  #[must_use]
  pub const fn from_bits(bits: u8) -> Self {
    Self(bits & Self::ALL)
  }

  pub(crate) const fn is_empty(self) -> bool {
    self.0 == 0
  }

  pub(crate) const fn contains(self, other: Self) -> bool {
    self.0 & other.0 == other.0
  }

  const fn on_path(self) -> bool {
    self.0 & Self::PATH != 0
  }

  const fn global(self) -> bool {
    self.0 & Self::GLOBAL.0 != 0
  }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) struct NameId(u32);

#[derive(Debug, Clone, Copy)]
struct Registration {
  name: NameId,
  kinds: ListenerKinds,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct Counts {
  path: u32,
  capture: u32,
  global: u32,
}

impl Counts {
  fn add(&mut self, kinds: ListenerKinds) {
    self.path += u32::from(kinds.on_path());
    self.capture += u32::from(kinds.contains(ListenerKinds::PATH_CAPTURE));
    self.global += u32::from(kinds.global());
  }

  fn subtract(&mut self, kinds: ListenerKinds) {
    self.path -= u32::from(kinds.on_path());
    self.capture -= u32::from(kinds.contains(ListenerKinds::PATH_CAPTURE));
    self.global -= u32::from(kinds.global());
  }

  fn is_zero(self) -> bool {
    self.path == 0 && self.global == 0
  }
}

#[derive(Debug)]
struct NameSlot {
  spelling: Arc<str>,
  counts: Counts,
}

#[derive(Debug, Default)]
pub(crate) struct Listeners {
  by_target: FxHashMap<NodeId, SmallVec<[Registration; 2]>>,
  global_rows: FxHashMap<NameId, SmallVec<[NodeId; 2]>>,
  by_name: FxHashMap<Arc<str>, NameId>,
  names: Vec<NameSlot>,
}

impl Listeners {
  pub(crate) fn id(&self, name: &str) -> Option<NameId> {
    self.by_name.get(name).copied()
  }

  fn counts(&self, id: NameId) -> Counts {
    self.names[id.0 as usize].counts
  }

  fn kinds(&self, node: NodeId, id: NameId) -> Option<ListenerKinds> {
    let rows = self.by_target.get(&node)?;
    rows.iter().find(|row| row.name == id).map(|row| row.kinds)
  }

  pub(crate) fn runs_at_step(&self, id: NameId, node: NodeId, capture: bool) -> bool {
    let counts = self.counts(id);
    if counts.path == 0 || (capture && counts.capture == 0) {
      return false;
    }
    let wanted = if capture {
      ListenerKinds::PATH_CAPTURE
    } else {
      ListenerKinds::PATH_BUBBLE
    };
    self
      .kinds(node, id)
      .is_some_and(|kinds| kinds.contains(wanted))
  }

  fn intern(&mut self, name: &str) -> NameId {
    if let Some(id) = self.id(name) {
      return id;
    }
    let id = NameId(u32::try_from(self.names.len()).expect("fewer than 2^32 event names"));
    let spelling: Arc<str> = Arc::from(name);
    self.names.push(NameSlot {
      spelling: Arc::clone(&spelling),
      counts: Counts::default(),
    });
    self.by_name.insert(spelling, id);
    id
  }

  fn count_in(&mut self, node: NodeId, id: NameId, kinds: ListenerKinds) {
    self.names[id.0 as usize].counts.add(kinds);
    if kinds.global() {
      self.global_rows.entry(id).or_default().push(node);
    }
  }

  fn count_out(&mut self, node: NodeId, id: NameId, kinds: ListenerKinds) {
    self.names[id.0 as usize].counts.subtract(kinds);
    if kinds.global()
      && let Some(rows) = self.global_rows.get_mut(&id)
    {
      rows.retain(|row| *row != node);
      if rows.is_empty() {
        self.global_rows.remove(&id);
      }
    }
  }

  pub(crate) fn forget_node(&mut self, node: NodeId) {
    for row in self.by_target.remove(&node).into_iter().flatten() {
      self.count_out(node, row.name, row.kinds);
    }
  }

  pub(crate) fn snapshot_into(&self, operations: &mut Vec<crate::observe::Op>) {
    for (&node, rows) in &self.by_target {
      for row in rows {
        operations.push(crate::observe::Op::Listener {
          node,
          name: Arc::clone(&self.names[row.name.0 as usize].spelling),
          listening: true,
        });
      }
    }
  }
}

impl Document {
  pub fn add_listener(&mut self, node: NodeId, name: &str, kinds: ListenerKinds) {
    if kinds.is_empty() {
      self.remove_listener(node, name);
      return;
    }
    if !self.contains_node(node) {
      return;
    }
    let table = &mut self.listeners;
    let id = table.intern(name);
    let rows = table.by_target.entry(node).or_default();
    if let Some(row) = rows.iter_mut().find(|row| row.name == id) {
      let old = std::mem::replace(&mut row.kinds, kinds);
      table.count_out(node, id, old);
      table.count_in(node, id, kinds);
      return;
    }
    rows.push(Registration { name: id, kinds });
    table.count_in(node, id, kinds);
    self.live_node_mut(node).set_has_listeners(true);
    self.record_listener(node, id, true);
  }

  pub fn remove_listener(&mut self, node: NodeId, name: &str) {
    let table = &mut self.listeners;
    let Some(id) = table.id(name) else {
      return;
    };
    let Some(rows) = table.by_target.get_mut(&node) else {
      return;
    };
    let Some(index) = rows.iter().position(|row| row.name == id) else {
      return;
    };
    let row = rows.remove(index);
    let emptied = rows.is_empty();
    if emptied {
      table.by_target.remove(&node);
    }
    table.count_out(node, id, row.kinds);
    if emptied && let Some(live) = self.arenas_mut().get_mut(node) {
      live.set_has_listeners(false);
    }
    self.record_listener(node, id, false);
  }

  fn record_listener(&mut self, node: NodeId, id: NameId, listening: bool) {
    let (table, observation) = self.listener_parts();
    if let Some(observation) = observation {
      observation.listener(node, &table.names[id.0 as usize].spelling, listening);
    }
  }

  #[must_use]
  pub fn has_listener(&self, node: NodeId, name: &str) -> bool {
    self.get(node).is_some_and(Node::has_listeners)
      && self
        .listeners
        .id(name)
        .is_some_and(|id| self.listeners.kinds(node, id).is_some())
  }

  #[must_use]
  pub fn hears(&self, name: &str) -> bool {
    self.has_listeners_for(name) || self.observes_event(name)
  }

  #[must_use]
  pub fn has_listeners_for(&self, name: &str) -> bool {
    let table = &self.listeners;
    table.id(name).is_some_and(|id| !table.counts(id).is_zero())
  }

  #[must_use]
  pub fn would_reach_listener(&self, target: NodeId, name: &str, composed: bool) -> bool {
    let table = &self.listeners;
    let Some(id) = table.id(name) else {
      return false;
    };
    let counts = table.counts(id);
    if counts.global > 0 {
      return true;
    }
    if counts.path == 0 || self.get(target).is_none() {
      return false;
    }
    if !composed && counts.capture == 0 {
      return self.has_listener(target, name);
    }
    self
      .event_steps(target, false, composed)
      .steps()
      .iter()
      .any(|step| {
        self.get(step.node).is_some_and(Node::has_listeners)
          && table.runs_at_step(id, step.node, step.capture)
      })
  }

  #[must_use]
  pub fn has_global_listener(&self, name: &str) -> bool {
    let table = &self.listeners;
    table.id(name).is_some_and(|id| table.counts(id).global > 0)
  }

  #[must_use]
  pub fn has_global_listener_on_path(&self, steps: &EventSteps, name: &str) -> bool {
    let table = &self.listeners;
    let Some(rows) = table.id(name).and_then(|id| table.global_rows.get(&id)) else {
      return false;
    };
    rows.iter().any(|&node| {
      let root = self.tree_root(node);
      steps
        .steps()
        .iter()
        .any(|step| step.capture && step.node == root)
    })
  }
}
