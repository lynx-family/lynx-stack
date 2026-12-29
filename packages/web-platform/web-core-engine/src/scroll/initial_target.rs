// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! css-scroll-snap-2 §3.1 `scroll-initial-target`: an element with `nearest`
//! sets the initial scroll position of its nearest scroll container.
//!
//! The scroll is an instant scroll request, not a plain offset write: the
//! host that scrolls the boxes may stand at another offset than the document
//! does, so the request is recorded even when the document's own offset
//! already equals the position. Like every instant request that moves its
//! container, it fires `scroll` and `scrollend`, since §3.1.1 scrolls as
//! `scrollIntoView` would.
//!
//! Every restyle files or unfiles its element, so the decision reads a short
//! list and the layout, not a paint order. `layout_with_relevance` takes it
//! after a layout and before relevance is determined, so what the position
//! shows is revealed in the same call.
//!
//! A container honours each new target once, when it first becomes the
//! target, including one that arrives later (§3.1.4 says a user agent
//! should still scroll then). The "unless the user is no longer interested"
//! escape is not modelled, since the document cannot tell a user scroll
//! from a programmatic one; a target that stays the target never
//! re-scrolls, so a user who scrolls away is not dragged back by the next
//! layout.

use crate::layout_engine::style::CoreStyle;
use euclid::default::Vector2D;
use smallvec::SmallVec;
use stylo::computed_values::scroll_initial_target::T as ScrollInitialTarget;

use super::ScrollBehavior;
use super::into_view::ScrollLogicalPosition;
use crate::layout::{ChainEnd, ContainingBlockChain};
use crate::tree::document::{Document, NodeId};

impl Document {
  pub(crate) fn file_initial_target(&mut self, id: NodeId) {
    let targets = self
      .paint_style(id)
      .is_some_and(|style| *style.get_scroll_initial_target() == ScrollInitialTarget::Nearest);
    let filed = &mut self.layout_state_mut().initial_target_candidates;
    match filed.iter().position(|held| *held == id) {
      None if targets => filed.push(id),
      Some(at) if !targets => {
        filed.remove(at);
      }
      _ => {}
    }
  }

  pub(crate) fn scroll_to_initial_targets(&mut self) -> bool {
    let targets: SmallVec<[(NodeId, NodeId); 4]> = self
      .layout_state()
      .initial_target_candidates
      .iter()
      .filter(|target| self.is_shown_by_layout(**target))
      .filter_map(|&target| Some((self.nearest_scroll_container(target)?, target)))
      .collect();
    let mut requested = false;
    for (index, &(container, _)) in targets.iter().enumerate() {
      if targets[..index].iter().any(|(done, _)| *done == container) {
        continue;
      }
      let candidates = targets
        .iter()
        .filter(|(other, _)| *other == container)
        .map(|(_, target)| *target);
      let Some(chosen) = self.first_in_tree_order(container, candidates) else {
        continue;
      };
      if self.honoured_initial_target(container) == Some(chosen) {
        continue;
      }
      self.set_honoured_initial_target(container, Some(chosen));
      if let Some(position) = self.scroll_into_view_position(
        chosen,
        container,
        ScrollLogicalPosition::Start,
        ScrollLogicalPosition::Nearest,
        Vector2D::zero(),
      ) {
        self.request_scroll(container, position, ScrollBehavior::Instant, false);
        requested = true;
      }
    }
    requested
  }

  fn is_shown_by_layout(&self, id: NodeId) -> bool {
    let Some((node, style, _)) = self.own_box(id) else {
      return false;
    };
    let mut chain = ContainingBlockChain::new(self, node, style.values());
    chain.all(|step| !step.style.skips_contents()) && chain.end() == Some(ChainEnd::DocumentElement)
  }

  fn first_in_tree_order(
    &self,
    container: NodeId,
    candidates: impl Iterator<Item = NodeId>,
  ) -> Option<NodeId> {
    let mut candidates: Vec<NodeId> = candidates.collect();
    if candidates.len() <= 1 {
      return candidates.pop();
    }
    let mut pending: Vec<NodeId> = self
      .get(container)?
      .flat_children()
      .iter()
      .rev()
      .copied()
      .collect();
    while let Some(id) = pending.pop() {
      if candidates.contains(&id) {
        return Some(id);
      }
      if let Some(node) = self.get(id) {
        pending.extend(node.flat_children().iter().rev());
      }
    }
    None
  }

  fn honoured_initial_target(&self, container: NodeId) -> Option<NodeId> {
    self
      .layout_state()
      .initial_targets
      .iter()
      .find(|(held_by, _)| *held_by == container)
      .map(|(_, target)| *target)
  }

  fn set_honoured_initial_target(&mut self, container: NodeId, target: Option<NodeId>) {
    let mut table = std::mem::take(&mut self.layout_state_mut().initial_targets);
    table.retain(|(held_by, _)| *held_by != container && self.slot(*held_by).is_some());
    if let Some(target) = target {
      table.push((container, target));
    }
    self.layout_state_mut().initial_targets = table;
  }
}

#[cfg(test)]
#[allow(clippy::float_cmp, reason = "the expectations are exact offsets")]
mod tests {
  use super::*;
  use crate::style::engine::StylesheetOrigin;
  use crate::tree::document::tests::device;

  fn paged(page_css: &str, count: usize) -> (Document, NodeId, Vec<NodeId>) {
    let mut document: Document = Document::new(device(), "page");
    document.add_stylesheet(
      &format!(
        "page {{ display: flex; width: 800px; height: 600px; }}
                 .scroller {{ display: flex; flex-direction: column; overflow: scroll;
                              width: 100px; height: 100px; }}
                 .page {{ flex-shrink: 0; width: 100px; height: 100px; {page_css} }}"
      ),
      StylesheetOrigin::Author,
    );
    let root = document.document_element().id();
    let scroller = document.create_element("view");
    document.add_class(scroller, "scroller");
    document.append_child(root, scroller);
    let pages = (0..count)
      .map(|_| {
        let page = document.create_element("view");
        document.add_class(page, "page");
        document.append_child(scroller, page);
        page
      })
      .collect();
    (document, scroller, pages)
  }

  #[test]
  fn the_first_layout_starts_at_the_target_and_a_later_target_is_honoured_once() {
    let (mut document, scroller, pages) = paged("", 4);
    document.set_inline_style(pages[2], "scroll-initial-target: nearest");
    document.layout_with_relevance();
    assert_eq!(document.scroll_offset(scroller), Vector2D::new(0.0, 200.0));

    document.scroll_to(scroller, Vector2D::new(0.0, 50.0));
    document.set_inline_style(pages[0], "height: 120px");
    document.layout_with_relevance();
    assert_eq!(document.scroll_offset(scroller), Vector2D::new(0.0, 50.0));

    document.set_inline_style(pages[2], "");
    document.set_inline_style(pages[3], "scroll-initial-target: nearest");
    document.layout_with_relevance();
    assert_eq!(document.scroll_offset(scroller), Vector2D::new(0.0, 320.0));
  }

  #[test]
  fn a_honoured_target_is_an_instant_request_made_once() {
    let (mut document, scroller, pages) = paged("", 4);
    document.set_inline_style(pages[2], "scroll-initial-target: nearest");
    document.layout_with_relevance();
    assert_eq!(
      document.requested_scroll(scroller),
      Some((Vector2D::new(0.0, 200.0), ScrollBehavior::Instant))
    );
    let _ = document.take_scroll_moves();

    document.scroll_to(scroller, Vector2D::new(0.0, 50.0));
    document.set_inline_style(pages[0], "height: 120px");
    document.layout_with_relevance();
    assert_eq!(
      document.requested_scroll(scroller),
      None,
      "honoured already"
    );

    document.set_inline_style(pages[1], "display: none; scroll-initial-target: nearest");
    document.layout_with_relevance();
    assert_eq!(
      document.requested_scroll(scroller),
      None,
      "no box, no target"
    );
    document.set_inline_style(pages[1], "scroll-initial-target: nearest");
    document.layout_with_relevance();
    assert_eq!(document.scroll_offset(scroller), Vector2D::new(0.0, 120.0));

    document.drop_subtree(pages[1]);
    document.set_inline_style(pages[2], "");
    document.layout_with_relevance();
    assert_eq!(document.layout_state().initial_target_candidates, []);
  }

  #[test]
  fn what_an_initial_position_shows_is_revealed_with_it() {
    let (mut document, scroller, pages) = paged("content-visibility: auto", 40);
    document.set_inline_style(pages[30], "scroll-initial-target: nearest");
    document.layout_with_relevance();
    assert_eq!(document.scroll_offset(scroller).y, 3000.0);
    assert!(!document.skips_contents(pages[30]));
  }

  #[test]
  fn a_honoured_target_that_moves_the_container_is_one_move() {
    let (mut document, scroller, pages) = paged("", 4);
    document.layout_with_relevance();
    assert!(
      document.take_scroll_moves().is_empty(),
      "no target, no move"
    );

    document.scroll_to(scroller, Vector2D::new(0.0, 50.0));
    document.set_inline_style(pages[2], "scroll-initial-target: nearest");
    document.layout_with_relevance();
    assert_eq!(document.scroll_offset(scroller), Vector2D::new(0.0, 200.0));
    let moves = document.take_scroll_moves();
    assert_eq!(moves.len(), 1);
    assert_eq!(moves[0].delta, Vector2D::new(0.0, 150.0));

    document.scroll_to(scroller, Vector2D::new(0.0, 100.0));
    document.set_inline_style(pages[2], "");
    document.set_inline_style(pages[1], "scroll-initial-target: nearest");
    document.layout_with_relevance();
    assert!(
      document.take_scroll_moves().is_empty(),
      "a target at the current offset moves nothing"
    );
  }

  #[test]
  fn the_first_in_tree_order_wins_and_padding_and_margin_apply() {
    let (mut document, scroller, pages) = paged("", 4);
    document.set_inline_style(pages[3], "scroll-initial-target: nearest");
    document.set_inline_style(
      pages[1],
      "scroll-initial-target: nearest; scroll-margin-top: 10px",
    );
    document.add_stylesheet(
      ".scroller { scroll-padding-top: 5px; }",
      StylesheetOrigin::Author,
    );
    document.layout_with_relevance();
    assert_eq!(
      document.scroll_offset(scroller),
      Vector2D::new(0.0, 85.0),
      "page 1 (100) less its 10px margin, less the 5px snapport inset",
    );
  }

  #[test]
  fn the_inline_axis_aligns_the_nearer_edge_only_when_needed() {
    let (mut document, scroller, pages) = paged("", 4);
    document.add_stylesheet(
      ".scroller { flex-direction: row; } .page { width: 80px; }",
      StylesheetOrigin::Author,
    );
    document.set_inline_style(pages[2], "scroll-initial-target: nearest");
    document.layout_with_relevance();
    assert_eq!(
      document.scroll_offset(scroller),
      Vector2D::new(140.0, 0.0),
      "the third page (160..240) is to the right, so its end edge aligns",
    );
  }

  #[test]
  fn a_box_whose_contents_are_not_entered_is_still_a_target() {
    let (mut document, scroller, pages) = paged("content-visibility: auto", 4);
    document.set_inline_style(pages[3], "scroll-initial-target: nearest");
    document.layout_with_relevance();
    assert_eq!(document.scroll_offset(scroller), Vector2D::new(0.0, 300.0));

    let (mut document, scroller, pages) = paged("", 4);
    document.set_picture(
      pages[2],
      Some((
        crate::render::picture::PictureKey::Url(std::sync::Arc::from("app:///a.png")),
        None,
      )),
    );
    document.set_inline_style(pages[2], "scroll-initial-target: nearest");
    document.layout_with_relevance();
    assert_eq!(document.scroll_offset(scroller), Vector2D::new(0.0, 200.0));
  }
}
