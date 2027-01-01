// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Wheel events over one container: a sequence of them settles once, after the
// last (`ts/scroll/machine/motion.ts`). How a wheel is shared by nested containers
// is in `chain.test.ts`.

import { expect, test } from '@rstest/core';

import {
  answer,
  at,
  box,
  expectClose,
  FRAME,
  glide,
  mandatory,
  place,
  Played,
  rows,
  stop,
} from './played.ts';

const SIX = [100, 100, 100, 100, 100, 100];

function pager(stops = false): Played {
  return new Played(rows(SIX, { snaps: 'mandatory', stops }));
}

test('a wheel glide is stopped by a press', () => {
  const page = pager();
  page.wheel(0, 20);
  page.frames(9);
  expect(page.y).toBeGreaterThan(20);
  expect(page.y).toBeLessThan(100);
  expect(page.press(300)).toStrictEqual(answer('tracked', 'stopped'));
});

test('a wheel sequence of small steps turns one page', () => {
  for (
    const [step, count, start, landing] of [
      [20, 1, 0, 100],
      [5, 6, 0, 100],
      [-5, 3, 100, 0],
    ] as const
  ) {
    const page = pager();
    page.command(place(start));
    for (let index = 1; index <= count; index += 1) {
      page.wheel(0, step);
      expectClose(page.y, start + step * index);
      page.now += 0.05;
      page.machine.advance(page.now);
    }
    expectClose(page.run(), landing);
  }
});

test('a wheel sequence that returns to where it began turns no page', () => {
  for (
    const [start, steps] of [
      [100, [30.3, -30.3]],
      [200, [-0.7, 0.4, 0.3]],
      [100, [33.3, 33.3, -66.6]],
    ] as const
  ) {
    const page = pager();
    page.command(place(start));
    for (const step of steps) {
      page.wheel(0, step);
      page.now += 0.05;
      page.machine.advance(page.now);
    }
    expectClose(page.run(), start);
  }
});

test('a wheel sequence settles nearest to where it ended', () => {
  for (
    const [total, landing] of [[230, 200], [270, 300], [900, 500]] as const
  ) {
    const page = pager();
    for (let index = 0; index < 10; index += 1) {
      page.wheel(0, total / 10);
      page.frame();
    }
    expectClose(page.y, Math.min(total, 500));
    expectClose(page.run(), landing);
  }
});

test('a wheel sequence passes no always stop', () => {
  const page = pager(true);
  page.wheel(0, 270);
  expectClose(page.run(), 100);
});

test('a wheel on a proximity container out of range stays where it ended', () => {
  const page = new Played(rows(SIX, { snaps: 'proximity' }));
  page.wheel(0, 50);
  expectClose(page.run(), 50);
  page.wheel(0, 20);
  expectClose(page.run(), 100);
});

test('a wheel ends a glide where the wheel puts it', () => {
  const page = new Played(rows([5000]));
  page.command(glide(at(0, 1000)));
  page.frames(5);
  const from = page.y;
  page.wheel(0, 30);
  expectClose(page.y, from + 30);
  expectClose(page.run(), from + 30);
});

test('the scrollend of a wheel sequence follows its settling glide', () => {
  const page = pager();
  page.wheel(0, 20);
  expect(page.report()).toMatchObject({
    delta: at(0, 20),
    ended: false,
    state: { run: 'settles' },
  });
  // The sequence is over 0.1 s after its last event, and the glide takes longer
  // than that again.
  const quiet = page.now + 0.1;
  let ends = 0;
  let moves = true;
  while (moves) {
    page.now += FRAME;
    moves = page.machine.advance(page.now);
    for (const { ended } of page.take().reports) {
      expect(ended).toBe(!moves);
      if (ended) ends += 1;
    }
  }
  expect(ends).toBe(1);
  expect(page.now).toBeGreaterThan(quiet + 0.1);
  expectClose(page.travelled.y, 100);
  expect(page.report()).toBeUndefined();
});

test('a diagonal wheel is not locked', () => {
  const page = new Played(
    box({ size: [100, 900] }),
    box({
      size: [400, 100],
      x: mandatory(stop(0), stop(100), stop(200), stop(300)),
    }),
  );
  page.wheel(20, 60);
  expect(page.offset(2)).toStrictEqual(at(20, 0));
  expect(page.offset(1)).toStrictEqual(at(0, 60));
});
