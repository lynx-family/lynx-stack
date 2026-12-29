// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The element-tree half of the Element PAPI host members that does more than
//! one `Document` call: the number a realm names a node by, the checks a
//! tree member makes before it changes the tree, and the bodies whose answer
//! is built from several reads.
//!
//! `element-papi.ts` reads the node numbers, the byte encoding of a node list
//! and the error text a refused call throws. The runtime parses the host
//! arguments and wraps the answer in its own value type; what sits between,
//! over an engine document and plain Rust values, is here. Every function
//! takes the member's name and puts it in its error text, as the member would.
//!
//! A node number is the node id's bits as an `f64`, which stays inside the
//! range of exact integers; a node list is those numbers as native-endian
//! 8-byte floats, which `element-papi.ts` reads as a `Float64Array`. The other
//! numeric arguments a member checks (a listener's kinds, a `0`/`1` flag, a
//! css id) are checked here too, as numbers, and so are the name/value pairs
//! of an inline style list (`name_value_pairs`).
//!
//! The bodies that change the tree in several steps (`replace_element`,
//! `append_elements`, `replace_elements`, `drop_element`) validate every
//! argument before the first change. `replace_elements` is a removal of the
//! old elements but the first and `ChildNode.replaceWith` on that one, so a
//! new element may be an old one, the first included.
//!
//! The members a list's lazy cells are built with are here whole
//! (`create_placeholders`, `release_placeholder`, `scroll_relevance_span`):
//! a placeholder is a `list-item` marked `l-list-placeholder`
//! (`is_placeholder`), and the span is how far a cell lies inside its
//! scroller's relevance region.

use crate::link::event::ListenerKinds;
use crate::link::scroll::ScrollBox;
use crate::link::{Document, Node, NodeId, Point2D, Rect, Size2D};
use rustc_hash::FxHashSet;

use crate::lynx::page::record::write_record_field;
use crate::lynx::page::tag::{LIST_CELL_TAG, LIST_TAG};

pub const PLACEHOLDER_ATTRIBUTE: &str = "l-list-placeholder";

pub(crate) const ITEM_KEY: &str = "item-key";

pub(crate) const MAX_EXACT_INTEGER: f64 = 9_007_199_254_740_992.0;

#[allow(
  clippy::cast_precision_loss,
  reason = "a packed handle is built to stay inside f64's exact-integer range"
)]
#[must_use]
pub fn packed_node_id(node: NodeId) -> f64 {
  node.to_bits() as f64
}

#[must_use]
pub fn node_ids_bytes(ids: impl IntoIterator<Item = NodeId>) -> Box<[u8]> {
  let iter = ids.into_iter();
  let (lower, _) = iter.size_hint();
  let mut bytes = Vec::with_capacity(lower.saturating_mul(8));
  for id in iter {
    bytes.extend_from_slice(&packed_node_id(id).to_ne_bytes());
  }
  bytes.into_boxed_slice()
}

#[allow(
  clippy::cast_possible_truncation,
  clippy::cast_sign_loss,
  reason = "the bounds and integer checks above make the value a representable handle"
)]
pub fn parse_node_id_f64(function: &str, value: f64, index: usize) -> Result<NodeId, String> {
  if !value.is_finite() || value < 0.0 || value.fract() != 0.0 || value >= MAX_EXACT_INTEGER {
    return Err(format!(
      "{function} expects a non-negative integer node id for argument {index}"
    ));
  }
  NodeId::from_bits(value as u64)
    .ok_or_else(|| format!("{function} got a number that is no element id: {value}"))
}

pub fn parse_node_ids_bytes(
  function: &str,
  bytes: &[u8],
  index: usize,
) -> Result<Vec<NodeId>, String> {
  let (chunks, remainder) = bytes.as_chunks::<8>();
  if !remainder.is_empty() {
    return Err(node_ids_malformed(function, index));
  }
  let mut ids = Vec::with_capacity(chunks.len());
  for &chunk in chunks {
    ids.push(parse_node_id_f64(
      function,
      f64::from_ne_bytes(chunk),
      index,
    )?);
  }
  Ok(ids)
}

#[must_use]
pub(crate) fn node_ids_malformed(function: &str, index: usize) -> String {
  format!("{function} expects an ArrayBuffer of 8-byte node ids for argument {index}")
}

pub fn validate_live_element<'a>(
  document: &'a Document,
  function: &str,
  node: NodeId,
) -> Result<&'a Node, String> {
  let node = document
    .get(node)
    .ok_or_else(|| format!("{function} received a stale element id"))?;
  if node.is_element() {
    Ok(node)
  } else {
    Err(format!("{function} requires a live element id"))
  }
}

pub fn validate_removable(document: &Document, function: &str, node: NodeId) -> Result<(), String> {
  let live = document
    .get(node)
    .ok_or_else(|| format!("{function} received a stale element id"))?;
  if live.is_document() || live.is_shadow_root() || node == document.document_element().id() {
    Err(format!(
      "{function} cannot remove the document, page root, or a shadow root"
    ))
  } else {
    Ok(())
  }
}

pub fn validate_insert(
  document: &Document,
  function: &str,
  parent: NodeId,
  child: NodeId,
  reference: Option<NodeId>,
) -> Result<(), String> {
  validate_live_element(document, function, parent)?;
  validate_removable(document, function, child)?;
  if parent == child || document.is_ancestor(child, parent) {
    return Err(format!("{function} cannot create an element-tree cycle"));
  }
  if reference == Some(child) {
    return Err(format!(
      "{function} requires the reference and child to differ"
    ));
  }
  if let Some(reference) = reference {
    let reference_parent = document
      .get(reference)
      .ok_or_else(|| format!("{function} received a stale reference id"))?
      .parent_id();
    if reference_parent != Some(parent) {
      return Err(format!(
        "{function} requires the reference to be a child of the parent"
      ));
    }
  }
  Ok(())
}

pub fn validate_swap(
  document: &Document,
  function: &str,
  a: NodeId,
  b: NodeId,
) -> Result<(), String> {
  if a == b {
    return Err(format!("{function} requires distinct elements"));
  }
  validate_removable(document, function, a)?;
  validate_removable(document, function, b)?;
  if document.get(a).and_then(Node::parent_id).is_none()
    || document.get(b).and_then(Node::parent_id).is_none()
  {
    return Err(format!("{function} requires attached elements"));
  }
  if document.is_ancestor(a, b) || document.is_ancestor(b, a) {
    return Err(format!("{function} cannot swap an ancestor and descendant"));
  }
  Ok(())
}

pub fn create_raw_text(document: &mut Document, text: &str) -> NodeId {
  let id = document.create_element(crate::lynx::page::tag::document_tag("raw-text"));
  document.set_attribute(id, "text", text);
  id
}

pub fn set_css_ids(
  document: &mut Document,
  function: &str,
  nodes: &[NodeId],
  css_id: i32,
) -> Result<(), String> {
  for &node in nodes {
    validate_live_element(document, function, node)?;
  }
  if css_id != 0 {
    let value = css_id.to_string();
    for &node in nodes {
      document.set_attribute(node, "l-css-id", &value);
    }
  } else {
    for &node in nodes {
      document.remove_attribute(node, "l-css-id");
    }
  }
  Ok(())
}

pub fn query_element_ids(
  document: &Document,
  function: &str,
  root: NodeId,
  selector: &str,
  first_only: bool,
  include_root: bool,
) -> Result<Box<[u8]>, String> {
  validate_live_element(document, function, root)?;
  let matches_root = include_root
    && document
      .matches(root, selector)
      .map_err(|e| e.to_string())?;
  let mut ids = if matches_root { vec![root] } else { Vec::new() };
  if !first_only || ids.is_empty() {
    if first_only {
      ids.extend(
        document
          .query_selector(root, selector)
          .map_err(|e| e.to_string())?,
      );
    } else {
      ids.extend(
        document
          .query_selector_all(root, selector)
          .map_err(|e| e.to_string())?,
      );
    }
  }
  Ok(node_ids_bytes(ids))
}

pub fn computed_style_record(
  document: &Document,
  function: &str,
  node: NodeId,
  properties: &str,
  resolved: bool,
) -> Result<String, String> {
  validate_live_element(document, function, node)?;
  let filter: Vec<&str> = if properties.is_empty() {
    Vec::new()
  } else {
    properties.split(',').collect()
  };
  let mut record = String::new();
  for (name, value) in document.computed_style_entries(node, &filter, resolved) {
    write_record_field(&mut record, &name);
    write_record_field(&mut record, &value);
  }
  Ok(record)
}

pub fn attribute_names_record(
  document: &Document,
  function: &str,
  node: NodeId,
) -> Result<String, String> {
  let element = validate_live_element(document, function, node)?;
  let mut record = String::new();
  for name in element.attribute_names() {
    write_record_field(&mut record, name);
  }
  Ok(record)
}

pub fn child_element_ids(
  document: &Document,
  function: &str,
  node: NodeId,
) -> Result<Box<[u8]>, String> {
  let element = validate_live_element(document, function, node)?;
  Ok(node_ids_bytes(
    element
      .children()
      .filter(|child| child.is_element())
      .map(Node::id),
  ))
}

pub fn set_inline_styles<'a>(
  document: &mut Document,
  function: &str,
  node: NodeId,
  declarations: impl IntoIterator<Item = (&'a str, &'a str)>,
) -> Result<(), String> {
  validate_live_element(document, function, node)?;
  document.set_inline_style_declarations(node, declarations);
  Ok(())
}

pub fn name_value_pairs<'v, T>(function: &str, values: &'v [T]) -> Result<&'v [[T; 2]], String> {
  let (pairs, remainder) = values.as_chunks::<2>();
  if remainder.is_empty() {
    Ok(pairs)
  } else {
    Err(format!("{function} expects property name/value pairs"))
  }
}

pub fn parse_listener_kinds(
  function: &str,
  value: f64,
  index: usize,
) -> Result<ListenerKinds, String> {
  if value.fract() == 0.0 && (1.0..=7.0).contains(&value) {
    #[expect(
      clippy::cast_possible_truncation,
      clippy::cast_sign_loss,
      reason = "an integer in 1..=7"
    )]
    Ok(ListenerKinds::from_bits(value as u8))
  } else {
    Err(format!(
      "{function} expects the kinds 1 to 7 for argument {index}"
    ))
  }
}

pub fn parse_flag(function: &str, value: f64, index: usize) -> Result<bool, String> {
  match value {
    0.0 => Ok(false),
    1.0 => Ok(true),
    _ => Err(format!("{function} expects 0 or 1 for argument {index}")),
  }
}

pub fn parse_css_id(function: &str, value: f64, index: usize) -> Result<i32, String> {
  if value.is_finite()
    && value.fract() == 0.0
    && (f64::from(i32::MIN)..=f64::from(i32::MAX)).contains(&value)
  {
    #[expect(
      clippy::cast_possible_truncation,
      reason = "bounded to i32::MIN..=i32::MAX integer"
    )]
    Ok(value as i32)
  } else {
    Err(format!(
      "{function} expects a 32-bit integer cssId for argument {index}"
    ))
  }
}

pub fn replace_element(
  document: &mut Document,
  function: &str,
  new_element: NodeId,
  old_element: NodeId,
) -> Result<(), String> {
  validate_removable(document, function, old_element)?;
  validate_live_element(document, function, new_element)?;
  let Some(parent) = document.get(old_element).and_then(Node::parent_id) else {
    return Ok(());
  };
  validate_insert(document, function, parent, new_element, Some(old_element))?;
  document.insert_before(parent, new_element, Some(old_element));
  document.remove_element(old_element);
  Ok(())
}

pub fn append_elements(
  document: &mut Document,
  function: &str,
  parent: NodeId,
  new_ids: &[NodeId],
) -> Result<(), String> {
  validate_live_element(document, function, parent)?;
  for &child in new_ids {
    validate_live_element(document, function, child)?;
    validate_insert(document, function, parent, child, None)?;
  }
  for &child in new_ids {
    document.insert_before(parent, child, None);
  }
  Ok(())
}

pub fn replace_elements(
  document: &mut Document,
  function: &str,
  new_ids: &[NodeId],
  old_ids: &[NodeId],
) -> Result<Option<NodeId>, String> {
  let Some(&first) = old_ids.first() else {
    return Ok(None);
  };
  let mut seen_old = FxHashSet::with_capacity_and_hasher(old_ids.len(), rustc_hash::FxBuildHasher);
  for &old in old_ids {
    validate_live_element(document, function, old)?;
    validate_removable(document, function, old)?;
    if !seen_old.insert(old) {
      return Err(format!("{function} received duplicate old element id"));
    }
  }
  let Some(actual_parent) = document.get(first).and_then(Node::parent_id) else {
    for &child in new_ids {
      validate_live_element(document, function, child)?;
      validate_removable(document, function, child)?;
    }
    for &old in &old_ids[1..] {
      document.remove_element(old);
    }
    return Ok(None);
  };
  validate_live_element(document, function, actual_parent)?;
  for &child in new_ids {
    validate_live_element(document, function, child)?;
    let reference = Some(first).filter(|&reference| reference != child);
    validate_insert(document, function, actual_parent, child, reference)?;
  }
  for &old in &old_ids[1..] {
    document.remove_element(old);
  }
  let kept: FxHashSet<NodeId> = new_ids.iter().copied().collect();
  let mut reference = Some(first);
  while let Some(sibling) = reference
    && kept.contains(&sibling)
  {
    reference = document
      .get(sibling)
      .and_then(Node::next_sibling)
      .map(Node::id);
  }
  for &child in new_ids {
    document.insert_before(actual_parent, child, reference);
  }
  if !kept.contains(&first) {
    document.remove_element(first);
  }
  Ok(Some(actual_parent))
}

pub fn drop_element(
  document: &mut Document,
  function: &str,
  node: NodeId,
  placeholders: &[NodeId],
) -> Result<(), String> {
  validate_removable(document, function, node)?;
  if document.is_connected(node) {
    return Err(format!(
      "{function} was given a connected element: the element ownership \
             graph and the tree disagree"
    ));
  }
  let mut seen = FxHashSet::with_capacity_and_hasher(placeholders.len(), rustc_hash::FxBuildHasher);
  for &placeholder in placeholders {
    validate_live_element(document, function, placeholder)?;
    if document.get(placeholder).and_then(Node::parent_id) != Some(node)
      || !seen.insert(placeholder)
    {
      return Err(format!(
        "{function} was given a placeholder that is not a child of the element, \
                 or one twice"
      ));
    }
  }
  document.drop_element(node);
  for &placeholder in placeholders {
    if document.get(placeholder).is_some() {
      document.drop_element(placeholder);
    }
  }
  Ok(())
}

pub(crate) fn element_children(
  document: &Document,
  parent: NodeId,
) -> impl DoubleEndedIterator<Item = NodeId> + '_ {
  document
    .get(parent)
    .into_iter()
    .flat_map(|node| node.child_ids().iter().copied())
    .filter(|child| document.get(*child).is_some_and(Node::is_element))
}

pub fn create_placeholders(
  document: &mut Document,
  function: &str,
  list: NodeId,
  positions: &[f64],
  keys: &[Option<&str>],
) -> Result<Vec<NodeId>, String> {
  if keys.len() != positions.len() {
    return Err(format!("{function} expects one item key per position"));
  }
  validate_live_element(document, function, list)?;
  if document.get(list).and_then(Node::tag_name) != Some(LIST_TAG) {
    return Err(format!("{function} expects a <list> element"));
  }
  let mut children: Vec<NodeId> = element_children(document, list).collect();
  Ok(
    positions
      .iter()
      .zip(keys)
      .map(|(&position, key)| {
        let placeholder = document.create_element(LIST_CELL_TAG);
        document.set_attribute(placeholder, PLACEHOLDER_ATTRIBUTE, "");
        if let Some(key) = key {
          document.set_attribute(placeholder, ITEM_KEY, key);
        }
        let at = child_position(position, children.len());
        document.insert_before(list, placeholder, at.map(|at| children[at]));
        match at {
          Some(at) => children.insert(at, placeholder),
          None => children.push(placeholder),
        }
        placeholder
      })
      .collect(),
  )
}

pub fn is_placeholder(node: &Node) -> bool {
  node.tag_name() == Some(LIST_CELL_TAG) && node.attribute(PLACEHOLDER_ATTRIBUTE).is_some()
}

pub fn release_placeholder(
  document: &mut Document,
  function: &str,
  node: NodeId,
) -> Result<(), String> {
  validate_removable(document, function, node)?;
  validate_live_element(document, function, node)?;
  if !document.get(node).is_some_and(is_placeholder)
    || element_children(document, node).next().is_some()
  {
    return Err(format!(
      "{function} frees only a list's placeholder: a list-item carrying \
             l-list-placeholder with no element children"
    ));
  }
  document.drop_element(node);
  Ok(())
}

pub(crate) fn rendered_scroll_box(document: &Document, scroller: NodeId) -> Option<ScrollBox> {
  document
    .generates_rendered_box(scroller)
    .then(|| document.scroll_box(scroller))
    .flatten()
}

pub(crate) fn rect_in_scroller(
  document: &Document,
  scroller: NodeId,
  child: NodeId,
) -> Option<Rect<f32>> {
  let layout = document.rounded_layout(child)?;
  let container = document.rounded_layout(scroller)?;
  Some(Rect::new(
    Point2D::new(
      layout.location.x - container.border.left,
      layout.location.y - container.border.top,
    ),
    Size2D::new(layout.size.width, layout.size.height),
  ))
}

fn relevance_span(document: &Document, scroller: NodeId, child: NodeId) -> Option<[f32; 4]> {
  let scroll_box = rendered_scroll_box(document, scroller)?;
  if !document.generates_rendered_box(child) {
    return None;
  }
  let (low, high) = document.scroll_relevance_window(scroller)?;
  let rect = rect_in_scroller(document, scroller, child)?;
  Some([
    high.x + scroll_box.scrollport.width - rect.min_x(),
    rect.max_x() - low.x,
    high.y + scroll_box.scrollport.height - rect.min_y(),
    rect.max_y() - low.y,
  ])
}

pub fn scroll_relevance_span(
  document: &Document,
  function: &str,
  scroller: NodeId,
  child: NodeId,
) -> Result<String, String> {
  validate_live_element(document, function, scroller)?;
  validate_live_element(document, function, child)?;
  let mut record = String::new();
  for value in relevance_span(document, scroller, child)
    .into_iter()
    .flatten()
  {
    write_record_field(&mut record, &value.to_string());
  }
  Ok(record)
}

fn child_position(position: f64, children: usize) -> Option<usize> {
  #[expect(
    clippy::cast_precision_loss,
    reason = "a child count is far inside f64's integers"
  )]
  let within = position >= 0.0 && position.fract() == 0.0 && position < children as f64;
  #[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "read only when it is a non-negative integer below the child count"
  )]
  let index = position as usize;
  within.then_some(index)
}

#[cfg(test)]
mod tests {
  use crate::link::NodeId;
  use crate::lynx::test_support::{child, document, element_under};

  #[test]
  fn a_replacement_may_keep_old_elements() {
    let cases: [(&[usize], &[usize], &[usize]); 9] = [
      (&[3, 2, 1], &[1, 2, 3], &[0, 3, 2, 1, 4]),
      (&[1, 5], &[1, 2, 3], &[0, 1, 5, 4]),
      (&[1, 2, 3], &[1, 2, 3], &[0, 1, 2, 3, 4]),
      (&[5, 3], &[1, 2, 3], &[0, 5, 3, 4]),
      (&[2, 1], &[1], &[0, 2, 1, 3, 4]),
      (&[4, 1], &[1], &[0, 4, 1, 2, 3]),
      (&[2], &[3, 1], &[0, 2, 4]),
      (&[4], &[4], &[0, 1, 2, 3, 4]),
      (&[], &[1, 2], &[0, 3, 4]),
    ];
    for (new, old, expected) in cases {
      let mut document = document();
      let parent = child(&mut document, "view", "");
      let mut nodes: Vec<NodeId> = (0..5)
        .map(|_| element_under(&mut document, parent, "view", ""))
        .collect();
      nodes.push(document.create_element("view"));
      let ids = |numbers: &[usize]| -> Vec<NodeId> {
        numbers.iter().map(|&number| nodes[number]).collect()
      };
      assert_eq!(
        super::replace_elements(&mut document, "f", &ids(new), &ids(old)),
        Ok(Some(parent)),
        "{new:?} for {old:?}"
      );
      assert_eq!(
        document.get(parent).unwrap().child_ids(),
        ids(expected),
        "{new:?} for {old:?}"
      );
    }
  }

  #[test]
  fn a_refused_replacement_changes_nothing() {
    let mut document = document();
    let parent = child(&mut document, "view", "");
    let nodes = [(); 2].map(|()| element_under(&mut document, parent, "view", ""));
    let refused = super::replace_elements(&mut document, "f", &[nodes[0], parent], &nodes);
    assert_eq!(
      refused,
      Err("f cannot create an element-tree cycle".to_owned())
    );
    assert_eq!(document.get(parent).unwrap().child_ids(), nodes);
  }
}
