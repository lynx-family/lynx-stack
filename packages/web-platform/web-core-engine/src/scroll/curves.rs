// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The curves a scroll follows once nothing holds it: pure functions over
//! numbers, which [`super::motion`] runs on the clock it is given.
//!
//! Nothing in CSS describes inertia, so these are the engine's own: a fling
//! whose velocity decays by a constant factor per millisecond, and a
//! critically damped spring for a glide onto a known position. The spring's
//! initial velocity is limited so that a glide never crosses its target, and
//! a velocity away from the target is dropped.
//!
//! Neither curve goes past the scrollable range: the offset is written to a
//! real scroll container, which cannot show an offset outside of it.

pub(super) const FLING_DECAY_PER_MS: f32 = 0.998;

const GLIDE_STIFFNESS: f32 = 15.0;

pub(super) fn rest_threshold(device_pixel_ratio: f32) -> f32 {
  if device_pixel_ratio.is_finite() && device_pixel_ratio > 0.0 {
    1.0 / device_pixel_ratio
  } else {
    1.0
  }
}

pub(super) fn fling_velocity(velocity: f32, elapsed_ms: f32) -> f32 {
  velocity * FLING_DECAY_PER_MS.powf(elapsed_ms)
}

pub(super) fn fling_distance(velocity: f32, elapsed_ms: f32) -> f32 {
  velocity * (FLING_DECAY_PER_MS.powf(elapsed_ms) - 1.0) / FLING_DECAY_PER_MS.ln()
}

pub(super) fn fling_travel(velocity: f32) -> f32 {
  -velocity / FLING_DECAY_PER_MS.ln()
}

pub(super) fn fling_velocity_for_travel(travel: f32) -> f32 {
  -travel * FLING_DECAY_PER_MS.ln()
}

pub(super) fn glide(displacement: f32, velocity: f32, elapsed_s: f32) -> f32 {
  let slope = velocity + GLIDE_STIFFNESS * displacement;
  (displacement + slope * elapsed_s) * (-GLIDE_STIFFNESS * elapsed_s).exp()
}

pub(super) fn glide_speed(displacement: f32, velocity: f32, elapsed_s: f32) -> f32 {
  let slope = velocity + GLIDE_STIFFNESS * displacement;
  (velocity - GLIDE_STIFFNESS * slope * elapsed_s) * (-GLIDE_STIFFNESS * elapsed_s).exp()
}

pub(super) fn glide_velocity(displacement: f32, velocity: f32) -> f32 {
  if !velocity.is_finite() || velocity * displacement >= 0.0 {
    return 0.0;
  }
  let limit = GLIDE_STIFFNESS * displacement.abs();
  velocity.clamp(-limit, limit)
}

#[cfg(test)]
#[allow(
  clippy::float_cmp,
  clippy::cast_precision_loss,
  reason = "the closed forms are compared bit for bit where they are exact, and the loop \
            counters are small"
)]
mod tests {
  use super::*;

  fn close(a: f32, b: f32) -> bool {
    (a - b).abs() < 1e-3 * b.abs().max(1.0)
  }

  #[test]
  fn the_fling_curve_is_the_integral_of_its_velocity() {
    let v0 = 2.0;
    assert_eq!(fling_distance(v0, 0.0), 0.0);
    assert!(close(
      fling_velocity(v0, 100.0),
      v0 * FLING_DECAY_PER_MS.powi(100)
    ));
    let mut sum = 0.0;
    for step in 0..1000 {
      sum += fling_velocity(v0, step as f32 + 0.5);
    }
    assert!(close(fling_distance(v0, 1000.0), sum));
    assert!(fling_distance(v0, 2000.0) < fling_travel(v0));
    assert!(close(fling_distance(v0, 1e5), fling_travel(v0)));
    assert!(close(fling_travel(fling_velocity_for_travel(250.0)), 250.0));
  }

  #[test]
  fn a_glide_from_rest_starts_where_it_stood_and_settles() {
    let c = 120.0;
    assert_eq!(glide(c, 0.0, 0.0), c);
    assert!(glide(c, 0.0, 0.001) > c * 0.9998);
    assert!(glide(c, 0.0, 0.001) < c);
    let mut previous = c;
    for step in 1..=100 {
      let now = glide(c, 0.0, step as f32 * 0.01);
      assert!(now <= previous && now >= 0.0, "monotone onto the target");
      previous = now;
    }
    assert!(glide(c, 0.0, 1.0) < rest_threshold(3.0));
    assert_eq!(glide(-c, 0.0, 0.5), -glide(c, 0.0, 0.5));
  }

  #[test]
  fn a_glide_keeps_its_velocity_toward_the_target_and_never_crosses_it() {
    let c = 120.0;
    assert_eq!(glide_velocity(c, -500.0), -500.0);
    assert_eq!(glide_velocity(c, -1e6), -GLIDE_STIFFNESS * c);
    assert_eq!(glide_velocity(-c, 1e6), GLIDE_STIFFNESS * c);
    assert_eq!(glide_velocity(c, 500.0), 0.0);
    assert_eq!(glide_velocity(0.0, -500.0), 0.0);
    assert_eq!(glide_velocity(c, f32::NAN), 0.0);
    for v in [0.0, -500.0, -GLIDE_STIFFNESS * c] {
      let v = glide_velocity(c, v);
      assert_eq!(glide(c, v, 0.0), c);
      let slope = (glide(c, v, 1e-4) - c) / 1e-4;
      assert!((slope - v).abs() < 5.0, "slope {slope} for {v}");
      let mut previous = c;
      for step in 1..=200 {
        let now = glide(c, v, step as f32 * 0.005);
        assert!(now <= previous && now >= 0.0, "monotone onto the target");
        previous = now;
      }
      assert!(glide(c, v, 1.0) < rest_threshold(3.0));
    }
  }

  #[test]
  fn the_speed_of_a_glide_is_the_slope_of_its_curve() {
    for (c, v) in [(120.0, 0.0), (120.0, -500.0), (-80.0, 300.0)] {
      assert_eq!(glide_speed(c, v, 0.0), v);
      for t in [0.02, 0.05, 0.1, 0.3] {
        let slope = (glide(c, v, t + 1e-3) - glide(c, v, t - 1e-3)) / 2e-3;
        let speed = glide_speed(c, v, t);
        assert!((slope - speed).abs() < 1.0, "{speed} for {slope} at {t}");
      }
    }
  }

  #[test]
  fn rest_is_one_physical_pixel() {
    assert_eq!(rest_threshold(2.0), 0.5);
    assert_eq!(rest_threshold(0.0), 1.0);
    assert_eq!(rest_threshold(f32::NAN), 1.0);
  }
}
