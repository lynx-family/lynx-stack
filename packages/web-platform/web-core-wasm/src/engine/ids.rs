// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The node numbers the UI-op stream names document nodes by.
//!
//! Because wire numbers are handed out densely (`0, 1, 2, ...`), the reverse
//! lookup (`by_wire`) is a flat `Vec<Option<NodeId>>` indexed by `wire`, giving
//! O(1) slice access and half the hash-table memory of two `FxHashMap`s.

use rustc_hash::FxHashMap;
use web_core_engine::link::NodeId;

use crate::ops::NONE;

#[derive(Debug, Default)]
pub(crate) struct WireIds {
  by_node: FxHashMap<NodeId, u32>,
  by_wire: Vec<Option<NodeId>>,
}

impl WireIds {
  #[inline]
  pub(crate) fn get(&self, node: NodeId) -> Option<u32> {
    self.by_node.get(&node).copied()
  }

  pub(crate) fn assign(&mut self, node: NodeId) -> u32 {
    if let Some(&wire) = self.by_node.get(&node) {
      return wire;
    }
    let wire =
      u32::try_from(self.by_wire.len()).expect("the page has used every UI-op node number");
    assert!(wire != NONE, "the page has used every UI-op node number");
    self.by_node.insert(node, wire);
    self.by_wire.push(Some(node));
    wire
  }

  #[inline]
  pub(crate) fn node(&self, wire: u32) -> Option<NodeId> {
    self.by_wire.get(wire as usize).copied().flatten()
  }

  pub(crate) fn release(&mut self, node: NodeId) {
    if let Some(wire) = self.by_node.remove(&node)
      && let Some(slot) = self.by_wire.get_mut(wire as usize)
    {
      *slot = None;
    }
  }
}
