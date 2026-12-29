// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Programmatic scroll requests: CSSOM-View's `scrollTo({behavior})`, Lynx's
//! `autoScroll`, and the re-aim of a scroll whose target moved.
//!
//! An instant request writes the document's own offset where it is made, so a
//! script that reads the offset next sees it, and the page places the
//! container there. A smooth one leaves the offset and gives the page the
//! target of a glide. Neither waits for a layout, and a request on a node that
//! is no scroll container, or has no box, does nothing.
//!
//! One that yields to the pointer moves nothing while a press or its fling
//! holds the container, nor while a glide runs that a script asked for.
//!
//! A scroll whose target moved while it runs, as a list cell does when the
//! cells above it take their real size, is re-aimed: the glide goes on from
//! where it is, at its speed, to the new place.

use euclid::default::Vector2D;

use super::{AutoScrollState, ScrollAction};
use crate::tree::document::{Document, NodeId};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScrollBehavior {
  Instant,
  Smooth,
}

impl Document {
  pub fn auto_scroll(&mut self, id: NodeId, rate: f32, horizontal: bool, stop_at_edge: bool) {
    debug_assert!(rate.is_finite(), "an auto-scroll rate must be finite");
    if self.scroll_box(id).is_none() {
      return;
    }
    self.end_scroll_aim(id);
    let run = ScrollAction::AutoScroll {
      rate,
      horizontal,
      stop_at_edge,
    };
    self.motion_mut().command(id, run);
    if rate == 0.0 && !self.scroll_motion().state_of(id).is_moved() {
      self.settle_at_rest(id);
    }
  }

  pub fn scroll_to_with(
    &mut self,
    id: NodeId,
    offset: Vector2D<f32>,
    behavior: ScrollBehavior,
  ) -> Vector2D<f32> {
    self
      .request_scroll(id, offset, behavior, false)
      .unwrap_or_default()
  }

  pub fn scroll_to_yielding(
    &mut self,
    id: NodeId,
    offset: Vector2D<f32>,
    behavior: ScrollBehavior,
  ) -> bool {
    self.request_scroll(id, offset, behavior, true).is_some()
  }

  pub(crate) fn follow_scroll_target(
    &mut self,
    id: NodeId,
    offset: Vector2D<f32>,
    behavior: ScrollBehavior,
  ) {
    if let Some(scroll_box) = self.scroll_box(id) {
      let target = scroll_box.admit(offset);
      self.command_scroll(id, target, behavior, false, true);
    }
  }

  pub(crate) fn request_scroll(
    &mut self,
    id: NodeId,
    offset: Vector2D<f32>,
    behavior: ScrollBehavior,
    yields_to_pointer: bool,
  ) -> Option<Vector2D<f32>> {
    debug_assert!(
      offset.x.is_finite() && offset.y.is_finite(),
      "scroll offsets must be finite, got {offset:?}"
    );
    let scroll_box = self.scroll_box(id)?;
    let target = scroll_box.admit(offset);
    self.end_scroll_aim(id);
    if yields_to_pointer && self.scroll_motion().refuses_yielding(id) {
      return None;
    }
    self.command_scroll(id, target, behavior, yields_to_pointer, false);
    Some(target)
  }

  fn command_scroll(
    &mut self,
    id: NodeId,
    target: Vector2D<f32>,
    behavior: ScrollBehavior,
    yields_to_pointer: bool,
    keeps_speed: bool,
  ) {
    match behavior {
      ScrollBehavior::Instant => {
        self.move_scroller(id, target);
        let motion = self.motion_mut();
        motion.command(id, ScrollAction::Place { to: target });
        if motion.state_of(id).auto_scroll == AutoScrollState::Off {
          self.settle_at_rest(id);
        }
      }
      ScrollBehavior::Smooth => {
        let glide = ScrollAction::Glide {
          to: target,
          yields_to_pointer,
          keeps_speed,
        };
        self.motion_mut().command(id, glide);
        self.layout_state_mut().output.note_relevance_moved(id);
      }
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::style::engine::StylesheetOrigin;
  use crate::tree::document::tests::device;

  fn scroller() -> (Document, NodeId) {
    let mut document: Document = Document::new(device(), "page");
    document.add_stylesheet(
      "page { display: flex; width: 800px; height: 600px; }
             .scroller { display: flex; flex-direction: column; overflow: scroll;
                         width: 100px; height: 100px; }
             .content { flex-shrink: 0; width: 100px; height: 400px; }",
      StylesheetOrigin::Author,
    );
    let root = document.document_element().id();
    let scroller = document.create_element("view");
    document.add_class(scroller, "scroller");
    document.append_child(root, scroller);
    let content = document.create_element("view");
    document.add_class(content, "content");
    document.append_child(scroller, content);
    document.layout_with_relevance();
    (document, scroller)
  }

  fn y(offset: f32) -> Vector2D<f32> {
    Vector2D::new(0.0, offset)
  }

  fn requested(document: &Document, id: NodeId) -> Option<Vector2D<f32>> {
    document.requested_scroll(id).map(|(target, _)| target)
  }

  #[test]
  fn an_instant_request_moves_the_document_clamped() {
    let (mut document, scroller) = scroller();
    let target = document.scroll_to_with(
      scroller,
      Vector2D::new(50.0, 900.0),
      ScrollBehavior::Instant,
    );
    assert_eq!(target, y(300.0), "clamped to the range");
    assert_eq!(document.scroll_offset(scroller), target);
    assert!(!document.is_scroll_moving(scroller));
  }

  #[test]
  fn a_smooth_request_leaves_the_offset_to_its_glide() {
    let (mut document, scroller) = scroller();
    document.scroll_to_with(scroller, y(120.0), ScrollBehavior::Smooth);
    assert_eq!(document.scroll_offset(scroller), Vector2D::zero());
    assert_eq!(
      document.requested_scroll(scroller),
      Some((y(120.0), ScrollBehavior::Smooth))
    );
  }

  #[test]
  fn a_re_aim_changes_the_end_of_the_glide() {
    let (mut document, scroller) = scroller();
    document.scroll_to_with(scroller, y(200.0), ScrollBehavior::Smooth);
    document.follow_scroll_target(scroller, y(900.0), ScrollBehavior::Smooth);
    assert_eq!(requested(&document, scroller), Some(y(300.0)), "clamped");
    assert_eq!(document.scroll_offset(scroller), Vector2D::zero());
    document.follow_scroll_target(scroller, y(100.0), ScrollBehavior::Instant);
    assert_eq!(document.scroll_offset(scroller), y(100.0));
    assert!(!document.is_scroll_moving(scroller));
  }

  #[test]
  fn the_target_is_clamped_again_to_the_range_the_layout_left() {
    let (mut document, scroller) = scroller();
    document.scroll_to_with(scroller, y(250.0), ScrollBehavior::Smooth);
    document.add_stylesheet(".content { height: 200px; }", StylesheetOrigin::Author);
    document.layout_with_relevance();
    assert_eq!(requested(&document, scroller), Some(y(100.0)));
  }

  #[test]
  fn a_circular_target_stands_anywhere_in_the_period() {
    let (mut document, node) = scroller();
    document.set_inline_style(node, "overscroll-behavior-y: circular");
    document.layout_with_relevance();
    assert_eq!(
      document.scroll_to_with(node, y(350.0), ScrollBehavior::Smooth),
      y(350.0),
      "past max, kept"
    );
    assert_eq!(
      document.scroll_to_with(node, y(-30.0), ScrollBehavior::Instant),
      y(370.0)
    );
    assert_eq!(document.scroll_offset(node), y(370.0));
  }

  #[test]
  fn the_latest_request_wins() {
    let (mut document, scroller) = scroller();
    document.scroll_to_with(scroller, y(100.0), ScrollBehavior::Smooth);
    document.scroll_to_with(scroller, y(200.0), ScrollBehavior::Instant);
    assert!(!document.is_scroll_moving(scroller));
    assert_eq!(document.scroll_offset(scroller), y(200.0));
  }

  #[test]
  fn a_node_that_is_no_scroll_container_takes_no_request() {
    let (mut document, scroller) = scroller();
    let root = document.document_element().id();
    assert_eq!(
      document.scroll_to_with(root, y(10.0), ScrollBehavior::Smooth),
      Vector2D::zero()
    );
    assert!(!document.scroll_to_yielding(root, y(10.0), ScrollBehavior::Smooth));
    document.auto_scroll(root, 60.0, false, true);
    assert_eq!(document.running_auto_scroll(root), None);
    assert!(!document.is_scroll_moving(root));
    assert!(!document.is_scroll_moving(scroller));
  }

  #[test]
  fn a_glide_ends_with_its_box_or_its_container_and_does_not_come_back() {
    for css in ["overflow: visible", "display: none"] {
      let (mut document, scroller) = scroller();
      document.scroll_to_with(scroller, y(100.0), ScrollBehavior::Smooth);
      document.set_inline_style(scroller, css);
      document.layout_with_relevance();
      assert!(!document.is_scroll_moving(scroller), "{css}");
      document.set_inline_style(scroller, "");
      document.layout_with_relevance();
      assert_eq!(document.requested_scroll(scroller), None, "{css}");
    }
  }

  #[test]
  fn a_request_and_an_auto_scroll_die_with_their_node() {
    let (mut document, scroller) = scroller();
    document.scroll_to_with(scroller, y(100.0), ScrollBehavior::Smooth);
    document.auto_scroll(scroller, 60.0, false, true);
    document.drop_subtree(scroller);
    assert!(!document.is_scroll_moving(scroller));
    assert_eq!(document.running_auto_scroll(scroller), None);
  }

  #[test]
  fn an_auto_scroll_and_a_request_stand_beside_each_other() {
    let (mut document, scroller) = scroller();
    document.scroll_to_with(scroller, y(40.0), ScrollBehavior::Smooth);
    document.auto_scroll(scroller, 60.0, false, true);
    assert_eq!(requested(&document, scroller), Some(y(40.0)));
    assert_eq!(
      document.running_auto_scroll(scroller),
      Some((60.0, false, true))
    );
    document.auto_scroll(scroller, 0.0, false, true);
    assert_eq!(document.running_auto_scroll(scroller), None);
    assert_eq!(requested(&document, scroller), Some(y(40.0)));
  }
}
