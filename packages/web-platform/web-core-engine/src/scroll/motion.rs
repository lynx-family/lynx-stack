// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What moves a scroll container: flings, glides, auto-scrolls and wheel
//! sequences, on a clock the runtime passes in.
//!
//! The document owns every offset. A motion changes one only through
//! `Document::scroll_to`, and layout, which can move content under a running
//! motion, corrects the motion where it corrects the offset ([`super::anchoring`],
//! the clamp in [`super`]). Nothing here reads a clock or sets a timer:
//! `advance_scrolls` moves everything to a time and says whether to call again.
//!
//! A gesture is one press and the fling it leaves. It holds each container it
//! moved, with the offset that one started from, until it ends; the held
//! containers then settle on their snap positions. A glide either settles a
//! container or carries out a request, and a request that yields gives way to
//! one that does not. The two differ in who may stop them: a
//! press stops what the user's own input left moving, and only a drag that
//! moves something takes a requested glide over ([`super::drag`]).
//!
//! css-scroll-snap-1 §6.2 for a wheel: each event moves the offset at once and
//! snaps nothing. When no event came for [`WHEEL_REST_SECONDS`], the sequence
//! ends and settles as one scroll with an intended direction. A move the
//! browser made (a key, a focused box brought into view) is such a sequence
//! too, whose end the browser reports.
//!
//! The container that took the last step of a drag on an axis is the one that
//! snaps at the release. A snap position within one scrollport of the release
//! is reached by a glide. One further away is reached by the fling, whose
//! velocity is changed so that it ends there. An auto-scroll adds nothing
//! while anything else moves its container, and goes on after it.
//!
//! A container that a motion or a request left at rest settles in the layout
//! after the next report, not at once: a snap position can come from a scroll
//! timeline, which takes the offset it has when it is reported, and the style
//! of that sample is in the layout after it. Until then the container moves.
//!
//! What moved is kept until `take_scroll_moves`: how far, for one `scroll`
//! event, and whether the container came to rest, for one `scrollend`.
//! Anchoring, the clamp, and following the snapped area through a layout change
//! the offset without an event.

use euclid::default::{Size2D, Vector2D};
use smallvec::SmallVec;

use super::chain::{ChainLink, drive_chain};
use super::curves::{
  fling_distance, fling_travel, fling_velocity, fling_velocity_for_travel, glide, glide_speed,
  glide_velocity, rest_threshold,
};
use super::drag::Press;
use super::snap::{SnapAxis, SnapPositions};
use super::{ScrollAxes, ScrollBehavior, ScrollBox};
use crate::tree::document::{Document, NodeId};

pub(super) const WHEEL_REST_SECONDS: f64 = 0.1;

const AUTO_SCROLL_MIN_INTERVAL_SECONDS: f64 = 1.0 / 80.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct GestureId(u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Axis {
  X,
  Y,
}

impl Axis {
  pub(super) const BOTH: [Self; 2] = [Self::X, Self::Y];

  pub(super) const fn of(self, vector: Vector2D<f32>) -> f32 {
    match self {
      Self::X => vector.x,
      Self::Y => vector.y,
    }
  }

  pub(super) const fn set(self, vector: &mut Vector2D<f32>, value: f32) {
    match self {
      Self::X => vector.x = value,
      Self::Y => vector.y = value,
    }
  }

  const fn flag(self, axes: ScrollAxes) -> bool {
    match self {
      Self::X => axes.x,
      Self::Y => axes.y,
    }
  }

  const fn extent(self, size: Size2D<f32>) -> f32 {
    match self {
      Self::X => size.width,
      Self::Y => size.height,
    }
  }

  fn snap(self, positions: &SnapPositions) -> Option<SnapAxis<'_>> {
    match self {
      Self::X => positions.x(),
      Self::Y => positions.y(),
    }
  }
}

#[derive(Debug)]
struct Hold {
  gesture: GestureId,
  node: NodeId,
  origin: Vector2D<f32>,
  took_last: ScrollAxes,
}

#[derive(Debug)]
struct Fling {
  gesture: GestureId,
  from: NodeId,
  velocity: Vector2D<f32>,
  last: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum GlideCause {
  Settle,
  Request,
  Yielding,
}

#[derive(Debug)]
struct Glide {
  node: NodeId,
  axis: Axis,
  cause: GlideCause,
  target: f32,
  displacement: f32,
  velocity: f32,
  started: Option<f64>,
  elapsed: f32,
}

impl Glide {
  fn speed(&self) -> f32 {
    glide_speed(self.displacement, self.velocity, self.elapsed)
  }
}

#[derive(Debug)]
struct AutoScroll {
  node: NodeId,
  axis: Axis,
  rate: f32,
  stop_at_edge: bool,
  since: Option<f64>,
}

#[derive(Debug)]
struct Wheel {
  node: NodeId,
  start: Vector2D<f32>,
  last: Option<f64>,
}

#[derive(Debug)]
struct Rested {
  node: NodeId,
  reported: bool,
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

#[derive(Debug, Clone, Copy)]
pub(super) enum MovedBy {
  Gesture(GestureId),
  Wheel(f64),
}

#[derive(Debug, Default)]
pub(crate) struct ScrollMotion {
  pub(super) mouse_drags: bool,
  pub(super) presses: SmallVec<[Press; 1]>,
  gestures: u32,
  holds: SmallVec<[Hold; 2]>,
  flings: SmallVec<[Fling; 1]>,
  glides: SmallVec<[Glide; 2]>,
  auto_scrolls: SmallVec<[AutoScroll; 1]>,
  wheels: SmallVec<[Wheel; 1]>,
  rested: SmallVec<[Rested; 1]>,
  aimed: SmallVec<[NodeId; 1]>,
  moves: SmallVec<[Move; 2]>,
}

impl ScrollMotion {
  pub(crate) fn forget(&mut self, node: NodeId) {
    self.holds.retain(|hold| hold.node != node);
    self.glides.retain(|glide| glide.node != node);
    self.auto_scrolls.retain(|run| run.node != node);
    self.wheels.retain(|wheel| wheel.node != node);
    self.rested.retain(|rested| rested.node != node);
    self.aimed.retain(|aimed| *aimed != node);
    self.moves.retain(|moved| moved.node != node);
  }

  fn moving_nodes(&self) -> SmallVec<[NodeId; 4]> {
    let holds = self.holds.iter().map(|hold| hold.node);
    let glides = self.glides.iter().map(|glide| glide.node);
    let runs = self.auto_scrolls.iter().map(|run| run.node);
    let wheels = self.wheels.iter().map(|wheel| wheel.node);
    holds.chain(glides).chain(runs).chain(wheels).collect()
  }

  pub(super) fn next_gesture(&mut self) -> GestureId {
    self.gestures = self.gestures.wrapping_add(1);
    GestureId(self.gestures)
  }

  fn is_held(&self, node: NodeId) -> bool {
    self.holds.iter().any(|hold| hold.node == node)
  }

  fn is_gliding(&self, node: NodeId) -> bool {
    self.glides.iter().any(|glide| glide.node == node)
  }

  fn is_wheeling(&self, node: NodeId) -> bool {
    self.wheels.iter().any(|wheel| wheel.node == node)
  }

  fn is_moved(&self, node: NodeId) -> bool {
    self.is_held(node) || self.is_gliding(node) || self.is_wheeling(node)
  }

  fn is_rested(&self, node: NodeId) -> bool {
    self.rested.iter().any(|rested| rested.node == node)
  }

  fn is_unreported(&self, node: NodeId) -> bool {
    self
      .moves
      .iter()
      .any(|moved| moved.node == node && moved.changed)
  }

  fn has_auto_scroll(&self, node: NodeId) -> bool {
    self.auto_scrolls.iter().any(|run| run.node == node)
  }

  fn hold(&mut self, gesture: GestureId, node: NodeId, origin: Vector2D<f32>) {
    let held = |hold: &Hold| hold.gesture == gesture && hold.node == node;
    if !self.holds.iter().any(held) {
      self.holds.push(Hold {
        gesture,
        node,
        origin,
        took_last: ScrollAxes::NONE,
      });
    }
  }

  fn take_step(&mut self, gesture: GestureId, node: NodeId, step: Vector2D<f32>) {
    for hold in &mut self.holds {
      if hold.gesture == gesture {
        let took = hold.node == node;
        if step.x != 0.0 {
          hold.took_last.x = took;
        }
        if step.y != 0.0 {
          hold.took_last.y = took;
        }
      }
    }
  }

  fn turn_wheel(&mut self, node: NodeId, start: Vector2D<f32>, at: Option<f64>) {
    match self.wheels.iter_mut().find(|wheel| wheel.node == node) {
      Some(wheel) => wheel.last = at,
      None => self.wheels.push(Wheel {
        node,
        start,
        last: at,
      }),
    }
  }

  fn end_aim(&mut self, node: NodeId) {
    self.aimed.retain(|aimed| *aimed != node);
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

  pub(super) fn shift(&mut self, node: NodeId, by: Vector2D<f32>) {
    for hold in self.holds.iter_mut().filter(|hold| hold.node == node) {
      hold.origin += by;
    }
    for glide in self.glides.iter_mut().filter(|glide| glide.node == node) {
      glide.target += glide.axis.of(by);
    }
    for wheel in self.wheels.iter_mut().filter(|wheel| wheel.node == node) {
      wheel.start += by;
    }
  }
}

fn elapsed_seconds(from: f64, to: f64) -> f32 {
  #[expect(
    clippy::cast_possible_truncation,
    reason = "the seconds of one motion are well inside f32"
  )]
  let elapsed = (to - from).max(0.0) as f32;
  elapsed
}

fn nearest_copy(scroll_box: &ScrollBox, target: Vector2D<f32>) -> Vector2D<f32> {
  let (period_x, period_y) = scroll_box.wrap_period();
  let axis = |live: f32, target: f32, period: Option<f32>| match period {
    Some(period) if target - live > period / 2.0 => target - period,
    Some(period) if target - live < -period / 2.0 => target + period,
    _ => target,
  };
  Vector2D::new(
    axis(scroll_box.offset.x, target.x, period_x),
    axis(scroll_box.offset.y, target.y, period_y),
  )
}

impl Document {
  pub fn set_mouse_drag_scrolls(&mut self, scrolls: bool) {
    self.motion_mut().mouse_drags = scrolls;
  }

  pub(crate) fn scroll_motion(&self) -> &ScrollMotion {
    &self.layout_state().scroll_motion
  }

  pub(super) fn motion_mut(&mut self) -> &mut ScrollMotion {
    &mut self.layout_state_mut().scroll_motion
  }

  pub fn advance_scrolls(&mut self, now: f64) -> bool {
    self.advance_flings(now);
    self.advance_glides(now);
    self.advance_auto_scrolls(now);
    self.advance_wheels(now);
    self.scrolls_move()
  }

  #[must_use]
  pub fn scrolls_move(&self) -> bool {
    let motion = self.scroll_motion();
    !motion.flings.is_empty()
      || !motion.glides.is_empty()
      || !motion.wheels.is_empty()
      || !motion.rested.is_empty()
      || motion
        .auto_scrolls
        .iter()
        .any(|run| self.auto_scroll_room(run).is_some_and(|room| room > 0.0))
  }

  #[must_use]
  pub fn is_scroll_moving(&self, id: NodeId) -> bool {
    let motion = self.scroll_motion();
    motion.is_moved(id)
      || motion.is_rested(id)
      || motion
        .auto_scrolls
        .iter()
        .any(|run| run.node == id && self.auto_scroll_room(run).is_some_and(|room| room > 0.0))
  }

  #[cfg(test)]
  pub(crate) fn requested_scroll(&self, id: NodeId) -> Option<(Vector2D<f32>, ScrollBehavior)> {
    let motion = self.scroll_motion();
    let mut target = self.scroll_offset(id);
    let mut glides = false;
    for glide in &motion.glides {
      if glide.node == id && glide.cause != GlideCause::Settle {
        glide.axis.set(&mut target, glide.target);
        glides = true;
      }
    }
    if glides {
      return Some((target, ScrollBehavior::Smooth));
    }
    motion
      .is_unreported(id)
      .then_some((target, ScrollBehavior::Instant))
  }

  #[cfg(test)]
  pub(crate) fn running_auto_scroll(&self, id: NodeId) -> Option<(f32, bool, bool)> {
    let runs = &self.scroll_motion().auto_scrolls;
    let run = runs.iter().find(|run| run.node == id)?;
    Some((run.rate, run.axis == Axis::X, run.stop_at_edge))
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

  fn move_scroller(&mut self, id: NodeId, to: Vector2D<f32>) {
    let Some(scroll_box) = self.scroll_box(id) else {
      return;
    };
    let admitted = self.scroll_to(id, to);
    let (period_x, period_y) = scroll_box.wrap_period();
    let wrap = |to: f32, admitted: f32, period: Option<f32>| {
      period.map_or(0.0, |period| ((admitted - to) / period).round() * period)
    };
    let wrapped = Vector2D::new(
      wrap(to.x, admitted.x, period_x),
      wrap(to.y, admitted.y, period_y),
    );
    let travelled = admitted - wrapped - scroll_box.offset;
    let motion = self.motion_mut();
    if wrapped != Vector2D::zero() {
      motion.shift(id, wrapped);
    }
    if travelled != Vector2D::zero() {
      let moved = motion.move_of(id);
      moved.delta += travelled;
      moved.changed = true;
    }
  }

  pub(super) fn move_chain(
    &mut self,
    from: NodeId,
    delta: Vector2D<f32>,
    by: MovedBy,
  ) -> Vector2D<f32> {
    let (nodes, links): (SmallVec<[NodeId; 4]>, SmallVec<[ChainLink; 4]>) =
      self.scroll_chain(from).into_iter().unzip();
    drive_chain(&links, delta, |index, admitted| {
      let id = nodes[index];
      let Some(scroll_box) = self.scroll_box(id) else {
        return Vector2D::zero();
      };
      let (offset, max, wraps) = (
        scroll_box.offset,
        scroll_box.max_offset(),
        scroll_box.wrap_axes(),
      );
      let mut to = offset;
      let mut absorbed = Vector2D::zero();
      for axis in Axis::BOTH {
        let (at, by) = (axis.of(offset), axis.of(admitted));
        let end = if axis.flag(wraps) {
          at + by
        } else {
          (at + by).clamp(0.0, axis.of(max))
        };
        axis.set(&mut to, end);
        let whole = end.to_bits() == (at + by).to_bits();
        axis.set(&mut absorbed, if whole { by } else { end - at });
      }
      if to == offset {
        return Vector2D::zero();
      }
      let motion = self.motion_mut();
      match by {
        MovedBy::Gesture(gesture) => {
          motion.hold(gesture, id, offset);
          motion.take_step(gesture, id, to - offset);
          motion.wheels.retain(|wheel| wheel.node != id);
        }
        MovedBy::Wheel(at) => {
          motion.glides.retain(|glide| glide.node != id);
          motion.turn_wheel(id, offset, Some(at));
        }
      }
      motion.end_aim(id);
      self.move_scroller(id, to);
      absorbed
    })
  }

  pub(super) fn take_over_motion(
    &mut self,
    from: NodeId,
    gesture: GestureId,
    requested: bool,
  ) -> bool {
    let motion = self.motion_mut();
    if motion.flings.is_empty() && motion.glides.is_empty() {
      return false;
    }
    let chain: SmallVec<[NodeId; 4]> = self
      .scroll_chain(from)
      .into_iter()
      .map(|(id, _)| id)
      .collect();
    let motion = self.motion_mut();
    let mut taken: SmallVec<[NodeId; 2]> = SmallVec::new();
    motion.glides.retain(|glide| {
      let stops = chain.contains(&glide.node) && (requested || glide.cause == GlideCause::Settle);
      if stops {
        taken.push(glide.node);
      }
      !stops
    });
    let ScrollMotion { flings, holds, .. } = motion;
    flings.retain(|fling| {
      let holds_link = |hold: &Hold| hold.gesture == fling.gesture && chain.contains(&hold.node);
      let stops = chain.contains(&fling.from) || holds.iter().any(holds_link);
      if stops {
        holds.retain(|hold| {
          let held = hold.gesture == fling.gesture;
          if held {
            taken.push(hold.node);
          }
          !held
        });
      }
      !stops
    });
    for &node in &taken {
      let offset = self.scroll_offset(node);
      let motion = self.motion_mut();
      motion.hold(gesture, node, offset);
      motion.end_aim(node);
      self.layout_state_mut().output.note_relevance_moved(node);
    }
    !taken.is_empty()
  }

  pub(super) fn end_gesture(&mut self, gesture: GestureId, now: Option<f64>) {
    let mut held: SmallVec<[(NodeId, Vector2D<f32>); 2]> = SmallVec::new();
    self.motion_mut().holds.retain(|hold| {
      let ends = hold.gesture == gesture;
      if ends {
        held.push((hold.node, hold.origin));
      }
      !ends
    });
    for (node, origin) in held {
      let Some(scroll_box) = self.scroll_box(node) else {
        continue;
      };
      if self.motion_mut().is_held(node) {
        continue;
      }
      let to = self.settled(node, &scroll_box, origin, scroll_box.offset, false);
      self.glide_to(
        node,
        &scroll_box,
        to,
        GlideCause::Settle,
        Vector2D::zero(),
        now,
      );
    }
  }

  fn settled(
    &self,
    id: NodeId,
    scroll_box: &ScrollBox,
    start: Vector2D<f32>,
    end: Vector2D<f32>,
    directed: bool,
  ) -> Vector2D<f32> {
    let Some(positions) = self.snap_positions(id) else {
      return end;
    };
    let mut settled = end;
    for axis in Axis::BOTH {
      if let Some(snap) = axis.snap(&positions) {
        let extent = axis.extent(scroll_box.scrollport);
        let (start, end) = (axis.of(start), axis.of(end));
        let to = if directed {
          snap.settle_directed(start, end, extent)
        } else {
          snap.settle(start, end, extent)
        };
        axis.set(&mut settled, to);
      }
    }
    settled
  }

  fn settle_at_rest(&mut self, id: NodeId) {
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
    let motion = self.motion_mut();
    let mut settling: SmallVec<[NodeId; 1]> = SmallVec::new();
    motion.rested.retain(|rested| {
      if rested.reported {
        settling.push(rested.node);
      }
      !rested.reported
    });
    for id in settling {
      let motion = self.motion_mut();
      if !motion.is_moved(id)
        && !motion.has_auto_scroll(id)
        && let Some(settled) = self.unsettled(id)
      {
        self.move_scroller(id, settled);
      }
    }
  }

  fn unsettled(&self, id: NodeId) -> Option<Vector2D<f32>> {
    let scroll_box = self.scroll_box(id)?;
    let offset = scroll_box.offset;
    let settled = self.settled(id, &scroll_box, offset, offset, false);
    (settled != offset).then_some(settled)
  }

  fn glide_to(
    &mut self,
    id: NodeId,
    scroll_box: &ScrollBox,
    to: Vector2D<f32>,
    cause: GlideCause,
    velocity: Vector2D<f32>,
    now: Option<f64>,
  ) {
    let threshold = rest_threshold(self.device_pixel_ratio());
    let mut written = scroll_box.offset;
    let motion = self.motion_mut();
    for axis in Axis::BOTH {
      let displacement = axis.of(scroll_box.offset) - axis.of(to);
      let glides = |glide: &Glide| glide.node == id && glide.axis == axis;
      if displacement == 0.0 || motion.glides.iter().any(glides) {
        continue;
      }
      if displacement.abs() < threshold {
        axis.set(&mut written, axis.of(to));
        continue;
      }
      motion.glides.push(Glide {
        node: id,
        axis,
        cause,
        target: axis.of(to),
        displacement,
        velocity: glide_velocity(displacement, axis.of(velocity)),
        started: now,
        elapsed: 0.0,
      });
    }
    self.layout_state_mut().output.note_relevance_moved(id);
    if written != scroll_box.offset {
      self.move_scroller(id, written);
    }
  }

  pub(super) fn release_drag(
    &mut self,
    from: NodeId,
    gesture: GestureId,
    mut velocity: Vector2D<f32>,
    now: f64,
  ) {
    let threshold = rest_threshold(self.device_pixel_ratio());
    for axis in Axis::BOTH {
      let aimed = self.release_onto_position(gesture, axis, axis.of(velocity), threshold, now);
      if let Some(aimed) = aimed {
        axis.set(&mut velocity, aimed);
      }
    }
    let fling = Fling {
      gesture,
      from,
      velocity,
      last: now,
    };
    self.keep_fling(fling, threshold, now);
  }

  fn release_onto_position(
    &mut self,
    gesture: GestureId,
    axis: Axis,
    velocity: f32,
    threshold: f32,
    now: f64,
  ) -> Option<f32> {
    let took = |hold: &&Hold| hold.gesture == gesture && axis.flag(hold.took_last);
    let hold = self.scroll_motion().holds.iter().find(took)?;
    let (node, origin) = (hold.node, axis.of(hold.origin));
    let scroll_box = self.scroll_box(node)?;
    let positions = self.snap_positions(node)?;
    let snap = axis.snap(&positions)?;
    let at = axis.of(scroll_box.offset);
    let mut predicted = at + fling_travel(velocity);
    if !axis.flag(scroll_box.wrap_axes()) {
      predicted = predicted.clamp(0.0, axis.of(scroll_box.max_offset()));
    }
    let extent = axis.extent(scroll_box.scrollport);
    let target = snap.settle(origin, predicted, extent);
    let distance = (target - at).abs();
    if distance < threshold {
      return Some(0.0);
    }
    if velocity != 0.0 && distance > extent {
      return Some(fling_velocity_for_travel(target - at));
    }
    let (mut to, mut landing) = (scroll_box.offset, Vector2D::zero());
    axis.set(&mut to, target);
    axis.set(&mut landing, velocity * 1000.0);
    self.glide_to(
      node,
      &scroll_box,
      to,
      GlideCause::Settle,
      landing,
      Some(now),
    );
    Some(0.0)
  }

  fn keep_fling(&mut self, mut fling: Fling, threshold: f32, now: f64) {
    for axis in Axis::BOTH {
      if fling_travel(axis.of(fling.velocity)).abs() < threshold {
        axis.set(&mut fling.velocity, 0.0);
      }
    }
    if fling.velocity == Vector2D::zero() {
      self.end_gesture(fling.gesture, Some(now));
    } else {
      self.motion_mut().flings.push(fling);
    }
  }

  fn advance_flings(&mut self, now: f64) {
    let threshold = rest_threshold(self.device_pixel_ratio());
    for mut fling in std::mem::take(&mut self.motion_mut().flings) {
      let elapsed_ms = elapsed_seconds(fling.last, now) * 1000.0;
      fling.last = now;
      let mut delta = Vector2D::zero();
      for axis in Axis::BOTH {
        let v = axis.of(fling.velocity);
        axis.set(&mut delta, fling_distance(v, elapsed_ms));
        axis.set(&mut fling.velocity, fling_velocity(v, elapsed_ms));
      }
      if delta != Vector2D::zero() {
        let absorbed = self.move_chain(fling.from, delta, MovedBy::Gesture(fling.gesture));
        for axis in Axis::BOTH {
          if axis.of(delta) != 0.0 && axis.of(absorbed) == 0.0 {
            axis.set(&mut fling.velocity, 0.0);
          }
        }
      }
      self.keep_fling(fling, threshold, now);
    }
  }

  fn advance_glides(&mut self, now: f64) {
    let threshold = rest_threshold(self.device_pixel_ratio());
    let mut landed: SmallVec<[NodeId; 2]> = SmallVec::new();
    let mut index = 0;
    while let Some(glide) = self.motion_mut().glides.get_mut(index) {
      glide.elapsed = elapsed_seconds(*glide.started.get_or_insert(now), now);
      let remaining = self::glide(glide.displacement, glide.velocity, glide.elapsed);
      let (node, axis, target) = (glide.node, glide.axis, glide.target);
      let done = remaining.abs() < threshold;
      if done {
        self.motion_mut().glides.remove(index);
        landed.push(node);
      } else {
        index += 1;
      }
      let mut offset = self.scroll_offset(node);
      axis.set(&mut offset, if done { target } else { target + remaining });
      self.move_scroller(node, offset);
    }
    for node in landed {
      let motion = self.motion_mut();
      if !motion.is_moved(node) && !motion.has_auto_scroll(node) {
        self.settle_at_rest(node);
      }
    }
  }

  fn advance_wheels(&mut self, now: f64) {
    let mut ended: SmallVec<[Wheel; 1]> = SmallVec::new();
    let wheels = &mut self.motion_mut().wheels;
    let mut index = 0;
    while let Some(wheel) = wheels.get_mut(index) {
      if now - *wheel.last.get_or_insert(now) >= WHEEL_REST_SECONDS {
        ended.push(wheels.remove(index));
      } else {
        index += 1;
      }
    }
    for wheel in ended {
      self.end_wheel(&wheel, Some(now));
    }
  }

  fn end_wheel(&mut self, wheel: &Wheel, now: Option<f64>) {
    if self.motion_mut().is_moved(wheel.node) {
      return;
    }
    let Some(scroll_box) = self.scroll_box(wheel.node) else {
      return;
    };
    let to = self.settled(
      wheel.node,
      &scroll_box,
      wheel.start,
      scroll_box.offset,
      true,
    );
    self.glide_to(
      wheel.node,
      &scroll_box,
      to,
      GlideCause::Settle,
      Vector2D::zero(),
      now,
    );
  }

  fn stop_flings_through(&mut self, id: NodeId) {
    let reaches = |fling: &&Fling| {
      self
        .scroll_chain(fling.from)
        .iter()
        .any(|(link, _)| *link == id)
    };
    let through: SmallVec<[GestureId; 1]> = self
      .scroll_motion()
      .flings
      .iter()
      .filter(reaches)
      .map(|fling| fling.gesture)
      .collect();
    for gesture in through {
      let motion = self.motion_mut();
      motion.flings.retain(|fling| fling.gesture != gesture);
      motion
        .holds
        .retain(|hold| hold.gesture != gesture || hold.node != id);
      self.end_gesture(gesture, None);
    }
  }

  fn place_scroller(&mut self, id: NodeId, to: Vector2D<f32>) {
    let motion = self.motion_mut();
    motion.glides.retain(|glide| glide.node != id);
    for hold in motion.holds.iter_mut().filter(|hold| hold.node == id) {
      hold.origin = to;
    }
    self.move_scroller(id, to);
  }

  pub(super) fn apply_scroll_request(
    &mut self,
    id: NodeId,
    scroll_box: &ScrollBox,
    target: Vector2D<f32>,
    behavior: ScrollBehavior,
    yields_to_pointer: bool,
    keeps_speed: bool,
  ) -> Option<Vector2D<f32>> {
    let motion = self.scroll_motion();
    let requested = |glide: &Glide| glide.node == id && glide.cause == GlideCause::Request;
    if yields_to_pointer && (motion.is_held(id) || motion.glides.iter().any(requested)) {
      return None;
    }
    let cause = if yields_to_pointer {
      GlideCause::Yielding
    } else {
      GlideCause::Request
    };
    self.stop_flings_through(id);
    self.motion_mut().wheels.retain(|wheel| wheel.node != id);
    match behavior {
      ScrollBehavior::Instant => {
        self.place_scroller(id, target);
        let motion = self.motion_mut();
        if !motion.is_moved(id) && !motion.has_auto_scroll(id) {
          self.settle_at_rest(id);
        }
      }
      ScrollBehavior::Smooth => {
        let to = self.settled(id, scroll_box, target, target, false);
        let to = nearest_copy(scroll_box, to);
        let mut speed = Vector2D::zero();
        let mut since = None;
        self.motion_mut().glides.retain(|glide| {
          let replaced = glide.node == id && glide.target.to_bits() != glide.axis.of(to).to_bits();
          if replaced && keeps_speed {
            glide.axis.set(&mut speed, glide.speed());
            since = glide.started.map(|at| at + f64::from(glide.elapsed));
          }
          !replaced
        });
        for glide in &mut self.motion_mut().glides {
          if glide.node == id {
            glide.cause = cause;
          }
        }
        self.glide_to(id, scroll_box, to, cause, speed, since);
      }
    }
    Some(target)
  }

  pub(crate) fn place_adopted_scroll(&mut self, id: NodeId, offset: Vector2D<f32>, at_rest: bool) {
    let Some(scroll_box) = self.scroll_box(id) else {
      return;
    };
    let admitted = scroll_box.admit(offset);
    if admitted != scroll_box.offset {
      self.stop_flings_through(id);
      let motion = self.motion_mut();
      motion.end_aim(id);
      motion.turn_wheel(id, scroll_box.offset, None);
      self.place_scroller(id, admitted);
    }
    if at_rest {
      let wheels = &mut self.motion_mut().wheels;
      let adopted = |wheel: &Wheel| wheel.node == id && wheel.last.is_none();
      if let Some(index) = wheels.iter().position(adopted) {
        let wheel = wheels.remove(index);
        self.end_wheel(&wheel, None);
      }
    }
  }

  pub(crate) fn aim_scroll(&mut self, id: NodeId) {
    let motion = self.motion_mut();
    motion.end_aim(id);
    motion.aimed.push(id);
  }

  pub(crate) fn is_scroll_aimed(&self, id: NodeId) -> bool {
    self.scroll_motion().aimed.contains(&id)
  }

  pub(super) fn end_scroll_aim(&mut self, id: NodeId) {
    self.motion_mut().end_aim(id);
  }

  pub(super) fn run_auto_scroll(
    &mut self,
    id: NodeId,
    rate: f32,
    horizontal: bool,
    stop_at_edge: bool,
  ) {
    let motion = self.motion_mut();
    motion.end_aim(id);
    motion.auto_scrolls.retain(|run| run.node != id);
    if rate != 0.0 {
      motion.auto_scrolls.push(AutoScroll {
        node: id,
        axis: if horizontal { Axis::X } else { Axis::Y },
        rate,
        stop_at_edge,
        since: None,
      });
    } else if !motion.is_moved(id) {
      self.settle_at_rest(id);
    }
  }

  fn auto_scroll_room(&self, run: &AutoScroll) -> Option<f32> {
    let scroll_box = self.scroll_box(run.node)?;
    if self.scroll_motion().is_moved(run.node) {
      return None;
    }
    if run.axis.flag(scroll_box.wrap_axes()) {
      return Some(f32::INFINITY);
    }
    let offset = run.axis.of(scroll_box.offset);
    Some(if run.rate > 0.0 {
      run.axis.of(scroll_box.max_offset()) - offset
    } else {
      offset
    })
  }

  fn advance_auto_scrolls(&mut self, now: f64) {
    let pixel = rest_threshold(self.device_pixel_ratio());
    let mut runs = std::mem::take(&mut self.motion_mut().auto_scrolls);
    runs.retain(|run| {
      let goes_on = self.advance_auto_scroll(run, pixel, now);
      if !goes_on {
        self.settle_at_rest(run.node);
      }
      goes_on
    });
    self.motion_mut().auto_scrolls = runs;
  }

  fn advance_auto_scroll(&mut self, run: &mut AutoScroll, pixel: f32, now: f64) -> bool {
    let Some(room) = self.auto_scroll_room(run) else {
      run.since = None;
      return true;
    };
    if room <= 0.0 {
      run.since = None;
      return !run.stop_at_edge;
    }
    let Some(since) = run.since else {
      run.since = Some(now);
      return true;
    };
    let travel = run.rate.abs() * elapsed_seconds(since, now);
    if now - since < AUTO_SCROLL_MIN_INTERVAL_SECONDS || travel < pixel {
      return true;
    }
    let mut offset = self.scroll_offset(run.node);
    let to = run.axis.of(offset) + travel.min(room).copysign(run.rate);
    run.axis.set(&mut offset, to);
    self.move_scroller(run.node, offset);
    run.since = Some(now);
    travel < room || !run.stop_at_edge
  }

  pub(super) fn motion_reach(&self, id: NodeId, scroll_box: &ScrollBox) -> Vector2D<f32> {
    let mut reach = Vector2D::zero();
    let motion = self.scroll_motion();
    let fling = motion.flings.iter().find(|fling| {
      self
        .scroll_chain(fling.from)
        .iter()
        .any(|(link, _)| *link == id)
    });
    for axis in Axis::BOTH {
      if axis.flag(scroll_box.wrap_axes()) {
        continue;
      }
      let at = axis.of(scroll_box.offset);
      let glides = |glide: &&Glide| glide.node == id && glide.axis == axis;
      let end = motion.glides.iter().find(glides).map_or_else(
        || at + fling.map_or(0.0, |fling| fling_travel(axis.of(fling.velocity))),
        |glide| glide.target,
      );
      let end = end.clamp(0.0, axis.of(scroll_box.max_offset()));
      axis.set(&mut reach, end - at);
    }
    reach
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
      if motion.is_moved(scroller) || motion.has_auto_scroll(scroller) || motion.is_rested(scroller)
      {
        return None;
      }
      let positions = self.snap_positions(scroller)?;
      let offset = self.scroll_offset(scroller);
      let areas = Axis::BOTH.map(|axis| {
        axis
          .snap(&positions)
          .and_then(|snap| snap.snapped_area(axis.of(offset)))
      });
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
      let motion = self.motion_mut();
      if motion.is_moved(id) || motion.has_auto_scroll(id) || motion.is_rested(id) {
        continue;
      }
      if let Some(snapped) = before.iter().find(|read| read.scroller == id) {
        self.follow_snapped_areas(snapped);
      }
      if let Some(settled) = self.unsettled(id) {
        if self.motion_mut().is_unreported(id) {
          self.settle_at_rest(id);
        } else {
          self.move_scroller(id, settled);
        }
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
    for (axis, area) in Axis::BOTH.into_iter().zip(snapped.areas) {
      let at = area
        .zip(axis.snap(&positions))
        .and_then(|(area, snap)| snap.position_of(area, axis.of(offset)));
      if let Some(at) = at {
        axis.set(&mut followed, at);
      }
    }
    if followed != offset {
      let admitted = scroll_box.admit(followed);
      self.scroll_to_admitted(id, admitted);
    }
  }

  pub(super) fn fit_motion_to_layout(&mut self) {
    let mut motion = std::mem::take(self.motion_mut());
    for node in motion.moving_nodes() {
      let gone = !self.has_layout_box(node) && !self.in_skipped_subtree(node);
      if gone || !self.is_connected(node) {
        motion.forget(node);
      }
    }
    motion.glides.retain_mut(|glide| {
      let Some(scroll_box) = self.scroll_box(glide.node) else {
        return false;
      };
      if !glide.axis.flag(scroll_box.wrap_axes()) {
        let max = glide.axis.of(scroll_box.max_offset());
        glide.target = glide.target.clamp(0.0, max);
      }
      true
    });
    *self.motion_mut() = motion;
  }
}

pub(crate) struct SnappedBefore {
  scroller: NodeId,
  areas: [Option<NodeId>; 2],
}
