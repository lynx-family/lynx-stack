// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The node numbers the UI-op stream names document nodes by.
//!
//! The document's `NodeId` is 64 bits (an arena key and a generation); the
//! wire carries 32. A document node gets the next number of a counter the
//! first time a flush names it (as a platform node, as an inline element
//! of a text, or as the target of a listener), or when the main thread is asked to
//! observe it, drawn or not (`Engine::number`). It keeps the number until the
//! document frees the node, so a node that loses its box and gains it again is
//! created again under the same number. Numbers are never handed out twice:
//! the document reuses an arena slot under a new generation, which is a new
//! `NodeId` and gets a new number, so a late event from the main thread
//! naming a freed node's number resolves to nothing rather than to its
//! successor. A freed node's number is released at the end of the flush
//! that reports the free, after its `Destroy` and the `DisableEvent` of every
//! name it was listened for, so no op names a number the engine no longer
//! resolves. A page creating more than four billion nodes over its life
//! exhausts the counter, which panics rather than reusing a number.

use rustc_hash::FxHashMap;
use web_core_engine::link::NodeId;

use crate::ops::NONE;

#[derive(Debug, Default)]
pub(crate) struct WireIds {
  by_node: FxHashMap<NodeId, u32>,
  by_wire: FxHashMap<u32, NodeId>,
  next: u32,
}

impl WireIds {
  pub(crate) fn get(&self, node: NodeId) -> Option<u32> {
    self.by_node.get(&node).copied()
  }

  pub(crate) fn assign(&mut self, node: NodeId) -> u32 {
    if let Some(wire) = self.by_node.get(&node) {
      return *wire;
    }
    let wire = self.next;
    assert!(wire != NONE, "the page has used every UI-op node number");
    self.next += 1;
    self.by_node.insert(node, wire);
    self.by_wire.insert(wire, node);
    wire
  }

  pub(crate) fn node(&self, wire: u32) -> Option<NodeId> {
    self.by_wire.get(&wire).copied()
  }

  pub(crate) fn release(&mut self, node: NodeId) {
    if let Some(wire) = self.by_node.remove(&node) {
      self.by_wire.remove(&wire);
    }
  }
}
