// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Flings, glides and auto-scrolls (`ts/scroll/machine/motion.ts`), and what a
// request, the browser and the data of a layout do to one that runs.
//
// The commands beside new data are the ones the document gives with it: a `shift`
// where it kept a snap area or an anchor in its place, or settled the container.

import { expect, test } from '@rstest/core';

import { maxOffset } from '../../ts/scroll/machine/area.ts';
import { flingTravel } from '../../ts/scroll/machine/curves.ts';
import {
  at,
  autoScroll,
  box,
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

function pager(stops = false): Played {
  return new Played(rows(SIX, { snaps: 'mandatory', stops }));
}

function circle(): Played {
  return new Played(rows(SIX, { snaps: 'mandatory', circular: true }));
}

test('a flick goes on after its release and comes to rest', () => {
  const page = new Played(LONG);
  page.flick(20);
  const releasedAt = page.y;
  expectClose(releasedAt, 92);
  expect(page.frame()).toBe(true);
  const first = page.y - releasedAt;
  page.frame();
  const second = page.y - releasedAt - first;
  expect(first).toBeGreaterThan(second);
  expect(second).toBeGreaterThan(0);
  const travel = page.run() - releasedAt;
  expect(Math.abs(travel - flingTravel(20 / (1000 / 60)))).toBeLessThan(1.5);
});

test('a fling ends at the same place whatever the frame rate', () => {
  const landing = (interval: number): number => {
    const page = new Played(LONG);
    page.flick(20);
    while (page.machine.advance(page.now)) page.now += interval;
    return page.y;
  };
  expect(Math.abs(landing(1 / 30) - landing(1 / 240))).toBeLessThan(1.5);
});

test('a pointer that rested before its release leaves no fling', () => {
  const page = new Played(LONG);
  page.press(500);
  page.dragTo(480);
  page.dragTo(460);
  page.restThenRelease();
  expect(page.frame()).toBe(false);
  expectClose(page.y, 32);
});

test('a fling into an edge stops there', () => {
  const page = new Played(rows([250]));
  page.flick(20);
  expectClose(page.run(), 150);
});

test('a flick lands on a position and passes no always stop', () => {
  const free = pager();
  free.flick(20);
  const landing = free.run();
  expectClose(landing % 100, 0);
  expect(landing).toBeGreaterThan(200);

  const stopping = pager(true);
  stopping.flick(20);
  expectClose(stopping.run(), 100);
});

test('a flick on a pager never goes past its landing', () => {
  const page = pager();
  page.flick(8);
  let previous = page.y;
  while (page.frame()) {
    expect(page.y).toBeGreaterThanOrEqual(previous);
    expect(page.y).toBeLessThanOrEqual(300);
    previous = page.y;
  }
  expectClose(page.y, 300);
});

test('an instant request ends a fling and during a drag the drag goes on from it', () => {
  const page = new Played(LONG);
  page.flick(20);
  page.frame();
  page.command(place(1000));
  expectClose(page.y, 1000);
  expect(page.frame()).toBe(false);

  page.press(500);
  page.dragTo(482);
  expectClose(page.y, 1010);
  page.command(place(2000));
  expect(page.dragTo(472).consumed).toBe(true);
  expectClose(page.y, 2010);
});

test('an instant request on a snapping container leaves the settling to the document', () => {
  const page = pager();
  page.command(place(140));
  expect(page.y).toBe(140);
  expect(page.frame()).toBe(false);
  page.command(shift(-40));
  expect(page.y).toBe(100);
  // The document made both moves itself, so no report names them.
  expect(page.travelled).toStrictEqual(at(0, 0));
});

test('a smooth request glides to the position nearest its target', () => {
  const page = pager();
  page.command(glide(at(0, 260)));
  expect(page.y).toBe(0);
  expect(page.frame()).toBe(true);
  page.frame();
  expect(page.y).toBeGreaterThan(0);
  expect(page.y).toBeLessThan(300);
  expectClose(page.run(), 300);
});

test('a repeated smooth request to where the container glides keeps the glide', () => {
  const after = (again: boolean): number => {
    const page = new Played(LONG);
    page.command(glide(at(0, 400)));
    for (let index = 0; index < 5; index += 1) {
      page.frame();
      if (again) page.command(glide(at(0, 400)));
    }
    return page.y;
  };
  expectClose(after(true), after(false));
});

test('a smooth request to the end given again on every frame arrives there', () => {
  const port = Math.fround(200.3333);
  const size = Math.fround(1333.6667);
  const data = box({ port: [100, port], size: [100, size] });
  // The end the document computes, which the exact one lies before.
  const end = Math.fround(size - port);
  expect(size - port).toBeLessThan(end);
  expect(maxOffset(data.area).y).toBe(end);
  const page = new Played(data);
  for (let index = 0; index < 120; index += 1) {
    page.command(glide(at(0, end)));
    page.frame();
  }
  expect(page.y).toBe(end);
});

test('a request for the target a shift moved keeps the glide', () => {
  const target = Math.fround(1000.1);
  const by = Math.fround(33.3);
  const sum = Math.fround(target + by);
  expect(target + by).not.toBe(sum);
  const after = (again: boolean): number => {
    const page = new Played(LONG);
    page.command(glide(at(0, target)));
    page.frames(6);
    page.command(shift(by));
    if (again) page.command(glide(at(0, sum)));
    page.frame();
    return page.y;
  };
  expect(after(true)).toBe(after(false));
});

test('a request that yields to a pointer is dropped under a finger', () => {
  const page = pager();
  const yielding = glide(at(0, 300), { yieldsToPointer: true });
  page.press(500);
  page.dragTo(480);
  page.command(yielding);
  page.restThenRelease();
  expectClose(page.run(), 0);
  page.command(yielding);
  expectClose(page.run(), 300);
});

test('a smooth request counts as moving, and one that yields gives way to it', () => {
  const page = new Played(LONG);
  page.command(glide(at(0, 700)));
  expect(page.machine.moves()).toBe(true);
  page.command(glide(at(0, 100), { yieldsToPointer: true }));
  expect(page.report()).toMatchObject({
    state: { run: 'requested', reach: at(0, 700) },
  });
  expectClose(page.run(), 700);
});

test('a smooth request on a circular axis goes the shorter way', () => {
  const page = circle();
  page.command(glide(at(0, 500)));
  page.frames(2);
  expect(page.y).toBeGreaterThan(500);
  expectClose(page.run(), 500);
  expectClose(page.travelled.y, -100);
});

test('a fling on a circular axis runs past the end', () => {
  const page = new Played(rows([300], { circular: true }));
  page.flick(20);
  page.run();
  const travelled = page.travelled.y;
  expect(travelled).toBeGreaterThan(600);
  expect(Math.abs(travelled % 300 - page.y)).toBeLessThan(0.1);
});

test('an adopted move stops the motion', () => {
  const fling = new Played(LONG);
  fling.flick(20);
  fling.frame();
  fling.machine.adoptOffset(1, fling.offset(), true);
  // The browser says what the page wrote: no move.
  expect(fling.frame()).toBe(true);
  fling.machine.adoptOffset(1, at(0, 700), true);
  expect(fling.frame()).toBe(false);
  expectClose(fling.y, 700);

  const snapping = pager();
  snapping.command(glide(at(0, 500)));
  snapping.frame();
  snapping.machine.adoptOffset(1, at(0, 20), false);
  snapping.machine.advance(snapping.now);
  expectClose(snapping.y, 20);
  snapping.machine.adoptOffset(1, at(0, 30), false);
  snapping.machine.adoptOffset(1, at(0, 30), true);
  expectClose(snapping.run(), 100);
});

test('a move the browser made is reported once and its echo is not', () => {
  const page = new Played(rows([1000]));
  const reports = [false, false, true, true].flatMap((atRest) => {
    page.machine.adoptOffset(1, at(0, 40), atRest);
    return page.take().reports;
  });
  expect(reports.map(({ delta }) => delta.y).filter((by) => by !== 0))
    .toStrictEqual([40]);
  expect(page.offset()).toStrictEqual(at(0, 40));
  expect(page.machine.moves()).toBe(false);
});

test('an auto-scroll moves at its rate and ends on its edge', () => {
  const page = new Played(rows([200]));
  page.command(autoScroll(60));
  page.frame();
  const start = page.now;
  page.frames(30);
  expect(Math.abs(page.y - (page.now - start) * 60)).toBeLessThanOrEqual(1.1);
  expectClose(page.run(), 100);
  expect(page.ended).toBe(true);
});

test('an auto-scroll that does not stop waits at its edge for a longer range', () => {
  const page = new Played(rows([120]));
  page.command(autoScroll(600, false));
  expectClose(page.run(), 20);
  page.layout(rows([200]));
  expect(page.machine.moves()).toBe(true);
  expectClose(page.run(), 100);
});

test('an auto-scroll that starts on its edge ends there', () => {
  const page = new Played(rows([200]));
  page.command(place(100));
  page.command(autoScroll(60));
  page.frames(2);
  expect(page.machine.moves()).toBe(false);
  page.layout(rows([300]));
  expect(page.run()).toBe(100);
});

test('an auto-scroll yields to a drag and goes on after it', () => {
  const page = new Played(LONG);
  page.command(autoScroll(60));
  page.frames(10);
  expect(page.press(500).stopped).toBe(false);
  page.dragTo(480);
  const held = page.y;
  page.frames(10);
  expectClose(page.y, held);
  page.restThenRelease();
  page.frames(10);
  expect(page.y).toBeGreaterThan(held);
  page.command(autoScroll(0));
  expect(page.frame()).toBe(false);
});

test('an auto-scroll counts as moving until it is ended', () => {
  const page = new Played(LONG);
  page.command(autoScroll(60, false));
  expect(page.isMoving()).toBe(true);
  page.command(autoScroll(0, false));
  expect(page.isMoving()).toBe(false);
});

test('a layout moves a container with its area by a shift, which no report names', () => {
  const page = pager();
  page.command(place(200));
  page.take();
  page.layout(
    rows([150, 100, 100, 100, 100, 100], { snaps: 'mandatory' }),
    shift(50),
  );
  expectClose(page.y, 250);
  expect(page.report()).toBeUndefined();
  // The area is taken away, and another is nearest.
  page.layout(
    rows([60, 100, 100, 100, 100], { snaps: 'mandatory' }),
    shift(-90),
  );
  expectClose(page.y, 160);
  expect(page.frame()).toBe(false);
});

test('new snap positions alone move no container', () => {
  const resting = new Played(rows(SIX));
  resting.command(place(140));
  resting.layout(rows(SIX, { snaps: 'mandatory' }));
  expect(resting.y).toBe(140);
  expect(resting.frame()).toBe(false);

  // Nor one that something moves, whose motion then ends on them.
  const page = pager();
  const longer = rows([100, 100, 100, 100, 100, 120], { snaps: 'mandatory' });
  page.press(500);
  page.dragTo(462);
  page.layout(longer);
  expectClose(page.y, 30);
  page.restThenRelease();
  page.frames(2);
  const gliding = page.y;
  page.layout(rows(SIX, { snaps: 'mandatory' }));
  expectClose(page.y, gliding);
  expectClose(page.run(), 0);
  page.command(autoScroll(60));
  page.frames(20);
  const scrolling = page.y;
  expect(scrolling).toBeGreaterThan(0);
  page.layout(longer);
  expectClose(page.y, scrolling);
});

test('an anchoring shift moves a fling and a glide target', () => {
  const page = new Played(rows([200, 2000]));
  page.command(place(300));
  page.command(glide(at(0, 800)));
  page.frames(2);
  const before = page.y;
  page.layout(rows([250, 2000]), shift(50));
  expectClose(page.y, before + 50);
  // A shift is no travel.
  expect(page.report()?.delta ?? at(0, 0)).toStrictEqual(at(0, 0));
  expectClose(page.run(), 850);

  const landing = (shifts: boolean): number => {
    const fling = new Played(rows([200, 4000]));
    fling.command(place(300));
    fling.flick(20);
    fling.frame();
    if (shifts) fling.layout(rows([250, 4000]), shift(50));
    return fling.run();
  };
  expectClose(landing(true), landing(false) + 50);
});

test('a range that shrinks ends a glide at its new end', () => {
  const page = new Played(rows([1000]));
  page.command(glide(at(0, 900)));
  page.frame();
  page.layout(rows([300]));
  expectClose(page.run(), 200);
});

test('a viewpager resized at rest stays on its page', () => {
  const pages = (width: number): ReturnType<typeof box> =>
    box({
      port: [width, 200],
      size: [width * 5, 200],
      user: 'x',
      x: mandatory(...[0, 1, 2, 3, 4].map((page) => stop(page * width))),
    });
  const page = new Played(pages(200));
  page.command({ type: 'place', to: at(400, 0) });
  page.layout(pages(300), { type: 'shift', by: at(200, 0) });
  expect(page.offset()).toStrictEqual(at(600, 0));
  expect(page.machine.moves()).toBe(false);
});

// A list of 40 cells of 50 px in a box of 200 px on its way to the cell 30, which
// the document aims at again when a layout moved it.

const LIST = box({ port: [100, 200], size: [100, 2000], user: 'y' });

function reaim(y: number): ReturnType<typeof glide> {
  return glide(at(0, y), { keepsSpeed: true });
}

test('a reaimed list scroll keeps its speed and ends on its cell', () => {
  const page = new Played(LIST);
  page.command(glide(at(0, 1500)));
  page.frames(6);
  const before = page.y;
  page.frame();
  const from = page.y;
  const step = from - before;
  expect(step).toBeGreaterThan(5);
  page.layout(
    box({ port: [100, 200], size: [100, 2050], user: 'y' }),
    reaim(1550),
  );
  expectClose(page.y, from);
  page.frame();
  expect(page.y - from).toBeGreaterThan(step * 0.6);
  expectClose(page.run(), 1550);
});

test('a press leaves a list scroll running and a drag ends it', () => {
  const page = new Played(LIST);
  page.command(glide(at(0, 1500)));
  page.frames(4);
  const pressed = page.down(at(50, 100));
  expect(pressed.tracked).toBe(true);
  expect(pressed.stopped).toBe(false);
  page.command(reaim(1510));
  page.frame();
  expect(page.machine.moves()).toBe(true);
  expect(page.moveTo(at(50, 60)).consumed).toBe(true);
  // What ends the document's target: the report says that the user moved it.
  expect(page.report()).toMatchObject({ userMoved: true });
  const dragged = page.y;
  page.restThenRelease();
  expectClose(page.run(), dragged);
});

test('the user moving a list on its way is reported, and a frame of the way is not', () => {
  const page = new Played(LIST);
  page.command(glide(at(0, 1500)));
  page.now += FRAME;
  page.machine.advance(page.now);
  page.now += FRAME;
  page.machine.advance(page.now);
  expect(page.report()?.userMoved).toBe(false);
  page.machine.adoptOffset(1, at(0, 300), true);
  expect(page.report()).toMatchObject({
    userMoved: true,
    offset: at(0, 300),
    state: { run: 'none' },
  });
});
