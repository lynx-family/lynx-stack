// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Every live DOM node as operations that build the tree from empty: each
//! creation with its text, then attributes and listeners, then the child lists
//! in order and the shadow roots, so every link names nodes that already
//! exist. This is the one page-proportional pass, run once when a host starts
//! to observe.

#[cfg(test)]
use super::mirror::Mirror;
use super::{Op, derived_value, push_created};
use crate::tree::document::Document;
use crate::tree::node::{CLASS, STYLE};

impl Document {
  pub(super) fn build_snapshot(&self) -> Vec<Op> {
    let tree = self.arenas();
    let Some(observation) = tree.observation() else {
      return Vec::new();
    };
    let mut operations = Vec::with_capacity(tree.nodes().len() * 2);
    for (key, node) in tree.nodes() {
      if node.id().arena_key() != key {
        continue;
      }
      push_created(&mut operations, node);
      if node.is_generated_box() {
        continue;
      }
      for attr in &node.attrs {
        if !observation.wants(&attr.local_name) {
          continue;
        }
        let value =
          if attr.value.is_empty() && (attr.local_name == *CLASS || attr.local_name == *STYLE) {
            derived_value(node, &attr.local_name).expect("a listed attribute reads back a value")
          } else {
            attr.value.clone()
          };
        operations.push(Op::SetAttribute {
          node: node.id(),
          name: attr.local_name.clone(),
          value,
        });
      }
    }
    self.listeners.snapshot_into(&mut operations);
    for (key, node) in tree.nodes() {
      if node.id().arena_key() != key || node.is_generated_box() {
        continue;
      }
      for (index, &child) in node.child_ids().iter().enumerate() {
        operations.push(Op::Insert {
          parent: node.id(),
          index: u32::try_from(index).expect("a node has fewer than u32::MAX children"),
          child,
        });
      }
      if let Some(root) = node.shadow_root_id() {
        operations.push(Op::AttachShadow {
          host: node.id(),
          root,
        });
      }
    }
    operations
  }

  #[cfg(test)]
  pub(super) fn fresh_mirror(&self) -> Mirror {
    let mut mirror = Mirror::default();
    mirror.apply(self.build_snapshot());
    mirror
  }
}
