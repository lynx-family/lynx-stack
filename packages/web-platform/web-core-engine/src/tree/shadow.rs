// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Shadow roots, slot assignment, and the flat tree.
//!
//! The node tree, the shadow tree and the flat tree coexist as the DOM and
//! CSS Scoping standards define them. Selectors match against the node tree;
//! style inheritance, layout and the visual order read the flat tree
//! and nothing else, which is what makes a shadow tree render at all.
//!
//! Slot assignment is eager: every mutation that can change it resolves the
//! affected tree's assignment in the same call, so no consumer ever has to
//! remember to resolve a pending assignment first. Eager does not mean
//! recomputing the tree: appending and removing a light child, the two
//! mutations a list does per row, update only the slot involved.

use std::sync::LazyLock;

use stylo::LocalName;
use stylo::author_styles::AuthorStyles;
use stylo::stylesheets::DocumentStyleSheet;

use crate::tree::document::{Document, NodeId, NodeSlot};
use crate::tree::node::Node;

static SLOT: LazyLock<LocalName> = LazyLock::new(|| LocalName::from("slot"));
static NAME: LazyLock<LocalName> = LazyLock::new(|| LocalName::from("name"));
static PART: LazyLock<LocalName> = LazyLock::new(|| LocalName::from("part"));
static EXPORT_PARTS: LazyLock<LocalName> = LazyLock::new(|| LocalName::from("exportparts"));

pub(crate) fn is_slot_assignment_attribute(name: &str) -> bool {
  matches!(name, "slot" | "name")
}

pub const PLACEHOLDER_PSEUDO_ID: &str = "-webkit-input-placeholder";

#[must_use]
pub(crate) fn is_pseudo_attribute(name: &str) -> bool {
  name == "pseudo"
}

pub(crate) struct ShadowRootData {
  pub(crate) host: NodeSlot,
  pub(crate) styles: AuthorStyles<DocumentStyleSheet>,
  slots: Option<Vec<NodeId>>,
  pub(crate) state_dependencies: stylo_dom::ElementState,
}

impl ShadowRootData {
  fn new(host: NodeSlot) -> Self {
    Self {
      host,
      styles: AuthorStyles::new(),
      slots: None,
      state_dependencies: stylo_dom::ElementState::empty(),
    }
  }
}

#[derive(Default)]
pub(crate) struct ShadowLinks {
  pub(crate) shadow_root: Option<NodeSlot>,
  pub(crate) assigned_slot: Option<NodeSlot>,
  pub(crate) assigned_nodes: Vec<NodeSlot>,
}

impl Node {
  #[must_use]
  pub(crate) fn is_slot(&self) -> bool {
    self.local_name.as_ref().is_some_and(|name| *name == *SLOT)
  }

  #[must_use]
  pub fn flat_children(&self) -> &[NodeId] {
    let Some(links) = self.shadow.as_deref() else {
      return &self.children;
    };
    if let Some(root) = links.shadow_root {
      return &self.arenas().at(root).children;
    }
    if links.assigned_nodes.is_empty() {
      &self.children
    } else {
      &links.assigned_nodes
    }
  }

  pub(crate) fn flat_parent_slot(&self) -> Option<NodeSlot> {
    if let Some(links) = self.shadow.as_deref()
      && let Some(slot) = links.assigned_slot
    {
      return Some(slot);
    }
    if let Some(host) = self.shadow_host_slot() {
      return Some(host);
    }
    let parent_slot = self.parent?;
    let parent = self.arenas().at(parent_slot);
    if let Some(host) = parent.shadow_host_slot() {
      return Some(host);
    }
    if parent.shadow_root_slot().is_some() {
      return None;
    }
    Some(parent_slot)
  }

  #[must_use]
  pub fn flat_parent_id(&self) -> Option<NodeId> {
    self.flat_parent_slot()
  }

  #[must_use]
  pub(crate) fn flat_parent(&self) -> Option<&Node> {
    self.flat_parent_slot().map(|slot| self.arenas().at(slot))
  }

  #[must_use]
  pub(crate) fn shadow_root_slot(&self) -> Option<NodeSlot> {
    self.shadow.as_deref()?.shadow_root
  }

  #[must_use]
  pub(crate) fn shadow_root_id(&self) -> Option<NodeId> {
    self.shadow_root_slot()
  }

  #[must_use]
  pub(crate) fn assigned_slot_slot(&self) -> Option<NodeSlot> {
    self.shadow.as_deref()?.assigned_slot
  }

  #[must_use]
  pub(crate) fn assigned_slot_id(&self) -> Option<NodeId> {
    self.assigned_slot_slot()
  }

  #[must_use]
  pub(crate) fn assigned_node_slots(&self) -> &[NodeSlot] {
    self
      .shadow
      .as_deref()
      .map_or(&[][..], |links| &links.assigned_nodes)
  }

  #[must_use]
  pub(crate) fn assigned_node_ids(&self) -> &[NodeId] {
    self.assigned_node_slots()
  }

  #[must_use]
  pub(crate) fn containing_shadow_root(&self) -> Option<&Node> {
    let tree = self.arenas();
    let mut current = self.parent;
    while let Some(slot) = current {
      let node = tree.at(slot);
      if node.is_shadow_root() {
        return Some(node);
      }
      current = node.parent;
    }
    None
  }

  #[must_use]
  pub(crate) fn scoped_name_tree(&self, scope: stylo::rule_tree::CascadeLevel) -> Option<NodeId> {
    use stylo::rule_tree::ShadowCascadeOrder;
    let tree = self.arenas();
    let own = self.containing_shadow_root().map(Node::id);
    let order = scope.shadow_order();
    let same = ShadowCascadeOrder::for_same_tree();
    if !scope.is_tree() || order == same {
      return own;
    }
    if order < same {
      let mut step = ShadowCascadeOrder::for_outermost_shadow_tree();
      let mut slot = self.assigned_slot_slot().map(|slot| tree.at(slot));
      while let Some(current) = slot {
        if step == order {
          return current.containing_shadow_root().map(Node::id);
        }
        step.dec();
        slot = current.assigned_slot_slot().map(|slot| tree.at(slot));
      }
      return self.shadow_root_id();
    }
    let mut root = own?;
    let mut step = ShadowCascadeOrder::for_innermost_containing_tree();
    loop {
      let host = tree.get(root)?.shadow_host_id()?;
      root = tree.get(host)?.containing_shadow_root()?.id();
      let has_part_rules = tree
        .get(root)
        .and_then(Node::shadow_data)
        .is_some_and(|shadow| shadow.styles.data.part_rules(&[]).is_some());
      if has_part_rules {
        if step >= order {
          return Some(root);
        }
        step.inc();
      }
    }
  }

  #[must_use]
  pub(crate) fn has_part_attr(&self) -> bool {
    self.plain_attr(&PART).is_some()
  }

  #[must_use]
  pub(crate) fn is_part(&self, name: &str) -> bool {
    self.part_names().any(|part| part == name)
  }

  pub(crate) fn part_names(&self) -> impl Iterator<Item = &str> {
    self
      .plain_attr(&PART)
      .unwrap_or_default()
      .split_whitespace()
  }

  fn exported_parts(&self) -> impl Iterator<Item = (&str, &str)> {
    self
      .plain_attr(&EXPORT_PARTS)
      .unwrap_or_default()
      .split(',')
      .filter_map(|mapping| {
        let (inner, exported) = mapping.split_once(':').map_or_else(
          || {
            let inner = mapping.trim();
            (inner, inner)
          },
          |(inner, exported)| (inner.trim(), exported.trim()),
        );
        (!inner.is_empty() && !exported.is_empty()).then_some((inner, exported))
      })
  }

  pub(crate) fn each_exported_part(&self, inner: &str, mut callback: impl FnMut(&str)) {
    for (name, exported) in self.exported_parts() {
      if name == inner {
        callback(exported);
      }
    }
  }

  #[must_use]
  pub(crate) fn exports_any_part(&self) -> bool {
    self.plain_attr(&EXPORT_PARTS).is_some()
  }

  #[must_use]
  pub(crate) fn imported_part(&self, outer: &str) -> Option<&str> {
    self
      .exported_parts()
      .find_map(|(inner, exported)| (exported == outer).then_some(inner))
  }

  pub(crate) fn links_mut(&mut self) -> &mut ShadowLinks {
    self.shadow.get_or_insert_default()
  }

  pub(crate) fn clear_assigned_slot(&mut self) {
    if let Some(links) = self.shadow.as_deref_mut() {
      links.assigned_slot = None;
    }
  }
}

impl Document {
  pub fn attach_shadow(&mut self, host: NodeId) -> NodeId {
    assert!(
      self.get(host).is_some_and(Node::is_element),
      "Document::attach_shadow: host must be a live element"
    );
    assert!(
      self.get(host).and_then(Node::shadow_root_id).is_none(),
      "Document::attach_shadow: the host already hosts a shadow root"
    );
    let host_slot = self.live_slot(host);
    let root = self
      .allocate_node(|owner, id| Node::new_shadow_root(owner, id, ShadowRootData::new(host_slot)));
    let root_slot = self.live_slot(root);
    self.live_node_mut(root).parent = Some(host_slot);
    self.live_node_mut(host).links_mut().shadow_root = Some(root_slot);
    if let Some(observation) = self.arenas_mut().observation_mut() {
      observation.attached_shadow(host, root);
    }
    self.note_shadow_root_added();
    self.assign_slots(root);
    self.mark_subtree_dirty(host);
    self.note_loose_text_change(host);
    self.invalidate_layout(host);
    self.invalidate_hoisted_under(host);
    root
  }

  #[must_use]
  pub fn shadow_root(&self, host: NodeId) -> Option<NodeId> {
    self.get(host)?.shadow_root_id()
  }

  #[must_use]
  pub fn shadow_host(&self, shadow_root: NodeId) -> Option<NodeId> {
    self.get(shadow_root)?.shadow_host_id()
  }

  #[must_use]
  pub(crate) fn assigned_slot(&self, node: NodeId) -> Option<NodeId> {
    self.get(node)?.assigned_slot_id()
  }

  #[must_use]
  pub fn assigned_nodes(&self, slot: NodeId) -> &[NodeId] {
    self.get(slot).map_or(&[][..], Node::assigned_node_ids)
  }

  #[must_use]
  pub fn shadow_root_of(&self, node: NodeId) -> Option<NodeId> {
    if self.get(node)?.is_shadow_root() {
      return Some(node);
    }
    self.containing_shadow_root(node)
  }

  #[must_use]
  pub(crate) fn containing_shadow_root(&self, node: NodeId) -> Option<NodeId> {
    let mut current = self.get(node)?.parent_id();
    while let Some(id) = current {
      let candidate = self.get(id)?;
      if candidate.is_shadow_root() {
        return Some(id);
      }
      current = candidate.parent_id();
    }
    None
  }

  pub(crate) fn note_slot_assignment_inserted(
    &mut self,
    parent: NodeId,
    child: NodeId,
    appended: bool,
  ) {
    if !self.has_shadow_roots() {
      return;
    }
    if let Some(root) = self.get(parent).and_then(Node::shadow_root_id) {
      if appended {
        self.assign_appended_slottable(root, child);
      } else {
        self.assign_slots(root);
      }
    }
    self.signal_fallback_change(parent);
    self.note_slot_set_change(parent, child);
  }

  fn signal_fallback_change(&mut self, parent: NodeId) {
    let shows_fallback = self
      .get(parent)
      .is_some_and(|node| node.is_slot() && node.assigned_node_ids().is_empty());
    if shows_fallback && self.containing_shadow_root(parent).is_some() {
      self.signal_slot_change(parent);
    }
  }

  pub(crate) fn note_slot_assignment_removed(&mut self, parent: NodeId, child: NodeId) {
    if !self.has_shadow_roots() {
      return;
    }
    if self.get(parent).and_then(Node::shadow_root_id).is_some() {
      self.unassign_slottable(child);
    }
    self.signal_fallback_change(parent);
    let Some(root) = self.shadow_root_of(parent) else {
      return;
    };
    let departed = self.slots_in_subtree(child);
    if departed.is_empty() {
      return;
    }
    for slot in departed {
      let assigned: Vec<NodeId> = self.live(slot).assigned_node_ids().to_vec();
      if !assigned.is_empty() {
        self.signal_slot_change(slot);
      }
      for node in assigned {
        self.live_node_mut(node).clear_assigned_slot();
      }
      self.live_node_mut(slot).links_mut().assigned_nodes.clear();
      self.note_loose_text_change(slot);
      self.mark_subtree_dirty(slot);
    }
    self.invalidate_slot_cache(root);
    self.assign_slots(root);
  }

  fn slots_in_subtree(&self, root: NodeId) -> Vec<NodeId> {
    let Some(root_slot) = self.slot(root) else {
      return Vec::new();
    };
    let mut found = Vec::new();
    let mut stack = vec![root_slot];
    while let Some(current) = stack.pop() {
      let node = self.arenas().at(current);
      if node.is_slot() {
        found.push(node.id());
      }
      stack.extend_from_slice(node.child_slots());
    }
    found
  }

  fn note_slot_set_change(&mut self, parent: NodeId, child: NodeId) {
    let Some(root) = self.shadow_root_of(parent) else {
      return;
    };
    if !self.subtree_contains_slot(child) {
      return;
    }
    self.invalidate_slot_cache(root);
    self.assign_slots(root);
  }

  fn subtree_contains_slot(&self, id: NodeId) -> bool {
    let Some(root) = self.slot(id) else {
      return false;
    };
    let mut stack = vec![root];
    while let Some(current) = stack.pop() {
      let node = self.arenas().at(current);
      if node.is_slot() {
        return true;
      }
      stack.extend_from_slice(node.child_slots());
    }
    false
  }

  fn assign_appended_slottable(&mut self, shadow_root: NodeId, child: NodeId) {
    let is_slottable = self
      .get(child)
      .is_some_and(|node| node.is_element() || node.is_text_node());
    if !is_slottable {
      return;
    }
    self.ensure_slot_cache(shadow_root);
    let Some(slot) = self.matching_slot(shadow_root, child) else {
      return;
    };
    let slot_slot = self.live_slot(slot);
    let child_slot = self.live_slot(child);
    self
      .live_node_mut(slot)
      .links_mut()
      .assigned_nodes
      .push(child_slot);
    self.live_node_mut(child).links_mut().assigned_slot = Some(slot_slot);
    self.mark_ancestors_dirty_descendants(child);
    self.note_loose_text_change(slot);
    self.signal_slot_change(slot);
  }

  fn unassign_slottable(&mut self, child: NodeId) {
    let Some(slot) = self.get(child).and_then(Node::assigned_slot_id) else {
      return;
    };
    self.mark_ancestors_dirty_descendants(child);
    let child_slot = self.live_slot(child);
    if let Some(links) = self.live_node_mut(slot).shadow.as_deref_mut()
      && let Some(index) = links
        .assigned_nodes
        .iter()
        .position(|&assigned| assigned == child_slot)
    {
      links.assigned_nodes.remove(index);
    }
    self.live_node_mut(child).clear_assigned_slot();
    self.note_loose_text_change(slot);
    self.signal_slot_change(slot);
  }

  fn matching_slot(&self, shadow_root: NodeId, child: NodeId) -> Option<NodeId> {
    let wanted = self.get(child)?.plain_attr(&SLOT).unwrap_or_default();
    let slots = self.get(shadow_root)?.shadow_data()?.slots.as_ref()?;
    slots.iter().copied().find(|&slot| {
      self
        .get(slot)
        .is_some_and(|slot| slot.plain_attr(&NAME).unwrap_or_default() == wanted)
    })
  }

  fn collect_slots(&self, shadow_root: NodeId) -> Vec<NodeId> {
    let mut slots = Vec::new();
    let mut stack: Vec<NodeSlot> = self
      .live(shadow_root)
      .child_slots()
      .iter()
      .rev()
      .copied()
      .collect();
    while let Some(slot) = stack.pop() {
      let node = self.arenas().at(slot);
      if node.is_slot() {
        slots.push(node.id());
      }
      stack.extend(node.child_slots().iter().rev().copied());
    }
    slots
  }

  fn ensure_slot_cache(&mut self, shadow_root: NodeId) {
    let cached = self
      .get(shadow_root)
      .and_then(Node::shadow_data)
      .is_some_and(|shadow| shadow.slots.is_some());
    if cached {
      debug_assert_eq!(
        self
          .get(shadow_root)
          .and_then(Node::shadow_data)
          .and_then(|shadow| shadow.slots.as_deref()),
        Some(self.collect_slots(shadow_root).as_slice()),
        "the cached slot list diverged from the shadow tree — a mutation that changed \
                 the slot set did not invalidate it"
      );
      return;
    }
    let slots = self.collect_slots(shadow_root);
    self.install_slot_cache(shadow_root, Some(slots));
  }

  fn invalidate_slot_cache(&mut self, shadow_root: NodeId) {
    self.install_slot_cache(shadow_root, None);
  }

  fn install_slot_cache(&mut self, shadow_root: NodeId, slots: Option<Vec<NodeId>>) {
    if let Some(shadow) = self.live_node_mut(shadow_root).shadow_data_mut() {
      shadow.slots = slots;
    }
  }

  pub(crate) fn note_slot_assignment_attribute(&mut self, node: NodeId) {
    if !self.has_shadow_roots() {
      return;
    }
    if let Some(root) = self
      .get(node)
      .and_then(Node::parent_id)
      .and_then(|parent| self.get(parent))
      .and_then(Node::shadow_root_id)
    {
      self.assign_slots(root);
    }
    if let Some(root) = self.containing_shadow_root(node) {
      self.assign_slots(root);
    }
  }

  pub(crate) fn assign_slots(&mut self, shadow_root: NodeId) {
    let Some(host) = self.get(shadow_root).and_then(Node::shadow_host_id) else {
      return;
    };

    self.ensure_slot_cache(shadow_root);
    let mut slots: Vec<(NodeId, String, Vec<NodeId>)> = self
      .get(shadow_root)
      .and_then(Node::shadow_data)
      .and_then(|shadow| shadow.slots.as_deref())
      .unwrap_or_default()
      .iter()
      .map(|&slot| {
        let name = self
          .live(slot)
          .plain_attr(&NAME)
          .unwrap_or_default()
          .to_owned();
        (slot, name, Vec::new())
      })
      .collect();

    let light: Vec<NodeId> = self.live(host).child_ids().to_vec();
    let mut assignments: Vec<(NodeId, Option<NodeId>)> = Vec::with_capacity(light.len());
    for child in light {
      let node = self.live(child);
      if !(node.is_element() || node.is_text_node()) {
        continue;
      }
      let wanted = node.plain_attr(&SLOT).unwrap_or_default();
      let matched = slots.iter_mut().find(|(_, name, _)| name == wanted);
      match matched {
        Some((slot, _, nodes)) => {
          let slot = *slot;
          nodes.push(child);
          assignments.push((child, Some(slot)));
        }
        None => assignments.push((child, None)),
      }
    }

    let mut changed = false;
    for (child, slot) in assignments {
      let slot = slot.map(|id| self.live_slot(id));
      let node = self.live_node_mut(child);
      if node.assigned_slot_slot() != slot {
        node.links_mut().assigned_slot = slot;
        changed = true;
      }
    }
    for (slot, _, nodes) in slots {
      let nodes: Vec<NodeSlot> = nodes.iter().map(|&id| self.live_slot(id)).collect();
      let node = self.live_node_mut(slot);
      if node.assigned_node_slots() != nodes.as_slice() {
        node.links_mut().assigned_nodes = nodes;
        changed = true;
        self.note_loose_text_change(slot);
        self.signal_slot_change(slot);
      }
    }

    if changed {
      self.mark_subtree_dirty(host);
      self.invalidate_layout(host);
      self.invalidate_hoisted_under(host);
    }
  }
}
