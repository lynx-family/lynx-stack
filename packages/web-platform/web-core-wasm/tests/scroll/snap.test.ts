// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Which snap position a scroll comes to rest at (`ts/scroll/machine/snap.ts`).

import { expect, test } from '@rstest/core';

import {
  copiesAround,
  settle,
  settleDirected,
  type SnapPoint,
  stopBetween,
} from '../../ts/scroll/machine/snap.ts';
import { mandatory, point, proximity, stop } from './played.ts';

const THREE = [point(0), point(100), point(200)];

function periodic(...points: SnapPoint[]): ReturnType<typeof mandatory> {
  return { ...mandatory(...points), period: 600 };
}

const CIRCLE = periodic(point(0), point(200), point(400));

test('settling picks the nearest position within the strictness', () => {
  expect(settle(mandatory(...THREE), 0, 140, 99)).toBe(100);
  expect(settle(mandatory(...THREE), 0, 160, 99)).toBe(200);
  // Out of the range of proximity, and in it.
  expect(settle(proximity(...THREE), 0, 140, 99)).toBe(140);
  expect(settle(proximity(...THREE), 0, 120, 99)).toBe(100);
  expect(settle(mandatory(), 0, 140, 99)).toBe(140);
});

test('a range position is valid anywhere inside it', () => {
  const table = mandatory(point(0), point(100, 300));
  expect(settle(table, 0, 180, 0)).toBe(180);
  expect(settle(table, 0, 320, 0)).toBe(300);
  expect(settleDirected(table, 180, 220, 0)).toBe(220);
  expect(settleDirected(table, 0, 30, 0)).toBe(100);
});

test('an always stop is never passed in either direction', () => {
  const points = [point(0), stop(100), point(200)];
  const table = mandatory(...points);
  expect(settle(table, 0, 190, 0)).toBe(100);
  expect(settle(table, 200, 10, 0)).toBe(100);
  // From the stop itself.
  expect(settle(table, 100, 190, 0)).toBe(200);
  expect(settleDirected(table, 0, 250, 0)).toBe(100);
  expect(settle(proximity(...points), 0, 150, 30)).toBe(100);
});

test('a directed scroll does not return while a position lies further', () => {
  const table = mandatory(...THREE);
  expect(settleDirected(table, 0, 30, 99)).toBe(100);
  expect(settleDirected(table, 100, 90, 99)).toBe(0);
  // A position behind the start is no end either.
  expect(settleDirected(table, 40, 45, 99)).toBe(100);
  // Nothing lies further.
  expect(settleDirected(table, 200, 230, 99)).toBe(200);
  expect(settleDirected(table, 100, 100, 99)).toBe(100);
  // The nearest to where it ended, also when that is behind it.
  expect(settleDirected(table, 0, 130, 99)).toBe(100);

  const near = proximity(...THREE);
  expect(settleDirected(near, 0, 30, 99)).toBe(30);
  expect(settleDirected(near, 0, 80, 99)).toBe(100);
  expect(settleDirected(near, 130, 110, 99)).toBe(100);
  expect(settleDirected(near, 20, 10, 99)).toBe(0);
});

test('a directed scroll that ends where it started has no direction', () => {
  const table = mandatory(...THREE);
  expect(settleDirected(table, 100, 100 + 1e-13, 99)).toBe(100);
  expect(settleDirected(table, 100, 100 - 1e-13, 99)).toBe(100);
  expect(settleDirected(table, 100, 100.02, 99)).toBe(200);
  expect(settleDirected(table, 100, 99.98, 99)).toBe(0);
});

test('a start within half a pixel of a position stands on it', () => {
  const table = mandatory(point(0), stop(100.3), point(200));
  expect(settle(table, 100, 190, 0)).toBe(200);
  expect(settleDirected(table, 100, 130, 0)).toBe(200);
  expect(settleDirected(table, 100.6, 90, 0)).toBe(0);
});

test('a periodic axis settles on the nearest copy across the seam', () => {
  expect(settle(CIRCLE, 400, 560, 0)).toBe(600);
  expect(settle(CIRCLE, 0, -40, 0)).toBe(0);
  expect(settle(CIRCLE, 0, -150, 0)).toBe(-200);
});

test('a periodic axis always has a position further on', () => {
  expect(settleDirected(CIRCLE, 400, 450, 0)).toBe(600);
  expect(settleDirected(CIRCLE, 0, -10, 0)).toBe(-200);
});

test('a periodic always stop is found in a later period', () => {
  const table = periodic(point(0), stop(200), point(400));
  expect(stopBetween(table, 550, 850)).toBe(800);
  expect(stopBetween(table, 850, 550)).toBe(800);
  // Standing on a stop, its next copy still holds.
  expect(stopBetween(table, 200, 1000)).toBe(800);
  expect(stopBetween(table, 800, 0)).toBe(200);
  expect(settle(table, -500, 1900, 0)).toBe(-400);
});

test('a far offset searches three periods around it', () => {
  expect([...copiesAround(CIRCLE, 1e9)]).toHaveLength(9);
  expect(settle(CIRCLE, 0, 6_000_560, 0)).toBe(6_000_600);
  expect(settleDirected(CIRCLE, 60_000, 60_010, 0)).toBe(60_200);
  expect([...copiesAround(mandatory(...THREE), 1e9)]).toHaveLength(3);
});
