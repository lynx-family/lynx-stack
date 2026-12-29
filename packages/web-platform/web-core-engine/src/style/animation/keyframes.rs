// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The style flush after a change of the document's rules gives the animations
//! that go on the keyframes of their `@keyframes` rule as it is now
//! (css-animations-2 §2 and §3.2).
//!
//! Stylo has a traversal flag for this, `ForCSSRuleChanges`. It is not used,
//! because with it stylo submits every animation in the style of every
//! restyled element again, and that is wrong here in four ways:
//!
//! - an animation that ended and does not fill is no longer in its element's set, so it starts
//!   again;
//! - the style the keyframes are computed against has the running animation's value in it, so a
//!   keyframe that leaves a property out takes the value of the moment;
//! - only the first animation of an `animation` list that is in the set is updated;
//! - an infinite animation loses its count of iterations, which gives an iteration event and
//!   another start time.
//!
//! So the flush runs without the flag, and what the animations of an element
//! would be if they started now is computed after it, by stylo
//! (`maybe_start_animations`), into a set of its own and against the style
//! without animations and transitions. An animation of the document takes the
//! keyframes of the one of its name when they differ from its own; stylo
//! decides which of its state it keeps (`Animation::update_from_other`), and
//! the count of an infinite one is put back. The others are not touched.
//!
//! The comparison is of the computed keyframes, so a keyframe that leaves a
//! property out follows the element's own value here too. An animation whose
//! rule is gone finds no counterpart and goes on with what it has. One that
//! has a counterpart only now, or is over, is not started: the document does
//! not record which of the two it is. An animation of a pseudo-element is left
//! as it is, since the document draws none. A sheet mounted to a shadow tree is
//! not taken as a change of the rules: the built-in elements mount theirs when
//! the element is constructed, and it has no running animation then.

use stylo::context::{CascadeInputs, StyleContext, ThreadLocalStyleContext};
use stylo::dom::{OpaqueNode, TNode};
use stylo::properties::animated_properties::AnimationValue;
use stylo::selector_parser::SnapshotMap;
use stylo::servo::animation::{
  Animation, AnimationSetKey, AnimationState, ElementAnimationSet, KeyframeDataForProperty,
  KeyframesIterationState, maybe_start_animations,
};
use stylo::style_resolver::{PseudoElementResolution, StyleResolverForElement};
use stylo::stylist::RuleInclusion;
use stylo::traversal_flags::TraversalFlags;
use stylo::values::computed::TimingFunction;

use crate::style::flush::LayoutThreadStateGuard;
use crate::tree::document::{Document, NodeId};
use crate::tree::node::Node;

type KeyframeData<'a> = (f64, &'a TimingFunction, &'a AnimationValue);

const fn data(keyframe: KeyframeDataForProperty<'_>) -> KeyframeData<'_> {
  (
    keyframe.start_percentage,
    keyframe.timing_function,
    keyframe.value,
  )
}

fn segments(animation: &Animation) -> impl Iterator<Item = (usize, [KeyframeData<'_>; 2])> {
  animation.animating_properties().flat_map(|(index, _)| {
    animation
      .keyframe_segments(index)
      .map(move |segment| (index, [data(segment.from), data(segment.to)]))
  })
}

fn with_keyframes_of(animation: &Animation, started: &Animation, now: f64) -> Option<Animation> {
  let mut updated = animation.clone();
  updated.update_from_other(started, now);
  if segments(&updated).eq(segments(animation)) {
    return None;
  }
  if updated.delay.to_bits() == animation.delay.to_bits()
    && matches!(
      updated.iteration_state,
      KeyframesIterationState::Infinite(_)
    )
    && matches!(
      animation.iteration_state,
      KeyframesIterationState::Infinite(_)
    )
  {
    updated.iteration_state = animation.iteration_state.clone();
  }
  Some(updated)
}

impl Document {
  pub(in crate::style) fn update_changed_keyframes(&mut self) {
    let handle = self.animations().context_handle();
    let animated: Vec<NodeId> = handle
      .sets
      .read()
      .iter()
      .filter(|(key, set)| key.pseudo_element.is_none() && set.has_active_animation())
      .filter_map(|(key, _)| self.arenas().id_at_arena_key(key.node.0))
      .collect();
    if animated.is_empty() {
      return;
    }
    let started = self.animations_as_if_started(&animated);
    let now = self.animations().now();
    let mut changed = Vec::new();
    {
      let mut sets = handle.sets.write();
      let held = &mut self.animations_mut().held;
      for (id, started) in started {
        let key = AnimationSetKey::new_for_non_pseudo(OpaqueNode(id.arena_key()));
        let set = sets.get_mut(&key).expect("the set was read above");
        for animation in &mut set.animations {
          if animation.state == AnimationState::Canceled {
            continue;
          }
          let Some(updated) = started
            .animations
            .iter()
            .find(|started| started.name == animation.name)
            .and_then(|started| with_keyframes_of(animation, started, now))
          else {
            continue;
          };
          for (_, held) in held
            .iter_mut()
            .filter(|(node, held)| *node == id && held.name == updated.name)
          {
            held.clone_from(&updated);
          }
          *animation = updated;
          if changed.last() != Some(&id) {
            changed.push(id);
          }
        }
      }
    }
    if !changed.is_empty() {
      self.recascade_animations_of(&changed);
    }
  }

  fn animations_as_if_started(&self, animated: &[NodeId]) -> Vec<(NodeId, ElementAnimationSet)> {
    let _phase = self.begin_flush_phase();
    let _thread_state = LayoutThreadStateGuard::enter();
    let guards = self.style_engine().rule_guards();
    let snapshots = SnapshotMap::new();
    let shared = self.style_context(&guards, &snapshots, TraversalFlags::empty());
    let mut thread_local = ThreadLocalStyleContext::new();
    animated
      .iter()
      .filter_map(|&id| {
        let element: &Node = self.get(id)?;
        let style = element.live_computed_style()?;
        thread_local.current_dom_depth = element.depth();
        let mut context = StyleContext {
          shared: &shared,
          thread_local: &mut thread_local,
        };
        let mut resolver = StyleResolverForElement::new(
          element,
          &mut context,
          RuleInclusion::All,
          PseudoElementResolution::IfApplicable,
        );
        let rule_tree = shared.stylist.rule_tree();
        let rules = rule_tree
          .remove_animation_rules(&rule_tree.remove_transition_rule_if_applicable(style.rules()));
        let base = if rules == *style.rules() {
          style
        } else {
          let inputs = CascadeInputs {
            rules: Some(rules),
            ..CascadeInputs::new_from_style(&style)
          };
          resolver
            .cascade_style_and_visited_with_default_parents(inputs)
            .0
        };
        let mut started = ElementAnimationSet::default();
        maybe_start_animations(element, &shared, &base, &mut started, &mut resolver);
        Some((id, started))
      })
      .collect()
  }
}
