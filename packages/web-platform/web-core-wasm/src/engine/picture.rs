// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The pictures of the page, which the browser loads and draws.
//!
//! The `image` and `svg` components (`web_core_engine::lynx`) decide what a box
//! shows, its placeholder until its source is ready, and fire `load` and
//! `error`; a host only has to load what the document wants and say how it
//! ended. Here the main thread is that host, so this module sends it the
//! document's own requests: a source the first time the document names it, by
//! the name the card wrote (the page's `resolveResource` is asked there), and
//! the text of inline markup under the name the document made for it. The
//! engine parses no markup: the document hashes and copies the text for the
//! name, and the answer it waits for is a natural size.
//!
//! `crossorigin` and `referrerpolicy` belong to a request, and a request is
//! made once per name, so the first element that holds the name gives them.
//!
//! What a node shows is compared where it can have changed: a node just
//! created, one whose sources were written, and one that holds the source an
//! answer was about.
//!
//! Markup is forgotten on the main thread when the document has forgotten it,
//! which it does with the last element that shows it: a card that redraws an
//! `svg` through its `content` would leave every version there. A URL stays
//! known, as it does in the document.

use std::sync::Arc;

use rustc_hash::{FxHashMap, FxHashSet};
use web_core_engine::link::observe::{Operation, Operations};
use web_core_engine::link::{ImageEvent, NodeId, PictureKey};
use web_core_engine::lynx::{Components, LynxDocument};

use super::kind::kind_of;
use super::platform::{Output, PlatformTree};
use crate::ops::{Kind, OpWriter, PictureRequest};

const SOURCES: [&str; 3] = ["src", "placeholder", "content"];
const CROSSORIGIN: &str = "crossorigin";
const REFERRERPOLICY: &str = "referrerpolicy";
pub(super) const REQUEST_ATTRIBUTES: [&str; 2] = [CROSSORIGIN, REFERRERPOLICY];

#[derive(Debug, Default)]
pub(super) struct Pictures {
  shown: FxHashMap<NodeId, Arc<str>>,
  markups: Vec<Arc<str>>,
  answered: Vec<NodeId>,
}

impl Pictures {
  pub(super) fn apply(
    &mut self,
    document: &mut LynxDocument,
    components: &Components,
    event: ImageEvent,
  ) {
    let (ImageEvent::Loaded { source, .. }
    | ImageEvent::Ready { source }
    | ImageEvent::Failed { source }) = &event;
    self.answered.extend(components.image_holders(source));
    components.apply_image_events(document, &[event]);
  }

  pub(super) fn write_requests(
    &mut self,
    document: &mut LynxDocument,
    components: &Components,
    writer: &mut OpWriter,
  ) {
    for source in document.take_wanted_images() {
      let holder = components.image_holders(&source).first().copied();
      let node = holder.and_then(|holder| document.get(holder));
      let attribute = |name: &str| node.and_then(|node| node.attribute(name));
      writer.load_picture(
        &source,
        PictureRequest {
          markup: None,
          crossorigin: attribute(CROSSORIGIN).as_deref(),
          referrerpolicy: attribute(REFERRERPOLICY).as_deref(),
        },
      );
    }
    for (source, markup) in document.take_document_requests() {
      let request = PictureRequest {
        markup: Some(&String::from_utf8_lossy(&markup)),
        ..PictureRequest::default()
      };
      writer.load_picture(&source, request);
      self.markups.push(source);
    }
  }

  pub(super) fn write_shown(
    &mut self,
    document: &LynxDocument,
    tree: &PlatformTree,
    created: &FxHashSet<NodeId>,
    operations: Option<&Operations>,
    output: &mut Output<'_>,
  ) {
    let written = operations
      .into_iter()
      .flat_map(Operations::iter)
      .filter_map(|operation| match operation {
        Operation::SetAttribute { node, name, .. } | Operation::RemoveAttribute { node, name }
          if SOURCES.contains(&name) =>
        {
          Some(node)
        }
        _ => None,
      });
    let mut nodes: Vec<(u32, NodeId)> = created
      .iter()
      .copied()
      .chain(written)
      .chain(std::mem::take(&mut self.answered))
      .filter(|node| tree.contains(*node) && kind_of(document, *node) == Kind::Picture)
      .filter_map(|node| Some((output.ids.get(node)?, node)))
      .collect();
    nodes.sort_unstable_by_key(|(wire, _)| *wire);
    nodes.dedup();
    for (wire, node) in nodes {
      let source = match document.picture(node) {
        Some(PictureKey::Url(source)) => Some(source),
        _ => None,
      };
      if self.shown.get(&node) == source {
        continue;
      }
      output.writer.set_picture(wire, source.map(AsRef::as_ref));
      match source {
        Some(source) => self.shown.insert(node, Arc::clone(source)),
        None => self.shown.remove(&node),
      };
    }
  }

  pub(super) fn forget(&mut self, node: NodeId) {
    self.shown.remove(&node);
  }

  pub(super) fn write_forgotten(&mut self, document: &LynxDocument, writer: &mut OpWriter) {
    self.markups.retain(|source| {
      let known = document.knows_image_source(source);
      if !known {
        writer.forget_picture(source);
      }
      known
    });
  }
}
