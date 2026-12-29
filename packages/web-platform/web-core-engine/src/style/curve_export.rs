// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Exports one element's animation state as data a host runs itself, and
//! from which the visual order bounds where the element can move.
//!
//! The export is the element's whole stylo set, all or nothing.
//!
//! It is exact whenever, per exported property, either nothing contributed at
//! the instant of the export and offsets (the value then is the base value),
//! or every instant and offset inside its domain keeps a contribution. On the
//! document timeline that holds by construction, since the document takes the
//! element back at `expires_at`. A scroll timeline has no such instant, since
//! its offsets move both ways, so a property contributed at the export must
//! keep a contributor over the whole scroll range; the specification's
//! examples use `both` fill for that reason.
//!
//! A transition is exportable because a restyle that retargets one reads its
//! progress at the clock [`Document::sync_animation_clock`] has set.
//!
//! The export refuses, and the element keeps animating through ticks,
//! whenever a host could not reproduce the cascade over the domain: author
//! `!important` on a property only animations drive, a pending start the
//! driver has not anchored yet, an element that was frozen at the last tick
//! (its next tick moves its start times), or a scroll range with a gap in
//! contribution.
//!
//! An element that animates another property than `opacity` and `transform`
//! is refused too where the whole element is asked for
//! ([`OtherProperties::Refused`], the visual order's reading). A host's own
//! animation engine takes `opacity` and `transform` apart from the rest
//! (`composite_animations`), so for it the other properties, and the effects
//! with no track of these two, are left out ([`OtherProperties::LeftOut`]).

use stylo::dom::OpaqueNode;
use stylo::properties::{LonghandId, PropertyDeclarationId};
use stylo::servo::animation::{Animation, AnimationSetKey, AnimationState, Transition};

use crate::style::animation::{AnimationDriver, animation_has_side_effects};
use crate::style::timeline::Binding;
use crate::tree::document::{Document, NodeId};
use crate::tree::node::Node;
use crate::visual::curves::{CompositeCurve, Timeline};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum OtherProperties {
  Refused,
  LeftOut,
}

impl OtherProperties {
  pub(crate) const fn left_out(self) -> bool {
    match self {
      Self::Refused => false,
      Self::LeftOut => true,
    }
  }
}

pub(crate) struct ExportedComposite {
  pub(crate) curve: CompositeCurve,
  pub(crate) opacity: bool,
  pub(crate) transform: bool,
}

impl Document {
  pub(crate) fn composite_export(
    &self,
    node: &Node,
    others: OtherProperties,
  ) -> Option<ExportedComposite> {
    if !node.may_have_animations() {
      return None;
    }
    let style = self.paint_style(node.id())?;
    let driver = self.animations();
    let handle = driver.context_handle();
    let sets = handle.sets.read();
    let key = AnimationSetKey::new_for_non_pseudo(OpaqueNode(node.id().arena_key()));
    let set = sets.get(&key);
    let live =
      |state: &AnimationState| matches!(state, AnimationState::Pending | AnimationState::Running);
    let now = driver.now();
    if driver.carries(node.id())
      && set.is_some_and(|set| {
        set
          .animations
          .iter()
          .any(|animation| live(&animation.state))
          || set
            .transitions
            .iter()
            .any(|transition| live(&transition.state))
      })
    {
      return None;
    }

    let Animations {
      entries: animations,
      animated: [mut opacity, mut transform],
      committed,
      mut steady,
    } = match set {
      Some(set) => exported_animations(driver, &key, node.id(), &set.animations, now, others)?,
      None => Animations::default(),
    };
    let transitions = match set {
      Some(set) => exported_transitions(driver, &key, &set.transitions, others)?,
      None => Vec::new(),
    };
    let transitioned = |longhand: LonghandId| {
      transitions.iter().any(|transition| {
        transition.property_animation.property_id() == PropertyDeclarationId::Longhand(longhand)
      })
    };
    let (animated_opacity, animated_transform) = (opacity, transform);
    opacity |= transitioned(LonghandId::Opacity);
    transform |= transitioned(LonghandId::Transform);
    if !opacity && !transform {
      return None;
    }
    steady[0] |= transitioned(LonghandId::Opacity);
    steady[1] |= transitioned(LonghandId::Transform);
    if committed
      .into_iter()
      .zip(steady)
      .any(|(committed, steady)| committed && !steady)
    {
      return None;
    }

    let guards = self.style_engine().rule_guards();
    let (overriding, _) = style
      .rules()
      .get_properties_overriding_animations(&guards.guards());
    let held = |animated: bool, longhand: LonghandId| {
      animated && overriding.contains(longhand) && !transitioned(longhand)
    };
    if held(animated_opacity, LonghandId::Opacity)
      || held(animated_transform, LonghandId::Transform)
    {
      return None;
    }

    let expires_at = animations
      .iter()
      .filter_map(|(animation, _)| animation.expires_at())
      .chain(transitions.iter().map(transition_end))
      .reduce(f64::min);
    Some(ExportedComposite {
      curve: CompositeCurve {
        animations: animations.into_boxed_slice(),
        transitions: transitions.into_boxed_slice(),
        committed_at: now,
        expires_at,
      },
      opacity,
      transform,
    })
  }
}

#[derive(Default)]
struct Animations {
  entries: Vec<(Animation, Timeline)>,
  animated: [bool; 2],
  committed: [bool; 2],
  steady: [bool; 2],
}

fn exported_animations(
  driver: &AnimationDriver,
  key: &AnimationSetKey,
  id: NodeId,
  animations: &[Animation],
  now: f64,
  others: OtherProperties,
) -> Option<Animations> {
  let mut exported = Animations {
    entries: Vec::with_capacity(animations.len()),
    animated: [false; 2],
    committed: [false; 2],
    steady: [false; 2],
  };
  for animation in animations {
    let progress_driven = animation.is_progress_driven();
    if animation.state == AnimationState::Canceled {
      continue;
    }
    let mut properties = [false; 2];
    for (_, property) in animation.animating_properties() {
      match property {
        PropertyDeclarationId::Longhand(LonghandId::Opacity) => properties[0] = true,
        PropertyDeclarationId::Longhand(LonghandId::Transform) => properties[1] = true,
        _ if others.left_out() => {}
        _ => return None,
      }
    }
    if others.left_out() && properties == [false; 2] {
      continue;
    }
    if animation.state == AnimationState::Pending
      && !progress_driven
      && !driver.keyframes_anchored(key, &animation.name)
    {
      return None;
    }
    let current = animation_has_side_effects(animation, || {
      driver.timelines.is_current(id, &animation.name)
    });
    let mut animation = animation.clone();
    if animation.state == AnimationState::Pending {
      animation.state = AnimationState::Running;
    }
    let timeline = match driver.timelines.binding_of(id, &animation.name) {
      Some(&Binding::Active { timing, .. })
        if progress_driven && animation.state == AnimationState::Running =>
      {
        Timeline::Progress(timing)
      }
      _ => Timeline::Clock,
    };
    let contributes = animation.progress_at(now).is_some();
    let keeps = match &timeline {
      Timeline::Progress(timing) => timing.contributes_throughout(),
      Timeline::Clock => contributes,
    };
    for (property, animates) in properties.into_iter().enumerate() {
      exported.animated[property] |= animates && current;
      exported.committed[property] |= animates && contributes;
      exported.steady[property] |= animates && keeps;
    }
    exported.entries.push((animation, timeline));
  }
  Some(exported)
}

fn exported_transitions(
  driver: &AnimationDriver,
  key: &AnimationSetKey,
  transitions: &[Transition],
  others: OtherProperties,
) -> Option<Vec<Transition>> {
  let mut exported = Vec::new();
  for transition in transitions {
    let pending = match transition.state {
      AnimationState::Pending => true,
      AnimationState::Running => false,
      _ => continue,
    };
    let property = transition.property_animation.property_id();
    if !is_composite(property) {
      if others.left_out() {
        continue;
      }
      return None;
    }
    if pending && !driver.transition_anchored(key, property) {
      return None;
    }
    exported.push(transition.clone());
  }
  Some(exported)
}

pub(crate) const fn is_composite(property: PropertyDeclarationId<'_>) -> bool {
  matches!(
    property,
    PropertyDeclarationId::Longhand(LonghandId::Opacity | LonghandId::Transform)
  )
}

pub(crate) fn transition_end(transition: &Transition) -> f64 {
  transition.start_time + transition.property_animation.duration
}
