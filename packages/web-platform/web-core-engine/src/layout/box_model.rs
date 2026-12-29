// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The CDP `DOM.getBoxModel` answer of a node: the content, padding, border and
//! margin quads in viewport coordinates, and the size of the border box.
//!
//! It composes the two layout readers a devtools entry needs together,
//! `Document::bounding_client_rect` and `Document::rounded_layout`, so it is
//! in the module that owns them. A connected node without a box and a node
//! that is not connected are the protocol's two errors, told apart by
//! [`BoxModelError`].

use std::fmt;

use crate::tree::document::{Document, NodeId};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BoxModelError {
  NodeNotFound,
  NoBoxModel,
}

impl fmt::Display for BoxModelError {
  fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
    formatter.write_str(match self {
      Self::NodeNotFound => "Could not find node with given id",
      Self::NoBoxModel => "Could not compute box model.",
    })
  }
}

impl std::error::Error for BoxModelError {}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BoxModel {
  pub content: [f32; 8],
  pub padding: [f32; 8],
  pub border: [f32; 8],
  pub margin: [f32; 8],
  pub width: i64,
  pub height: i64,
}

impl Document {
  pub fn box_model(&self, node: NodeId) -> Result<BoxModel, BoxModelError> {
    if !self.is_connected(node) {
      return Err(BoxModelError::NodeNotFound);
    }
    let rect = self
      .bounding_client_rect(node)
      .ok_or(BoxModelError::NoBoxModel)?;
    let [border, padding, margin] = self.rounded_layout(node).map_or([[0.0; 4]; 3], |layout| {
      [layout.border, layout.padding, layout.margin]
        .map(|edges| [edges.left, edges.top, edges.right, edges.bottom])
    });
    let border_box = [rect.min_x(), rect.min_y(), rect.max_x(), rect.max_y()];
    let inset = |sides: [f32; 4], by: [f32; 4], sign: f32| {
      [
        sides[0] + sign * by[0],
        sides[1] + sign * by[1],
        sides[2] - sign * by[2],
        sides[3] - sign * by[3],
      ]
    };
    let padding_box = inset(border_box, border, 1.0);
    let quad =
      |[left, top, right, bottom]: [f32; 4]| [left, top, right, top, right, bottom, left, bottom];
    #[expect(
      clippy::cast_possible_truncation,
      reason = "a laid-out box size in CSS px, far inside i64; `as` saturates"
    )]
    let [width, height] = [rect.width(), rect.height()].map(|size| size.round() as i64);
    Ok(BoxModel {
      content: quad(inset(padding_box, padding, 1.0)),
      padding: quad(padding_box),
      border: quad(border_box),
      margin: quad(inset(border_box, margin, -1.0)),
      width,
      height,
    })
  }
}

#[cfg(test)]
mod tests {
  use super::BoxModelError;
  use crate::test_common::Doc;

  #[test]
  #[expect(clippy::float_cmp, reason = "the expected values are exact")]
  fn box_model_quads_follow_the_border_padding_and_margin_edges() {
    let mut doc = Doc::with_css(
      "page { display: flex; position: relative; width: 400px; height: 300px; }
             .box { position: absolute; left: 20px; top: 30px; width: 100px; height: 60px;
                    box-sizing: border-box; padding: 5px 6px 7px 8px;
                    border: 2px solid black; margin: 3px 4px 9px 10px; }",
    );
    let target = doc.el(doc.root, "view.box");
    let label = doc.el(doc.root, "view");
    let data = doc.dom.create_text_node("x");
    doc.dom.append_child(label, data);
    doc.flush();

    let model = doc.dom.box_model(target).expect("a laid-out box");
    assert_eq!(
      model.border,
      [30.0, 33.0, 130.0, 33.0, 130.0, 93.0, 30.0, 93.0]
    );
    assert_eq!(
      model.padding,
      [32.0, 35.0, 128.0, 35.0, 128.0, 91.0, 32.0, 91.0]
    );
    assert_eq!(
      model.content,
      [40.0, 40.0, 122.0, 40.0, 122.0, 84.0, 40.0, 84.0]
    );
    assert_eq!(
      model.margin,
      [20.0, 30.0, 134.0, 30.0, 134.0, 102.0, 20.0, 102.0]
    );
    assert_eq!((model.width, model.height), (100, 60));

    assert_eq!(doc.dom.box_model(data), Err(BoxModelError::NoBoxModel));
    doc.dom.remove_element(target);
    assert_eq!(doc.dom.box_model(target), Err(BoxModelError::NodeNotFound));
  }
}
