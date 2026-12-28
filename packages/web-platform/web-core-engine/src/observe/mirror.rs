// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! A copy of the document built only from operations, for the tests: one kept
//! up to date from batches equals one built from a fresh snapshot, and both
//! match the document read directly.
//!
//! Equality compares nodes, with attributes and listener names as sets: a
//! derived `class` or `style` is resolved at the end of its batch, so the
//! order of a node's attributes depends on when it was read, which no reader
//! of the DOM can observe.

use std::sync::Arc;

use rustc_hash::FxHashMap;
use stylo::LocalName;

use super::{Kind, Op};
use crate::tree::document::NodeId;
use crate::tree::node::AttrText;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum NodeKind {
  Document,
  Element,
  Text,
  ShadowRoot,
}

#[derive(Clone, Debug)]
pub(super) struct MirrorNode {
  kind: NodeKind,
  tag: Option<LocalName>,
  parent: Option<NodeId>,
  children: Vec<NodeId>,
  shadow_root: Option<NodeId>,
  attributes: Vec<(LocalName, AttrText)>,
  text: Option<Box<str>>,
  listeners: Vec<Arc<str>>,
}

impl MirrorNode {
  fn new(kind: Kind) -> Self {
    let (kind, tag, text) = match kind {
      Kind::Document => (NodeKind::Document, None, None),
      Kind::Element { tag } => (NodeKind::Element, Some(tag), None),
      Kind::Text => (NodeKind::Text, None, Some(Box::default())),
      Kind::ShadowRoot => (NodeKind::ShadowRoot, None, None),
    };
    Self {
      kind,
      tag,
      parent: None,
      children: Vec::new(),
      shadow_root: None,
      attributes: Vec::new(),
      text,
      listeners: Vec::new(),
    }
  }

  pub(super) const fn kind(&self) -> NodeKind {
    self.kind
  }

  pub(super) fn tag(&self) -> Option<&str> {
    self.tag.as_ref().map(|tag| tag.0.as_ref())
  }

  pub(super) const fn parent(&self) -> Option<NodeId> {
    self.parent
  }

  pub(super) fn children(&self) -> &[NodeId] {
    &self.children
  }

  pub(super) const fn shadow_root(&self) -> Option<NodeId> {
    self.shadow_root
  }

  pub(super) fn attribute(&self, name: &str) -> Option<&str> {
    self
      .attributes
      .iter()
      .find(|(candidate, _)| AsRef::<str>::as_ref(&candidate.0) == name)
      .map(|(_, value)| value.as_str())
  }

  pub(super) fn attributes(&self) -> impl ExactSizeIterator<Item = (&str, &str)> {
    self
      .attributes
      .iter()
      .map(|(name, value)| (name.0.as_ref(), value.as_str()))
  }

  pub(super) fn text(&self) -> Option<&str> {
    self.text.as_deref()
  }

  pub(super) fn has_listener(&self, name: &str) -> bool {
    self.listeners.iter().any(|candidate| **candidate == *name)
  }

  fn set_attribute(&mut self, name: LocalName, value: AttrText) {
    if let Some(slot) = self
      .attributes
      .iter_mut()
      .find(|(candidate, _)| *candidate == name)
    {
      slot.1 = value;
    } else {
      self.attributes.push((name, value));
    }
  }

  fn remove_attribute(&mut self, name: &LocalName) {
    if let Some(index) = self
      .attributes
      .iter()
      .position(|(candidate, _)| candidate == name)
    {
      self.attributes.swap_remove(index);
    }
  }

  fn set_listening(&mut self, name: Arc<str>, listening: bool) {
    let index = self
      .listeners
      .iter()
      .position(|candidate| *candidate == name);
    match (index, listening) {
      (None, true) => self.listeners.push(name),
      (Some(index), false) => {
        self.listeners.swap_remove(index);
      }
      _ => {}
    }
  }
}

impl PartialEq for MirrorNode {
  fn eq(&self, other: &Self) -> bool {
    self.kind == other.kind
      && self.tag == other.tag
      && self.parent == other.parent
      && self.children == other.children
      && self.shadow_root == other.shadow_root
      && self.text == other.text
      && self.attributes.len() == other.attributes.len()
      && self
        .attributes
        .iter()
        .all(|attribute| other.attributes.contains(attribute))
      && self.listeners.len() == other.listeners.len()
      && self
        .listeners
        .iter()
        .all(|name| other.listeners.contains(name))
  }
}

impl Eq for MirrorNode {}

#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Mirror {
  nodes: FxHashMap<NodeId, MirrorNode>,
}

impl Mirror {
  pub(super) fn len(&self) -> usize {
    self.nodes.len()
  }

  pub(super) fn get(&self, id: NodeId) -> Option<&MirrorNode> {
    self.nodes.get(&id)
  }

  pub(super) fn apply(&mut self, operations: Vec<Op>) {
    for operation in operations {
      self.apply_one(operation);
    }
  }

  fn apply_one(&mut self, operation: Op) {
    match operation {
      Op::Create { node, kind } => {
        self.nodes.insert(node, MirrorNode::new(kind));
      }
      Op::Destroy { node } => {
        let Some(removed) = self.nodes.remove(&node) else {
          return;
        };
        if let Some(parent) = removed
          .parent
          .and_then(|parent| self.nodes.get_mut(&parent))
        {
          if parent.shadow_root == Some(node) {
            parent.shadow_root = None;
          } else if let Some(index) = parent.children.iter().position(|&id| id == node) {
            parent.children.remove(index);
          }
        }
      }
      Op::Insert {
        parent,
        index,
        child,
      } => {
        if let Some(child_node) = self.nodes.get_mut(&child) {
          child_node.parent = Some(parent);
        }
        if let Some(parent_node) = self.nodes.get_mut(&parent) {
          let index = index as usize;
          parent_node.children.insert(index, child);
        }
      }
      Op::Remove { parent, child } => {
        if let Some(child_node) = self.nodes.get_mut(&child) {
          child_node.parent = None;
        }
        if let Some(parent_node) = self.nodes.get_mut(&parent)
          && let Some(index) = parent_node.children.iter().position(|&id| id == child)
        {
          parent_node.children.remove(index);
        }
      }
      Op::AttachShadow { host, root } => {
        if let Some(root_node) = self.nodes.get_mut(&root) {
          root_node.parent = Some(host);
        }
        if let Some(host_node) = self.nodes.get_mut(&host) {
          host_node.shadow_root = Some(root);
        }
      }
      Op::SetAttribute { node, name, value } => {
        if let Some(node) = self.nodes.get_mut(&node) {
          node.set_attribute(name, value);
        }
      }
      Op::RemoveAttribute { node, name } => {
        if let Some(node) = self.nodes.get_mut(&node) {
          node.remove_attribute(&name);
        }
      }
      Op::SetText { node, text } => {
        if let Some(node) = self.nodes.get_mut(&node) {
          node.text = Some(text);
        }
      }
      Op::Listener {
        node,
        name,
        listening,
      } => {
        if let Some(node) = self.nodes.get_mut(&node) {
          node.set_listening(name, listening);
        }
      }
    }
  }
}
