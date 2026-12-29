// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! `image` and `svg`: the sources the main thread is asked for, the one each
//! box shows, the boxes its answers size, and the events the answers make.

use std::sync::Arc;

use web_core_engine::link::event::ListenerKinds;
use web_core_engine::link::{ImageEvent, NodeId};
use web_core_engine::lynx::Components;

use super::{Page, ROOT, TestDocument as _};

const SVG: &str = "lynx-svg";
const MARKUP: &str = "<svg><!-- not parsed --><rect</svg>";

fn size(page: &Page, node: NodeId) -> (f32, f32) {
  let wire = page.engine.wire_id(node).expect("a platform node");
  let (layout, _) = page.model.nodes[&wire].layout.expect("laid out");
  (layout.width, layout.height)
}

fn shown(page: &Page, node: NodeId) -> Option<&str> {
  let wire = page.engine.wire_id(node).expect("a platform node");
  page.model.nodes[&wire].picture.as_deref()
}

fn set(page: &mut Page, node: NodeId, name: &str, value: &str) {
  page.engine.document_mut().set_attribute(node, name, value);
}

fn loaded(page: &mut Page, source: &str, width: u32, height: u32) {
  page.engine.apply_picture_event(ImageEvent::Loaded {
    source: Arc::from(source),
    width,
    height,
  });
}

fn ready(page: &mut Page, source: &str) {
  page.engine.apply_picture_event(ImageEvent::Ready {
    source: Arc::from(source),
  });
}

fn failed(page: &mut Page, source: &str) {
  page.engine.apply_picture_event(ImageEvent::Failed {
    source: Arc::from(source),
  });
}

fn heard(page: &Page) -> Vec<(NodeId, String)> {
  let Components { events, .. } = page.engine.components();
  let document = page.engine.document();
  events
    .take()
    .iter()
    .filter_map(|event| Components::dispatch_of(document, event))
    .map(|dispatch| (dispatch.target, dispatch.name.to_owned()))
    .collect()
}

#[test]
fn a_loaded_picture_sizes_the_axes_the_author_left_out() {
  let mut page = Page::new("page { display: flex; align-items: flex-start; }");
  let cases = [
    ("image", true, "", (80.0, 40.0)),
    ("image", true, "width: 20px", (20.0, 10.0)),
    ("image", true, "height: 20px", (40.0, 20.0)),
    ("image", true, "width: 20px; height: 30px", (20.0, 30.0)),
    ("image", false, "", (0.0, 0.0)),
    ("image", false, "width: 20px", (20.0, 0.0)),
    (SVG, false, "", (80.0, 40.0)),
    (SVG, false, "width: 20px; padding: 5px", (20.0, 15.0)),
  ];
  let nodes = cases.map(|(tag, auto_size, style, _)| {
    let node = page.el(ROOT, tag, style);
    if auto_size {
      set(&mut page, node, "auto-size", "");
    }
    set(&mut page, node, "src", "a.png");
    node
  });
  let dump = page.flush().expect("a flush");
  assert_eq!(dump.matches("load-picture").count(), 1, "{dump}");
  assert_eq!(size(&page, nodes[0]), (0.0, 0.0));
  loaded(&mut page, "a.png", 80, 40);
  page.flush();
  for (node, (tag, auto_size, style, expected)) in nodes.into_iter().zip(cases) {
    assert_eq!(size(&page, node), expected, "{tag} {auto_size} {style}");
  }
  page.engine.document_mut().remove_attribute(nodes[0], "src");
  page.flush();
  assert_eq!(size(&page, nodes[0]), (0.0, 0.0));
  assert_eq!(shown(&page, nodes[0]), None);
}

#[test]
fn a_placeholder_is_shown_until_the_source_can_be_drawn() {
  let mut page = Page::new("");
  let image = page.el(ROOT, "image", "width: 10px; height: 10px");
  set(&mut page, image, "placeholder", "holding.png");
  set(&mut page, image, "src", "a.png");
  page.flush();
  assert_eq!(shown(&page, image), Some("a.png"), "nothing has loaded");

  loaded(&mut page, "holding.png", 4, 4);
  ready(&mut page, "holding.png");
  page.flush();
  assert_eq!(shown(&page, image), Some("holding.png"));

  loaded(&mut page, "a.png", 8, 8);
  page.flush();
  assert_eq!(shown(&page, image), Some("holding.png"), "no pixels yet");
  ready(&mut page, "a.png");
  page.expect("flush 2\nset-picture 1 \"a.png\"\nfinish 0");
}

#[test]
fn a_source_that_fails_leaves_the_placeholder() {
  let mut page = Page::new("");
  let image = page.el(ROOT, "image", "width: 10px; height: 10px");
  set(&mut page, image, "placeholder", "holding.png");
  set(&mut page, image, "src", "missing.png");
  failed(&mut page, "missing.png");
  loaded(&mut page, "holding.png", 4, 4);
  page.flush();
  assert_eq!(shown(&page, image), Some("holding.png"));
}

#[test]
fn load_and_error_are_the_components() {
  let mut page = Page::new("");
  let good = page.el(ROOT, "image", "width: 10px; height: 10px");
  let bad = page.el(ROOT, "image", "width: 10px; height: 10px");
  let svg = page.el(ROOT, SVG, "width: 10px; height: 10px");
  let document = page.engine.document_mut();
  for (node, name) in [(good, "load"), (bad, "error"), (svg, "load")] {
    document.add_listener(node, name, ListenerKinds::from_bits(1));
  }
  set(&mut page, good, "src", "a.png");
  set(&mut page, bad, "src", "missing.png");
  set(&mut page, svg, "content", MARKUP);
  page.flush();
  let markup = shown(&page, svg).expect("the markup").to_owned();
  assert_eq!(heard(&page), []);
  loaded(&mut page, "a.png", 8, 8);
  failed(&mut page, "missing.png");
  loaded(&mut page, &markup, 8, 8);
  let expected = [(good, "load"), (bad, "error"), (svg, "load")];
  assert_eq!(
    heard(&page),
    expected.map(|(node, name)| (node, name.to_owned()))
  );
}

#[test]
fn a_request_has_the_attributes_of_the_element_that_names_it() {
  let mut page = Page::new("");
  let image = page.el(ROOT, "image", "width: 10px; height: 10px");
  set(&mut page, image, "src", "a.png");
  set(&mut page, image, "crossorigin", "anonymous");
  set(&mut page, image, "referrerpolicy", "origin");
  let dump = page.flush().expect("a flush");
  let request =
    "load-picture \"a.png\" markup=none crossorigin=\"anonymous\" referrerpolicy=\"origin\"";
  assert_eq!(dump.lines().nth(1), Some(request), "{dump}");
  let wire = page.engine.wire_id(image).expect("drawn");
  let attributes = &page.model.nodes[&wire].attributes;
  assert_eq!(attributes.len(), 2, "{attributes:?}");
}

#[test]
fn markup_goes_as_it_is_and_is_forgotten_with_its_last_element() {
  let mut page = Page::new("");
  let nodes = [0, 1].map(|_| page.el(ROOT, SVG, "width: 10px; height: 10px"));
  for node in nodes {
    set(&mut page, node, "content", MARKUP);
  }
  let dump = page.flush().expect("a flush");
  assert_eq!(dump.matches("load-picture").count(), 1, "{dump}");
  let first = shown(&page, nodes[0]).expect("the markup").to_owned();
  assert_eq!(page.model.pictures[&first].as_deref(), Some(MARKUP));

  set(&mut page, nodes[0], "content", "<svg/>");
  page.flush();
  assert_eq!(page.model.pictures.len(), 2);
  let document = page.engine.document_mut();
  document.remove_element(nodes[1]);
  document.drop_subtree(nodes[1]);
  page.flush();
  assert_eq!(page.model.pictures.len(), 1);
  assert!(!page.model.pictures.contains_key(&first));

  loaded(&mut page, &first, 8, 8);
  assert_eq!(page.flush(), None, "a late answer about forgotten markup");
  set(&mut page, nodes[0], "content", MARKUP);
  page.flush();
  assert_eq!(shown(&page, nodes[0]), Some(first.as_str()));
}

#[test]
fn an_answer_that_changes_nothing_sends_nothing() {
  let mut page = Page::new("");
  let image = page.el(ROOT, "image", "width: 10px; height: 10px");
  set(&mut page, image, "src", "a.png");
  page.flush();
  loaded(&mut page, "a.png", 80, 40);
  assert_eq!(page.flush(), None);
  failed(&mut page, "never-asked.png");
  assert_eq!(page.flush(), None);
}
