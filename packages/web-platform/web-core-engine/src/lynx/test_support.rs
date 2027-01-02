// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Shared support for the main-thread tree policy tests:
//! a document, a way to hang an element in it, and the computed style that
//! comes back out.

use crate::layout_engine::text::measured::EmSquares;
use crate::link::event::EventDetail;
use crate::link::layout::LaidOutItem;
use crate::link::stylo::properties::ComputedValues;
use crate::link::stylo::servo_arc::Arc;
use crate::link::stylo::values::computed::{Display, Overflow};
use crate::link::{NodeId, Size2D, Viewport};

use super::list_target::ListTargets;
use super::{
  Autoplays, ComponentDetail, ComponentEvent, ComponentEvents, Field, ImageSources, LynxDocument,
  PageConfig, build_document,
};

pub(crate) trait TestDocument {
  fn write_style(&mut self, element: NodeId, css: &str);
  fn drop_light_subtree(&mut self, root: NodeId);
  fn add_class_name(&mut self, element: NodeId, class: &str);
  fn remove_class_name(&mut self, element: NodeId, class: &str);
  fn laid_out_paragraph_of(&self, node: NodeId) -> Option<NodeId>;
  fn paragraph_size(&self, text: NodeId) -> Option<Size2D<f32>>;
}

impl TestDocument for crate::link::Document {
  fn write_style(&mut self, element: NodeId, css: &str) {
    self.set_attribute(element, "style", css);
  }

  fn drop_light_subtree(&mut self, root: NodeId) {
    let mut subtree = vec![root];
    let mut next = 0;
    while let Some(&node) = subtree.get(next) {
      subtree.extend_from_slice(self.get(node).expect("a live node").child_ids());
      next += 1;
    }
    self.remove_element(root);
    for node in subtree {
      if self.get(node).is_some() {
        self.drop_element(node);
      }
    }
  }

  fn add_class_name(&mut self, element: NodeId, class: &str) {
    let mut classes = class_list(self, element);
    if !classes.iter().any(|own| own == class) {
      classes.push(class.to_owned());
      self.set_classes(element, &classes.join(" "));
    }
  }

  fn remove_class_name(&mut self, element: NodeId, class: &str) {
    let mut classes = class_list(self, element);
    classes.retain(|own| own != class);
    self.set_classes(element, &classes.join(" "));
  }

  fn laid_out_paragraph_of(&self, node: NodeId) -> Option<NodeId> {
    let mut current = Some(node);
    while let Some(id) = current {
      if display(self, id) == Display::None {
        return None;
      }
      if self.laid_out_text(id).is_some() {
        return Some(id);
      }
      current = self.get(id)?.parent_id();
    }
    None
  }

  fn paragraph_size(&self, text: NodeId) -> Option<Size2D<f32>> {
    let laid_out = self.laid_out_text(text)?;
    let mut atoms = atomic_extents(self, text).into_iter();
    let (mut width, mut top, mut bottom) = (0.0_f32, None, 0.0_f32);
    for line in laid_out.lines() {
      let (mut start, mut end) = (f32::INFINITY, -line.hanging_advance());
      for item in line.items() {
        let extent = match item {
          LaidOutItem::Run(run) => (run.x, run.x + run.advance - line.hanging_advance()),
          LaidOutItem::Box(_) => atoms.next().expect("an atomic box of the line"),
        };
        start = start.min(extent.0);
        end = end.max(extent.1);
      }
      width = width.max(end - start);
      top.get_or_insert(line.top());
      bottom = line.bottom();
    }
    Some(Size2D::new(width, bottom - top.unwrap_or(bottom)))
  }
}

fn atomic_extents(document: &LynxDocument, parent: NodeId) -> Vec<(f32, f32)> {
  let mut extents = Vec::new();
  for child in document.get(parent).expect("a live element").children() {
    if !child.is_element() || display(document, child.id()) == Display::None {
      continue;
    }
    match document.rounded_layout(child.id()) {
      Some(layout) if !child.is_lynx_text() && layout.size.width > 0.0 => extents.push((
        layout.location.x - layout.margin.left,
        layout.location.x + layout.size.width + layout.margin.right,
      )),
      _ => extents.extend(atomic_extents(document, child.id())),
    }
  }
  extents
}

fn class_list(document: &LynxDocument, element: NodeId) -> Vec<String> {
  document
    .get(element)
    .and_then(|node| node.attribute("class"))
    .map(|classes| classes.split_whitespace().map(str::to_owned).collect())
    .unwrap_or_default()
}

pub(crate) fn document() -> LynxDocument {
  with_config(PageConfig::default())
}

fn with_handles(
  width: f32,
  height: f32,
  config: PageConfig,
  events: &ComponentEvents,
  autoplays: Autoplays,
  images: ImageSources,
) -> LynxDocument {
  let mut document = build_document(
    Viewport::new(width, height),
    config,
    events,
    autoplays,
    images,
    ListTargets::default(),
    &[],
  );
  document.set_text_measurer(Box::new(EmSquares));
  document
}

pub(crate) fn with_config(config: PageConfig) -> LynxDocument {
  with_component_events(config).0
}

pub(crate) fn with_component_events(config: PageConfig) -> (LynxDocument, ComponentEvents) {
  let (document, events, _) = with_image_sources(config);
  (document, events)
}

pub(crate) fn with_image_sources(
  config: PageConfig,
) -> (LynxDocument, ComponentEvents, ImageSources) {
  let events = ComponentEvents::default();
  let images = ImageSources::default();
  let document = with_handles(
    393.0,
    727.0,
    config,
    &events,
    Autoplays::default(),
    images.clone(),
  );
  (document, events, images)
}

pub(crate) fn with_autoplays() -> (LynxDocument, Autoplays) {
  let autoplays = Autoplays::default();
  let document = with_handles(
    393.0,
    727.0,
    PageConfig::default(),
    &ComponentEvents::default(),
    autoplays.clone(),
    ImageSources::default(),
  );
  (document, autoplays)
}

pub(crate) fn child(document: &mut LynxDocument, tag: &str, style: &str) -> NodeId {
  let page = document.document_element().id();
  element_under(document, page, tag, style)
}

pub(crate) fn element_under(
  document: &mut LynxDocument,
  parent: NodeId,
  tag: &str,
  style: &str,
) -> NodeId {
  let element = document.create_element(tag);
  if !style.is_empty() {
    document.write_style(element, style);
  }
  document.append_child(parent, element);
  element
}

pub(crate) fn style_of(document: &LynxDocument, element: NodeId) -> Arc<ComputedValues> {
  document
    .get(element)
    .expect("a live element")
    .computed_style()
    .expect("a flushed element has computed style")
}

pub(crate) fn display(document: &LynxDocument, element: NodeId) -> Display {
  *style_of(document, element).get_display()
}

pub(crate) fn overflow(document: &LynxDocument, element: NodeId) -> (Overflow, Overflow) {
  let style = style_of(document, element);
  (*style.get_overflow_x(), *style.get_overflow_y())
}

pub(crate) fn fields_heard(
  events: &ComponentEvents,
  node: NodeId,
) -> Vec<(&'static str, Vec<(&'static str, Field)>)> {
  events
    .take()
    .into_iter()
    .map(|event| match event {
      ComponentEvent::Detailed {
        node: at,
        name,
        detail: ComponentDetail::Fields(fields),
      } => {
        assert_eq!(at, node, "{name} is queued at the component's element");
        (name, fields.into_vec())
      }
      other => panic!("only events with a fields detail are queued: {other:?}"),
    })
    .collect()
}

pub(crate) fn touched(document: &mut LynxDocument, target: NodeId, name: &'static str) {
  document.dispatch_element_event(target, name, &EventDetail::None, true, true);
}
