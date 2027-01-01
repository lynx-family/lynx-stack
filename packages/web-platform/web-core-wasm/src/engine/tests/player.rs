// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! `x-audio-tt` and `x-webview`: the elements the main thread runs.

use web_core_engine::link::NodeId;

use super::{Page, ROOT, TestDocument as _};
use crate::ops::Kind;

fn set(page: &mut Page, node: NodeId, name: &str, value: &str) {
  page.engine.document_mut().set_attribute(node, name, value);
}

fn sounds(page: &Page) -> usize {
  let nodes = page.model.nodes.values();
  nodes.filter(|node| node.kind == Kind::Audio).count()
}

#[test]
fn a_sound_is_announced_without_a_box_and_ends_with_its_place_in_the_document() {
  let mut page = Page::new("x-audio-tt { display: flex; }");
  let hidden = page.el(ROOT, "view", "display: none");
  let document = page.engine.document_mut();
  let audio = document.create_element("x-audio-tt");
  document.set_attribute(audio, "src", "{}");
  document.set_attribute(audio, "id", "player");
  page.flush();
  assert_eq!(sounds(&page), 0, "it is not in the document yet");

  page.engine.document_mut().append_child(hidden, audio);
  page.expect("flush 1\ncreate 1 audio\nset-parameter 1 \"src\" \"{}\"\nfinish 0");
  set(&mut page, audio, "loop", "");
  page.engine.document_mut().remove_attribute(audio, "src");
  page.expect("flush 2\nset-parameter 1 \"loop\" \"\"\nset-parameter 1 \"src\" none\nfinish 0");

  page.engine.document_mut().append_child(ROOT, audio);
  assert_eq!(page.flush(), None, "a move ends nothing");

  page.engine.document_mut().remove_element(audio);
  page.expect("flush 3\ndestroy 1\nfinish 0");
  set(&mut page, audio, "interval", "100");
  assert_eq!(page.flush(), None);
  page.engine.document_mut().append_child(ROOT, audio);
  page.expect(
        "flush 4\ncreate 1 audio\nset-parameter 1 \"loop\" \"\"\nset-parameter 1 \"interval\" \"100\"\nfinish 0",
    );

  let document = page.engine.document_mut();
  document.remove_element(audio);
  document.drop_subtree(audio);
  page.expect("flush 5\ndestroy 1\nfinish 0");
  assert_eq!(page.engine.wire_id(audio), None);
}

#[test]
#[expect(clippy::float_cmp, reason = "the expected values are exact")]
fn a_web_view_is_a_box_whose_own_attributes_are_parameters() {
  let mut page = Page::new("");
  for tag in ["x-webview", "webview"] {
    let view = page.el(ROOT, tag, "width: 30px; height: 20px");
    set(&mut page, view, "id", "frame");
    set(&mut page, view, "html", "<p>");
    page.flush();
    let wire = page.engine.wire_id(view).expect("a platform node");
    let node = &page.model.nodes[&wire];
    assert_eq!(node.kind, Kind::WebView);
    assert_eq!(node.attributes.len(), 1, "{:?}", node.attributes);
    assert_eq!(node.parameters["html"], "<p>");
    assert_eq!(node.layout.expect("laid out").0.width, 30.0);
    set(&mut page, view, "src", "https://example.com/");
    page.flush();
    let node = &page.model.nodes[&wire];
    assert_eq!(node.parameters["src"], "https://example.com/");
  }
}
