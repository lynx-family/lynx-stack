// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The transform curves of an element, and how far they carry its content.
//!
//! [`CompositeCurve`] is what `Document::composite_export` reads off the
//! running animations and transitions of one element. [`TransformTrack`] is
//! the part of it the visual order keeps: the reach of the `transform` curve
//! ([`super::reach`]), from the committed world to every world the curve can
//! take.
//!
//! A reach is an affine bound, so a curve with a projective world has none.
//! A plane root outside any 3D rendering context gets a live track instead,
//! whose content is relevant wherever it is. A plane with no animation of its
//! own gets one too when its `perspective` comes from a scroll container that
//! can move: scrolling moves the vanishing point against its content.

use euclid::default::Transform3D;
use stylo::properties::animated_properties::AnimationValue;
use stylo::properties::longhands::animation_direction::computed_value::single_value::T as AnimationDirection;
use stylo::properties::{LonghandId, PropertyDeclarationId};
use stylo::servo::animation::{Animation, Transition};
use stylo::values::computed::transform::Transform as ComputedTransform;

use super::reach::{Interval, Reach, Segment, eased_range};
use super::transform::{ContextMatrix, planar};
use crate::style::timeline::ProgressTiming;

#[derive(Debug, Clone)]
pub(crate) struct CompositeCurve {
  pub(crate) animations: Box<[(Animation, Timeline)]>,
  pub(crate) transitions: Box<[Transition]>,
  pub(crate) committed_at: f64,
  pub(crate) expires_at: Option<f64>,
}

#[derive(Debug, Clone)]
pub(crate) enum Timeline {
  Clock,
  Progress(ProgressTiming),
}

#[derive(Debug)]
pub(super) struct TransformTrack {
  pub(super) reach: Reach,
  live: bool,
}

impl TransformTrack {
  pub(super) fn planar(
    curve: &CompositeCurve,
    context: &ContextMatrix,
    world: &Transform3D<f32>,
    committed: &ComputedTransform,
  ) -> Option<Self> {
    let world = planar(world);
    let committed_matrix = planar(&context.list_matrix(committed).0);
    if committed_matrix.determinant().abs() < 1e-9 || world.determinant().abs() < 1e-9 {
      return None;
    }
    Some(Self {
      reach: Reach::of(
        curve.transform_segments(),
        committed,
        context.reference_size(),
        world * context.origin() * committed_matrix.inverse(),
        committed_matrix,
      ),
      live: false,
    })
  }

  pub(super) fn projective(
    curve: &CompositeCurve,
    context: &ContextMatrix,
    world: &Transform3D<f32>,
  ) -> bool {
    !world.is_2d()
      || curve
        .transform_segments()
        .any(|segment| context.projective(segment.from) || context.projective(segment.to))
  }

  pub(super) fn live() -> Self {
    Self {
      reach: Reach::unmodelled(),
      live: true,
    }
  }

  pub(super) fn is_live(&self) -> bool {
    self.live
  }
}

impl CompositeCurve {
  fn transform_segments(&self) -> impl Iterator<Item = Segment<'_>> {
    fn list(value: &AnimationValue) -> &ComputedTransform {
      let AnimationValue::Transform(list) = value else {
        unreachable!("a transform transition holds transform lists");
      };
      list
    }
    let transform = PropertyDeclarationId::Longhand(LonghandId::Transform);
    let transitions = self
      .transitions
      .iter()
      .map(|transition| &transition.property_animation)
      .filter(move |animation| animation.property_id() == transform)
      .map(move |animation| Segment {
        from: list(animation.from()),
        to: list(animation.to()),
        eased: eased_range(animation.timing_function()),
      });
    let animations = self
      .animations
      .iter()
      .flat_map(move |(animation, timeline)| {
        let direction = match timeline {
          Timeline::Progress(timing) => Some(timing.direction),
          Timeline::Clock if animation.is_progress_driven() => None,
          Timeline::Clock => Some(animation.direction),
        };
        let index = animation
          .animating_properties()
          .find_map(|(index, property)| (property == transform).then_some(index));
        index
          .into_iter()
          .flat_map(|index| animation.keyframe_segments(index))
          .map(move |segment| {
            let (AnimationValue::Transform(from), AnimationValue::Transform(to)) =
              (segment.from.value, segment.to.value)
            else {
              unreachable!("a transform keyframe holds a transform list");
            };
            let forward = eased_range(segment.from.timing_function);
            let reversed = eased_range(segment.to.timing_function).map(Interval::flipped);
            let eased = match direction {
              Some(AnimationDirection::Normal) => forward,
              Some(AnimationDirection::Reverse) => reversed,
              _ => forward.zip(reversed).map(|(a, b)| a.union(b)),
            };
            Segment { from, to, eased }
          })
      });
    animations.chain(transitions)
  }
}
