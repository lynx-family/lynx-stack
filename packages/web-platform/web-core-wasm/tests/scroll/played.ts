// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the tests of the scroll machine share: the numbers of a scroll container,
// written by hand as the engine's layout gives them, and a machine that is driven
// on a clock the test sets.
//
// `Played` also does what the document does between two calls: it numbers its
// commands and takes the reports. The rest of a document, the events and what a
// layout settles or anchors, is tested in `web-core-engine`.

import { expect } from '@rstest/core';

import {
  minus,
  plus,
  type ScrollAxes,
  type ScrollCapture,
  type Vector,
  ZERO,
} from '../../ts/scroll/machine/area.ts';
import {
  isMoving,
  type PointerAnswer,
  type ScrollAction,
  type ScrollContainer,
  type ScrollData,
  type ScrollReport,
  type ScrollReports,
  type WheelAnswer,
  type WheelUnit,
} from '../../ts/scroll/machine/data.ts';
import { Machine } from '../../ts/scroll/machine/machine.ts';
import type { SnapPoint, SnapTable } from '../../ts/scroll/machine/snap.ts';

export const FRAME = 1 / 60;

export type AxisNames = '' | 'x' | 'y' | 'xy';

/** Sizes are a width and a height. The user scrolls both axes and both chain, unless it says otherwise. */
export interface BoxNumbers {
  port?: [number, number];
  size: [number, number];
  user?: AxisNames;
  chains?: AxisNames;
  circular?: AxisNames;
  capture?: { x?: ScrollCapture; y?: ScrollCapture };
  x?: SnapTable;
  y?: SnapTable;
}

function axes(names: AxisNames): ScrollAxes {
  return { x: names.includes('x'), y: names.includes('y') };
}

export function box(numbers: BoxNumbers): ScrollData {
  const { port = [100, 100], size, capture } = numbers;
  return {
    area: {
      scrollport: { width: port[0], height: port[1] },
      scrollSize: { width: size[0], height: size[1] },
      userScrollable: axes(numbers.user ?? 'xy'),
      chains: axes(numbers.chains ?? 'xy'),
      circular: axes(numbers.circular ?? ''),
      capture: { x: capture?.x ?? 'auto', y: capture?.y ?? 'auto' },
    },
    x: numbers.x,
    y: numbers.y,
  };
}

export function container(
  id: number,
  data: ScrollData,
  offset: Vector = ZERO,
): ScrollContainer {
  return { id, data, offset };
}

/** A position at `min`, or anywhere from `min` to `max`. */
export function point(min: number, max: number = min): SnapPoint {
  return { min, max, stop: false };
}

/** A position with `scroll-snap-stop: always`. */
export function stop(at: number): SnapPoint {
  return { min: at, max: at, stop: true };
}

export function mandatory(...points: SnapPoint[]): SnapTable {
  return { points, period: undefined, mandatory: true };
}

export function proximity(...points: SnapPoint[]): SnapTable {
  return { ...mandatory(...points), mandatory: false };
}

/** A box of 100 by 100 with `heights` below each other, each a snap area aligned at its start where the box snaps. */
export function rows(
  heights: number[],
  { snaps, stops = false, circular = false }: {
    snaps?: 'mandatory' | 'proximity';
    stops?: boolean;
    circular?: boolean;
  } = {},
): ScrollData {
  const port = 100;
  const total = Math.max(
    heights.reduce((sum, height) => sum + height, 0),
    port,
  );
  const max = circular ? total : total - port;
  let top = 0;
  const points = heights.map((height) => {
    const start = top;
    top += height;
    const end = start + Math.max(height - port, 0);
    return { min: Math.min(start, max), max: Math.min(end, max), stop: stops };
  });
  return box({
    size: [port, total],
    ...(circular ? { circular: 'y', chains: 'x' } : {}),
    ...(snaps === undefined ? {} : {
      y: {
        points,
        period: circular ? total : undefined,
        mandatory: snaps === 'mandatory',
      },
    }),
  });
}

export function at(x: number, y: number): Vector {
  return { x, y };
}

export function shift(y: number): ScrollAction {
  return { type: 'shift', by: at(0, y) };
}

export function place(y: number): ScrollAction {
  return { type: 'place', to: at(0, y) };
}

/** A smooth request. */
export function glide(
  to: Vector,
  { yieldsToPointer = false, keepsSpeed = false }: {
    yieldsToPointer?: boolean;
    keepsSpeed?: boolean;
  } = {},
): ScrollAction {
  return { type: 'glide', to, yieldsToPointer, keepsSpeed };
}

/** Down the page, as `autoScroll` asks for it. */
export function autoScroll(rate: number, stopAtEdge = true): ScrollAction {
  return { type: 'auto-scroll', rate, horizontal: false, stopAtEdge };
}

export function answer(...set: (keyof PointerAnswer)[]): PointerAnswer {
  return {
    tracked: set.includes('tracked'),
    consumed: set.includes('consumed'),
    stopped: set.includes('stopped'),
  };
}

export function expectClose(value: number, expected: number): void {
  expect(Math.abs(value - expected)).toBeLessThan(0.01);
}

/** A machine whose containers, 1 and so on, are over one target, the nearest first. */
export class Played {
  readonly machine: Machine = new Machine(1);
  readonly chain: number[];
  now = 10;
  /** How far container 1 moved by the reports, and whether one of them said `ended`. */
  travelled: Vector = ZERO;
  ended = false;
  #numbered = 0;

  constructor(...boxes: ScrollData[]) {
    this.chain = boxes.map((_, index) => index + 1);
    this.machine.update({
      removed: [],
      containers: boxes.map((data, index) => container(index + 1, data)),
      commands: [],
    });
  }

  offset(id = 1): Vector {
    return this.machine.offset(id);
  }

  get y(): number {
    return this.offset().y;
  }

  /** The document's data of container 1 after a layout, and the commands it gave with it. */
  layout(data: ScrollData, ...actions: ScrollAction[]): void {
    this.#update([container(1, data)], 1, actions);
  }

  command(action: ScrollAction, id = 1): void {
    this.#update([], id, [action]);
  }

  #update(
    containers: ScrollContainer[],
    id: number,
    actions: ScrollAction[],
  ): void {
    const commands = actions.map((action) => {
      this.#numbered += 1;
      return { number: this.#numbered, id, action };
    });
    this.machine.update({ removed: [], containers, commands });
  }

  remove(id = 1): void {
    this.machine.update({ removed: [id], containers: [], commands: [] });
  }

  take(): ScrollReports {
    const taken = this.machine.takeReports();
    for (const { id, delta, ended } of taken.reports) {
      if (id !== 1) continue;
      this.travelled = plus(this.travelled, delta);
      this.ended ||= ended;
    }
    return taken;
  }

  /** The report of container 1 that has not been taken. */
  report(id = 1): ScrollReport | undefined {
    return this.take().reports.find((report) => report.id === id);
  }

  /** Whether container 1 moves by the next report of it. */
  isMoving(): boolean {
    const report = this.report();
    if (report === undefined) throw new Error('nothing is reported');
    return isMoving(report.state);
  }

  down(position: Vector, drags = true): PointerAnswer {
    return this.machine.pointerDown(this.chain, 1, position, this.now, drags);
  }

  moveTo(position: Vector, prevented = false): PointerAnswer {
    this.now += FRAME;
    return this.machine.pointerMove(1, position, this.now, prevented);
  }

  /** A press at `y`; the pointer stays at one x, as `dragTo` does. */
  press(y: number, drags = true): PointerAnswer {
    return this.down(at(50, y), drags);
  }

  dragTo(y: number, prevented = false): PointerAnswer {
    return this.moveTo(at(50, y), prevented);
  }

  /** A drag from (500, 500) by each of `travels`, which count to the left and up. */
  drag(...travels: [number, number][]): PointerAnswer {
    this.down(at(500, 500));
    return this.dragOn(...travels);
  }

  dragOn(...travels: [number, number][]): PointerAnswer {
    let last = answer();
    for (const [x, y] of travels) {
      last = this.moveTo(minus(at(500, 500), at(x, y)));
    }
    return last;
  }

  release(): PointerAnswer {
    return this.machine.pointerUp(1, this.now);
  }

  /** The pointer rests before it goes up, so there is no fling. */
  restThenRelease(): PointerAnswer {
    this.now += 1;
    return this.release();
  }

  /** Scrolls by `travel` and lets go at rest. */
  dragBy(travel: number): void {
    this.press(500);
    this.dragTo(500 - travel - Math.sign(travel) * 8);
    this.restThenRelease();
  }

  /** Five moves by `step` and a release: the first 8 px are the slop. */
  flick(step: number): void {
    this.press(500);
    for (let index = 1; index <= 5; index += 1) {
      this.dragTo(500 - step * index);
    }
    this.release();
  }

  wheel(x: number, y: number, unit: WheelUnit = 'pixel'): WheelAnswer {
    return this.machine.wheel(this.chain, at(x, y), unit, this.now);
  }

  /** One animation frame; whether another is asked for. */
  frame(): boolean {
    this.now += FRAME;
    const moves = this.machine.advance(this.now);
    this.take();
    return moves;
  }

  frames(count: number): void {
    for (let index = 0; index < count; index += 1) this.frame();
  }

  /** Runs until nothing moves. */
  run(): number {
    for (let index = 0; index < 1000; index += 1) {
      if (!this.frame()) return this.y;
    }
    throw new Error(`still moving at ${String(this.y)}`);
  }
}
