// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The scroll machine as `ts/scroll/driver.ts` uses it
// (`ts/scroll/machine/scroll-machine.ts`): what a commit answers, and when there is
// something to send.

import { expect, test } from '@rstest/core';

import { ScrollMachine } from '../../ts/scroll/machine/scroll-machine.ts';
import { answer, at, box, container, place } from './played.ts';

function stage(
  machine: ScrollMachine,
  id: number,
  y: number,
  range: number,
): void {
  const data = box({ size: [100, 100 + range] });
  machine.stageContainer(container(id, data, at(0, y)));
}

test('a commit names the containers whose offset is to be written', () => {
  const machine = new ScrollMachine(1);
  stage(machine, 1, 0, 400);
  stage(machine, 2, 30, 400);
  stage(machine, 3, 0, 400);
  machine.stageCommand({ number: 1, id: 3, action: place(50) });
  expect(machine.commit()).toStrictEqual([2, 3]);
  expect(machine.offset(3)).toStrictEqual(at(0, 50));
  stage(machine, 2, 0, 400);
  stage(machine, 3, 0, 20);
  // 3 is clamped; 2 stays.
  expect(machine.commit()).toStrictEqual([3]);
  expect(machine.offset(2)).toStrictEqual(at(0, 30));
  machine.stageRemoved(2);
  stage(machine, 2, 30, 400);
  // Another element with the same offset.
  expect(machine.commit()).toStrictEqual([2]);
  machine.stageRemoved(2);
  expect(machine.commit()).toStrictEqual([]);
  expect(machine.offset(2)).toStrictEqual(at(0, 0));
  expect(machine.commit()).toStrictEqual([]);
});

test('reports are there for a move and for a command alone', () => {
  const machine = new ScrollMachine(1);
  stage(machine, 1, 0, 400);
  machine.commit();
  expect(machine.takeNews()).toBeUndefined();
  machine.stageCommand({ number: 1, id: 0xffff_ffff, action: place(5) });
  machine.commit();
  expect(machine.takeNews()).toStrictEqual({ applied: 1, reports: [] });
  expect(machine.takeNews()).toBeUndefined();
  machine.adoptOffset(1, at(0, 40), true);
  const taken = machine.takeNews();
  expect(taken?.applied).toBe(1);
  expect(taken?.reports).toHaveLength(1);
  expect(taken?.reports[0]).toMatchObject({
    offset: at(0, 40),
    userMoved: true,
  });
  expect(machine.takeNews()).toBeUndefined();
});

test('input is answered with what it did', () => {
  const machine = new ScrollMachine(1);
  stage(machine, 1, 0, 400);
  machine.commit();
  expect(machine.pointerDown([], 7, at(50, 90), 0, true))
    .toStrictEqual(answer());
  expect(machine.pointerDown([1], 7, at(50, 90), 0, false))
    .toStrictEqual(answer());
  expect(machine.pointerDown([1], 7, at(50, 90), 0, true))
    .toStrictEqual(answer('tracked'));
  expect(machine.pointerMove(7, at(50, 60), 0.02, false))
    .toStrictEqual(answer('tracked', 'consumed'));
  expect(machine.pointerMove(7, at(50, 30), 0.04, false))
    .toStrictEqual(answer('tracked', 'consumed'));
  expect(machine.pointerUp(7, 0.05)).toStrictEqual(answer('consumed'));
  // A fling.
  expect(machine.moves()).toBe(true);
  expect(machine.advance(0.06)).toBe(true);
  expect(machine.pointerDown([1], 8, at(50, 90), 0.07, true))
    .toStrictEqual(answer('tracked', 'stopped'));
  expect(machine.pointerCancel(8, 0.08)).toStrictEqual(answer('stopped'));
  expect(machine.moves()).toBe(false);
  expect(machine.advance(0.09)).toBe(false);

  expect(machine.wheel([], at(0, 10), 'pixel', 1)).toBe('no-container');
  expect(machine.wheel([1], at(0, 1), 'line', 1)).toBe('moved');
  expect(machine.wheel([1], at(0, 9), 'page', 1)).toBe('moved');
  expect(machine.offset(1)).toStrictEqual(at(0, 400));
  expect(machine.wheel([1], at(0, 1), 'pixel', 1)).toBe('at-rest');
});

test('a circular axis has a period', () => {
  const machine = new ScrollMachine(1);
  const data = box({
    port: [100, 50],
    size: [300, 50],
    user: '',
    chains: '',
    circular: 'xy',
  });
  machine.stageContainer(container(1, data));
  machine.commit();
  expect(machine.wrapPeriod(1, 'x')).toBe(300);
  expect(machine.wrapPeriod(1, 'y')).toBeUndefined();
  expect(machine.wrapPeriod(2, 'x')).toBeUndefined();
});
