// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The `x-refresh-view`, `x-refresh-header` and `x-refresh-footer` tags: a
//! column whose content can be pulled down past its top to show a header,
//! and pushed up past its end to show a footer, each of which stays shown
//! once it is pulled far enough in.
//!
//! Translated from web-elements' `x-refresh-view.css` and its template, with
//! web-core's shadow tree part for part. Only web-core's three tag names
//! exist here; the `<refresh>` and `<refresh-header>` spellings its tag map
//! also accepts are not registered. A pull is the scroll chain: an inner
//! scroller at its top edge hands what it cannot take to the shadow scroll
//! container. Every content child therefore gets `overscroll-behavior-y:
//! auto !important`, since a boundary that contains the chain would stop the
//! pull at the child; native attaches the header to the inner scroller's own
//! bounce instead, and here the inner scroller does not bounce on y.
//!
//! web-core snaps a released header in through an `IntersectionObserver`
//! attribute that `finishRefresh` removes. Here the same `scroll-snap-align`
//! is an animation on the header's own view timeline, so the alignment follows
//! the header's visibility and a header that snapped in stays until it is
//! scrolled out.
//!
//! The UI methods are the standard scroll-into-view rather than web-core's
//! attribute latch. `autoStartRefresh` is instant where web-core's is smooth:
//! the engine, and the browser where that scrolls, settles a smooth scroll to where the at-rest snap rule would
//! put its target, and the header is a snap position only once mostly visible,
//! so a smooth request from rest would be settled back and nothing would move.
//! A smooth version needs a request that is not settled at request time.
//!
//! The component decides seven events from the shadow scroll container and the
//! touches on the view: it reacts to W3C events, and the browser reports
//! nothing beyond them. Where native and web-core differ the events follow
//! native: `offsetPercent` is native's `pullingPercent`; `startrefresh` and
//! `startloadmore` fire when the container comes to rest on the end, as native
//! enters its refreshing state, not at the `touchend`; the released events
//! need the end pulled its full height. `isDragging` is web-core's touch flag,
//! standing in for native's drag state.
//!
//! Deviations: web-core gives the shadow boxes the host's display mode, here
//! they are fixed flex columns. The header's and the footer's `position:
//! relative !important` are web-core's own and stay important, because
//! web-core's demo card writes `position: absolute` on its header. Native's
//! `refreshstatechange` is not built; web-core has none.

use std::cell::{OnceCell, RefCell};

use crate::link::event::{ElementEvent, EventPhase};
use crate::link::scroll::{
  ScrollBehavior, ScrollIntoViewContainer, ScrollIntoViewOptions, ScrollLogicalPosition,
};
use crate::link::{CustomElement, MethodCall, MethodOutcome, Node, NodeId, ShadowSheet};
use rustc_hash::FxHashMap;
use smallvec::smallvec;

use super::list::generates_box;
use super::scroll_container::{
  SCROLL_END_EVENT, SCROLL_EVENT, rect_in_scroller, rendered_scroll_box,
};
use super::touch_count::{TOUCH_CANCEL, TOUCH_END, TOUCH_START, TouchCount};
use super::{ComponentDetail, ComponentEvents, Field, LynxDocument, SLOT_CHANGE};

pub(super) const REFRESH_VIEW_TAG: &str = "x-refresh-view";
pub(super) const REFRESH_HEADER_TAG: &str = "x-refresh-header";
pub(super) const REFRESH_FOOTER_TAG: &str = "x-refresh-footer";

pub(super) const BOX_UA_RULES: &str = r#"
x-refresh-view > x-refresh-header:not(:first-of-type), x-refresh-view > x-refresh-footer:not(:first-of-type),
:not(x-refresh-view) > x-refresh-header, :not(x-refresh-view) > x-refresh-footer,
x-refresh-view[enable-refresh="false"] > x-refresh-header,
x-refresh-view[enable-loadmore="false"] > x-refresh-footer { display: none; }
x-refresh-view {
  display: flex; flex-direction: column; box-sizing: border-box;
  border-width: 0; border-style: solid; position: relative; min-width: 0; min-height: 0;
}
"#;

pub(super) const PULL_UA_RULES: &str = r#"x-refresh-view:not([enable-refresh="false"]) > x-refresh-header:first-of-type {
  flex-shrink: 0; scroll-snap-align: none;
  animation: x-refresh-header-magnet auto linear both; animation-timeline: view(block);
}
x-refresh-view:not([enable-refresh="false"]) > x-refresh-header:first-of-type { position: relative !important; }
x-refresh-view:not([enable-loadmore="false"]) > x-refresh-footer:first-of-type {
  flex-shrink: 0; margin-top: auto; scroll-snap-align: none;
  animation: x-refresh-footer-magnet auto linear both; animation-timeline: view(block);
}
x-refresh-view:not([enable-loadmore="false"]) > x-refresh-footer:first-of-type { position: relative !important; }
x-refresh-view > :not(x-refresh-header, x-refresh-footer) { overscroll-behavior-y: auto !important; }
@keyframes x-refresh-header-magnet {
  cover 0%, exit 0% { scroll-snap-align: start; }
  exit 20%, cover 100% { scroll-snap-align: none; }
}
@keyframes x-refresh-footer-magnet {
  cover 0%, entry 80% { scroll-snap-align: none; }
  entry 100%, cover 100% { scroll-snap-align: end; }
}
"#;

const SHADOW_RULES: &str = r#"
slot { display: contents; }
#container {
  display: flex; flex-direction: column; width: 100%; height: 100%; flex-shrink: 0;
  overflow-x: clip; overflow-y: scroll; overscroll-behavior: contain;
  scroll-snap-type: y mandatory; contain: content;
}
#placeholder-top, #placeholder-bot { min-height: 30%; width: 100%; flex-shrink: 0; }
#content {
  display: flex; flex-direction: column; width: 100%; height: 100%; flex-shrink: 0;
  scroll-snap-align: center; scroll-initial-target: nearest;
}
:host([enable-refresh="false"]) #placeholder-top { display: none; }
:host([enable-loadmore="false"]) #placeholder-bot { display: none; }
"#;

pub(super) const HEADER_SHOW_EVENT: &str = "headershow";
pub(super) const HEADER_OFFSET_EVENT: &str = "headeroffset";
pub(super) const FOOTER_OFFSET_EVENT: &str = "footeroffset";
pub(super) const HEADER_RELEASED_EVENT: &str = "headerreleased";
pub(super) const FOOTER_RELEASED_EVENT: &str = "footerreleased";
pub(super) const START_REFRESH_EVENT: &str = "startrefresh";
pub(super) const START_LOAD_MORE_EVENT: &str = "startloadmore";

const LANDING_TOLERANCE: f64 = 1.0;

pub(super) fn define(document: &mut LynxDocument, events: ComponentEvents) {
  document.define(
    REFRESH_VIEW_TAG,
    Box::new(RefreshView {
      events,
      touch_count: TouchCount::default(),
      states: RefCell::default(),
      shadow_sheet: OnceCell::new(),
    }),
  );
}

struct RefreshView {
  events: ComponentEvents,
  touch_count: TouchCount,
  states: RefCell<FxHashMap<NodeId, RefreshState>>,
  shadow_sheet: OnceCell<ShadowSheet>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct RefreshState {
  manual: bool,
  refreshing: bool,
  loading: bool,
}

impl Default for RefreshState {
  fn default() -> Self {
    Self {
      manual: true,
      refreshing: false,
      loading: false,
    }
  }
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Pull {
  header: Option<Shown>,
  footer: Option<Shown>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Shown {
  percent: f64,
  height: f64,
}

impl Shown {
  fn showing(self) -> bool {
    self.percent > 0.0
  }

  fn fully(self) -> bool {
    self.percent >= 1.0
  }

  fn rests_on(self) -> bool {
    self.percent >= 1.0 - LANDING_TOLERANCE / self.height
  }
}

impl Pull {
  fn read(document: &LynxDocument, view: NodeId) -> Option<Self> {
    let container = container(document, view)?;
    let scroll_box = rendered_scroll_box(document, container)?;
    let top = f64::from(scroll_box.offset.y);
    let bottom = top + f64::from(scroll_box.scrollport.height);
    let rect = |end: Option<NodeId>| {
      let end = end.filter(|&end| generates_box(document, end))?;
      rect_in_scroller(document, container, end).filter(|rect| rect.height() > 0.0)
    };
    Some(Self {
      header: rect(header(document, view)).map(|rect| {
        let height = f64::from(rect.height());
        Shown {
          percent: (f64::from(rect.max_y()) - top) / height,
          height,
        }
      }),
      footer: rect(footer(document, view)).map(|rect| {
        let height = f64::from(rect.height());
        Shown {
          percent: (bottom - f64::from(rect.min_y())) / height,
          height,
        }
      }),
    })
  }
}

fn offset_detail(dragging: bool, percent: f64) -> ComponentDetail {
  ComponentDetail::Fields(smallvec![
    ("isDragging", Field::Bool(dragging)),
    ("offsetPercent", Field::Number(percent)),
  ])
}

impl RefreshView {
  fn scrolled(&self, document: &LynxDocument, view: NodeId) {
    let show = document.has_listener(view, HEADER_SHOW_EVENT);
    let header_offset = document.has_listener(view, HEADER_OFFSET_EVENT);
    let footer_offset = document.has_listener(view, FOOTER_OFFSET_EVENT);
    if !(show || header_offset || footer_offset) {
      return;
    }
    let Some(pull) = Pull::read(document, view) else {
      return;
    };
    let dragging = self.touch_count.is_down(view);
    if let Some(Shown { percent, .. }) = pull.header.filter(|shown| shown.showing()) {
      for (name, wanted) in [
        (HEADER_SHOW_EVENT, show),
        (HEADER_OFFSET_EVENT, header_offset),
      ] {
        if wanted {
          self
            .events
            .queue_detailed(view, name, offset_detail(dragging, percent));
        }
      }
    }
    if let Some(Shown { percent, .. }) = pull.footer.filter(|shown| shown.showing())
      && footer_offset
    {
      self
        .events
        .queue_detailed(view, FOOTER_OFFSET_EVENT, offset_detail(dragging, percent));
    }
  }

  fn scroll_ended(&self, document: &LynxDocument, view: NodeId) {
    let Some(pull) = Pull::read(document, view) else {
      return;
    };
    let on_header = pull.header.is_some_and(Shown::rests_on);
    let on_footer = pull.footer.is_some_and(Shown::rests_on);
    let (refresh, load, manual) = {
      let mut states = self.states.borrow_mut();
      let state = states.entry(view).or_default();
      let refresh = on_header && !state.refreshing;
      let load = on_footer && !state.loading;
      state.refreshing = on_header;
      state.loading = on_footer;
      (refresh, load, state.manual)
    };
    if refresh && document.has_listener(view, START_REFRESH_EVENT) {
      self.events.queue_detailed(
        view,
        START_REFRESH_EVENT,
        ComponentDetail::Fields(smallvec![("isManual", Field::Bool(manual))]),
      );
    }
    if load && document.has_listener(view, START_LOAD_MORE_EVENT) {
      self.events.queue(view, START_LOAD_MORE_EVENT);
    }
  }

  fn released(&self, document: &LynxDocument, view: NodeId) {
    let Some(pull) = Pull::read(document, view) else {
      return;
    };
    if pull.header.is_some_and(Shown::fully) && document.has_listener(view, HEADER_RELEASED_EVENT) {
      self.events.queue(view, HEADER_RELEASED_EVENT);
    }
    if pull.footer.is_some_and(Shown::fully) && document.has_listener(view, FOOTER_RELEASED_EVENT) {
      self.events.queue(view, FOOTER_RELEASED_EVENT);
    }
    let auto = document
      .get(view)
      .is_some_and(|element| element.attribute("enable-auto-loadmore").as_deref() == Some("true"));
    if auto && pull.footer.is_some_and(Shown::showing) {
      let load = {
        let mut states = self.states.borrow_mut();
        let state = states.entry(view).or_default();
        !std::mem::replace(&mut state.loading, true)
      };
      if load && document.has_listener(view, START_LOAD_MORE_EVENT) {
        self.events.queue(view, START_LOAD_MORE_EVENT);
      }
    }
  }

  fn auto_start_refresh(&self, document: &mut LynxDocument, view: NodeId) {
    auto_start_refresh(document, view);
    if Pull::read(document, view).is_none_or(|pull| pull.header.is_none()) {
      return;
    }
    let refresh = {
      let mut states = self.states.borrow_mut();
      let state = states.entry(view).or_default();
      state.manual = false;
      let refresh = (!std::mem::replace(&mut state.refreshing, true)).then_some(state.manual);
      state.manual = true;
      refresh
    };
    if let Some(manual) = refresh
      && document.has_listener(view, START_REFRESH_EVENT)
    {
      self.events.queue_detailed(
        view,
        START_REFRESH_EVENT,
        ComponentDetail::Fields(smallvec![("isManual", Field::Bool(manual))]),
      );
    }
  }

  fn finish(&self, document: &mut LynxDocument, view: NodeId, loading: bool) {
    finish(document, view);
    if let Some(state) = self.states.borrow_mut().get_mut(&view) {
      if loading {
        state.loading = false;
      } else {
        state.refreshing = false;
      }
    }
  }
}

impl CustomElement for RefreshView {
  fn observed_events(&self) -> &'static [&'static str] {
    &[
      SLOT_CHANGE,
      SCROLL_EVENT,
      SCROLL_END_EVENT,
      TOUCH_START,
      TOUCH_END,
      TOUCH_CANCEL,
    ]
  }

  fn disconnected_callback(&self, _document: &LynxDocument, element: NodeId) {
    self.touch_count.forget(element);
  }

  fn freed(&self, element: NodeId) {
    self.states.borrow_mut().remove(&element);
    self.touch_count.forget(element);
  }

  fn constructed(&self, document: &mut LynxDocument, element: NodeId) {
    let shadow = document.attach_shadow(element);
    let sheet = self
      .shadow_sheet
      .get_or_init(|| document.parse_shadow_stylesheet(SHADOW_RULES));
    document.add_shadow_sheet(shadow, sheet);
    let container = div(document, "container");
    let top = div(document, "placeholder-top");
    let header = named_slot(document, "header");
    let content = div(document, "content");
    let slot = document.create_element("slot");
    document.append_child(content, slot);
    let footer = named_slot(document, "footer");
    let bottom = div(document, "placeholder-bot");
    for part in [top, header, content, footer, bottom] {
      document.append_child(container, part);
    }
    document.append_child(shadow, container);
  }

  fn handle_event(&self, document: &mut LynxDocument, element: NodeId, event: &ElementEvent<'_>) {
    match event.type_name() {
      SLOT_CHANGE => {
        if event.phase() == EventPhase::Bubbling {
          slot_ends(document, event.target());
        }
      }
      name @ (SCROLL_EVENT | SCROLL_END_EVENT) => {
        if container(document, element) != Some(event.target()) {
          return;
        }
        if name == SCROLL_EVENT {
          self.scrolled(document, element);
        } else {
          self.scroll_ended(document, element);
        }
      }
      name => {
        if self.touch_count.observe(element, event) && name == TOUCH_END {
          self.released(document, element);
        }
      }
    }
  }

  fn invoke(
    &self,
    document: &mut LynxDocument,
    element: NodeId,
    call: MethodCall<'_>,
  ) -> MethodOutcome {
    match call.name {
      "finishRefresh" => self.finish(document, element, false),
      "finishLoadMore" => self.finish(document, element, true),
      "autoStartRefresh" => self.auto_start_refresh(document, element),
      _ => return MethodOutcome::NotFound,
    }
    MethodOutcome::Done
  }
}

fn slot_ends(document: &mut LynxDocument, slot: NodeId) {
  if document
    .get(slot)
    .is_none_or(|node| node.attribute("name").is_some())
  {
    return;
  }
  let moves: Vec<(NodeId, &str)> = document
    .assigned_nodes(slot)
    .iter()
    .filter_map(|&node| match document.get(node).and_then(Node::tag_name)? {
      REFRESH_HEADER_TAG => Some((node, "header")),
      REFRESH_FOOTER_TAG => Some((node, "footer")),
      _ => None,
    })
    .collect();
  for (node, name) in moves {
    document.set_attribute(node, "slot", name);
  }
}

fn finish(document: &mut LynxDocument, view: NodeId) {
  if let Some(content) = content(document, view) {
    scroll_into_view(
      document,
      content,
      ScrollLogicalPosition::Center,
      ScrollBehavior::Smooth,
    );
  }
}

fn auto_start_refresh(document: &mut LynxDocument, view: NodeId) {
  if let Some(header) = header(document, view) {
    scroll_into_view(
      document,
      header,
      ScrollLogicalPosition::Start,
      ScrollBehavior::Instant,
    );
  }
}

fn scroll_into_view(
  document: &mut LynxDocument,
  target: NodeId,
  block: ScrollLogicalPosition,
  behavior: ScrollBehavior,
) {
  document.scroll_into_view(
    target,
    ScrollIntoViewOptions {
      behavior,
      block,
      inline: ScrollLogicalPosition::Nearest,
      container: ScrollIntoViewContainer::Nearest,
    },
  );
}

fn div(document: &mut LynxDocument, id: &str) -> NodeId {
  let div = document.create_element("div");
  document.set_id_attribute(div, Some(id));
  div
}

fn named_slot(document: &mut LynxDocument, name: &str) -> NodeId {
  let slot = document.create_element("slot");
  document.set_attribute(slot, "name", name);
  slot
}

pub(crate) fn container(document: &LynxDocument, view: NodeId) -> Option<NodeId> {
  let root = document.shadow_root(view)?;
  document
    .get(root)?
    .children()
    .find(|child| child.is_element())
    .map(Node::id)
}

fn content(document: &LynxDocument, view: NodeId) -> Option<NodeId> {
  let container = container(document, view)?;
  document
    .get(container)?
    .children()
    .find(|child| child.attribute("id").as_deref() == Some("content"))
    .map(Node::id)
}

fn header(document: &LynxDocument, view: NodeId) -> Option<NodeId> {
  slotted(document, view, "header")
}

fn footer(document: &LynxDocument, view: NodeId) -> Option<NodeId> {
  slotted(document, view, "footer")
}

fn slotted(document: &LynxDocument, view: NodeId, name: &str) -> Option<NodeId> {
  let container = container(document, view)?;
  let slot = document
    .get(container)?
    .children()
    .find(|child| {
      child.tag_name() == Some("slot") && child.attribute("name").as_deref() == Some(name)
    })?
    .id();
  document
    .assigned_nodes(slot)
    .iter()
    .copied()
    .find(|&node| document.get(node).is_some_and(Node::is_element))
}

#[cfg(test)]
mod tests {
  #![allow(clippy::float_cmp)]

  use crate::link::scroll::ScrollBehavior;
  use crate::link::stylo::properties::PropertyId;
  use crate::link::stylo::values::computed::Display;
  use crate::link::{MethodCall, MethodOutcome, NodeId, Vector2D};

  use super::super::test_support::{
    TestDocument as _, child, document, element_under, style_of, with_component_events,
  };
  use super::super::{ComponentEvents, LynxDocument, PageConfig};
  use super::{REFRESH_FOOTER_TAG, REFRESH_HEADER_TAG, REFRESH_VIEW_TAG};

  fn value(document: &LynxDocument, element: NodeId, property: &str) -> String {
    let id = PropertyId::parse_enabled_for_all_content(property)
      .unwrap_or_else(|()| panic!("unknown property `{property}`"));
    let declaration = id
      .as_shorthand()
      .err()
      .unwrap_or_else(|| panic!("`{property}` is a shorthand"));
    style_of(document, element).computed_value_to_string(declaration)
  }

  fn display(document: &LynxDocument, element: NodeId) -> Display {
    style_of(document, element).slow_clone_display()
  }

  struct Built {
    document: LynxDocument,
    events: ComponentEvents,
    view: NodeId,
    header: NodeId,
    content: NodeId,
    footer: NodeId,
  }

  impl Built {
    fn new(attributes: &[(&str, &str)], content_tag: &str) -> Self {
      Self::with_config(PageConfig::default(), attributes, content_tag)
    }

    fn with_config(config: PageConfig, attributes: &[(&str, &str)], content_tag: &str) -> Self {
      let (mut document, events) = with_component_events(config);
      let view = child(
        &mut document,
        REFRESH_VIEW_TAG,
        "width: 393px; height: 800px",
      );
      for (name, value) in attributes {
        document.set_attribute(view, name, value);
      }
      let header = element_under(&mut document, view, REFRESH_HEADER_TAG, "height: 50px");
      let content = element_under(&mut document, view, content_tag, "height: 100%");
      let footer = element_under(&mut document, view, REFRESH_FOOTER_TAG, "height: 50px");
      Self {
        document,
        events,
        view,
        header,
        content,
        footer,
      }
    }

    fn container(&self) -> NodeId {
      super::container(&self.document, self.view).expect("every refresh view has one")
    }

    fn parts(&self) -> Vec<NodeId> {
      self
        .document
        .get(self.container())
        .expect("live")
        .child_ids()
        .to_vec()
    }

    fn snap_points(&self) -> Vec<f32> {
      let positions = self
        .document
        .snap_positions(self.container())
        .expect("a snapping container");
      positions
        .y()
        .expect("snaps on y")
        .points
        .iter()
        .map(|point| {
          assert_eq!(point.min, point.max, "no snap area outgrows the port");
          point.min
        })
        .collect()
    }

    fn scroll_to(&mut self, y: f32) {
      let container = self.container();
      self.document.scroll_to(container, Vector2D::new(0.0, y));
      self.document.advance_scroll_timelines(&[container]);
      self.document.layout_with_relevance();
    }

    fn at_rest(&mut self) {
      self.document.layout_with_relevance();
      let _ = self.document.take_scroll_moves();
    }

    fn invoke(&mut self, name: &str, params: &str) -> MethodOutcome {
      self
        .document
        .invoke_element_method(self.view, MethodCall { name, params })
    }

    fn offset(&self) -> Vector2D<f32> {
      self.document.scroll_offset(self.container())
    }

    fn pending(&mut self) -> Option<(Vector2D<f32>, ScrollBehavior)> {
      let container = self.container();
      self.document.layout_with_relevance();
      self.document.requested_scroll(container)
    }
  }

  #[test]
  fn the_header_and_footer_are_slotted_around_the_content() {
    let mut built = Built::new(&[], "view");
    built.document.layout();
    let document = &built.document;
    let parts = built.parts();
    let ids: Vec<_> = parts
      .iter()
      .map(|part| {
        let node = document.get(*part).expect("live");
        (
          node.tag_name().map(str::to_owned),
          node
            .attribute("id")
            .or(node.attribute("name"))
            .map(std::borrow::Cow::into_owned),
        )
      })
      .collect();
    let named = |tag: &str, name: &str| (Some(tag.to_owned()), Some(name.to_owned()));
    assert_eq!(
      ids,
      [
        named("div", "placeholder-top"),
        named("slot", "header"),
        named("div", "content"),
        named("slot", "footer"),
        named("div", "placeholder-bot"),
      ]
    );
    let default_slot = document.get(parts[2]).expect("live").child_ids()[0];
    assert_eq!(document.assigned_nodes(parts[1]), [built.header]);
    assert_eq!(document.assigned_nodes(default_slot), [built.content]);
    assert_eq!(document.assigned_nodes(parts[3]), [built.footer]);
    let slot_of = |node: NodeId| document.get(node).and_then(|node| node.attribute("slot"));
    assert_eq!(slot_of(built.header).as_deref(), Some("header"));
    assert_eq!(slot_of(built.footer).as_deref(), Some("footer"));
    assert_eq!(slot_of(built.content), None);
    for slot in [parts[1], default_slot, parts[3]] {
      assert_eq!(display(document, slot), Display::Contents);
    }
    assert_eq!(
      document.get(built.view).expect("live").child_ids(),
      [built.header, built.content, built.footer]
    );
    assert_eq!(
      document.scroll_box(built.view),
      None,
      "the host does not scroll"
    );
  }

  #[test]
  fn only_the_first_header_and_footer_generate_a_box() {
    let mut built = Built::new(&[], "view");
    let second_header = element_under(&mut built.document, built.view, REFRESH_HEADER_TAG, "");
    let second_footer = element_under(&mut built.document, built.view, REFRESH_FOOTER_TAG, "");
    let stray = child(&mut built.document, REFRESH_HEADER_TAG, "height: 50px");
    built.document.layout();
    let document = &built.document;
    let slot_of = |node: NodeId| document.get(node).and_then(|node| node.attribute("slot"));
    assert_eq!(slot_of(second_header).as_deref(), Some("header"));
    assert_eq!(slot_of(second_footer).as_deref(), Some("footer"));
    assert_eq!(slot_of(stray), None);
    for (element, expected) in [
      (built.header, Display::Linear),
      (built.footer, Display::Linear),
      (second_header, Display::None),
      (second_footer, Display::None),
      (stray, Display::None),
    ] {
      assert_eq!(display(document, element), expected);
    }
  }

  #[test]
  fn the_header_and_footer_follow_the_display_switch() {
    for (linear, expected) in [(true, Display::Linear), (false, Display::Flex)] {
      let config = PageConfig {
        default_display_linear: linear,
        ..PageConfig::default()
      };
      let mut built = Built::with_config(config, &[], "view");
      built.document.layout();
      for end in [built.header, built.footer] {
        assert_eq!(display(&built.document, end), expected, "linear={linear}");
      }
    }
  }

  #[test]
  fn enable_refresh_and_enable_loadmore_false_hide_their_ends() {
    for (attribute, shown) in [
      (None, true),
      (Some("true"), true),
      (Some(""), true),
      (Some("false"), false),
    ] {
      for (name, end, placeholder) in [("enable-refresh", 0, 0), ("enable-loadmore", 2, 4)] {
        let attributes: Vec<_> = attribute.map(|value| (name, value)).into_iter().collect();
        let mut built = Built::new(&attributes, "view");
        built.document.layout();
        let ends = [built.header, built.content, built.footer];
        let expected = if shown {
          Display::Linear
        } else {
          Display::None
        };
        assert_eq!(
          display(&built.document, ends[end]),
          expected,
          "{name}={attribute:?}"
        );
        let placeholder = built.parts()[placeholder];
        assert_eq!(
          display(&built.document, placeholder) != Display::None,
          shown,
          "{name}={attribute:?}"
        );
      }
    }
  }

  #[test]
  fn the_view_opens_on_its_content_with_the_ends_out_of_view() {
    for (attributes, height, offset) in [
      (vec![], 1380.0, 290.0),
      (vec![("enable-refresh", "false")], 1090.0, 0.0),
      (vec![("enable-loadmore", "false")], 1090.0, 290.0),
    ] {
      let mut built = Built::new(&attributes, "view");
      built.document.layout_with_relevance();
      let container = built.container();
      let scroll_box = built
        .document
        .scroll_box(container)
        .expect("`#container` scrolls");
      assert_eq!(scroll_box.scrollport.height, 800.0, "{attributes:?}");
      assert_eq!(scroll_box.scroll_size.height, height, "{attributes:?}");
      assert_eq!(
        built.document.scroll_offset(container),
        Vector2D::new(0.0, offset),
        "{attributes:?}"
      );
      let content = built
        .document
        .rounded_layout(built.content)
        .expect("laid out");
      assert_eq!(
        (content.size.width, content.size.height),
        (393.0, 800.0),
        "{attributes:?}"
      );
    }
  }

  #[test]
  fn an_author_absolute_header_stays_in_the_column() {
    let mut built = Built::new(&[], "view");
    built
      .document
      .add_adopted_stylesheet("x-refresh-header { position: absolute !important; }");
    built
      .document
      .write_style(built.header, "height: 50px; position: absolute");
    built.document.layout_with_relevance();
    assert_eq!(value(&built.document, built.header, "position"), "relative");
    assert_eq!(value(&built.document, built.footer, "position"), "relative");
    let container = built.container();
    let scroll_box = built.document.scroll_box(container).expect("scrolls");
    assert_eq!(scroll_box.scroll_size.height, 1380.0);
    assert_eq!(
      built.document.scroll_offset(container),
      Vector2D::new(0.0, 290.0)
    );
  }

  #[test]
  fn a_header_or_footer_pulled_nine_tenths_in_becomes_a_snap_position() {
    let mut built = Built::new(&[], "view");
    built.document.layout_with_relevance();
    assert_eq!(built.snap_points(), [290.0]);
    assert_eq!(
      value(&built.document, built.header, "scroll-snap-align"),
      "none"
    );
    assert_eq!(
      value(&built.document, built.footer, "scroll-snap-align"),
      "none"
    );
    assert_eq!(
      value(&built.document, built.content, "scroll-snap-align"),
      "none"
    );

    for y in [190.0, 0.0, 244.0] {
      built.scroll_to(y);
      assert_eq!(
        value(&built.document, built.header, "scroll-snap-align"),
        "start",
        "at {y}"
      );
      assert_eq!(built.snap_points(), [240.0, 290.0], "at {y}");
    }
    built.scroll_to(250.0);
    assert_eq!(
      value(&built.document, built.header, "scroll-snap-align"),
      "none"
    );
    assert_eq!(built.snap_points(), [290.0]);

    for y in [490.0, 580.0, 336.0] {
      built.scroll_to(y);
      assert_eq!(
        value(&built.document, built.footer, "scroll-snap-align"),
        "end",
        "at {y}"
      );
      assert_eq!(built.snap_points(), [290.0, 340.0], "at {y}");
    }
    built.scroll_to(330.0);
    assert_eq!(
      value(&built.document, built.footer, "scroll-snap-align"),
      "none"
    );
    assert_eq!(built.snap_points(), [290.0]);
  }

  #[test]
  fn the_content_child_chains_on_y_into_the_container() {
    let mut built = Built::new(&[], "scroll-view");
    built.document.set_attribute(built.content, "bounces", "");
    built
      .document
      .add_adopted_stylesheet("scroll-view { overscroll-behavior: contain-bounce !important; }");
    built.document.layout();
    let container = built.container();
    for (property, expected) in [
      ("overscroll-behavior-x", "contain"),
      ("overscroll-behavior-y", "contain"),
      ("scroll-snap-type", "y mandatory"),
      ("contain", "content"),
    ] {
      assert_eq!(
        value(&built.document, container, property),
        expected,
        "{property}"
      );
    }
    assert_eq!(
      value(&built.document, built.content, "overscroll-behavior-y"),
      "auto"
    );
    assert_eq!(
      value(&built.document, built.content, "overscroll-behavior-x"),
      "contain-bounce"
    );
    for chrome in [built.header, built.footer] {
      assert_eq!(
        value(&built.document, chrome, "overscroll-behavior-y"),
        "auto"
      );
    }
  }

  #[test]
  fn auto_start_refresh_moves_the_header_to_its_snap_position_at_once() {
    let mut built = Built::new(&[], "view");
    built.at_rest();
    assert_eq!(built.invoke("autoStartRefresh", "{}"), MethodOutcome::Done);
    assert_eq!(built.offset(), Vector2D::new(0.0, 240.0), "at once");
    assert_eq!(
      built.pending(),
      Some((Vector2D::new(0.0, 240.0), ScrollBehavior::Instant))
    );
    assert_eq!(
      value(&built.document, built.header, "scroll-snap-align"),
      "start"
    );
    assert_eq!(built.snap_points(), [240.0, 290.0]);
  }

  #[test]
  fn finish_refresh_and_finish_load_more_scroll_the_content_back() {
    for (y, shown) in [(240.0, "header"), (340.0, "footer")] {
      for name in ["finishRefresh", "finishLoadMore"] {
        let mut built = Built::new(&[], "view");
        built.at_rest();
        built.scroll_to(y);
        assert_eq!(built.invoke(name, "{}"), MethodOutcome::Done, "{name}");
        assert_eq!(
          built.offset(),
          Vector2D::new(0.0, y),
          "{name} from the {shown}"
        );
        assert_eq!(
          built.pending(),
          Some((Vector2D::new(0.0, 290.0), ScrollBehavior::Smooth)),
          "{name} from the {shown}"
        );
      }
    }
  }

  #[test]
  fn finishing_at_the_content_records_nothing() {
    let mut built = Built::new(&[], "view");
    built.at_rest();
    for name in ["finishRefresh", "finishLoadMore"] {
      assert_eq!(built.invoke(name, "{}"), MethodOutcome::Done, "{name}");
      assert_eq!(built.offset(), Vector2D::new(0.0, 290.0), "{name}");
      assert_eq!(built.pending(), None, "{name}");
    }
  }

  #[test]
  fn auto_start_refresh_without_a_header_box_records_nothing() {
    let mut built = Built::new(&[("enable-refresh", "false")], "view");
    built.at_rest();
    assert_eq!(built.invoke("autoStartRefresh", "{}"), MethodOutcome::Done);
    assert_eq!(built.offset(), Vector2D::zero());
    assert_eq!(built.pending(), None);
  }

  #[test]
  fn auto_start_refresh_without_a_header_records_nothing() {
    let mut document = document();
    let view = child(
      &mut document,
      REFRESH_VIEW_TAG,
      "width: 393px; height: 800px",
    );
    element_under(&mut document, view, "view", "height: 100%");
    element_under(&mut document, view, REFRESH_FOOTER_TAG, "height: 50px");
    document.layout_with_relevance();
    let container = super::container(&document, view).expect("every refresh view has one");
    let _ = document.take_scroll_moves();
    let at_rest = document.scroll_offset(container);
    assert_eq!(
      at_rest,
      Vector2D::new(0.0, 240.0),
      "below the top placeholder"
    );
    assert_eq!(
      document.invoke_element_method(
        view,
        MethodCall {
          name: "autoStartRefresh",
          params: "{}",
        }
      ),
      MethodOutcome::Done
    );
    assert_eq!(document.scroll_offset(container), at_rest);
    assert_eq!(document.requested_scroll(container), None);
  }

  #[test]
  fn invoke_answers_the_three_methods_and_nothing_else() {
    for style in ["", "display: none"] {
      let mut built = Built::new(&[], "view");
      if !style.is_empty() {
        built.document.write_style(built.view, style);
      }
      built.at_rest();
      for name in ["finishRefresh", "finishLoadMore", "autoStartRefresh"] {
        for params in ["", "null", "{}"] {
          assert_eq!(
            built.invoke(name, params),
            MethodOutcome::Done,
            "{name}({params:?}) on {style:?}"
          );
        }
      }
      for name in ["selectTab", "scrollTo", "startRefresh", "finishrefresh"] {
        assert_eq!(
          built.invoke(name, "{}"),
          MethodOutcome::NotFound,
          "{name} on {style:?}"
        );
      }
      let container = built.container();
      if style.is_empty() {
        assert!(
          built.document.requested_scroll(container).is_some(),
          "the last call, `autoStartRefresh`, is pending"
        );
      } else {
        assert_eq!(built.document.scroll_box(container), None, "no box");
        assert_eq!(built.document.requested_scroll(container), None);
      }
    }
  }

  use crate::link::event::EventDetail;

  use super::super::scroll_container::tests::{listen, scrolled};
  use super::super::test_support::touched;
  use super::super::touch_count::{TOUCH_END, TOUCH_START};
  use super::super::{ComponentDetail, ComponentEvent, Field};
  use super::{
    FOOTER_OFFSET_EVENT, FOOTER_RELEASED_EVENT, HEADER_OFFSET_EVENT, HEADER_RELEASED_EVENT,
    HEADER_SHOW_EVENT, Pull, START_LOAD_MORE_EVENT, START_REFRESH_EVENT, Shown,
  };

  const EVERY_EVENT: [&str; 7] = [
    HEADER_SHOW_EVENT,
    HEADER_OFFSET_EVENT,
    FOOTER_OFFSET_EVENT,
    HEADER_RELEASED_EVENT,
    FOOTER_RELEASED_EVENT,
    START_REFRESH_EVENT,
    START_LOAD_MORE_EVENT,
  ];

  type Heard = (&'static str, Vec<(&'static str, Field)>);

  impl Built {
    fn listening(attributes: &[(&str, &str)], names: &[&str]) -> Self {
      let mut built = Self::new(attributes, "view");
      built.at_rest();
      for name in names {
        listen(&mut built.document, built.view, name);
      }
      built
    }

    fn pulled(&mut self, y: f32) {
      let container = self.container();
      scrolled(&mut self.document, container, Vector2D::new(0.0, y));
    }

    fn rests(&mut self, y: f32) {
      let container = self.container();
      self.document.scroll_to(container, Vector2D::new(0.0, y));
      self.document.dispatch_element_event(
        container,
        "scrollend",
        &EventDetail::None,
        false,
        false,
      );
    }

    fn touch(&mut self, name: &'static str) {
      touched(&mut self.document, self.content, name);
    }

    fn heard(&self) -> Vec<Heard> {
      self
        .events
        .take()
        .into_iter()
        .map(|event| match event {
          ComponentEvent::Detailed {
            node,
            name,
            detail: ComponentDetail::Fields(fields),
          } => {
            assert_eq!(node, self.view, "{name} is queued at the view");
            (name, fields.into_vec())
          }
          ComponentEvent::Plain { node, name } => {
            assert_eq!(node, self.view, "{name} is queued at the view");
            (name, Vec::new())
          }
          other => panic!("the view queues fields and `{{}}` events: {other:?}"),
        })
        .collect()
    }
  }

  fn offset(name: &'static str, dragging: bool, percent: f64) -> Heard {
    (
      name,
      vec![
        ("isDragging", Field::Bool(dragging)),
        ("offsetPercent", Field::Number(percent)),
      ],
    )
  }

  fn start_refresh(manual: bool) -> Heard {
    (START_REFRESH_EVENT, vec![("isManual", Field::Bool(manual))])
  }

  fn plain(name: &'static str) -> Heard {
    (name, Vec::new())
  }

  #[test]
  fn the_header_and_footer_are_measured_in_the_containers_coordinates() {
    let mut built = Built::new(&[], "view");
    built.at_rest();
    let container = built.container();
    let rect = |end| {
      let rect = super::super::scroll_container::rect_in_scroller(&built.document, container, end)
        .expect("laid out");
      (rect.min_x(), rect.min_y(), rect.width(), rect.height())
    };
    assert_eq!(rect(built.header), (0.0, 240.0, 393.0, 50.0));
    assert_eq!(rect(built.footer), (0.0, 1090.0, 393.0, 50.0));
    let shown = |percent| {
      Some(Shown {
        percent,
        height: 50.0,
      })
    };
    assert_eq!(
      Pull::read(&built.document, built.view),
      Some(Pull {
        header: shown(0.0),
        footer: shown(0.0),
      })
    );
  }

  #[test]
  fn nothing_is_queued_without_a_listener() {
    let mut built = Built::listening(&[], &[]);
    built.touch(TOUCH_START);
    built.pulled(200.0);
    built.touch(TOUCH_END);
    built.rests(240.0);
    built.rests(290.0);
    built.touch(TOUCH_START);
    built.pulled(400.0);
    built.touch(TOUCH_END);
    built.rests(340.0);
    built.rests(290.0);
    assert_eq!(built.invoke("autoStartRefresh", "{}"), MethodOutcome::Done);
    assert_eq!(built.heard(), []);
  }

  #[test]
  fn header_show_and_offset_report_how_far_the_header_is_pulled() {
    let mut built = Built::listening(&[], &[HEADER_SHOW_EVENT, HEADER_OFFSET_EVENT]);
    for y in [290.0, 300.0] {
      built.pulled(y);
      assert_eq!(built.heard(), [], "scrolled out at {y}");
    }
    for (y, percent) in [(265.0, 0.5), (240.0, 1.0), (0.0, 5.8)] {
      built.pulled(y);
      assert_eq!(
        built.heard(),
        [
          offset(HEADER_SHOW_EVENT, false, percent),
          offset(HEADER_OFFSET_EVENT, false, percent),
        ],
        "at {y}"
      );
    }
  }

  #[test]
  fn is_dragging_is_whether_a_finger_is_down() {
    let mut built = Built::listening(&[], &[HEADER_OFFSET_EVENT]);
    built.touch(TOUCH_START);
    built.pulled(280.0);
    assert_eq!(
      built.heard(),
      [offset(HEADER_OFFSET_EVENT, true, 0.2)],
      "no `headershow` listener"
    );
    built.touch(TOUCH_END);
    built.pulled(270.0);
    assert_eq!(built.heard(), [offset(HEADER_OFFSET_EVENT, false, 0.4)]);
  }

  #[test]
  fn an_inner_scrollers_scroll_is_not_the_containers() {
    let mut built = Built::new(&[], "scroll-view");
    element_under(
      &mut built.document,
      built.content,
      "view",
      "flex-shrink: 0; height: 1000px",
    );
    built.at_rest();
    listen(&mut built.document, built.view, HEADER_OFFSET_EVENT);
    let container = built.container();
    built
      .document
      .scroll_to(container, Vector2D::new(0.0, 265.0));
    scrolled(&mut built.document, built.content, Vector2D::new(0.0, 10.0));
    assert_eq!(built.heard(), []);
    built.pulled(265.0);
    assert_eq!(built.heard(), [offset(HEADER_OFFSET_EVENT, false, 0.5)]);
  }

  #[test]
  fn headerreleased_fires_at_a_lift_with_the_header_fully_pulled() {
    let mut built = Built::listening(&[], &[HEADER_RELEASED_EVENT]);
    built.touch(TOUCH_START);
    built.pulled(245.0);
    built.touch(TOUCH_END);
    assert_eq!(built.heard(), [], "90% is not enough");
    for y in [240.0, 100.0] {
      built.touch(TOUCH_START);
      built.pulled(y);
      assert_eq!(built.heard(), [], "nothing before the lift");
      built.touch(TOUCH_END);
      assert_eq!(built.heard(), [plain(HEADER_RELEASED_EVENT)], "at {y}");
    }
  }

  #[test]
  fn startrefresh_fires_once_per_rest_on_the_header() {
    let mut built = Built::listening(&[], &[START_REFRESH_EVENT]);
    built.rests(250.0);
    assert_eq!(built.heard(), [], "the header is not at its snap position");
    built.rests(240.0);
    assert_eq!(built.heard(), [start_refresh(true)]);
    built.rests(240.0);
    built.rests(239.5);
    assert_eq!(built.heard(), [], "the same refresh");
    built.rests(290.0);
    assert_eq!(built.heard(), [], "the rest on `#content` starts nothing");
    built.rests(240.75);
    assert_eq!(
      built.heard(),
      [start_refresh(true)],
      "a new pull, rounded within the pixel"
    );
    built.rests(290.0);
    built.rests(241.5);
    assert_eq!(built.heard(), [], "outside the pixel");
  }

  #[test]
  fn auto_start_refresh_fires_startrefresh_at_once_not_manual() {
    let mut built = Built::listening(&[], &[START_REFRESH_EVENT]);
    assert_eq!(built.invoke("autoStartRefresh", "{}"), MethodOutcome::Done);
    assert_eq!(built.heard(), [start_refresh(false)]);
    built.rests(240.0);
    assert_eq!(built.heard(), [], "the landing repeats nothing");
    assert_eq!(built.invoke("autoStartRefresh", "{}"), MethodOutcome::Done);
    assert_eq!(built.heard(), [], "the refresh is running");
    built.rests(290.0);
    built.rests(240.0);
    assert_eq!(built.heard(), [start_refresh(true)], "manual again");
  }

  #[test]
  fn finish_refresh_ends_the_refresh() {
    let mut built = Built::listening(&[], &[START_REFRESH_EVENT]);
    built.rests(240.0);
    assert_eq!(built.heard(), [start_refresh(true)]);
    assert_eq!(built.invoke("finishLoadMore", "{}"), MethodOutcome::Done);
    built.rests(240.0);
    assert_eq!(built.heard(), [], "a load's end is not the refresh's");
    assert_eq!(built.invoke("finishRefresh", "{}"), MethodOutcome::Done);
    built.rests(240.0);
    assert_eq!(built.heard(), [start_refresh(true)]);
    assert_eq!(built.invoke("finishRefresh", "{}"), MethodOutcome::Done);
    assert_eq!(built.invoke("autoStartRefresh", "{}"), MethodOutcome::Done);
    assert_eq!(built.heard(), [start_refresh(false)]);
  }

  #[test]
  fn footeroffset_reports_how_far_the_footer_is_pushed() {
    let mut built = Built::listening(&[], &[FOOTER_OFFSET_EVENT]);
    built.pulled(290.0);
    assert_eq!(built.heard(), []);
    built.touch(TOUCH_START);
    for (y, percent) in [(315.0, 0.5), (340.0, 1.0), (580.0, 5.8)] {
      built.pulled(y);
      assert_eq!(
        built.heard(),
        [offset(FOOTER_OFFSET_EVENT, true, percent)],
        "at {y}"
      );
    }
    built.touch(TOUCH_END);
    built.pulled(330.0);
    assert_eq!(built.heard(), [offset(FOOTER_OFFSET_EVENT, false, 0.8)]);
  }

  #[test]
  fn footerreleased_at_the_lift_and_startloadmore_at_the_rest() {
    let mut built = Built::listening(&[], &[FOOTER_RELEASED_EVENT, START_LOAD_MORE_EVENT]);
    built.touch(TOUCH_START);
    built.pulled(330.0);
    built.touch(TOUCH_END);
    assert_eq!(built.heard(), [], "80% is not enough");
    built.touch(TOUCH_START);
    built.pulled(345.0);
    built.touch(TOUCH_END);
    assert_eq!(built.heard(), [plain(FOOTER_RELEASED_EVENT)]);
    built.rests(340.0);
    assert_eq!(built.heard(), [plain(START_LOAD_MORE_EVENT)]);
    built.rests(340.0);
    assert_eq!(built.heard(), [], "the same load");
    built.rests(290.0);
    built.rests(339.5);
    assert_eq!(
      built.heard(),
      [plain(START_LOAD_MORE_EVENT)],
      "a new push, within the pixel"
    );
    assert_eq!(built.invoke("finishLoadMore", "{}"), MethodOutcome::Done);
    built.rests(340.0);
    assert_eq!(built.heard(), [plain(START_LOAD_MORE_EVENT)]);
  }

  #[test]
  fn enable_auto_loadmore_starts_the_load_at_the_lift() {
    let mut built = Built::listening(
      &[("enable-auto-loadmore", "true")],
      &[FOOTER_RELEASED_EVENT, START_LOAD_MORE_EVENT],
    );
    built.touch(TOUCH_START);
    built.pulled(300.0);
    built.touch(TOUCH_END);
    assert_eq!(built.heard(), [plain(START_LOAD_MORE_EVENT)]);
    built.rests(290.0);
    assert_eq!(built.heard(), []);
    built.touch(TOUCH_START);
    built.pulled(340.0);
    built.touch(TOUCH_END);
    assert_eq!(
      built.heard(),
      [plain(FOOTER_RELEASED_EVENT), plain(START_LOAD_MORE_EVENT)]
    );
    built.rests(340.0);
    assert_eq!(built.heard(), [], "the rest repeats nothing");

    for value in ["", "false", "TRUE"] {
      let mut built =
        Built::listening(&[("enable-auto-loadmore", value)], &[START_LOAD_MORE_EVENT]);
      built.touch(TOUCH_START);
      built.pulled(340.0);
      built.touch(TOUCH_END);
      assert_eq!(built.heard(), [], "{value:?}");
      built.rests(340.0);
      assert_eq!(built.heard(), [plain(START_LOAD_MORE_EVENT)], "{value:?}");
    }
  }

  #[test]
  fn an_end_turned_off_fires_nothing() {
    let mut built = Built::listening(&[("enable-refresh", "false")], &EVERY_EVENT);
    assert_eq!(built.offset(), Vector2D::zero(), "opens on `#content`");
    built.touch(TOUCH_START);
    built.pulled(10.0);
    assert_eq!(built.heard(), [offset(FOOTER_OFFSET_EVENT, true, 0.2)]);
    built.pulled(0.0);
    built.touch(TOUCH_END);
    built.rests(0.0);
    assert_eq!(built.invoke("autoStartRefresh", "{}"), MethodOutcome::Done);
    assert_eq!(built.heard(), []);

    let mut built = Built::listening(&[("enable-loadmore", "false")], &EVERY_EVENT);
    built.touch(TOUCH_START);
    built.pulled(290.0);
    built.touch(TOUCH_END);
    built.rests(290.0);
    assert_eq!(built.heard(), [], "the range ends on `#content`");
    built.rests(240.0);
    assert_eq!(
      built.heard(),
      [start_refresh(true)],
      "the header still works"
    );
  }
}
