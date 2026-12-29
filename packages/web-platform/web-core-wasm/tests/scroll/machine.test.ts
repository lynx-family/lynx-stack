// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What an update does to a machine that has input or motion
// (`ts/scroll/machine/machine.ts`): the order in it, and commands the document gave
// before it knew of a report. The document's half of those, which moves an early
// report by a later command, is tested in `web-core-engine`.

import { expect, test } from '@rstest/core';

import {
  at,
  autoScroll,
  box,
  container,
  expectClose,
  glide,
  mandatory,
  place,
  Played,
  point,
  rows,
  shift,
  stop,
} from './played.ts';

const LONG = rows([5000]);
const RANGE = rows([1100]);

test('a listed container removed during a press is skipped', () => {
  const page = new Played(RANGE, RANGE);
  page.press(500);
  page.dragTo(482);
  expect(page.offset(1)).toStrictEqual(at(0, 10));
  page.remove(1);
  page.dragTo(462);
  expect(page.offset(2)).toStrictEqual(at(0, 20));
  // Nothing is said of the removed one.
  expect(page.take().reports.map(({ id }) => id)).toStrictEqual([2]);
});

test('a shift moves where a hold started', () => {
  // From 50 to 60 a release passes no stop; from 0 it would pass the one at 30.
  const page = new Played(
    box({ size: [100, 1100], y: mandatory(point(0), stop(30), point(80)) }),
  );
  page.press(500);
  page.dragTo(482);
  page.take();
  page.command(shift(50));
  expect(page.offset()).toStrictEqual(at(0, 60));
  // A shift is no movement to report.
  expect(page.take()).toStrictEqual({ applied: 1, reports: [] });
  page.restThenRelease();
  expectClose(page.run(), 80);
});

test('a place is where a hold starts again', () => {
  // From 50 a release at 60 passes no stop.
  const page = new Played(
    box({ size: [100, 1100], y: mandatory(point(0), stop(30), point(80)) }),
  );
  page.press(500);
  page.dragTo(490);
  page.command(place(50));
  page.dragTo(480);
  expect(page.offset()).toStrictEqual(at(0, 60));
  page.restThenRelease();
  expectClose(page.run(), 80);
});

test('a shift moves where a glide ends', () => {
  const page = new Played(RANGE);
  page.command(glide(at(0, 400)));
  page.machine.advance(0);
  page.machine.advance(0.05);
  const reach = page.report()?.state.reach.y ?? 0;
  expect(reach).toBeGreaterThan(0);
  expect(page.y + reach).toBeCloseTo(400, 9);
  page.command(shift(50));
  // The way left is the same, or there would be a report that says otherwise.
  expect(page.take()).toStrictEqual({ applied: 2, reports: [] });
  expect(page.y + reach).toBeCloseTo(450, 9);
  while (page.machine.advance(10));
  expect(page.take()).toMatchObject({
    applied: 2,
    reports: [{ offset: at(0, 450), ended: true }],
  });
});

test('an update clamps once after its commands', () => {
  const page = new Played(RANGE);
  page.command(place(900));
  page.layout(rows([400]), shift(-650));
  expect(page.offset()).toStrictEqual(at(0, 250));
});

test('a command for a container that is gone is still confirmed', () => {
  const page = new Played();
  page.machine.update({
    removed: [],
    containers: [],
    commands: [{ number: 7, id: 1, action: shift(1) }],
  });
  expect(page.take()).toStrictEqual({ applied: 7, reports: [] });
});

/** A container the user has dragged by `travel` and still holds. */
function dragged(travel: number, data = LONG): Played {
  const page = new Played(data);
  page.press(500);
  page.dragTo(492 - travel);
  return page;
}

test('a report made before a shift is moved by it', () => {
  const page = dragged(40);
  expect(page.report()).toMatchObject({ offset: at(0, 40), delta: at(0, 40) });
  page.command(shift(25));
  expect(page.offset()).toStrictEqual(at(0, 65));
  // The document has added the shift to the first report itself.
  expect(page.take()).toStrictEqual({ applied: 1, reports: [] });
});

test('a report made before a place does not move the container back', () => {
  const page = dragged(40);
  page.take();
  page.command(place(700));
  page.dragTo(442);
  // The press goes on, and only its own step is travel.
  expect(page.report()).toMatchObject({
    delta: at(0, 10),
    state: { pressed: true },
  });
  expect(page.offset()).toStrictEqual(at(0, 710));
});

test('a move the user made before a request does not end its aim', () => {
  const page = dragged(40);
  expect(page.take()).toMatchObject({
    applied: 0,
    reports: [{ userMoved: true }],
  });
  page.command(place(700));
  page.dragTo(442);
  // The number tells the document which side of its request the move is on.
  expect(page.take()).toMatchObject({
    applied: 1,
    reports: [{ userMoved: true }],
  });
});

test('a range that shrank and grew before the machine heard of it still clamps', () => {
  const page = dragged(400, rows([600]));
  expect(page.offset()).toStrictEqual(at(0, 400));
  // The data is what it was, and the document commands the clamp.
  page.layout(rows([600]), shift(-300));
  expect(page.offset()).toStrictEqual(at(0, 100));
});

test('a container without a box for one layout starts again', () => {
  const page = dragged(40);
  page.command(autoScroll(60, false));
  page.layout(LONG, place(0), autoScroll(0, false));
  expect(page.offset()).toStrictEqual(at(0, 0));
  page.machine.pointerCancel(1, page.now);
  // The auto-scroll is gone as well.
  expect(page.machine.moves()).toBe(false);
});

test('a container that is none for one layout keeps its offset', () => {
  const page = dragged(40);
  page.machine.pointerCancel(1, page.now);
  page.command(glide(at(0, 700)));
  page.layout(LONG, place(40));
  expect(page.offset()).toStrictEqual(at(0, 40));
  // The glide is gone.
  expect(page.machine.moves()).toBe(false);
});

test('a known container keeps its offset and a new one starts at the one it is given', () => {
  const page = new Played(RANGE);
  page.machine.update({
    removed: [],
    containers: [
      container(1, RANGE, at(0, 30)),
      container(2, RANGE, at(0, 30)),
    ],
    commands: [],
  });
  expect(page.offset(1)).toStrictEqual(at(0, 0));
  expect(page.offset(2)).toStrictEqual(at(0, 30));
  expect(page.take().reports).toStrictEqual([]);
});
