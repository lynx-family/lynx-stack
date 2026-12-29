// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Presses and drags (`ts/scroll/machine/drag.ts`): the slop, the axis a drag is
// locked to, what a press stops, and where a release leaves the container. The
// first 8 px of a drag scroll nothing, and the clock is the test's.

import { expect, test } from '@rstest/core';

import {
  answer,
  at,
  autoScroll,
  box,
  type BoxNumbers,
  expectClose,
  FRAME,
  glide,
  mandatory,
  place,
  Played,
  rows,
  shift,
  stop,
} from './played.ts';

const LONG = rows([5000]);
const SIX = [100, 100, 100, 100, 100, 100];

const TRACKED = answer('tracked');
const CONSUMED = answer('tracked', 'consumed');
const STOPPED = answer('tracked', 'stopped');

function pager(): Played {
  return new Played(rows(SIX, { snaps: 'mandatory' }));
}

function circle(): Played {
  return new Played(rows(SIX, { snaps: 'mandatory', circular: true }));
}

test('a drag starts past the slop and then follows the pointer', () => {
  const page = new Played(LONG);
  expect(page.press(500)).toStrictEqual(TRACKED);
  expect(page.dragTo(493)).toStrictEqual(TRACKED);
  expect(page.dragTo(492)).toStrictEqual(TRACKED);
  expect(page.dragTo(480)).toStrictEqual(CONSUMED);
  expectClose(page.y, 12);
  page.dragTo(470);
  expectClose(page.y, 22);
  expect(page.dragTo(471)).toStrictEqual(CONSUMED);
  expectClose(page.y, 21);
  expect(page.restThenRelease()).toStrictEqual(answer('consumed'));
  expect(page.frame()).toBe(false);
});

test('a drag that moves nothing is not consumed', () => {
  const page = new Played(LONG);
  page.press(500);
  expect(page.dragTo(600)).toStrictEqual(TRACKED);
  expect(page.release()).toStrictEqual(answer());
  expect(page.frame()).toBe(false);
  expect(page.travelled).toStrictEqual(at(0, 0));
  expect(page.ended).toBe(false);
});

test('a container at the end the document computes has no way to go', () => {
  const port = Math.fround(200.6667);
  const size = Math.fround(1333.3333);
  const data = box({ port: [100, port], size: [100, size] });
  const end = Math.fround(size - port);
  // The exact end lies past it.
  expect(size - port).toBeGreaterThan(end);
  const page = new Played(data);
  page.command(place(end));
  page.press(500);
  expect(page.dragTo(400)).toStrictEqual(TRACKED);
  page.release();
  expect(page.wheel(0, 30)).toBe('at-rest');
  page.command(autoScroll(60, false));
  expect(page.report()).toMatchObject({ state: { autoScroll: 'waits' } });
  expect(page.y).toBe(end);
});

test('a prevented move scrolls nothing and the next starts from it', () => {
  const page = new Played(LONG);
  page.press(500);
  page.dragTo(480);
  page.dragTo(400, true);
  expectClose(page.y, 12);
  page.dragTo(390);
  expectClose(page.y, 22);
});

test('a prevented down starts no drag', () => {
  // The page says that it may not drag, and here it has nothing to stop.
  const page = new Played(LONG);
  expect(page.press(500, false)).toStrictEqual(answer());
  expect(page.dragTo(400)).toStrictEqual(answer());
  expect(page.release()).toStrictEqual(answer());
  expect(page.y).toBe(0);
});

test('a press that may not drag scrolls nothing', () => {
  // A mouse without the setting, or one on text that can be selected.
  for (const drags of [false, true]) {
    const page = new Played(LONG);
    page.press(500, drags);
    expect(page.dragTo(400).consumed).toBe(drags);
    expect(page.y > 0).toBe(drags);
  }
});

test('a down on a flinging scroller stops it and gives no tap', () => {
  const page = new Played(LONG);
  page.flick(20);
  page.frame();
  const stoppedAt = page.y;
  expect(page.press(300)).toStrictEqual(STOPPED);
  expect(page.isMoving()).toBe(true);
  page.frame();
  expectClose(page.y, stoppedAt);
  expect(page.release()).toStrictEqual(answer('stopped'));
  expect(page.frame()).toBe(false);
  expectClose(page.y, stoppedAt);
});

test('a mouse press that may not drag stops a fling too', () => {
  const page = new Played(LONG);
  page.flick(20);
  page.frame();
  expect(page.press(300, false)).toStrictEqual(STOPPED);
  const stoppedAt = page.y;
  expect(page.dragTo(200)).toStrictEqual(STOPPED);
  expectClose(page.y, stoppedAt);
});

/** Gives a move every `every` seconds for `seconds`, further up by `speed` in CSS px per second. */
function moveSteadily(
  page: Played,
  from: number,
  speed: number,
  seconds: number,
  every: number,
): number {
  const began = page.now;
  const count = Math.round(seconds / every);
  for (let step = 1; step <= count; step += 1) {
    page.now = began + step * every;
    page.machine.pointerMove(
      1,
      at(50, from - speed * step * every),
      page.now,
      false,
    );
  }
  return from - speed * seconds;
}

test('a flick whose moves are closer together than a frame flings as far', () => {
  const speed = 20 / FRAME;
  const flicked = new Played(LONG);
  flicked.flick(20);
  const flickedFrom = flicked.y;
  const flung = flicked.run() - flickedFrom;
  expect(flung).toBeGreaterThan(100);

  const page = new Played(LONG);
  page.press(500);
  moveSteadily(page, 500, speed, 0.04, 0.00025);
  page.release();
  const from = page.y;
  expectClose(from, speed * 0.04 - 8);
  expectClose(page.run() - from, flung);
});

test('a release has the velocity of its last 100 ms', () => {
  const speed = 1200;
  const alone = new Played(LONG);
  alone.press(500);
  moveSteadily(alone, 500, speed, 0.1, 0.004);
  alone.release();

  const crawled = 15;
  const page = new Played(LONG);
  page.press(500);
  const slowed = moveSteadily(page, 500, crawled / 0.3, 0.3, 0.004);
  moveSteadily(page, slowed, speed, 0.1, 0.004);
  page.release();
  expectClose(page.y, alone.y + crawled);
  expectClose(page.run(), alone.run() + crawled);
});

test('a press that stops a settling glide gives no tap and settles again on release', () => {
  const page = pager();
  page.dragBy(60);
  page.frames(3);
  const stoppedAt = page.y;
  expect(stoppedAt).toBeGreaterThan(60);
  expect(stoppedAt).toBeLessThan(100);
  expect(page.press(300)).toStrictEqual(STOPPED);
  page.frame();
  expectClose(page.y, stoppedAt);
  expect(page.release()).toStrictEqual(answer('stopped'));
  expectClose(page.run(), 100);
});

test('a press on a requested glide does not stop it and the tap is delivered', () => {
  const page = new Played(LONG);
  page.command(glide(at(0, 400)));
  page.frames(2);
  expect(page.press(300)).toStrictEqual(TRACKED);
  page.frame();
  expect(page.release()).toStrictEqual(answer());
  expectClose(page.run(), 400);
});

test('the first step of a drag takes a requested glide over', () => {
  const page = new Played(LONG);
  page.command(glide(at(0, 400)));
  page.frames(6);
  const from = page.y;
  page.press(500);
  expect(page.dragTo(482)).toStrictEqual(CONSUMED);
  expectClose(page.y, from + 10);
  page.restThenRelease();
  expect(page.frame()).toBe(false);
  expectClose(page.y, from + 10);
});

test('a quiet release settles on the nearest position', () => {
  for (
    const [travel, landing] of [
      [40, 0],
      [60, 100],
      [140, 100],
      [180, 200],
    ] as const
  ) {
    const page = pager();
    page.dragBy(travel);
    expectClose(page.y, travel);
    page.frames(2);
    // A glide, not a jump.
    expect(Math.abs(page.y - landing)).toBeGreaterThan(0.5);
    expectClose(page.run(), landing);
  }
});

test('a drag back over the seam settles from where it began', () => {
  const page = circle();
  page.dragBy(-60);
  expectClose(page.y, 540);
  expectClose(page.run(), 500);
});

test('a glide crosses the circular seam', () => {
  const page = circle();
  page.command(place(500));
  page.dragBy(60);
  expectClose(page.y, 560);
  while (page.frame()) expect(page.y >= 560 || page.y < 1).toBe(true);
  expectClose(page.y, 0);
  expectClose(page.travelled.y, 100);
  expect(page.ended).toBe(true);
});

test('a container rests only after the finger left and the motion ended', () => {
  const page = new Played(LONG);
  page.press(500);
  page.dragTo(480);
  expect(page.report()).toMatchObject({
    delta: at(0, 12),
    ended: false,
    state: { pressed: true },
  });
  page.now += 5;
  page.machine.advance(page.now);
  expect(page.report()).toBeUndefined();
  page.release();
  expect(page.report()).toMatchObject({
    delta: at(0, 0),
    state: { pressed: false, flung: false, run: 'none', autoScroll: 'off' },
  });
});

test('a drag goes on from an anchoring shift', () => {
  const page = new Played(rows([200, 2000]));
  page.command(place(300));
  page.press(500);
  page.dragTo(480);
  expectClose(page.y, 312);
  page.layout(rows([250, 2000]), shift(50));
  expectClose(page.y, 362);
  page.dragTo(470);
  expectClose(page.y, 372);
});

test('a down whose release was lost ends the press before it', () => {
  const page = pager();
  page.press(500);
  page.dragTo(432);
  page.now += 1;
  // It stops the glide the lost release would have started.
  expect(page.press(500)).toStrictEqual(STOPPED);
  page.release();
  expectClose(page.run(), 100);
});

test('input that is no number changes nothing', () => {
  const page = new Played(LONG);
  page.press(500);
  page.dragTo(NaN);
  expect(page.wheel(0, Infinity)).not.toBe('moved');
  page.dragTo(480);
  expectClose(page.y, 12);
});

test('a cancelled drag flings nothing and settles', () => {
  const page = new Played(LONG);
  page.press(500);
  for (let step = 1; step <= 5; step += 1) page.dragTo(500 - 20 * step);
  expect(page.machine.pointerCancel(1, page.now))
    .toStrictEqual(answer('consumed'));
  expectClose(page.y, 92);
  expect(page.machine.moves()).toBe(false);

  const snapping = pager();
  snapping.press(500);
  snapping.dragTo(422);
  expectClose(snapping.y, 70);
  snapping.machine.pointerCancel(1, snapping.now);
  expectClose(snapping.run(), 100);
});

test('a container removed during a drag ends its motion', () => {
  const flung = new Played(LONG);
  flung.flick(20);
  flung.remove();
  expect(flung.frame()).toBe(false);

  const page = new Played(LONG);
  page.press(500);
  page.dragTo(480);
  page.remove();
  page.dragTo(460);
  page.release();
  expect(page.frame()).toBe(false);
  expect(page.travelled).toStrictEqual(at(0, 0));
});

// A list that scrolls down in a pager of four pages that scrolls across, with
// `scroll-snap-stop: always` on every page.

const LIST = 1;
const PAGER = 2;

function listInAPager(
  list: Partial<BoxNumbers> = {},
  outer: Partial<BoxNumbers> = {},
): Played {
  return new Played(
    box({ size: [100, 900], ...list }),
    box({
      size: [400, 100],
      x: mandatory(stop(0), stop(100), stop(200), stop(300)),
      ...outer,
    }),
  );
}

test('the container that took the drag snaps at its release', () => {
  const page = listInAPager();
  page.drag([15, 0], [30, 0], [45, 0], [60, 0]);
  page.release();
  while (page.frame()) expect(page.offset(PAGER).x).toBeLessThanOrEqual(100);
  expect(page.offset(PAGER)).toStrictEqual(at(100, 0));
  expect(page.offset(LIST)).toStrictEqual(at(0, 0));
});

test('a mostly vertical drag on a list in a pager does not move the pager', () => {
  const page = listInAPager();
  expect(page.drag([10, 20], [40, 60])).toStrictEqual(CONSUMED);
  expect(page.offset(PAGER)).toStrictEqual(at(0, 0));
  expectClose(page.offset(LIST).x, 0);
  expect(page.offset(LIST).y).toBeGreaterThan(50);
});

test('a mostly horizontal drag on a list in a pager turns the pager and leaves the list', () => {
  const page = listInAPager();
  page.drag([20, 10], [80, 40]);
  page.restThenRelease();
  page.run();
  expect(page.offset(PAGER)).toStrictEqual(at(100, 0));
  expect(page.offset(LIST)).toStrictEqual(at(0, 0));
});

test('a locked drag keeps its axis when the finger later moves along the other', () => {
  const page = listInAPager();
  page.drag([0, 20]);
  expectClose(page.offset(LIST).y, 12);
  page.dragOn([60, 20], [90, 30]);
  expect(page.offset(PAGER)).toStrictEqual(at(0, 0));
  expectClose(page.offset(LIST).y, 22);
});

test('a drag with equal travel on both axes locks to the vertical one', () => {
  const page = listInAPager();
  page.drag([20, 20]);
  expect(page.offset(PAGER)).toStrictEqual(at(0, 0));
  expect(page.offset(LIST).y).toBeGreaterThan(0);
});

/** What the slop leaves of a first step of 50 px in both axes together. */
const PAST_SLOP = 0.84;

test('a container that scrolls both axes is dragged freely', () => {
  const page = listInAPager({ size: [900, 900] });
  page.drag([30, 40], [50, 50]);
  expect(page.offset(PAGER)).toStrictEqual(at(0, 0));
  expectClose(page.offset(LIST).x, 30 * PAST_SLOP + 20);
  expectClose(page.offset(LIST).y, 40 * PAST_SLOP + 10);
});

test('a diagonal drag where only one axis can scroll scrolls that axis', () => {
  const fixed = listInAPager({}, { user: '' });
  expect(fixed.drag([40, 30])).toStrictEqual(CONSUMED);
  expect(fixed.offset(PAGER)).toStrictEqual(at(0, 0));
  expectClose(fixed.offset(LIST).y, 30 * PAST_SLOP);

  const short = listInAPager({ size: [100, 100] });
  expect(short.drag([30, 40])).toStrictEqual(CONSUMED);
  expectClose(short.offset(PAGER).x, 30 * PAST_SLOP);
});

test('a locked release flings only the locked axis', () => {
  const page = listInAPager();
  page.drag([10, 20], [25, 40], [40, 60], [55, 80]);
  const releasedAt = page.offset(LIST).y;
  page.release();
  while (page.frame()) expect(page.offset(PAGER)).toStrictEqual(at(0, 0));
  expect(page.offset(LIST).y).toBeGreaterThan(releasedAt + 100);
});

/** A vertical scroll view on a page of a view pager with five pages of 200 px (`web-core-engine/src/lynx/viewpager.rs`). */
function viewPager(outer: Partial<BoxNumbers> = {}): Played {
  return new Played(
    box({ port: [200, 200], size: [200, 1000], user: 'y' }),
    box({
      port: [200, 200],
      size: [1000, 200],
      user: 'x',
      x: mandatory(stop(0), stop(200), stop(400), stop(600), stop(800)),
      ...outer,
    }),
  );
}

test('a viewpager drag returns under half a page and turns past it', () => {
  for (
    const [to, dragged, rest] of [[100, 42, 0], [30, 112, 200]] as const
  ) {
    const page = viewPager();
    page.down(at(150, 50));
    page.moveTo(at(to, 50));
    expectClose(page.offset(PAGER).x, dragged);
    page.restThenRelease();
    page.frames(2);
    // A glide, not a jump.
    expect(Math.abs(page.offset(PAGER).x - rest)).toBeGreaterThan(1);
    page.run();
    expectClose(page.offset(PAGER).x, rest);
    expect(page.offset(LIST)).toStrictEqual(at(0, 0));
  }
});

test('a viewpager flick over a vertical scroller turns exactly one page', () => {
  const page = viewPager();
  page.down(at(190, 50));
  for (const x of [170, 150, 130]) page.moveTo(at(x, 50));
  page.release();
  while (page.frame()) expect(page.offset(PAGER).x).toBeLessThanOrEqual(200);
  expectClose(page.offset(PAGER).x, 200);
});

test('a viewpager at its end does not stretch whether it bounces or not', () => {
  // `bounces` is `overscroll-behavior-x: contain-bounce`, which contains.
  for (const chains of ['xy', 'y'] as const) {
    const page = viewPager({ chains });
    page.down(at(50, 50));
    expect(page.moveTo(at(150, 50)).consumed).toBe(false);
    expect(page.offset(PAGER)).toStrictEqual(at(0, 0));
  }
});

test('a disabled viewpager turns only by a call', () => {
  const page = viewPager({ user: '' });
  page.command({ type: 'place', to: at(400, 0) }, PAGER);
  page.down(at(190, 50));
  page.moveTo(at(30, 50));
  expect(page.offset(PAGER)).toStrictEqual(at(400, 0));
  page.restThenRelease();
  page.command(glide(at(600, 0)), PAGER);
  expect(page.machine.moves()).toBe(true);
  page.run();
  expectClose(page.offset(PAGER).x, 600);
});
