// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The platform tree: the elements of the document that have a box, each
//! under the nearest flat-tree ancestor that has one, a component's shadow
//! boxes included, and the ops that keep the main thread's copy equal.
//!
//! An element gets a platform node when it has a layout box (`has_node`), and
//! its platform parent is `layout_box_parent`; text nodes, `raw-text`, inline
//! text, `display: contents` and `display: none` subtrees and generated boxes
//! have none. Neither has an unbuilt cell of a list, though it has a box
//! (`is_left_out`): it draws nothing, and the list's extent and the built
//! rows' places are sent without it. A
//! node whose box went because an ancestor skips its contents is kept as it is
//! (`keeps`, `Record::skipped`), with a typed value or an offset in it.
//!
//! In skipped contents removals and attributes are sent at once. What only
//! layout decides (new nodes, order, geometry, style, text) waits: when a
//! kept node has a box again it is `revealed` and compared with what was last
//! sent, so an unchanged subtree costs no op.
//!
//! A flush visits only what may have changed: the boxes of the box report
//! (`take_layout_box_changes`) and the operations log's insertions, removals and
//! frees. The children of the platform parents whose list may
//! differ are read again, by a walk that stops at every box.
//!
//! Ops come out in an order the applier can apply one by one: nodes without a
//! box are destroyed last. Children are inserted from the last to the first,
//! each before its next sibling, only where the record differs.
//!
//! A scroll container's `SetLayout` also carries its scrollable extent, so
//! every changed, created, moved or re-read node walks up its platform
//! ancestors, each visited once per flush, to the containers to compare again.
//!
//! A border width is sent in whole device pixels, as the browser floors it.
//!
//! An element in the top layer has the document (`NodeId::DOCUMENT`) as its
//! platform parent, which stands for the view's own layer (`ops::NONE`). No
//! report names the entries or their order, so every flush compares them.
//!
//! `position: fixed` (`fixed_containing_block`) is in `SetLayout`'s flags:
//! the rectangle is against the padding box of the fixed containing block,
//! which is one in the browser too, since `style.rs` forwards every cause.
//!
//! A node with children is `contained` (`contain: size layout`) unless it is
//! the page root or has a blocker below it: a fixed box, which would be placed
//! against it, or a box with a `z-index`, which would be ordered inside it.
//! `Record::blockers` counts them. A change of the tree or of a node's own
//! `fixed` and `stacked` is added to every ancestor's count, and a node whose
//! answer may have changed is `uncertain` until `update_layouts` compares it.
//! A skipped node counts as what was last sent of it, which the browser still
//! has, and is read again when it is revealed.

use rustc_hash::{FxHashMap, FxHashSet};
use web_core_engine::link::layout::FixedContainingBlock;
use web_core_engine::link::stylo::values::computed::Display;
use web_core_engine::link::{Document, Node, NodeId, Rect, Vector2D};
use web_core_engine::lynx::LynxDocument;
use web_core_engine::lynx::page::element::is_placeholder;

use super::attributes;
use super::ids::WireIds;
use super::kind::kind_of;
use super::text_field::control_layout;
use crate::ops::{Edges, Layout, NONE, OpWriter, Placement};

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Sent {
  pub(crate) layout: Layout,
  pub(crate) placement: Placement,
}

#[derive(Debug, Default)]
pub(crate) struct Record {
  pub(crate) parent: Option<NodeId>,
  pub(crate) children: Vec<NodeId>,
  sent: Option<Sent>,
  skipped: bool,
  fixed: bool,
  stacked: bool,
  blockers: usize,
}

impl Record {
  fn blocks(&self) -> bool {
    self.fixed || self.stacked
  }

  fn weight(&self) -> usize {
    self.blockers + usize::from(self.blocks())
  }
}

#[derive(Debug, Default)]
pub(crate) struct PlatformTree {
  records: FxHashMap<NodeId, Record>,
  root: Option<NodeId>,
  changed_unseen: FxHashSet<NodeId>,
  uncertain: Vec<NodeId>,
}

#[derive(Debug, Default)]
pub(crate) struct Changes {
  pub(crate) check: Vec<NodeId>,
  pub(crate) parents: Vec<NodeId>,
}

#[derive(Debug, Default)]
pub(crate) struct Reconciled {
  pub(crate) created: Vec<NodeId>,
  pub(crate) revealed: Vec<NodeId>,
  pub(crate) hidden: Vec<NodeId>,
  pub(crate) reread: Vec<NodeId>,
  pub(crate) destroyed: Vec<NodeId>,
}

fn depth(document: &Document, id: NodeId) -> usize {
  let mut depth = 0;
  let mut current = document.get(id).and_then(Node::flat_parent_id);
  while let Some(parent) = current {
    depth += 1;
    current = document.get(parent).and_then(Node::flat_parent_id);
  }
  depth
}

fn has_display(document: &Document, id: NodeId, display: Display) -> bool {
  document
    .get(id)
    .and_then(Node::computed_style)
    .is_some_and(|style| *style.get_box().get_display() == display)
}

fn has_z_index(document: &Document, id: NodeId) -> bool {
  document
    .get(id)
    .and_then(Node::computed_style)
    .is_some_and(|style| !style.get_z_index().is_auto())
}

pub(crate) fn has_node(document: &Document, id: NodeId) -> bool {
  document.has_layout_box(id) && !document.get(id).is_some_and(is_left_out)
}

pub(crate) fn is_left_out(node: &Node) -> bool {
  is_placeholder(node)
}

fn holds_nodes(document: &Document, id: NodeId) -> bool {
  id == NodeId::DOCUMENT || has_node(document, id)
}

pub(crate) fn platform_parent(document: &Document, id: NodeId) -> Option<NodeId> {
  if document.in_top_layer(id) {
    Some(NodeId::DOCUMENT)
  } else {
    document.layout_box_parent(id)
  }
}

pub(crate) fn top_layer(document: &Document) -> Vec<NodeId> {
  document
    .top_layer()
    .map(web_core_engine::link::TopLayerEntry::element)
    .filter(|id| has_node(document, *id))
    .collect()
}

fn wire_of(ids: &WireIds, id: NodeId) -> u32 {
  if id == NodeId::DOCUMENT {
    NONE
  } else {
    ids.get(id).expect("a recorded node has a number")
  }
}

fn platform_children(document: &Document, parent: NodeId, out: &mut Vec<NodeId>) {
  if parent == NodeId::DOCUMENT {
    out.extend(top_layer(document));
    return;
  }
  let Some(node) = document.get(parent) else {
    return;
  };
  for &child in node.flat_children() {
    let Some(child_node) = document.get(child) else {
      continue;
    };
    if !child_node.is_element() || is_left_out(child_node) {
      continue;
    }
    if document.in_top_layer(child) {
      continue;
    }
    if document.has_layout_box(child) {
      out.push(child);
    } else if !has_display(document, child, Display::None) {
      platform_children(document, child, out);
    }
  }
}

pub(crate) fn whole_device_pixels(width: f32, ratio: f32) -> f32 {
  let count = (width * ratio).round();
  let css = count / ratio;
  if f64::from(css) * f64::from(ratio) < f64::from(count) {
    css.next_up()
  } else {
    css
  }
}

pub(super) fn insets(document: &LynxDocument, id: NodeId) -> Option<(Edges, Edges)> {
  let rounded = document.rounded_layout(id)?;
  let ratio = document.device_pixel_ratio();
  let border = |width: f32| whole_device_pixels(width, ratio);
  let padding = Edges {
    top: rounded.padding.top,
    right: rounded.padding.right,
    bottom: rounded.padding.bottom,
    left: rounded.padding.left,
  };
  let border = Edges {
    top: border(rounded.border.top),
    right: border(rounded.border.right),
    bottom: border(rounded.border.bottom),
    left: border(rounded.border.left),
  };
  Some((padding, border))
}

fn below_the_top_layer(document: &Document, id: NodeId) -> bool {
  document.top_layer().next().is_some()
    && std::iter::successors(document.layout_box_parent(id), |id| {
      document.layout_box_parent(*id)
    })
    .any(|id| document.in_top_layer(id))
}

fn placed(
  document: &Document,
  id: NodeId,
  parent: Option<NodeId>,
  root: Option<NodeId>,
) -> Option<(Rect<f32>, bool)> {
  if parent == Some(NodeId::DOCUMENT) {
    return Some((document.layout_box_rect(id, None)?, false));
  }
  match document.fixed_containing_block(id) {
    Some(FixedContainingBlock::Element(block)) => {
      Some((document.layout_box_rect(id, Some(block))?, true))
    }
    Some(FixedContainingBlock::Viewport) if parent.is_some() => {
      let rect = document.layout_box_rect(id, None)?;
      if below_the_top_layer(document, id) {
        return Some((rect, true));
      }
      let root = root?;
      let root_rect = document.layout_box_rect(root, None)?;
      let root_border = document.rounded_layout(root)?.border;
      let origin = root_rect.origin + Vector2D::new(root_border.left, root_border.top);
      Some((
        Rect::new((rect.origin - origin).to_point(), rect.size),
        true,
      ))
    }
    _ => Some((document.layout_box_rect(id, parent)?, false)),
  }
}

pub(crate) fn layout_of(
  document: &LynxDocument,
  id: NodeId,
  parent: Option<NodeId>,
  root: Option<NodeId>,
) -> Option<Sent> {
  let (padding, border) = insets(document, id)?;
  let (rect, fixed) = placed(document, id, parent, root)?;
  let own = Sent {
    layout: Layout {
      x: rect.origin.x,
      y: rect.origin.y,
      width: rect.size.width,
      height: rect.size.height,
      padding,
      border,
    },
    placement: Placement {
      fixed,
      contained: false,
      scroll_extent: document
        .scroll_box(id)
        .map(|scroll| (scroll.scroll_size.width, scroll.scroll_size.height)),
    },
  };
  Some(control_layout(document, id, own))
}

pub(crate) struct Output<'a> {
  pub(crate) writer: &'a mut OpWriter,
  pub(crate) ids: &'a mut WireIds,
}

impl PlatformTree {
  pub(crate) fn contains(&self, id: NodeId) -> bool {
    self.records.contains_key(&id)
  }

  pub(crate) fn holders_of(&self, document: &Document, id: NodeId, out: &mut Vec<NodeId>) {
    let mut current = Some(id);
    let mut held = false;
    while let Some(node) = current {
      let boxed = document.has_layout_box(node);
      if boxed || (self.contains(node) && !held) {
        out.push(node);
        held = true;
      }
      if boxed {
        return;
      }
      current = document.get(node).and_then(Node::flat_parent_id);
    }
  }

  pub(crate) fn nearest_above(&self, document: &Document, above: Option<NodeId>) -> Option<NodeId> {
    std::iter::successors(above, |id| document.get(*id)?.flat_parent_id())
      .find(|id| self.contains(*id))
  }

  pub(crate) fn shows(&self, id: NodeId) -> bool {
    self.records.get(&id).is_some_and(|record| !record.skipped)
  }

  #[cfg(test)]
  pub(crate) fn shown(&self) -> impl Iterator<Item = NodeId> + '_ {
    let shown = self.records.iter().filter(|(_, record)| !record.skipped);
    shown.map(|(id, _)| *id)
  }

  pub(crate) fn root(&self) -> Option<NodeId> {
    self.root
  }

  pub(crate) fn len(&self) -> usize {
    self
      .records
      .len()
      .saturating_sub(usize::from(self.contains(NodeId::DOCUMENT)))
  }

  pub(crate) fn parent_of(&self, id: NodeId) -> Option<NodeId> {
    self.records.get(&id).and_then(|record| record.parent)
  }

  pub(crate) fn children_of(&self, id: NodeId) -> &[NodeId] {
    self
      .records
      .get(&id)
      .map_or(&[], |record| record.children.as_slice())
  }

  fn is_contained(&self, id: NodeId) -> bool {
    id != NodeId::DOCUMENT
      && self.root != Some(id)
      && self
        .records
        .get(&id)
        .is_some_and(|record| !record.children.is_empty() && record.blockers == 0)
  }

  fn recount_above(&mut self, first: Option<NodeId>, before: usize, now: usize) {
    if before == now {
      return;
    }
    let mut current = first;
    while let Some(id) = current {
      let Some(record) = self.records.get_mut(&id) else {
        return;
      };
      let held = record.blockers;
      record.blockers = held + now - before;
      if (held == 0) != (record.blockers == 0) {
        self.uncertain.push(id);
      }
      current = record.parent;
    }
  }

  fn set_parent(&mut self, id: NodeId, parent: Option<NodeId>) {
    let Some(record) = self.records.get_mut(&id) else {
      return;
    };
    let weight = record.weight();
    let left = std::mem::replace(&mut record.parent, parent);
    self.recount_above(left, weight, 0);
    self.recount_above(parent, 0, weight);
  }

  fn set_blocking(&mut self, id: NodeId, fixed: bool, stacked: bool) {
    let Some(record) = self.records.get_mut(&id) else {
      return;
    };
    let before = usize::from(record.blocks());
    (record.fixed, record.stacked) = (fixed, stacked);
    let now = usize::from(record.blocks());
    let parent = record.parent;
    self.recount_above(parent, before, now);
  }

  pub(crate) fn reconcile(
    &mut self,
    document: &LynxDocument,
    mut changes: Changes,
    out: &mut Output<'_>,
  ) -> Reconciled {
    let root = NodeId::DOCUMENT_ELEMENT;
    self.note_top_layer(document, &mut changes);
    let mut hidden = Vec::new();
    let (parents, mut orphans, revealed) = self.affected_parents(document, changes, &mut hidden);
    let ordered = self.ordered_parents(document, parents);
    let mut lists = self.reread(document, &ordered, out, &mut orphans);

    let mut created = Vec::new();
    if has_node(document, root) && !self.records.contains_key(&root) {
      self.create(document, root, out);
      created.push(root);
    }
    let read: FxHashSet<NodeId> = ordered.iter().copied().collect();
    let mut at = 0;
    while at < lists.len() {
      let (parent, list) = &lists[at];
      let first = created.len();
      for &node in std::iter::once(parent).chain(list) {
        if has_node(document, node) && !self.records.contains_key(&node) {
          self.create(document, node, out);
          created.push(node);
        }
      }
      for &node in &created[first..] {
        let mut list = Vec::new();
        if !read.contains(&node) && !document.skips_contents(node) {
          platform_children(document, node, &mut list);
        }
        if !list.is_empty() {
          lists.push((node, list));
        }
      }
      at += 1;
    }
    for (parent, list) in &lists {
      if self.records.contains_key(parent) {
        self.place(*parent, list, out);
      }
    }
    if self.root.is_none() && self.records.contains_key(&root) {
      self.root = Some(root);
      out
        .writer
        .set_root(out.ids.get(root).expect("the root has a number"));
    }
    let mut destroyed = Vec::new();
    for orphan in orphans {
      self.destroy(document, orphan, out, &mut destroyed);
    }
    Reconciled {
      created,
      revealed,
      hidden,
      reread: ordered,
      destroyed,
    }
  }

  fn note_top_layer(&mut self, document: &LynxDocument, changes: &mut Changes) {
    let entries = top_layer(document);
    let shown = &self.records.entry(NodeId::DOCUMENT).or_default().children;
    if *shown != entries {
      changes.parents.push(NodeId::DOCUMENT);
      changes.check.extend(shown);
      changes.check.extend(entries);
    }
  }

  fn keeps(&self, document: &Document, id: NodeId) -> bool {
    let Some(parent) = self.parent_of(id) else {
      return false;
    };
    if has_display(document, id, Display::None)
      || has_display(document, id, Display::Contents)
      || document.get(id).is_some_and(is_left_out)
    {
      return false;
    }
    let flat_parent = |id: NodeId| document.get(id).and_then(Node::flat_parent_id);
    let mut above = flat_parent(id);
    while let Some(node) = above {
      if node == parent {
        return if has_node(document, node) {
          document.skips_contents(node)
        } else {
          self.keeps(document, node)
        };
      }
      if self.contains(node)
        || has_node(document, node)
        || has_display(document, node, Display::None)
      {
        return false;
      }
      above = flat_parent(node);
    }
    false
  }

  fn skip(&mut self, document: &Document, id: NodeId, hidden: &mut Vec<NodeId>) {
    let mut pending = vec![id];
    while let Some(id) = pending.pop() {
      if has_node(document, id) {
        continue;
      }
      if let Some(record) = self.records.get_mut(&id).filter(|record| !record.skipped) {
        record.skipped = true;
        hidden.push(id);
        pending.extend(&record.children);
      }
    }
  }

  fn reveal(
    &mut self,
    document: &Document,
    id: NodeId,
    parents: &mut FxHashSet<NodeId>,
    revealed: &mut Vec<NodeId>,
  ) {
    let mut pending = vec![id];
    while let Some(id) = pending.pop() {
      if let Some(record) = self.records.get_mut(&id).filter(|record| record.skipped)
        && has_node(document, id)
      {
        record.skipped = false;
        pending.extend(&record.children);
        revealed.push(id);
        parents.insert(id);
        parents.extend(record.parent);
        parents.extend(platform_parent(document, id));
      }
    }
  }

  fn affected_parents(
    &mut self,
    document: &Document,
    changes: Changes,
    hidden: &mut Vec<NodeId>,
  ) -> (FxHashSet<NodeId>, Vec<NodeId>, Vec<NodeId>) {
    let mut parents: FxHashSet<NodeId> = changes.parents.into_iter().collect();
    let mut checked: FxHashSet<NodeId> = FxHashSet::default();
    let mut orphans = Vec::new();
    let mut revealed = Vec::new();
    self.changed_unseen.retain(|&id| {
      let waits = has_node(document, id) && document.skips_contents(id);
      if !waits && document.get(id).is_some() {
        parents.insert(id);
      }
      waits
    });
    for id in changes.check {
      if !checked.insert(id) {
        continue;
      }
      let has = has_node(document, id);
      let desired = if has {
        platform_parent(document, id)
      } else {
        None
      };
      if has && desired.is_none() && id != NodeId::DOCUMENT_ELEMENT {
        continue;
      }
      let mut record = self.records.get(&id);
      if has {
        if record.is_some_and(|record| record.skipped) {
          self.reveal(document, id, &mut parents, &mut revealed);
          record = self.records.get(&id);
        }
      } else if self.keeps(document, id) {
        self.skip(document, id, hidden);
        continue;
      }
      match record {
        Some(record) if has => {
          if record.parent != desired {
            parents.extend(record.parent);
            parents.extend(desired);
          }
        }
        Some(record) => {
          parents.extend(record.parent);
          orphans.push(id);
        }
        None if has => parents.extend(desired),
        None => {}
      }
    }
    (parents, orphans, revealed)
  }

  fn ordered_parents(&self, document: &Document, parents: FxHashSet<NodeId>) -> Vec<NodeId> {
    let root = NodeId::DOCUMENT_ELEMENT;
    let mut ordered = Vec::new();
    let mut queued: FxHashSet<NodeId> = FxHashSet::default();
    let mut pending: Vec<NodeId> = parents.into_iter().collect();
    if has_node(document, root) && !self.records.contains_key(&root) {
      pending.push(root);
    }
    while let Some(parent) = pending.pop() {
      if !queued.insert(parent) {
        continue;
      }
      ordered.push(parent);
      if parent != root
        && has_node(document, parent)
        && !self.records.contains_key(&parent)
        && let Some(above) = platform_parent(document, parent)
      {
        pending.push(above);
      }
    }
    ordered.sort_by_cached_key(|id| (depth(document, *id), id.to_bits()));
    ordered
  }

  fn reread(
    &mut self,
    document: &Document,
    ordered: &[NodeId],
    out: &mut Output<'_>,
    orphans: &mut Vec<NodeId>,
  ) -> Vec<(NodeId, Vec<NodeId>)> {
    let mut lists = Vec::with_capacity(ordered.len());
    for &parent in ordered {
      let boxed = holds_nodes(document, parent);
      let skips = if parent == NodeId::DOCUMENT {
        false
      } else if boxed {
        document.skips_contents(parent)
      } else {
        self.keeps(document, parent)
      };
      let mut list = Vec::new();
      if skips {
        list.extend(
          self
            .children_of(parent)
            .iter()
            .filter(|child| has_node(document, **child) || self.keeps(document, **child)),
        );
        if boxed {
          self.changed_unseen.insert(parent);
        }
      } else if boxed {
        platform_children(document, parent, &mut list);
      }
      if let Some(record) = self.records.get_mut(&parent) {
        let parent_wire = wire_of(out.ids, parent);
        let keep: FxHashSet<NodeId> = list.iter().copied().collect();
        let mut removed = Vec::new();
        record.children.retain(|child| {
          let stays = keep.contains(child);
          if !stays {
            removed.push(*child);
          }
          stays
        });
        if record.children.is_empty() && !removed.is_empty() {
          self.uncertain.push(parent);
        }
        for child in removed {
          if boxed || skips {
            let child_wire = out.ids.get(child).expect("a recorded node has a number");
            out.writer.remove(parent_wire, child_wire);
          }
          self.set_parent(child, None);
          orphans.push(child);
        }
      }
      if !skips {
        lists.push((parent, list));
      }
    }
    lists
  }

  fn create(&mut self, document: &LynxDocument, id: NodeId, out: &mut Output<'_>) {
    let Some(node) = document.get(id) else {
      return;
    };
    let kind = kind_of(document, id);
    let wire = out.ids.assign(id);
    out.writer.create(wire, kind);
    attributes::write_all(document, node, wire, kind, out.writer);
    self.records.insert(id, Record::default());
  }

  fn place(&mut self, parent: NodeId, target: &[NodeId], out: &mut Output<'_>) {
    let parent_wire = wire_of(out.ids, parent);
    let current = std::mem::take(
      &mut self
        .records
        .get_mut(&parent)
        .expect("a placed parent is recorded")
        .children,
    );
    let mut placed: FxHashSet<NodeId> = FxHashSet::default();
    let mut unplaced = current.len();
    let mut before: Option<NodeId> = None;
    for &child in target.iter().rev() {
      while unplaced > 0 && placed.contains(&current[unplaced - 1]) {
        unplaced -= 1;
      }
      let in_place = unplaced > 0 && current[unplaced - 1] == child;
      if unplaced > 0 {
        placed.insert(child);
      }
      if !in_place {
        let previous_parent = self.records.get(&child).and_then(|record| record.parent);
        if let Some(other) = previous_parent.filter(|other| *other != parent)
          && let Some(record) = self.records.get_mut(&other)
        {
          record.children.retain(|id| *id != child);
          if record.children.is_empty() {
            self.uncertain.push(other);
          }
        }
        let child_wire = out.ids.get(child).expect("a placed child has a number");
        out.writer.insert(
          parent_wire,
          child_wire,
          before.and_then(|next| out.ids.get(next)),
        );
        if previous_parent != Some(parent) {
          self.set_parent(child, Some(parent));
        }
      }
      before = Some(child);
    }
    if current.is_empty() && !target.is_empty() {
      self.uncertain.push(parent);
    }
    self
      .records
      .get_mut(&parent)
      .expect("a placed parent is recorded")
      .children = target.to_vec();
  }

  fn destroy(
    &mut self,
    document: &Document,
    id: NodeId,
    out: &mut Output<'_>,
    destroyed: &mut Vec<NodeId>,
  ) {
    let Some(record) = self.records.get(&id) else {
      return;
    };
    if record.parent.is_some() || has_node(document, id) {
      return;
    }
    let record = self.records.remove(&id).expect("checked above");
    if let Some(wire) = out.ids.get(id) {
      out.writer.destroy(wire);
    }
    if self.root == Some(id) {
      self.root = None;
    }
    destroyed.push(id);
    for child in record.children {
      if let Some(child_record) = self.records.get_mut(&child) {
        child_record.parent = None;
      }
      self.destroy(document, child, out, destroyed);
    }
  }

  pub(crate) fn scrollers_above(
    &self,
    document: &Document,
    changed: impl IntoIterator<Item = NodeId>,
  ) -> Vec<NodeId> {
    let mut visited: FxHashSet<NodeId> = FxHashSet::default();
    let mut scrollers = Vec::new();
    for start in changed {
      let mut current = Some(start);
      while let Some(id) = current {
        if !visited.insert(id) {
          break;
        }
        if id != NodeId::DOCUMENT
          && self.records.contains_key(&id)
          && document.is_scroll_container(id)
        {
          scrollers.push(id);
        }
        current = self.parent_of(id);
      }
    }
    scrollers
  }

  pub(crate) fn update_layouts(
    &mut self,
    document: &LynxDocument,
    candidates: impl IntoIterator<Item = NodeId>,
    restyled: impl IntoIterator<Item = NodeId>,
    out: &mut Output<'_>,
  ) -> Vec<NodeId> {
    let root = self.root;
    let mut read: Vec<(NodeId, Sent)> = Vec::new();
    let mut seen = FxHashSet::default();
    for id in candidates {
      if !seen.insert(id) {
        continue;
      }
      let Some(record) = self.records.get(&id).filter(|record| !record.skipped) else {
        continue;
      };
      let Some(sent) = layout_of(document, id, record.parent, root) else {
        continue;
      };
      self.set_blocking(id, sent.placement.fixed, has_z_index(document, id));
      read.push((id, sent));
    }
    for id in restyled {
      if let Some(record) = self.records.get(&id).filter(|record| !record.skipped) {
        self.set_blocking(id, record.fixed, has_z_index(document, id));
      }
    }
    for id in std::mem::take(&mut self.uncertain) {
      if let Some(record) = self.records.get(&id).filter(|record| !record.skipped)
        && let Some(sent) = record.sent
        && seen.insert(id)
      {
        read.push((id, sent));
      }
    }
    let mut changed: Vec<(u32, Sent, NodeId)> = Vec::new();
    for (id, mut sent) in read {
      sent.placement.contained = self.is_contained(id);
      if self.records[&id].sent != Some(sent) {
        let wire = out.ids.get(id).expect("a recorded node has a number");
        changed.push((wire, sent, id));
      }
    }
    changed.sort_by_key(|change| change.0);
    let placed = changed
      .into_iter()
      .map(|(wire, sent, id)| {
        out.writer.set_layout(wire, &sent.layout, sent.placement);
        if let Some(record) = self.records.get_mut(&id) {
          record.sent = Some(sent);
        }
        id
      })
      .collect();
    #[cfg(test)]
    self.assert_containment(document);
    placed
  }

  #[cfg(test)]
  fn assert_containment(&self, document: &LynxDocument) {
    fn count(
      tree: &PlatformTree,
      document: &LynxDocument,
      id: NodeId,
      reached: &mut FxHashSet<NodeId>,
    ) -> usize {
      assert!(reached.insert(id), "{id:?} is in the tree once");
      let record = &tree.records[&id];
      let mut blockers = 0;
      for &child in &record.children {
        let own = &tree.records[&child];
        assert_eq!(own.parent, Some(id), "the parent of {child:?}");
        let blocks = if own.skipped {
          own.blocks()
        } else {
          has_z_index(document, child)
            || layout_of(document, child, own.parent, tree.root)
              .is_some_and(|sent| sent.placement.fixed)
        };
        blockers += count(tree, document, child, reached) + usize::from(blocks);
      }
      assert_eq!(record.blockers, blockers, "the blockers below {id:?}");
      let contained = id != NodeId::DOCUMENT
        && tree.root != Some(id)
        && !record.children.is_empty()
        && blockers == 0;
      if let Some(sent) = record.sent.filter(|_| !record.skipped) {
        assert_eq!(sent.placement.contained, contained, "{id:?} is contained");
      }
      blockers
    }
    let mut reached = FxHashSet::default();
    for (&id, record) in &self.records {
      if record.parent.is_none() {
        count(self, document, id, &mut reached);
      }
    }
    assert_eq!(reached.len(), self.records.len(), "every record is reached");
  }

  pub(crate) fn forget_layout(&mut self, id: NodeId) {
    if let Some(record) = self.records.get_mut(&id) {
      record.sent = None;
    }
  }
}
