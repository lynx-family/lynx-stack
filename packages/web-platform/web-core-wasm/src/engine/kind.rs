// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Which kind of browser element draws an element of the document.
//!
//! The document has Lynx tags and the boxes of the components' shadow trees;
//! the main thread makes plain elements and has no table of tags. Most boxes
//! need nothing but a box. The others are boxes whose content only the
//! browser can draw: a paragraph of runs, a picture, an editable control, a
//! video, the nested view of a frame, and a web view, whose tag is `webview`
//! in Lynx and `x-webview` in web-core. A sound is played and not drawn
//! (`player.rs`). The kind is decided once, when the
//! node is created, from what the element is, which never changes.
//!
//! A text field is a component with a shadow tree, whose editing host is the
//! control. An editing host of a textarea is a Lynx text to layout, so the
//! control is asked for first.

use web_core_engine::link::NodeId;
use web_core_engine::lynx::page::tag::SVG_TAG;
use web_core_engine::lynx::{
  FRAME_TAG, FieldControl, IMAGE_TAG, LynxDocument, VIDEO_TAG, field_control,
};

use super::player::AUDIO_TAG;
use crate::ops::Kind;

const WEB_VIEW_TAGS: [&str; 2] = ["x-webview", "webview"];

pub(super) fn kind_of(document: &LynxDocument, id: NodeId) -> Kind {
  let Some(node) = document.get(id) else {
    return Kind::Box;
  };
  match field_control(document, id) {
    Some(FieldControl::Line) => return Kind::LineControl,
    Some(FieldControl::Area) => return Kind::AreaControl,
    None => {}
  }
  match node.tag_name() {
    Some(IMAGE_TAG | SVG_TAG) => Kind::Picture,
    Some(VIDEO_TAG) => Kind::Video,
    Some(FRAME_TAG) => Kind::Frame,
    Some(AUDIO_TAG) => Kind::Audio,
    Some(tag) if WEB_VIEW_TAGS.contains(&tag) => Kind::WebView,
    _ if node.is_lynx_text() => Kind::Text,
    _ => Kind::Box,
  }
}
