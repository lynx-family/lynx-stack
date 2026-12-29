// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Ways to state a document that only tests and the layout benchmarks use: a
//! style attribute as text, a font under its own names, a replaced box of a
//! given size, a leaf of given metrics, and what a paragraph measured.
//!
//! The runtime reaches the same state from other inputs (declarations it has
//! split, fonts it names, pictures that loaded), so none of this is in its
//! build: the module exists under `cfg(test)` and under the
//! `layout-test-utils` feature, which the benchmarks turn on.

use std::sync::Arc;

#[cfg(feature = "layout-test-utils")]
use crate::layout_engine::compute::LeafMetrics;
use crate::layout_engine::compute::NaturalSize;
use crate::layout_engine::geometry::Size;
use crate::layout_engine::text::{FontBlob, TextContext};

use crate::layout::paragraph::TextStore;
use crate::render::picture::PictureKey;
use crate::tree::document::{Document, NodeId};
use crate::tree::node::Node;

impl Document {
  pub fn set_inline_style(&mut self, id: NodeId, css: &str) {
    self.set_attribute(id, "style", css);
  }

  pub fn register_fonts(&mut self, data: FontBlob) -> usize {
    let context = self
      .layout_state_mut()
      .text_context
      .get_or_insert_with(|| Box::new(TextContext::new()));
    let registered = context.register_fonts(data);
    if registered != 0 {
      self.invalidate_layout_all();
    }
    registered
  }

  #[must_use]
  pub fn text_block_size(&self, id: NodeId) -> Option<Size<f32>> {
    match self.committed_paragraph(id)? {
      TextStore::Block(store) => Some(store.committed()?.size()),
      TextStore::Flow(store) => Some(store.committed()?.size()),
    }
  }

  pub fn set_natural_size(&mut self, id: NodeId, natural_size: NaturalSize) {
    if natural_size == self.get(id).map_or(NaturalSize::NONE, Node::natural_size) {
      return;
    }
    let picture = PictureKey::Url(Arc::from("test:picture"));
    self
      .arenas_mut()
      .get_mut(id)
      .expect("stale NodeId passed to Document::set_natural_size")
      .set_picture(Some((picture, natural_size)));
    self.invalidate_layout(id);
  }

  #[cfg(feature = "layout-test-utils")]
  pub fn set_leaf_metrics_for_testing(
    &mut self,
    id: NodeId,
    size: Size<f32>,
    first_baseline: Option<f32>,
  ) {
    let node = self
      .arenas_mut()
      .get_mut(id)
      .expect("stale NodeId passed to Document::set_leaf_metrics_for_testing");
    assert!(
      node.is_element(),
      "non-element NodeId passed to Document::set_leaf_metrics_for_testing"
    );
    node.set_test_leaf_metrics(LeafMetrics::new(size).with_first_baseline(first_baseline));
    self.invalidate_layout(id);
  }

  #[cfg(feature = "layout-test-utils")]
  pub fn invalidate_layout_for_testing(&mut self, id: NodeId) {
    self.invalidate_layout(id);
  }

  #[cfg(feature = "layout-test-utils")]
  pub fn anonymous_box_count_for_testing(&self, container: NodeId) -> usize {
    self
      .arenas()
      .anonymous()
      .containers
      .get(&container)
      .map_or(0, |generated| generated.boxes.len())
  }
}

#[cfg(test)]
impl Document {
  pub(crate) fn add_stylesheet(
    &mut self,
    css: &str,
    origin: crate::style::engine::StylesheetOrigin,
  ) {
    self.change_style_rules(|engine| engine.add_stylesheet(css, origin));
  }

  pub(crate) fn add_shadow_stylesheet(&mut self, shadow_root: NodeId, css: &str) {
    let sheet = self.parse_shadow_stylesheet(css);
    self.add_shadow_sheet(shadow_root, &sheet);
  }

  fn class_list(&self, id: NodeId) -> Vec<String> {
    let classes = self.get(id).and_then(|node| node.attribute("class"));
    classes.map_or_else(Vec::new, |classes| {
      classes.split_whitespace().map(str::to_owned).collect()
    })
  }

  pub(crate) fn add_class(&mut self, id: NodeId, class: &str) {
    let mut classes = self.class_list(id);
    if !classes.iter().any(|own| own == class) {
      classes.push(class.to_owned());
      self.set_classes(id, &classes.join(" "));
    }
  }

  pub(crate) fn remove_class(&mut self, id: NodeId, class: &str) {
    let mut classes = self.class_list(id);
    if classes.iter().any(|own| own == class) {
      classes.retain(|own| own != class);
      self.set_classes(id, &classes.join(" "));
    }
  }

  pub(crate) fn drop_subtree(&mut self, root: NodeId) -> Vec<NodeId> {
    let mut subtree = vec![root];
    let mut next = 0;
    while let Some(&node) = subtree.get(next) {
      let node = self.get(node).expect("a live node");
      subtree.extend_from_slice(node.child_ids());
      if let Some(shadow) = node.shadow_root_id() {
        subtree.extend_from_slice(self.get(shadow).expect("a live node").child_ids());
      }
      next += 1;
    }
    self.remove_element(root);
    for &node in &subtree {
      if self.get(node).is_some() {
        self.drop_element(node);
      }
    }
    subtree
  }

  pub(crate) fn has_pending_selectionchange(&self) -> bool {
    self.editing.selectionchange_pending
  }
}

#[cfg(test)]
impl Document {
  pub(crate) fn has_active_animations(&self) -> bool {
    !self.ticking_elements().is_empty()
  }
}
