// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What a host that draws the page with its own elements decides about the
//! whole document: the URL its relative URLs resolve against, a viewport whose
//! height is the page's, and the grid its boxes are rounded to
//! (`crate::layout`).

use stylo::stylesheets::UrlExtraData;

use super::{DOCUMENT_NODE_ID, Document};

impl Document {
  pub fn set_base_url(&mut self, base: ::url::Url) {
    let url_data = UrlExtraData::from(base);
    self.style_engine.set_url_data(url_data.clone());
    self
      .tree
      .get_mut(DOCUMENT_NODE_ID)
      .expect("the document node is permanent")
      .set_document_url_data(url_data);
  }

  pub fn set_indefinite_viewport_height(&mut self, indefinite: bool) {
    if self.output.indefinite_viewport_height != indefinite {
      self.output.indefinite_viewport_height = indefinite;
      self.mark_layout_dirty(true);
    }
  }

  pub fn set_layout_grid(&mut self, steps_per_px: Option<f32>) {
    assert!(
      steps_per_px.is_none_or(|steps| steps.is_finite() && steps > 0.0),
      "the layout grid must be positive and finite"
    );
    self.output.layout_grid = steps_per_px;
  }
}
