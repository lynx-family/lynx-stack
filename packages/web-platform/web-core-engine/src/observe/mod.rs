// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! A record of DOM changes for the host that draws the page with its own
//! elements.
//!
//! While a document is observed, each place that changes a node's identity,
//! links, attributes, text or listeners appends one operation to a log held by
//! `TreeArenas`; an unobserved document tests one empty option at each of
//! those places. The operations carry only values the tree already holds
//! (`LocalName` and `AttrText` atoms, the listener table's `Arc<str>`
//! spellings), so recording one copies a reference count or, for text that is
//! not an atom, one string, and never formats or parses.
//!
//! The observer names the attributes it leaves out, which is decided before
//! anything is copied. `class` and `style` are the two attributes whose text
//! the tree derives on read (the class list joined, the declaration block
//! serialized); a write that stores them derived is noted per node and read
//! once when the log is taken, so a script writing one inline property after
//! another serializes the block once per batch, not once per write. An
//! observer that leaves `style` out serializes none.
//!
//! Anonymous block boxes are layout's, not the DOM's: they are filtered at
//! creation and free by their node flag and never reach the link funnels.
//!
//! The first batch taken after `observe` is a snapshot: the same operations
//! for every live DOM node, creations first, then links, which replaces
//! whatever was logged before it. Applying it from empty and then every later
//! batch once, in order, gives the document; the tests hold a mirror to that.

#[cfg(test)]
mod mirror;
mod operation;
mod snapshot;
#[cfg(test)]
mod tests;

use std::sync::Arc;

use rustc_hash::FxHashSet;
use stylo::LocalName;

pub use self::operation::{CreatedNode, Operation};
use crate::tree::document::{Document, NodeId};
use crate::tree::node::{AttrText, CLASS, Node, STYLE};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Kind {
  Document,
  Element { tag: LocalName },
  Text,
  ShadowRoot,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Op {
  Create {
    node: NodeId,
    kind: Kind,
  },
  Destroy {
    node: NodeId,
  },
  Insert {
    parent: NodeId,
    index: u32,
    child: NodeId,
  },
  Remove {
    parent: NodeId,
    child: NodeId,
  },
  AttachShadow {
    host: NodeId,
    root: NodeId,
  },
  SetAttribute {
    node: NodeId,
    name: LocalName,
    value: AttrText,
  },
  RemoveAttribute {
    node: NodeId,
    name: LocalName,
  },
  SetText {
    node: NodeId,
    text: Box<str>,
  },
  Listener {
    node: NodeId,
    name: Arc<str>,
    listening: bool,
  },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Operations {
  ops: Vec<Op>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Derived {
  Class,
  Style,
}

impl Derived {
  fn name(self) -> &'static LocalName {
    match self {
      Self::Class => &CLASS,
      Self::Style => &STYLE,
    }
  }
}

pub(crate) struct Observation {
  left_out: FxHashSet<LocalName>,
  operations: Vec<Op>,
  derived: Vec<(NodeId, Derived)>,
  started: bool,
}

impl Observation {
  fn wants(&self, attribute: &LocalName) -> bool {
    !self.left_out.contains(attribute)
  }

  #[inline(never)]
  pub(crate) fn created(&mut self, node: &Node) {
    if !self.started {
      return;
    }
    push_created(&mut self.operations, node);
  }

  #[inline(never)]
  pub(crate) fn destroyed(&mut self, node: &Node) {
    if !self.started {
      return;
    }
    if !node.is_generated_box() {
      self.operations.push(Op::Destroy { node: node.id() });
    }
  }

  #[inline(never)]
  pub(crate) fn inserted(&mut self, parent: NodeId, index: usize, child: NodeId) {
    if !self.started {
      return;
    }
    self.operations.push(Op::Insert {
      parent,
      index: u32::try_from(index).expect("a node has fewer than u32::MAX children"),
      child,
    });
  }

  #[inline(never)]
  pub(crate) fn removed(&mut self, parent: NodeId, child: NodeId) {
    if !self.started {
      return;
    }
    self.operations.push(Op::Remove { parent, child });
  }

  #[inline(never)]
  pub(crate) fn attached_shadow(&mut self, host: NodeId, root: NodeId) {
    if !self.started {
      return;
    }
    self.operations.push(Op::AttachShadow { host, root });
  }

  #[inline(never)]
  pub(crate) fn attribute(&mut self, node: NodeId, name: &LocalName, value: Option<&AttrText>) {
    if !self.started || !self.wants(name) {
      return;
    }
    match value {
      Some(value) if value.is_empty() && (*name == *CLASS || *name == *STYLE) => {
        let derived = if *name == *CLASS {
          Derived::Class
        } else {
          Derived::Style
        };
        self.derived.push((node, derived));
      }
      Some(value) => self.operations.push(Op::SetAttribute {
        node,
        name: name.clone(),
        value: value.clone(),
      }),
      None => self.operations.push(Op::RemoveAttribute {
        node,
        name: name.clone(),
      }),
    }
  }

  fn text(&mut self, node: NodeId, text: Box<str>) {
    if !self.started {
      return;
    }
    self.operations.push(Op::SetText { node, text });
  }

  #[inline(never)]
  pub(crate) fn listener(&mut self, node: NodeId, name: &Arc<str>, listening: bool) {
    if !self.started {
      return;
    }
    self.operations.push(Op::Listener {
      node,
      name: Arc::clone(name),
      listening,
    });
  }
}

fn push_created(operations: &mut Vec<Op>, node: &Node) {
  if node.is_generated_box() {
    return;
  }
  let id = node.id();
  let kind = if node.is_document() {
    Kind::Document
  } else if node.is_shadow_root() {
    Kind::ShadowRoot
  } else if node.is_text_node() {
    Kind::Text
  } else {
    Kind::Element {
      tag: node
        .local_name
        .clone()
        .expect("an element node carries its local name"),
    }
  };
  operations.push(Op::Create { node: id, kind });
  if let Some(text) = node.text().filter(|text| !text.is_empty()) {
    operations.push(Op::SetText {
      node: id,
      text: Box::from(text),
    });
  }
}

fn derived_value(node: &Node, name: &LocalName) -> Option<AttrText> {
  node
    .attr_local_name(name)
    .map(|text| AttrText::from_str(&text))
}

impl Document {
  pub fn observe<'a>(&mut self, left_out: impl IntoIterator<Item = &'a str>) {
    self.arenas_mut().observe(Observation {
      left_out: left_out.into_iter().map(LocalName::from).collect(),
      operations: Vec::new(),
      derived: Vec::new(),
      started: false,
    });
  }

  pub fn take_operations(&mut self) -> Option<Operations> {
    let observation = self.arenas_mut().observation_mut()?;
    if !observation.started {
      observation.started = true;
      observation.operations.clear();
      observation.derived.clear();
      let ops = self.build_snapshot();
      return Some(Operations { ops });
    }
    let mut operations = std::mem::take(&mut observation.operations);
    if !observation.derived.is_empty() {
      let mut derived = std::mem::take(&mut observation.derived);
      derived.sort_unstable_by_key(|&(node, which)| (node.to_bits(), which));
      derived.dedup();
      let tree = self.arenas();
      for &(id, which) in &derived {
        let Some(node) = tree.get(id) else {
          continue;
        };
        let name = which.name();
        operations.push(match derived_value(node, name) {
          Some(value) => Op::SetAttribute {
            node: id,
            name: name.clone(),
            value,
          },
          None => Op::RemoveAttribute {
            node: id,
            name: name.clone(),
          },
        });
      }
      derived.clear();
      if derived.capacity() > 256 {
        derived.shrink_to(64);
      }
      if let Some(observation) = self.arenas_mut().observation_mut() {
        observation.derived = derived;
      }
    }
    (!operations.is_empty()).then_some(Operations { ops: operations })
  }

  #[cold]
  #[inline(never)]
  pub(crate) fn record_text(&mut self, id: NodeId) {
    let text = Box::from(self.live(id).text().unwrap_or_default());
    if let Some(observation) = self.arenas_mut().observation_mut() {
      observation.text(id, text);
    }
  }
}
