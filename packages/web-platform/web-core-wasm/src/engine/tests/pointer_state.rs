// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! `:active` and `:hover` as the engine asks the main thread for them and
//! applies what it reports: the two names a flush enables and disables, that
//! no component's style asks for either, the values each report changes, that a
//! flush never states a move between two nodes as no node hovered, and that a
//! press that scrolled is not active, in whichever order the two are heard.

use web_core_engine::link::NodeId;

use super::{Page, ROOT, TestDocument as _};
use crate::ops::NONE;

const RULES: &str = ".box { width: 100px; height: 40px; opacity: 1 }
    .box:active { opacity: 0.5 }
    .box:hover { z-index: 7 }";
const PRIMARY: i16 = 0;
const NOTHING: [&str; 0] = [];

struct Card {
  page: Page,
  boxes: [NodeId; 2],
}

impl Card {
  fn new() -> Self {
    let mut page = Page::new(RULES);
    let boxes = [(); 2].map(|()| {
      let node = page.el(ROOT, "view", "");
      page.engine.document_mut().set_classes(node, "box");
      node
    });
    page.flush().expect("the first screen");
    Self { page, boxes }
  }

  fn wire(&self, at: usize) -> u32 {
    self.page.engine.wire_id(self.boxes[at]).expect("numbered")
  }

  fn press(&mut self, name: &str, pointer: u32, target: Option<usize>) {
    let target = target.map(|at| self.wire(at));
    self
      .page
      .engine
      .follow_press(name, pointer, PRIMARY, target);
  }

  fn hover(&mut self, over: Option<usize>) {
    let over = over.map(|at| self.wire(at));
    self.page.engine.follow_hover(over);
  }

  fn style(&self, at: usize, property: &str) -> Option<&str> {
    self.page.model.nodes[&self.wire(at)]
      .styles
      .get(property)
      .map(String::as_str)
  }

  fn active(&mut self) -> [bool; 2] {
    self.page.flush();
    [0, 1].map(|at| self.style(at, "opacity") == Some("0.5"))
  }

  fn hovered(&mut self) -> [bool; 2] {
    self.page.flush();
    [0, 1].map(|at| self.style(at, "z-index") == Some("7"))
  }
}

fn states(page: &Page) -> Vec<&str> {
  let mut names: Vec<&str> = page
    .model
    .events
    .get(&NONE)
    .into_iter()
    .flatten()
    .map(String::as_str)
    .filter(|name| [":active", ":hover"].contains(name))
    .collect();
  names.sort_unstable();
  names
}

#[test]
fn a_state_is_asked_for_while_a_rule_selects_on_it() {
  let mut page = Page::new("view { height: 10px }");
  page.el(ROOT, "view", "");
  page.flush().expect("the first screen");
  assert_eq!(states(&page), NOTHING);

  let host = page.el(ROOT, "view", "");
  let document = page.engine.document_mut();
  let shadow = document.attach_shadow(host);
  let sheet = document.parse_shadow_stylesheet(":host(:hover) { opacity: 0.5 }");
  document.add_shadow_sheet(shadow, &sheet);
  page.flush().expect("the name");
  assert_eq!(states(&page), [":hover"]);

  page.engine.document_mut().drop_subtree(host);
  page.flush().expect("the name taken back");
  assert_eq!(states(&page), NOTHING);
}

#[test]
fn no_component_asks_for_a_state() {
  let mut page = Page::new("");
  for tag in [
    "view",
    "text",
    "image",
    "svg",
    "scroll-view",
    "list",
    "x-input",
    "x-textarea",
    "x-swiper",
    "x-viewpager-ng",
    "x-foldview-ng",
    "x-refresh-view",
    "x-overlay-ng",
    "frame",
    "x-webview",
    "x-audio-tt",
  ] {
    page.el(ROOT, tag, "");
  }
  page.flush().expect("the first screen");
  assert_eq!(states(&page), NOTHING);
}

#[test]
fn a_press_is_active_until_its_release_wherever_that_is() {
  let mut card = Card::new();
  card.press("pointerdown", 1, Some(0));
  assert_eq!(card.active(), [true, false]);
  card.press("pointermove", 1, Some(1));
  assert_eq!(card.active(), [true, false]);
  card.press("pointerup", 1, None);
  assert_eq!(card.active(), [false, false]);

  card.press("pointerdown", 2, Some(1));
  assert_eq!(card.active(), [false, true]);
  card.press("pointercancel", 2, Some(1));
  assert_eq!(card.active(), [false, false]);
}

#[test]
fn a_second_pointer_neither_starts_nor_moves_nor_ends_a_press() {
  let mut card = Card::new();
  card.press("pointerdown", 1, Some(0));
  card.press("pointerdown", 2, Some(1));
  assert_eq!(card.active(), [true, false]);
  card.press("pointerup", 2, Some(1));
  assert_eq!(card.active(), [true, false]);
  card.press("pointerup", 1, Some(0));
  assert_eq!(card.active(), [false, false]);
}

#[test]
fn a_press_after_a_lost_release_is_active() {
  let mut card = Card::new();
  card.press("pointerdown", 1, Some(0));
  card.press("pointerdown", 1, Some(1));
  assert_eq!(card.active(), [false, true]);
  card.press("pointerdown", 1, None);
  assert_eq!(card.active(), [false, false]);
}

#[test]
fn a_move_between_nodes_is_one_change() {
  let mut card = Card::new();
  card.hover(Some(0));
  assert_eq!(card.hovered(), [true, false]);
  card.hover(Some(1));
  assert_eq!(card.hovered(), [false, true]);
  card.hover(Some(1));
  assert_eq!(card.page.flush(), None);
  card.hover(None);
  assert_eq!(card.hovered(), [false, false]);
}

#[test]
fn a_press_that_scrolled_is_active_no_longer() {
  let mut card = Card::new();
  card.press("pointerdown", 1, Some(0));
  card.page.engine.press_scrolled(2);
  assert_eq!(card.active(), [true, false], "another pointer's");
  card.page.engine.press_scrolled(1);
  assert_eq!(card.active(), [false, false]);
  card.press("pointerdown", 1, Some(1));
  assert_eq!(card.active(), [false, true], "the next press is its own");
}

#[test]
fn a_press_is_not_active_when_the_page_said_first_that_it_scrolled() {
  let mut card = Card::new();
  card.page.engine.press_scrolled(1);
  card.press("pointerdown", 1, Some(0));
  assert_eq!(card.active(), [false, false]);
  card.press("pointerup", 1, Some(0));
  card.press("pointerdown", 1, Some(0));
  assert_eq!(card.active(), [true, false]);
  card.press("pointerup", 1, Some(0));

  card.press("pointerdown", 3, None);
  card.page.engine.press_scrolled(3);
  card.press("pointerup", 3, None);
  card.press("pointerdown", 3, Some(1));
  assert_eq!(
    card.active(),
    [false, true],
    "the end of a press forgets it"
  );
}

#[test]
fn a_press_that_scrolled_is_forgotten_once_no_rule_selects_on_active() {
  let mut page = Page::new("view { height: 10px }");
  let host = |page: &mut Page| {
    let host = page.el(ROOT, "view", "");
    let document = page.engine.document_mut();
    let shadow = document.attach_shadow(host);
    let sheet = document.parse_shadow_stylesheet(":host(:active) { opacity: 0.5 }");
    document.add_shadow_sheet(shadow, &sheet);
    page.flush().expect("the name");
    assert_eq!(states(page), [":active"]);
    host
  };
  let first = host(&mut page);
  page.engine.press_scrolled(1);
  page.engine.document_mut().drop_subtree(first);
  page.flush().expect("the name taken back");
  assert_eq!(states(&page), NOTHING);

  let second = host(&mut page);
  let wire = page.engine.wire_id(second);
  page.engine.follow_press("pointerdown", 1, PRIMARY, wire);
  page.flush().expect("the press is active");
  let styles = &page.model.nodes[&wire.expect("numbered")].styles;
  assert_eq!(styles.get("opacity").map(String::as_str), Some("0.5"));
}
