// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What a document says of its scroll containers, and what it hears of them.
//!
//! The page moves the containers, on its own thread
//! (`web-core-wasm/ts/scroll/machine/`), and the document runs in a Worker. A
//! document tells the page two things: the numbers of each container that is
//! new or changed ([`ScrollContainer`]), and what it changed or asks for itself,
//! as commands that have one count ([`ScrollCommand`]). The page owns the
//! offsets, so the one that comes with a container is read only for a container
//! the page does not have, and is the one before the commands of the same
//! flush. The page moves the offsets by the commands without clamping them, and
//! takes every offset and glide target into the range once at the end, since the
//! data of a flush is that of its last layout.
//!
//! The page answers with reports ([`ScrollReports`]): the exact offset, how far
//! it moved and the state of each container that moved, came to rest or changed
//! its state, and the number of the last command it applied. A correction by the
//! document (`Shift`) and a jump it made (`Place`) are no movement to report,
//! since the document has both.
//!
//! The names and the meaning are those of `ts/scroll/machine/data.ts`. `wire`
//! has the flat form of both directions.

use euclid::default::Vector2D;

use super::area::{Axis, ScrollArea};
use super::snap_table::SnapTable;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ScrollData {
  pub area: ScrollArea,
  pub x: Option<SnapTable>,
  pub y: Option<SnapTable>,
}

impl ScrollData {
  pub(super) fn settled(&self, offset: Vector2D<f32>) -> Vector2D<f32> {
    let mut settled = offset;
    for (axis, snap) in Axis::BOTH.into_iter().zip([&self.x, &self.y]) {
      if let Some(snap) = snap {
        let extent = axis.extent(self.area.scrollport);
        let at = axis.of(offset);
        axis.set(&mut settled, snap.settle(at, at, extent));
      }
    }
    settled
  }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ScrollContainer<Id> {
  pub id: Id,
  pub data: ScrollData,
  pub offset: Vector2D<f32>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ScrollAction {
  Shift {
    by: Vector2D<f32>,
  },
  Place {
    to: Vector2D<f32>,
  },
  Glide {
    to: Vector2D<f32>,
    yields_to_pointer: bool,
    keeps_speed: bool,
  },
  AutoScroll {
    rate: f32,
    horizontal: bool,
    stop_at_edge: bool,
  },
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScrollCommand<Id> {
  pub number: u32,
  pub id: Id,
  pub action: ScrollAction,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ScrollRun {
  #[default]
  None,
  Settles,
  Requested,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum AutoScrollState {
  #[default]
  Off,
  Waits,
  Runs,
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct ScrollState {
  pub pressed: bool,
  pub flung: bool,
  pub run: ScrollRun,
  pub auto_scroll: AutoScrollState,
  pub reach: Vector2D<f32>,
}

impl ScrollState {
  pub(super) fn is_held(&self) -> bool {
    self.pressed || self.flung
  }

  pub(super) fn is_moved(&self) -> bool {
    self.is_held() || self.run != ScrollRun::None
  }

  pub(super) fn is_moving(&self) -> bool {
    self.is_moved() || self.auto_scroll == AutoScrollState::Runs
  }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScrollReport<Id> {
  pub id: Id,
  pub offset: Vector2D<f32>,
  pub delta: Vector2D<f32>,
  pub ended: bool,
  pub user_moved: bool,
  pub state: ScrollState,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ScrollReports<Id> {
  pub reports: Vec<ScrollReport<Id>>,
  pub applied: u32,
}
