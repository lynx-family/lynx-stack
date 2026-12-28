// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! A fixed page built through the document API, the native counterpart of
//! the `web-core-wasm-page` card of `web-core-wasm-fixtures`,
//! which the runtime check opens in Chrome: nested views with paddings,
//! borders and radii, a text that wraps over several lines with an
//! `inline-text` of another colour and size and an inline view, an image
//! sized by CSS, a scroll-view with more rows than fit, a fixed box against
//! the viewport and one against a `contain: paint` view (`fixed-block`). A
//! tap on the button (or anything inside it) replaces the text's first word
//! and toggles a class, so a second flush carries only a style and a text
//! change. Native tests have no script engine, so this does what the card's
//! script does, through the document.

use web_core_engine::link::NodeId;
use web_core_engine::link::event::ListenerKinds;

use super::TestDocument as _;
use crate::engine::Engine;

pub(super) const CSS: &str = "
page { display: flex; flex-direction: column; align-items: flex-start; background-color: rgb(244, 244, 248); }
view, scroll-view { display: flex; flex-direction: column; align-items: flex-start; }
.card { margin: 8px; padding: 10px; border: 2px solid rgb(51, 85, 170); border-radius: 12px; background-color: rgb(255, 255, 255); }
.button { width: 160px; height: 40px; padding: 8px; border-radius: 8px; background-color: rgb(51, 85, 170); }
.button.active { background-color: rgb(204, 51, 85); }
.badge { width: 24px; height: 24px; border-radius: 12px; background-color: rgb(255, 204, 0); }
.body { margin-top: 8px; width: 220px; height: 64px; font-family: Roboto; font-size: 16px; color: rgb(34, 34, 34); }
.strong { font-size: 20px; color: rgb(51, 85, 170); }
.dot { width: 12px; height: 12px; background-color: rgb(0, 160, 120); }
.picture { margin-top: 8px; width: 48px; height: 32px; border-radius: 4px; }
.list { margin-top: 8px; width: 200px; height: 80px; border: 1px solid rgb(160, 160, 160); }
.row { width: 180px; height: 30px; flex-shrink: 0; margin-bottom: 4px; background-color: rgb(220, 230, 245); }
.fixed { position: fixed; right: 12px; top: 12px; width: 40px; height: 24px; background-color: rgb(204, 221, 238); }
.contained { margin-top: 8px; width: 60px; height: 30px; contain: paint; background-color: rgb(240, 240, 240); }
.pinned { position: fixed; left: 5px; top: 6px; width: 10px; height: 10px; background-color: rgb(204, 51, 85); }
";

pub(super) const PICTURE: &str = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='48' height='32'%3E%3Crect width='48' height='32' fill='%2340a070'/%3E%3C/svg%3E";

pub(super) const ROWS: usize = 8;

const FIRST_WORDS: [&str; 2] = ["Hello", "Tapped"];

#[derive(Debug)]
pub(super) struct SamplePage {
  pub button: NodeId,
  pub first_word: NodeId,
  taps: u32,
}

fn element(engine: &mut Engine, parent: NodeId, tag: &str, class: &str) -> NodeId {
  let document = engine.document_mut();
  let id = document.create_element(tag);
  if !class.is_empty() {
    document.set_attribute(id, "class", class);
  }
  document.append_child(parent, id);
  id
}

fn text(engine: &mut Engine, parent: NodeId, data: &str) -> NodeId {
  let document = engine.document_mut();
  let id = document.create_text_node(data);
  document.append_child(parent, id);
  id
}

impl SamplePage {
  pub(super) fn build(engine: &mut Engine) -> Self {
    engine.document_mut().add_adopted_stylesheet(CSS);
    let root = NodeId::DOCUMENT_ELEMENT;
    let card = element(engine, root, "view", "card");
    let button = element(engine, card, "view", "button");
    element(engine, button, "view", "badge");
    engine
      .document_mut()
      .add_listener(button, "tap", ListenerKinds::from_bits(1));

    let body = element(engine, card, "text", "body");
    let first_word = text(engine, body, FIRST_WORDS[0]);
    text(engine, body, " from the web-core-wasm engine, ");
    let strong = element(engine, body, "inline-text", "strong");
    text(engine, strong, "laid out");
    text(engine, body, " by layout ");
    element(engine, body, "view", "dot");
    text(engine, body, " and drawn here.");

    let picture = element(engine, card, "image", "picture");
    engine.document_mut().set_attribute(picture, "src", PICTURE);

    let list = element(engine, card, "scroll-view", "list");
    engine
      .document_mut()
      .set_attribute(list, "scroll-orientation", "vertical");
    for _ in 0..ROWS {
      element(engine, list, "view", "row");
    }

    element(engine, list, "view", "fixed");
    let contained = element(engine, card, "view", "contained fixed-block");
    element(engine, contained, "view", "pinned");
    Self {
      button,
      first_word,
      taps: 0,
    }
  }

  pub(super) fn event(&mut self, engine: &mut Engine, name: &str, target: u32) -> bool {
    if name != "tap" {
      return false;
    }
    let mut node = engine.node_of(target);
    while let Some(id) = node {
      if id == self.button {
        self.taps += 1;
        let document = engine.document_mut();
        let word = if self.taps % 2 == 1 {
          FIRST_WORDS[1]
        } else {
          FIRST_WORDS[0]
        };
        document.set_text_node_data(self.first_word, word);
        document.toggle_class(self.button, "active", self.taps % 2 == 1);
        return true;
      }
      node = engine
        .document()
        .get(id)
        .and_then(web_core_engine::link::Node::flat_parent_id);
    }
    false
  }
}

#[cfg(test)]
mod tests {
  use web_core_engine::lynx::page::PageConfig;

  use super::{ROWS, SamplePage};
  use crate::engine::{Engine, Viewport};
  use crate::ops::dump;

  const ROBOTO: &[u8] =
    include_bytes!("../../../../web-core-engine/tests/fixtures/Roboto-Regular.ttf");

  #[test]
  fn the_sample_page_draws_and_a_tap_changes_only_its_text_and_button() {
    let mut engine = Engine::new(
      Viewport {
        width: 400.0,
        height: 300.0,
        snap_ratio: 1.0,
        auto_height: false,
      },
      PageConfig::default(),
    );
    engine
      .register_font("Roboto", &ROBOTO.to_vec().into())
      .expect("Roboto registers");
    let mut sample = SamplePage::build(&mut engine);
    let first = dump(&engine.flush().expect("the first screen"));
    assert!(first.ends_with("finish 1\n"), "{first}");
    assert_eq!(
      first
        .lines()
        .filter(|line| line.starts_with("create "))
        .count(),
      12 + ROWS,
      "page, card, button, badge, text, dot, image, scroll-view, the rows, the fixed box, the contained view its fixed box and the inline text: {first}"
    );
    let text = first
      .lines()
      .find(|line| line.starts_with("set-text"))
      .expect("the text");
    assert!(
      text.matches(" | baseline=").count() >= 2,
      "it wraps: {text}"
    );
    assert!(first.contains(" fixed"), "{first}");
    assert!(first.contains(" extent="), "{first}");

    let badge = engine
      .document()
      .get(sample.button)
      .expect("live")
      .child_ids()[0];
    let badge = engine.wire_id(badge).expect("numbered");
    assert!(sample.event(&mut engine, "tap", badge));
    let second = dump(&engine.flush().expect("the tap changes the page"));
    let kinds: Vec<&str> = second
      .lines()
      .skip(1)
      .filter_map(|line| line.split(' ').next())
      .collect();
    assert_eq!(
      kinds,
      [
        "set-attribute",
        "set-layout",
        "set-style",
        "set-text",
        "finish"
      ],
      "{second}"
    );
  }
}
