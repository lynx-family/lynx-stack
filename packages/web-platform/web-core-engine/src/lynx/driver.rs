// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What a runtime keeps beside its document to drive the components: the
//! queue their events wait in, the pictures they asked for, the autoplay
//! deadlines and the reported text selections. A new document starts with
//! none of it, because its nodes take the ids of the one before.
//!
//! Every method works on the document it is given and queues; none enters
//! JavaScript. A runtime calls them where its own turn of work has the
//! matching fact (a frame's scroll offsets, an image answer, a deadline) and
//! dispatches the queue when it may enter JavaScript, through
//! [`Components::dispatch_of`](crate::lynx::Components::dispatch_of).
//!
//! [`Components::report_scrolls`] queues the events of the scrollers after a
//! report of the page, a request or a layout moved something.
//!
//! A list's `scrollToPosition` keeps its target cell until the list stands on
//! it: a runtime calls [`Components::follow_list_targets`] after a layout and
//! lays out again where it answers that a scroll was re-aimed.
//!
//! Which event names a page listens to is the runtime's to know, because a
//! listener can live outside the document's own registrations.

use std::cell::RefCell;

use crate::link::clock::ClockInstant;
use crate::link::layout::Layout;
use crate::link::{ImageEvent, NodeId, UserAgentStylesheet, Vector2D};
use smallvec::SmallVec;

use crate::lynx::list_target::ListTargets;
use crate::lynx::text::report_selection_changes;
use crate::lynx::{
  Autoplays, ComponentEvents, ImageSources, LynxDocument, PageConfig, SCROLL_END_EVENT,
  SCROLL_EVENT, SelectionReports, Viewport, apply_image_events, build_document,
};

#[derive(Debug, Default)]
pub struct Components {
  pub events: ComponentEvents,
  images: ImageSources,
  autoplays: Autoplays,
  list_targets: ListTargets,
  selections: RefCell<SelectionReports>,
}

#[derive(Clone, Copy, Debug)]
pub struct HeardScrolls {
  pub scroll: bool,
  pub scroll_end: bool,
}

impl Components {
  #[must_use]
  pub fn new_document(&self, viewport: Viewport, config: PageConfig) -> LynxDocument {
    self.new_document_with_sheets(viewport, config, &[])
  }

  #[must_use]
  pub fn new_document_with_sheets(
    &self,
    viewport: Viewport,
    config: PageConfig,
    extra_ua_sheets: &[&UserAgentStylesheet],
  ) -> LynxDocument {
    self.images.clear();
    self.autoplays.clear();
    self.list_targets.clear();
    self.selections.take();
    build_document(
      viewport,
      config,
      &self.events,
      self.autoplays.clone(),
      self.images.clone(),
      self.list_targets.clone(),
      extra_ua_sheets,
    )
  }

  #[must_use]
  pub fn next_deadline(&self) -> Option<ClockInstant> {
    self.autoplays.next_deadline()
  }

  pub fn run_due_autoplays(&self, document: &mut LynxDocument) {
    let Some(deadline) = self.autoplays.next_deadline() else {
      return;
    };
    let now = ClockInstant::now();
    if deadline <= now {
      self.autoplays.run_due(document, now);
    }
  }

  #[must_use]
  pub fn image_holders(&self, source: &str) -> SmallVec<[NodeId; 1]> {
    self.images.holders(source)
  }

  pub fn apply_image_events(&self, document: &mut LynxDocument, events: &[ImageEvent]) {
    let outcomes = apply_image_events(document, &self.images, events);
    self.events.queue_image(outcomes);
  }

  pub fn report_selection_changes(&mut self, document: &LynxDocument) {
    report_selection_changes(document, self.selections.get_mut(), &self.events);
  }

  pub fn queue_text_layout(&self, document: &LynxDocument, node: NodeId) {
    let (Some(lines), Some(layout)) = (document.text_lines(node), document.rounded_layout(node))
    else {
      return;
    };
    let Layout {
      size,
      padding,
      border,
      ..
    } = layout;
    let width = size.width - padding.left - padding.right - border.left - border.right;
    let height = size.height - padding.top - padding.bottom - border.top - border.bottom;
    self.events.queue_text_layout(node, &lines, width, height);
  }

  pub fn report_scrolls(
    &mut self,
    document: &mut LynxDocument,
    heard: HeardScrolls,
  ) -> SmallVec<[NodeId; 2]> {
    let mut moved = SmallVec::new();
    for scrolled in document.take_scroll_moves() {
      let (node, delta) = (scrolled.node, scrolled.delta);
      if heard.scroll && delta != Vector2D::zero() {
        self.events.queue_scroll(node, SCROLL_EVENT, delta);
      }
      if heard.scroll_end && scrolled.ended {
        self
          .events
          .queue_scroll(node, SCROLL_END_EVENT, Vector2D::zero());
      }
      moved.push(node);
    }
    if !moved.is_empty() {
      document.advance_scroll_timelines(&moved);
      document.redetermine_scrolled_fallbacks();
    }
    moved
  }

  pub fn follow_list_targets(&self, document: &mut LynxDocument) -> bool {
    self.list_targets.follow(document)
  }
}

#[cfg(test)]
mod tests {
  use super::Components;
  use crate::link::NodeId;
  use crate::link::event::ListenerKinds;
  use crate::lynx::test_support::{child, element_under};
  use crate::lynx::{LynxDocument, PageConfig, Viewport};

  fn new_document(components: &Components) -> LynxDocument {
    let mut document = components.new_document(Viewport::new(393.0, 727.0), PageConfig::default());
    document.set_text_measurer(Box::new(crate::layout_engine::text::measured::EmSquares));
    document
  }

  #[test]
  fn an_image_of_the_next_document_asks_for_its_picture_again() {
    const SOURCE: &str = "app:///a.png";
    let components = Components::default();
    let images = [(); 2].map(|()| {
      let mut document = new_document(&components);
      assert!(components.image_holders(SOURCE).is_empty());
      let image = child(&mut document, "image", "width: 10px; height: 10px");
      document.set_attribute(image, "src", SOURCE);
      document.layout();
      assert_eq!(document.take_wanted_images().len(), 1);
      assert!(document.picture(image).is_some());
      image
    });
    assert_eq!(images[0], images[1], "the case is one id in both");
  }

  #[test]
  fn the_same_selection_in_the_next_document_is_reported() {
    let mut components = Components::default();
    let texts: [NodeId; 2] = [(); 2].map(|()| {
      let mut document = new_document(&components);
      let text = child(&mut document, "text", "");
      document.set_attribute(text, "contenteditable", "");
      let run = document.create_text_node("abc");
      document.append_child(text, run);
      document.add_listener(text, "selectionchange", ListenerKinds::from_bits(1));
      document.layout();
      assert!(document.focus(text));
      document.apply_editing(&crate::link::editing::Command::SetSelection { range: 0..2 });
      components.report_selection_changes(&document);
      assert_eq!(components.events.take().len(), 1);
      text
    });
    assert_eq!(texts[0], texts[1], "the case is one id in both");
  }

  #[test]
  fn an_autoplay_ends_with_its_document() {
    let components = Components::default();
    let mut document = new_document(&components);
    let swiper = child(&mut document, "x-swiper", "width: 200px; height: 100px");
    for _ in 0..3 {
      element_under(&mut document, swiper, "x-swiper-item", "");
    }
    document.set_attribute(swiper, "autoplay", "");
    document.layout_with_relevance();
    assert!(components.next_deadline().is_some());
    drop(document);
    let _next = new_document(&components);
    assert_eq!(components.next_deadline(), None);
  }
}
