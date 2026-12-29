// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Matching-relevant mutation, with its style invalidation baked in.
//!
//! A state change restyles only when some rule that applies to the element
//! selects on that state, and whether any style data selects on a state is
//! answered without walking elements. The pointer states are set by chain to
//! the target and its flat-tree ancestors (Selectors 4 §9.1 and §9.2: an
//! element matches when a flat-tree descendant of it does). The previous
//! chain is recorded and cleared where it was set, so a node reparented since
//! is cleared correctly and a freed one is skipped. A document has one chain
//! per state: the last call wins, whichever pointer made it.

use std::borrow::Cow;
use std::sync::LazyLock;

use selectors::matching::ElementSelectorFlags;
use smallvec::SmallVec;
use stylo::LocalName;
use stylo::attr::{AttrIdentifier, AttrValue};
use stylo::computed_value_flags::ComputedValueFlags;
use stylo::context::QuirksMode;
use stylo::dom::OpaqueNode;
use stylo::invalidation::element::restyle_hints::RestyleHint;
use stylo::properties::PropertyDeclarationBlock;
use stylo::properties::declaration_block::parse_style_attribute;
use stylo::selector_parser::Snapshot;
use stylo::servo_arc::Arc;
use stylo::shared_lock::Locked;
use stylo::stylesheets::CssRuleType;
use stylo::stylist::CascadeData;
use stylo_atoms::Atom;

use crate::style::engine::PropertyUpdate;
use crate::tree::document::{DOCUMENT_NODE_ID, Document, NodeId};
use crate::tree::node::{AttrText, CLASS, Node, STYLE};
use crate::tree::popover::is_popover_attribute;
use crate::tree::shadow::{
  PLACEHOLDER_PSEUDO_ID, is_pseudo_attribute, is_slot_assignment_attribute,
};

const STRUCTURE_SENSITIVE: ElementSelectorFlags = ElementSelectorFlags::HAS_SLOW_SELECTOR
  .union(ElementSelectorFlags::HAS_SLOW_SELECTOR_LATER_SIBLINGS)
  .union(ElementSelectorFlags::HAS_EDGE_CHILD_SELECTOR)
  .union(ElementSelectorFlags::HAS_EMPTY_SELECTOR)
  .union(ElementSelectorFlags::MAY_HAVE_TREE_COUNTING_FUNCTION);

static ID: LazyLock<LocalName> = LazyLock::new(|| LocalName::from("id"));
static LANG: LazyLock<LocalName> = LazyLock::new(|| LocalName::from("lang"));
static PART: LazyLock<LocalName> = LazyLock::new(|| LocalName::from("part"));
static EXPORTPARTS: LazyLock<LocalName> = LazyLock::new(|| LocalName::from("exportparts"));

impl Document {
  pub(crate) fn mark_subtree_dirty(&mut self, id: NodeId) {
    let node = self.live_element(id);
    if !node.flat_children().is_empty() {
      node.set_dirty_descendants_bit(true);
    }
    self.add_restyle_hint(id, RestyleHint::restyle_subtree());
    self.mark_ancestors_dirty_descendants(id);
  }

  pub(crate) fn mark_subtree_recascade(&mut self, id: NodeId) {
    let node = self.live_element(id);
    if !node.flat_children().is_empty() {
      node.set_dirty_descendants_bit(true);
    }
    self.add_restyle_hint(
      id,
      RestyleHint::RESTYLE_SELF | RestyleHint::RECASCADE_DESCENDANTS,
    );
    self.mark_ancestors_dirty_descendants(id);
  }

  pub(crate) fn mark_container_units_users(&mut self, container: NodeId) -> bool {
    let mut users = Vec::new();
    {
      let tree = self.arenas();
      let mut stack: Vec<NodeId> = tree
        .get(container)
        .map(|node| node.flat_children().to_vec())
        .unwrap_or_default();
      while let Some(id) = stack.pop() {
        let Some(node) = tree.get(id) else { continue };
        stack.extend_from_slice(node.flat_children());
        if reads_container_units(node) {
          users.push(id);
        }
      }
    }
    if users.is_empty() {
      return false;
    }
    for id in users {
      self.add_restyle_hint(id, RestyleHint::RECASCADE_SELF);
      self.mark_dirty_descendants_below(id, container);
    }
    self.mark_ancestors_dirty_descendants(container);
    true
  }

  fn mark_dirty_descendants_below(&mut self, id: NodeId, container: NodeId) {
    let tree = self.arenas();
    let mut next = tree.get(id).and_then(Node::flat_parent_id);
    while let Some(pid) = next {
      let Some(node) = tree.get(pid) else { break };
      if node.has_dirty_descendants() {
        break;
      }
      node.set_dirty_descendants_bit(true);
      if pid == container {
        break;
      }
      next = node.flat_parent_id();
    }
  }

  pub(crate) fn live(&self, id: NodeId) -> &Node {
    self
      .get(id)
      .expect("stale NodeId passed to a Document method")
  }

  pub(crate) fn live_element(&self, id: NodeId) -> &Node {
    let node = self.live(id);
    assert!(
      node.is_element(),
      "element-only Document method called with a non-element node"
    );
    node
  }

  fn add_restyle_hint(&mut self, id: NodeId, hint: RestyleHint) {
    insert_restyle_hint(self.live_node_mut(id), hint);
  }

  pub(crate) fn mark_ancestors_dirty_descendants(&mut self, id: NodeId) {
    let tree = self.arenas();
    let mut next = tree.get(id).and_then(Node::flat_parent_id);
    while let Some(pid) = next {
      if pid == DOCUMENT_NODE_ID {
        break;
      }
      let parent = tree.get(pid).expect("internal tree links always resolve");
      if parent.has_dirty_descendants() {
        break;
      }
      parent.set_dirty_descendants_bit(true);
      next = parent.flat_parent_id();
    }
  }

  pub(crate) fn note_moved_subtree(&mut self, id: NodeId) {
    self.add_restyle_hint(id, RestyleHint::restyle_subtree());
  }

  pub(crate) fn note_child_list_change(&mut self, parent: NodeId, index: usize) {
    let flags = self.live(parent).selector_flags();
    if flags.intersects(STRUCTURE_SENSITIVE) {
      if flags.intersects(ElementSelectorFlags::HAS_EMPTY_SELECTOR) {
        self.note_emptiness_change(parent);
      }
      let restyle_from = if flags.intersects(ElementSelectorFlags::HAS_SLOW_SELECTOR) {
        Some(0)
      } else if flags.intersects(ElementSelectorFlags::HAS_SLOW_SELECTOR_LATER_SIBLINGS) {
        Some(index)
      } else {
        None
      };
      if let Some(from) = restyle_from {
        let parent_node = self.live(parent);
        let flat_children_are_dom_children = !self.has_shadow_roots()
          || (parent_node.shadow_root_id().is_none() && !parent_node.is_slot());
        let ancestor_hint_carries =
          from == 0 && flat_children_are_dom_children && parent_node.has_style_data();
        if ancestor_hint_carries {
          self.add_restyle_hint(parent, RestyleHint::RESTYLE_DESCENDANTS);
        } else {
          let mut position = from;
          while let Some(&child) = self.live(parent).child_ids().get(position) {
            if self.live(child).is_element() {
              self.add_restyle_hint(child, RestyleHint::restyle_subtree());
            }
            position += 1;
          }
        }
      } else if flags.intersects(ElementSelectorFlags::MAY_HAVE_TREE_COUNTING_FUNCTION) {
        let mut position = 0;
        while let Some(&child) = self.live(parent).child_ids().get(position) {
          if self.live(child).is_element() {
            self.add_restyle_hint(child, RestyleHint::RECASCADE_SELF);
          }
          position += 1;
        }
      }
      if flags.intersects(ElementSelectorFlags::HAS_EDGE_CHILD_SELECTOR) {
        for child in self.edge_element_children(parent).into_iter().flatten() {
          self.add_restyle_hint(child, RestyleHint::restyle_subtree());
        }
      }
    }
    {
      let node = self.live(parent);
      if !node.flat_children().is_empty() {
        node.set_dirty_descendants_bit(true);
      }
    }
    self.mark_ancestors_dirty_descendants(parent);
  }

  fn edge_element_children(&self, parent: NodeId) -> [Option<NodeId>; 4] {
    let children = self.live(parent).child_ids();
    let mut forward = children
      .iter()
      .filter(|&&child| self.live(child).is_element());
    let mut backward = children
      .iter()
      .rev()
      .filter(|&&child| self.live(child).is_element());
    [
      forward.next().copied(),
      forward.next().copied(),
      backward.next().copied(),
      backward.next().copied(),
    ]
  }

  fn note_emptiness_change(&mut self, id: NodeId) {
    self.add_restyle_hint(id, RestyleHint::restyle_subtree());
    let Some(after) = self.sibling_position(id).map(|position| position + 1) else {
      return;
    };
    let mut position = after;
    while let Some(sibling) = self.sibling_at(id, position) {
      self.add_restyle_hint(sibling, RestyleHint::restyle_subtree());
      position += 1;
    }
  }

  fn sibling_position(&self, id: NodeId) -> Option<usize> {
    let tree = self.arenas();
    let node = tree.get(id)?;
    let parent = tree.at(node.parent_slot()?);
    let index = node.index_in(parent);
    (parent.child_slots().get(index) == Some(&id)).then_some(index)
  }

  fn sibling_at(&self, id: NodeId, position: usize) -> Option<NodeId> {
    let tree = self.arenas();
    let parent = tree.get(id)?.parent_slot()?;
    tree
      .at(parent)
      .child_slots()
      .get(position)
      .map(|&slot| tree.at(slot).id())
  }
}

impl Document {
  pub fn set_classes(&mut self, id: NodeId, classes: &str) {
    let base = self.begin_reactions();
    self.enqueue_attribute_changed(id, &CLASS, Some(classes));
    self.note_class_attribute_change(id);
    let node = self.live_node_mut(id);
    node.classes = classes.split_whitespace().map(Atom::from).collect();
    let canonical = classes
      .split(' ')
      .eq(node.classes.iter().map(AsRef::<str>::as_ref));
    let text = if canonical {
      AttrText::Interned(Atom::default())
    } else {
      AttrText::from_str(classes)
    };
    self.store_attribute(id, CLASS.clone(), text);
    self.drain_reactions(base);
  }

  pub fn set_id_attribute(&mut self, id: NodeId, value: Option<&str>) {
    let base = self.begin_reactions();
    if value.is_some() || self.live(id).plain_attr(&ID).is_some() {
      self.enqueue_attribute_changed(id, &ID, value);
    }
    self.note_id_attribute_change(id);
    let atom = value.map(Atom::from);
    let node = match atom.clone() {
      Some(stored) => self.store_attribute(id, ID.clone(), AttrText::Interned(stored)),
      None => self.unset_attribute(id, &ID),
    };
    node.id_attribute = atom;
    self.drain_reactions(base);
  }

  pub fn set_attribute(&mut self, id: NodeId, name: &str, value: &str) {
    match name {
      "id" => return self.set_id_attribute(id, Some(value)),
      "class" => return self.set_classes(id, value),
      "style" => return self.write_style_attribute(id, value),
      _ => {}
    }
    let slot_assignment = is_slot_assignment_attribute(name);
    let popover = is_popover_attribute(name).then(|| self.popover_state(id));
    let editing = crate::editing::is_contenteditable_attribute(name);
    let pseudo = is_pseudo_attribute(name).then_some(value == PLACEHOLDER_PSEUDO_ID);
    if editing {
      self.note_contenteditable_change(id, Some(value));
    }
    let name = LocalName::from(name);
    let base = self.begin_reactions();
    self.enqueue_attribute_changed(id, &name, Some(value));
    self.note_attribute_change(id, &name);
    let value = AttrText::from_str(value);
    self.store_attribute(id, name, value);
    if let Some(on) = pseudo {
      self.note_pseudo_attribute(id, on);
    }
    if slot_assignment {
      self.note_slot_assignment_attribute(id);
    }
    if let Some(old) = popover {
      self.note_popover_attribute_change(id, old);
    }
    if editing {
      self.fix_up_selection();
    }
    self.drain_reactions(base);
  }

  pub fn remove_attribute(&mut self, id: NodeId, name: &str) {
    if !self
      .live_element(id)
      .attribute_names()
      .any(|candidate| candidate == name)
    {
      return;
    }
    match name {
      "id" => return self.set_id_attribute(id, None),
      "class" => {
        let base = self.begin_reactions();
        self.enqueue_attribute_changed(id, &CLASS, None);
        self.note_class_attribute_change(id);
        self.unset_attribute(id, &CLASS).classes.clear();
        self.drain_reactions(base);
        return;
      }
      "style" => {
        let base = self.begin_reactions();
        self.enqueue_attribute_changed(id, &STYLE, None);
        self.note_attribute_change(id, &STYLE);
        self.apply_inline_style_block(id, None, None);
        self.drain_reactions(base);
        return;
      }
      _ => {}
    }
    let slot_assignment = is_slot_assignment_attribute(name);
    let popover = is_popover_attribute(name).then(|| self.popover_state(id));
    let editing = crate::editing::is_contenteditable_attribute(name);
    let pseudo = is_pseudo_attribute(name);
    if editing {
      self.note_contenteditable_change(id, None);
    }
    let name = LocalName::from(name);
    let base = self.begin_reactions();
    self.enqueue_attribute_changed(id, &name, None);
    self.note_attribute_change(id, &name);
    self.unset_attribute(id, &name);
    if pseudo {
      self.note_pseudo_attribute(id, false);
    }
    if slot_assignment {
      self.note_slot_assignment_attribute(id);
    }
    if let Some(old) = popover {
      self.note_popover_attribute_change(id, old);
    }
    if editing {
      self.fix_up_selection();
    }
    self.drain_reactions(base);
  }

  #[expect(
    clippy::inline_always,
    reason = "the unobserved store keeps only the observation test"
  )]
  #[inline(always)]
  pub(crate) fn store_attribute(
    &mut self,
    id: NodeId,
    name: LocalName,
    value: AttrText,
  ) -> &mut Node {
    if let Some(observation) = self.arenas_mut().observation_mut() {
      observation.attribute(id, &name, Some(&value));
    }
    let node = self.live_node_mut(id);
    node.set_attr_local_name(name, value);
    node
  }

  #[expect(
    clippy::inline_always,
    reason = "the unobserved removal keeps only the observation test"
  )]
  #[inline(always)]
  pub(crate) fn unset_attribute(&mut self, id: NodeId, name: &LocalName) -> &mut Node {
    if let Some(observation) = self.arenas_mut().observation_mut() {
      observation.attribute(id, name, None);
    }
    let node = self.live_node_mut(id);
    node.remove_attr_local_name(name);
    node
  }

  fn note_pseudo_attribute(&mut self, id: NodeId, on: bool) {
    if self.live_node_mut(id).set_placeholder_pseudo(on) != on {
      self.mark_subtree_dirty(id);
    }
  }

  pub(crate) fn add_element_state(&mut self, id: NodeId, flags: stylo_dom::ElementState) {
    assert_settable_element_state(flags);
    self.update_element_state(id, flags, true);
  }

  pub(crate) fn remove_element_state(&mut self, id: NodeId, flags: stylo_dom::ElementState) {
    assert_settable_element_state(flags);
    self.update_element_state(id, flags, false);
  }

  pub(crate) fn update_element_state(
    &mut self,
    id: NodeId,
    flags: stylo_dom::ElementState,
    enabled: bool,
  ) {
    self.live_element(id);
    if self.any_rule_depends_on_state(id, flags) {
      self.ensure_snapshot(id);
      self.mark_ancestors_dirty_descendants(id);
    }
    self.live_node_mut(id).element_state.set(flags, enabled);
  }

  pub fn set_active_target(&mut self, target: Option<NodeId>) {
    self.set_state_target(stylo_dom::ElementState::ACTIVE, target);
  }

  pub fn set_hover_target(&mut self, target: Option<NodeId>) {
    self.set_state_target(stylo_dom::ElementState::HOVER, target);
  }

  #[must_use]
  pub fn depends_on_element_state(&self, state: stylo_dom::ElementState) -> bool {
    self
      .style_engine()
      .stylist()
      .iter_origins()
      .any(|(data, _)| data.has_state_dependency(state))
      || self.shadow_state_dependents.intersects(state)
  }

  fn set_state_target(&mut self, state: stylo_dom::ElementState, target: Option<NodeId>) {
    let mut chain = Vec::new();
    let mut current = target.filter(|&node| self.contains_node(node));
    while let Some(id) = current {
      let node = self.live(id);
      if node.is_element() {
        chain.push(id);
      }
      current = node.flat_parent_id();
    }
    let previous = std::mem::take(self.pointer_states.chain_mut(state));
    for &id in &previous {
      if !chain.contains(&id)
        && self
          .get(id)
          .is_some_and(|node| node.is_element() && node.element_state().contains(state))
      {
        self.update_element_state(id, state, false);
      }
    }
    for &id in &chain {
      if !self.live(id).element_state().contains(state) {
        self.update_element_state(id, state, true);
      }
    }
    *self.pointer_states.chain_mut(state) = chain;
  }

  pub(crate) fn note_shadow_state_dependencies(&mut self, shadow_root: NodeId) {
    let (previous, current) = {
      let Some(shadow) = self.live_node_mut(shadow_root).shadow_data_mut() else {
        return;
      };
      let current = state_dependencies_of(&shadow.styles.data);
      (
        std::mem::replace(&mut shadow.state_dependencies, current),
        current,
      )
    };
    self.shadow_state_dependents.change(previous, current);
  }

  pub(crate) fn forget_shadow_state_dependencies(&mut self, previous: stylo_dom::ElementState) {
    self
      .shadow_state_dependents
      .change(previous, stylo_dom::ElementState::empty());
  }

  fn set_element_text_content(&mut self, id: NodeId, text: Option<Box<str>>) {
    let node = self.live(id);
    let is_text_node = node.is_text_node();
    let affected_element = if is_text_node {
      node.parent_id()
    } else {
      Some(id)
    };
    let (was_empty, watches_empty) = affected_element.map_or((false, false), |element| {
      let element = self.live_element(element);
      (
        element.is_empty_element(),
        element
          .selector_flags()
          .intersects(ElementSelectorFlags::HAS_EMPTY_SELECTOR),
      )
    });
    let text = if is_text_node {
      Some(text.unwrap_or_default())
    } else {
      text
    };
    self.live_node_mut(id).set_literal_text(text);
    if self.arenas().is_observed() {
      self.record_text(id);
    }
    if let Some(element) = affected_element
      && watches_empty
      && was_empty != self.live_element(element).is_empty_element()
    {
      self.note_emptiness_change(element);
      self.mark_ancestors_dirty_descendants(element);
    }
    self.invalidate_text_artifact(id);
    self.invalidate_layout(id);
    if is_text_node {
      self.note_text_data_change(id);
    }
  }

  pub fn set_text_node_data(&mut self, id: NodeId, text: impl Into<Box<str>>) {
    assert!(
      self.live(id).is_text_node(),
      "Document::set_text_node_data called with an element node"
    );
    self.set_element_text_content(id, Some(text.into()));
  }

  fn write_style_attribute(&mut self, id: NodeId, css: &str) {
    let base = self.begin_reactions();
    self.enqueue_attribute_changed(id, &STYLE, Some(css));
    let block = if css.is_empty() {
      None
    } else {
      let document = self.root_node();
      let parsed = parse_style_attribute(
        css,
        document.document_url_data(),
        None,
        QuirksMode::NoQuirks,
        CssRuleType::Style,
      );
      Some(Arc::new(self.style_engine().shared_lock().wrap(parsed)))
    };
    self.note_attribute_change(id, &STYLE);
    let stored_css = if css.is_empty() {
      AttrText::Interned(Atom::default())
    } else {
      AttrText::Owned(css.into())
    };
    self.apply_inline_style_block(id, block, Some(stored_css));
    self.drain_reactions(base);
  }

  #[must_use]
  pub fn supports_style_property(&self, property: &str) -> bool {
    self.style_engine().supports_property(property)
  }

  pub fn set_inline_style_property(&mut self, id: NodeId, property: &str, value: &str) {
    let Ok(update) = self.style_engine().parse_style_update(
      self.live_element(id).parsed_inline_style.as_ref(),
      property,
      value,
    ) else {
      return;
    };

    let base = self.begin_reactions();
    let old = self.observed_style_value(id);
    self.note_attribute_change(id, &STYLE);
    let mut block = self.live_node_mut(id).parsed_inline_style.take();
    self.style_engine().apply_style_update(&mut block, update);
    self.apply_inline_style_block(id, block, Some(AttrText::Interned(Atom::default())));
    let new = self.observed_style_value(id);
    self.enqueue_attribute_changed_values(id, &STYLE, old, new);
    self.drain_reactions(base);
  }

  pub fn set_presentational_hint(&mut self, id: NodeId, property: &str, value: &str) {
    let Ok(update) = self.style_engine().parse_style_update(
      self.live_element(id).presentational_hints.as_ref(),
      property,
      value,
    ) else {
      return;
    };
    self.apply_presentational_hint_update(id, update);
  }

  pub(crate) fn apply_presentational_hint_update(&mut self, id: NodeId, update: PropertyUpdate) {
    let (engine, tree) = self.style_and_tree_parts();
    let node = tree
      .get_mut(id)
      .expect("stale NodeId passed to a Document mutation method");
    engine.apply_style_update(&mut node.presentational_hints, update);
    self.add_restyle_hint(id, RestyleHint::RESTYLE_SELF);
    self.mark_ancestors_dirty_descendants(id);
  }

  pub fn set_inline_style_declarations<'a>(
    &mut self,
    id: NodeId,
    declarations: impl IntoIterator<Item = (&'a str, &'a str)>,
  ) {
    let block = self.style_engine().build_inline_style_block(declarations);
    let base = self.begin_reactions();
    let old = self.observed_style_value(id);
    self.note_attribute_change(id, &STYLE);
    self.apply_inline_style_block(id, block, Some(AttrText::Interned(Atom::default())));
    let new = self.observed_style_value(id);
    self.enqueue_attribute_changed_values(id, &STYLE, old, new);
    self.drain_reactions(base);
  }

  fn observed_style_value(&self, id: NodeId) -> Option<String> {
    if !self.observes_attribute(id, &STYLE) {
      return None;
    }
    self.live(id).attr_local_name(&STYLE).map(Cow::into_owned)
  }

  fn apply_inline_style_block(
    &mut self,
    id: NodeId,
    block: Option<Arc<Locked<PropertyDeclarationBlock>>>,
    css: Option<AttrText>,
  ) {
    let node = match css {
      Some(css) => self.store_attribute(id, STYLE.clone(), css),
      None => self.unset_attribute(id, &STYLE),
    };
    node.parsed_inline_style = block;
    insert_restyle_hint(node, RestyleHint::RESTYLE_STYLE_ATTRIBUTE);
    self.mark_ancestors_dirty_descendants(id);
  }

  fn note_generated_attribute_change(&mut self, id: NodeId, name: &LocalName) {
    let depends = self
      .live_element(id)
      .layout_computed_style()
      .is_some_and(|style| {
        style
          .attribute_references
          .as_ref()
          .is_some_and(|references| references.contains_key(name))
      });
    if depends {
      insert_restyle_hint(self.live_node_mut(id), RestyleHint::RECASCADE_SELF);
      self.mark_ancestors_dirty_descendants(id);
      self.invalidate_layout(id);
    }
  }

  fn note_class_attribute_change(&mut self, id: NodeId) {
    self.note_generated_attribute_change(id, &CLASS);
    if let Some(snapshot) = self.ensure_snapshot(id) {
      snapshot.class_changed = true;
      snapshot.other_attributes_changed = true;
      push_changed_attr(snapshot, &CLASS);
    }
    self.mark_ancestors_dirty_descendants(id);
  }

  fn note_id_attribute_change(&mut self, id: NodeId) {
    self.note_generated_attribute_change(id, &ID);
    if let Some(snapshot) = self.ensure_snapshot(id) {
      snapshot.id_changed = true;
      snapshot.other_attributes_changed = true;
      push_changed_attr(snapshot, &ID);
    }
    self.mark_ancestors_dirty_descendants(id);
  }

  fn note_attribute_change(&mut self, id: NodeId, name: &LocalName) {
    self.note_generated_attribute_change(id, name);
    self.live_element(id);
    if !is_gate_exempt(name) && !self.any_rule_depends_on_attribute(id, name) {
      return;
    }
    if let Some(snapshot) = self.ensure_snapshot(id) {
      snapshot.other_attributes_changed = true;
      push_changed_attr(snapshot, name);
    }
    self.mark_ancestors_dirty_descendants(id);
  }

  fn any_rule_depends_on_attribute(&self, id: NodeId, name: &LocalName) -> bool {
    self.any_applicable_cascade_data(id, &mut |data| data.might_have_attribute_dependency(name))
  }

  fn any_rule_depends_on_state(&self, id: NodeId, state: stylo_dom::ElementState) -> bool {
    self.any_applicable_cascade_data(id, &mut |data| data.has_state_dependency(state))
  }

  fn any_applicable_cascade_data(
    &self,
    id: NodeId,
    test: &mut dyn FnMut(&CascadeData) -> bool,
  ) -> bool {
    if self
      .style_engine()
      .stylist()
      .iter_origins()
      .any(|(data, _)| test(data))
    {
      return true;
    }
    if !self.has_shadow_roots() {
      return false;
    }
    let node = self.live(id);
    if let Some(data) = scoped_data(node.containing_shadow_root())
      && test(data)
    {
      return true;
    }
    if let Some(data) = scoped_data(node.shadow_root_id().map(|root| self.live(root)))
      && test(data)
    {
      return true;
    }
    let mut current = node.assigned_slot_id();
    while let Some(slot) = current {
      let slot = self.live(slot);
      if let Some(data) = scoped_data(slot.containing_shadow_root())
        && data.any_slotted_rule()
        && test(data)
      {
        return true;
      }
      current = slot.assigned_slot_id();
    }
    node.has_part_attr()
  }

  fn ensure_snapshot(&mut self, id: NodeId) -> Option<&mut Snapshot> {
    let node = self.live_element(id);
    if !node.has_style_data() {
      return None;
    }
    let opaque = OpaqueNode(id.arena_key());
    let style_text = node.parsed_inline_style.is_some()
      && !self.has_pending_snapshot(opaque)
      && self.any_rule_depends_on_attribute(id, &STYLE);
    let (nodes, pending_snapshots) = self.snapshot_storage();
    Some(pending_snapshots.entry(opaque).or_insert_with(|| {
      let node = nodes
        .get(id)
        .expect("live node disappeared while recording its snapshot");
      let snapshot = build_snapshot(node, style_text);
      node.set_snapshot_present();
      snapshot
    }))
  }
}

#[derive(Debug, Default)]
pub(crate) struct PointerStates {
  active: Vec<NodeId>,
  hover: Vec<NodeId>,
}

impl PointerStates {
  fn chain_mut(&mut self, state: stylo_dom::ElementState) -> &mut Vec<NodeId> {
    if state == stylo_dom::ElementState::ACTIVE {
      &mut self.active
    } else {
      &mut self.hover
    }
  }
}

#[derive(Debug, Default)]
pub(crate) struct StateDependents(SmallVec<[(stylo_dom::ElementState, u32); 4]>);

impl StateDependents {
  fn change(&mut self, previous: stylo_dom::ElementState, current: stylo_dom::ElementState) {
    for bit in single_states(previous.difference(current)) {
      if let Some(index) = self.0.iter().position(|(state, _)| *state == bit) {
        self.0[index].1 -= 1;
        if self.0[index].1 == 0 {
          self.0.swap_remove(index);
        }
      }
    }
    for bit in single_states(current.difference(previous)) {
      match self.0.iter_mut().find(|(state, _)| *state == bit) {
        Some((_, count)) => *count += 1,
        None => self.0.push((bit, 1)),
      }
    }
  }

  fn intersects(&self, state: stylo_dom::ElementState) -> bool {
    self.0.iter().any(|(bit, _)| bit.intersects(state))
  }
}

fn single_states(states: stylo_dom::ElementState) -> impl Iterator<Item = stylo_dom::ElementState> {
  (0..u64::BITS)
    .map(|bit| stylo_dom::ElementState::from_bits_retain(1 << bit))
    .filter(move |bit| states.intersects(*bit))
}

fn state_dependencies_of(data: &CascadeData) -> stylo_dom::ElementState {
  single_states(stylo_dom::ElementState::all())
    .filter(|bit| data.has_state_dependency(*bit))
    .fold(stylo_dom::ElementState::empty(), |union, bit| union | bit)
}

fn assert_settable_element_state(flags: stylo_dom::ElementState) {
  assert!(
    !flags.contains(stylo_dom::ElementState::DEFINED),
    "Document::{{add,remove}}_element_state: `:defined` is owned by the custom element \
         state machine and is not settable as element state"
  );
  assert!(
    !flags.contains(stylo_dom::ElementState::POPOVER_OPEN),
    "Document::{{add,remove}}_element_state: `:popover-open` is owned by the popover \
         algorithms (`Document::show_popover`, `Document::hide_popover`) and is not settable \
         as element state"
  );
}

fn reads_container_units(node: &Node) -> bool {
  node.borrow_computed_style().is_some_and(|data| {
    data.styles.primary.as_ref().is_some_and(|style| {
      style
        .flags
        .contains(ComputedValueFlags::USES_CONTAINER_UNITS)
    })
  })
}

fn insert_restyle_hint(node: &mut Node, hint: RestyleHint) {
  if let Some(wrapper) = node.stylo_data_mut() {
    wrapper.borrow_mut().hint.insert(hint);
  }
}

fn scoped_data(root: Option<&Node>) -> Option<&CascadeData> {
  Some(&root?.shadow_data()?.styles.data)
}

fn is_gate_exempt(name: &LocalName) -> bool {
  *name == *LANG || *name == *PART || *name == *EXPORTPARTS
}

fn push_changed_attr(snapshot: &mut Snapshot, name: &LocalName) {
  if !snapshot.changed_attrs.contains(name) {
    snapshot.changed_attrs.push(name.clone());
  }
}

fn build_snapshot(node: &Node, style_text: bool) -> Snapshot {
  let mut attrs: Vec<(AttrIdentifier, AttrValue)> = Vec::with_capacity(node.attrs.len());

  if let Some(id_atom) = &node.id_attribute {
    attrs.push((
      attr_identifier(ID.clone()),
      AttrValue::Atom(id_atom.clone()),
    ));
  }
  if !node.classes.is_empty() {
    attrs.push((
      attr_identifier(CLASS.clone()),
      AttrValue::TokenList(
        std::sync::OnceLock::new(),
        node.classes.iter().cloned().collect(),
      ),
    ));
  }
  for attr in &node.attrs {
    if attr.local_name == *ID {
      continue;
    }
    if attr.local_name == *CLASS {
      if node.classes.is_empty() {
        attrs.push((
          attr_identifier(CLASS.clone()),
          AttrValue::TokenList(std::sync::OnceLock::new(), Vec::new()),
        ));
      }
      continue;
    }
    let value = if attr.local_name == *PART {
      AttrValue::from_serialized_tokenlist(attr.value.as_str().to_owned())
    } else if attr.local_name == *STYLE && style_text && attr.value.is_empty() {
      AttrValue::String(
        node
          .attribute_text(&attr.local_name, attr.value.as_str())
          .into_owned(),
      )
    } else {
      match &attr.value {
        AttrText::Interned(atom) => AttrValue::Atom(atom.clone()),
        AttrText::Owned(text) => AttrValue::String(text.to_string()),
      }
    };
    attrs.push((attr_identifier(attr.local_name.clone()), value));
  }
  let mut snapshot = Snapshot::new();
  snapshot.state = Some(node.element_state());
  snapshot.attrs = Some(attrs);
  snapshot
}

fn attr_identifier(local_name: LocalName) -> AttrIdentifier {
  AttrIdentifier {
    name: local_name.clone(),
    local_name,
    namespace: stylo::Namespace::default(),
    prefix: None,
  }
}

#[cfg(test)]
mod tests {
  use stylo::invalidation::element::restyle_hints::RestyleHint;

  use crate::test_common::Doc;

  fn root_hint(doc: &Doc) -> RestyleHint {
    doc
      .dom
      .get(doc.root)
      .expect("the document element")
      .style_data_wrapper()
      .map_or_else(RestyleHint::empty, |wrapper| wrapper.borrow().hint)
  }

  #[test]
  fn a_resize_mark_on_the_root_survives_an_animation_tick() {
    let mut doc = Doc::with_css(
      "@keyframes slide { from { transform: translateX(0px) } \
             to { transform: translateX(100px) } } \
             page { font-size: 5vw } \
             .mover { animation: slide 10s linear; width: 20px; height: 20px }",
    );
    let root = doc.root;
    doc.el(root, "view.mover");
    doc.dom.layout();
    doc.dom.advance_animations(0.0);

    doc.dom.set_viewport(400.0, 600.0);
    let marked = root_hint(&doc);
    assert!(
      marked.intersects(RestyleHint::RESTYLE_SELF | RestyleHint::RECASCADE_SELF),
      "the resize marks the element it lands on, not only its descendants"
    );

    doc.dom.advance_animations(5.0);

    assert!(
      root_hint(&doc).intersects(RestyleHint::RESTYLE_SELF | RestyleHint::RECASCADE_SELF),
      "an animation tick must not strip the resize mark before the flush \
             that reads it"
    );
  }

  fn schedules_a_flush(doc: &Doc) -> bool {
    doc.dom.document_element().needs_style_flush()
  }

  #[test]
  fn an_attribute_no_rule_mentions_schedules_no_flush() {
    let mut doc = Doc::with_css("view[data-on] { color: rgb(255, 0, 0) }");
    let root = doc.root;
    let el = doc.el(root, "view");
    doc.dom.layout();
    assert!(!schedules_a_flush(&doc), "styled and settled");

    doc.dom.set_attribute(el, "data-unmentioned", "1");
    assert!(
      !schedules_a_flush(&doc),
      "no rule names this attribute, so nothing has to be restyled"
    );

    doc.dom.set_attribute(el, "data-on", "1");
    assert!(
      schedules_a_flush(&doc),
      "a rule does name this one, so the restyle is still scheduled"
    );
  }

  #[test]
  fn an_element_state_no_rule_selects_on_schedules_no_flush() {
    let mut doc = Doc::with_css("view:hover { color: rgb(255, 0, 0) }");
    let root = doc.root;
    let el = doc.el(root, "view");
    doc.dom.layout();

    doc
      .dom
      .add_element_state(el, stylo_dom::ElementState::FOCUS);
    assert!(
      !schedules_a_flush(&doc),
      "nothing selects on :focus in this document"
    );

    doc
      .dom
      .add_element_state(el, stylo_dom::ElementState::HOVER);
    assert!(schedules_a_flush(&doc), ":hover is selected on");
  }

  #[test]
  fn an_inline_style_write_always_schedules_a_flush() {
    let mut doc = Doc::with_css("view { color: rgb(0, 0, 255) }");
    let root = doc.root;
    let el = doc.el(root, "view");
    doc.dom.layout();
    assert!(!schedules_a_flush(&doc));

    doc.dom.set_inline_style(el, "color: rgb(255, 0, 0)");
    assert!(
      schedules_a_flush(&doc),
      "no rule mentions [style], and the write still has to be flushed"
    );
  }

  #[test]
  fn attributes_matched_without_an_attribute_selector_are_never_gated() {
    for attribute in ["lang", "part", "exportparts", "style"] {
      let mut doc = Doc::with_css("view { color: rgb(0, 0, 255) }");
      let root = doc.root;
      let el = doc.el(root, "view");
      doc.dom.layout();
      assert!(!schedules_a_flush(&doc), "{attribute}: styled and settled");

      doc.dom.set_attribute(el, attribute, "en");
      assert!(
        schedules_a_flush(&doc),
        "{attribute} is matched on without an attribute selector naming \
                 it, so it cannot be gated on one"
      );
    }
  }

  #[test]
  fn a_shadow_tree_elsewhere_does_not_stop_the_gate() {
    let mut doc = Doc::with_css("view { color: rgb(0, 0, 255) }");
    let root = doc.root;
    let host = doc.el(root, "host");
    let shadow = doc.dom.attach_shadow(host);
    doc
      .dom
      .add_shadow_stylesheet(shadow, "view[data-on] { color: rgb(255, 0, 0) }");
    let outside = doc.el(root, "view");
    doc.dom.layout();
    assert!(!schedules_a_flush(&doc));

    doc.dom.set_attribute(outside, "data-on", "1");
    assert!(
      !schedules_a_flush(&doc),
      "the rule naming this attribute is scoped to a tree this element is \
             not in, so it still cannot match"
    );
  }

  #[test]
  fn a_scoped_rule_gates_nothing_inside_its_own_tree() {
    let mut doc = Doc::with_css("view { color: rgb(0, 0, 255) }");
    let root = doc.root;
    let host = doc.el(root, "host");
    let shadow = doc.dom.attach_shadow(host);
    doc
      .dom
      .add_shadow_stylesheet(shadow, "view[data-on] { color: rgb(255, 0, 0) }");
    let inside = doc.el(shadow, "view");
    doc.dom.layout();
    assert!(!schedules_a_flush(&doc));

    doc.dom.set_attribute(inside, "data-on", "1");
    assert!(
      schedules_a_flush(&doc),
      "the element lives in the tree the rule is scoped to"
    );
  }

  #[test]
  fn a_host_rule_gates_nothing_on_its_host() {
    let mut doc = Doc::with_css("host { color: rgb(0, 0, 255) }");
    let root = doc.root;
    let host = doc.el(root, "host");
    let shadow = doc.dom.attach_shadow(host);
    doc
      .dom
      .add_shadow_stylesheet(shadow, ":host([data-on]) { color: rgb(255, 0, 0) }");
    doc.dom.layout();
    assert!(!schedules_a_flush(&doc));

    doc.dom.set_attribute(host, "data-on", "1");
    assert!(
      schedules_a_flush(&doc),
      "a :host rule selects the element that hosts the tree it is in"
    );
  }

  #[test]
  fn a_slotted_rule_gates_nothing_on_what_it_slots() {
    let mut doc = Doc::with_css("view { color: rgb(0, 0, 255) }");
    let root = doc.root;
    let host = doc.el(root, "host");
    let shadow = doc.dom.attach_shadow(host);
    doc.el(shadow, "slot");
    doc
      .dom
      .add_shadow_stylesheet(shadow, "::slotted([data-on]) { color: rgb(255, 0, 0) }");
    let slotted = doc.el(host, "view");
    doc.dom.layout();
    assert!(!schedules_a_flush(&doc));

    doc.dom.set_attribute(slotted, "data-on", "1");
    assert!(
      schedules_a_flush(&doc),
      "the element is assigned to a slot in the tree that scopes the rule"
    );
  }

  #[test]
  fn a_resize_that_changes_no_media_answer_only_recascades() {
    let mut doc = Doc::with_css("page { font-size: 5vw } view { width: 10px }");
    let root = doc.root;
    doc.el(root, "view");
    doc.dom.layout();

    doc.dom.set_viewport(400.0, 600.0);

    let hint = root_hint(&doc);
    assert!(
      !hint.contains(RestyleHint::RESTYLE_DESCENDANTS),
      "no media answer moved, so no descendant needs matching again"
    );
    assert!(
      hint.contains(RestyleHint::RECASCADE_DESCENDANTS),
      "but every descendant still has to be cascaded against the new device"
    );
  }

  #[test]
  fn a_resize_that_flips_a_media_answer_rematches() {
    let mut doc =
      Doc::with_css("@media (min-width: 700px) { view { width: 30px } } view { width: 10px }");
    let root = doc.root;
    doc.el(root, "view");
    doc.dom.layout();

    doc.dom.set_viewport(400.0, 600.0);

    assert!(
      root_hint(&doc).contains(RestyleHint::RESTYLE_DESCENDANTS),
      "crossing the breakpoint changes which rules apply"
    );
  }

  fn inline_block(doc: &Doc, id: crate::tree::document::NodeId) -> Option<*const std::ffi::c_void> {
    doc
      .dom
      .get(id)
      .expect("a live element")
      .parsed_inline_style
      .as_ref()
      .map(stylo::servo_arc::Arc::heap_ptr)
  }

  #[test]
  fn an_inline_property_write_copies_only_the_block_the_rule_tree_holds() {
    let mut doc = Doc::new();
    let root = doc.root;
    let el = doc.el(root, "view");
    doc.dom.set_inline_style_property(el, "width", "10px");
    let first = inline_block(&doc, el);
    doc.dom.set_inline_style_property(el, "height", "20px");
    assert_eq!(inline_block(&doc, el), first, "nothing holds it yet");
    doc.flush();

    doc.dom.set_inline_style_property(el, "width", "30px");
    let copy = inline_block(&doc, el);
    assert_ne!(copy, first, "the rule tree holds the flushed block");
    assert_eq!(
      doc.value(el, "width"),
      "10px",
      "the cascade's block is as it was"
    );
    doc.dom.set_inline_style_property(el, "height", "40px");
    assert_eq!(inline_block(&doc, el), copy, "nothing holds the copy yet");

    doc.flush();
    assert_eq!(doc.value(el, "width"), "30px");
    assert_eq!(doc.value(el, "height"), "40px");
    assert_eq!(
      doc.dom.get(el).unwrap().attribute("style").as_deref(),
      Some("width: 30px; height: 40px;")
    );
  }

  #[test]
  fn a_style_attribute_selector_sees_a_property_write() {
    let mut doc = Doc::with_css(
      "view { color: rgb(0, 0, 255) } \
             view[style*=\"30px\"] { color: rgb(255, 0, 0) }",
    );
    let root = doc.root;
    let el = doc.el(root, "view");
    doc.dom.set_inline_style_property(el, "width", "10px");
    doc.flush();
    assert_eq!(doc.color(el), crate::test_common::rgb(0, 0, 255));

    doc.dom.set_inline_style_property(el, "width", "30px");
    doc.flush();
    assert_eq!(doc.color(el), crate::test_common::rgb(255, 0, 0));

    doc.dom.set_inline_style_property(el, "width", "");
    doc.flush();
    assert_eq!(doc.color(el), crate::test_common::rgb(0, 0, 255));
    assert_eq!(
      doc.dom.get(el).unwrap().attribute("style").as_deref(),
      Some("")
    );
  }

  #[test]
  fn class_text_reads_back_as_written_or_as_the_class_list() {
    let mut doc = Doc::new();
    let root = doc.root;
    let el = doc.el(root, "view");
    let class = |doc: &Doc| {
      doc
        .dom
        .get(el)
        .unwrap()
        .attribute("class")
        .map(std::borrow::Cow::into_owned)
    };
    doc.dom.set_classes(el, " a  b ");
    assert_eq!(class(&doc).as_deref(), Some(" a  b "));
    doc.dom.set_classes(el, "a b");
    assert_eq!(class(&doc).as_deref(), Some("a b"));
    doc.dom.add_class(el, "c");
    assert_eq!(class(&doc).as_deref(), Some("a b c"));
    for name in ["a", "b", "c"] {
      doc.dom.remove_class(el, name);
    }
    assert_eq!(class(&doc).as_deref(), Some(""));
    doc.dom.set_classes(el, "");
    assert_eq!(class(&doc).as_deref(), Some(""));
  }

  fn has_state(
    doc: &Doc,
    id: crate::tree::document::NodeId,
    state: stylo_dom::ElementState,
  ) -> bool {
    doc
      .dom
      .get(id)
      .is_some_and(|node| node.element_state().contains(state))
  }

  fn holders(
    doc: &Doc,
    nodes: &[crate::tree::document::NodeId],
    state: stylo_dom::ElementState,
  ) -> Vec<bool> {
    nodes.iter().map(|&id| has_state(doc, id, state)).collect()
  }

  const ACTIVE: stylo_dom::ElementState = stylo_dom::ElementState::ACTIVE;
  const HOVER: stylo_dom::ElementState = stylo_dom::ElementState::HOVER;

  #[test]
  fn an_active_target_matches_with_every_flat_tree_ancestor_element() {
    let mut doc = Doc::with_css(".a:active { color: rgb(255, 0, 0) }");
    let root = doc.root;
    let a = doc.el(root, "view.a");
    let b = doc.el(a, "view");
    let c = doc.el(b, "view");
    doc.flush();
    assert_eq!(doc.color(a), stylo::color::AbsoluteColor::BLACK);

    doc.dom.set_active_target(Some(c));
    assert!(schedules_a_flush(&doc), ":active is selected on");
    doc.flush();
    assert_eq!(holders(&doc, &[root, a, b, c], ACTIVE), [true; 4]);
    assert_eq!(
      doc.color(a),
      stylo::color::AbsoluteColor::srgb_legacy(255, 0, 0, 1.0),
      "an ancestor of the pressed node matches"
    );

    doc.dom.set_active_target(None);
    doc.flush();
    assert_eq!(holders(&doc, &[root, a, b, c], ACTIVE), [false; 4]);
    assert_eq!(doc.color(a), stylo::color::AbsoluteColor::BLACK);
  }

  #[test]
  fn a_new_target_clears_only_what_left_the_chain() {
    let mut doc = Doc::with_css("view:hover { color: rgb(255, 0, 0) }");
    let root = doc.root;
    let a = doc.el(root, "view");
    let b = doc.el(a, "view");
    let c = doc.el(b, "view");
    let sibling = doc.el(a, "view");
    doc.flush();

    doc.dom.set_hover_target(Some(c));
    doc.dom.set_hover_target(Some(sibling));
    assert_eq!(
      holders(&doc, &[root, a, b, c, sibling], HOVER),
      [true, true, false, false, true]
    );
    assert_eq!(
      holders(&doc, &[root, a, b, c, sibling], ACTIVE),
      [false; 5],
      "the two states keep chains of their own"
    );
  }

  #[test]
  fn clearing_after_a_reparent_clears_the_chain_that_was_set() {
    let mut doc = Doc::with_css("view:active { color: rgb(255, 0, 0) }");
    let root = doc.root;
    let a = doc.el(root, "view");
    let b = doc.el(a, "view");
    let c = doc.el(b, "view");
    let elsewhere = doc.el(root, "view");
    doc.flush();

    doc.dom.set_active_target(Some(c));
    doc.dom.append_child(elsewhere, c);
    assert!(!has_state(&doc, elsewhere, ACTIVE), "a move sets nothing");
    doc.dom.set_active_target(None);
    assert_eq!(
      holders(&doc, &[root, a, b, c, elsewhere], ACTIVE),
      [false; 5]
    );
  }

  #[test]
  fn a_freed_node_on_the_chain_is_skipped() {
    let mut doc = Doc::with_css("view:active { color: rgb(255, 0, 0) }");
    let root = doc.root;
    let a = doc.el(root, "view");
    let b = doc.el(a, "view");
    let c = doc.el(b, "view");
    doc.flush();

    doc.dom.set_active_target(Some(c));
    doc.dom.drop_element(b);
    doc.dom.set_active_target(None);
    assert_eq!(holders(&doc, &[root, a], ACTIVE), [false; 2]);

    doc.dom.set_active_target(Some(c));
    assert_eq!(
      holders(&doc, &[root, a], ACTIVE),
      [false; 2],
      "a freed target sets nothing"
    );
  }

  #[test]
  fn a_shadow_host_is_on_the_chain_of_its_shadow_content() {
    let mut doc = Doc::with_css("host:hover { color: rgb(255, 0, 0) }");
    let root = doc.root;
    let host = doc.el(root, "host");
    let shadow = doc.dom.attach_shadow(host);
    let inner = doc.el(shadow, "view");
    doc.flush();

    doc.dom.set_hover_target(Some(inner));
    doc.flush();
    assert_eq!(holders(&doc, &[root, host, inner], HOVER), [true; 3]);
    assert_eq!(
      doc.color(host),
      stylo::color::AbsoluteColor::srgb_legacy(255, 0, 0, 1.0)
    );
    doc.dom.set_hover_target(None);
    assert_eq!(holders(&doc, &[root, host, inner], HOVER), [false; 3]);
  }

  #[test]
  fn a_state_change_no_rule_selects_on_schedules_no_flush() {
    let mut doc = Doc::with_css("view { color: rgb(0, 0, 255) }");
    let root = doc.root;
    let a = doc.el(root, "view");
    doc.flush();
    doc.dom.set_active_target(Some(a));
    assert!(!schedules_a_flush(&doc));
    assert!(has_state(&doc, a, ACTIVE), "the state is still recorded");
  }

  #[test]
  fn the_document_answers_whether_any_style_data_depends_on_a_state() {
    let mut doc = Doc::with_css("view:hover { color: rgb(255, 0, 0) }");
    assert!(doc.dom.depends_on_element_state(HOVER));
    assert!(!doc.dom.depends_on_element_state(ACTIVE));

    let root = doc.root;
    let host = doc.el(root, "host");
    let shadow = doc.dom.attach_shadow(host);
    doc
      .dom
      .add_shadow_stylesheet(shadow, "view:active { color: rgb(255, 0, 0) }");
    assert!(
      doc.dom.depends_on_element_state(ACTIVE),
      "a shadow tree's rule"
    );

    let second = doc.el(root, "host");
    let second_shadow = doc.dom.attach_shadow(second);
    doc
      .dom
      .add_shadow_stylesheet(second_shadow, "view:active { color: rgb(0, 255, 0) }");
    doc.dom.drop_element(host);
    assert!(
      doc.dom.depends_on_element_state(ACTIVE),
      "the other shadow tree still selects on it"
    );
    doc.dom.drop_element(second);
    assert!(
      !doc.dom.depends_on_element_state(ACTIVE),
      "its host freed, no shadow tree selects on it"
    );
  }

  #[test]
  fn part_attribute_mutation_exercises_snapshot_is_part_invalidation() {
    let mut doc = Doc::with_css(
      "host::part(badge) { background-color: rgb(10, 20, 30) } \
             host::part(badge):hover { color: rgb(255, 0, 0) }",
    );
    let root = doc.root;
    let host = doc.el(root, "host");
    let shadow = doc.dom.attach_shadow(host);
    doc.dom.add_shadow_stylesheet(
      shadow,
      "view { color: rgb(0, 0, 255); background-color: rgb(0, 0, 0) }",
    );
    let child = doc.el(shadow, "view[part=badge]");
    doc
      .dom
      .add_element_state(child, stylo_dom::ElementState::HOVER);
    doc.flush();
    assert_eq!(doc.color(child), crate::test_common::rgb(255, 0, 0));
    assert_eq!(doc.value(child, "background-color"), "rgb(10, 20, 30)");

    doc.dom.set_attribute(child, "part", "other");
    doc
      .dom
      .remove_element_state(child, stylo_dom::ElementState::HOVER);
    doc.flush();
    assert_eq!(doc.color(child), crate::test_common::rgb(0, 0, 255));
  }

  #[test]
  fn repeated_attribute_and_class_mutations_preserve_snapshot_invalidation() {
    let long_a = "a".repeat(80);
    let long_b = "b".repeat(80);
    let css = format!(
      "view {{ color: rgb(0, 0, 0) }} \
             view[data-scope=\"42\"] {{ color: rgb(10, 20, 30) }} \
             view[data-scope=\"scope-long-value-99\"] {{ color: rgb(40, 50, 60) }} \
             view[data-scope=\"{long_a}\"] {{ color: rgb(70, 80, 90) }} \
             view[data-scope=\"{long_b}\"] {{ color: rgb(100, 110, 120) }} \
             view[data-scope=\"42\"].hot {{ color: rgb(255, 0, 0) }} \
             view[data-empty=\"\"] {{ background-color: rgb(1, 2, 3) }}"
    );
    let mut doc = Doc::with_css(&css);
    let root = doc.root;
    let el = doc.el(root, "view");
    doc.dom.set_attribute(el, "data-scope", "42");
    doc.flush();
    assert_eq!(doc.color(el), crate::test_common::rgb(10, 20, 30));

    doc.dom.add_class(el, "hot");
    doc.dom.remove_class(el, "hot");
    doc.dom.add_class(el, "hot");
    doc.flush();
    assert_eq!(doc.color(el), crate::test_common::rgb(255, 0, 0));

    doc
      .dom
      .set_attribute(el, "data-scope", "scope-long-value-99");
    doc.dom.remove_class(el, "hot");
    doc.flush();
    assert_eq!(doc.color(el), crate::test_common::rgb(40, 50, 60));

    doc.dom.set_attribute(el, "data-scope", &long_a);
    doc.flush();
    assert_eq!(doc.color(el), crate::test_common::rgb(70, 80, 90));

    doc.dom.set_attribute(el, "data-scope", &long_b);
    doc.flush();
    assert_eq!(doc.color(el), crate::test_common::rgb(100, 110, 120));
    doc.dom.set_attribute(el, "data-empty", "");
    doc.flush();
    assert_eq!(doc.value(el, "background-color"), "rgb(1, 2, 3)");

    doc.dom.remove_attribute(el, "data-empty");
    doc.dom.remove_attribute(el, "data-scope");
    doc.flush();
    assert_eq!(doc.color(el), crate::test_common::rgb(0, 0, 0));
    assert_eq!(doc.value(el, "background-color"), "rgba(0, 0, 0, 0)");
  }

  #[test]
  fn empty_class_attribute_snapshot_invalidates_presence_selector() {
    let mut doc = Doc::with_css(
      "view { color: rgb(0, 0, 0) } \
             view[class] { color: rgb(255, 0, 0) } \
             view.hot { background-color: rgb(1, 2, 3) }",
    );
    let root = doc.root;
    let el = doc.el(root, "view");
    doc.dom.set_attribute(el, "class", "");
    doc.flush();
    assert_eq!(doc.color(el), crate::test_common::rgb(255, 0, 0));
    assert_eq!(doc.value(el, "background-color"), "rgba(0, 0, 0, 0)");

    doc.dom.remove_attribute(el, "class");
    doc.flush();
    assert_eq!(doc.color(el), crate::test_common::rgb(0, 0, 0));

    doc.dom.set_classes(el, "hot");
    doc.flush();
    assert_eq!(doc.color(el), crate::test_common::rgb(255, 0, 0));
    assert_eq!(doc.value(el, "background-color"), "rgb(1, 2, 3)");

    doc.dom.set_classes(el, "");
    doc.flush();
    assert_eq!(doc.color(el), crate::test_common::rgb(255, 0, 0));
    assert_eq!(doc.value(el, "background-color"), "rgba(0, 0, 0, 0)");

    doc.dom.remove_attribute(el, "class");
    doc.flush();
    assert_eq!(doc.color(el), crate::test_common::rgb(0, 0, 0));
  }
}
