// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Which of the nested scroll containers takes a scroll, and in which order.
//!
//! A scroll starts at a container and what that one cannot take goes to the
//! next one. The containers above it are found by containing block, not by
//! parent, so an absolute box does not scroll what it does not move with.
//!
//! css-overscroll-1 decides first how far the chain reaches: a container whose
//! `overscroll-behavior` is anything but `auto` on an axis is the last one on
//! it, `none` as well as `contain`, because there is no boundary effect to
//! tell them apart. `scroll-capture`, the engine's own extension, then only
//! changes the order within that reach: `nearest` puts a container right after
//! the one above it, which moves a folding header before the list under it.
//! The order is read per axis and per step, from the sign of the step, and an
//! axis whose order differs from the other's is walked on its own.
//!
//! A container that the user cannot scroll (`overflow: hidden`) still ends the
//! chain where its `overscroll-behavior` says so, but takes nothing. So a
//! chain starts at the first container over the target that either takes a
//! scroll or ends the chain on an axis.
//!
//! A container claims an axis when the user can scroll it there and it has a
//! range, or when its `overscroll-behavior` ends the chain there. What no
//! container over a target claims is the page's around the view, for a wheel
//! ([`super::drag`]) as for a finger, whose axes the runtime tells the browser.

use euclid::default::Vector2D;
use smallvec::SmallVec;
use stylo::properties::ComputedValues;
use stylo::values::computed::{OverscrollBehavior, ScrollCapture};

use super::{ScrollAxes, ScrollBox};
use crate::tree::document::{Document, NodeId};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CaptureAxes {
  pub(crate) x: ScrollCapture,
  pub(crate) y: ScrollCapture,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct ChainLink {
  pub(super) user_scrollable: ScrollAxes,
  pub(super) chains: ScrollAxes,
  pub(super) capture: CaptureAxes,
}

type Order = SmallVec<[usize; 4]>;

pub(super) fn chaining_axes(style: &ComputedValues) -> ScrollAxes {
  ScrollAxes {
    x: *style.get_overscroll_behavior_x() == OverscrollBehavior::Auto,
    y: *style.get_overscroll_behavior_y() == OverscrollBehavior::Auto,
  }
}

pub(super) fn capture_axes(style: &ComputedValues) -> CaptureAxes {
  CaptureAxes {
    x: *style.get_scroll_capture_x(),
    y: *style.get_scroll_capture_y(),
  }
}

fn defers(capture: ScrollCapture, step: f32) -> bool {
  match capture {
    ScrollCapture::Auto => false,
    ScrollCapture::Nearest => step != 0.0,
    ScrollCapture::NearestForward => step > 0.0,
    ScrollCapture::NearestBackward => step < 0.0,
  }
}

fn chain_order(
  links: &[ChainLink],
  capture: impl Fn(CaptureAxes) -> ScrollCapture,
  step: f32,
) -> Order {
  let mut order = Order::new();
  for index in (0..links.len()).rev() {
    let above = index + 1;
    if defers(capture(links[index].capture), step) && above < links.len() {
      let above_at = order
        .iter()
        .position(|&placed| placed == above)
        .expect("the link above was placed before this one");
      order.insert(above_at + 1, index);
    } else {
      order.insert(0, index);
    }
  }
  order
}

fn chain_reach(links: &[ChainLink], chains: impl Fn(&ChainLink) -> bool) -> usize {
  links
    .iter()
    .position(|link| !chains(link))
    .map_or(links.len(), |last| last + 1)
}

pub(super) fn drive_chain(
  links: &[ChainLink],
  delta: Vector2D<f32>,
  mut scroll: impl FnMut(usize, Vector2D<f32>) -> Vector2D<f32>,
) -> Vector2D<f32> {
  let reach_x = chain_reach(links, |link| link.chains.x);
  let reach_y = chain_reach(links, |link| link.chains.y);
  let mut consumed = Vector2D::zero();
  let mut walk = |order: &[usize], mut remaining: Vector2D<f32>| {
    for &index in order {
      let link = links[index];
      let admitted = Vector2D::new(
        if link.user_scrollable.x && index < reach_x {
          remaining.x
        } else {
          0.0
        },
        if link.user_scrollable.y && index < reach_y {
          remaining.y
        } else {
          0.0
        },
      );
      if admitted == Vector2D::zero() {
        continue;
      }
      let absorbed = scroll(index, admitted);
      consumed += absorbed;
      remaining -= absorbed;
      if remaining == Vector2D::zero() {
        break;
      }
    }
  };
  let order_x = chain_order(links, |capture| capture.x, delta.x);
  let order_y = chain_order(links, |capture| capture.y, delta.y);
  if order_x == order_y {
    walk(&order_x, delta);
  } else {
    walk(&order_x, Vector2D::new(delta.x, 0.0));
    walk(&order_y, Vector2D::new(0.0, delta.y));
  }
  consumed
}

impl ScrollBox {
  pub(super) const fn link(&self) -> ChainLink {
    ChainLink {
      user_scrollable: self.user_scrollable,
      chains: self.chains,
      capture: self.capture,
    }
  }
}

impl Document {
  pub(super) fn chain_start(&self, target: NodeId, axes: ScrollAxes) -> Option<NodeId> {
    let mut open = axes;
    let mut start = None;
    for (id, link) in self.scroll_chain(target) {
      let ScrollAxes { x, y } = link.user_scrollable;
      if (x && open.x) || (y && open.y) {
        return Some(start.unwrap_or(id));
      }
      if link.chains != (ScrollAxes { x: true, y: true }) {
        start.get_or_insert(id);
        open.x &= link.chains.x;
        open.y &= link.chains.y;
      }
    }
    None
  }

  pub(super) fn chain_takers(&self, from: NodeId) -> [Option<NodeId>; 2] {
    let mut open = ScrollAxes { x: true, y: true };
    let (mut x, mut y) = (None, None);
    for (id, link) in self.scroll_chain(from) {
      let takes = self.takes_scroll(id, link);
      if open.x && takes.x {
        x.get_or_insert(id);
      }
      if open.y && takes.y {
        y.get_or_insert(id);
      }
      open.x &= link.chains.x;
      open.y &= link.chains.y;
    }
    [x, y]
  }

  #[must_use]
  pub fn claimed_scroll_axes(&self, target: NodeId) -> ScrollAxes {
    let mut claimed = ScrollAxes::NONE;
    for (id, link) in self.scroll_chain(target) {
      let takes = self.takes_scroll(id, link);
      claimed.x |= takes.x || !link.chains.x;
      claimed.y |= takes.y || !link.chains.y;
    }
    claimed
  }

  fn takes_scroll(&self, id: NodeId, link: ChainLink) -> ScrollAxes {
    let range = self
      .scroll_box(id)
      .map_or_else(Vector2D::zero, |scroll_box| scroll_box.max_offset());
    ScrollAxes {
      x: link.user_scrollable.x && range.x > 0.0,
      y: link.user_scrollable.y && range.y > 0.0,
    }
  }

  pub(super) fn scroll_chain(&self, from: NodeId) -> SmallVec<[(NodeId, ChainLink); 4]> {
    let mut chain = SmallVec::new();
    let mut current = self.is_connected(from).then_some(from);
    while let Some(id) = current {
      if let Some(scroll_box) = self.scroll_box(id) {
        chain.push((id, scroll_box.link()));
      }
      current = self.scroll_parent(id);
    }
    chain
  }
}

#[cfg(test)]
mod tests {
  use super::super::tests::nested_scrollers_with;
  use super::super::{WheelAnswer, WheelUnit};
  use super::*;
  use crate::style::engine::StylesheetOrigin;
  use crate::tree::document::tests::device;

  const BOTH: ScrollAxes = ScrollAxes { x: true, y: true };

  fn link(x: ScrollCapture, y: ScrollCapture, chains: ScrollAxes) -> ChainLink {
    ChainLink {
      user_scrollable: BOTH,
      chains,
      capture: CaptureAxes { x, y },
    }
  }

  fn order_y(captures: &[ScrollCapture], step: f32) -> Vec<usize> {
    let links: Vec<_> = captures
      .iter()
      .map(|&y| link(ScrollCapture::Auto, y, BOTH))
      .collect();
    chain_order(&links, |capture| capture.y, step).to_vec()
  }

  fn driven(css: &str) -> (Document, NodeId, NodeId) {
    nested_scrollers_with(css)
  }

  fn wheel(document: &mut Document, target: NodeId, x: f32, y: f32) -> bool {
    let delta = Vector2D::new(x, y);
    let answer = document.scroll_wheel(target, delta, WheelUnit::Pixel, 0.0, false);
    answer == WheelAnswer::Moved
  }

  fn at(document: &Document, id: NodeId) -> (f32, f32) {
    document.scroll_offset(id).to_tuple()
  }

  #[test]
  fn a_capture_defers_the_directions_it_names() {
    use ScrollCapture::{Auto, Nearest, NearestBackward, NearestForward};
    let defers = |capture| [1.0, -1.0, 0.0].map(|step| super::defers(capture, step));
    assert_eq!(defers(Auto), [false, false, false]);
    assert_eq!(defers(Nearest), [true, true, false]);
    assert_eq!(defers(NearestForward), [true, false, false]);
    assert_eq!(defers(NearestBackward), [false, true, false]);
  }

  #[test]
  fn a_capturing_link_is_visited_right_after_the_one_above_it() {
    use ScrollCapture::{Auto, Nearest};
    assert_eq!(order_y(&[Auto, Auto, Auto], 1.0), [0, 1, 2]);
    assert_eq!(order_y(&[Nearest, Auto, Auto], 1.0), [1, 0, 2]);
    assert_eq!(order_y(&[Nearest, Nearest, Auto], 1.0), [2, 1, 0]);
    assert_eq!(order_y(&[Nearest, Auto, Nearest, Auto], 1.0), [1, 0, 3, 2]);
    assert_eq!(
      order_y(&[Auto, Nearest], 1.0),
      [0, 1],
      "the outermost has nothing to defer to"
    );
    assert_eq!(order_y(&[Nearest], 1.0), [0]);
    assert_eq!(order_y(&[], 1.0), [0_usize; 0]);
  }

  #[test]
  fn nested_nearest_forward_goes_outermost_first_forward_only() {
    use ScrollCapture::{Auto, NearestForward};
    let captures = [NearestForward, NearestForward, Auto];
    assert_eq!(order_y(&captures, 1.0), [2, 1, 0]);
    assert_eq!(order_y(&captures, -1.0), [0, 1, 2]);
    assert_eq!(order_y(&captures, 0.0), [0, 1, 2]);
  }

  #[test]
  fn containment_fences_the_links_above_it_whatever_the_order() {
    use ScrollCapture::{Auto, Nearest};
    let links = [
      link(Nearest, Nearest, ScrollAxes { x: true, y: false }),
      link(Auto, Auto, BOTH),
    ];
    let mut visited = Vec::new();
    let consumed = drive_chain(&links, Vector2D::new(10.0, 10.0), |index, admitted| {
      visited.push((index, admitted.to_tuple()));
      admitted
    });
    assert_eq!(visited, [(1, (10.0, 0.0)), (0, (0.0, 10.0))]);
    assert_eq!(consumed, Vector2D::new(10.0, 10.0));
  }

  #[test]
  fn differing_axis_orders_walk_each_axis_on_its_own() {
    use ScrollCapture::{Auto, NearestForward};
    let links = [
      link(NearestForward, NearestForward, BOTH),
      link(Auto, Auto, BOTH),
    ];
    let mut visited = Vec::new();
    let consumed = drive_chain(&links, Vector2D::new(-10.0, 10.0), |index, admitted| {
      visited.push((index, admitted.to_tuple()));
      admitted * 0.5
    });
    assert_eq!(
      visited,
      [
        (0, (-10.0, 0.0)),
        (1, (-5.0, 0.0)),
        (1, (0.0, 10.0)),
        (0, (0.0, 5.0)),
      ],
    );
    assert_eq!(consumed, Vector2D::new(-7.5, 7.5));
  }

  #[test]
  fn chaining_hands_the_remainder_to_the_next_scroller_out() {
    let (mut document, outer, inner) = driven("");
    let content = document
      .get(inner)
      .and_then(|node| node.child_ids().first().copied())
      .expect("the content");
    assert!(wheel(&mut document, content, 0.0, 400.0));
    assert_eq!(at(&document, inner), (0.0, 300.0));
    assert_eq!(at(&document, outer), (0.0, 100.0));
    document.scroll_to(outer, Vector2D::new(0.0, 1_000.0));
    assert!(!wheel(&mut document, inner, 0.0, 50.0), "both at their end");
  }

  #[test]
  fn a_slotted_scroller_chains_into_the_shadow_scroller_around_its_slot() {
    let mut document = Document::new(device(), "page");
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
    assert!(wheel(&mut document, content, 0.0, 350.0));
    assert_eq!(at(&document, inner), (0.0, 300.0));
    assert_eq!(at(&document, outer), (0.0, 50.0));
  }

  #[test]
  fn the_chain_follows_containing_blocks_not_dom_ancestry() {
    let mut document = Document::new(device(), "page");
    document.add_stylesheet(
      "page { display: flex; position: relative; width: 800px; height: 600px; }
       .scroller { display: flex; flex-direction: column; overflow: scroll;
                   width: 100px; height: 100px; }
       .row { flex-shrink: 0; width: 100px; height: 300px; }
       .pinned { position: absolute; left: 0; top: 0; width: 50px; height: 50px; }",
      StylesheetOrigin::Author,
    );
    let root = document.document_element().id();
    let scroller = document.create_element("view");
    document.add_class(scroller, "scroller");
    document.append_child(root, scroller);
    for class in ["row", "pinned"] {
      let child = document.create_element("view");
      document.add_class(child, class);
      document.append_child(scroller, child);
    }
    document.layout();
    let children = document.get(scroller).expect("the scroller").child_ids();
    let (row, pinned) = (children[0], children[1]);
    assert!(!wheel(&mut document, pinned, 0.0, 50.0));
    assert!(wheel(&mut document, row, 0.0, 50.0));
    document.add_stylesheet(
      ".scroller { position: relative; }",
      StylesheetOrigin::Author,
    );
    document.layout();
    assert!(wheel(&mut document, pinned, 0.0, 50.0));
    assert_eq!(at(&document, scroller), (0.0, 100.0));
  }

  #[test]
  fn overscroll_contain_stops_the_chain_at_the_container() {
    let (mut document, outer, inner) = driven(".inner { overscroll-behavior: contain; }");
    assert!(wheel(&mut document, inner, 0.0, 400.0));
    assert_eq!(at(&document, inner), (0.0, 300.0));
    assert!(!wheel(&mut document, inner, 0.0, 50.0));
    assert_eq!(at(&document, outer), (0.0, 0.0));
  }

  #[test]
  fn none_and_contain_bounce_fence_and_clamp_like_contain_on_their_axis_alone() {
    for behavior in ["none", "contain-bounce"] {
      let (mut document, outer, inner) = driven(&format!(
        ".inner {{ overscroll-behavior-y: {behavior}; flex-shrink: 0; }} .tall {{ width: 500px; }}"
      ));
      assert!(wheel(&mut document, inner, 250.0, 400.0));
      assert_eq!(at(&document, inner), (200.0, 300.0), "{behavior}");
      assert_eq!(at(&document, outer), (50.0, 0.0), "{behavior}");
    }
  }

  #[test]
  fn a_circular_axis_takes_the_whole_step_and_never_chains_out() {
    let (mut document, outer, inner) =
      driven(".inner { overscroll-behavior-y: circular; flex-shrink: 0; } .tall { width: 500px; }");
    assert!(wheel(&mut document, inner, 250.0, 350.0));
    assert_eq!(at(&document, inner), (200.0, 350.0));
    assert_eq!(at(&document, outer), (50.0, 0.0));
    assert!(wheel(&mut document, inner, 0.0, 100.0));
    assert_eq!(at(&document, inner), (200.0, 50.0), "across the seam");
    assert_eq!(at(&document, outer), (50.0, 0.0));
  }

  #[test]
  fn a_hidden_container_with_contain_fences_the_chain_through_it() {
    let (mut document, outer, inner) =
      driven(".inner { overflow: hidden; overscroll-behavior: contain; }");
    let content = document.get(inner).expect("inner").child_ids()[0];
    assert!(!wheel(&mut document, content, 0.0, 50.0));
    assert_eq!(at(&document, outer), (0.0, 0.0));
    document.add_stylesheet(
      ".inner { overscroll-behavior: auto; }",
      StylesheetOrigin::Author,
    );
    document.layout();
    assert!(wheel(&mut document, content, 0.0, 50.0));
    assert_eq!(at(&document, outer), (0.0, 50.0));
    assert_eq!(at(&document, inner), (0.0, 0.0));
  }

  #[test]
  fn nearest_scrolls_the_ancestor_first_both_ways() {
    let (mut document, outer, inner) = driven(".inner { scroll-capture: nearest; }");
    wheel(&mut document, inner, 0.0, 850.0);
    assert_eq!(at(&document, outer), (0.0, 800.0));
    assert_eq!(at(&document, inner), (0.0, 50.0));
    wheel(&mut document, inner, 0.0, -20.0);
    assert_eq!(at(&document, outer), (0.0, 780.0));
    assert_eq!(at(&document, inner), (0.0, 50.0));
  }

  #[test]
  fn nearest_beside_contain_keeps_the_scroll_inside_the_container() {
    let (mut document, outer, inner) =
      driven(".inner { scroll-capture: nearest; overscroll-behavior: contain; }");
    wheel(&mut document, inner, 0.0, 50.0);
    assert_eq!(at(&document, inner), (0.0, 50.0));
    assert_eq!(at(&document, outer), (0.0, 0.0));
  }

  #[test]
  fn nearest_forward_and_nearest_backward_each_defer_one_direction() {
    let (mut document, outer, inner) = driven(".inner { scroll-capture: nearest forward; }");
    wheel(&mut document, inner, 0.0, 50.0);
    assert_eq!(
      (at(&document, outer).1, at(&document, inner).1),
      (50.0, 0.0)
    );
    document.scroll_to(inner, Vector2D::new(0.0, 100.0));
    wheel(&mut document, inner, 0.0, -120.0);
    assert_eq!(
      (at(&document, outer).1, at(&document, inner).1),
      (30.0, 0.0)
    );

    let (mut document, outer, inner) = driven(".inner { scroll-capture: nearest backward; }");
    wheel(&mut document, inner, 0.0, 50.0);
    assert_eq!(
      (at(&document, outer).1, at(&document, inner).1),
      (0.0, 50.0)
    );
    document.scroll_to(outer, Vector2D::new(0.0, 100.0));
    wheel(&mut document, inner, 0.0, -20.0);
    assert_eq!(
      (at(&document, outer).1, at(&document, inner).1),
      (80.0, 50.0)
    );
  }

  #[test]
  fn a_hidden_ancestor_is_admitted_nothing() {
    let (mut document, outer, inner) =
      driven(".inner { scroll-capture: nearest forward; } .outer { overflow-y: hidden; }");
    wheel(&mut document, inner, 0.0, 50.0);
    assert_eq!(
      (at(&document, outer).1, at(&document, inner).1),
      (0.0, 50.0)
    );
  }

  #[test]
  fn a_longhand_captures_one_axis() {
    let (mut document, outer, inner) = driven(".inner { scroll-capture-y: nearest forward; }");
    wheel(&mut document, inner, 50.0, 50.0);
    assert_eq!(at(&document, inner), (50.0, 0.0));
    assert_eq!(at(&document, outer), (0.0, 50.0));
  }

  fn claimed(document: &Document, id: NodeId) -> (bool, bool) {
    let axes = document.claimed_scroll_axes(id);
    (axes.x, axes.y)
  }

  #[test]
  fn an_axis_is_claimed_by_a_range_or_by_the_end_of_the_chain() {
    let (mut document, outer, inner) = driven("");
    let root = document.document_element().id();
    assert_eq!(claimed(&document, root), (false, false));
    assert_eq!(claimed(&document, outer), (false, true));
    assert_eq!(claimed(&document, inner), (true, true));
    document.add_stylesheet(
      ".inner { overflow-y: hidden; flex-shrink: 0; } .tall { width: 500px; }
       .outer { overflow: hidden; }",
      StylesheetOrigin::Author,
    );
    document.layout();
    assert_eq!(claimed(&document, outer), (false, false), "not the user's");
    assert_eq!(claimed(&document, inner), (true, false));
    document.add_stylesheet(
      ".outer { overscroll-behavior-y: contain; }",
      StylesheetOrigin::Author,
    );
    document.layout();
    assert_eq!(claimed(&document, outer), (false, true));
    assert_eq!(claimed(&document, inner), (true, true), "cumulative");
  }

  #[test]
  fn a_wheel_is_taken_by_its_larger_axis_alone() {
    let (mut document, _, inner) = driven(
      ".outer { overflow: hidden; } .inner { overflow-y: hidden; flex-shrink: 0; }
       .tall { width: 500px; }",
    );
    let mut turn = |x, y| {
      let answer = document.scroll_wheel(inner, Vector2D::new(x, y), WheelUnit::Pixel, 0.0, false);
      (answer, at(&document, inner).0)
    };
    assert_eq!(turn(10.0, 20.0), (WheelAnswer::NoContainer, 0.0));
    assert_eq!(turn(20.0, 20.0), (WheelAnswer::NoContainer, 0.0), "a tie");
    assert_eq!(turn(20.0, 10.0), (WheelAnswer::Moved, 20.0));
    assert_eq!(turn(-90.0, 0.0), (WheelAnswer::Moved, 0.0));
    assert_eq!(turn(-90.0, 0.0), (WheelAnswer::AtRest, 0.0));
  }

  #[test]
  fn a_wheel_counts_in_lines_and_in_scrollports_too() {
    let (mut document, _, inner) = driven("");
    let mut turn = |unit, y| {
      document.scroll_wheel(inner, Vector2D::new(0.0, y), unit, 0.0, false);
      at(&document, inner)
    };
    assert_eq!(turn(WheelUnit::Line, 3.0), (0.0, 48.0));
    assert_eq!(turn(WheelUnit::Page, 1.0), (0.0, 148.0));
  }
}
