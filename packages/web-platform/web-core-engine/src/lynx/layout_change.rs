// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The two Lynx layout events: every element's `layoutchange`
//! (`bindlayoutchange`) and `<text>`'s `layout` (`bindlayout`).
//!
//! Neither has a standards counterpart with its event shape, so both live here
//! rather than in the document engine, over two primitives it has: the W3C
//! `ResizeObserver` ([`crate::link::ResizeEventHandler`]) for `layoutchange`,
//! and the per-pass text layout report list for `layout`.
//!
//! The choices `layoutchange` follows:
//!
//! - **Size changes only**, plus once on the first observation, as web-core's
//!   `ResizeObserver` on the element does. A move without a size change hears
//!   nothing, where native fires.
//! - **One observer for the document.** The entry names its target and there are no per-element
//!   options to keep apart, so nothing is gained from one observer per element.
//! - **Delivery is a posted entry after the layout**, so a handler's writes
//!   land in the next one.
//! - **The detail's rect is [`crate::link::Document::bounding_client_rect`]**,
//!   read at delivery: the transform-free walk `boundingClientRect` answers
//!   from, with nothing subtracted.
//!
//! An `overlay` generates no box, so its shadow `#dialog`'s box is observed
//! and the event is dispatched at the overlay, as web-core's
//! `layoutChangeTarget` does.
//!
//! Nothing here holds a node per registration. A freed element leaves the
//! observer through the primitive, and a forgotten realm takes its listener
//! rows with it without a `listenerClosed`: the delivery finds such an element
//! with no `layoutchange` row and unobserves it there. The handler only
//! records which targets resized; the realm half runs after the document
//! engine's loop with the document released.
//!
//! Turning the `<text>` report on lists nothing by itself: a listener filed
//! after the paragraph laid out hears nothing until it is laid out again,
//! which is native iOS's per-renderer latch (`LynxUIText.m:359-365`).
//!
//! A page with no registration of either kind pays at most one `is_empty` test
//! per layout.

use std::cell::RefCell;
use std::rc::Rc;

use crate::link::{NodeId, ResizeEventHandler, ResizeObserverEntry, ResizeObserverId};
use crate::lynx::page::value::HostArgument;
use rustc_hash::FxHashMap;

use crate::lynx::{LynxDocument, layout_change_target};

pub const LAYOUT_CHANGE_EVENT: &str = "layoutchange";

pub const TEXT_LAYOUT_EVENT: &str = "layout";

#[derive(Debug)]
struct LayoutChangeHandler {
  resized: Rc<RefCell<Vec<NodeId>>>,
}

impl ResizeEventHandler for LayoutChangeHandler {
  fn notify(
    &mut self,
    _document: &mut LynxDocument,
    _observer: ResizeObserverId,
    entries: Vec<ResizeObserverEntry>,
  ) {
    self
      .resized
      .borrow_mut()
      .extend(entries.iter().map(|entry| entry.target));
  }
}

#[derive(Debug, Default)]
pub struct LayoutChangeObserver {
  observer: Option<ResizeObserverId>,
  resized: Rc<RefCell<Vec<NodeId>>>,
  hosts: FxHashMap<NodeId, NodeId>,
}

impl LayoutChangeObserver {
  pub fn registration_follows(&mut self, document: &mut LynxDocument, node: NodeId, before: bool) {
    let now = document.has_listener(node, LAYOUT_CHANGE_EVENT);
    if now == before
      || !document
        .get(node)
        .is_some_and(crate::link::Node::is_element)
    {
      return;
    }
    if now {
      self.observe(document, node);
    } else {
      self.unobserve(document, node);
    }
  }

  pub fn changed_box(
    &mut self,
    document: &mut LynxDocument,
    target: NodeId,
    host: NodeId,
  ) -> Option<[(&'static str, HostArgument<'static>); 4]> {
    if document.get(host).is_none() || document.get(target).is_none() {
      return None;
    }
    if !document.has_listener(host, LAYOUT_CHANGE_EVENT) {
      self.unobserve(document, host);
      return None;
    }
    let rect = document.bounding_client_rect(target).unwrap_or_default();
    let number = |value: f32| HostArgument::Number(f64::from(value));
    Some([
      ("left", number(rect.origin.x)),
      ("top", number(rect.origin.y)),
      ("width", number(rect.size.width)),
      ("height", number(rect.size.height)),
    ])
  }

  fn observe(&mut self, document: &mut LynxDocument, node: NodeId) {
    let target = layout_change_target(document, node);
    self
      .hosts
      .retain(|target, host| document.get(*target).is_some() && document.get(*host).is_some());
    if target != node {
      self.hosts.insert(target, node);
    }
    let observer = *self.observer.get_or_insert_with(|| {
      document.create_resize_observer(Box::new(LayoutChangeHandler {
        resized: Rc::clone(&self.resized),
      }))
    });
    document.observe_resize(observer, target);
  }

  fn unobserve(&mut self, document: &mut LynxDocument, node: NodeId) {
    let target = layout_change_target(document, node);
    self.hosts.remove(&target);
    if let Some(observer) = self.observer {
      document.unobserve_resize(observer, target);
    }
  }

  pub fn take_resized(&mut self, document: &LynxDocument) -> Vec<(NodeId, NodeId)> {
    let resized = std::mem::take(&mut *self.resized.borrow_mut());
    resized
      .into_iter()
      .filter_map(|target| {
        let host = self.hosts.get(&target).copied().unwrap_or(target);
        if document.get(target).is_some() && document.get(host).is_some() {
          Some((target, host))
        } else {
          self.hosts.remove(&target);
          None
        }
      })
      .collect()
  }
}
