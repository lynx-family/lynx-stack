// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! A document and the page that scrolls its containers, played by hand.
//!
//! The page decides where a container is, and its code is not in this crate. So
//! a test says itself what the page did: where a container went, whether the
//! user moved it, whether it came to rest there, and the state it is in. This
//! module keeps the offset of each container as the page has it. It changes that
//! offset by the corrections and the jumps the document commands, takes it into
//! the range, as the page does when it gets a flush, and puts the number of the
//! last command it was given into each report.
//!
//! No offset changes by itself here: there is no clock, no curve, no snapping
//! and no chain, and a glide or an auto-scroll the document asks for is only
//! handed to the test.

use std::ops::{Deref, DerefMut};

use euclid::default::Vector2D;
use rustc_hash::FxHashMap;

use super::{AutoScrollState, ScrollAction, ScrollCommand, ScrollReport, ScrollRun, ScrollState};
use crate::tree::document::{Document, NodeId};

const NOTHING: ScrollState = ScrollState {
  pressed: false,
  flung: false,
  run: ScrollRun::None,
  auto_scroll: AutoScrollState::Off,
  reach: Vector2D::new(0.0, 0.0),
};

pub(crate) const PRESSED: ScrollState = ScrollState {
  pressed: true,
  ..NOTHING
};

pub(crate) const FLUNG: ScrollState = ScrollState {
  flung: true,
  ..NOTHING
};

pub(crate) const SETTLES: ScrollState = ScrollState {
  run: ScrollRun::Settles,
  ..NOTHING
};

pub(crate) const REQUESTED: ScrollState = ScrollState {
  run: ScrollRun::Requested,
  ..NOTHING
};

pub(crate) const RUNS: ScrollState = ScrollState {
  auto_scroll: AutoScrollState::Runs,
  ..NOTHING
};

#[derive(Debug)]
pub(crate) struct PlayedPage {
  document: Document,
  offsets: FxHashMap<NodeId, Vector2D<f32>>,
  applied: u32,
}

impl Deref for PlayedPage {
  type Target = Document;

  fn deref(&self) -> &Document {
    &self.document
  }
}

impl DerefMut for PlayedPage {
  fn deref_mut(&mut self) -> &mut Document {
    &mut self.document
  }
}

impl PlayedPage {
  pub(crate) fn new(document: Document) -> Self {
    Self {
      document,
      offsets: FxHashMap::default(),
      applied: 0,
    }
  }

  pub(crate) fn shown_offset(&self, id: NodeId) -> Vector2D<f32> {
    let sent = || Some(self.document.scroll_container(id)?.offset);
    let known = self.offsets.get(&id).copied();
    known.or_else(sent).expect("a scroll container")
  }

  pub(crate) fn take_commands(&mut self) -> Vec<ScrollCommand<NodeId>> {
    for command in self.document.scroll_motion().untaken() {
      if let Some(container) = self.document.scroll_container(command.id) {
        self.offsets.entry(command.id).or_insert(container.offset);
      }
    }
    let commands = self.document.take_scroll_commands();
    for command in &commands {
      self.applied = command.number;
      if let Some(offset) = self.offsets.get_mut(&command.id) {
        match command.action {
          ScrollAction::Shift { by } => *offset += by,
          ScrollAction::Place { to } => *offset = to,
          ScrollAction::Glide { .. } | ScrollAction::AutoScroll { .. } => {}
        }
      }
    }
    let document = &self.document;
    self.offsets.retain(|id, offset| {
      let scroll_box = document.scroll_box(*id);
      if let Some(scroll_box) = scroll_box {
        *offset = scroll_box.admit(*offset);
      }
      scroll_box.is_some()
    });
    commands
  }

  pub(crate) fn confirm(&mut self) {
    self.document.adopt_scroll_reports(&[], self.applied);
  }

  pub(crate) fn send(&mut self, report: ScrollReport<NodeId>) {
    self.offsets.insert(report.id, report.offset);
    self.document.adopt_scroll_reports(&[report], self.applied);
  }

  pub(crate) fn user_moves(&mut self, id: NodeId, to: Vector2D<f32>, state: ScrollState) {
    let report = self.report(id, to, state);
    self.send(ScrollReport {
      user_moved: true,
      ..report
    });
  }

  pub(crate) fn moves(&mut self, id: NodeId, to: Vector2D<f32>, state: ScrollState) {
    self.send(self.report(id, to, state));
  }

  pub(crate) fn comes_to_rest(&mut self, id: NodeId, at: Vector2D<f32>) {
    let report = self.report(id, at, NOTHING);
    self.send(ScrollReport {
      ended: true,
      ..report
    });
  }

  pub(crate) fn lets_go(&mut self, id: NodeId) {
    self.moves(id, self.shown_offset(id), NOTHING);
  }

  fn report(&self, id: NodeId, to: Vector2D<f32>, state: ScrollState) -> ScrollReport<NodeId> {
    ScrollReport {
      id,
      offset: to,
      delta: to - self.shown_offset(id),
      ended: false,
      user_moved: false,
      state,
    }
  }
}
