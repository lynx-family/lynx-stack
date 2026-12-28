// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! One export per element-tree member of `web-core-wasm-internal:host` that the
//! engine answers, under the member's own name.
//!
//! Each works over the engine's document: one `Document` call, or one
//! function of `web_core_engine::lynx::page::element`, behind the checks of that module. A refused call answers the
//! member's own error text, which wasm-bindgen throws as an `Error`. A node
//! is a realm's node number (`packed_node_id`); a node list is a
//! `Uint8Array` over the bytes `element-papi.ts` packs.
//!
//! No member watches the exposure or timing attributes or counts removals: the
//! main thread observes exposure on the elements it draws, and this runtime
//! has no timing and no commit policy that counts removals.

use wasm_bindgen::JsValue;
use wasm_bindgen::prelude::{JsError, wasm_bindgen};
use web_core_engine::link::{MethodCall, Node, NodeId};
use web_core_engine::lynx::page::PageConfig;
use web_core_engine::lynx::page::element::{
  append_elements, attribute_names_record, child_element_ids, computed_style_record,
  create_placeholders, create_raw_text, drop_element, name_value_pairs, node_ids_bytes,
  packed_node_id, parse_css_id, parse_flag, parse_listener_kinds, parse_node_id_f64,
  parse_node_ids_bytes, query_element_ids, release_placeholder, replace_element, replace_elements,
  scroll_relevance_span, set_css_ids, set_inline_styles, validate_insert, validate_live_element,
  validate_removable, validate_swap,
};
use web_core_engine::lynx::page::record::write_record_field;
use web_core_engine::lynx::page::value::HostValue;
use web_core_engine::lynx::{invoke_ui_method, method_answer};

use super::{Engine, host};

macro_rules! member {
  ($name:literal) => {
    concat!("web-core-wasm-internal:host.", $name)
  };
}

pub(super) fn node(function: &str, value: f64, index: usize) -> Result<NodeId, JsError> {
  host(parse_node_id_f64(function, value, index))
}

#[wasm_bindgen]
impl Engine {
  #[wasm_bindgen(js_name = wireId)]
  pub fn wire_id(&self, node_id: f64) -> Result<Option<u32>, JsError> {
    const NAME: &str = "web-core-wasm-internal:host.callElementMethod";
    let id = node(NAME, node_id, 0)?;
    host(validate_live_element(self.inner.document(), NAME, id).map(|_| ()))?;
    Ok(self.inner.wire_id(id))
  }

  #[wasm_bindgen(js_name = numberElement)]
  pub fn number_element(&mut self, member: &str, node_id: f64) -> Result<u32, JsError> {
    let function = format!("web-core-wasm-internal:host.{member}");
    let id = node(&function, node_id, 0)?;
    host(validate_live_element(self.inner.document(), &function, id).map(|_| ()))?;
    Ok(self.inner.number(id))
  }

  #[wasm_bindgen(js_name = elementKind)]
  pub fn element_kind(&self, node_id: f64) -> Result<String, JsError> {
    const NAME: &str = member!("callElementMethod");
    let id = node(NAME, node_id, 0)?;
    host(validate_live_element(self.inner.document(), NAME, id).map(|_| ()))?;
    Ok(self.inner.element_kind(id).name().to_owned())
  }

  #[wasm_bindgen(js_name = connectedElementId)]
  pub fn connected_element_id(&self, node_id: f64) -> Result<Option<String>, JsError> {
    const NAME: &str = "web-core-wasm-internal:host.callElementMethod";
    let id = node(NAME, node_id, 0)?;
    let document = self.inner.document();
    let element = host(validate_live_element(document, NAME, id))?;
    Ok(document.is_connected(id).then(|| {
      element
        .attribute("id")
        .map(std::borrow::Cow::into_owned)
        .unwrap_or_default()
    }))
  }

  #[wasm_bindgen(js_name = createDocument)]
  #[expect(
    clippy::fn_params_excessive_bools,
    reason = "the five page switches, as the member takes them"
  )]
  pub fn create_document(
    &mut self,
    default_display_linear: bool,
    default_overflow_visible: bool,
    enable_css_selector: bool,
    enable_js_data_processor: bool,
    enable_css_inheritance: bool,
  ) -> Result<f64, JsError> {
    let asked = PageConfig {
      default_display_linear,
      default_overflow_visible,
      enable_css_selector,
      enable_js_data_processor,
      enable_css_inheritance,
    };
    let loaded = self.inner.page_config();
    let root = self
      .realm
      .create_document(self.inner.document(), loaded, asked);
    host(root).map(packed_node_id)
  }

  #[wasm_bindgen(js_name = createPage)]
  #[must_use]
  pub fn create_page(&self) -> f64 {
    packed_node_id(self.inner.document().document_element().id())
  }

  #[wasm_bindgen(js_name = createElement)]
  pub fn create_element(&mut self, tag: &str) -> f64 {
    let tag = web_core_engine::lynx::page::document_tag(tag);
    packed_node_id(self.inner.document_mut().create_element(tag))
  }

  #[wasm_bindgen(js_name = createRawText)]
  pub fn create_raw_text(&mut self, text: &str) -> f64 {
    packed_node_id(create_raw_text(self.inner.document_mut(), text))
  }

  #[wasm_bindgen(js_name = setAttribute)]
  pub fn set_attribute(&mut self, node_id: f64, name: &str, value: &str) -> Result<(), JsError> {
    const NAME: &str = member!("setAttribute");
    let node = node(NAME, node_id, 0)?;
    let document = self.inner.document_mut();
    host(validate_live_element(document, NAME, node).map(|_| ()))?;
    document.set_attribute(node, name, value);
    Ok(())
  }

  #[wasm_bindgen(js_name = removeAttribute)]
  pub fn remove_attribute(&mut self, node_id: f64, name: &str) -> Result<(), JsError> {
    const NAME: &str = member!("removeAttribute");
    let node = node(NAME, node_id, 0)?;
    let document = self.inner.document_mut();
    host(validate_live_element(document, NAME, node).map(|_| ()))?;
    document.remove_attribute(node, name);
    Ok(())
  }

  #[wasm_bindgen(js_name = getAttribute)]
  pub fn get_attribute(&self, node_id: f64, name: &str) -> Result<Option<String>, JsError> {
    const NAME: &str = member!("getAttribute");
    let node = node(NAME, node_id, 0)?;
    let element = host(validate_live_element(self.inner.document(), NAME, node))?;
    Ok(element.attribute(name).map(std::borrow::Cow::into_owned))
  }

  #[wasm_bindgen(js_name = tagName)]
  pub fn tag_name(&self, node_id: f64) -> Result<String, JsError> {
    const NAME: &str = member!("tagName");
    let node = node(NAME, node_id, 0)?;
    let element = host(validate_live_element(self.inner.document(), NAME, node))?;
    let tag = element
      .tag_name()
      .ok_or_else(|| JsError::new(&format!("{NAME} requires a live element tag")))?;
    Ok(web_core_engine::lynx::page::lynx_tag(tag).to_owned())
  }

  #[wasm_bindgen(js_name = attributeNames)]
  pub fn attribute_names(&self, node_id: f64) -> Result<String, JsError> {
    const NAME: &str = member!("attributeNames");
    let node = node(NAME, node_id, 0)?;
    host(attribute_names_record(self.inner.document(), NAME, node))
  }

  #[wasm_bindgen(js_name = setCssIds)]
  pub fn set_css_ids(&mut self, ids: &[u8], css_id: f64) -> Result<(), JsError> {
    const NAME: &str = member!("setCssIds");
    let nodes = host(parse_node_ids_bytes(NAME, ids, 0))?;
    let css_id = host(parse_css_id(NAME, css_id, 1))?;
    host(set_css_ids(self.inner.document_mut(), NAME, &nodes, css_id))
  }

  #[wasm_bindgen(js_name = setInlineStyles)]
  #[expect(
    clippy::needless_pass_by_value,
    reason = "wasm-bindgen hands a list of strings over by value"
  )]
  pub fn set_inline_styles(
    &mut self,
    node_id: f64,
    declarations: Vec<String>,
  ) -> Result<(), JsError> {
    const NAME: &str = member!("setInlineStyles");
    let node = node(NAME, node_id, 0)?;
    let pairs = host(name_value_pairs(NAME, &declarations))?
      .iter()
      .map(|[name, value]| (name.as_str(), value.as_str()));
    host(set_inline_styles(
      self.inner.document_mut(),
      NAME,
      node,
      pairs,
    ))
  }

  #[wasm_bindgen(js_name = setInlineStyleProperty)]
  pub fn set_inline_style_property(
    &mut self,
    node_id: f64,
    name: &str,
    value: &str,
  ) -> Result<(), JsError> {
    const NAME: &str = member!("setInlineStyleProperty");
    let node = node(NAME, node_id, 0)?;
    let document = self.inner.document_mut();
    host(validate_live_element(document, NAME, node).map(|_| ()))?;
    document.set_inline_style_property(node, name, value);
    Ok(())
  }

  #[wasm_bindgen(js_name = supportsStyleProperty)]
  #[must_use]
  pub fn supports_style_property(&self, name: &str) -> bool {
    self.inner.document().supports_style_property(name)
  }

  #[wasm_bindgen(js_name = queryElementIds)]
  pub fn query_element_ids(
    &self,
    root: f64,
    selector: &str,
    first_only: f64,
    include_root: f64,
  ) -> Result<Vec<u8>, JsError> {
    const NAME: &str = member!("queryElementIds");
    let root = node(NAME, root, 0)?;
    let first_only = host(parse_flag(NAME, first_only, 2))?;
    let include_root = host(parse_flag(NAME, include_root, 3))?;
    let ids = host(query_element_ids(
      self.inner.document(),
      NAME,
      root,
      selector,
      first_only,
      include_root,
    ))?;
    Ok(ids.into_vec())
  }

  #[wasm_bindgen(js_name = getComputedStyleMap)]
  pub fn get_computed_style_map(
    &mut self,
    node_id: f64,
    properties: &str,
    resolved: f64,
  ) -> Result<String, JsError> {
    const NAME: &str = member!("getComputedStyleMap");
    let node = node(NAME, node_id, 0)?;
    let resolved = host(parse_flag(NAME, resolved, 2))?;
    self.inner.resample(node);
    host(computed_style_record(
      self.inner.document(),
      NAME,
      node,
      properties,
      resolved,
    ))
  }

  #[wasm_bindgen(js_name = childElementIds)]
  pub fn child_element_ids(&self, node_id: f64) -> Result<Vec<u8>, JsError> {
    const NAME: &str = member!("childElementIds");
    let node = node(NAME, node_id, 0)?;
    host(child_element_ids(self.inner.document(), NAME, node)).map(<[u8]>::into_vec)
  }

  #[wasm_bindgen(js_name = parentNode)]
  pub fn parent_node(&self, node_id: f64) -> Result<Option<f64>, JsError> {
    let node = node(member!("parentNode"), node_id, 0)?;
    let parent = self.inner.document().get(node).and_then(Node::parent_id);
    Ok(parent.map(packed_node_id))
  }

  #[wasm_bindgen(js_name = childIndex)]
  pub fn child_index(&self, node_id: f64) -> Result<f64, JsError> {
    let node = node(member!("childIndex"), node_id, 0)?;
    let index = self
      .inner
      .document()
      .get(node)
      .and_then(Node::index_in_parent);
    #[expect(
      clippy::cast_precision_loss,
      reason = "a child list never nears 2^53 entries"
    )]
    Ok(index.map_or(-1.0, |index| index as f64))
  }

  #[wasm_bindgen(js_name = insertBefore)]
  pub fn insert_before(
    &mut self,
    parent: f64,
    child: f64,
    reference: Option<f64>,
  ) -> Result<(), JsError> {
    const NAME: &str = member!("insertBefore");
    let parent = node(NAME, parent, 0)?;
    let child = node(NAME, child, 1)?;
    let reference = reference.map(|id| node(NAME, id, 2)).transpose()?;
    let document = self.inner.document_mut();
    host(validate_insert(document, NAME, parent, child, reference))?;
    document.insert_before(parent, child, reference);
    Ok(())
  }

  #[wasm_bindgen(js_name = removeElement)]
  pub fn remove_element(&mut self, child: f64) -> Result<(), JsError> {
    const NAME: &str = member!("removeElement");
    let child = node(NAME, child, 0)?;
    let document = self.inner.document_mut();
    host(validate_removable(document, NAME, child))?;
    document.remove_element(child);
    Ok(())
  }

  #[wasm_bindgen(js_name = replaceElement)]
  pub fn replace_element(&mut self, new_element: f64, old_element: f64) -> Result<(), JsError> {
    const NAME: &str = member!("replaceElement");
    let new_element = node(NAME, new_element, 0)?;
    let old_element = node(NAME, old_element, 1)?;
    host(replace_element(
      self.inner.document_mut(),
      NAME,
      new_element,
      old_element,
    ))
  }

  #[wasm_bindgen(js_name = replaceElements)]
  pub fn replace_elements(
    &mut self,
    parent: Option<f64>,
    new_ids: &[u8],
    old_ids: &[u8],
  ) -> Result<Option<f64>, JsError> {
    const NAME: &str = member!("replaceElements");
    let new_ids = host(parse_node_ids_bytes(NAME, new_ids, 1))?;
    let old_ids = host(parse_node_ids_bytes(NAME, old_ids, 2))?;
    let document = self.inner.document_mut();
    if old_ids.is_empty() {
      let parent = node(NAME, parent.unwrap_or(f64::NAN), 0)?;
      host(append_elements(document, NAME, parent, &new_ids))?;
      return Ok(Some(packed_node_id(parent)));
    }
    let parent = host(replace_elements(document, NAME, &new_ids, &old_ids))?;
    Ok(parent.map(packed_node_id))
  }

  #[wasm_bindgen(js_name = swapElement)]
  pub fn swap_element(&mut self, a: f64, b: f64) -> Result<(), JsError> {
    const NAME: &str = member!("swapElement");
    let a = node(NAME, a, 0)?;
    let b = node(NAME, b, 1)?;
    let document = self.inner.document_mut();
    host(validate_swap(document, NAME, a, b))?;
    document.swap_element(a, b);
    Ok(())
  }

  #[wasm_bindgen(js_name = createPlaceholders)]
  #[expect(
    clippy::needless_pass_by_value,
    reason = "wasm-bindgen hands a list of values over by value"
  )]
  pub fn create_placeholders(
    &mut self,
    list: f64,
    positions: &[f64],
    keys: Vec<JsValue>,
  ) -> Result<Vec<u8>, JsError> {
    const NAME: &str = member!("createPlaceholders");
    let list = node(NAME, list, 0)?;
    let keys = keys
      .iter()
      .map(|key| match key.as_string() {
        None if !key.is_null() && !key.is_undefined() => Err(JsError::new(&format!(
          "{NAME} expects each item key to be a string or null"
        ))),
        key => Ok(key),
      })
      .collect::<Result<Vec<_>, _>>()?;
    let keys: Vec<Option<&str>> = keys.iter().map(Option::as_deref).collect();
    let document = self.inner.document_mut();
    let placeholders = host(create_placeholders(document, NAME, list, positions, &keys))?;
    Ok(node_ids_bytes(placeholders).into_vec())
  }

  #[wasm_bindgen(js_name = releaseElement)]
  pub fn release_element(&mut self, node_id: f64) -> Result<(), JsError> {
    const NAME: &str = member!("releaseElement");
    let node = node(NAME, node_id, 0)?;
    host(release_placeholder(self.inner.document_mut(), NAME, node))
  }

  #[wasm_bindgen(js_name = scrollRelevanceSpan)]
  pub fn scroll_relevance_span(&self, scroller: f64, child: f64) -> Result<String, JsError> {
    const NAME: &str = member!("scrollRelevanceSpan");
    let scroller = node(NAME, scroller, 0)?;
    let child = node(NAME, child, 1)?;
    host(scroll_relevance_span(
      self.inner.document(),
      NAME,
      scroller,
      child,
    ))
  }

  #[wasm_bindgen(js_name = invokeElementMethod)]
  pub fn invoke_element_method(
    &mut self,
    node_id: f64,
    method: &str,
    params: &str,
  ) -> Result<JsValue, JsError> {
    const NAME: &str = member!("callElementMethod");
    let node = node(NAME, node_id, 0)?;
    let document = self.inner.document_mut();
    host(validate_live_element(document, NAME, node).map(|_| ()))?;
    let call = MethodCall {
      name: method,
      params,
    };
    Ok(
      match method_answer(invoke_ui_method(document, node, call)) {
        HostValue::Number(code) => JsValue::from_f64(code),
        HostValue::String(record) => JsValue::from_str(&record),
      },
    )
  }

  #[wasm_bindgen(js_name = laidOutRect)]
  pub fn laid_out_rect(&self, node_id: f64) -> Result<String, JsError> {
    const NAME: &str = member!("callElementMethod");
    let node = node(NAME, node_id, 0)?;
    let document = self.inner.document();
    host(validate_live_element(document, NAME, node).map(|_| ()))?;
    let rect = document
      .generates_rendered_box(node)
      .then(|| document.layout_box_rect(node, None))
      .flatten()
      .unwrap_or_default();
    let mut record = String::new();
    for value in [
      0.0,
      rect.origin.x,
      rect.origin.y,
      rect.size.width,
      rect.size.height,
    ] {
      write_record_field(&mut record, &value.to_string());
    }
    Ok(record)
  }

  #[wasm_bindgen(js_name = dropElement)]
  pub fn drop_element(
    &mut self,
    node_id: f64,
    placeholders: Option<Vec<u8>>,
  ) -> Result<(), JsError> {
    const NAME: &str = member!("dropElement");
    let node = node(NAME, node_id, 0)?;
    let placeholders = match placeholders {
      Some(bytes) => host(parse_node_ids_bytes(NAME, &bytes, 1))?,
      None => Vec::new(),
    };
    host(drop_element(
      self.inner.document_mut(),
      NAME,
      node,
      &placeholders,
    ))
  }

  #[wasm_bindgen(js_name = listenerOpened)]
  pub fn listener_opened(&mut self, node_id: f64, name: &str, kinds: f64) -> Result<(), JsError> {
    const NAME: &str = member!("listenerOpened");
    let node = node(NAME, node_id, 0)?;
    let kinds = host(parse_listener_kinds(NAME, kinds, 2))?;
    self.inner.open_listener(node, name, kinds);
    Ok(())
  }

  #[wasm_bindgen(js_name = listenerClosed)]
  pub fn listener_closed(&mut self, node_id: f64, name: &str) -> Result<(), JsError> {
    let node = node(member!("listenerClosed"), node_id, 0)?;
    self.inner.close_listener(node, name);
    Ok(())
  }
}
