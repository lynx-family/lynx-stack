// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! One element's exported animations as data, for a host that hands them to
//! another animation engine (a browser's Web Animations) in place of sampling
//! a curve.
//!
//! There is one decision, [`Document::composite_export`]'s, and a description
//! is read from that export. A description leaves out the properties other
//! than `opacity` and `transform`, since the host gets them from the
//! document's ticks. An element in skipped contents has none.
//!
//! The effects are in cascade order, the CSS animations, then the
//! transitions; for a property, the last effect in effect wins. All of them replace: stylo
//! composites `animation-composition` onto the base value when it computes the keyframes, and fills
//! in absent first and last keyframes, so nothing refers to an underlying value. There
//! is no playback rate; it is always 1. An effect that contributes nothing
//! and never will again is left out.
//!
//! Times are seconds. A running effect's local time is the document clock
//! minus `start_time`, a held one's never moves. Stylo moves a CSS
//! animation's start with each iteration; the description undoes that, so it
//! stays the same while the animation just runs, up to f64 rounding, which
//! [`CompositeAnimations::continues`] ignores. A CSS animation's or a
//! transition's delay is inside its start time. A progress timeline's effect
//! keeps its declared duration (`None` for `auto`) and delay, which are
//! proportions of the range there.
//!
//! What the element's own `opacity` and `transform` must be while the
//! description is live: the values the flush that produced it computed
//! ([`Document::computed_style_text`] with `resolved` false). They need not
//! be the values without animations. Either nothing contributed at that
//! instant, and they are; or an effect contributes until `expires_at`, and
//! they are not seen. So at `expires_at` the host holds the last values until
//! the values of the flush after it arrive.
//!
//! Two limits. Stylo eases a reversed iteration by the upper keyframe's
//! timing function run forward; web-animations-1 runs the lower one's
//! backward, and the description carries the declared keyframes, so an
//! asymmetric easing differs between the two in reversed iterations. And an
//! offset lies outside `[0, 1]` where a range keyframe
//! (`entry 0%`) was placed there; web-animations-1's keyframe offsets cannot.

use stylo::properties::animated_properties::AnimationValue;
use stylo::properties::{LonghandId, PropertyDeclarationId};
use stylo::servo::animation::{Animation, AnimationState, KeyframesIterationState, Transition};
use stylo::values::computed::{AnimationDirection, AnimationFillMode};
use stylo_traits::ToCss;

use crate::style::curve_export::OtherProperties;
use crate::style::script_animation::{FillMode, PlaybackDirection};
use crate::tree::document::{Document, NodeId};
use crate::tree::node::Node;
use crate::visual::curves::Timeline;

const SAME_INSTANT: f64 = 1e-6;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CompositeEffectKind {
  Animation,
  Transition,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CompositeProperty {
  Opacity,
  Transform,
}

impl CompositeProperty {
  fn of(property: PropertyDeclarationId<'_>) -> Option<Self> {
    match property.as_longhand()? {
      LonghandId::Opacity => Some(Self::Opacity),
      LonghandId::Transform => Some(Self::Transform),
      _ => None,
    }
  }

  #[must_use]
  pub const fn name(self) -> &'static str {
    match self {
      Self::Opacity => "opacity",
      Self::Transform => "transform",
    }
  }
}

#[derive(Clone, Debug, PartialEq)]
pub struct CompositeKeyframe {
  pub offset: f64,
  pub easing: String,
  pub value: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CompositeTrack {
  pub property: CompositeProperty,
  pub keyframes: Vec<CompositeKeyframe>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CompositeTiming {
  pub duration: Option<f64>,
  pub delay: f64,
  pub iterations: f64,
  pub direction: PlaybackDirection,
  pub fill: FillMode,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProgressAxis {
  X,
  Y,
}

impl ProgressAxis {
  #[must_use]
  pub const fn name(self) -> &'static str {
    match self {
      Self::X => "x",
      Self::Y => "y",
    }
  }
}

#[derive(Clone, Debug, PartialEq)]
pub enum CompositeTimeline {
  Running {
    start_time: f64,
  },
  Held {
    local_time: f64,
  },
  Scroll {
    source: NodeId,
    axis: ProgressAxis,
    range: [String; 2],
  },
  View {
    source: NodeId,
    subject: NodeId,
    axis: ProgressAxis,
    inset: [f32; 2],
    range: [String; 2],
  },
}

#[derive(Clone, Debug, PartialEq)]
pub struct CompositeEffect {
  pub(crate) kind: CompositeEffectKind,
  pub timeline: CompositeTimeline,
  pub timing: CompositeTiming,
  pub tracks: Vec<CompositeTrack>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CompositeAnimations {
  pub opacity: bool,
  pub transform: bool,
  pub effects: Vec<CompositeEffect>,
  pub(crate) expires_at: Option<f64>,
}

impl CompositeAnimations {
  #[must_use]
  pub fn continues(&self, earlier: &Self) -> bool {
    let same_instant = |a: f64, b: f64| (a - b).abs() < SAME_INSTANT;
    self.opacity == earlier.opacity
      && self.transform == earlier.transform
      && match (self.expires_at, earlier.expires_at) {
        (Some(a), Some(b)) => same_instant(a, b),
        (a, b) => a == b,
      }
      && self.effects.len() == earlier.effects.len()
      && self.effects.iter().zip(&earlier.effects).all(|(a, b)| {
        a.kind == b.kind
          && a.timing == b.timing
          && a.tracks == b.tracks
          && match (&a.timeline, &b.timeline) {
            (
              CompositeTimeline::Running { start_time: a },
              CompositeTimeline::Running { start_time: b },
            ) => same_instant(*a, *b),
            (a, b) => a == b,
          }
      })
  }
}

impl Document {
  #[must_use]
  pub fn composite_animations(&self, id: NodeId) -> Option<CompositeAnimations> {
    let export = self.composite_export(self.get(id)?, OtherProperties::LeftOut)?;
    if self.in_skipped_subtree(id) {
      return None;
    }
    let curve = export.curve;
    let now = curve.committed_at;
    let animations = curve
      .animations
      .iter()
      .filter_map(|(animation, timeline)| self.described(id, animation, timeline, now));
    let effects = animations
      .chain(curve.transitions.iter().map(transition))
      .collect();
    Some(CompositeAnimations {
      opacity: export.opacity,
      transform: export.transform,
      effects,
      expires_at: curve.expires_at,
    })
  }

  #[must_use]
  pub fn is_animated(&self, id: NodeId) -> bool {
    self.get(id).is_some_and(Node::may_have_animations)
  }

  fn described(
    &self,
    id: NodeId,
    animation: &Animation,
    timeline: &Timeline,
    now: f64,
  ) -> Option<CompositeEffect> {
    let (timeline, timing) = if let Timeline::Progress(progress) = timeline {
      let (timeline, duration, delay) = self.described_timeline(id, animation)?;
      let timing = CompositeTiming {
        duration,
        delay,
        iterations: progress.iterations,
        direction: declared_direction(progress.direction),
        fill: fill_mode(progress.fill),
      };
      (timeline, timing)
    } else if animation.is_progress_driven() {
      held_progress(animation, now)?
    } else {
      on_the_clock(animation, now)?
    };
    Some(CompositeEffect {
      kind: CompositeEffectKind::Animation,
      timeline,
      timing,
      tracks: animation
        .animating_properties()
        .filter_map(|(index, property)| {
          Some(CompositeTrack {
            property: CompositeProperty::of(property)?,
            keyframes: keyframes(animation, index),
          })
        })
        .collect(),
    })
  }
}

fn on_the_clock(animation: &Animation, now: f64) -> Option<(CompositeTimeline, CompositeTiming)> {
  let duration = animation.duration;
  let (past, iterations) = match animation.iteration_state {
    KeyframesIterationState::Infinite(past) => (past, f64::INFINITY),
    KeyframesIterationState::Finite(past, iterations) => (past, iterations),
  };
  let start_time = past.mul_add(-duration, animation.started_at);
  let timeline = match animation.state {
    AnimationState::Paused(progress) => {
      animation.progress_at(now)?;
      let remaining = iterations - past;
      let end = if remaining > 1.0 {
        1.0 - SAME_INSTANT
      } else {
        remaining
      };
      CompositeTimeline::Held {
        local_time: (past + progress.min(end)) * duration,
      }
    }
    AnimationState::Finished => {
      animation.progress_at(now)?;
      CompositeTimeline::Running { start_time }
    }
    _ => CompositeTimeline::Running { start_time },
  };
  let forwards = animation.current_direction == AnimationDirection::Normal;
  let even = past % 2.0 == 0.0;
  let direction = match animation.direction {
    AnimationDirection::Normal | AnimationDirection::Reverse if forwards => {
      PlaybackDirection::Normal
    }
    AnimationDirection::Normal | AnimationDirection::Reverse => PlaybackDirection::Reverse,
    _ if even == forwards => PlaybackDirection::Alternate,
    _ => PlaybackDirection::AlternateReverse,
  };
  let timing = CompositeTiming {
    duration: Some(duration),
    delay: 0.0,
    iterations,
    direction,
    fill: fill_mode(animation.fill_mode),
  };
  Some((timeline, timing))
}

fn held_progress(animation: &Animation, now: f64) -> Option<(CompositeTimeline, CompositeTiming)> {
  let at = animation.progress_at(now)?;
  let timeline = CompositeTimeline::Held {
    local_time: at.progress(),
  };
  let timing = CompositeTiming {
    duration: Some(1.0),
    delay: 0.0,
    iterations: 1.0,
    direction: declared_direction(at.direction()),
    fill: FillMode::Both,
  };
  Some((timeline, timing))
}

fn transition(transition: &Transition) -> CompositeEffect {
  let animation = &transition.property_animation;
  CompositeEffect {
    kind: CompositeEffectKind::Transition,
    timeline: CompositeTimeline::Running {
      start_time: transition.start_time,
    },
    timing: CompositeTiming {
      duration: Some(animation.duration),
      delay: 0.0,
      iterations: 1.0,
      direction: PlaybackDirection::Normal,
      fill: FillMode::Both,
    },
    tracks: CompositeProperty::of(animation.property_id())
      .map(|property| CompositeTrack {
        property,
        keyframes: vec![
          described_keyframe(0.0, animation.timing_function(), animation.from()),
          described_keyframe(1.0, animation.timing_function(), animation.to()),
        ],
      })
      .into_iter()
      .collect(),
  }
}

fn keyframes(animation: &Animation, index: usize) -> Vec<CompositeKeyframe> {
  let mut keyframes = Vec::new();
  for segment in animation.keyframe_segments(index) {
    if keyframes.is_empty() {
      keyframes.push(segment.from);
    }
    keyframes.push(segment.to);
  }
  keyframes
    .into_iter()
    .map(|keyframe| {
      described_keyframe(
        keyframe.start_percentage,
        keyframe.timing_function,
        keyframe.value,
      )
    })
    .collect()
}

fn described_keyframe(
  offset: f64,
  easing: &impl ToCss,
  value: &AnimationValue,
) -> CompositeKeyframe {
  let mut text = String::new();
  let _ = value.uncompute().to_css(&mut text);
  CompositeKeyframe {
    offset,
    easing: easing.to_css_string(),
    value: text,
  }
}

const fn declared_direction(direction: AnimationDirection) -> PlaybackDirection {
  match direction {
    AnimationDirection::Normal => PlaybackDirection::Normal,
    AnimationDirection::Reverse => PlaybackDirection::Reverse,
    AnimationDirection::Alternate => PlaybackDirection::Alternate,
    AnimationDirection::AlternateReverse => PlaybackDirection::AlternateReverse,
  }
}

const fn fill_mode(fill: AnimationFillMode) -> FillMode {
  match fill {
    AnimationFillMode::None => FillMode::None,
    AnimationFillMode::Forwards => FillMode::Forwards,
    AnimationFillMode::Backwards => FillMode::Backwards,
    AnimationFillMode::Both => FillMode::Both,
  }
}

#[cfg(test)]
mod tests;
