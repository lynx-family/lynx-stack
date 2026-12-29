// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The curves of `ts/scroll/machine/curves.ts`: they are what they are the integral
// or the slope of, and no glide passes its end.

import { expect, test } from '@rstest/core';

import {
  flingDistance,
  flingTravel,
  flingVelocity,
  flingVelocityForTravel,
  glide,
  glideSpeed,
  glideVelocity,
  restThreshold,
} from '../../ts/scroll/machine/curves.ts';

/** The two constants, which are a part of how scrolling feels. */
const DECAY_PER_MS = 0.998;
const STIFFNESS = 15;

function expectNear(value: number, expected: number): void {
  expect(Math.abs(value - expected))
    .toBeLessThan(1e-3 * Math.max(Math.abs(expected), 1));
}

test('the fling curve is the integral of its velocity', () => {
  const v0 = 2;
  expect(flingDistance(v0, 0)).toBeCloseTo(0, 12);
  expectNear(flingVelocity(v0, 100), v0 * DECAY_PER_MS ** 100);
  let sum = 0;
  for (let step = 0; step < 1000; step += 1) {
    sum += flingVelocity(v0, step + 0.5);
  }
  expectNear(flingDistance(v0, 1000), sum);
  expect(flingDistance(v0, 2000)).toBeLessThan(flingTravel(v0));
  expectNear(flingDistance(v0, 1e5), flingTravel(v0));
  expectNear(flingTravel(flingVelocityForTravel(250)), 250);
});

/** The curve from `c` px before its end goes to the end and never back. */
function expectMonotone(c: number, v: number, seconds: number): void {
  let previous = c;
  for (let step = 1; step <= 100; step += 1) {
    const now = glide(c, v, step * seconds / 100);
    expect(now).toBeLessThanOrEqual(previous);
    expect(now).toBeGreaterThanOrEqual(0);
    previous = now;
  }
}

test('a glide from rest starts where it stood and settles', () => {
  const c = 120;
  expect(glide(c, 0, 0)).toBe(c);
  expect(glide(c, 0, 0.001)).toBeGreaterThan(c * 0.9998);
  expect(glide(c, 0, 0.001)).toBeLessThan(c);
  expectMonotone(c, 0, 1);
  expect(glide(c, 0, 1)).toBeLessThan(restThreshold(3));
  expect(glide(-c, 0, 0.5)).toBe(-glide(c, 0, 0.5));
});

test('a glide keeps its velocity toward the target and never crosses it', () => {
  const c = 120;
  expect(glideVelocity(c, -500)).toBe(-500);
  expect(glideVelocity(c, -1e6)).toBe(-STIFFNESS * c);
  expect(glideVelocity(-c, 1e6)).toBe(STIFFNESS * c);
  // A speed away from the end, one with no way to go and one that is no number.
  for (const [distance, v] of [[c, 500], [0, -500], [c, NaN]] as const) {
    expect(glideVelocity(distance, v)).toBeCloseTo(0, 12);
  }
  for (const v of [0, -500, -STIFFNESS * c]) {
    expect(glide(c, v, 0)).toBe(c);
    const slope = (glide(c, v, 1e-4) - c) / 1e-4;
    expect(Math.abs(slope - v)).toBeLessThan(5);
    expectMonotone(c, v, 1);
    expect(glide(c, v, 1)).toBeLessThan(restThreshold(3));
  }
});

test('the speed of a glide is the slope of its curve', () => {
  for (const [c, v] of [[120, 0], [120, -500], [-80, 300]] as const) {
    expect(glideSpeed(c, v, 0)).toBe(v);
    for (const t of [0.02, 0.05, 0.1, 0.3]) {
      const slope = (glide(c, v, t + 1e-3) - glide(c, v, t - 1e-3)) / 2e-3;
      expect(Math.abs(slope - glideSpeed(c, v, t))).toBeLessThan(1);
    }
  }
});

test('rest is one physical pixel', () => {
  expect(restThreshold(2)).toBe(0.5);
  expect(restThreshold(0)).toBe(1);
  expect(restThreshold(NaN)).toBe(1);
});
