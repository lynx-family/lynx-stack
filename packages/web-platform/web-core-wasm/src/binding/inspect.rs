// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The exports an inspector of the card reads the engine by, and those that
//! mount the style sheets it writes.
//!
//! They stand beside the element members (`members.rs`), of which an inspector
//! uses `wireId`, `tagName`, `getAttribute`, `attributeNames`, `parentNode` and
//! `getComputedStyleMap`. A node is the node number those take and answer
//! (`packed_node_id`); `nodeOf` answers it for a wire id. A number whose node is
//! gone throws.
//!
//! - `nodeType` answers the DOM's `nodeType`: 1 for an element, 3 for a text
//!   node, 9 for the document and 11 for a shadow root.
//! - `childNodeIds` answers every child, text nodes included. A shadow root is
//!   no child of its host: `shadowRoot` and `shadowHost` lead from one to the
//!   other.
//! - `boxModel` answers 34 numbers: the content, padding, border and margin
//!   quads, each the x and y of four corners from the top left one clockwise,
//!   then the width and the height of the border box. A node without a box
//!   throws.
//! - `matchedStyles` answers the flat list `src/engine/inspect.rs` describes,
//!   and nothing for what has no computed style: a node that is no element, or
//!   an element inside one with `display: none`.
//! - `inspectorSheetRule` answers the declarations of the style rule at an index
//!   of an inspector sheet, as `matchedStyles` lists them, and nothing for an
//!   index that names no rule.
//!
//! The reads change nothing and may be called at any time; they answer from the
//! last flush. The three calls for sheets change the page, so they are called
//! through the engine's program, which flushes after them (`CardRequests` in
//! `ts/runtime/protocol.ts`).

use wasm_bindgen::prelude::{JsError, wasm_bindgen};
use web_core_engine::link::Node;
use web_core_engine::lynx::page::element::packed_node_id;

use super::members::node;
use super::{Engine, host};
use crate::engine::node_type;

impl Engine {
  fn live_node(&self, function: &str, node_id: f64) -> Result<&Node, JsError> {
    let id = node(function, node_id, 0)?;
    host(
      self
        .inner
        .document()
        .get(id)
        .ok_or_else(|| format!("{function} received a stale node id")),
    )
  }
}

#[wasm_bindgen]
impl Engine {
  #[wasm_bindgen(js_name = nodeOf)]
  #[must_use]
  pub fn node_of(&self, wire_id: u32) -> Option<f64> {
    self.inner.node_of(wire_id).map(packed_node_id)
  }

  #[wasm_bindgen(js_name = nodeType)]
  pub fn node_type(&self, node_id: f64) -> Result<u32, JsError> {
    self.live_node("Engine.nodeType", node_id).map(node_type)
  }

  #[wasm_bindgen(js_name = nodeText)]
  pub fn node_text(&self, node_id: f64) -> Result<Option<String>, JsError> {
    let node = self.live_node("Engine.nodeText", node_id)?;
    Ok(node.text().map(str::to_owned))
  }

  #[wasm_bindgen(js_name = childNodeIds)]
  pub fn child_node_ids(&self, node_id: f64) -> Result<Vec<f64>, JsError> {
    let node = self.live_node("Engine.childNodeIds", node_id)?;
    Ok(
      node
        .child_ids()
        .iter()
        .copied()
        .map(packed_node_id)
        .collect(),
    )
  }

  #[wasm_bindgen(js_name = shadowRoot)]
  pub fn shadow_root(&self, node_id: f64) -> Result<Option<f64>, JsError> {
    let host = self.live_node("Engine.shadowRoot", node_id)?.id();
    Ok(self.inner.document().shadow_root(host).map(packed_node_id))
  }

  #[wasm_bindgen(js_name = shadowHost)]
  pub fn shadow_host(&self, node_id: f64) -> Result<Option<f64>, JsError> {
    let root = self.live_node("Engine.shadowHost", node_id)?.id();
    Ok(self.inner.document().shadow_host(root).map(packed_node_id))
  }

  #[wasm_bindgen(js_name = boxModel)]
  pub fn box_model(&self, node_id: f64) -> Result<Vec<f64>, JsError> {
    let node = self.live_node("Engine.boxModel", node_id)?.id();
    Ok(self.inner.box_model(node)?)
  }

  #[wasm_bindgen(js_name = matchedStyles)]
  pub fn matched_styles(&self, node_id: f64) -> Result<Option<Vec<String>>, JsError> {
    let node = self.live_node("Engine.matchedStyles", node_id)?.id();
    Ok(self.inner.matched_styles(node))
  }

  #[wasm_bindgen(js_name = inspectorSheetRule)]
  pub fn inspector_sheet_rule(
    &self,
    sheet: u32,
    index: usize,
  ) -> Result<Option<Vec<String>>, JsError> {
    host(self.inner.inspector_sheet_rule(sheet, index))
  }

  #[wasm_bindgen(js_name = createInspectorSheet)]
  pub fn create_inspector_sheet(&mut self, css: &str) -> Result<u32, JsError> {
    Ok(self.inner.create_inspector_sheet(css)?)
  }

  #[wasm_bindgen(js_name = replaceInspectorSheet)]
  pub fn replace_inspector_sheet(&mut self, sheet: u32, css: &str) -> Result<(), JsError> {
    host(self.inner.replace_inspector_sheet(sheet, css))
  }

  #[wasm_bindgen(js_name = removeInspectorSheet)]
  pub fn remove_inspector_sheet(&mut self, sheet: u32) -> Result<(), JsError> {
    host(self.inner.remove_inspector_sheet(sheet))
  }
}
