// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Snapshot tests of the engine's flushes over documents built through the
//! document API, and a model of the main-thread applier that every flush is
//! replayed into, so an incremental sequence is checked against the
//! document's own box tree as well as against its dump.

mod animation;
mod auto_height;
mod bundle;
mod components;
mod contained;
mod fixed;
mod frame;
mod inspect;
mod list;
mod model;
mod picture;
mod player;
mod pointer_state;
mod sample;
mod scroll;
mod skipped;
mod style;
mod text;
mod text_field;
mod tree;

use std::rc::Rc;

use web_core_engine::link::NodeId;
use web_core_engine::lynx::page::PageConfig;

pub(super) use self::model::Model;

pub(super) const ROOT: NodeId = NodeId::DOCUMENT_ELEMENT;

use super::{Engine, Viewport};
use crate::fixtures::TestFonts;
use crate::ops::dump;

pub(super) trait TestDocument {
  fn write_style(&mut self, element: NodeId, css: &str);
  fn drop_subtree(&mut self, root: NodeId);
  fn toggle_class(&mut self, element: NodeId, class: &str, on: bool);
}

impl TestDocument for web_core_engine::link::Document {
  fn write_style(&mut self, element: NodeId, css: &str) {
    self.set_attribute(element, "style", css);
  }

  fn drop_subtree(&mut self, root: NodeId) {
    let mut subtree = vec![root];
    let mut next = 0;
    while let Some(&node) = subtree.get(next) {
      subtree.extend_from_slice(self.get(node).expect("a live node").child_ids());
      next += 1;
    }
    self.remove_element(root);
    for node in subtree {
      if self.get(node).is_some() {
        self.drop_element(node);
      }
    }
  }

  fn toggle_class(&mut self, element: NodeId, class: &str, on: bool) {
    let classes = self.get(element).and_then(|node| node.attribute("class"));
    let mut classes: Vec<String> = classes
      .iter()
      .flat_map(|classes| classes.split_whitespace())
      .filter(|own| *own != class)
      .map(str::to_owned)
      .collect();
    if on {
      classes.push(class.to_owned());
    }
    self.set_classes(element, &classes.join(" "));
  }
}

pub(super) struct Page {
  pub(super) engine: Engine,
  pub(super) model: Model,
  pub(super) fonts: TestFonts,
}

impl Page {
  pub(super) fn new(css: &str) -> Self {
    Self::sized(400.0, 300.0, css)
  }

  pub(super) fn based(base: &str, css: &str) -> Self {
    let mut page = Self::new("");
    page.engine.set_base_url(base.parse().expect("a base URL"));
    page.engine.document_mut().add_adopted_stylesheet(css);
    page
  }

  pub(super) fn sized(width: f32, height: f32, css: &str) -> Self {
    Self::in_viewport(
      Viewport {
        width,
        height,
        snap_ratio: 1.0,
        auto_height: false,
      },
      css,
    )
  }

  pub(super) fn in_viewport(viewport: Viewport, css: &str) -> Self {
    Self::configured(viewport, PageConfig::default(), css)
  }

  pub(super) fn clipping(css: &str) -> Self {
    let viewport = Viewport {
      width: 400.0,
      height: 300.0,
      snap_ratio: 1.0,
      auto_height: false,
    };
    let config = PageConfig {
      default_overflow_visible: false,
      ..PageConfig::default()
    };
    Self::configured(viewport, config, css)
  }

  fn configured(viewport: Viewport, config: PageConfig, css: &str) -> Self {
    let fonts = TestFonts::default();
    let mut engine = Engine::new(viewport, config, Rc::new(fonts.clone()));
    engine.document_mut().add_adopted_stylesheet(css);
    Self {
      engine,
      model: Model::default(),
      fonts,
    }
  }

  pub(super) fn el(&mut self, parent: NodeId, tag: &str, style: &str) -> NodeId {
    let document = self.engine.document_mut();
    let id = document.create_element(tag);
    if !style.is_empty() {
      document.write_style(id, style);
    }
    document.append_child(parent, id);
    id
  }

  pub(super) fn text(&mut self, parent: NodeId, text: &str) -> NodeId {
    let document = self.engine.document_mut();
    let id = document.create_text_node(text);
    document.append_child(parent, id);
    id
  }

  pub(super) fn flush(&mut self) -> Option<String> {
    let buffer = self.engine.flush()?;
    Some(self.read(&buffer))
  }

  pub(super) fn read(&mut self, buffer: &[u8]) -> String {
    self.model.apply(buffer);
    self.model.assert_matches(&self.engine);
    self.confirm_commands();
    dump(buffer)
  }

  pub(super) fn expect(&mut self, expected: &str) {
    let actual = self.flush().unwrap_or_else(|| "none\n".to_owned());
    assert_eq!(
      actual.trim_end(),
      expected.trim_end(),
      "\nactual:\n{actual}"
    );
  }
}
