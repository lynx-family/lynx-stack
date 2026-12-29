// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! When the `content-visibility: auto` rendering update runs, and over which
//! boxes ([`Document::layout_with_relevance`]).
//!
//! The visual order a pass reads holds only the boxes that can have changed
//! and their ancestors. What a later
//! pass asked is asked once more at the next call, because `Freshness` may
//! have kept an answer from taking effect.
//!
//! [`RelevanceReads`] is which `auto` boxes a layout or a scroll could have
//! made relevant or not since the last update. Rounding writes every box whose
//! place on the page can have changed (`layout::boxes`), so the `auto` ones
//! among those, the ones under a scroller that moved and the ones under an
//! element whose restyle is not paint-only are all of them. `auto` boxes are
//! filed by box parent, so a scroll finds a list's rows from the list instead
//! of asking every row where it is.

use euclid::default::Size2D;
use rustc_hash::{FxHashMap, FxHashSet};
use smallvec::SmallVec;

use super::relevance::RELEVANCE_PASSES;
use crate::layout::{box_parent, is_auto_content_visibility};
use crate::tree::document::{Document, NodeId};
use crate::tree::node::Node;

#[derive(Debug, Default)]
pub(crate) struct RelevanceReads {
  pub(crate) written: Vec<NodeId>,
  pub(crate) moved: FxHashSet<NodeId>,
  pub(crate) viewport: Option<(Size2D<f32>, f32)>,
  pub(crate) focused: Option<NodeId>,
  parents: FxHashMap<NodeId, NodeId>,
  rows: FxHashMap<NodeId, FxHashSet<NodeId>>,
}

impl RelevanceReads {
  pub(crate) fn reading(written: Vec<NodeId>) -> Self {
    Self {
      written,
      ..Self::default()
    }
  }

  pub(crate) fn file(&mut self, id: NodeId, parent: NodeId) {
    match self.parents.insert(id, parent) {
      Some(old) if old == parent => return,
      Some(old) => self.unfile(id, old),
      None => {}
    }
    self.rows.entry(parent).or_default().insert(id);
  }

  pub(crate) fn forget(&mut self, id: NodeId) {
    if let Some(parent) = self.parents.remove(&id) {
      self.unfile(id, parent);
    }
  }

  fn unfile(&mut self, id: NodeId, parent: NodeId) {
    if let Some(rows) = self.rows.get_mut(&parent) {
      rows.remove(&id);
      if rows.is_empty() {
        self.rows.remove(&parent);
      }
    }
  }

  pub(crate) fn is_filed(&self, id: NodeId) -> bool {
    self.parents.contains_key(&id)
  }

  pub(crate) fn filed(&self) -> impl Iterator<Item = NodeId> + '_ {
    self.parents.keys().copied()
  }

  pub(crate) fn groups(&self) -> impl Iterator<Item = (NodeId, &FxHashSet<NodeId>)> + '_ {
    self.rows.iter().map(|(&parent, rows)| (parent, rows))
  }
}

impl Document {
  pub fn layout_with_relevance(&mut self) -> bool {
    self.read_relevance_changes();
    self.layout();
    if self.scroll_to_initial_targets() {
      self.layout();
    }
    let asked = self.take_relevance_candidates();
    if asked.is_empty() {
      return false;
    }
    let mut asked_again: FxHashSet<NodeId> = FxHashSet::default();
    let mut visual = std::mem::take(&mut self.visual);
    self.build_visual_order(&mut visual, &asked);
    let mut builds = 1;
    let mut owed = false;
    while self.determine_relevance(&mut visual) {
      self.layout();
      let written = self.take_relevance_candidates();
      asked_again.extend(&written);
      self.build_visual_order(&mut visual, &written);
      builds += 1;
      if builds == RELEVANCE_PASSES {
        owed = self.relevance_pending(&mut visual);
        break;
      }
    }
    self.arenas_mut().settle_relevance();
    self.visual = visual;
    if let Some(reads) = self
      .layout_state_mut()
      .output
      .relevance_reads
      .as_deref_mut()
    {
      reads.written.extend(asked_again);
    }
    owed
  }

  fn read_relevance_changes(&mut self) {
    if self.layout_state().output.relevance_reads.is_some() {
      return;
    }
    let arenas = self.arenas();
    let written = arenas
      .ids()
      .filter(|&id| arenas.get(id).is_some_and(is_auto_content_visibility))
      .collect();
    self.layout_state_mut().output.relevance_reads =
      Some(Box::new(RelevanceReads::reading(written)));
  }

  fn take_relevance_candidates(&mut self) -> FxHashSet<NodeId> {
    let Some(mut reads) = self.layout_state_mut().output.relevance_reads.take() else {
      return FxHashSet::default();
    };
    let mut asked = FxHashSet::default();
    for id in std::mem::take(&mut reads.written) {
      if let Some(node) = self.get(id) {
        reads.file(id, box_parent(node).map_or(id, Node::id));
        asked.insert(id);
      }
    }
    let device = self.device();
    let viewport = Some((
      device.viewport_size().to_untyped(),
      device.device_pixel_ratio().get(),
    ));
    let resized = std::mem::replace(&mut reads.viewport, viewport) != viewport;
    let anchored = !reads.moved.is_empty() && !self.layout_state().anchored.is_empty();
    if resized || anchored {
      asked.extend(reads.filed());
    } else if !reads.moved.is_empty() {
      let mut under = FxHashMap::default();
      for (parent, rows) in reads.groups() {
        if self.is_under(parent, &reads.moved, &mut under) {
          asked.extend(rows);
        }
      }
      asked.extend(reads.moved.iter().copied().filter(|&id| reads.is_filed(id)));
    }
    reads.moved.clear();
    let focused = self.focused();
    let blurred = std::mem::replace(&mut reads.focused, focused);
    if blurred != focused {
      for host in [blurred, focused].into_iter().flatten() {
        let mut current = self.get(host);
        while let Some(node) = current {
          if reads.is_filed(node.id()) {
            asked.insert(node.id());
          }
          current = node.flat_parent();
        }
      }
    }
    asked.retain(|&id| {
      let auto = self.get(id).is_some_and(is_auto_content_visibility);
      if !auto {
        reads.forget(id);
      }
      auto
    });
    self.layout_state_mut().output.relevance_reads = Some(reads);
    asked
  }

  fn is_under(
    &self,
    id: NodeId,
    moved: &FxHashSet<NodeId>,
    known: &mut FxHashMap<NodeId, bool>,
  ) -> bool {
    let mut path = SmallVec::<[NodeId; 16]>::new();
    let mut current = Some(id);
    let mut answer = false;
    while let Some(at) = current {
      if let Some(&found) = known.get(&at) {
        answer = found;
        break;
      }
      path.push(at);
      if moved.contains(&at) {
        answer = true;
        break;
      }
      current = self.get(at).and_then(Node::flat_parent_id);
    }
    known.extend(path.into_iter().map(|at| (at, answer)));
    answer
  }
}

#[cfg(test)]
mod tests {
  use euclid::default::Vector2D;

  use crate::test_common::Doc;
  use crate::tree::document::NodeId;

  fn lists() -> (Doc, [NodeId; 2], [Vec<NodeId>; 2]) {
    let mut doc = Doc::with_css(
      "page { display: flex; flex-direction: column; width: 400px; height: 300px; }
             view { display: flex; flex-direction: column; flex: none; }
             .list { overflow: scroll; width: 200px; height: 100px; }
             .row { content-visibility: auto; contain-intrinsic-size: 200px 20px; }
             .cell { width: 10px; height: 20px; }",
    );
    let root = doc.root;
    let lists = [0, 1].map(|_| doc.el(root, "view.list"));
    let rows = lists.map(|list| {
      (0..40)
        .map(|_| {
          let row = doc.el(list, "view.row");
          doc.el(row, "view.cell");
          row
        })
        .collect::<Vec<_>>()
    });
    (doc, lists, rows)
  }

  fn settle(doc: &mut Doc) {
    while doc.dom.layout_with_relevance() {}
    assert!(!doc.dom.layout_with_relevance());
  }

  #[test]
  fn a_scroll_asks_the_rows_of_the_scroller_that_moved() {
    let (mut doc, lists, rows) = lists();
    settle(&mut doc);
    assert!(doc.dom.take_relevance_candidates().is_empty());
    doc.dom.scroll_to(lists[1], Vector2D::new(0.0, 300.0));
    doc.dom.layout();
    let asked = doc.dom.take_relevance_candidates();
    assert_eq!(asked.len(), rows[1].len());
    assert!(rows[1].iter().all(|row| asked.contains(row)));
    let mut visual = crate::visual::VisualState::default();
    doc.dom.build_visual_order(&mut visual, &asked);
    assert_eq!(visual.order.auto_boxes.len(), 40);
    assert_eq!(
      visual.order.slots.len(),
      1,
      "the other list is not in the visual order"
    );
  }

  #[test]
  fn a_layout_asks_the_rows_it_wrote_and_a_paint_change_asks_none() {
    let (mut doc, _, rows) = lists();
    settle(&mut doc);
    doc.set_inline(rows[0][38], "contain-intrinsic-size: 200px 30px");
    doc.dom.layout();
    let asked = doc.dom.take_relevance_candidates();
    assert!(asked.contains(&rows[0][38]) && asked.contains(&rows[0][39]));
    assert_eq!(asked.len(), rows[0].len(), "the other list is not laid out");
    doc.set_inline(rows[0][37], "background-color: red");
    doc.dom.layout();
    assert!(doc.dom.take_relevance_candidates().is_empty());
  }

  #[test]
  fn a_transform_asks_the_rows_below_it() {
    let (mut doc, lists, rows) = lists();
    doc.dom.layout_with_relevance();
    doc.set_inline(lists[0], "transform: translateY(5000px)");
    doc.dom.layout_with_relevance();
    let changes = doc.dom.take_content_visibility_changes();
    let skipped: Vec<_> = changes.iter().filter(|change| change.skipped).collect();
    assert_ne!(skipped.len(), 0);
    assert!(skipped.iter().all(|change| rows[0].contains(&change.node)));
  }

  #[test]
  fn a_removed_row_is_forgotten() {
    let (mut doc, _, rows) = lists();
    doc.dom.layout_with_relevance();
    doc.dom.drop_element(rows[0][0]);
    let reads = doc
      .dom
      .layout_state()
      .output
      .relevance_reads
      .as_deref()
      .unwrap();
    assert!(!reads.is_filed(rows[0][0]));
    assert_eq!(reads.filed().count(), 79);
  }
}
