// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The box arithmetic of `ts/scroll/machine/area.ts`: which offsets a container
// can stand at. The boxes are those the engine's tests of the same names lay out
// (`web-core-engine/src/scroll/mod.rs`): 100 by 100 over an area of 300 by 400.

import { expect, test } from '@rstest/core';

import { admit, maxOffset, wrapPeriod } from '../../ts/scroll/machine/area.ts';
import { at, box, Played } from './played.ts';

test('offsets clamp into range', () => {
  const { area } = box({ size: [300, 400] });
  expect(maxOffset(area)).toStrictEqual(at(200, 300));
  expect(admit(area, at(-40, 9000))).toStrictEqual(at(0, 300));
});

test('a shrinking relayout reclamps the offset and the area growing back leaves it', () => {
  const large = box({ size: [300, 400] });
  const page = new Played(large);
  page.command({ type: 'place', to: at(200, 300) });
  page.layout(box({ size: [120, 120] }));
  expect(page.offset()).toStrictEqual(at(20, 20));
  page.layout(large);
  expect(page.offset()).toStrictEqual(at(20, 20));
});

test('a circular axis admits every offset into its period', () => {
  const { area } = box({ size: [300, 400], circular: 'y', chains: 'x' });
  expect(wrapPeriod(area, 'x')).toBeUndefined();
  expect(wrapPeriod(area, 'y')).toBe(400);
  for (
    const [to, admitted] of [
      [at(0, 1000), at(0, 200)],
      [at(0, 350), at(0, 350)],
      [at(0, -50), at(0, 350)],
      [at(-40, 400), at(0, 0)],
      [at(900, 0), at(200, 0)],
    ] as const
  ) {
    expect(admit(area, to)).toStrictEqual(admitted);
  }
});

test('a circular box admits the period', () => {
  const { area } = box({ size: [400, 400], circular: 'y' });
  expect(admit(area, at(NaN, Infinity))).toStrictEqual(at(0, 0));
  // So little below the start that the sum with the period is the period itself.
  expect(admit(area, at(-1e-14, -1e-14))).toStrictEqual(at(0, 0));
  const flat = box({ size: [400, 100], circular: 'y' }).area;
  expect(wrapPeriod(flat, 'x')).toBeUndefined();
  expect(wrapPeriod(flat, 'y')).toBeUndefined();
  expect(admit(flat, at(0, 50))).toStrictEqual(at(0, 0));
});
