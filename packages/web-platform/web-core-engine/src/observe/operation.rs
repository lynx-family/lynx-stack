// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! A batch read operation by operation.
//!
//! The host applies each change to its own elements and needs no second copy
//! of the tree, so it reads the operations themselves, borrowed from the
//! batch.

use super::{Kind, Op, Operations};
use crate::tree::document::NodeId;

impl Operations {
  pub fn iter(&self) -> impl ExactSizeIterator<Item = Operation<'_>> + '_ {
    self.ops.iter().map(Op::view)
  }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CreatedNode<'a> {
  Document,
  Element { tag: &'a str },
  Text,
  ShadowRoot,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Operation<'a> {
  Create {
    node: NodeId,
    kind: CreatedNode<'a>,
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
    name: &'a str,
    value: &'a str,
  },
  RemoveAttribute {
    node: NodeId,
    name: &'a str,
  },
  SetText {
    node: NodeId,
    text: &'a str,
  },
  Listener {
    node: NodeId,
    name: &'a str,
    listening: bool,
  },
}

impl Op {
  fn view(&self) -> Operation<'_> {
    match self {
      Self::Create { node, kind } => Operation::Create {
        node: *node,
        kind: match kind {
          Kind::Document => CreatedNode::Document,
          Kind::Element { tag } => CreatedNode::Element { tag },
          Kind::Text => CreatedNode::Text,
          Kind::ShadowRoot => CreatedNode::ShadowRoot,
        },
      },
      Self::Destroy { node } => Operation::Destroy { node: *node },
      Self::Insert {
        parent,
        index,
        child,
      } => Operation::Insert {
        parent: *parent,
        index: *index,
        child: *child,
      },
      Self::Remove { parent, child } => Operation::Remove {
        parent: *parent,
        child: *child,
      },
      Self::AttachShadow { host, root } => Operation::AttachShadow {
        host: *host,
        root: *root,
      },
      Self::SetAttribute { node, name, value } => Operation::SetAttribute {
        node: *node,
        name,
        value: value.as_str(),
      },
      Self::RemoveAttribute { node, name } => Operation::RemoveAttribute { node: *node, name },
      Self::SetText { node, text } => Operation::SetText { node: *node, text },
      Self::Listener {
        node,
        name,
        listening,
      } => Operation::Listener {
        node: *node,
        name,
        listening: *listening,
      },
    }
  }
}
