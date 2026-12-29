// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What the document knows of the motion of its scroll containers, and what it
//! asks for: the state each one had in the last report of the page
//! ([`super::data`]), and the commands the page has not confirmed.
//!
//! Nothing moves here. A command has a number, and a report names the last one
//! the page had applied, so a report that was made before a command is read
//! with it: the reported offset is moved by each later `Shift`, and is not the
//! container's place any more after a later `Place`. The state is read the
//! same way: a glide or an auto-scroll that was asked for counts as moving
//! before any report of it. What the user did before the command that a list's
//! aim came with does not end the aim.
//!
//! A clamp after a layout is no command, because the page clamps by itself
//! when it gets the new data. A command that follows it before the page got
//! that data counts from the clamped offset, so the clamp is then given first,
//! as a `Shift`. So it is when a later layout widened the range again before
//! the page got the data, which then would not clamp.
//!
//! A container that lost its box is forgotten with its motion. It may have a
//! box again before the page hears that it had none, so the page is also told
//! to stop it, by a `Place` at the offset it keeps here.
//!
//! A container that a motion or a request left at rest settles in the layout
//! after the next report, not at once: a snap position can come from a scroll
//! timeline, which takes the offset it has when it is reported, and the style
//! of that sample is in the layout after it. Until then the container moves.
//! Where a press or a fling was reported on the container of a request, whether
//! it still moves is known when the request is confirmed, and it waits so long.
//! `owes_scroll_settle` says whether a layout is all that is missing: what the
//! page moves needs none of the document's frames.
//!
//! What moved is kept until `take_scroll_moves`: how far, for one `scroll`
//! event, and whether the container came to rest, for one `scrollend`.
//! Anchoring, the clamp, and following the snapped area through a layout change
//! the offset without an event.

use euclid::default::Vector2D;
use smallvec::SmallVec;

#[cfg(test)]
use super::ScrollBehavior;
use super::area::Axis;
use super::{
  AutoScrollState, ScrollAction, ScrollBox, ScrollCommand, ScrollReport, ScrollRun, ScrollState,
};
use crate::tree::document::{Document, NodeId};

#[derive(Debug)]
struct Rested {
  node: NodeId,
  reported: bool,
}

#[derive(Debug)]
struct Aim {
  node: NodeId,
  since: u32,
}

#[derive(Debug)]
struct Move {
  node: NodeId,
  delta: Vector2D<f32>,
  changed: bool,
  owes_end: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct ScrollMoved {
  pub(crate) node: NodeId,
  pub(crate) delta: Vector2D<f32>,
  pub(crate) ended: bool,
}

#[derive(Debug, Default)]
pub(crate) struct ScrollMotion {
  numbered: u32,
  taken: u32,
  commands: SmallVec<[ScrollCommand<NodeId>; 2]>,
  clamped: SmallVec<[(NodeId, Vector2D<f32>); 1]>,
  states: SmallVec<[(NodeId, ScrollState); 2]>,
  rested: SmallVec<[Rested; 1]>,
  aimed: SmallVec<[Aim; 1]>,
  moves: SmallVec<[Move; 2]>,
}

impl ScrollMotion {
  pub(crate) fn forget(&mut self, node: NodeId, offset: Vector2D<f32>, scrolled: bool) {
    let runs = self.state_of(node).auto_scroll != AutoScrollState::Off;
    let known = scrolled || self.known_nodes().contains(&node);
    self.commands.retain(|command| command.id != node);
    self.clamped.retain(|(clamped, _)| *clamped != node);
    if known {
      self.number(node, ScrollAction::Place { to: offset });
    }
    if runs {
      let stops = ScrollAction::AutoScroll {
        rate: 0.0,
        horizontal: false,
        stop_at_edge: false,
      };
      self.number(node, stops);
    }
    self.states.retain(|(known, _)| *known != node);
    self.rested.retain(|rested| rested.node != node);
    self.end_aim(node);
    self.moves.retain(|moved| moved.node != node);
  }

  pub(super) fn command(&mut self, id: NodeId, action: ScrollAction) {
    let clamped = self.clamped.iter().position(|(node, _)| *node == id);
    if let Some(index) = clamped {
      let (_, by) = self.clamped.remove(index);
      if !matches!(action, ScrollAction::Place { .. }) {
        self.number(id, ScrollAction::Shift { by });
      }
    }
    self.number(id, action);
  }

  fn number(&mut self, id: NodeId, action: ScrollAction) {
    self.numbered += 1;
    self.commands.push(ScrollCommand {
      number: self.numbered,
      id,
      action,
    });
  }

  pub(super) fn note_clamped(&mut self, id: NodeId, by: Vector2D<f32>) {
    match self.clamped.iter_mut().find(|(node, _)| *node == id) {
      Some((_, clamped)) => *clamped += by,
      None => self.clamped.push((id, by)),
    }
  }

  fn actions(&self, id: NodeId) -> impl Iterator<Item = ScrollAction> + '_ {
    let of_node = move |command: &&ScrollCommand<NodeId>| command.id == id;
    self
      .commands
      .iter()
      .filter(of_node)
      .map(|command| command.action)
  }

  pub(super) fn untaken(&self) -> &[ScrollCommand<NodeId>] {
    let taken = |command: &ScrollCommand<NodeId>| command.number <= self.taken;
    &self.commands[self.commands.partition_point(taken)..]
  }

  pub(super) fn untaken_shift(&self, id: NodeId) -> Vector2D<f32> {
    let of_node = self.untaken().iter().filter(|command| command.id == id);
    shift_after_place(of_node.map(|command| command.action)).0
  }

  pub(super) fn state_of(&self, id: NodeId) -> ScrollState {
    let known = self.states.iter().find(|(node, _)| *node == id);
    let mut state = known.map_or_else(ScrollState::default, |(_, state)| *state);
    for action in self.actions(id) {
      let run = match action {
        ScrollAction::Shift { .. } => continue,
        ScrollAction::AutoScroll { rate, .. } => {
          state.auto_scroll = if rate == 0.0 {
            AutoScrollState::Off
          } else {
            AutoScrollState::Runs
          };
          continue;
        }
        ScrollAction::Place { .. } => ScrollRun::None,
        ScrollAction::Glide {
          yields_to_pointer: true,
          ..
        } => ScrollRun::Settles,
        ScrollAction::Glide { .. } => ScrollRun::Requested,
      };
      state = ScrollState {
        flung: false,
        run,
        reach: Vector2D::zero(),
        ..state
      };
    }
    state
  }

  fn glide_target(&self, id: NodeId) -> Option<Vector2D<f32>> {
    let mut target = None;
    for action in self.actions(id) {
      match action {
        ScrollAction::Shift { by } => target = target.map(|to: Vector2D<f32>| to + by),
        ScrollAction::Place { .. } => target = None,
        ScrollAction::Glide { to, .. } => target = Some(to),
        ScrollAction::AutoScroll { .. } => {}
      }
    }
    target
  }

  pub(super) fn refuses_yielding(&self, id: NodeId) -> bool {
    let state = self.state_of(id);
    state.is_held() || state.run == ScrollRun::Requested
  }

  fn known_nodes(&self) -> SmallVec<[NodeId; 4]> {
    let mut nodes: SmallVec<[NodeId; 4]> = self.states.iter().map(|(node, _)| *node).collect();
    for command in &self.commands {
      if !nodes.contains(&command.id) {
        nodes.push(command.id);
      }
    }
    nodes
  }

  fn is_rested(&self, node: NodeId) -> bool {
    self.rested.iter().any(|rested| rested.node == node)
  }

  fn is_unconfirmed(&self, node: NodeId) -> bool {
    self.state_of(node).is_moved() && self.actions(node).next().is_some()
  }

  fn is_unreported(&self, node: NodeId) -> bool {
    self
      .moves
      .iter()
      .any(|moved| moved.node == node && moved.changed)
  }

  fn stays_where_it_is(&self, node: NodeId) -> bool {
    let state = self.state_of(node);
    !state.is_moved() && state.auto_scroll == AutoScrollState::Off
  }

  fn end_aim(&mut self, node: NodeId) {
    self.aimed.retain(|aimed| aimed.node != node);
  }

  fn move_of(&mut self, node: NodeId) -> &mut Move {
    let at = self
      .moves
      .iter()
      .position(|moved| moved.node == node)
      .unwrap_or_else(|| {
        self.moves.push(Move {
          node,
          delta: Vector2D::zero(),
          changed: false,
          owes_end: false,
        });
        self.moves.len() - 1
      });
    &mut self.moves[at]
  }

  pub(super) fn note_unannounced(&mut self, node: NodeId) {
    self.move_of(node).changed = true;
  }

  fn note_travelled(&mut self, node: NodeId, by: Vector2D<f32>) {
    if by != Vector2D::zero() {
      let moved = self.move_of(node);
      moved.delta += by;
      moved.changed = true;
    }
  }
}

fn shift_after_place(actions: impl Iterator<Item = ScrollAction>) -> (Vector2D<f32>, bool) {
  let (mut shift, mut placed) = (Vector2D::zero(), false);
  for action in actions {
    match action {
      ScrollAction::Shift { by } => shift += by,
      ScrollAction::Place { .. } => (shift, placed) = (Vector2D::zero(), true),
      ScrollAction::Glide { .. } | ScrollAction::AutoScroll { .. } => {}
    }
  }
  (shift, placed)
}

impl Document {
  pub(crate) fn scroll_motion(&self) -> &ScrollMotion {
    &self.layout_state().scroll_motion
  }

  pub(super) fn motion_mut(&mut self) -> &mut ScrollMotion {
    &mut self.layout_state_mut().scroll_motion
  }

  pub fn take_scroll_commands(&mut self) -> Vec<ScrollCommand<NodeId>> {
    let motion = self.motion_mut();
    let commands = motion.untaken().to_vec();
    motion.taken = motion.numbered;
    motion.clamped.clear();
    commands
  }

  pub fn adopt_scroll_reports(&mut self, reports: &[ScrollReport<NodeId>], applied: u32) {
    let motion = self.motion_mut();
    let confirmed = motion
      .commands
      .partition_point(|command| command.number <= applied);
    let confirmed: SmallVec<[ScrollCommand<NodeId>; 2]> =
      motion.commands.drain(..confirmed).collect();
    for command in confirmed {
      if matches!(command.action, ScrollAction::Glide { .. }) {
        let output = &mut self.layout_state_mut().output;
        output.note_relevance_moved(command.id);
      }
    }
    for report in reports {
      self.adopt_scroll_report(report, applied);
    }
  }

  fn adopt_scroll_report(&mut self, report: &ScrollReport<NodeId>, applied: u32) {
    let id = report.id;
    let Some(scroll_box) = self.scroll_box(id) else {
      return;
    };
    let motion = self.motion_mut();
    let known = motion.states.iter().position(|(node, _)| *node == id);
    let before = known.map_or_else(ScrollState::default, |at| motion.states.remove(at).1);
    if report.state != ScrollState::default() {
      motion.states.push((id, report.state));
    }
    if report.user_moved {
      motion
        .aimed
        .retain(|aimed| aimed.node != id || aimed.since > applied);
    }
    let (shift, placed) = shift_after_place(motion.actions(id));
    if !placed {
      motion.note_travelled(id, report.delta);
      let admitted = self.write_scroll_offset(id, report.offset + shift);
      if admitted != scroll_box.offset {
        self.motion_mut().note_unannounced(id);
      }
      if report.ended {
        self.settle_at_rest(id);
      }
    }
    let moved = report.state.is_moved();
    if moved != before.is_moved() || (moved && report.state.reach != before.reach) {
      self.layout_state_mut().output.note_relevance_moved(id);
    }
  }

  #[must_use]
  pub fn owes_scroll_settle(&self) -> bool {
    let motion = self.scroll_motion();
    let mut rested = motion.rested.iter();
    rested.any(|rested| !motion.is_unconfirmed(rested.node))
  }

  #[must_use]
  pub fn is_scroll_moving(&self, id: NodeId) -> bool {
    let motion = self.scroll_motion();
    motion.state_of(id).is_moving() || motion.is_rested(id)
  }

  #[cfg(test)]
  pub(crate) fn requested_scroll(&self, id: NodeId) -> Option<(Vector2D<f32>, ScrollBehavior)> {
    let motion = self.scroll_motion();
    if let Some(target) = motion.glide_target(id) {
      let target = self.scroll_box(id)?.admit(target);
      let leaves = target != self.scroll_offset(id);
      return leaves.then_some((target, ScrollBehavior::Smooth));
    }
    let placed = motion.is_unreported(id);
    placed.then(|| (self.scroll_offset(id), ScrollBehavior::Instant))
  }

  #[cfg(test)]
  pub(crate) fn running_auto_scroll(&self, id: NodeId) -> Option<(f32, bool, bool)> {
    let run = |action| match action {
      ScrollAction::AutoScroll {
        rate,
        horizontal,
        stop_at_edge,
      } => Some((rate, horizontal, stop_at_edge)),
      _ => None,
    };
    let last = self.scroll_motion().actions(id).filter_map(run).last();
    last.filter(|(rate, ..)| *rate != 0.0)
  }

  pub(crate) fn take_scroll_moves(&mut self) -> SmallVec<[ScrollMoved; 2]> {
    let mut taken = SmallVec::new();
    for rested in &mut self.motion_mut().rested {
      rested.reported = true;
    }
    for mut moved in std::mem::take(&mut self.motion_mut().moves) {
      let node = moved.node;
      if self.scroll_box(node).is_none() {
        continue;
      }
      let moving = self.is_scroll_moving(node);
      moved.owes_end |= moved.delta != Vector2D::zero();
      let ended = moved.owes_end && !moving;
      if moved.changed || ended {
        taken.push(ScrollMoved {
          node,
          delta: moved.delta,
          ended,
        });
      }
      if moved.owes_end && moving {
        self.motion_mut().move_of(node).owes_end = true;
      }
    }
    taken
  }

  pub(super) fn move_scroller(&mut self, id: NodeId, to: Vector2D<f32>) -> Vector2D<f32> {
    let Some(scroll_box) = self.scroll_box(id) else {
      return Vector2D::zero();
    };
    let travelled = scroll_box.travelled(scroll_box.offset, to);
    self.write_scroll_offset(id, to);
    self.motion_mut().note_travelled(id, travelled);
    travelled
  }

  pub(super) fn shift_scroll(&mut self, id: NodeId, by: Vector2D<f32>) {
    if by != Vector2D::zero() {
      self.motion_mut().command(id, ScrollAction::Shift { by });
    }
  }

  pub(super) fn settle_at_rest(&mut self, id: NodeId) {
    if self.layout_state().snapping_containers.contains(&id) {
      let rested = &mut self.motion_mut().rested;
      rested.retain(|rested| rested.node != id);
      rested.push(Rested {
        node: id,
        reported: false,
      });
    }
  }

  pub(crate) fn settle_rested(&mut self) {
    let mut settling: SmallVec<[NodeId; 1]> = SmallVec::new();
    for rested in std::mem::take(&mut self.motion_mut().rested) {
      let motion = self.motion_mut();
      let node = rested.node;
      if !rested.reported || motion.is_unconfirmed(node) {
        motion.rested.push(rested);
      } else if motion.stays_where_it_is(node) {
        settling.push(node);
      }
    }
    for id in settling {
      self.settle_by_layout(id);
    }
  }

  fn settle_by_layout(&mut self, id: NodeId) {
    if let Some(settled) = self.unsettled(id) {
      let travelled = self.move_scroller(id, settled);
      self.shift_scroll(id, travelled);
    }
  }

  fn unsettled(&self, id: NodeId) -> Option<Vector2D<f32>> {
    let offset = self.scroll_offset(id);
    let settled = self.scroll_data(id)?.settled(offset);
    (settled != offset).then_some(settled)
  }

  pub(crate) fn aim_scroll(&mut self, id: NodeId) {
    let motion = self.motion_mut();
    motion.end_aim(id);
    motion.aimed.push(Aim {
      node: id,
      since: motion.numbered,
    });
  }

  pub(crate) fn is_scroll_aimed(&self, id: NodeId) -> bool {
    self
      .scroll_motion()
      .aimed
      .iter()
      .any(|aimed| aimed.node == id)
  }

  pub(super) fn end_scroll_aim(&mut self, id: NodeId) {
    self.motion_mut().end_aim(id);
  }

  pub(super) fn motion_reach(&self, id: NodeId, scroll_box: &ScrollBox) -> Vector2D<f32> {
    let motion = self.scroll_motion();
    let offset = scroll_box.offset;
    let end = motion
      .glide_target(id)
      .unwrap_or_else(|| offset + motion.state_of(id).reach);
    let (max, wraps) = (scroll_box.max_offset(), scroll_box.wrap_axes());
    let axis = |offset: f32, end: f32, max: f32, wraps: bool| {
      if wraps {
        0.0
      } else {
        end.clamp(0.0, max) - offset
      }
    };
    Vector2D::new(
      axis(offset.x, end.x, max.x, wraps.x),
      axis(offset.y, end.y, max.y, wraps.y),
    )
  }

  pub(crate) fn file_snapping_container(&mut self, id: NodeId) {
    let snaps = self
      .paint_style(id)
      .is_some_and(|style| super::snap::snapping_axes(style) != (false, false));
    let filed = &mut self.layout_state_mut().snapping_containers;
    match filed.iter().position(|held| *held == id) {
      None if snaps => filed.push(id),
      Some(at) if !snaps => {
        filed.remove(at);
      }
      _ => {}
    }
  }

  pub(crate) fn read_snapped_areas(&self) -> SmallVec<[SnappedBefore; 1]> {
    if !self.has_laid_out() || !self.layout_owed() {
      return SmallVec::new();
    }
    let motion = self.scroll_motion();
    let read = |&scroller: &NodeId| {
      if !motion.stays_where_it_is(scroller) || motion.is_rested(scroller) {
        return None;
      }
      let positions = self.snap_positions(scroller)?;
      let offset = self.scroll_offset(scroller);
      let areas = [
        positions.x.and_then(|snap| snap.snapped_area(offset.x)),
        positions.y.and_then(|snap| snap.snapped_area(offset.y)),
      ];
      areas
        .iter()
        .any(Option::is_some)
        .then_some(SnappedBefore { scroller, areas })
    };
    self
      .layout_state()
      .snapping_containers
      .iter()
      .filter_map(read)
      .collect()
  }

  pub(crate) fn resnap_after_layout(&mut self, before: &[SnappedBefore]) {
    let containers: SmallVec<[NodeId; 4]> =
      SmallVec::from_slice(&self.layout_state().snapping_containers);
    for id in containers {
      let motion = self.scroll_motion();
      if !motion.stays_where_it_is(id) || motion.is_rested(id) {
        continue;
      }
      if let Some(snapped) = before.iter().find(|read| read.scroller == id) {
        self.follow_snapped_areas(snapped);
      }
      if !self.scroll_motion().is_unreported(id) {
        self.settle_by_layout(id);
      } else if self.unsettled(id).is_some() {
        self.settle_at_rest(id);
      }
    }
  }

  fn follow_snapped_areas(&mut self, snapped: &SnappedBefore) {
    let id = snapped.scroller;
    let Some(positions) = self.snap_positions(id) else {
      return;
    };
    let Some(scroll_box) = self.scroll_box(id) else {
      return;
    };
    let offset = scroll_box.offset;
    let mut followed = offset;
    let axes = [positions.x, positions.y].into_iter().zip(snapped.areas);
    for (axis, (snap, area)) in Axis::BOTH.into_iter().zip(axes) {
      let at = area
        .zip(snap)
        .and_then(|(area, snap)| snap.position_of(area, axis.of(offset)));
      if let Some(at) = at {
        axis.set(&mut followed, at);
      }
    }
    if followed != offset {
      let admitted = scroll_box.admit(followed);
      self.scroll_to_admitted(id, admitted);
      self.shift_scroll(id, admitted - offset);
    }
  }

  pub(super) fn command_clamps_undone(&mut self) {
    for (id, by) in self.scroll_motion().clamped.clone() {
      let Some(scroll_box) = self.scroll_box(id) else {
        continue;
      };
      if scroll_box.admit(scroll_box.offset - by) != scroll_box.offset {
        let motion = self.motion_mut();
        motion.clamped.retain(|(node, _)| *node != id);
        motion.number(id, ScrollAction::Shift { by });
      }
    }
  }

  pub(super) fn forget_lost_scrollers(&mut self) {
    for node in self.scroll_motion().known_nodes() {
      let idle = self.scroll_motion().state_of(node) == ScrollState::default();
      if !idle && (self.scroll_box(node).is_none() || self.has_lost_its_box(node)) {
        let offset = self.stored_scroll_offset(node);
        self.motion_mut().forget(node, offset, true);
      }
    }
  }
}

pub(crate) struct SnappedBefore {
  scroller: NodeId,
  areas: [Option<NodeId>; 2],
}
