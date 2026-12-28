// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! CSSOM-View scrolling: the scroll box model over the laid-out tree.
//!
//! The patched stylo's `overflow` keywords have no `auto`, and the three
//! non-`visible` values differ: `scroll` is user-scrollable; `hidden` is a
//! scroll container that moves only programmatically, since conflating it with
//! `scroll` would make every author-hidden box drag-scrollable; `clip` is no
//! scroll container at all. The Lynx UA default is `clip`, and that sheet is
//! [`crate::lynx`]'s.
//!
//! Offsets are admitted against live geometry on every read, so a relayout
//! that shrinks the scrolling area, or a restyle that stops the box being a
//! scroll container, corrects the observable offset without an
//! invalidation hook. A layout that shrinks the area past the offset also
//! writes the clamp back, so the area growing again does not carry the
//! container out to where it stood.
//!
//! The engine moves the containers itself ([`motion`], [`drag`], [`request`]);
//! a runtime shows the offsets, and gives back what a browser moved by itself.
//! A `circular` axis of `overscroll-behavior` has no boundary, so every offset
//! and snap position on it is normalized into its period instead of clamped.
//!
//! Deliberate limits:
//! - Only element boxes scroll. There is no viewport scrolling area: page scrolling is a
//!   runtime-policy concern the embedder resolves by making its own root element a scroll
//!   container.
//! - The scrolling area lacks the container's end-side padding (css-overflow-3 §2.2): the layout
//!   engine's content size omits it.
//! - There is no `scroll-behavior` property, so a script-facing scroll names its behavior outright.
//! - There is no stretch past the range. An offset outside of it cannot be shown by a real scroll
//!   container, so `overscroll-behavior: contain-bounce` clamps as `contain` does.

use crate::layout_engine::style::PositionProperty;
use euclid::default::{Size2D, Vector2D};
use smallvec::SmallVec;
use stylo::properties::ComputedValues;
use stylo::values::computed::OverscrollBehavior;

use crate::layout::{
  box_parent, establishes_absolute_containing_block, establishes_fixed_containing_block,
};
use crate::tree::document::{Document, NodeId};
use crate::tree::node::Node;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ScrollAxes {
  pub x: bool,
  pub y: bool,
}

pub(crate) mod anchoring;
#[cfg(test)]
mod behavior_tests;
mod chain;
mod curves;
mod drag;
pub(crate) mod initial_target;
mod into_view;
pub(crate) mod motion;
#[cfg(test)]
mod motion_tests;
mod request;
pub(crate) mod snap;
#[cfg(test)]
mod sticky_geometry_tests;

pub use drag::{PointerAnswer, WheelAnswer, WheelUnit};
pub use into_view::{ScrollIntoViewContainer, ScrollIntoViewOptions, ScrollLogicalPosition};
pub use request::ScrollBehavior;
pub use snap::{SnapAxis, SnapPoint};

impl ScrollAxes {
  pub(crate) const NONE: Self = Self { x: false, y: false };
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScrollBox {
  pub scrollport: Size2D<f32>,
  pub scroll_size: Size2D<f32>,
  pub offset: Vector2D<f32>,
  pub user_scrollable: ScrollAxes,
  pub(crate) bounce: ScrollAxes,
  pub(crate) circular: ScrollAxes,
  pub(crate) chains: ScrollAxes,
  pub(crate) capture: chain::CaptureAxes,
}

impl ScrollBox {
  #[must_use]
  pub fn max_offset(&self) -> Vector2D<f32> {
    Vector2D::new(
      (self.scroll_size.width - self.scrollport.width).max(0.0),
      (self.scroll_size.height - self.scrollport.height).max(0.0),
    )
  }

  #[must_use]
  pub fn wrap_period(&self) -> (Option<f32>, Option<f32>) {
    let max = self.max_offset();
    (
      wrap_period_axis(self.circular.x, max.x, self.scrollport.width),
      wrap_period_axis(self.circular.y, max.y, self.scrollport.height),
    )
  }

  #[must_use]
  pub(crate) fn wrap_axes(&self) -> ScrollAxes {
    let (x, y) = self.wrap_period();
    ScrollAxes {
      x: x.is_some(),
      y: y.is_some(),
    }
  }

  #[must_use]
  pub(crate) fn admit(&self, offset: Vector2D<f32>) -> Vector2D<f32> {
    let max = self.max_offset();
    let (period_x, period_y) = self.wrap_period();
    let axis = |value: f32, max: f32, period: Option<f32>| match period {
      Some(period) => wrap_axis(value, period),
      None => clamp_axis(value, max),
    };
    Vector2D::new(
      axis(offset.x, max.x, period_x),
      axis(offset.y, max.y, period_y),
    )
  }

  #[must_use]
  pub(crate) fn unwrapped_offset(&self) -> Vector2D<f32> {
    let max = self.max_offset();
    let (period_x, period_y) = self.wrap_period();
    Vector2D::new(
      unwrap_axis(self.offset.x, max.x, period_x),
      unwrap_axis(self.offset.y, max.y, period_y),
    )
  }
}

pub(crate) fn wrap_period_axis(circular: bool, max: f32, extent: f32) -> Option<f32> {
  (circular && max > 0.0).then_some(max + extent)
}

pub(crate) fn wrap_axis(value: f32, period: f32) -> f32 {
  let wrapped = value.rem_euclid(period);
  if wrapped.is_finite() && wrapped < period {
    wrapped
  } else {
    0.0
  }
}

pub(crate) fn unwrap_axis(value: f32, max: f32, period: Option<f32>) -> f32 {
  let Some(period) = period else {
    return value;
  };
  let wrapped = wrap_axis(value, period);
  if wrapped > max && period - wrapped < wrapped - max {
    wrapped - period
  } else {
    wrapped
  }
}

#[must_use]
pub(crate) fn is_scroll_container(style: &ComputedValues) -> bool {
  style.get_overflow_x().is_scrollable() || style.get_overflow_y().is_scrollable()
}

#[must_use]
fn user_scrollable_axes(style: &ComputedValues) -> ScrollAxes {
  ScrollAxes {
    x: style.get_overflow_x().is_user_scrollable(),
    y: style.get_overflow_y().is_user_scrollable(),
  }
}

#[must_use]
fn bouncing_axes(style: &ComputedValues) -> ScrollAxes {
  ScrollAxes {
    x: *style.get_overscroll_behavior_x() == OverscrollBehavior::ContainBounce,
    y: *style.get_overscroll_behavior_y() == OverscrollBehavior::ContainBounce,
  }
}

#[must_use]
fn circular_axes(style: &ComputedValues) -> ScrollAxes {
  ScrollAxes {
    x: *style.get_overscroll_behavior_x() == OverscrollBehavior::Circular,
    y: *style.get_overscroll_behavior_y() == OverscrollBehavior::Circular,
  }
}

fn clamp_axis(value: f32, max: f32) -> f32 {
  if value.is_finite() {
    value.clamp(0.0, max)
  } else {
    0.0
  }
}

pub(crate) fn resolve(
  style: &ComputedValues,
  layout: &crate::layout_engine::tree::Layout,
  stored: Vector2D<f32>,
) -> Option<ScrollBox> {
  if !is_scroll_container(style) {
    return None;
  }
  let scrollport = Size2D::new(
    (layout.size.width - layout.border.left - layout.border.right).max(0.0),
    (layout.size.height - layout.border.top - layout.border.bottom).max(0.0),
  );
  let scroll_size = Size2D::new(
    (layout.content_size.width - layout.border.left).max(scrollport.width),
    (layout.content_size.height - layout.border.top).max(scrollport.height),
  );
  let mut scroll_box = ScrollBox {
    scrollport,
    scroll_size,
    offset: Vector2D::zero(),
    user_scrollable: user_scrollable_axes(style),
    bounce: bouncing_axes(style),
    circular: circular_axes(style),
    chains: chain::chaining_axes(style),
    capture: chain::capture_axes(style),
  };
  scroll_box.offset = scroll_box.admit(stored);
  Some(scroll_box)
}

impl Document {
  #[must_use]
  pub fn is_scroll_container(&self, id: NodeId) -> bool {
    self.paint_style(id).is_some_and(is_scroll_container)
  }

  #[must_use]
  pub fn scroll_box(&self, id: NodeId) -> Option<ScrollBox> {
    let style = self.paint_style(id)?;
    if !is_scroll_container(style) {
      return None;
    }
    resolve(
      style,
      self.rounded_layout(id)?,
      self.stored_scroll_offset(id),
    )
  }

  #[must_use]
  pub fn scroll_offset(&self, id: NodeId) -> Vector2D<f32> {
    self
      .scroll_box(id)
      .map_or_else(Vector2D::zero, |scroll_box| scroll_box.offset)
  }

  fn stored_scroll_offset(&self, id: NodeId) -> Vector2D<f32> {
    self
      .slot(id)
      .and_then(|slot| self.layout_state().scroll_offsets.get(&slot))
      .copied()
      .unwrap_or_default()
  }

  pub fn scroll_to(&mut self, id: NodeId, offset: Vector2D<f32>) -> Vector2D<f32> {
    debug_assert!(
      offset.x.is_finite() && offset.y.is_finite(),
      "scroll offsets must be finite, got {offset:?}"
    );
    let Some(scroll_box) = self.scroll_box(id) else {
      return Vector2D::zero();
    };
    let admitted = scroll_box.admit(offset);
    if admitted != scroll_box.offset {
      self.clear_scroll_anchor(id);
      self.layout_state_mut().output.note_relevance_moved(id);
    }
    let slot = self
      .slot(id)
      .expect("a scroll container is a live node with layout-arena state");
    self
      .layout_state_mut()
      .scroll_offsets
      .insert(slot, admitted);
    admitted
  }

  pub(crate) fn clamp_scroll_offsets_after_layout(&mut self) {
    self.fit_motion_to_layout();
    if self.layout_state().scroll_offsets.is_empty() {
      return;
    }
    let stored: SmallVec<[(NodeId, Vector2D<f32>); 4]> = self
      .layout_state()
      .scroll_offsets
      .iter()
      .filter(|(_, offset)| **offset != Vector2D::zero())
      .map(|(&scroller, &offset)| (scroller, offset))
      .collect();
    for (scroller, offset) in stored {
      let Some(scroll_box) = self.scroll_box(scroller) else {
        continue;
      };
      if scroll_box.offset != offset && !self.in_skipped_subtree(scroller) {
        self.scroll_to_admitted(scroller, scroll_box.offset);
      }
    }
  }

  pub(crate) fn scroll_to_admitted(&mut self, scroller: NodeId, offset: Vector2D<f32>) {
    let state = self.layout_state_mut();
    state.scroll_offsets.insert(scroller, offset);
    state.output.note_relevance_moved(scroller);
    self.motion_mut().note_unannounced(scroller);
  }

  #[must_use]
  pub fn scroll_relevance_window(&self, id: NodeId) -> Option<(Vector2D<f32>, Vector2D<f32>)> {
    use crate::visual::{offset_window_axis, relevance_window_axis};
    let scroll_box = self.scroll_box(id)?;
    let max = scroll_box.max_offset();
    let wraps = scroll_box.wrap_axes();
    let offset = scroll_box.offset;
    let toward = self.motion_reach(id, &scroll_box);
    let axis = |offset: f32, toward: f32, max: f32, extent: f32, wraps: bool| {
      relevance_window_axis(
        offset_window_axis(offset, max, extent, wraps),
        toward,
        max,
        extent,
        wraps,
      )
    };
    let (low_x, high_x) = axis(
      offset.x,
      toward.x,
      max.x,
      scroll_box.scrollport.width,
      wraps.x,
    );
    let (low_y, high_y) = axis(
      offset.y,
      toward.y,
      max.y,
      scroll_box.scrollport.height,
      wraps.y,
    );
    Some((Vector2D::new(low_x, low_y), Vector2D::new(high_x, high_y)))
  }

  pub(crate) fn scroll_parent(&self, id: NodeId) -> Option<NodeId> {
    let node = self.get(id)?;
    if !node.is_element() {
      return node.flat_parent_id();
    }
    if node.arenas().top_layer().places_against_viewport(id) {
      return None;
    }
    let style = node.layout_computed_style()?;
    match *style.get_box().get_position() {
      PositionProperty::Absolute => Self::containing_block(node, false),
      PositionProperty::Fixed => Self::containing_block(node, true),
      PositionProperty::Static | PositionProperty::Relative | PositionProperty::Sticky => {
        box_parent(node).map(Node::id)
      }
    }
  }

  fn containing_block(node: &Node, fixed: bool) -> Option<NodeId> {
    let top_layer = node.arenas().top_layer();
    let mut current = box_parent(node);
    while let Some(ancestor) = current {
      let style = ancestor.layout_computed_style()?;
      let establishes = if fixed {
        establishes_fixed_containing_block(ancestor, style)
      } else {
        establishes_absolute_containing_block(ancestor, style)
      };
      if establishes {
        return Some(ancestor.id());
      }
      if !top_layer.is_empty() && top_layer.contains(ancestor.id()) {
        return None;
      }
      current = box_parent(ancestor);
    }
    None
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::style::engine::StylesheetOrigin;
  use crate::tree::document::tests::device;
  use stylo::values::computed::ScrollCapture;

  pub(super) fn nested_scrollers() -> (Document, NodeId, NodeId) {
    nested_scrollers_with("")
  }

  pub(super) fn nested_scrollers_with(extra_css: &str) -> (Document, NodeId, NodeId) {
    let mut document: Document = Document::new(device(), "page");
    document.add_stylesheet(
      &format!(
        "page {{ display: flex; width: 800px; height: 600px; }}
                 .outer {{ display: flex; overflow: scroll; width: 200px; height: 200px; }}
                 .inner {{ display: flex; overflow: scroll; width: 100px; height: 100px; }}
                 .content {{ flex-shrink: 0; width: 300px; height: 400px; }}
                 .tall {{ flex-shrink: 0; width: 100px; height: 1000px; }}
                 {extra_css}"
      ),
      StylesheetOrigin::Author,
    );
    let root = document.document_element().id();

    let outer = document.create_element("view");
    document.add_class(outer, "outer");
    document.append_child(root, outer);

    let inner = document.create_element("view");
    document.add_class(inner, "inner");
    document.append_child(outer, inner);

    let content = document.create_element("view");
    document.add_class(content, "content");
    document.append_child(inner, content);

    let filler = document.create_element("view");
    document.add_class(filler, "tall");
    document.append_child(outer, filler);

    document.layout();
    (document, outer, inner)
  }

  #[test]
  fn scroll_geometry_comes_from_the_scrollable_overflow_the_layout_left() {
    let (document, _outer, inner) = nested_scrollers();
    let scroll_box = document.scroll_box(inner).expect("inner is a scroll box");
    assert_eq!(scroll_box.scrollport, Size2D::new(100.0, 100.0));
    assert_eq!(scroll_box.scroll_size, Size2D::new(300.0, 400.0));
    assert_eq!(scroll_box.max_offset(), Vector2D::new(200.0, 300.0));
    assert_eq!(scroll_box.user_scrollable, ScrollAxes { x: true, y: true });
  }

  #[test]
  fn overflow_hidden_is_a_scroll_container_but_not_user_scrollable() {
    let mut document: Document = Document::new(device(), "page");
    document.add_stylesheet(
      "page { display: flex; width: 800px; height: 600px; }
             .clip { display: flex; overflow: hidden; width: 100px; height: 100px; }
             .content { flex-shrink: 0; width: 300px; height: 400px; }",
      StylesheetOrigin::Author,
    );
    let root = document.document_element().id();
    let clip = document.create_element("view");
    document.add_class(clip, "clip");
    document.append_child(root, clip);
    let content = document.create_element("view");
    document.add_class(content, "content");
    document.append_child(clip, content);
    document.layout();

    assert!(document.is_scroll_container(clip));
    let scroll_box = document.scroll_box(clip).expect("hidden still scrolls");
    assert_eq!(scroll_box.user_scrollable, ScrollAxes::NONE);
    assert_eq!(scroll_box.max_offset(), Vector2D::new(200.0, 300.0));

    assert_eq!(
      document.scroll_to(clip, Vector2D::new(50.0, 60.0)),
      Vector2D::new(50.0, 60.0)
    );
  }

  #[test]
  fn offsets_clamp_into_range() {
    let (mut document, _outer, inner) = nested_scrollers();

    assert_eq!(
      document.scroll_to(inner, Vector2D::new(-40.0, 9_000.0)),
      Vector2D::new(0.0, 300.0),
    );
    assert_eq!(document.scroll_offset(inner), Vector2D::new(0.0, 300.0));
  }

  #[test]
  fn a_shrinking_relayout_reclamps_the_offset_and_the_area_growing_back_leaves_it() {
    let (mut document, _outer, inner) = nested_scrollers();
    document.scroll_to(inner, Vector2D::new(200.0, 300.0));
    document.add_stylesheet(
      ".content { width: 120px; height: 120px; }",
      StylesheetOrigin::Author,
    );
    document.layout();
    assert_eq!(document.scroll_offset(inner), Vector2D::new(20.0, 20.0));

    document.add_stylesheet(
      ".content { width: 300px; height: 400px; }",
      StylesheetOrigin::Author,
    );
    document.layout();
    assert_eq!(
      document.scroll_offset(inner),
      Vector2D::new(20.0, 20.0),
      "the clamp was written back, so the area growing again moves nothing"
    );
  }

  #[test]
  fn a_box_that_stops_scrolling_reports_no_offset() {
    let (mut document, _outer, inner) = nested_scrollers();
    document.scroll_to(inner, Vector2D::new(0.0, 100.0));

    document.add_stylesheet(".inner { overflow: visible; }", StylesheetOrigin::Author);
    document.layout();

    assert!(!document.is_scroll_container(inner));
    assert_eq!(document.scroll_box(inner), None);
    assert_eq!(document.scroll_offset(inner), Vector2D::zero());
  }

  #[test]
  fn a_slotted_scroller_s_scroll_parent_is_the_shadow_scroller_around_its_slot() {
    let mut document: Document = Document::new(device(), "page");
    document.add_stylesheet(
            "page { display: flex; width: 800px; height: 600px; }
             .inner { display: flex; flex-shrink: 0; overflow: scroll; width: 100px; height: 100px; }
             .content { flex-shrink: 0; width: 100px; height: 400px; }",
            StylesheetOrigin::Author,
        );
    let root = document.document_element().id();
    let host = document.create_element("view");
    document.append_child(root, host);
    let shadow = document.attach_shadow(host);
    document.add_shadow_stylesheet(
      shadow,
      "slot { display: contents; }
             div { display: flex; flex-direction: column; overflow: scroll;
                   width: 100px; height: 200px; }
             span { display: block; flex-shrink: 0; height: 300px; }",
    );
    let outer = document.create_element("div");
    document.append_child(shadow, outer);
    let slot = document.create_element("slot");
    document.append_child(outer, slot);
    let filler = document.create_element("span");
    document.append_child(outer, filler);
    let inner = document.create_element("view");
    document.add_class(inner, "inner");
    document.append_child(host, inner);
    let content = document.create_element("view");
    document.add_class(content, "content");
    document.append_child(inner, content);
    document.layout();

    assert_eq!(document.scroll_parent(inner), Some(outer));
  }

  #[test]
  fn the_scroll_parent_follows_containing_blocks_not_dom_ancestry() {
    let mut document: Document = Document::new(device(), "page");
    document.add_stylesheet(
      "page { display: flex; position: relative; width: 800px; height: 600px; }
             .scroller { display: flex; flex-direction: column; overflow: scroll;
                         width: 100px; height: 100px; }
             .row { flex-shrink: 0; width: 100px; height: 100px; }
             .pinned { display: flex; position: absolute; left: 0; top: 0;
                       width: 50px; height: 50px; }",
      StylesheetOrigin::Author,
    );
    let root = document.document_element().id();
    let scroller = document.create_element("view");
    document.add_class(scroller, "scroller");
    document.append_child(root, scroller);
    for _ in 0..3 {
      let row = document.create_element("view");
      document.add_class(row, "row");
      document.append_child(scroller, row);
    }
    let pinned = document.create_element("view");
    document.add_class(pinned, "pinned");
    document.append_child(scroller, pinned);
    document.layout();
    assert_eq!(
      document.scroll_parent(pinned),
      Some(root),
      "an absolute box anchored on the page skips the scroller",
    );
    let row = document
      .get(scroller)
      .and_then(|node| node.child_ids().first().copied())
      .expect("the scroller has rows");
    assert_eq!(document.scroll_parent(row), Some(scroller));

    document.add_stylesheet(
      ".scroller { position: relative; }",
      StylesheetOrigin::Author,
    );
    document.layout();
    assert_eq!(document.scroll_parent(pinned), Some(scroller));
  }

  #[test]
  fn a_circular_axis_admits_every_offset_into_its_period() {
    let (mut document, _outer, inner) = nested_scrollers_with(
      ".inner { overscroll-behavior-y: circular; flex-shrink: 0; } .tall { width: 500px; }",
    );
    let scroll_box = document.scroll_box(inner).expect("inner is a scroll box");
    assert_eq!(scroll_box.circular, ScrollAxes { x: false, y: true });
    assert_eq!(scroll_box.bounce, ScrollAxes::NONE);
    assert_eq!(scroll_box.wrap_period(), (None, Some(400.0)));
    assert_eq!(scroll_box.wrap_axes(), ScrollAxes { x: false, y: true });
    for (to, admitted) in [
      (Vector2D::new(0.0, 1000.0), Vector2D::new(0.0, 200.0)),
      (Vector2D::new(0.0, 350.0), Vector2D::new(0.0, 350.0)),
      (Vector2D::new(0.0, -50.0), Vector2D::new(0.0, 350.0)),
      (Vector2D::new(-40.0, 400.0), Vector2D::new(0.0, 0.0)),
      (Vector2D::new(900.0, 0.0), Vector2D::new(200.0, 0.0)),
    ] {
      assert_eq!(document.scroll_to(inner, to), admitted, "{to:?}");
      assert_eq!(document.scroll_offset(inner), admitted, "{to:?}");
    }
  }

  #[test]
  fn a_circular_box_admits_the_period_and_unwraps_past_the_seams_midpoint() {
    let scroll_box = |offset: Vector2D<f32>, circular: ScrollAxes| ScrollBox {
      scrollport: Size2D::new(100.0, 100.0),
      scroll_size: Size2D::new(400.0, 400.0),
      offset,
      user_scrollable: ScrollAxes { x: true, y: true },
      bounce: ScrollAxes::NONE,
      circular,
      chains: ScrollAxes::NONE,
      capture: chain::CaptureAxes {
        x: ScrollCapture::Auto,
        y: ScrollCapture::Auto,
      },
    };
    let y = ScrollAxes { x: false, y: true };
    let at = |offset: f32| scroll_box(Vector2D::new(330.0, offset), y).unwrapped_offset();
    assert_eq!(at(320.0), Vector2D::new(330.0, 320.0), "nearer max");
    assert_eq!(at(350.0), Vector2D::new(330.0, 350.0), "a tie keeps it");
    assert_eq!(at(380.0), Vector2D::new(330.0, -20.0), "nearer the end");
    assert_eq!(at(120.0), Vector2D::new(330.0, 120.0), "inside the range");
    let circle = scroll_box(Vector2D::zero(), y);
    assert_eq!(
      circle.admit(Vector2D::new(f32::NAN, f32::INFINITY)),
      Vector2D::zero(),
      "nothing non-finite is admitted",
    );
    assert_eq!(
      circle.admit(Vector2D::new(-1.0e-12, -1.0e-12)),
      Vector2D::zero(),
      "a hair below the start is the start, never the period itself",
    );
    let flat = ScrollBox {
      scroll_size: Size2D::new(400.0, 100.0),
      ..circle
    };
    assert_eq!(
      flat.wrap_period(),
      (None, None),
      "nothing to scroll, no circle"
    );
    assert_eq!(flat.admit(Vector2D::new(0.0, 50.0)), Vector2D::zero());
  }
}
