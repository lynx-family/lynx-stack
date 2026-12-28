// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The CSS animation and transition driver.
//!
//! Stylo already owns everything about an animation except its timeline:
//! `@keyframes` resolution, interpolation and the animation cascade origins,
//! and a normal style flush starts and cancels animations. What Stylo does
//! not do is keep the [`DocumentAnimationSet`] across flushes, advance its
//! state machine, or re-cascade the elements it moved. That is this module.
//!
//! The tick needs nothing but `&mut Document`, so advancing an animation
//! costs no script and no DOM mutation. This crate owns no clock: `now` is a
//! parameter, and the presenting side is free to stop ticking. A host that
//! does not sync the clock before a flush reads whatever time the last tick
//! left behind, which can be arbitrarily far in the past. So a created
//! animation is not anchored by its flush: as Web Animations resolves a
//! pending start time at the first frame after creation, the first tick to
//! see a `Pending` animation shifts its start forward by the interval that
//! tick advanced, once.
//!
//! An `opacity` or `transform` animation makes its element behave as if
//! `will-change` named the property (web-animations-1). That is recorded as
//! node bits so the visual order and layout read a bit, never the map.
//!
//! Which animations a host runs itself, and when it has to tick for the rest,
//! `wake` decides.
//!
//! Scroll-driven animations take no clock; the driver only records which
//! elements hold one, for [`crate::style::timeline`] to bind.
//!
//! Every recascade replaces the animation and transition rule nodes of each
//! element it restyles. Stylo does not free a rule node nobody references: it
//! puts the node on the rule tree's free list, which `RuleTree::maybe_gc`
//! empties once more than 300 nodes are on it. Ticks run with no style flush
//! between them, so a recascade ends with that call, as the flush does.
//!
//! Frozen animations, css-contain-2 §4: animations on an element in skipped
//! contents do not advance. The skipping box itself is not skipped. Freezing
//! uses the same start-time shift as anchoring, so progress does not move,
//! and frozen sets are not sampled, so a page whose only animations are
//! frozen owes no frames. A reveal is noticed between two ticks, possibly
//! after a long interval the host never ticked, and the engine has no reading
//! for its instant; carrying that whole interval is the only rule that
//! survives it, so an animation resumes at the first tick after the reveal.
//!
//! Deviation: "new animations are not created" while skipped is not honoured,
//! because skipping contents does not skip style and Stylo's
//! `process_animations` runs in the ordinary flush. Such an animation is
//! created and immediately frozen at its start, and plays from zero on
//! reveal.

mod keyframes;
pub(crate) mod wake;

use rustc_hash::FxHashSet;
use stylo::data::ElementData;
use stylo::dom::OpaqueNode;
use stylo::driver;
use stylo::invalidation::element::restyle_hints::RestyleHint;
use stylo::properties::longhands::animation_fill_mode::computed_value::single_value::T as AnimationFillMode;
use stylo::properties::{LonghandId, OwnedPropertyDeclarationId, PropertyDeclarationId};
use stylo::selector_parser::SnapshotMap;
use stylo::servo::animation::{
  Animation, AnimationSetKey, AnimationState, DocumentAnimationSet, ElementAnimationSet, Transition,
};
use stylo::traversal_flags::TraversalFlags;
use stylo_atoms::Atom;

use crate::layout_output::{AnimationOutput, Noted};
use crate::style::damage::StyleDamage;
use crate::style::flush::{LayoutThreadStateGuard, RecalcStyle};
use crate::style::timeline::ScrollTimelines;
use crate::tree::document::{Document, NodeId};
use crate::tree::node::{ANIMATES_OPACITY, ANIMATES_TRANSFORM, Node};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AnimationTick {
  pub(crate) needs_next_frame: bool,
  pub(crate) restyled: usize,
  pub(crate) relayout: bool,
}

pub(super) fn has_cancelled(set: &ElementAnimationSet) -> bool {
  set.animations.iter().any(is_cancelled) || set.transitions.iter().any(is_cancelled)
}

fn is_cancelled(animation: &impl Cancellable) -> bool {
  animation.is_cancelled()
}

trait Cancellable {
  fn is_cancelled(&self) -> bool;
}

impl Cancellable for Animation {
  fn is_cancelled(&self) -> bool {
    self.state == AnimationState::Canceled
  }
}

impl Cancellable for Transition {
  fn is_cancelled(&self) -> bool {
    self.state == AnimationState::Canceled
  }
}

const COMPOSITES: [(LonghandId, u8); 5] = [
  (LonghandId::Opacity, ANIMATES_OPACITY),
  (LonghandId::Transform, ANIMATES_TRANSFORM),
  (LonghandId::Translate, ANIMATES_TRANSFORM),
  (LonghandId::Rotate, ANIMATES_TRANSFORM),
  (LonghandId::Scale, ANIMATES_TRANSFORM),
];

pub(crate) fn animation_has_side_effects(
  animation: &Animation,
  timeline_active: impl FnOnce() -> bool,
) -> bool {
  if animation.is_progress_driven() {
    return animation.state != AnimationState::Canceled && timeline_active();
  }
  match animation.state {
    AnimationState::Pending | AnimationState::Running | AnimationState::Paused(_) => true,
    AnimationState::Finished => matches!(
      animation.fill_mode,
      AnimationFillMode::Forwards | AnimationFillMode::Both
    ),
    AnimationState::Canceled => false,
  }
}

fn transition_has_side_effects(transition: &Transition) -> bool {
  matches!(
    transition.state,
    AnimationState::Pending | AnimationState::Running
  )
}

pub(crate) fn composite_bit(property: PropertyDeclarationId<'_>) -> u8 {
  COMPOSITES
    .iter()
    .find(|(longhand, _)| property.as_longhand() == Some(*longhand))
    .map_or(0, |(_, bit)| *bit)
}

#[derive(Default)]
struct Stepped {
  hinted: Vec<NodeId>,
  finished: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Pass {
  Tick,
  Sync,
}

#[derive(PartialEq, Eq, Hash)]
pub(super) struct AnchoredAnimation {
  pub(super) set: AnimationSetKey,
  pub(super) what: AnchoredKind,
}

#[derive(PartialEq, Eq, Hash)]
pub(super) enum AnchoredKind {
  Keyframes(Atom),
  Transition(OwnedPropertyDeclarationId),
}

struct Step<'a> {
  now: f64,
  shift: f64,
  skipped: bool,
  carry: bool,
  pass: Pass,
  changed: bool,
  stepped: &'a mut Stepped,
  anchored: &'a FxHashSet<AnchoredAnimation>,
  pending: &'a mut FxHashSet<AnchoredAnimation>,
}

impl Step<'_> {
  const fn shifts_pending(&self, fresh: bool) -> bool {
    self.carry || fresh
  }

  const fn settles(&self, fresh: bool) -> bool {
    !self.skipped && (fresh || self.carry)
  }

  const fn defers(&self, fresh: bool) -> bool {
    fresh && matches!(self.pass, Pass::Sync)
  }

  fn animations(
    &mut self,
    id: NodeId,
    key: &AnimationSetKey,
    animations: &mut [Animation],
    held: &mut Vec<(NodeId, Animation)>,
  ) -> bool {
    let mut iterated = false;
    for animation in animations {
      if animation.state == AnimationState::Pending {
        let entry = AnchoredAnimation {
          set: key.clone(),
          what: AnchoredKind::Keyframes(animation.name.clone()),
        };
        let fresh = !self.anchored.contains(&entry);
        if self.shifts_pending(fresh) {
          animation.started_at += self.shift;
        }
        if self.defers(fresh) {
          continue;
        }
        if !self.skipped && animation.started_at <= self.now {
          animation.state = AnimationState::Running;
          self.changed = true;
        } else {
          self.changed |= self.settles(fresh);
          self.pending.insert(entry);
        }
      } else if self.carry {
        animation.started_at += self.shift;
        self.changed |= self.settles(false);
      }
      if self.skipped {
        continue;
      }
      iterated |= animation.iterate_to(self.now);
      if animation.state == AnimationState::Running && animation.has_ended(self.now) {
        animation.state = AnimationState::Finished;
        self.changed = true;
        self.stepped.finished = true;
        if matches!(
          animation.fill_mode,
          AnimationFillMode::Forwards | AnimationFillMode::Both
        ) {
          held.push((id, animation.clone()));
        }
      }
    }
    iterated
  }

  fn transitions(&mut self, key: &AnimationSetKey, transitions: &mut [Transition]) {
    for transition in transitions {
      if transition.state == AnimationState::Pending {
        let entry = AnchoredAnimation {
          set: key.clone(),
          what: AnchoredKind::Transition(transition.property_animation.property_id().to_owned()),
        };
        let fresh = !self.anchored.contains(&entry);
        if self.shifts_pending(fresh) {
          transition.start_time += self.shift;
        }
        if self.defers(fresh) {
          continue;
        }
        if !self.skipped && transition.start_time <= self.now {
          transition.state = AnimationState::Running;
          self.changed = true;
        } else {
          self.changed |= self.settles(fresh);
          self.pending.insert(entry);
        }
      } else if self.carry {
        transition.start_time += self.shift;
        self.changed |= self.settles(false);
      }
      if self.skipped {
        continue;
      }
      if transition.state == AnimationState::Running && transition.has_ended(self.now) {
        transition.state = AnimationState::Finished;
        self.changed = true;
        self.stepped.finished = true;
      }
    }
  }
}

#[derive(Default)]
pub(crate) struct AnimationDriver {
  sets: DocumentAnimationSet,
  now: f64,
  active: bool,
  frozen: bool,
  carried: FxHashSet<NodeId>,
  carried_spare: FxHashSet<NodeId>,
  marked: Vec<NodeId>,
  flagged: Vec<NodeId>,
  anchored: FxHashSet<AnchoredAnimation>,
  anchored_spare: FxHashSet<AnchoredAnimation>,
  held: Vec<(NodeId, Animation)>,
  owed: FxHashSet<NodeId>,
  pub(crate) output: AnimationOutput,
  pub(crate) timelines: ScrollTimelines,
}

impl AnimationDriver {
  pub(crate) fn context_handle(&self) -> DocumentAnimationSet {
    self.sets.clone()
  }

  pub(crate) fn keyframes_anchored(&self, set: &AnimationSetKey, name: &Atom) -> bool {
    self.anchored.contains(&AnchoredAnimation {
      set: set.clone(),
      what: AnchoredKind::Keyframes(name.clone()),
    })
  }

  pub(crate) fn transition_anchored(
    &self,
    set: &AnimationSetKey,
    property: PropertyDeclarationId<'_>,
  ) -> bool {
    self.anchored.contains(&AnchoredAnimation {
      set: set.clone(),
      what: AnchoredKind::Transition(property.to_owned()),
    })
  }

  pub(crate) fn carries(&self, id: NodeId) -> bool {
    self.carried.contains(&id)
  }

  pub(crate) const fn now(&self) -> f64 {
    self.now
  }

  pub(crate) const fn is_active(&self) -> bool {
    self.active
  }

  pub(crate) fn has_frozen_animations(&self) -> bool {
    self.frozen || !self.carried.is_empty()
  }

  pub(crate) fn is_empty(&self) -> bool {
    self.sets.sets.read().is_empty() && !self.timelines.has_definers()
  }

  pub(crate) fn forget(&mut self, ids: &[NodeId]) {
    if ids.is_empty() {
      return;
    }
    self.output.forget(ids);
    let gone: Noted = self
      .flagged
      .extract_if(.., |flagged| ids.contains(flagged))
      .collect();
    self.output.note_changed(gone);
    self.marked.retain(|marked| !ids.contains(marked));
    self.carried.retain(|carried| !ids.contains(carried));
    self.held.retain(|(id, _)| !ids.contains(id));
    self.owed.retain(|owed| !ids.contains(owed));
    self.timelines.forget(ids);
    self
      .anchored
      .retain(|entry| !ids.iter().any(|id| id.arena_key() == entry.set.node.0));
    let mut sets = self.sets.sets.write();
    if sets.is_empty() {
      return;
    }
    let before = sets.len();
    sets.retain(|entry, _| !ids.iter().any(|id| id.arena_key() == entry.node.0));
    if sets.len() == before {
      return;
    }
    self.active = sets
      .values()
      .any(stylo::servo::animation::ElementAnimationSet::needs_animation_ticks);
  }
}

impl Document {
  fn visit_ticking_elements(&self, mut visit: impl FnMut(NodeId, bool)) -> bool {
    let handle = self.animations().context_handle();
    let sets = handle.sets.read();
    let mut frozen = false;
    for (key, set) in &*sets {
      let Some(id) = self.arenas().id_at_arena_key(key.node.0) else {
        continue;
      };
      if self.in_skipped_subtree(id) {
        frozen = true;
      } else if set.needs_animation_ticks() {
        visit(id, key.pseudo_element.is_some());
      }
    }
    frozen
  }

  fn refresh_animation_activity(&mut self) {
    let mut active = false;
    let mut ticking = self.animations().output.ticking();
    let frozen = self.visit_ticking_elements(|id, of_pseudo| {
      active = true;
      ticking.note(id, of_pseudo);
    });
    let driver = self.animations_mut();
    driver.active = active;
    driver.frozen = frozen;
    driver.output.note_ticking(ticking);
  }

  pub fn advance_animations(&mut self, now: f64) -> AnimationTick {
    self.step_timeline(now, Pass::Tick)
  }

  pub fn sync_animation_clock(&mut self, now: f64) {
    let _ = self.step_timeline(now, Pass::Sync);
  }

  fn step_timeline(&mut self, now: f64, pass: Pass) -> AnimationTick {
    let was_active = self.animations().is_active();
    let owed = pass == Pass::Tick && !self.animations().owed.is_empty();
    if !was_active && !self.animations().has_frozen_animations() && !owed {
      let driver = self.animations_mut();
      driver.now = driver.now.max(now);
      return AnimationTick::default();
    }
    let previous = self.animations().now;
    let now = now.max(previous);
    if pass == Pass::Sync && now <= previous {
      return AnimationTick::default();
    }
    self.animations_mut().now = now;

    let Stepped {
      mut hinted,
      finished,
    } = self.step_animation_states(now, now - previous, pass);
    if pass == Pass::Sync && !finished {
      self.animations_mut().owed.extend(hinted);
      return AnimationTick::default();
    }
    let owed = std::mem::take(&mut self.animations_mut().owed);
    hinted.extend(owed);
    if hinted.is_empty() {
      let relayout = self.sync_animation_state();
      return AnimationTick {
        relayout,
        ..AnimationTick::default()
      };
    }

    let root = self.hint_animated_elements(&hinted);
    let mut tick = self.recascade_animated_elements(root);
    tick.relayout |= self.sync_animation_state();
    tick.needs_next_frame = self.animations().is_active();
    tick
  }

  pub(crate) fn sync_animation_state(&mut self) -> bool {
    let cancelled = self.drop_cancelled_animations();
    let mut relayout = !cancelled.is_empty() && self.recascade_animations_of(&cancelled);

    let handle = self.animations().context_handle();
    let mut held = std::mem::take(&mut self.animations_mut().held);
    let mut animated = Vec::new();
    let mut progress_driven = std::mem::take(&mut self.animations_mut().timelines.progress_driven);
    progress_driven.clear();
    let mut flipped = Vec::new();
    let mut renewed = Noted::default();
    {
      let mut sets = handle.sets.write();
      if !held.is_empty() {
        renewed = self.restore_held_animations(&mut held, &mut sets);
      }
      for (key, set) in &mut *sets {
        let Some(id) = self.arenas().id_at_arena_key(key.node.0) else {
          continue;
        };
        self.animations().output.note_news(id, set, &mut renewed);
        if key.pseudo_element.is_none()
          && let Some(node) = self.get(id)
        {
          if set.animations.iter().any(|animation| {
            animation.is_progress_driven() && animation.state != AnimationState::Canceled
          }) {
            progress_driven.insert(id);
          }
          let bits = self.animates(node, set);
          let changed = node.replace_animates(bits) ^ bits;
          if changed != 0 {
            flipped.push((id, changed));
          }
        }
        if !set.is_empty() {
          animated.push(id);
        }
      }
      sets.retain(|_, set| !set.is_empty());
      for &id in &self.animations().flagged {
        let key = AnimationSetKey::new_for_non_pseudo(OpaqueNode(id.arena_key()));
        if !sets.contains_key(&key)
          && let Some(node) = self.get(id)
        {
          let changed = node.replace_animates(0);
          if changed != 0 {
            flipped.push((id, changed));
          }
        }
      }
    }
    self.animations_mut().held = held;
    self.animations_mut().output.note_changed(renewed);
    self.animations_mut().timelines.progress_driven = progress_driven;
    for (id, changed) in flipped {
      if changed & ANIMATES_TRANSFORM != 0 {
        relayout |= self.invalidate_containing_block(id);
      }
    }

    let may_have = |id: &NodeId| self.get(*id).is_some_and(Node::may_have_animations);
    animated.retain(|id| self.get(*id).is_some());
    let mut reflagged = Noted::default();
    reflagged.extend(animated.iter().copied().filter(|id| !may_have(id)));
    let flagged = &self.animations().flagged;
    for (ids, may) in [(flagged, false), (&animated, true)] {
      for node in ids.iter().filter_map(|id| self.get(*id)) {
        node.set_may_have_animations(may);
      }
    }
    reflagged.extend(flagged.iter().copied().filter(|id| !may_have(id)));
    let driver = self.animations_mut();
    driver.flagged = animated;
    driver.output.note_changed(reflagged);
    self.refresh_animation_activity();
    relayout
  }

  fn drop_cancelled_animations(&mut self) -> Vec<NodeId> {
    let handle = self.animations().context_handle();
    let mut held = std::mem::take(&mut self.animations_mut().held);
    let mut output = std::mem::take(&mut self.animations_mut().output);
    let mut changed = Noted::default();
    let mut cancelled = Vec::new();
    {
      let mut sets = handle.sets.write();
      if !held.is_empty() {
        changed = self.restore_held_animations(&mut held, &mut sets);
      }
      for (key, set) in &mut *sets {
        let Some(id) = self.arenas().id_at_arena_key(key.node.0) else {
          continue;
        };
        output.observe(id, key, set);
        if has_cancelled(set) {
          cancelled.push(id);
          set.clear_canceled_animations();
        }
      }
    }
    let driver = self.animations_mut();
    driver.held = held;
    driver.output = output;
    driver.output.note_changed(changed);
    driver.output.note_changed(cancelled.iter().copied());
    cancelled
  }

  fn animates(&self, node: &Node, set: &ElementAnimationSet) -> u8 {
    let timelines = &self.animations().timelines;
    let animations = set
      .animations
      .iter()
      .filter(|animation| {
        animation_has_side_effects(animation, || {
          timelines.is_current(node.id(), &animation.name)
        })
      })
      .flat_map(Animation::animating_properties)
      .fold(0, |bits, (_, property)| bits | composite_bit(property));
    set
      .transitions
      .iter()
      .filter(|transition| transition_has_side_effects(transition))
      .fold(animations, |bits, transition| {
        bits | composite_bit(transition.property_animation.property_id())
      })
  }

  fn recascade_animations_of(&mut self, elements: &[NodeId]) -> bool {
    let root = self.hint_animated_elements(elements);
    let tick = self.recascade_animated_elements(root);
    tick.relayout
  }

  fn restore_held_animations(
    &self,
    held: &mut Vec<(NodeId, Animation)>,
    sets: &mut stylo::FxHashMap<AnimationSetKey, ElementAnimationSet>,
  ) -> Noted {
    held.retain(|(id, animation)| {
      if self.arenas().get(*id).is_none() {
        return false;
      }
      let key = AnimationSetKey::new_for_non_pseudo(OpaqueNode(id.arena_key()));
      sets.get(&key).is_none_or(|set| {
        !set
          .animations
          .iter()
          .any(|live| live.name == animation.name && live.state == AnimationState::Canceled)
      })
    });
    let mut restored = Noted::default();
    for (id, animation) in held.iter() {
      let key = AnimationSetKey::new_for_non_pseudo(OpaqueNode(id.arena_key()));
      let set = sets.entry(key).or_default();
      if !set
        .animations
        .iter()
        .any(|live| live.name == animation.name)
      {
        set.animations.push(animation.clone());
        restored.push(*id);
      }
    }
    restored
  }

  fn step_animation_states(&mut self, now: f64, shift: f64, pass: Pass) -> Stepped {
    let handle = self.animations().context_handle();
    let mut anchored = std::mem::take(&mut self.animations_mut().anchored);
    let mut pending = std::mem::take(&mut self.animations_mut().anchored_spare);
    pending.clear();
    let mut was_frozen = std::mem::take(&mut self.animations_mut().carried);
    let mut frozen = std::mem::take(&mut self.animations_mut().carried_spare);
    frozen.clear();
    let mut output = std::mem::take(&mut self.animations_mut().output);
    let document: &Self = self;
    let arenas = document.arenas();
    let mut stepped = Stepped::default();
    let mut held = Vec::new();

    let mut sets = handle.sets.write();
    sets.retain(|key, set| {
      let Some(id) = arenas.id_at_arena_key(key.node.0) else {
        return false;
      };
      let skipped = document.in_skipped_subtree(id);
      let mut step = Step {
        now,
        shift,
        skipped,
        carry: skipped || was_frozen.contains(&id),
        pass,
        changed: false,
        stepped: &mut stepped,
        anchored: &anchored,
        pending: &mut pending,
      };
      if skipped {
        frozen.insert(id);
      }
      let iterated = step.animations(id, key, &mut set.animations, &mut held);
      step.transitions(key, &mut set.transitions);
      let restated = step.changed;
      let moved = iterated || restated;
      output.note_step(id, iterated || skipped, || {
        restated || (skipped && !was_frozen.contains(&id))
      });
      output.observe(id, key, set);
      set.clear_canceled_animations();
      if set.is_empty() {
        return false;
      }
      let ticks = pass == Pass::Tick && set.needs_animation_ticks();
      if !skipped && (ticks || moved) {
        stepped.hinted.push(id);
      }
      true
    });
    drop(sets);
    anchored.clear();
    was_frozen.clear();
    let driver = self.animations_mut();
    driver.anchored = pending;
    driver.anchored_spare = anchored;
    driver.carried = frozen;
    driver.carried_spare = was_frozen;
    driver.held.append(&mut held);
    driver.output = output;
    stepped
  }

  pub(super) fn hint_animated_elements(&mut self, hinted: &[NodeId]) -> NodeId {
    for &id in hinted {
      let Some(node) = self.arenas_mut().get_mut(id) else {
        continue;
      };
      let Some(wrapper) = node.stylo_data_mut() else {
        continue;
      };
      wrapper
        .borrow_mut()
        .hint
        .insert(RestyleHint::RESTYLE_CSS_ANIMATIONS | RestyleHint::RESTYLE_CSS_TRANSITIONS);
    }

    let mut marked = std::mem::take(&mut self.animations_mut().marked);
    marked.clear();
    for &id in hinted {
      let mut current = self.get(id).and_then(Node::flat_parent_id);
      while let Some(parent) = current {
        let Some(node) = self.get(parent) else { break };
        if node.has_animation_dirty_descendants() {
          break;
        }
        node.set_animation_dirty_descendants_bit(true);
        marked.push(parent);
        current = node.flat_parent_id();
      }
    }
    self.animations_mut().marked = marked;
    self.document_element().id()
  }

  pub(super) fn recascade_animated_elements(&mut self, root: NodeId) -> AnimationTick {
    let phase = self.begin_flush_phase();
    let snapshots = SnapshotMap::new();
    let traversed = {
      let root_ref = self
        .get(root)
        .expect("the document element is never removed");
      let guards = self.style_engine().rule_guards();
      let shared = self.style_context(&guards, &snapshots, TraversalFlags::AnimationOnly);
      let traversal = RecalcStyle::new(shared, self.arenas().container_units_flag());
      let token = <RecalcStyle<'_> as stylo::traversal::DomTraversal<&Node>>::pre_traverse(
        root_ref,
        traversal.shared(),
      );
      if token.should_traverse() {
        let _thread_state = LayoutThreadStateGuard::enter();
        Some(Node::id(driver::traverse_dom(&traversal, token, None)))
      } else {
        None
      }
    };
    drop(phase);

    let tick = traversed.map_or_else(AnimationTick::default, |traversed| {
      self.harvest_animation_damage(traversed)
    });
    self.clear_animation_marks();
    self.style_engine().stylist().rule_tree().maybe_gc();
    tick
  }

  fn clear_animation_marks(&mut self) {
    let marked = std::mem::take(&mut self.animations_mut().marked);
    for &id in &marked {
      if let Some(node) = self.get(id) {
        node.set_animation_dirty_descendants_bit(false);
      }
    }
    self.animations_mut().marked = marked;
  }

  fn redefine_timelines(&mut self, id: NodeId) {
    let style = self.get(id).and_then(Node::computed_style);
    self
      .animations_mut()
      .timelines
      .restyled(id, style.as_deref());
  }

  fn harvest_animation_damage(&mut self, root: NodeId) -> AnimationTick {
    let mut tick = AnimationTick::default();
    let mut containing_blocks = Vec::new();
    let mut anchor_restyled = Vec::new();
    let mut styled_again = Vec::new();
    let mut stack = vec![root];
    while let Some(current) = stack.pop() {
      let (harvested, refresh) = {
        let (harvested, refresh, descend, anchor_restyle) = {
          let Some(node) = self.arenas_mut().get_mut(current) else {
            continue;
          };
          let Some(stylo) = node.harvest_stylo_damage(ElementData::clear_restyle_flags_and_damage)
          else {
            continue;
          };
          let refresh = node.refresh_layout_style();
          let anchor_restyle = refresh.changed.then(|| {
            node
              .layout_computed_style()
              .is_some_and(crate::layout::anchors::declares_anchor_state)
          });
          if stylo.styled_again {
            styled_again.push((current, refresh));
          }
          let harvested = StyleDamage::from_style_change(
            stylo.damage,
            refresh.paragraph_limits_changed,
            refresh.paint_only,
          );
          let dirty = node.styling.animation_dirty_descendants.get_mut();
          (
            harvested,
            refresh,
            std::mem::replace(dirty, false) || refresh.changed,
            anchor_restyle,
          )
        };
        if let Some(declares) = anchor_restyle
          && (declares || self.arenas().anchors().knows(current))
        {
          anchor_restyled.push(current);
        }
        if descend {
          let node = self
            .arenas()
            .get(current)
            .expect("the node was live one statement ago");
          let arenas = self.arenas();
          stack.extend(
            node
              .flat_children()
              .iter()
              .map(|&slot| arenas.at(slot).id()),
          );
        }
        (harvested, refresh)
      };
      self.note_harvested_refresh(current, refresh, harvested);
      let Some(damage) = harvested else {
        continue;
      };
      tick.restyled += 1;
      if refresh.containing_block_changed {
        containing_blocks.push(current);
      }
      if damage.needs_relayout() {
        tick.relayout = true;
        self.invalidate_layout(current);
      }
    }
    for (id, refresh) in styled_again {
      self.redefine_timelines(id);
      self.note_animation_cascade(id, refresh, true);
    }
    for id in containing_blocks {
      tick.relayout |= self.invalidate_containing_block(id);
    }
    tick.relayout |= self.refresh_anchor_state(&anchor_restyled, &FxHashSet::default());
    let backdrops = self.restyle_backdrops();
    tick.restyled += backdrops.restyled;
    tick.relayout |= backdrops.relayout;
    tick.relayout |= self.rebuild_anonymous_boxes();
    tick
  }
}

#[cfg(test)]
mod tests {
  use stylo::dom::OpaqueNode;
  use stylo::servo::animation::{AnimationSetKey, AnimationState};

  use crate::style::engine::StylesheetOrigin;
  use crate::test_common::Doc;
  use crate::tree::document::tests::device;
  use crate::tree::document::{Document, NodeId};

  const SIDE_EFFECTS: &str = "
        page { display: flex; width: 800px; height: 600px; }
        .card { width: 100px; height: 100px; }
        @keyframes slide { from { transform: translateX(0px); }
                           to { transform: translateX(100px); } }
        @keyframes fade { from { opacity: 1; } to { opacity: 0; } }
        @keyframes recolor { from { background-color: red; }
                             to { background-color: blue; } }";

  fn animated_card(inline: &str) -> (Doc, NodeId) {
    let mut doc = Doc::with_css(SIDE_EFFECTS);
    let root = doc.root;
    let card = doc.el(root, "view.card");
    doc.set_inline(card, inline);
    doc.flush();
    (doc, card)
  }

  fn animates(doc: &Doc, id: NodeId) -> (bool, bool) {
    let node = doc.dom.get(id).expect("the card is live");
    (node.animates_opacity(), node.animates_transform())
  }

  #[test]
  fn the_animates_bits_follow_current_and_in_effect_animations() {
    for (inline, at, expected) in [
      ("animation: slide 1s linear 1s", 0.5, (false, true)),
      ("animation: fade 1s linear", 0.5, (true, false)),
      ("animation: recolor 1s linear", 0.5, (false, false)),
      (
        "animation: slide 1s linear, fade 1s linear",
        0.5,
        (true, true),
      ),
      ("animation: slide 1s linear paused", 0.5, (false, true)),
      ("animation: slide 1s linear", 1.5, (false, false)),
      ("animation: slide 1s linear forwards", 1.5, (false, true)),
      ("animation: fade 1s linear both", 1.5, (true, false)),
      ("animation: slide 1s linear backwards", 1.5, (false, false)),
    ] {
      let (mut doc, card) = animated_card(inline);
      doc.dom.advance_animations(0.0);
      doc.dom.advance_animations(at);
      doc.flush();
      assert_eq!(animates(&doc, card), expected, "{inline} at {at}s");
    }
  }

  #[test]
  fn cancellation_and_transitions_move_the_animates_bits() {
    let (mut doc, card) = animated_card("animation: slide 10s linear");
    doc.dom.advance_animations(0.0);
    assert_eq!(animates(&doc, card), (false, true));
    doc.set_inline(card, "animation: none");
    doc.flush();
    assert_eq!(animates(&doc, card), (false, false), "canceled");

    let (mut doc, card) = animated_card("opacity: 1; transition: opacity 1s linear");
    doc.set_inline(card, "opacity: 0; transition: opacity 1s linear");
    doc.flush();
    assert_eq!(animates(&doc, card), (true, false), "pending");
    doc.dom.advance_animations(0.0);
    doc.dom.advance_animations(0.5);
    assert_eq!(animates(&doc, card), (true, false), "running");
    doc.dom.advance_animations(1.5);
    doc.flush();
    assert_eq!(animates(&doc, card), (false, false), "finished");
  }

  #[test]
  fn unlinking_clears_the_animates_bits() {
    let (mut doc, card) = animated_card("animation: fade 10s linear");
    assert_eq!(animates(&doc, card), (true, false));
    doc.dom.remove_element(card);
    assert_eq!(animates(&doc, card), (false, false));
  }

  fn needs_layout(doc: &Doc) -> bool {
    let viewport = doc.dom.viewport_size();
    doc.dom.layout_needs_pass(
      crate::layout_engine::geometry::Size::new(viewport.width, viewport.height),
      doc.dom.device().device_pixel_ratio().get(),
    )
  }

  #[test]
  fn a_transform_bit_flip_relayouts_once_not_per_frame() {
    let mut doc = Doc::with_css(&format!(
      "{SIDE_EFFECTS}
             .card {{ transform: translateX(0px); }}
             .slide {{ animation: slide 1s linear 0.5s; }}
             .fixed {{ position: fixed; left: 0; top: 0; width: 10px; height: 10px; }}"
    ));
    let root = doc.root;
    let card = doc.el(root, "view.card");
    let fixed = doc.el(card, "view.fixed");
    doc.flush();
    assert!(!needs_layout(&doc));
    assert_eq!(doc.dom.layout_cache_is_empty(fixed), Some(false));

    doc.add_class(card, "slide");
    doc.dom.flush_styles_with_damage_sink(&mut |_, _| {});
    assert_eq!(
      doc.dom.layout_cache_is_empty(fixed),
      Some(true),
      "the start invalidates the fixed child"
    );
    doc.flush();
    for now in [0.0, 0.25, 0.75, 1.0, 1.25] {
      let tick = doc.dom.advance_animations(now);
      assert!(
        !tick.relayout && !needs_layout(&doc),
        "no relayout at {now}s"
      );
      doc.flush();
    }
    let tick = doc.dom.advance_animations(2.0);
    assert!(tick.relayout && needs_layout(&doc), "the end relayouts");
    assert_eq!(doc.dom.layout_cache_is_empty(fixed), Some(true));
    doc.flush();
    assert_eq!(animates(&doc, card), (false, false));
  }

  #[test]
  fn a_transform_bit_flip_without_positioned_descendants_relayouts_nothing() {
    let css = format!(
      "{SIDE_EFFECTS}
             .card {{ transform: translateX(0px); }}
             .eased {{ transition: transform 1s linear; }}
             .moved {{ transform: translateX(50px); }}
             .flow {{ width: 10px; height: 10px; }}"
    );
    let mut doc = Doc::with_css(&css);
    let root = doc.root;
    let card = doc.el(root, "view.card.eased");
    doc.el(card, "view.flow");
    doc.flush();
    doc.add_class(card, "moved");
    doc.dom.flush_styles_with_damage_sink(&mut |_, _| {});
    assert_eq!(animates(&doc, card), (false, true), "the transition runs");
    assert!(!needs_layout(&doc), "its start relayouts nothing");
    doc.flush();
    doc.dom.advance_animations(0.0);
    let tick = doc.dom.advance_animations(1.5);
    assert_eq!(animates(&doc, card), (false, false), "the transition ended");
    assert!(
      !tick.relayout && !needs_layout(&doc),
      "the transition's end relayouts nothing"
    );

    let mut doc = Doc::with_css(&css);
    let root = doc.root;
    let card = doc.el(root, "view.card");
    doc.el(card, "view.flow");
    doc.set_inline(card, "animation: slide 1s linear");
    doc.flush();
    doc.dom.advance_animations(0.0);
    let tick = doc.dom.advance_animations(1.5);
    assert_eq!(animates(&doc, card), (false, false), "the animation ended");
    assert!(
      !tick.relayout && !needs_layout(&doc),
      "the animation's end relayouts nothing"
    );
  }

  #[test]
  fn a_transition_the_cancel_recascade_starts_sets_the_bits_at_once() {
    for (base, animation, expected) in [
      (
        "opacity: 0.5; transition: opacity 1s linear",
        "animation: pulse 10s linear",
        (true, false),
      ),
      (
        "transform: translateX(100px); transition: transform 1s linear",
        "animation: rest 10s linear",
        (false, true),
      ),
    ] {
      let mut doc = Doc::with_css(&format!(
        "{SIDE_EFFECTS}
                 @keyframes pulse {{ from {{ opacity: 1; }} to {{ opacity: 0.2; }} }}
                 @keyframes rest {{ from {{ transform: none; }}
                                    to {{ transform: translateX(10px); }} }}"
      ));
      let root = doc.root;
      let card = doc.el(root, "view.card");
      doc.set_inline(card, &format!("{base}; {animation}"));
      doc.flush();
      doc.set_inline(card, base);
      doc.flush();
      assert_eq!(animates(&doc, card), expected, "{animation} cancelled");
      assert!(
        doc.dom.has_active_animations(),
        "{animation}: the transition ticks"
      );
    }
  }

  fn transform_of(doc: &Doc, id: NodeId) -> String {
    format!("{:?}", doc.style(id).get_box().transform)
  }

  fn first_animation(doc: &Doc, id: NodeId) -> (AnimationState, f64) {
    let handle = doc.dom.animations().context_handle();
    let sets = handle.sets.read();
    let key = AnimationSetKey::new_for_non_pseudo(OpaqueNode(id.arena_key()));
    let animation = &sets.get(&key).expect("the card animates").animations[0];
    (animation.state.clone(), animation.started_at)
  }

  #[test]
  #[expect(clippy::float_cmp, reason = "the expected values are exact")]
  fn a_clock_sync_steps_states_without_a_recascade() {
    let (mut doc, card) = animated_card("animation: slide 1s linear 3");
    doc.dom.advance_animations(0.0);
    doc.dom.layout_with_relevance();
    let committed = transform_of(&doc, card);
    for now in [0.5, 1.25] {
      doc.dom.sync_animation_clock(now);
      assert_eq!(doc.dom.animations().now(), now, "the clock moved");
      assert_eq!(
        transform_of(&doc, card),
        committed,
        "no re-cascade at {now}s"
      );
    }
    assert_eq!(first_animation(&doc, card).0, AnimationState::Running);
    doc.dom.sync_animation_clock(1.0);
    assert_eq!(
      doc.dom.animations().now(),
      1.25,
      "the clock never goes back"
    );

    let tick = doc.dom.advance_animations(1.25);
    assert!(
      tick.restyled > 0,
      "the tick re-cascades what the sync moved"
    );
    assert_ne!(transform_of(&doc, card), committed);
  }

  #[test]
  #[expect(clippy::float_cmp, reason = "the expected values are exact")]
  fn an_idle_tick_behind_a_sync_keeps_the_clock() {
    let (mut doc, _) = animated_card("");
    doc.dom.sync_animation_clock(1.012);
    doc.dom.advance_animations(1.0);
    assert_eq!(doc.dom.animations().now(), 1.012);
  }

  #[test]
  fn a_clock_sync_that_ends_an_animation_recascades_it() {
    let (mut doc, card) = animated_card("animation: slide 1s linear");
    doc.dom.advance_animations(0.0);
    doc.dom.advance_animations(0.5);
    doc.dom.layout_with_relevance();
    let running = transform_of(&doc, card);
    doc.dom.sync_animation_clock(1.5);
    assert_eq!(animates(&doc, card), (false, false), "the bit flipped");
    assert_ne!(transform_of(&doc, card), running, "the end re-cascaded");
    assert!(!doc.dom.has_active_animations());
  }

  #[test]
  fn a_clock_sync_leaves_a_fresh_start_to_the_next_tick() {
    let (mut doc, card) = animated_card("");
    doc.dom.advance_animations(0.0);
    doc.dom.sync_animation_clock(0.2);
    doc.set_inline(card, "animation: slide 1s linear");
    doc.flush();
    assert_eq!(first_animation(&doc, card), (AnimationState::Pending, 0.2));
    doc.dom.sync_animation_clock(0.5);
    assert_eq!(
      first_animation(&doc, card),
      (AnimationState::Pending, 0.5),
      "carried to the clock, not started"
    );
    doc.dom.advance_animations(0.75);
    assert_eq!(
      first_animation(&doc, card),
      (AnimationState::Running, 0.75),
      "anchored at the tick"
    );
  }

  #[test]
  fn an_animation_ending_without_a_restyle_still_ends() {
    let mut document: Document = Document::new(device(), "page");
    document.add_stylesheet(
      "page { width: 100px; height: 100px; animation: hold 0.1s linear; }
             @keyframes hold { from { opacity: 1; } to { opacity: 1; } }",
      StylesheetOrigin::Author,
    );
    document.layout_with_relevance();
    assert!(
      document.has_active_animations(),
      "the animation armed at the flush"
    );

    document.advance_animations(0.0);
    let tick = document.advance_animations(10.0);
    assert!(!tick.needs_next_frame, "the animation is over");
    assert!(!document.has_active_animations());
  }
}
