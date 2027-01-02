// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Main-thread Lynx page policy: the `page` root tag, the UA cascade defaults,
//! the components the engine defines, and view metrics. Everything else the
//! runtime does goes straight to [`crate::link::Document`].
//!
//! Element identity is the DOM [`NodeId`], which is also the element's Lynx
//! `unique_id`: one number, issued by the DOM, never reissued after the
//! element is freed. Script therefore cannot name a stranger by holding an id
//! too long, only something that no longer exists.
//!
//! What a page is before any element of it exists (its configuration, its tag
//! names, its pre-parsed style sheets) and what its script is written against
//! are in [`page`].
//!
//! Each tag owns its UA rules and tests. Numeric text and list attributes flow
//! through `attr()` and boolean flags use attribute selectors, so only a
//! tag that needs resources, a shadow tree, events or UI methods gets a
//! component.
//!
//! The UA sheet text depends only on the page-config flags in
//! `ua_sheet::SheetConfig`, so pages that differ in the other flags mount one
//! sheet, and stylo's user-agent cascade-data cache, keyed on the sheet's
//! identity, serves them one cascade data. The sheets of two configurations
//! are kept for the life of the process, `ua_sheet::KEPT`: the standard
//! configuration's and the standard one with `defaultOverflowVisible` off,
//! each parsed by the first document that asks for it. Any other
//! configuration's is parsed per document and freed with it.
//!
//! HTML's `<dialog>` and the `popover` attribute are the document engine's:
//! they are W3C features, and web-core runs in a browser, where a card that
//! writes them gets the browser's elements (web-elements' overlay carries a
//! `<dialog>` in its shadow tree, and so does this engine's). Native Lynx has
//! neither, and no top layer. A dialog method's `InvalidStateError` is
//! answered as native's status 7, `INVALID_STATE_ERROR`, where web-core
//! reports every throwing method as 4; native's code is the one followed.
//! `close(returnValue)` drops its value, since `returnValue` has no reader in
//! Lynx JS.
//!
//! [`NodeId`]: crate::link::NodeId

mod accessibility;
mod base_methods;
mod blur_view;
#[cfg(test)]
mod dialog_tests;
mod dispatch;
mod driver;
mod frame;
mod image;
mod image_sources;
mod layout_change;
mod list;
mod list_target;
mod lynx_svg;
mod overlay;
pub mod page;
#[cfg(test)]
mod popover_tests;
mod raw_text;
mod refresh_view;
mod scroll_container;
mod scroll_coordinator;
#[cfg(test)]
mod scrolling_tests;
mod swiper;
#[cfg(test)]
mod test_support;
mod text;
mod text_field;
mod touch_count;
mod ua_sheet;
mod video;
mod viewpager;
#[cfg(test)]
mod web_text_replication;

use std::cell::RefCell;
use std::ops::Range;
use std::rc::Rc;
use std::sync::OnceLock;

use crate::link::event::QueuedEventSink;
use crate::link::{Document, NodeId, Size2D, UserAgentStylesheet, Viewport};
use crate::lynx::page::PageConfig;
use crate::lynx::page::element::element_children;
use smallvec::SmallVec;

pub use self::base_methods::{invoke_ui_method, method_answer};
pub use self::driver::{Components, HeardScrolls};
pub use self::frame::{FRAME_TAG, set_hosted_frame_height};
pub use self::image::IMAGE_TAG;
pub use self::image_sources::ImageOutcome;
use self::image_sources::{ImageSources, apply_image_events};
pub use self::layout_change::{LAYOUT_CHANGE_EVENT, LayoutChangeObserver, TEXT_LAYOUT_EVENT};
use self::list_target::ListTargets;
use self::lynx_svg::is_svg;
pub use self::scroll_container::{SCROLL_END_EVENT, SCROLL_EVENT};
pub use self::scroll_coordinator::{SCROLL_COORDINATOR_TAG, X_FOLDVIEW_TAG};
use self::swiper::Autoplays;
pub use self::text::LYNX_TEXT_TAGS;
use self::text::SelectionReports;
pub use self::text_field::control::{
  FieldControl, FieldFilter, FieldSwitch, control_of_field, field_control, field_filter,
  field_max_length, field_of_control, field_placeholder, field_switch,
};
pub use self::ua_sheet::{SheetConfig, host_font_family_sheet};
pub use self::video::VIDEO_TAG;

pub(crate) fn layout_change_target(document: &LynxDocument, element: NodeId) -> NodeId {
  overlay::dialog_of(document, element).unwrap_or(element)
}

pub type LynxDocument = Document;

pub(crate) const PAGE_TAG: &str = "page";

pub(crate) const SLOT_CHANGE: &str = "slotchange";

pub const SELECTION_CHANGE: &str = "selectionchange";

pub(crate) fn build_document(
  viewport: Viewport,
  config: PageConfig,
  events: &ComponentEvents,
  autoplays: Autoplays,
  images: ImageSources,
  targets: ListTargets,
  extra_ua_sheets: &[&UserAgentStylesheet],
) -> LynxDocument {
  let device = Size2D::new(viewport.width, viewport.height);
  let mut document = Document::new(viewport.device(device), PAGE_TAG);
  document.set_queued_event_sink(Rc::new(events.clone()));
  blur_view::define(&mut document);
  image::define(&mut document, events.clone(), images.clone());
  lynx_svg::define(&mut document, events.clone(), images);
  video::define(&mut document, events.clone());
  swiper::define(&mut document, autoplays, events.clone());
  refresh_view::define(&mut document, events.clone());
  viewpager::define(&mut document, events.clone());
  scroll_container::define(&mut document, events.clone());
  list::define(&mut document, targets, events.clone());
  scroll_coordinator::define(&mut document);
  text::define(&mut document);
  document.define_html_elements();
  text_field::define(&mut document, events.clone());
  overlay::define(&mut document, events.clone());
  let base_sheet = ua_stylesheet(config);
  if extra_ua_sheets.is_empty() {
    document.add_user_agent_stylesheet(&base_sheet);
  } else {
    let mut all: SmallVec<[&UserAgentStylesheet; 5]> = SmallVec::new();
    all.push(&base_sheet);
    all.extend_from_slice(extra_ua_sheets);
    document.add_user_agent_stylesheets(&all);
  }
  document
}

fn ua_stylesheet(config: PageConfig) -> UserAgentStylesheet {
  let sheet = SheetConfig::of(config);
  match ua_sheet::KEPT.iter().position(|kept| *kept == sheet) {
    Some(index) => kept_ua_stylesheet(index).clone(),
    None => parse_sheet(sheet),
  }
}

fn kept_ua_stylesheet(index: usize) -> &'static UserAgentStylesheet {
  static KEPT: [OnceLock<UserAgentStylesheet>; ua_sheet::KEPT.len()] =
    [const { OnceLock::new() }; ua_sheet::KEPT.len()];
  KEPT[index].get_or_init(|| parse_sheet(ua_sheet::KEPT[index]))
}

pub fn warmup_ua_sheets() {
  let _ = kept_ua_stylesheet(0);
  crate::layout_engine::text::measured::warmup_segmenters();
}

fn parse_sheet(sheet: SheetConfig) -> UserAgentStylesheet {
  UserAgentStylesheet::parse(&ua_sheet::ua_stylesheet(sheet))
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct InvalidParams;

pub(crate) fn is_truthy(value: &serde_json::Value) -> bool {
  use serde_json::Value;
  match value {
    Value::Null => false,
    Value::Bool(value) => *value,
    Value::Number(number) => number.as_f64().is_some_and(|number| number != 0.0),
    Value::String(text) => !text.is_empty(),
    Value::Array(_) | Value::Object(_) => true,
  }
}

pub(crate) fn child_index(index: f64) -> Option<usize> {
  if index < 0.0 {
    return None;
  }
  #[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a non-negative integer; one past any child count saturates and names none"
  )]
  let index = index as usize;
  Some(index)
}

pub(crate) fn element_child(document: &LynxDocument, parent: NodeId, index: f64) -> Option<NodeId> {
  element_children(document, parent).nth(child_index(index)?)
}

pub(crate) fn element_child_index(
  document: &LynxDocument,
  parent: NodeId,
  node: NodeId,
) -> Option<usize> {
  let mut child = node;
  loop {
    let up = document.get(child)?.parent_id()?;
    if up == parent {
      break;
    }
    child = up;
  }
  element_children(document, parent).position(|element| element == child)
}

#[derive(Debug, Clone, PartialEq)]
pub enum ComponentEvent {
  Image(ImageOutcome),
  Plain {
    node: NodeId,
    name: &'static str,
  },
  Scroll {
    node: NodeId,
    name: &'static str,
    delta: crate::link::Vector2D<f32>,
  },
  Detailed {
    node: NodeId,
    name: &'static str,
    detail: ComponentDetail,
  },
  TextLayout {
    node: NodeId,
    line_count: usize,
    lines: String,
    width: f32,
    height: f32,
  },
}

#[derive(Debug, Clone, PartialEq)]
pub enum ComponentDetail {
  Id {
    id: Option<String>,
  },
  UrlContent {
    url: String,
    content: String,
    content_id: Option<String>,
  },
  Url {
    url: String,
    content_id: Option<String>,
  },
  Value {
    value: String,
  },
  Input {
    value: String,
    selection: Range<u32>,
    is_composing: bool,
  },
  Selection {
    selection: Range<u32>,
  },
  Error {
    code: i32,
    message: String,
  },
  TextSelection {
    range: Option<Range<u32>>,
    forward: bool,
  },
  Fields(SmallVec<[(&'static str, Field); 4]>),
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Field {
  Number(f64),
  Bool(bool),
}

#[derive(Clone, Debug, Default)]
pub struct ComponentEvents(Rc<RefCell<Vec<ComponentEvent>>>);

impl ComponentEvents {
  pub(crate) fn queue_image(&self, outcomes: impl IntoIterator<Item = ImageOutcome>) {
    self
      .0
      .borrow_mut()
      .extend(outcomes.into_iter().map(ComponentEvent::Image));
  }

  pub(crate) fn queue(&self, node: NodeId, name: &'static str) {
    self
      .0
      .borrow_mut()
      .push(ComponentEvent::Plain { node, name });
  }

  pub(crate) fn queue_scroll(
    &self,
    node: NodeId,
    name: &'static str,
    delta: crate::link::Vector2D<f32>,
  ) {
    self
      .0
      .borrow_mut()
      .push(ComponentEvent::Scroll { node, name, delta });
  }

  pub(crate) fn queue_detailed(&self, node: NodeId, name: &'static str, detail: ComponentDetail) {
    self
      .0
      .borrow_mut()
      .push(ComponentEvent::Detailed { node, name, detail });
  }

  pub(crate) fn queue_text_layout(
    &self,
    node: NodeId,
    lines: &[crate::link::TextLineReport],
    width: f32,
    height: f32,
  ) {
    self.0.borrow_mut().push(ComponentEvent::TextLayout {
      node,
      line_count: lines.len(),
      lines: dispatch::text_lines_json(lines),
      width,
      height,
    });
  }

  #[expect(
    clippy::must_use_candidate,
    reason = "emptying the queue is an effect of its own"
  )]
  pub fn take(&self) -> Vec<ComponentEvent> {
    std::mem::take(&mut *self.0.borrow_mut())
  }

  #[cfg(test)]
  pub(crate) fn is_empty(&self) -> bool {
    self.0.borrow().is_empty()
  }
}

impl QueuedEventSink for ComponentEvents {
  fn queue(&self, target: NodeId, name: &'static str) {
    ComponentEvents::queue(self, target, name);
  }
}

#[cfg(test)]
mod tests {
  use super::test_support::document;

  #[test]
  fn a_layout_pass_sizes_the_page_to_the_viewport() {
    let mut document = document();
    let page = document.document_element().id();
    document.layout();
    let layout = document
      .rounded_layout(page)
      .expect("the page is laid out after the pass");
    assert!((layout.size.width - 393.0).abs() < f32::EPSILON);
    assert!((layout.size.height - 727.0).abs() < f32::EPSILON);
  }

  #[test]
  fn a_kept_sheet_is_parsed_once() {
    let kept = super::kept_ua_stylesheet;
    for index in 0..super::ua_sheet::KEPT.len() {
      assert!(std::ptr::eq(kept(index), kept(index)));
    }
    assert!(!std::ptr::eq(kept(0), kept(1)));
  }
}
