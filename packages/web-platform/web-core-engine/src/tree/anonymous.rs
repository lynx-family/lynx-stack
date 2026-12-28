// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Anonymous block boxes around loose text.
//!
//! Text outside a paragraph is laid out the way css-flexbox-1 §4 and
//! css-grid-1 §6 lay out the text children of a flex or grid container — the
//! rule css-grid-3's `grid-lanes` items follow, and the one the Lynx `linear`
//! and `relative` modes take too, having none of their own: each contiguous
//! sequence of it is wrapped in an anonymous block container, and a sequence
//! holding nothing but white space renders nothing at all. The container
//! lays its text out as a CSS inline formatting context, not as the Lynx
//! paragraph a Lynx text element lays out, whose Lynx semantics a CSS
//! anonymous box does not have.
//!
//! Each box is an element node in the arenas, as a `::backdrop` is
//! ([`crate::tree::top_layer`]), that is never in any child list, so no style
//! traversal, selector match or DOM walk reaches it, and no script handle
//! names it. Its parent link leads to the container, so every walk up from
//! the box reaches the container though the container does not list it. Its
//! children are the sources, whose own parent stays their DOM parent, which
//! keeps a run's style the style of the element the text is in. Its style is
//! built rather than cascaded ([`Document::anonymous_block_style`]): no rule
//! can select an anonymous box.
//!
//! Layout reads children through an override that puts each box where its
//! first source was, so no source reaches an item algorithm, and a text node
//! never lays out as an empty item that takes a `gap` and a grid cell.
//!
//! The boxes are re-derived after the style flush and after each animation
//! tick, because the derivation reads `display` and `content`, which only a
//! flush computes, and the box style inherits from the container's. A
//! mutation's record resolves to its item container then rather than when it
//! is made, because only then is every style it reads current. A derivation
//! reuses the container's boxes in order, so a box keeps its node, and its
//! cached layout where nothing it holds moved.
//!
//! A hit on an anonymous box targets its container: an event's path starts
//! at an element the embedder knows.
//!
//! A document whose text is all in paragraphs records nothing: it pays an
//! emptiness test per mutation and one flag test per `LayoutTree::children`
//! call.

use std::sync::LazyLock;

use rustc_hash::FxHashMap;
use stylo::LocalName;
use stylo::properties::{ComputedValues, StyleBuilder};
use stylo::servo::restyle_damage::ServoRestyleDamage;
use stylo::servo_arc::Arc;
use stylo::values::computed::ContentItem;

use crate::layout::paragraph::generated_content;
use crate::layout::{DisplayMode, display_mode};
use crate::tree::document::{Document, NodeId, TreeArenas};
use crate::tree::node::{Node, NodeFlags, StyleRefresh};

static ANONYMOUS_BOX: LazyLock<LocalName> = LazyLock::new(|| LocalName::from("::anonymous-box"));

#[derive(Debug, Default)]
pub(crate) struct AnonymousBoxes {
  pub(crate) containers: FxHashMap<NodeId, Generated>,
  layout_children: FxHashMap<NodeId, Override>,
  sources: FxHashMap<NodeId, Source>,
  pending: Vec<(NodeId, bool)>,
}

#[derive(Debug, Default)]
pub(crate) struct Generated {
  style: Option<(Arc<ComputedValues>, Arc<ComputedValues>)>,
  pub(crate) boxes: Vec<NodeId>,
  overridden: Vec<NodeId>,
  sources: Vec<NodeId>,
}

type Overrides = Vec<(NodeId, Box<[NodeId]>)>;

#[derive(Debug, Default)]
struct Taken {
  generated: Generated,
  overrides: Overrides,
}

#[derive(Debug)]
struct Override {
  container: NodeId,
  children: Box<[NodeId]>,
}

#[derive(Debug, Clone, Copy)]
struct Source {
  container: NodeId,
  anonymous: Option<NodeId>,
}

impl AnonymousBoxes {
  #[inline]
  pub(crate) fn layout_children(&self, node: NodeId) -> Option<&[NodeId]> {
    if self.layout_children.is_empty() {
      return None;
    }
    self
      .layout_children
      .get(&node)
      .map(|entry| &*entry.children)
  }

  #[inline]
  pub(crate) fn box_of(&self, source: NodeId) -> Option<NodeId> {
    if self.sources.is_empty() {
      return None;
    }
    self.sources.get(&source)?.anonymous
  }

  #[inline]
  fn is_empty(&self) -> bool {
    self.containers.is_empty()
  }

  fn involves(&self, node: NodeId) -> bool {
    self.containers.contains_key(&node)
      || self.layout_children.contains_key(&node)
      || self.sources.contains_key(&node)
  }

  fn take(&mut self, container: NodeId) -> Option<Taken> {
    let generated = self.containers.remove(&container)?;
    let mut overrides = Vec::with_capacity(generated.overridden.len());
    for &node in &generated.overridden {
      if self
        .layout_children
        .get(&node)
        .is_some_and(|entry| entry.container == container)
        && let Some(entry) = self.layout_children.remove(&node)
      {
        overrides.push((node, entry.children));
      }
    }
    for source in &generated.sources {
      if self
        .sources
        .get(source)
        .is_some_and(|entry| entry.container == container)
      {
        self.sources.remove(source);
      }
    }
    Some(Taken {
      generated,
      overrides,
    })
  }
}

struct Sequence {
  sources: Vec<NodeId>,
  renders: bool,
}

fn item_container(tree: &TreeArenas, node: NodeId) -> Option<NodeId> {
  let mut current = tree.get(node)?;
  loop {
    if current.is_element() {
      let style = current.layout_computed_style()?;
      match display_mode(current, *style.get_display()) {
        DisplayMode::Contents => {}
        DisplayMode::Flex
        | DisplayMode::Grid
        | DisplayMode::GridLanes
        | DisplayMode::Linear
        | DisplayMode::Relative => {
          return (!current.is_replaced()).then(|| current.id());
        }
        DisplayMode::None | DisplayMode::Text | DisplayMode::BlockFlow | DisplayMode::Leaf => {
          return None;
        }
      }
    } else if !current.is_text_node() && !current.is_shadow_root() {
      return None;
    }
    current = current.flat_parent()?;
  }
}

fn may_hold_loose_text(node: &Node) -> bool {
  if !node.is_element() {
    return true;
  }
  let Some(style) = node.layout_computed_style() else {
    return true;
  };
  !node.is_replaced()
    && matches!(
      display_mode(node, *style.get_display()),
      DisplayMode::Contents
        | DisplayMode::Flex
        | DisplayMode::Grid
        | DisplayMode::GridLanes
        | DisplayMode::Linear
        | DisplayMode::Relative
    )
}

fn brings_loose_text(tree: &TreeArenas, element: NodeId) -> bool {
  let Some(node) = tree.get(element) else {
    return false;
  };
  let Some(style) = node.layout_computed_style() else {
    return false;
  };
  let holds_text = || {
    node.flat_children().iter().any(|&child| {
      let child = tree.at(child);
      child.is_text_node()
        || (child.is_element()
          && child.borrow_computed_style().is_none_or(|data| {
            data
              .styles
              .primary
              .as_ref()
              .is_none_or(|style| style.get_display().is_contents())
          }))
    })
  };
  if style.get_display().is_contents() {
    node.flat_parent().is_some_and(may_hold_loose_text)
      && (generated_content(node).is_some() || holds_text())
  } else {
    may_hold_loose_text(node) && holds_text()
  }
}

fn has_rendered_character(text: &str) -> bool {
  text
    .chars()
    .any(|character| !matches!(character, ' ' | '\t' | '\n' | '\r'))
}

fn sequences(tree: &TreeArenas, container: NodeId) -> Vec<Sequence> {
  let may_hold_text = tree.live(container).flat_children().iter().any(|&child| {
    let child = tree.at(child);
    child.is_text_node()
      || child
        .layout_computed_style()
        .is_some_and(|style| style.get_display().is_contents())
  });
  if !may_hold_text {
    return Vec::new();
  }
  let mut sequences = Vec::new();
  let mut open: Option<Sequence> = None;
  let mut stack: Vec<NodeId> = tree
    .live(container)
    .flat_children()
    .iter()
    .rev()
    .copied()
    .collect();
  while let Some(id) = stack.pop() {
    let node = tree.at(id);
    let renders = if node.is_text_node() {
      node.text().is_some_and(has_rendered_character)
    } else if node.is_element() {
      let Some(style) = node.layout_computed_style() else {
        continue;
      };
      match display_mode(node, *style.get_display()) {
        DisplayMode::None => continue,
        DisplayMode::Contents => {
          let Some((_, items)) = generated_content(node) else {
            stack.extend(node.flat_children().iter().rev().copied());
            continue;
          };
          items
            .iter()
            .any(|item| matches!(item, ContentItem::String(text) if has_rendered_character(text)))
        }
        _ => {
          sequences.extend(open.take());
          continue;
        }
      }
    } else {
      continue;
    };
    let sequence = open.get_or_insert_with(|| Sequence {
      sources: Vec::new(),
      renders: false,
    });
    sequence.sources.push(id);
    sequence.renders |= renders;
  }
  sequences.extend(open.take());
  sequences
}

impl Document {
  pub(crate) fn note_loose_text_change(&mut self, node: NodeId) {
    self.arenas_mut().anonymous_mut().pending.push((node, true));
  }

  pub(crate) fn note_child_inserted(&mut self, parent: NodeId, child: NodeId) {
    let tree = self.arenas();
    let records = !tree.anonymous().is_empty() || {
      let child = tree.at(child);
      (child.is_text_node()
        || child
          .layout_computed_style()
          .is_some_and(|style| style.get_display().is_contents()))
        && may_hold_loose_text(tree.at(parent))
    };
    if records {
      self.note_loose_text_change(parent);
    }
  }

  pub(crate) fn note_child_removed(&mut self, parent: NodeId) {
    if !self.arenas().anonymous().is_empty() {
      self.note_loose_text_change(parent);
    }
  }

  pub(crate) fn note_text_data_change(&mut self, text: NodeId) {
    if self.arenas().anonymous().sources.contains_key(&text) {
      self.note_loose_text_change(text);
    }
  }

  pub(crate) fn note_box_restyle(
    &mut self,
    element: NodeId,
    refresh: StyleRefresh,
    relayout: bool,
  ) {
    if !refresh.changed && !relayout {
      return;
    }
    if refresh.box_tree_changed {
      if self.arenas().anonymous().is_empty() {
        if brings_loose_text(self.arenas(), element) {
          self.note_loose_text_change(element);
        }
        return;
      }
      let parent = self.get(element).and_then(Node::flat_parent_id);
      let pending = &mut self.arenas_mut().anonymous_mut().pending;
      pending.push((element, true));
      pending.extend(parent.map(|parent| (parent, true)));
    } else {
      let anonymous = self.arenas().anonymous();
      if !anonymous.is_empty() && anonymous.involves(element) {
        self
          .arenas_mut()
          .anonymous_mut()
          .pending
          .push((element, relayout));
      }
    }
  }

  pub(crate) fn forget_anonymous_boxes(&mut self, id: NodeId) {
    if self.arenas().anonymous().is_empty() {
      return;
    }
    let anonymous = self.arenas_mut().anonymous_mut();
    anonymous.layout_children.remove(&id);
    anonymous.sources.remove(&id);
    if let Some(Taken {
      generated,
      overrides,
    }) = anonymous.take(id)
    {
      self.clear_override_flags(&overrides, &[]);
      for anonymous_box in generated.boxes {
        self.free_node(anonymous_box);
      }
    }
  }

  fn release_container(&mut self, container: NodeId) -> bool {
    let Some(Taken {
      generated,
      overrides,
    }) = self.arenas_mut().anonymous_mut().take(container)
    else {
      return false;
    };
    self.clear_override_flags(&overrides, &[]);
    let generated_any = !generated.boxes.is_empty() || !generated.overridden.is_empty();
    for anonymous_box in generated.boxes {
      self.free_node(anonymous_box);
    }
    if generated_any && self.contains_node(container) {
      self.invalidate_layout(container);
    }
    generated_any
  }

  fn clear_override_flags(&mut self, taken: &Overrides, kept: &[NodeId]) {
    for (holder, _) in taken {
      if !kept.contains(holder)
        && let Some(node) = self.arenas_mut().get_mut(*holder)
      {
        node.set_may_override_children(false);
      }
    }
  }

  fn allocate_anonymous_box(&mut self) -> NodeId {
    self.allocate_node(|owner, id| {
      Node::new_generated_element(owner, id, ANONYMOUS_BOX.clone(), NodeFlags::ANONYMOUS)
    })
  }

  pub(crate) fn anonymous_block_style(&self, parent: &ComputedValues) -> Arc<ComputedValues> {
    let stylist = self.style_engine().stylist();
    let mut builder =
      StyleBuilder::for_inheritance(stylist.device(), Some(stylist), Some(parent), None);
    builder
      .mutate_box()
      .set_display(stylo::values::computed::Display::Block);
    builder.build()
  }
}

impl Document {
  pub(crate) fn rebuild_anonymous_boxes(&mut self) -> bool {
    if self.arenas().anonymous().pending.is_empty() {
      return false;
    }
    let pending = std::mem::take(&mut self.arenas_mut().anonymous_mut().pending);
    let mut containers: Vec<(NodeId, bool)> = Vec::new();
    let mut released: Vec<NodeId> = Vec::new();
    {
      let tree = self.arenas();
      for (node, relayout) in pending {
        let container = item_container(tree, node);
        if let Some(container) = container {
          containers.push((container, relayout));
        }
        if container != Some(node) && tree.anonymous().containers.contains_key(&node) {
          released.push(node);
        }
      }
    }
    containers.sort_unstable_by_key(|&(container, _)| container.to_bits());
    containers.dedup_by(|later, kept| {
      let same = later.0 == kept.0;
      if same {
        kept.1 |= later.1;
      }
      same
    });
    released.sort_unstable_by_key(|container| container.to_bits());
    released.dedup();
    let mut relayout = false;
    for container in released {
      relayout |= self.release_container(container);
    }
    for (container, moved) in containers {
      relayout |= self.derive_anonymous_boxes(container, moved);
    }
    relayout
  }

  fn derive_anonymous_boxes(&mut self, container: NodeId, moved: bool) -> bool {
    let sequences = sequences(self.arenas(), container);
    if sequences.is_empty() {
      return self.release_container(container);
    }
    let Taken {
      generated: previous,
      overrides: previous_overrides,
    } = self
      .arenas_mut()
      .anonymous_mut()
      .take(container)
      .unwrap_or_default();
    let placed = self.place_anonymous_boxes(
      container,
      &sequences,
      &previous.boxes,
      previous.style.as_ref(),
      moved,
    );
    let (sources, overrides) = overrides(self.arenas(), &sequences, &placed.owners);

    let relayout = placed.relayout
      || previous_overrides.len() != overrides.len()
      || overrides.iter().any(|(holder, children)| {
        !previous_overrides
          .iter()
          .any(|(previous, old)| previous == holder && old == children)
      });
    let overridden: Vec<NodeId> = overrides.iter().map(|(holder, _)| *holder).collect();
    self.clear_override_flags(&previous_overrides, &overridden);
    for &holder in &overridden {
      self.live_node_mut(holder).set_may_override_children(true);
    }
    let anonymous = self.arenas_mut().anonymous_mut();
    for (holder, children) in overrides {
      anonymous.layout_children.insert(
        holder,
        Override {
          container,
          children,
        },
      );
    }
    for (sequence, owner) in sequences.iter().zip(&placed.owners) {
      for &source in &sequence.sources {
        anonymous.sources.insert(
          source,
          Source {
            container,
            anonymous: *owner,
          },
        );
      }
    }
    anonymous.containers.insert(
      container,
      Generated {
        style: Some(placed.style),
        boxes: placed.boxes,
        overridden,
        sources,
      },
    );

    if relayout {
      self.invalidate_layout(container);
    }
    relayout
  }

  fn place_anonymous_boxes(
    &mut self,
    container: NodeId,
    sequences: &[Sequence],
    previous: &[NodeId],
    previous_style: Option<&(Arc<ComputedValues>, Arc<ComputedValues>)>,
    moved: bool,
  ) -> Placed {
    let container_style = Arc::clone(
      self
        .live(container)
        .layout_computed_style_arc()
        .expect("an item container has a style"),
    );
    let style = match previous_style {
      Some((parent, style)) if Arc::ptr_eq(parent, &container_style) => Arc::clone(style),
      _ => self.anonymous_block_style(&container_style),
    };
    let parent = {
      let node = self.live(container);
      node
        .shadow_root_slot()
        .unwrap_or_else(|| self.live_slot(container))
    };
    let mut placed = Placed {
      style: (container_style, Arc::clone(&style)),
      boxes: Vec::new(),
      owners: Vec::with_capacity(sequences.len()),
      relayout: moved,
    };
    for sequence in sequences {
      if !sequence.renders {
        placed.owners.push(None);
        continue;
      }
      let anonymous_box = if let Some(&reused) = previous.get(placed.boxes.len()) {
        reused
      } else {
        placed.relayout = true;
        self.allocate_anonymous_box()
      };
      let regrouped = self
        .arenas_mut()
        .set_generated_box_children(anonymous_box, &sequence.sources);
      let node = self.live_node_mut(anonymous_box);
      node.parent = Some(parent);
      let relayout = match node.layout_computed_style_arc() {
        None => Some(true),
        Some(old) if Arc::ptr_eq(old, &style) => None,
        Some(old) => {
          let damage = ServoRestyleDamage::compute_style_difference::<&Node>(old, &style).damage;
          (!damage.is_empty()).then(|| damage.contains(ServoRestyleDamage::RELAYOUT))
        }
      };
      if relayout.is_some() {
        node.replace_pseudo_style(style.clone());
      }
      if relayout.is_some() || moved || regrouped {
        self.layout_state_mut().mark_text_dirty(anonymous_box);
      }
      if moved || regrouped || relayout == Some(true) {
        placed.relayout = true;
        self.layout_state_mut().clear_box_cache(anonymous_box);
      }
      placed.owners.push(Some(anonymous_box));
      placed.boxes.push(anonymous_box);
    }
    if let Some(surplus) = previous.get(placed.boxes.len()..) {
      placed.relayout |= !surplus.is_empty();
      for &anonymous_box in surplus {
        self.free_node(anonymous_box);
      }
    }
    placed
  }
}

struct Placed {
  style: (Arc<ComputedValues>, Arc<ComputedValues>),
  boxes: Vec<NodeId>,
  owners: Vec<Option<NodeId>>,
  relayout: bool,
}

fn overrides(
  tree: &TreeArenas,
  sequences: &[Sequence],
  owners: &[Option<NodeId>],
) -> (Vec<NodeId>, Overrides) {
  let mut sources = Vec::new();
  let mut opens: FxHashMap<NodeId, Option<NodeId>> = FxHashMap::default();
  let mut holders: Vec<NodeId> = Vec::new();
  for (sequence, owner) in sequences.iter().zip(owners) {
    for (index, &source) in sequence.sources.iter().enumerate() {
      sources.push(source);
      opens.insert(source, if index == 0 { *owner } else { None });
      let holder = tree
        .live(source)
        .flat_parent_id()
        .expect("a source is a flat child of the node that holds it");
      if !holders.contains(&holder) {
        holders.push(holder);
      }
    }
  }
  let overrides = holders
    .into_iter()
    .map(|holder| {
      let children = tree
        .live(holder)
        .flat_children()
        .iter()
        .filter_map(|child| match opens.get(child) {
          Some(owner) => *owner,
          None => Some(*child),
        })
        .collect();
      (holder, children)
    })
    .collect();
  (sources, overrides)
}

#[cfg(test)]
mod tests {
  #![allow(clippy::float_cmp)]

  use crate::layout_engine::text::FontBlob;

  use crate::test_common::Doc;
  use crate::tree::document::NodeId;
  use crate::tree::node::Node;

  const AHEM: &[u8] = include_bytes!("../../tests/fixtures/Ahem.ttf");

  fn doc(css: &str) -> Doc {
    let mut doc = Doc::with_css(&format!(
      "page {{ display: flex; width: 400px; height: 300px; align-items: flex-start;
                     font-family: Ahem; font-size: 10px; }}
             view {{ width: 20px; height: 20px; }}
             {css}"
    ));
    assert_eq!(doc.dom.register_fonts(FontBlob::from_static(AHEM)), 1);
    doc
  }

  fn text(doc: &mut Doc, parent: NodeId, data: &str) -> NodeId {
    let id = doc.dom.create_text_node(data);
    doc.dom.append_child(parent, id);
    id
  }

  fn rect(doc: &Doc, id: NodeId) -> (f32, f32, f32, f32) {
    let layout = doc.dom.rounded_layout(id).expect("live and laid out");
    (
      layout.location.x,
      layout.location.y,
      layout.size.width,
      layout.size.height,
    )
  }

  fn boxes(doc: &Doc, container: NodeId) -> Vec<NodeId> {
    doc
      .dom
      .arenas()
      .anonymous()
      .containers
      .get(&container)
      .map(|generated| generated.boxes.clone())
      .unwrap_or_default()
  }

  fn sources(doc: &Doc, anonymous: NodeId) -> Vec<NodeId> {
    doc
      .dom
      .get(anonymous)
      .expect("a live box")
      .child_slots()
      .to_vec()
  }

  #[test]
  fn text_between_flex_items_is_one_item_and_takes_its_gaps() {
    let mut doc = doc("page { gap: 10px; }");
    let root = doc.root;
    let first = doc.el(root, "view");
    text(&mut doc, root, "hello");
    let last = doc.el(root, "view");
    doc.flush();

    let [anonymous] = boxes(&doc, root)[..] else {
      panic!("one box")
    };
    assert_eq!(rect(&doc, first), (0.0, 0.0, 20.0, 20.0));
    assert_eq!(rect(&doc, anonymous), (30.0, 0.0, 50.0, 10.0));
    assert_eq!(rect(&doc, last), (90.0, 0.0, 20.0, 20.0));
  }

  #[test]
  fn white_space_only_text_is_no_item() {
    let mut doc = doc("page { gap: 10px; }");
    let root = doc.root;
    doc.el(root, "view");
    text(&mut doc, root, "  \n\t ");
    let last = doc.el(root, "view");
    doc.flush();

    assert_eq!(boxes(&doc, root), []);
    assert_eq!(rect(&doc, last).0, 30.0, "one gap, not two");
  }

  #[test]
  fn a_text_sequence_takes_one_grid_cell_and_white_space_takes_none() {
    for (data, last_x) in [("hi", 100.0), (" ", 50.0)] {
      let mut doc = doc("page { display: grid; grid-template-columns: 50px 50px 50px; }");
      let root = doc.root;
      doc.el(root, "view");
      text(&mut doc, root, data);
      let last = doc.el(root, "view");
      doc.flush();
      assert_eq!(rect(&doc, last).0, last_x, "{data:?}");
    }
  }

  #[test]
  fn grid_lanes_place_a_text_item_in_a_lane() {
    let mut doc = doc("page { display: grid-lanes; grid-template-columns: 100px 100px; }");
    let root = doc.root;
    text(&mut doc, root, "hi");
    let last = doc.el(root, "view");
    doc.flush();

    let [anonymous] = boxes(&doc, root)[..] else {
      panic!("one box")
    };
    assert_eq!(rect(&doc, anonymous), (0.0, 0.0, 100.0, 10.0));
    assert_eq!(rect(&doc, last).0, 100.0);
  }

  #[test]
  fn linear_and_relative_containers_lay_their_text_out_too() {
    for display in ["linear", "relative"] {
      let mut doc = doc(&format!("page {{ display: {display}; }}"));
      let root = doc.root;
      text(&mut doc, root, "hello");
      doc.flush();
      let [anonymous] = boxes(&doc, root)[..] else {
        panic!("{display}: one box")
      };
      let (_, _, width, height) = rect(&doc, anonymous);
      assert!(
        width >= 50.0 && height == 10.0,
        "{display}: {width}×{height}"
      );
    }
  }

  #[test]
  fn contents_is_transparent_and_none_ends_no_sequence() {
    let mut doc = doc(".contents { display: contents; } .none { display: none; }");
    let root = doc.root;
    let ab = text(&mut doc, root, "ab");
    let contents = doc.el(root, "view.contents");
    let cd = text(&mut doc, contents, "cd");
    doc.el(root, "view.none");
    let ef = text(&mut doc, root, "ef");
    doc.flush();

    let [anonymous] = boxes(&doc, root)[..] else {
      panic!("one box")
    };
    assert_eq!(sources(&doc, anonymous), [ab, cd, ef]);
    assert_eq!(rect(&doc, anonymous).2, 60.0);
  }

  #[test]
  fn generated_content_on_a_contents_element_is_text() {
    let mut doc = doc("carrier { display: contents; content: attr(text); }");
    let root = doc.root;
    let carrier = doc.el(root, "carrier[text=xyz]");
    doc.flush();

    let [anonymous] = boxes(&doc, root)[..] else {
      panic!("one box")
    };
    assert_eq!(sources(&doc, anonymous), [carrier]);
    assert_eq!(rect(&doc, anonymous).2, 30.0);
  }

  #[test]
  fn every_box_in_flow_or_out_of_it_ends_a_sequence() {
    for between in ["view", "view.out"] {
      let mut doc = doc(".out { position: absolute; }");
      let root = doc.root;
      text(&mut doc, root, "ab");
      doc.el(root, between);
      text(&mut doc, root, "cd");
      doc.flush();
      assert_eq!(boxes(&doc, root).len(), 2, "{between}");
    }
  }

  #[test]
  fn an_inserted_box_splits_a_sequence_and_its_removal_joins_it() {
    let mut doc = doc("");
    let root = doc.root;
    let ab = text(&mut doc, root, "ab");
    let cd = text(&mut doc, root, "cd");
    doc.flush();
    let [joined] = boxes(&doc, root)[..] else {
      panic!("one box")
    };
    assert_eq!(rect(&doc, joined).2, 40.0);

    let view = doc.dom.create_element("view");
    doc.dom.insert_before(root, view, Some(cd));
    doc.flush();
    let [first, second] = boxes(&doc, root)[..] else {
      panic!("two boxes")
    };
    assert_eq!(first, joined, "a box keeps its node");
    assert_eq!(
      (sources(&doc, first), sources(&doc, second)),
      (vec![ab], vec![cd])
    );
    assert_eq!(rect(&doc, second).0, 40.0);

    doc.dom.drop_element(view);
    doc.flush();
    assert_eq!(boxes(&doc, root), [joined]);
    assert!(!doc.dom.contains_node(second), "the surplus box is freed");
    assert_eq!(rect(&doc, joined).2, 40.0);
  }

  #[test]
  fn a_text_edit_can_make_and_unmake_a_box() {
    let mut doc = doc("page { gap: 10px; }");
    let root = doc.root;
    let data = text(&mut doc, root, "abc");
    let last = doc.el(root, "view");
    doc.flush();
    assert_eq!(rect(&doc, last).0, 40.0);

    doc.dom.set_text_node_data(data, "   ");
    doc.flush();
    assert_eq!(boxes(&doc, root), []);
    assert_eq!(rect(&doc, last).0, 0.0);

    doc.dom.set_text_node_data(data, "abcde");
    doc.flush();
    assert_eq!(boxes(&doc, root).len(), 1);
    assert_eq!(rect(&doc, last).0, 60.0);
  }

  #[test]
  fn a_restyle_to_a_box_splits_the_sequence_around_it() {
    let mut doc = doc(".contents { display: contents; }");
    let root = doc.root;
    text(&mut doc, root, "ab");
    let span = doc.el(root, "view.contents");
    text(&mut doc, span, "cd");
    doc.flush();
    assert_eq!(boxes(&doc, root).len(), 1);
    assert_eq!(boxes(&doc, span), []);

    doc.remove_class(span, "contents");
    doc.dom.set_inline_style(span, "width: auto; height: auto");
    doc.flush();
    assert_eq!(boxes(&doc, root).len(), 1, "the text before the box");
    let [inner] = boxes(&doc, span)[..] else {
      panic!("the box lays its own text out")
    };
    assert_eq!(rect(&doc, inner).2, 20.0);
    assert_eq!(rect(&doc, span).0, 20.0);
  }

  #[test]
  fn a_container_that_becomes_a_paragraph_releases_its_boxes() {
    let mut doc = doc("");
    doc.add_ua_css(".paragraph { display: block; }");
    let root = doc.root;
    let div = doc.el(root, "div");
    text(&mut doc, div, "abc");
    doc.flush();
    let [anonymous] = boxes(&doc, div)[..] else {
      panic!("one box")
    };

    doc.add_class(div, "paragraph");
    doc.flush();
    assert_eq!(boxes(&doc, div), []);
    assert!(!doc.dom.contains_node(anonymous));
    assert_eq!(
      doc.dom.text_block_size(div).map(|size| size.width),
      Some(30.0)
    );
  }

  fn committed_output(doc: &mut Doc, id: NodeId) -> crate::layout_engine::tree::LayoutOutput {
    let slot = doc.dom.live_slot(id);
    let (tree, state) = doc.dom.layout_parts();
    let committed = state.get(slot).expect("laid out").slot.committed_input();
    crate::layout_engine::tree::LayoutTree::compute_layout(
      tree,
      state,
      slot,
      committed.expect("committed"),
    )
  }

  #[test]
  fn a_wrapped_box_hands_its_last_line_baseline_to_its_container() {
    let mut doc = doc(".row { display: flex; width: 20px; }");
    let root = doc.root;
    let row = doc.el(root, "div.row");
    text(&mut doc, row, "aa bb cc");
    doc.flush();

    let [anonymous] = boxes(&doc, row)[..] else {
      panic!("one box")
    };
    assert_eq!(rect(&doc, anonymous), (0.0, 0.0, 20.0, 30.0));
    for id in [anonymous, row] {
      let output = committed_output(&mut doc, id);
      assert_eq!(output.first_baseline, Some(8.0));
      assert_eq!(output.last_baseline, Some(28.0));
    }
  }

  #[test]
  fn last_baseline_lines_anonymous_text_up_on_its_last_line() {
    let cases = [
      ".row { display: flex; width: 40px; align-items: last baseline; }",
      ".row { display: grid; grid-template-columns: 20px 0 20px;
                    align-items: last baseline; }",
    ];
    for css in cases {
      let mut doc = doc(&format!("{css} .cut {{ width: 0; height: 0; }}"));
      let root = doc.root;
      let row = doc.el(root, "div.row");
      text(&mut doc, row, "aa bb cc");
      doc.el(row, "view.cut");
      text(&mut doc, row, "dd");
      doc.flush();

      let [wrapped, single] = boxes(&doc, row)[..] else {
        panic!("{css}: two boxes")
      };
      assert_eq!(rect(&doc, wrapped), (0.0, 0.0, 20.0, 30.0), "{css}");
      assert_eq!(rect(&doc, single), (20.0, 20.0, 20.0, 10.0), "{css}");
      assert_eq!(rect(&doc, row).3, 30.0, "{css}");
    }
  }

  #[test]
  fn the_box_inherits_the_containers_font() {
    let mut doc = doc("");
    let root = doc.root;
    let div = doc.el(root, "div");
    text(&mut doc, div, "abc");
    doc.flush();
    let [anonymous] = boxes(&doc, div)[..] else {
      panic!("one box")
    };
    assert_eq!(rect(&doc, anonymous).2, 30.0);

    doc.set_inline(div, "font-size: 20px");
    doc.flush();
    assert_eq!(boxes(&doc, div), [anonymous]);
    assert_eq!(rect(&doc, anonymous), (0.0, 0.0, 60.0, 20.0));
  }

  #[test]
  fn a_container_direction_change_re_shapes_the_box_at_the_new_level() {
    let mut doc = doc("div { display: flex; flex-direction: column; width: 60px; }");
    let root = doc.root;
    let div = doc.el(root, "div");
    text(&mut doc, div, "aa");
    doc.flush();
    let [anonymous] = boxes(&doc, div)[..] else {
      panic!("one box")
    };
    let start = |doc: &Doc| {
      let flow = doc.dom.inline_flow(anonymous).expect("a committed flow");
      let line = flow.display().get(0).expect("a line");
      line
        .items()
        .find_map(|item| match item {
          parley::PositionedLayoutItem::GlyphRun(glyph_run) => Some(glyph_run.offset()),
          parley::PositionedLayoutItem::InlineBox(_) => None,
        })
        .expect("a glyph run")
    };
    assert_eq!(rect(&doc, anonymous).2, 60.0);
    assert_eq!(start(&doc), 0.0);

    doc.set_inline(div, "direction: rtl");
    doc.flush();
    assert_eq!(boxes(&doc, div), [anonymous]);
    assert_eq!(start(&doc), 40.0, "the 60px box's right edge");
  }

  #[test]
  fn a_repaint_only_restyle_of_the_container_keeps_the_box_laid_out() {
    let mut doc = doc(".red { color: red; }");
    let root = doc.root;
    let div = doc.el(root, "div");
    text(&mut doc, div, "abc");
    doc.flush();
    let [anonymous] = boxes(&doc, div)[..] else {
      panic!("one box")
    };

    doc.add_class(div, "red");
    doc.dom.flush_styles_with_damage_sink(&mut |_, _| {});
    assert_eq!(boxes(&doc, div), [anonymous]);
    assert_eq!(
      doc.dom.layout_cache_is_empty(anonymous),
      Some(false),
      "the box style moved in color only"
    );
  }

  #[test]
  fn a_container_built_detached_boxes_its_text_once_inserted() {
    let mut doc = doc("");
    let div = doc.dom.create_element("div");
    let data = doc.dom.create_text_node("abc");
    doc.dom.append_child(div, data);
    doc.flush();
    assert_eq!(boxes(&doc, div), []);

    doc.dom.append_child(doc.root, div);
    doc.flush();
    let [anonymous] = boxes(&doc, div)[..] else {
      panic!("the first style records the container")
    };
    assert_eq!(rect(&doc, anonymous).2, 30.0);
  }

  #[test]
  fn a_container_restyled_while_hidden_shows_its_new_style() {
    let mut doc = doc(".hidden { display: none; }");
    let root = doc.root;
    let outer = doc.el(root, "view");
    let div = doc.el(outer, "div");
    text(&mut doc, div, "abc");
    doc.flush();
    assert_eq!(boxes(&doc, div).len(), 1);

    doc.add_class(outer, "hidden");
    doc.flush();
    doc.set_inline(div, "font-size: 20px");
    doc.flush();
    doc.remove_class(outer, "hidden");
    doc.flush();
    let [anonymous] = boxes(&doc, div)[..] else {
      panic!("one box")
    };
    assert_eq!(rect(&doc, anonymous).2, 60.0);
  }

  #[test]
  fn a_contents_holder_restyle_re_lays_the_box_out() {
    let mut doc = doc(".contents { display: contents; }");
    let root = doc.root;
    let div = doc.el(root, "div");
    let span = doc.el(div, "view.contents");
    text(&mut doc, span, "abc");
    doc.flush();
    let [anonymous] = boxes(&doc, div)[..] else {
      panic!("one box")
    };
    assert_eq!(rect(&doc, anonymous).2, 30.0);

    doc.set_inline(span, "font-size: 20px");
    doc.flush();
    assert_eq!(rect(&doc, anonymous).2, 60.0);
  }

  #[test]
  fn text_moved_between_containers_in_one_batch_belongs_to_the_new_one() {
    let mut doc = doc("");
    let root = doc.root;
    let from = doc.el(root, "div");
    let to = doc.el(root, "div");
    let moving = text(&mut doc, from, "abc");
    doc.flush();
    assert_eq!(boxes(&doc, from).len(), 1);

    doc.dom.append_child(to, moving);
    doc.flush();
    assert_eq!(boxes(&doc, from), []);
    let [anonymous] = boxes(&doc, to)[..] else {
      panic!("one box")
    };
    assert_eq!(sources(&doc, anonymous), [moving]);
    assert_eq!(doc.dom.arenas().anonymous().box_of(moving), Some(anonymous));
  }

  #[test]
  fn an_animated_container_font_reaches_the_box() {
    let mut doc = doc(
      "@keyframes grow { from { font-size: 10px; } to { font-size: 30px; } }
             .grow { animation: grow 1s linear; }",
    );
    let root = doc.root;
    let div = doc.el(root, "div.grow");
    text(&mut doc, div, "abc");
    doc.flush();
    doc.dom.advance_animations(0.0);
    doc.dom.advance_animations(0.5);
    doc.flush();
    let [anonymous] = boxes(&doc, div)[..] else {
      panic!("one box")
    };
    assert_eq!(rect(&doc, anonymous).2, 60.0, "20px at the midpoint");
  }

  #[test]
  fn freeing_a_container_frees_its_boxes_and_its_entries() {
    let mut doc = doc("");
    let root = doc.root;
    let div = doc.el(root, "div");
    text(&mut doc, div, "abc");
    doc.flush();
    let [anonymous] = boxes(&doc, div)[..] else {
      panic!("one box")
    };

    doc.dom.drop_subtree(div);
    doc.flush();
    assert!(!doc.dom.contains_node(anonymous));
    assert!(doc.dom.arenas().anonymous().is_empty());
    assert!(doc.dom.arenas().anonymous().sources.is_empty());
    assert!(doc.dom.arenas().anonymous().layout_children.is_empty());
  }

  #[test]
  fn a_hosts_shadow_tree_text_is_boxed_under_the_host() {
    let mut doc = doc("");
    let root = doc.root;
    let host = doc.el(root, "div");
    let shadow = doc.dom.attach_shadow(host);
    text(&mut doc, shadow, "hi");
    doc.flush();

    let [anonymous] = boxes(&doc, host)[..] else {
      panic!("one box")
    };
    assert_eq!(
      doc.dom.get(anonymous).and_then(Node::flat_parent_id),
      Some(host)
    );
    assert_eq!(rect(&doc, anonymous).2, 20.0);
  }

  fn pending(doc: &Doc) -> usize {
    doc.dom.arenas().anonymous().pending.len()
  }

  #[test]
  fn a_document_with_its_text_in_paragraphs_records_nothing() {
    let mut doc = doc("");
    doc.define_lynx_text("p");
    let root = doc.root;
    let paragraph = doc.el(root, "p");
    text(&mut doc, paragraph, "abc");
    let view = doc.el(root, "view");
    doc.flush();
    assert_eq!(boxes(&doc, root), []);

    let more = text(&mut doc, paragraph, "def");
    doc.el(root, "view");
    doc.dom.set_text_node_data(more, "ghi");
    doc.dom.remove_element(view);
    assert_eq!(pending(&doc), 0);
    doc.flush();
    assert_eq!(boxes(&doc, root), []);
  }

  #[test]
  fn a_paragraph_restyled_to_a_container_boxes_its_text() {
    let mut doc = doc("");
    doc.add_ua_css(".paragraph { display: block; }");
    let root = doc.root;
    let div = doc.el(root, "div.paragraph");
    text(&mut doc, div, "abc");
    doc.flush();
    assert_eq!(boxes(&doc, div), []);

    doc.remove_class(div, "paragraph");
    doc.flush();
    let [anonymous] = boxes(&doc, div)[..] else {
      panic!("the restyle records the new container")
    };
    assert_eq!(rect(&doc, anonymous).2, 30.0);
  }

  #[test]
  fn a_styled_contents_element_moved_out_of_a_paragraph_brings_its_text() {
    let mut doc = doc("span { display: contents; }");
    doc.define_lynx_text("p");
    let root = doc.root;
    let paragraph = doc.el(root, "p");
    let carrier = doc.el(paragraph, "span");
    let data = text(&mut doc, carrier, "abc");
    doc.flush();
    assert_eq!(boxes(&doc, root), []);

    doc.dom.remove_element(carrier);
    doc.dom.append_child(root, carrier);
    doc.flush();
    let [anonymous] = boxes(&doc, root)[..] else {
      panic!("the insertion of a styled contents element records")
    };
    assert_eq!(sources(&doc, anonymous), [data]);
  }
}
