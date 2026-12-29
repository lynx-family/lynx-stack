// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The arguments of web-animations-1's `Element.animate()`, and the checks
//! that refuse a call.
//!
//! The document runs no animation that a script creates: the host's own
//! animation engine does, on the element that shows the box. What the
//! document answers is whether the call is valid ([`Document::check_animation`],
//! and [`EffectTiming::check_finish`] for `finish()`), because the easings are
//! CSS and are parsed by the parser that parses the style sheets. The IDL
//! names of `direction` and `fill` are read and written here, and
//! `composite_animations` describes CSS animations with the same two types.

use crate::tree::document::Document;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PlaybackDirection {
  #[default]
  Normal,
  Reverse,
  Alternate,
  AlternateReverse,
}

impl PlaybackDirection {
  #[must_use]
  pub fn from_idl(value: &str) -> Option<Self> {
    Some(match value {
      "normal" => Self::Normal,
      "reverse" => Self::Reverse,
      "alternate" => Self::Alternate,
      "alternate-reverse" => Self::AlternateReverse,
      _ => return None,
    })
  }

  #[must_use]
  pub const fn as_idl(self) -> &'static str {
    match self {
      Self::Normal => "normal",
      Self::Reverse => "reverse",
      Self::Alternate => "alternate",
      Self::AlternateReverse => "alternate-reverse",
    }
  }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum FillMode {
  None,
  Forwards,
  Backwards,
  Both,
  #[default]
  Auto,
}

impl FillMode {
  #[must_use]
  pub fn from_idl(value: &str) -> Option<Self> {
    Some(match value {
      "none" => Self::None,
      "forwards" => Self::Forwards,
      "backwards" => Self::Backwards,
      "both" => Self::Both,
      "auto" => Self::Auto,
      _ => return None,
    })
  }

  #[must_use]
  pub const fn as_idl(self) -> &'static str {
    match self {
      Self::None => "none",
      Self::Forwards => "forwards",
      Self::Backwards => "backwards",
      Self::Both => "both",
      Self::Auto => "auto",
    }
  }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EffectTiming<'a> {
  pub delay: f64,
  pub fill: FillMode,
  pub iterations: f64,
  pub duration: f64,
  pub direction: PlaybackDirection,
  pub easing: &'a str,
}

impl Default for EffectTiming<'_> {
  fn default() -> Self {
    Self {
      delay: 0.0,
      fill: FillMode::Auto,
      iterations: 1.0,
      duration: 0.0,
      direction: PlaybackDirection::Normal,
      easing: "linear",
    }
  }
}

impl EffectTiming<'_> {
  pub fn check_finish(&self) -> Result<(), AnimationError> {
    if self.duration == 0.0
      || self.iterations == 0.0
      || (self.duration * self.iterations).is_finite()
    {
      Ok(())
    } else {
      Err(AnimationError::State)
    }
  }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ScriptKeyframe<'a> {
  pub offset: Option<f64>,
  pub easing: Option<&'a str>,
  pub properties: Vec<(&'a str, &'a str)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AnimationError {
  Timing,
  Easing,
  Offsets,
  State,
}

impl std::fmt::Display for AnimationError {
  fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
    formatter.write_str(match self {
      Self::Timing => {
        "a duration must be a non-negative number, iterations a non-negative number and \
                 delay a finite number"
      }
      Self::Easing => "an easing is not a valid <easing-function>",
      Self::Offsets => "keyframe offsets must lie between 0 and 1 and must not decrease",
      Self::State => "an animation that repeats forever cannot be finished",
    })
  }
}

impl std::error::Error for AnimationError {}

fn check_offsets(keyframes: &[ScriptKeyframe<'_>]) -> Result<(), AnimationError> {
  let mut previous = 0.0;
  for offset in keyframes.iter().filter_map(|keyframe| keyframe.offset) {
    if !(0.0..=1.0).contains(&offset) || offset < previous {
      return Err(AnimationError::Offsets);
    }
    previous = offset;
  }
  Ok(())
}

impl Document {
  pub fn check_animation(
    &self,
    keyframes: &[ScriptKeyframe<'_>],
    timing: &EffectTiming<'_>,
  ) -> Result<(), AnimationError> {
    if !timing.delay.is_finite()
      || timing.duration.is_nan()
      || timing.duration < 0.0
      || timing.iterations.is_nan()
      || timing.iterations < 0.0
    {
      return Err(AnimationError::Timing);
    }
    check_offsets(keyframes)?;
    let engine = self.style_engine();
    std::iter::once(timing.easing)
      .chain(keyframes.iter().filter_map(|keyframe| keyframe.easing))
      .all(|easing| engine.is_easing(easing))
      .then_some(())
      .ok_or(AnimationError::Easing)
  }
}

#[cfg(test)]
mod tests {
  use super::{AnimationError, EffectTiming, ScriptKeyframe};
  use crate::test_common::Doc;

  fn at(offset: f64) -> ScriptKeyframe<'static> {
    ScriptKeyframe {
      offset: Some(offset),
      ..ScriptKeyframe::default()
    }
  }

  #[test]
  fn invalid_timing_easing_and_offsets_throw() {
    let doc = Doc::new();
    let ends = [at(0.0), at(1.0)];
    let eased = [ScriptKeyframe {
      easing: Some("backwards"),
      ..ScriptKeyframe::default()
    }];
    let timing = EffectTiming::default();
    assert_eq!(doc.dom.check_animation(&ends, &timing), Ok(()));
    for (keyframes, timing, error) in [
      (
        &ends[..],
        EffectTiming {
          duration: -1.0,
          ..timing
        },
        AnimationError::Timing,
      ),
      (
        &ends,
        EffectTiming {
          iterations: f64::NAN,
          ..timing
        },
        AnimationError::Timing,
      ),
      (
        &ends,
        EffectTiming {
          easing: "linear, ease",
          ..timing
        },
        AnimationError::Easing,
      ),
      (&eased, timing, AnimationError::Easing),
      (&[at(0.5), at(0.25)], timing, AnimationError::Offsets),
    ] {
      assert_eq!(doc.dom.check_animation(keyframes, &timing), Err(error));
    }
  }
}
