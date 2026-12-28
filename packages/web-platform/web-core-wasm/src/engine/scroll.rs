// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The scroll containers and the sticky boxes of the page (`docs/ui-ops.md`,
//! "Scrolling").
//!
//! The document owns every offset and drives every scroll. The view hands it
//! the pointer and the wheel events; `Engine::tick` moves what moves by itself
//! to the time of the frame; a flush sends each offset that is not the one the
//! page has. `SentScrolls` keeps what was sent of each container, so a flush
//! sends a thing once.
//!
//! The browser can still move a container: for a key, a focused box it brings
//! into view, an assistive tool, a script of the page. `adopt_scrolls` takes
//! the offset over, and keeps it as the one the page has, so it is not
//! written back.
//!
//! What a press or a wheel does is the document's to say. This module adds
//! which presses are not the document's to judge: one on a control the browser
//! runs. An `<input>` uses a mouse drag to select, and leaves a finger's to the
//! containers around it.
//!
//! Which axes a finger scrolls here and not in the page around the view
//! depends on the ranges of a container and of all above it, which no report
//! names. So the claimed axes of each container are read again in every flush
//! and compared, as its period is. While some container claims one the view
//! hears presses and wheels, under a name no event has.
//!
//! A box that sticks no longer is released before `SetLayout` places it again.
//! Everything else needs the boxes in place and goes last. No report names a
//! change of a sticky box's containing block either, so the known ones are
//! read again in every flush. There are few of each, and new ones are looked
//! for only among the nodes the flush created, revealed or restyled.

use rustc_hash::FxHashMap;
use web_core_engine::link::input::{PointerId, PointerKind};
use web_core_engine::link::layout::StickyBox;
use web_core_engine::link::scroll::{PointerAnswer, ScrollAxes, WheelAnswer, WheelUnit};
use web_core_engine::link::{NodeId, Point2D, Rect, Vector2D};
use web_core_engine::lynx::{AdoptedScroll, HeardScrolls, SCROLL_END_EVENT, SCROLL_EVENT};

use super::Engine;
use super::platform::Reconciled;
use crate::ops::scroll::{Frame, Point, Sticky};
use crate::ops::{Kind, NONE, ScrollOp};

const SCROLL_INPUT: &str = ":scroll";

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct ScrollReport {
  pub(crate) id: u32,
  pub(crate) offset: Vector2D<f32>,
  pub(crate) at_rest: bool,
}

#[derive(Debug, Default)]
struct SentScroller {
  claimed: ScrollAxes,
  circular: Option<(bool, f32)>,
  offset: Vector2D<f32>,
  moving: bool,
}

#[derive(Debug, Default)]
pub(crate) struct SentScrolls {
  scrollers: FxHashMap<NodeId, SentScroller>,
  sticky: FxHashMap<NodeId, Option<Sticky>>,
  hears_input: bool,
}

fn point(vector: Vector2D<f32>) -> Point {
  Point {
    x: vector.x,
    y: vector.y,
  }
}

fn frame(rect: Rect<f32>) -> Frame {
  Frame {
    x: rect.origin.x,
    y: rect.origin.y,
    width: rect.size.width,
    height: rect.size.height,
  }
}

fn sticky(sticky: &StickyBox) -> Sticky {
  let insets = sticky.insets;
  Sticky {
    insets: [insets.top, insets.right, insets.bottom, insets.left],
    frame: frame(sticky.rect),
    containing: frame(sticky.containing_block),
  }
}

impl Engine {
  pub(crate) fn pointer_down(
    &mut self,
    target: u32,
    pointer: PointerId,
    kind: PointerKind,
    at: Point2D<f32>,
    now: f64,
    prevented: bool,
  ) -> PointerAnswer {
    self.pointer_states.scrolled = None;
    let node = self.ids.node(target).filter(|node| {
      !matches!(
        (self.element_kind(*node), kind),
        (Kind::AreaControl | Kind::Video | Kind::WebView, _)
          | (Kind::LineControl, PointerKind::Mouse)
      )
    });
    let answer = node.map_or_else(PointerAnswer::default, |node| {
      self
        .document
        .pointer_down(node, pointer, kind, at, now, prevented)
    });
    self.end_scrolled_press(pointer, answer);
    answer
  }

  pub(crate) fn pointer_move(
    &mut self,
    pointer: PointerId,
    at: Point2D<f32>,
    now: f64,
    prevented: bool,
  ) -> PointerAnswer {
    let answer = self.document.pointer_move(pointer, at, now, prevented);
    self.end_scrolled_press(pointer, answer);
    answer
  }

  pub(crate) fn pointer_end(&mut self, pointer: PointerId, now: f64, cancelled: bool) {
    if cancelled {
      self.document.pointer_cancel(pointer, now);
    } else {
      self.document.pointer_up(pointer, now);
    }
    self.pointer_states.scrolled = None;
  }

  pub(crate) fn wheel(
    &mut self,
    target: u32,
    delta: Vector2D<f32>,
    unit: WheelUnit,
    now: f64,
    prevented: bool,
  ) -> WheelAnswer {
    self
      .ids
      .node(target)
      .map_or(WheelAnswer::NoContainer, |node| {
        self
          .document
          .scroll_wheel(node, delta, unit, now, prevented)
      })
  }

  pub(crate) fn set_mouse_drag_scrolls(&mut self, scrolls: bool) {
    self.mouse_drag_scrolls = scrolls;
    self.document.set_mouse_drag_scrolls(scrolls);
  }

  pub(crate) fn adopt_scrolls(&mut self, reports: &[ScrollReport]) -> bool {
    let mut known = false;
    for report in reports {
      let Some(node) = self
        .ids
        .node(report.id)
        .filter(|node| report.offset.is_finite() && self.document.is_scroll_container(*node))
      else {
        continue;
      };
      known = true;
      if let Some(sent) = self.scrolls.scrollers.get_mut(&node) {
        sent.offset = report.offset;
        sent.moving = false;
      }
      let scroll = AdoptedScroll {
        offset: report.offset,
        at_rest: report.at_rest,
      };
      self
        .components
        .adopt_scroll(&mut self.document, node, scroll);
    }
    known
  }

  pub(super) fn report_scrolls(&mut self) -> bool {
    let heard = self.heard_scrolls();
    !self
      .components
      .report_scrolls(&mut self.document, heard)
      .is_empty()
  }

  fn heard_scrolls(&self) -> HeardScrolls {
    HeardScrolls {
      scroll: self.hears(SCROLL_EVENT),
      scroll_end: self.hears(SCROLL_END_EVENT),
    }
  }

  fn hears(&self, name: &str) -> bool {
    self.document.has_listeners_for(name) || self.observed.contains(name)
  }

  pub(super) fn release_sticky(
    &mut self,
    reconciled: &Reconciled,
    restyled: impl Iterator<Item = NodeId>,
  ) -> Vec<NodeId> {
    for node in &reconciled.destroyed {
      self.scrolls.scrollers.remove(node);
      self.scrolls.sticky.remove(node);
    }
    let shown = reconciled.created.iter().chain(&reconciled.revealed);
    for node in shown.copied().chain(restyled) {
      if self.tree.shows(node) && self.document.sticky_box(node).is_some() {
        self.scrolls.sticky.entry(node).or_default();
      }
    }
    let mut released: Vec<NodeId> = self
      .scrolls
      .sticky
      .keys()
      .copied()
      .filter(|node| self.tree.shows(*node) && self.document.sticky_box(*node).is_none())
      .collect();
    released.sort_unstable_by_key(|node| self.ids.get(*node));
    for node in &released {
      self.scrolls.sticky.remove(node);
      let id = self.ids.get(*node).expect("a shown node has a number");
      self.writer.scroll(&ScrollOp::ClearSticky { id });
      self.tree.forget_layout(*node);
    }
    released
  }

  pub(super) fn sync_scrolls(&mut self, scrollers: &[NodeId], placed: &[NodeId]) {
    self.sync_scrollers(scrollers);
    self.sync_sticky(placed);
    self.sync_offsets();
    self.forward_scroll_input();
  }

  fn sync_scrollers(&mut self, scrollers: &[NodeId]) {
    let document = &self.document;
    self
      .scrolls
      .scrollers
      .retain(|node, _| document.scroll_box(*node).is_some() || !self.tree.shows(*node));
    let mut known: Vec<(u32, NodeId)> = scrollers
      .iter()
      .chain(self.scrolls.scrollers.keys())
      .filter(|node| self.tree.shows(**node))
      .filter_map(|node| Some((self.ids.get(*node)?, *node)))
      .collect();
    known.sort_unstable_by_key(|(id, _)| *id);
    known.dedup();
    for (id, node) in known {
      let Some(scroll_box) = document.scroll_box(node) else {
        continue;
      };
      let writer = &mut self.writer;
      let claimed = document.claimed_scroll_axes(node);
      let known = self.scrolls.scrollers.contains_key(&node);
      let sent = self.scrolls.scrollers.entry(node).or_default();
      if !known || claimed != sent.claimed {
        sent.claimed = claimed;
        writer.scroll(&ScrollOp::Track {
          id,
          x: claimed.x,
          y: claimed.y,
        });
      }
      let (x, y) = scroll_box.wrap_period();
      let circular = x
        .map(|period| (true, period))
        .or(y.map(|period| (false, period)));
      if circular != sent.circular {
        sent.circular = circular;
        writer.scroll(&ScrollOp::SetCircular {
          id,
          horizontal: circular.is_some_and(|(horizontal, _)| horizontal),
          period: circular.map(|(_, period)| period),
        });
      }
    }
  }

  fn sync_sticky(&mut self, placed: &[NodeId]) {
    let mut moved: Vec<(u32, Sticky)> = Vec::new();
    for (&node, sent) in &mut self.scrolls.sticky {
      if !self.tree.shows(node) {
        continue;
      }
      let (Some(now), Some(id)) = (self.document.sticky_box(node), self.ids.get(node)) else {
        continue;
      };
      let now = sticky(&now);
      if *sent != Some(now) || placed.contains(&node) {
        *sent = Some(now);
        moved.push((id, now));
      }
    }
    moved.sort_unstable_by_key(|(id, _)| *id);
    for (id, sticky) in moved {
      self.writer.scroll(&ScrollOp::SetSticky { id, sticky });
    }
  }

  fn sync_offsets(&mut self) {
    let document = &self.document;
    let mut moved: Vec<(u32, Vector2D<f32>, bool)> = Vec::new();
    for (&node, sent) in &mut self.scrolls.scrollers {
      if !self.tree.shows(node) {
        continue;
      }
      let (offset, moving) = (
        document.scroll_offset(node),
        document.is_scroll_moving(node),
      );
      if offset != sent.offset || (sent.moving && !moving) {
        (sent.offset, sent.moving) = (offset, moving);
        moved.push((
          self.ids.get(node).expect("a shown node has a number"),
          offset,
          moving,
        ));
      }
    }
    moved.sort_unstable_by_key(|(id, ..)| *id);
    for (id, offset, moving) in moved {
      self.writer.scroll(&ScrollOp::SetOffset {
        id,
        offset: point(offset),
        moving,
      });
    }
  }

  fn forward_scroll_input(&mut self) {
    let hears = self
      .scrolls
      .scrollers
      .values()
      .any(|sent| sent.claimed != ScrollAxes::default());
    if hears != self.scrolls.hears_input {
      self.scrolls.hears_input = hears;
      if hears {
        self.writer.enable_event(NONE, SCROLL_INPUT);
      } else {
        self.writer.disable_event(NONE, SCROLL_INPUT);
      }
    }
  }
}
