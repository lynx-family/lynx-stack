// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The whole pixels `ts/scroll/written-offset.ts` writes for a run of offsets.

import { expect, test } from '@rstest/core';

import {
  type WrittenAxis,
  writtenOffset,
} from '../../ts/scroll/written-offset.ts';

/** What is written for each of `offsets` in turn, the last one at rest. */
function run(
  offsets: number[],
  { from = 0, fractions = false, period }: {
    from?: number;
    fractions?: boolean;
    period?: number;
  } = {},
): number[] {
  let before: WrittenAxis = { offset: from, written: Math.round(from) };
  return offsets.map((offset, at) => {
    const moving = at < offsets.length - 1;
    const written = writtenOffset(offset, before, moving, fractions, period);
    before = { offset, written };
    return written;
  });
}

test('a browser with fractions gets the offset as it is', () => {
  expect(run([0.3, 0.6, 0.5], { fractions: true })).toStrictEqual([
    0.3,
    0.6,
    0.5,
  ]);
});

test('a growing offset is rounded up and a shrinking one down', () => {
  expect(run([0.2, 0.9, 1.1, 1.1])).toStrictEqual([1, 1, 2, 1]);
  expect(run([9.8, 9.1, 8.9, 8.9], { from: 10 })).toStrictEqual([9, 9, 8, 9]);
});

test('an offset that stands still keeps what was written for it', () => {
  expect(run([5.2, 5.2, 5.2, 5.2])).toStrictEqual([6, 6, 6, 5]);
  expect(run([5.7, 5.7, 5.7], { from: 9 })).toStrictEqual([5, 5, 6]);
});

test('at rest the nearest pixel is written', () => {
  expect(run([5.4])).toStrictEqual([5]);
  expect(run([5.6])).toStrictEqual([6]);
});

test('over the seam of a circular axis the direction is that of the motion', () => {
  const period = 600;
  expect(run([599.7, 0.2, 0.9, 0.9], { from: 599.1, period })).toStrictEqual([
    600,
    1,
    1,
    1,
  ]);
  expect(run([0.2, 599.7, 599.1, 599.1], { from: 0.8, period })).toStrictEqual([
    0,
    599,
    599,
    599,
  ]);
});

test('without a period the same step is a shrinking or a growing offset', () => {
  expect(run([0.2, 0.2], { from: 599.7 })).toStrictEqual([0, 0]);
  expect(run([599.7, 599.2], { from: 0.2 })).toStrictEqual([600, 599]);
});
