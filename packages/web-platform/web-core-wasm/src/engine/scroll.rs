// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The scroll containers and the sticky boxes of the page (`docs/ui-ops.md`,
//! "Scrolling").
//!
//! The page runs every scroll, in TypeScript (`ts/scroll/machine/`) over a
//! table of containers. A flush sends it that
//! table and what the document asks for: the numbers of each container that is
//! new or differs from what was sent, and then the commands the document gave
//! since the last flush, in their order. `SentScrolls` keeps what was sent of
//! each container, so a flush sends a thing once.
//!
//! An offset that differs is no reason to send a container: the page owns the
//! offsets, and each change the document makes itself is a command. The one
//! that goes with the data is for a container the page does not have. It is the
//! offset before the commands of the same flush, so the containers are read
//! before the commands are taken.
//!
//! No op says that a container is one no longer. The page hears it by the
//! `Destroy` of the node, or by a `SetLayout` without a scrollable extent.
//!
//! A command can name a node without a number, one that never had a platform
//! node. It is sent for `NONE`: the page has no such container, but confirms
//! the number of every command it was given.
//!
//! `adopt_scroll_reports` takes back what the page moved, whoever moved it
//! there: a press, a wheel, a motion, or the browser itself for a key or a
//! focused box.
//!
//! Which axes a finger scrolls here and not in the page around the view
//! depends on the ranges of a container and of all above it, which no report
//! names. So the claimed axes and the numbers of each container are read again
//! in every flush and compared. While some container claims an axis the view
//! hears presses and wheels, under a name no event has.
//!
//! A box that sticks no longer is released before `SetLayout` places it again.
//! Everything else needs the boxes in place and goes last. No report names a
//! change of a sticky box's containing block either, so the known ones are
//! read again in every flush. There are few of each, and new ones are looked
//! for only among the nodes the flush created, revealed or restyled.

use rustc_hash::FxHashMap;
use web_core_engine::link::layout::StickyBox;
use web_core_engine::link::scroll::{
  ScrollAxes, ScrollCommand, ScrollContainer, ScrollData, ScrollReport, ScrollReports,
};
use web_core_engine::link::{NodeId, Rect};
use web_core_engine::lynx::{HeardScrolls, SCROLL_END_EVENT, SCROLL_EVENT};

use super::Engine;
use super::platform::Reconciled;
use crate::ops::scroll::{Frame, Sticky};
use crate::ops::{NONE, ScrollOp};

const SCROLL_INPUT: &str = ":scroll";

#[derive(Debug)]
struct SentScroller {
  claimed: ScrollAxes,
  data: ScrollData,
}

#[derive(Debug, Default)]
pub(crate) struct SentScrolls {
  scrollers: FxHashMap<NodeId, SentScroller>,
  sticky: FxHashMap<NodeId, Option<Sticky>>,
  hears_input: bool,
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
  pub(crate) fn adopt_scroll_reports(&mut self, sent: &ScrollReports<u32>) -> bool {
    let reports: Vec<ScrollReport<NodeId>> = sent
      .reports
      .iter()
      .filter_map(|report| {
        let id = self.ids.node(report.id)?;
        self.document.is_scroll_container(id).then_some(())?;
        Some(ScrollReport {
          id,
          offset: report.offset,
          delta: report.delta,
          ended: report.ended,
          user_moved: report.user_moved,
          state: report.state,
        })
      })
      .collect();
    self.document.adopt_scroll_reports(&reports, sent.applied);
    !reports.is_empty() || self.document.owes_scroll_settle()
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
    self.forward_scroll_commands();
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
      let Some(ScrollContainer { data, offset, .. }) = document.scroll_container(node) else {
        continue;
      };
      let claimed = document.claimed_scroll_axes(node);
      let sent = self.scrolls.scrollers.get(&node);
      if sent.is_some_and(|sent| sent.claimed == claimed && sent.data == data) {
        continue;
      }
      let container = ScrollContainer {
        id,
        data: data.clone(),
        offset,
      };
      self
        .writer
        .scroll(&ScrollOp::SetContainer { claimed, container });
      let sent = SentScroller { claimed, data };
      self.scrolls.scrollers.insert(node, sent);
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

  fn forward_scroll_commands(&mut self) {
    for ScrollCommand { number, id, action } in self.document.take_scroll_commands() {
      let id = self.ids.get(id).unwrap_or(NONE);
      self
        .writer
        .scroll(&ScrollOp::Command(ScrollCommand { number, id, action }));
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
