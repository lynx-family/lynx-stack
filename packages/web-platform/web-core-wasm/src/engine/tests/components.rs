// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The components' shadow boxes as platform nodes, the layer of the top-layer
//! entries (its order, what is inert below a modal one, and the boxes below
//! an entry), the events the components queue for what the browser scrolled
//! and what a layout changed, and the event names they listen for.

use web_core_engine::link::event::ListenerKinds;
use web_core_engine::link::{NodeId, Vector2D};
use web_core_engine::lynx::{ComponentEvent, SCROLL_END_EVENT, SCROLL_EVENT};

use super::{Page, ROOT, TestDocument as _};
use crate::ops::{Kind, NONE};

fn listen(page: &mut Page, node: NodeId, name: &str) {
  page
    .engine
    .open_listener(node, name, ListenerKinds::from_bits(1));
}

fn rect(page: &Page, node: NodeId, parent: NodeId) -> [f32; 4] {
  let rect = page
    .engine
    .document()
    .layout_box_rect(node, Some(parent))
    .expect("a box");
  [
    rect.origin.x,
    rect.origin.y,
    rect.size.width,
    rect.size.height,
  ]
}

fn wire(page: &Page, node: NodeId) -> u32 {
  page.engine.wire_id(node).expect("numbered")
}

fn above(page: &Page, node: NodeId) -> Vec<NodeId> {
  let mut chain = Vec::new();
  let mut at = page.model.nodes[&wire(page, node)].parent;
  while let Some(id) = at.filter(|id| *id != NONE) {
    chain.push(page.engine.node_of(id).expect("live"));
    at = page.model.nodes[&id].parent;
  }
  chain
}

#[test]
#[expect(clippy::float_cmp, reason = "the expected values are exact")]
fn the_boxes_of_a_shadow_tree_are_platform_nodes() {
  let mut page = Page::new("page { display: flex; flex-direction: column; }");
  let pager = page.el(ROOT, "x-viewpager-ng", "width: 100%; height: 150px");
  let items = [(); 2].map(|()| page.el(pager, "x-viewpager-item-ng", ""));
  page.flush().expect("the first screen");
  let document = page.engine.document();
  for item in items {
    let chain = above(&page, item);
    assert!(chain.contains(&pager));
    let shadow: Vec<_> = chain
      .iter()
      .take_while(|node| **node != pager)
      .filter(|node| {
        document
          .get(**node)
          .is_some_and(|n| n.parent_id() != Some(pager))
      })
      .collect();
    for node in shadow {
      assert_eq!(page.model.nodes[&wire(&page, *node)].kind, Kind::Box);
    }
  }
  assert_eq!(rect(&page, items[1], ROOT)[0], 400.0);
}

#[test]
#[expect(clippy::float_cmp, reason = "the expected values are exact")]
fn a_hidden_overlay_draws_nothing_and_a_shown_one_is_above_the_page() {
  let mut page = Page::new("");
  let outer = page.el(
    ROOT,
    "view",
    "width: 50px; height: 40px; margin-top: 30px; overflow: hidden; transform: translate(5px, 5px)",
  );
  let host = page.el(outer, "x-overlay-ng", "");
  let first = page.el(host, "view", "width: 50%; height: calc(100% - 100px)");
  let second = page.el(host, "view", "width: 5px; height: 5px");
  page.flush();
  assert_eq!(page.engine.wire_id(first), None);
  assert_eq!(page.model.layer, [] as [u32; 0]);

  page
    .engine
    .document_mut()
    .set_attribute(host, "visible", "true");
  page.flush();
  for node in page.model.nodes.values() {
    assert!(node.attributes.keys().all(|name| name == "inert"));
  }
  let chain = above(&page, first);
  let dialog = *chain.last().expect("the dialog");
  assert_eq!(page.model.layer, [wire(&page, dialog)]);
  assert!(!chain.contains(&outer));
  assert_eq!(rect(&page, dialog, ROOT), [0.0, 0.0, 400.0, 300.0]);
  assert_eq!(rect(&page, first, dialog), [0.0, 0.0, 200.0, 200.0]);
  assert_eq!(page.engine.wire_id(second), None);
  let root = page.model.root.expect("a root");
  assert!(page.model.nodes[&root].attributes.contains_key("inert"));

  page
    .engine
    .document_mut()
    .set_attribute(host, "visible", "false");
  page.flush();
  assert_eq!(page.model.layer, [] as [u32; 0]);
  assert!(!page.model.nodes[&root].attributes.contains_key("inert"));
}

fn shown_overlay(page: &mut Page, parent: NodeId, attributes: &[(&str, &str)]) -> NodeId {
  let host = page.el(parent, "x-overlay-ng", "");
  page.el(host, "view", "width: 100%; height: 100%");
  let document = page.engine.document_mut();
  for (name, value) in attributes {
    document.set_attribute(host, name, value);
  }
  document.set_attribute(host, "visible", "true");
  host
}

#[test]
fn the_layer_has_the_order_of_the_top_layer_and_a_modal_entry_makes_the_rest_inert() {
  let mut page = Page::new("");
  let first = shown_overlay(&mut page, ROOT, &[]);
  let second = shown_overlay(&mut page, ROOT, &[]);
  page.flush();
  let [low, high]: [u32; 2] = page.model.layer.clone().try_into().expect("two entries");
  let inert = |page: &Page, id: u32| page.model.nodes[&id].attributes.contains_key("inert");
  assert!(inert(&page, low));
  assert!(!inert(&page, high));

  let document = page.engine.document_mut();
  document.set_attribute(first, "visible", "false");
  page.flush();
  assert_eq!(page.model.layer, [high]);
  page
    .engine
    .document_mut()
    .set_attribute(first, "visible", "true");
  page.flush();
  assert_eq!(page.model.layer.len(), 2);
  assert_eq!(page.model.layer[0], high, "the entry shown last is on top");
  assert!(inert(&page, high));

  let document = page.engine.document_mut();
  document.set_attribute(first, "events-pass-through", "true");
  document.set_attribute(second, "events-pass-through", "true");
  page.flush();
  let root = page.model.root.expect("a root");
  assert!(!inert(&page, root), "nothing modal is shown");
  page.engine.document_mut().drop_subtree(first);
  page.engine.document_mut().remove_element(second);
  page.flush();
  assert_eq!(page.model.layer, [] as [u32; 0]);
}

#[test]
fn a_fixed_box_below_an_entry_is_placed_against_the_view() {
  let mut page = Page::new("page { padding: 9px; border: 3px solid red; }");
  let host = shown_overlay(&mut page, ROOT, &[]);
  let content = page
    .engine
    .document()
    .get(host)
    .and_then(|node| node.first_child().map(web_core_engine::link::Node::id))
    .expect("the content");
  let below = page.el(
    content,
    "view",
    "position: fixed; left: 7px; top: 8px; width: 5px; height: 5px",
  );
  let beside = page.el(
    ROOT,
    "view",
    "position: fixed; left: 7px; top: 8px; width: 5px; height: 5px",
  );
  page.flush();
  for (node, place) in [(below, (7.0, 8.0)), (beside, (4.0, 5.0))] {
    let (layout, placement) = page.model.nodes[&wire(&page, node)]
      .layout
      .expect("laid out");
    assert!(placement.fixed);
    assert_eq!((layout.x, layout.y), place);
  }
}

fn scrolls(page: &mut Page) -> Vec<(NodeId, &'static str, Vector2D<f32>)> {
  page.flush();
  let events = page.engine.components().events.take();
  events
    .into_iter()
    .filter_map(|event| match event {
      ComponentEvent::Scroll { node, name, delta } => Some((node, name, delta)),
      _ => None,
    })
    .collect()
}

#[test]
fn an_adopted_offset_queues_what_the_card_hears() {
  let mut page = Page::new("");
  let view = page.el(
    ROOT,
    "view",
    "width: 100px; height: 60px; overflow: scroll; display: flex; flex-direction: column",
  );
  page.el(view, "view", "height: 500px; flex-shrink: 0");
  page.flush();
  let id = wire(&page, view);
  assert!(page.adopt_scroll_offset(id, 0.0, 10.0, false));
  assert_eq!(scrolls(&mut page), [], "nobody listens");
  listen(&mut page, view, SCROLL_EVENT);
  listen(&mut page, view, SCROLL_END_EVENT);
  page.adopt_scroll_offset(id, 0.0, 30.0, false);
  assert_eq!(
    scrolls(&mut page),
    [(view, SCROLL_EVENT, Vector2D::new(0.0, 20.0))]
  );
  page.adopt_scroll_offset(id, 0.0, 30.0, true);
  assert_eq!(
    scrolls(&mut page),
    [(view, SCROLL_END_EVENT, Vector2D::zero())]
  );
  page.adopt_scroll_offset(id, 0.0, 30.0, true);
  assert_eq!(scrolls(&mut page), []);
  page.adopt_scroll_offset(id, 0.0, 9000.0, false);
  page.flush();
  assert_eq!(
    page.engine.document().scroll_offset(view),
    Vector2D::new(0.0, 440.0)
  );
  page.adopt_scroll_offset(id, 0.0, -50.0, false);
  assert_eq!(page.engine.document().scroll_offset(view), Vector2D::zero());
  let root = page.model.root.expect("a root");
  assert!(!page.adopt_scroll_offset(root, 0.0, 10.0, false));
}

#[test]
fn the_names_the_components_listen_for_are_the_views() {
  let mut page = Page::new("");
  page.el(ROOT, "view", "height: 5px");
  page.flush();
  let names = |page: &Page| page.model.events.get(&NONE).cloned().unwrap_or_default();
  let before = names(&page);
  let swiper = page.el(ROOT, "x-swiper", "width: 100px; height: 50px");
  page.el(swiper, "x-swiper-item", "");
  page.flush();
  let after = names(&page);
  for name in ["touchstart", "touchend"] {
    assert!(!before.iter().any(|known| known == name), "{before:?}");
    assert!(after.iter().any(|known| known == name), "{after:?}");
  }
  page.engine.document_mut().drop_subtree(swiper);
  page.flush();
  assert_eq!(names(&page), before);
}

#[test]
fn a_box_that_changes_its_size_is_reported_to_its_listener() {
  let mut page = Page::new("");
  let view = page.el(ROOT, "view", "width: 10px; height: 20px");
  listen(&mut page, view, "layoutchange");
  page.flush();
  assert_eq!(page.engine.take_resized(), [(view, view)]);
  let fields = page.engine.changed_box(view, view).expect("a listener");
  assert_eq!(
    fields.map(|(name, _)| name),
    ["left", "top", "width", "height"]
  );
  page
    .engine
    .document_mut()
    .write_style(view, "width: 10px; height: 20px; margin: 4px");
  page.flush();
  assert_eq!(page.engine.take_resized(), [], "it only moved");
  page.engine.close_listener(view, "layoutchange");
  page.engine.document_mut().write_style(view, "width: 11px");
  page.flush();
  assert_eq!(page.engine.take_resized(), []);
}
