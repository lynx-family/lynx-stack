// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The curves a scroll follows once nothing holds it: pure functions over
// numbers, which `motion.ts` runs on the clock it is given.
//
// Nothing in CSS describes inertia, so these are the runtime's own: a fling
// whose velocity decays by a constant factor per millisecond, and a critically
// damped spring for a glide onto a known position. The spring's initial velocity
// is limited so that a glide never crosses its target, and a velocity away from
// the target is dropped.
//
// Neither curve goes past the scrollable range: the offset is written to a real
// scroll container, which cannot show an offset outside of it.

const FLING_DECAY_PER_MS = 0.998;

const GLIDE_STIFFNESS = 15;

/** One physical pixel: what is nearer than that counts as arrived. */
export function restThreshold(devicePixelRatio: number): number {
  return Number.isFinite(devicePixelRatio) && devicePixelRatio > 0
    ? 1 / devicePixelRatio
    : 1;
}

export function flingVelocity(velocity: number, elapsedMs: number): number {
  return velocity * FLING_DECAY_PER_MS ** elapsedMs;
}

export function flingDistance(velocity: number, elapsedMs: number): number {
  return velocity * (FLING_DECAY_PER_MS ** elapsedMs - 1)
    / Math.log(FLING_DECAY_PER_MS);
}

/** How far a fling goes in all. */
export function flingTravel(velocity: number): number {
  return -velocity / Math.log(FLING_DECAY_PER_MS);
}

export function flingVelocityForTravel(travel: number): number {
  return -travel * Math.log(FLING_DECAY_PER_MS);
}

/** What is left of the way of a glide that began `displacement` past its target. */
export function glide(
  displacement: number,
  velocity: number,
  elapsedSeconds: number,
): number {
  const slope = velocity + GLIDE_STIFFNESS * displacement;
  return (displacement + slope * elapsedSeconds)
    * Math.exp(-GLIDE_STIFFNESS * elapsedSeconds);
}

export function glideSpeed(
  displacement: number,
  velocity: number,
  elapsedSeconds: number,
): number {
  const slope = velocity + GLIDE_STIFFNESS * displacement;
  return (velocity - GLIDE_STIFFNESS * slope * elapsedSeconds)
    * Math.exp(-GLIDE_STIFFNESS * elapsedSeconds);
}

/** The velocity a glide begins with when its container moves at `velocity`. */
export function glideVelocity(displacement: number, velocity: number): number {
  if (!Number.isFinite(velocity) || velocity * displacement >= 0) return 0;
  const limit = GLIDE_STIFFNESS * Math.abs(displacement);
  return Math.min(Math.max(velocity, -limit), limit);
}
