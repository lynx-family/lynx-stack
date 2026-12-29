// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! An opt-in list of the elements whose computed style a flush changed, for a
//! consumer that mirrors computed values elsewhere and must not walk the whole
//! document to find what to forward.
//!
//! The harvest that follows every style flush already visits each restyled
//! element and computes its `StyleDamage`, whichever caller asked for the
//! flush, so the list is filled there. The kinds are the distinctions `StyleDamage` already
//! draws (relayout, paint only, the rest), an element's first style, and
//! `Declarations`: no damage and another rule node than before, so the
//! element matches other declarations and no value that draws or lays out
//! differs. An element restyled only because
//! what it could inherit changed keeps its rule node and, with no damage, is
//! not listed. A changed custom property is damage to stylo (`REPAINT`), so
//! each element that inherits it is listed as `Paint`. A node restyled
//! several times before a take is listed once, with the widest of its kinds.

use rustc_hash::FxHashMap;

use crate::style::damage::StyleDamage;
use crate::tree::document::{Document, NodeId};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum StyleChange {
  Declarations,
  Paint,
  Visual,
  Layout,
  Initial,
}

impl StyleChange {
  pub(crate) fn of(damage: Option<StyleDamage>, first: bool, rules_changed: bool) -> Option<Self> {
    if first {
      return Some(Self::Initial);
    }
    let Some(damage) = damage else {
      return rules_changed.then_some(Self::Declarations);
    };
    Some(if damage.needs_relayout() {
      Self::Layout
    } else if damage.is_paint_only() {
      Self::Paint
    } else {
      Self::Visual
    })
  }
}

impl Document {
  pub fn start_style_change_reporting(&mut self) {
    self.output.style_changes.get_or_insert_with(Vec::new);
  }

  #[must_use]
  pub fn take_style_changes(&mut self) -> Vec<(NodeId, StyleChange)> {
    let Some(pending) = self.output.style_changes.as_mut() else {
      return Vec::new();
    };
    if pending.is_empty() {
      return Vec::new();
    }
    let pending = std::mem::take(pending);
    let mut at: FxHashMap<NodeId, usize> =
      FxHashMap::with_capacity_and_hasher(pending.len(), rustc_hash::FxBuildHasher);
    let mut changes: Vec<(NodeId, StyleChange)> = Vec::with_capacity(pending.len());
    for (node, change) in pending {
      if self.get(node).is_none() {
        continue;
      }
      if let Some(&index) = at.get(&node) {
        changes[index].1 = changes[index].1.max(change);
      } else {
        at.insert(node, changes.len());
        changes.push((node, change));
      }
    }
    changes
  }

  #[inline(never)]
  pub(crate) fn record_style_change(
    &mut self,
    node: NodeId,
    damage: Option<StyleDamage>,
    first: bool,
    rules_changed: bool,
  ) {
    let Some(change) = StyleChange::of(damage, first, rules_changed) else {
      return;
    };
    if !self
      .get(node)
      .is_some_and(|node| node.is_element() && !node.is_generated_box())
    {
      return;
    }
    if let Some(pending) = self.output.style_changes.as_mut() {
      pending.push((node, change));
    }
  }
}

#[cfg(test)]
mod tests {
  use super::StyleChange;
  use crate::test_common::Doc;
  use crate::tree::document::DOCUMENT_ELEMENT_NODE_ID;

  #[test]
  fn reporting_lists_restyled_elements_by_kind() {
    let mut doc = Doc::with_css(
      "page { display: flex; } view { display: flex; width: 10px; height: 10px; }
             .red { color: red; } .wide { width: 20px; }
             .red-again { color: red; }",
    );
    let first = doc.el(doc.root, "view");
    let second = doc.el(doc.root, "view");
    let text = doc.dom.create_text_node("t");
    doc.dom.append_child(first, text);
    assert_eq!(doc.dom.take_style_changes(), []);
    doc.dom.start_style_change_reporting();
    doc.flush();
    let mut initial = doc.dom.take_style_changes();
    initial.sort_by_key(|(id, _)| id.to_bits());
    assert_eq!(
      initial,
      vec![
        (DOCUMENT_ELEMENT_NODE_ID, StyleChange::Initial),
        (first, StyleChange::Initial),
        (second, StyleChange::Initial),
      ]
    );
    doc.flush();
    assert_eq!(doc.dom.take_style_changes(), []);

    doc.add_class(first, "red");
    doc.flush();
    assert_eq!(
      doc.dom.take_style_changes(),
      vec![(first, StyleChange::Paint)]
    );

    doc.add_class(second, "wide");
    doc.flush();
    doc.add_class(second, "red");
    doc.flush();
    assert_eq!(
      doc.dom.take_style_changes(),
      vec![(second, StyleChange::Layout)],
      "two restyles before a take are one entry of the wider kind"
    );

    doc.dom.set_inline_style(second, "scroll-snap-type: none");
    doc.flush();
    assert_eq!(
      doc.dom.take_style_changes(),
      vec![(second, StyleChange::Declarations)],
      "a declaration of the value the element had"
    );

    doc.add_class(second, "red-again");
    doc.flush();
    assert_eq!(
      doc.dom.take_style_changes(),
      vec![(second, StyleChange::Declarations)],
      "another rule with the values the element had"
    );

    for (declared, descendants) in [
      ("--theme: 1", Some(StyleChange::Paint)),
      ("--theme: 1; color: blue", None),
    ] {
      doc.dom.set_inline_style(doc.root, declared);
      doc.flush();
      let changes = doc.dom.take_style_changes();
      for node in [first, second] {
        let found = changes.iter().find(|(id, _)| *id == node);
        assert_eq!(found.map(|(_, change)| *change), descendants, "{declared}");
      }
    }

    doc.remove_class(first, "red");
    doc.flush();
    doc.dom.drop_element(first);
    assert_eq!(doc.dom.take_style_changes(), []);
  }

  #[test]
  fn kinds_follow_the_damage() {
    assert_eq!(StyleChange::of(None, false, false), None);
    assert_eq!(
      StyleChange::of(None, false, true),
      Some(StyleChange::Declarations)
    );
    assert_eq!(
      StyleChange::of(None, true, true),
      Some(StyleChange::Initial)
    );
    assert!(StyleChange::Declarations < StyleChange::Paint);
    assert!(StyleChange::Paint < StyleChange::Visual);
    assert!(StyleChange::Layout < StyleChange::Initial);
  }
}
