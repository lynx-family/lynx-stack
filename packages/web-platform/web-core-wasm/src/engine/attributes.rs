// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Which document attributes reach the browser element of a platform node.
//!
//! The components act on their attributes in the engine, and what they decide
//! arrives as `SetLayout`, `SetStyle` and `SetText`, so an attribute is
//! forwarded only where something on the main thread reads it: the exposure
//! observer (`ts/runtime/exposure-services.ts`), a rule of `injectStyleRules`
//! that stays in the browser and a page's own query, by class, id or `data-*`
//! (`ts/runtime/injected-style.ts`; a test tool finds a card's elements by
//! `data-testid`), and the elements that act by themselves:
//! a video loads its source, a picture is requested with its `crossorigin` and
//! `referrerpolicy` (what it shows is `picture.rs`'s), and a frame is a
//! `LynxViewElement`, whose attributes are its interface. A control's attributes
//! are its field's, a box above it.
//!
//! The attributes a web view and a sound act on are the interface of the
//! component on the main thread and mean something else on the element it is
//! made of (a sound's `src` is JSON), so they go as `SetParameter`, which sets
//! no attribute.
//!
//! The ids, classes and datasets of a component's own shadow boxes are withheld: the
//! boxes are ordinary children in the browser, where a page's query or an
//! injected rule would find them by a name the component chose.
//!
//! `inert` is the engine's to send (`mod.rs`), so a card's is withheld.
//!
//! The name decides, and only then is a value read: `style` is most nodes'
//! largest attribute, its text is made on each read, and no element takes it.
//! So the document's record of attribute changes leaves it out (`UNREAD`).

use web_core_engine::link::{Node, NodeId};
use web_core_engine::lynx::LynxDocument;

use super::picture::REQUEST_ATTRIBUTES;
use crate::ops::{Kind, OpWriter};

pub(super) const INERT: &str = "inert";

pub(super) const UNREAD: [&str; 1] = ["style"];

const FRAME_WITHHELD: [&str; 5] = ["style", "part", INERT, "l-frame-height", "slot"];

const WEB_VIEW_PARAMETERS: [&str; 2] = ["src", "html"];
const AUDIO_PARAMETERS: [&str; 5] = ["src", "headers", "loop", "interval", "pause-on-hide"];

fn is_parameter(kind: Kind, name: &str) -> bool {
  match kind {
    Kind::WebView => WEB_VIEW_PARAMETERS.contains(&name),
    Kind::Audio => AUDIO_PARAMETERS.contains(&name),
    _ => false,
  }
}

pub(super) fn write_all(
  document: &LynxDocument,
  node: &Node,
  wire: u32,
  kind: Kind,
  writer: &mut OpWriter,
) {
  let id = node.id();
  for name in node.attribute_names() {
    if is_parameter(kind, name) || forwards(document, id, kind, name) {
      let value = node.attribute(name);
      write(document, (id, wire), kind, name, value.as_deref(), writer);
    }
  }
}

pub(super) fn write(
  document: &LynxDocument,
  (node, wire): (NodeId, u32),
  kind: Kind,
  name: &str,
  value: Option<&str>,
  writer: &mut OpWriter,
) {
  if is_parameter(kind, name) {
    writer.set_parameter(wire, name, value);
  } else if forwards(document, node, kind, name) {
    match value {
      Some(value) => writer.set_attribute(wire, name, value),
      None => writer.remove_attribute(wire, name),
    }
  }
}

pub(super) fn forwards(document: &LynxDocument, node: NodeId, kind: Kind, name: &str) -> bool {
  if kind == Kind::Audio {
    return false;
  }
  if matches!(name, "id" | "class") || name.starts_with("data-") {
    return document.shadow_root_of(node).is_none();
  }
  if name.starts_with("exposure-") {
    return true;
  }
  match kind {
    Kind::Frame => !FRAME_WITHHELD.contains(&name),
    Kind::Picture => REQUEST_ATTRIBUTES.contains(&name),
    Kind::Video => name == "src",
    Kind::Box
    | Kind::Text
    | Kind::Inline
    | Kind::LineControl
    | Kind::AreaControl
    | Kind::WebView
    | Kind::Audio => false,
  }
}
