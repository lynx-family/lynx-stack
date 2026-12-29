// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! A model of `ts/applier.ts` in Rust: the nodes, their parents and ordered
//! children, layouts, attributes, styles, text and listened events, and the
//! layer above the page (`ops::NONE` as a parent), the pictures loaded and
//! shown and the parameters of web views and sounds, with the applier's protocol
//! checks (a known id, a `before` that is a child of the
//! parent, sequence numbers, `Finish` last). `assert_matches` compares it
//! with the document: the platform tree read independently of the engine's
//! walk (every element that `has_node`, grouped under `layout_box_parent` with its
//! children in flat-tree order, or in the layer when it is in the top layer),
//! the inline elements of the runs, each node's kind and layout, and the
//! attributes the engine forwards. A node without a
//! box is allowed only in contents an ancestor skips.

use core::ops::Range;
use std::collections::BTreeMap;

use web_core_engine::link::{Node, NodeId, PictureKey};
use web_core_engine::lynx::{LYNX_TEXT_TAGS, LynxDocument};

use super::super::attributes::INERT;
use super::super::kind::kind_of;
use super::super::platform::{has_node, layout_of, platform_parent, top_layer};
use super::super::text_field::CONTROL_ATTRIBUTES;
use super::super::{Engine, style};
use super::scroll::ScrollModel;
use crate::ops::animation::{Effect, Timeline};
use crate::ops::{FieldBasis, Kind, Layout, LineEnd, NONE, Op, OpReader, Placement, TextLines};

pub(crate) type ModelRun = (f32, f32, String, String, Option<u32>);

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ModelNode {
  pub(crate) kind: Kind,
  pub(crate) parent: Option<u32>,
  pub(crate) children: Vec<u32>,
  pub(crate) layout: Option<(Layout, Placement)>,
  pub(crate) attributes: BTreeMap<String, String>,
  pub(crate) styles: BTreeMap<String, String>,
  pub(crate) animations: Vec<String>,
  pub(crate) text: Vec<(f32, Vec<ModelRun>)>,
  pub(crate) loose: Option<(String, Vec<LineEnd>)>,
  pub(crate) inline_in: Option<u32>,
  pub(crate) picture: Option<String>,
  pub(crate) parameters: BTreeMap<String, String>,
  pub(crate) field: Option<(String, Range<u32>, FieldBasis)>,
}

impl ModelNode {
  fn new(kind: Kind) -> Self {
    Self {
      kind,
      parent: None,
      children: Vec::new(),
      layout: None,
      attributes: BTreeMap::new(),
      styles: BTreeMap::new(),
      animations: Vec::new(),
      text: Vec::new(),
      loose: None,
      inline_in: None,
      picture: None,
      parameters: BTreeMap::new(),
      field: None,
    }
  }
}

#[derive(Debug, Default)]
pub(crate) struct Model {
  pub(crate) nodes: BTreeMap<u32, ModelNode>,
  pub(crate) root: Option<u32>,
  pub(crate) layer: Vec<u32>,
  pub(crate) focused: Option<u32>,
  pub(crate) events: BTreeMap<u32, Vec<String>>,
  pub(crate) scrolls: ScrollModel,
  pub(crate) pictures: BTreeMap<String, Option<String>>,
  next: u32,
}

impl Model {
  fn node(&mut self, id: u32) -> &mut ModelNode {
    self
      .nodes
      .get_mut(&id)
      .unwrap_or_else(|| panic!("unknown node {id}"))
  }

  fn children(&mut self, parent: u32) -> &mut Vec<u32> {
    if parent == NONE {
      &mut self.layer
    } else {
      &mut self.node(parent).children
    }
  }

  fn detach(&mut self, child: u32) {
    if let Some(parent) = self.node(child).parent.take()
      && (parent == NONE || self.nodes.contains_key(&parent))
    {
      self.children(parent).retain(|id| *id != child);
    }
  }

  pub(crate) fn apply(&mut self, buffer: &[u8]) {
    let reader = OpReader::new(buffer).expect("a well-formed flush");
    assert_eq!(reader.sequence(), self.next, "flush sequence");
    self.next += 1;
    let mut finished = false;
    for op in reader.ops() {
      assert!(!finished, "an op after Finish");
      finished = self.apply_op(op.expect("a well-formed op"));
    }
    assert!(finished, "a flush without Finish");
    self.scrolls.after_flush();
  }

  fn apply_media_op(&mut self, op: &Op<'_>) {
    match *op {
      Op::LoadPicture { source, request } => {
        let markup = request.markup.map(str::to_owned);
        let known = self.pictures.insert(source.to_owned(), markup);
        assert!(known.is_none(), "{source} is loaded once");
      }
      Op::ForgetPicture { source } => {
        assert!(self.pictures.remove(source).is_some(), "{source} is known");
      }
      Op::SetPicture { id, source } => {
        if let Some(source) = source {
          assert!(self.pictures.contains_key(source), "{source} is loaded");
        }
        assert_eq!(self.node(id).kind, Kind::Picture);
        self.node(id).picture = source.map(str::to_owned);
      }
      Op::SetParameter { id, name, value } => {
        let parameters = &mut self.node(id).parameters;
        match value {
          Some(value) => parameters.insert(name.to_owned(), value.to_owned()),
          None => parameters.remove(name),
        };
      }
      _ => unreachable!("{op:?} is no picture or parameter op"),
    }
  }

  fn apply_op(&mut self, op: Op<'_>) -> bool {
    match op {
      Op::Create { id, kind } => {
        assert!(!self.nodes.contains_key(&id), "node {id} exists");
        self.nodes.insert(id, ModelNode::new(kind));
      }
      Op::Insert {
        parent,
        child,
        before,
      } => {
        self.node(child);
        self.detach(child);
        let siblings = self.children(parent);
        let at = match before {
          Some(before) => siblings
            .iter()
            .position(|id| *id == before)
            .unwrap_or_else(|| panic!("{before} is not a child of {parent}")),
          None => siblings.len(),
        };
        siblings.insert(at, child);
        self.node(child).parent = Some(parent);
      }
      Op::Remove { parent, child } => {
        assert_eq!(self.node(child).parent, Some(parent), "remove {child}");
        self.detach(child);
      }
      Op::Destroy { id } => {
        self.node(id);
        self.detach(id);
        let node = self.nodes.remove(&id).expect("checked");
        self.scrolls.forget(id);
        for child in node.children {
          if let Some(child) = self.nodes.get_mut(&child) {
            child.parent = None;
          }
        }
        if self.root == Some(id) {
          self.root = None;
        }
      }
      Op::SetAttribute { id, name, value } => {
        self
          .node(id)
          .attributes
          .insert(name.to_owned(), value.to_owned());
      }
      Op::RemoveAttribute { id, name } => {
        self.node(id).attributes.remove(name);
      }
      Op::SetStyle {
        id,
        property,
        value,
      } => {
        self
          .node(id)
          .styles
          .insert(property.to_owned(), value.to_owned());
      }
      Op::RemoveStyle { id, property } => {
        self.node(id).styles.remove(property);
      }
      Op::SetLayout {
        id,
        layout,
        placement,
      } => self.place(id, layout, placement),
      Op::SetText { .. } | Op::SetLooseText { .. } => self.apply_text_op(op),
      Op::EnableEvent { id, name } => {
        let names = self.events.entry(id).or_default();
        if !names.iter().any(|known| known == name) {
          names.push(name.to_owned());
        }
      }
      Op::DisableEvent { id, name } => {
        if let Some(names) = self.events.get_mut(&id) {
          names.retain(|known| known != name);
        }
        self.events.retain(|_, names| !names.is_empty());
      }
      Op::SetRoot { id } => {
        self.node(id);
        self.root = Some(id);
      }
      Op::SetInline { id, parent } => {
        self.node(parent);
        self.node(id).inline_in = Some(parent);
      }
      Op::Scroll(op) => self.scrolls.apply(op, &self.nodes),
      Op::LoadPicture { .. }
      | Op::ForgetPicture { .. }
      | Op::SetPicture { .. }
      | Op::SetParameter { .. } => self.apply_media_op(&op),
      Op::SetAnimations { id, effects } => self.apply_animations(id, &effects),
      field => return self.apply_field_op(field),
    }
    false
  }

  fn place(&mut self, id: u32, layout: Layout, placement: Placement) {
    self.node(id).layout = Some((layout, placement));
    if placement.scroll_extent.is_none() {
      self.scrolls.untrack(id);
    }
  }

  fn apply_text_op(&mut self, op: Op<'_>) {
    match op {
      Op::SetText { id, lines } => {
        let node = self.node(id);
        node.text = text_of(lines);
        node.loose = None;
      }
      Op::SetLooseText { id, text, ends } => {
        let node = self.node(id);
        assert_eq!(node.kind, Kind::Text);
        node.text.clear();
        node.loose = Some((text.to_owned(), ends));
      }
      _ => unreachable!("{op:?} is no text op"),
    }
  }

  fn apply_animations(&mut self, id: u32, effects: &[Effect<'_>]) {
    for effect in effects {
      if let Timeline::Scroll { source: named, .. } | Timeline::View { subject: named, .. } =
        effect.timeline
      {
        self.node(named);
      }
    }
    let node = self.node(id);
    assert!(
      !(effects.is_empty() && node.animations.is_empty()),
      "node {id} has no animations to end"
    );
    node.animations = effects.iter().map(ToString::to_string).collect();
  }

  fn apply_field_op(&mut self, op: Op<'_>) -> bool {
    match op {
      Op::SetFieldValue {
        id,
        basis,
        value,
        selection,
      } => {
        self.node(id).field = Some((value.to_owned(), selection, basis));
      }
      Op::SetFieldSelection {
        id,
        basis,
        selection,
      } => {
        let field = self.node(id).field.get_or_insert_default();
        (field.1, field.2) = (selection, basis);
      }
      Op::SetFieldFocus { id, focused } => {
        self.node(id);
        self.focused = focused.then_some(id);
      }
      other => return matches!(other, Op::Finish { .. }),
    }
    false
  }

  fn assert_one_form(node: &ModelNode, id: NodeId) {
    if node.kind != Kind::Text {
      return;
    }
    let states_text = node
      .styles
      .keys()
      .any(|name| style::FORWARDED.iter().all(|entry| entry.sent != name));
    assert_eq!(states_text, node.loose.is_some(), "text style of {id:?}");
    if node.loose.is_some() {
      assert!(node.children.is_empty(), "{id:?} is the parent of a box");
    }
  }

  fn assert_run_ancestors(&self, engine: &Engine) {
    let document = engine.document();
    let wire = |id: NodeId| engine.wire_id(id).expect("a sent node has a number");
    for (host, node) in &self.nodes {
      if !engine
        .node_of(*host)
        .is_some_and(|id| document.has_layout_box(id))
      {
        continue;
      }
      for inline in node
        .text
        .iter()
        .flat_map(|(_, runs)| runs)
        .filter_map(|run| run.4)
      {
        let mut above = engine.node_of(inline);
        while let Some(id) = above.filter(|id| engine.wire_id(*id) != Some(*host)) {
          let element = document.get(id).expect("live");
          if element
            .tag_name()
            .is_some_and(|tag| LYNX_TEXT_TAGS.contains(&tag))
          {
            assert!(
              self
                .nodes
                .get(&wire(id))
                .is_some_and(|node| node.inline_in.is_some()),
              "a run's inline element {id:?} was sent"
            );
          }
          above = element.flat_parent_id();
        }
      }
    }
  }

  fn kept(&self, engine: &Engine) -> usize {
    let document = engine.document();
    let mut kept = 0;
    for (wire, node) in &self.nodes {
      let id = engine.node_of(*wire).expect("a kept element is live");
      if document.has_layout_box(id) || node.inline_in.is_some() || node.kind == Kind::Audio {
        continue;
      }
      let parent = node.parent.expect("a kept element has a parent");
      let siblings = if parent == NONE {
        &self.layer
      } else {
        &self.nodes[&parent].children
      };
      assert!(siblings.contains(wire));
      let mut above = document.get(id).and_then(Node::flat_parent_id);
      while let Some(at) = above.filter(|at| !document.has_layout_box(*at)) {
        above = document.get(at).and_then(Node::flat_parent_id);
      }
      let above = above.unwrap_or_else(|| panic!("{id:?} is not in the page"));
      assert!(document.skips_contents(above), "{id:?} has no box");
      kept += 1;
    }
    kept
  }

  fn assert_sounds(&self, engine: &Engine) -> usize {
    let mut sounds = 0;
    for (wire, node) in &self.nodes {
      if node.kind == Kind::Audio {
        sounds += 1;
        let id = engine.node_of(*wire).expect("a sound is live");
        assert!(
          engine.document().is_connected(id),
          "{id:?} is in the document"
        );
        assert_eq!((node.parent, node.layout), (None, None));
      }
    }
    sounds
  }

  fn layout_of(
    &self,
    document: &LynxDocument,
    node: &ModelNode,
    (id, parent, root): (NodeId, Option<NodeId>, Option<NodeId>),
  ) -> Option<(Layout, Placement)> {
    let mut sent = layout_of(document, id, parent, root)?;
    sent.placement.contained =
      Some(id) != root && !node.children.is_empty() && !self.has_blocker_below(node);
    Some((sent.layout, sent.placement))
  }

  fn has_blocker_below(&self, node: &ModelNode) -> bool {
    node.children.iter().any(|child| {
      let child = &self.nodes[child];
      child.styles.contains_key("z-index")
        || child.layout.is_some_and(|(_, placement)| placement.fixed)
        || self.has_blocker_below(child)
    })
  }

  pub(crate) fn assert_matches(&self, engine: &Engine) {
    let document = engine.document();
    let mut expected: rustc_hash::FxHashMap<Option<NodeId>, Vec<NodeId>> =
      rustc_hash::FxHashMap::default();
    let mut order = Vec::new();
    preorder(document, NodeId::DOCUMENT_ELEMENT, &mut order);
    for id in order {
      if has_node(document, id) && !document.in_top_layer(id) {
        expected
          .entry(platform_parent(document, id))
          .or_default()
          .push(id);
      }
    }
    let layer = top_layer(document);
    if !layer.is_empty() {
      expected.insert(Some(NodeId::DOCUMENT), layer);
    }
    let wire = |id: NodeId| {
      if id == NodeId::DOCUMENT {
        NONE
      } else {
        engine.wire_id(id).expect("a platform node has a number")
      }
    };
    if !expected.contains_key(&Some(NodeId::DOCUMENT)) {
      assert!(self.layer.is_empty(), "the layer");
    }
    let root = expected.get(&None).and_then(|roots| roots.first()).copied();
    assert_eq!(self.root, root.map(wire), "the root");
    let mut boxed = 0;
    for (parent, children) in &expected {
      let Some(parent) = parent else { continue };
      let drawn = if *parent == NodeId::DOCUMENT {
        &self.layer
      } else {
        &self.nodes[&wire(*parent)].children
      };
      assert_eq!(
        *drawn,
        children.iter().map(|id| wire(*id)).collect::<Vec<_>>(),
        "children of {parent:?}"
      );
    }
    for (parent, children) in &expected {
      for &child in children {
        boxed += 1;
        let node = self
          .nodes
          .get(&wire(child))
          .unwrap_or_else(|| panic!("{child:?} has no node"));
        assert_eq!(node.parent, parent.map(wire), "parent of {child:?}");
        assert_eq!(node.kind, kind_of(document, child), "kind of {child:?}");
        assert_eq!(
          node.layout,
          self.layout_of(document, node, (child, *parent, root)),
          "layout of {child:?}"
        );
        assert_eq!(
          drawn_attributes(node),
          forwarded(document, child),
          "attributes of {child:?}"
        );
        assert_eq!(
          node.picture.as_deref(),
          picture_url(document, child),
          "picture of {child:?}"
        );
        self.assert_styles(document, child, wire(child));
        Self::assert_one_form(node, child);
      }
    }
    for (wire, node) in &self.nodes {
      let Some(parent) = node.inline_in else {
        continue;
      };
      boxed += 1;
      let id = engine.node_of(*wire).expect("an inline element is live");
      assert!(!document.has_layout_box(id), "{id:?} is inline");
      assert!(self.nodes.contains_key(&parent), "the parent of {id:?}");
      assert_eq!(node.kind, Kind::Inline);
      assert_eq!(
        drawn_attributes(node),
        forwarded(document, id),
        "attributes of {id:?}"
      );
    }
    boxed += self.assert_sounds(engine);
    self.assert_run_ancestors(engine);
    self.scrolls.assert_matches(engine, &self.nodes);
    assert_eq!(
      self.nodes.len(),
      boxed + self.kept(engine),
      "every model node has a box, is inline, is a sound or lies in skipped contents"
    );
    for (wire, names) in &self.events {
      assert!(
        *wire == NONE || engine.node_of(*wire).is_some(),
        "listened names {names:?} on number {wire}, which no node holds"
      );
    }
  }
}

impl Model {
  pub(crate) fn browser_text(
    &self,
    document: &LynxDocument,
    wire: u32,
    name: &str,
  ) -> Option<String> {
    let node = &self.nodes[&wire];
    let entry = style::FORWARDED.iter().find(|entry| entry.name == name)?;
    let stated = node.styles.get(entry.sent).cloned();
    stated.or_else(|| style::forwarded_base(document, name))
  }

  fn assert_styles(&self, document: &LynxDocument, id: NodeId, wire: u32) {
    let animated = |name: &str| {
      let run = format!(" {name} [");
      let node = &self.nodes[&wire];
      node.animations.iter().any(|effect| effect.contains(&run))
    };
    for entry in style::FORWARDED {
      if shows(document, id, entry.name) && !animated(entry.name) {
        assert_eq!(
          self.browser_text(document, wire, entry.name),
          engine_text(document, id, entry.name),
          "{} of {id:?}",
          entry.name
        );
      }
    }
  }
}

fn engine_text(document: &LynxDocument, id: NodeId, name: &str) -> Option<String> {
  let text = document.computed_style_text(id, name, true);
  match name {
    "contain" => document.effective_containment_text(id),
    "overscroll-behavior-x" | "overscroll-behavior-y" => text.map(|value| match value.as_str() {
      "contain-bounce" | "circular" => "contain".to_owned(),
      _ => value,
    }),
    "will-change" if document.get(id).is_some_and(Node::animates_transform) => {
      text.map(|value| match value.as_str() {
        "auto" => "transform".to_owned(),
        _ if value.split(", ").any(|item| item == "transform") => value,
        _ => format!("{value}, transform"),
      })
    }
    _ => text,
  }
}

fn shows(document: &LynxDocument, id: NodeId, name: &str) -> bool {
  let text = |name: &str| document.computed_style_text(id, name, true);
  match name {
    "border-top-color" | "border-right-color" | "border-bottom-color" | "border-left-color" => {
      text(&name.replace("color", "width")).is_some_and(|width| width != "0px")
    }
    "border-top-style" | "border-right-style" | "border-bottom-style" | "border-left-style" => {
      text(&name.replace("style", "width")).is_some_and(|width| width != "0px")
        || text("border-image-source").is_some_and(|image| image != "none")
    }
    "outline-color" | "outline-width" => text("outline-style").is_some_and(|style| style != "none"),
    _ => true,
  }
}

fn drawn_attributes(node: &ModelNode) -> BTreeMap<String, String> {
  let mut attributes = node.attributes.clone();
  attributes.remove(INERT);
  if matches!(node.kind, Kind::LineControl | Kind::AreaControl) {
    attributes.retain(|name, _| !CONTROL_ATTRIBUTES.contains(&name.as_str()));
  }
  attributes
}

fn picture_url(document: &LynxDocument, id: NodeId) -> Option<&str> {
  match document.picture(id) {
    Some(PictureKey::Url(source)) => Some(source),
    _ => None,
  }
}

fn forwarded(document: &LynxDocument, id: NodeId) -> BTreeMap<String, String> {
  let element = document.get(id).expect("live");
  element
    .attribute_names()
    .filter(|name| super::super::attributes::forwards(document, id, kind_of(document, id), name))
    .map(|name| {
      let value = element.attribute(name).expect("a name it lists");
      (name.to_owned(), value.into_owned())
    })
    .collect()
}

fn preorder(document: &LynxDocument, id: NodeId, out: &mut Vec<NodeId>) {
  out.push(id);
  if let Some(node) = document.get(id) {
    for &child in node.flat_children() {
      if document
        .get(child)
        .is_some_and(web_core_engine::link::Node::is_element)
      {
        preorder(document, child, out);
      }
    }
  }
}

fn text_of(lines: TextLines<'_>) -> Vec<(f32, Vec<ModelRun>)> {
  lines
    .map(|line| {
      let runs = line
        .runs
        .map(|run| {
          (
            run.x,
            run.width,
            run.text.to_owned(),
            run.style.to_owned(),
            run.inline,
          )
        })
        .collect();
      (line.baseline, runs)
    })
    .collect()
}
