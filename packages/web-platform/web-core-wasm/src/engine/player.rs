// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! `x-audio-tt`: an element the browser plays and nothing draws.
//!
//! `web_core_engine::lynx` has no component for the tag, so everything the element
//! does is the main thread's (`ts/runtime/audio-player.ts`); what the engine
//! owes it is that it exists, and its attributes. web-elements gives the
//! element `display: none`, which `UA_RULES` states here, so it never has a
//! box and never becomes a platform node. It is announced on its own: its
//! `Create` has the kind `Audio` and is followed by its attributes, and no
//! `Insert` or `SetLayout` names it. It exists there while it is in the
//! document, whatever is displayed around it. A browser pauses a sound whose
//! element leaves the page, and the card's element may stay referenced long
//! after, so leaving the document ends the player; one that comes back starts
//! again from its attributes.
//!
//! The rule is `!important`, because an author's `display` would give the
//! element a box, and with it a second node.

use std::sync::LazyLock;

use rustc_hash::FxHashSet;
use web_core_engine::link::observe::{CreatedNode, Operation, Operations};
use web_core_engine::link::{NodeId, UserAgentStylesheet};
use web_core_engine::lynx::LynxDocument;

use super::attributes;
use super::platform::Output;
use crate::ops::Kind;

pub(super) const AUDIO_TAG: &str = "x-audio-tt";
const UA_RULES: &str = "x-audio-tt { display: none !important; }";

pub(super) static SHEET: LazyLock<UserAgentStylesheet> =
  LazyLock::new(|| UserAgentStylesheet::parse(UA_RULES));

#[derive(Debug, Default)]
pub(super) struct Players {
  elements: Vec<NodeId>,
  sent: FxHashSet<NodeId>,
}

impl Players {
  pub(super) fn contains(&self, node: NodeId) -> bool {
    self.sent.contains(&node)
  }

  pub(super) fn sync(
    &mut self,
    document: &LynxDocument,
    operations: &Operations,
    created: &mut FxHashSet<NodeId>,
    output: &mut Output<'_>,
  ) {
    for operation in operations.iter() {
      if let Operation::Create {
        node,
        kind: CreatedNode::Element { tag: AUDIO_TAG, .. },
      } = operation
      {
        self.elements.push(node);
      }
    }
    let Self { elements, sent } = self;
    elements.retain(|&id| {
      let node = document.get(id);
      match node.filter(|_| document.is_connected(id)) {
        Some(node) if sent.insert(id) => {
          let wire = output.ids.assign(id);
          output.writer.create(wire, Kind::Audio);
          attributes::write_all(document, node, wire, Kind::Audio, output.writer);
          created.insert(id);
        }
        Some(_) => {}
        None => {
          if sent.remove(&id)
            && let Some(wire) = output.ids.get(id)
          {
            output.writer.destroy(wire);
          }
        }
      }
      node.is_some()
    });
  }
}
