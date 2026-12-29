// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The scroll containers over a node, as the chain of a scroll that starts
//! there, and the axes they claim.
//!
//! They are found by containing block, not by parent, so an absolute box does
//! not scroll what it does not move with. The document reads from their style
//! what each lets pass (`overscroll-behavior`, css-overscroll-1: anything but
//! `auto` ends the chain on that axis) and where it stands in the order
//! (`scroll-capture`, the engine's own extension). Which of them takes a scroll
//! is the page's to decide (`web-core-wasm/ts/scroll/machine/chain.ts`).
//!
//! A container claims an axis when the user can scroll it there and it has a
//! range, or when its `overscroll-behavior` ends the chain there. What no
//! container over a target claims is the page's around the view, for a wheel
//! as for a finger, whose axes the runtime tells the browser.

use smallvec::SmallVec;
use stylo::properties::ComputedValues;
use stylo::values::computed::{OverscrollBehavior, ScrollCapture as StyledCapture};

use super::area::{CaptureAxes, ScrollAxes, ScrollCapture};
use crate::tree::document::{Document, NodeId};

pub(super) fn chaining_axes(style: &ComputedValues) -> ScrollAxes {
  ScrollAxes {
    x: *style.get_overscroll_behavior_x() == OverscrollBehavior::Auto,
    y: *style.get_overscroll_behavior_y() == OverscrollBehavior::Auto,
  }
}

const fn capture(styled: StyledCapture) -> ScrollCapture {
  match styled {
    StyledCapture::Auto => ScrollCapture::Auto,
    StyledCapture::Nearest => ScrollCapture::Nearest,
    StyledCapture::NearestForward => ScrollCapture::NearestForward,
    StyledCapture::NearestBackward => ScrollCapture::NearestBackward,
  }
}

pub(super) fn capture_axes(style: &ComputedValues) -> CaptureAxes {
  CaptureAxes {
    x: capture(*style.get_scroll_capture_x()),
    y: capture(*style.get_scroll_capture_y()),
  }
}

impl Document {
  #[must_use]
  pub fn claimed_scroll_axes(&self, target: NodeId) -> ScrollAxes {
    let mut claimed = ScrollAxes::NONE;
    let chain = self.scroll_chain(target);
    for area in chain
      .iter()
      .filter_map(|id| Some(self.scroll_box(*id)?.area))
    {
      let takes = area.takes_scroll();
      claimed.x |= takes.x || !area.chains.x;
      claimed.y |= takes.y || !area.chains.y;
    }
    claimed
  }

  fn scroll_chain(&self, from: NodeId) -> SmallVec<[NodeId; 4]> {
    let mut chain = SmallVec::new();
    let mut current = self.is_connected(from).then_some(from);
    while let Some(id) = current {
      if self.scroll_box(id).is_some() {
        chain.push(id);
      }
      current = self.scroll_parent(id);
    }
    chain
  }
}

#[cfg(test)]
mod tests {
  use super::super::ScrollArea;
  use super::super::tests::nested_scrollers_with;
  use super::*;
  use crate::style::engine::StylesheetOrigin;
  use crate::tree::document::tests::device;

  const BOTH: ScrollAxes = ScrollAxes { x: true, y: true };
  const X: ScrollAxes = ScrollAxes { x: true, y: false };

  fn areas(css: &str) -> (ScrollArea, ScrollArea) {
    let (document, outer, inner) = nested_scrollers_with(css);
    let area = |id| document.scroll_data(id).expect("a scroll container").area;
    (area(outer), area(inner))
  }

  fn capture_of(css: &str) -> [ScrollCapture; 2] {
    let (outer, inner) = areas(css);
    assert_eq!(outer.capture, CaptureAxes::default());
    [inner.capture.x, inner.capture.y]
  }

  #[test]
  fn a_chain_goes_from_the_nearest_container_out() {
    let (document, outer, inner) = nested_scrollers_with("");
    let content = document.get(inner).expect("inner").child_ids()[0];
    assert_eq!(document.scroll_chain(content)[..], [inner, outer]);
    assert_eq!(document.scroll_chain(outer)[..], [outer]);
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
    assert_eq!(document.scroll_chain(content)[..], [inner, outer]);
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
    assert!(document.scroll_chain(pinned).is_empty());
    assert_eq!(claimed(&document, pinned), (false, false));
    assert_eq!(document.scroll_chain(row)[..], [scroller]);
    assert_eq!(claimed(&document, row), (false, true));
    document.add_stylesheet(
      ".scroller { position: relative; }",
      StylesheetOrigin::Author,
    );
    document.layout();
    assert_eq!(document.scroll_chain(pinned)[..], [scroller]);
    assert_eq!(claimed(&document, pinned), (false, true));
  }

  #[test]
  fn overscroll_behavior_ends_the_chain_on_its_axes() {
    let (outer, inner) = areas("");
    assert_eq!([outer.chains, inner.chains], [BOTH; 2]);
    let (outer, inner) = areas(".inner { overscroll-behavior: contain; }");
    assert_eq!(outer.chains, BOTH);
    assert_eq!(inner.chains, ScrollAxes::NONE);
    for behavior in ["none", "contain-bounce", "contain"] {
      let css = format!(".inner {{ overscroll-behavior-y: {behavior}; }}");
      let (_, inner) = areas(&css);
      assert_eq!(inner.chains, X, "{behavior}");
      assert_eq!(inner.circular, ScrollAxes::NONE, "{behavior}");
    }
  }

  #[test]
  fn a_circular_axis_never_chains_out() {
    let (_, inner) = areas(".inner { overscroll-behavior-y: circular; }");
    assert_eq!(inner.circular, ScrollAxes { x: false, y: true });
    assert_eq!(inner.chains, X);
  }

  #[test]
  fn a_hidden_container_is_not_user_scrollable_and_still_ends_the_chain() {
    let (outer, inner) = areas(".inner { overflow: hidden; overscroll-behavior: contain; }");
    assert_eq!(outer.user_scrollable, BOTH);
    assert_eq!(inner.user_scrollable, ScrollAxes::NONE);
    assert_eq!(inner.chains, ScrollAxes::NONE);
    let (outer, inner) = areas(".inner { overflow: hidden; } .outer { overflow-y: hidden; }");
    assert_eq!(outer.user_scrollable, X);
    assert_eq!(inner.user_scrollable, ScrollAxes::NONE);
    assert_eq!(inner.chains, BOTH);
  }

  #[test]
  fn scroll_capture_names_the_directions_the_container_above_goes_first() {
    use ScrollCapture::{Auto, Nearest, NearestBackward, NearestForward};
    let on_both = |value: &str| capture_of(&format!(".inner {{ scroll-capture: {value}; }}"));
    assert_eq!(on_both("auto"), [Auto; 2]);
    assert_eq!(on_both("nearest"), [Nearest; 2]);
    assert_eq!(on_both("nearest forward"), [NearestForward; 2]);
    assert_eq!(on_both("nearest backward"), [NearestBackward; 2]);
    assert_eq!(
      capture_of(".inner { scroll-capture-y: nearest forward; }"),
      [Auto, NearestForward]
    );
  }

  #[test]
  fn scroll_capture_beside_contain_leaves_the_end_of_the_chain() {
    let (_, inner) = areas(".inner { scroll-capture: nearest; overscroll-behavior: contain; }");
    assert_eq!(inner.capture.y, ScrollCapture::Nearest);
    assert_eq!(inner.chains, ScrollAxes::NONE);
  }

  fn claimed(document: &Document, id: NodeId) -> (bool, bool) {
    let axes = document.claimed_scroll_axes(id);
    (axes.x, axes.y)
  }

  #[test]
  fn an_axis_is_claimed_by_a_range_or_by_the_end_of_the_chain() {
    let (mut document, outer, inner) = nested_scrollers_with("");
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
}
