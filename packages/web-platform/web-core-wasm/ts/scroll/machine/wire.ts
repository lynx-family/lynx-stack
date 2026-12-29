// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the document in the engine's Worker and the machine say to each other, as
// flat arrays of numbers. No other file of the page reads or writes them by
// index. The engine's side is `web-core-engine/src/scroll/wire.rs`, and
// `tests/data/ops-v5.bin` and `tests/data/scroll-reports.json` hold both to one
// form.
//
// A container's data and a command are the operands of an op of a flush
// (`../ops.ts`), 32-bit words, a float by its bits.
//
// A container, without its id:
// 0, 1: offset x, y. 2, 3: scrollport width, height. 4, 5: size of the scrolling
// area. 6: flags, 1 and 2 the axes x and y the user can scroll, 4 and 8 those
// that chain, 16 and 32 the circular ones, two bits from bit 6 and two from bit 8
// the capture of x and y (0 `auto`, 1 `nearest`, 2 `nearest-forward`, 3
// `nearest-backward`), 1024 and 2048 an x and a y snap table. Then those tables,
// each: the number of points, flags (1 mandatory, 2 with a period), the period,
// and per point min, max and 1 for `stop`.
//
// A command: 0 id, 1 number, 2 action, 3 and 4 two floats, 5 flags.
// Action 0 shifts by (3, 4). Action 1 places at (3, 4). Action 2 glides to (3, 4),
// flags 1 yields to the pointer and 2 keeps its speed. Action 3 scrolls by itself
// at the rate 3, flags 1 horizontally and 2 to stop at the edge.
//
// The reports of one message are 64-bit floats, which have room for an id and an
// offset alike:
// 0: the number of the last command applied. Then 8 fields for each report:
// 0 id. 1, 2: offset x, y. 3, 4: delta x, y. 5: flags. 6, 7: reach x, y.
// The flags: 1 ended, 2 the user moved it, 4 pressed, 8 flung, 16 it settles,
// 32 it runs to a requested place, 64 an auto-scroll waits, 128 an auto-scroll
// runs.

import type { ScrollAxes, ScrollCapture, Size, Vector } from './area.ts';
import type {
  ScrollAction,
  ScrollCommand,
  ScrollContainer,
  ScrollReport,
  ScrollReports,
} from './data.ts';
import type { SnapTable } from './snap.ts';

const COMMAND_WORDS = 6;

const CAPTURES = [
  'auto',
  'nearest',
  'nearest-forward',
  'nearest-backward',
] as const satisfies ScrollCapture[];

function has(bits: number, at: number): boolean {
  return (bits >> at & 1) !== 0;
}

function axes(bits: number, at: number): ScrollAxes {
  return { x: has(bits, at), y: has(bits, at + 1) };
}

/** Reads words in their order. */
class Words {
  readonly #words: Uint32Array;
  readonly #floats: Float32Array;
  #at = 0;

  constructor(words: Uint32Array) {
    this.#words = words;
    this.#floats = new Float32Array(
      words.buffer,
      words.byteOffset,
      words.length,
    );
  }

  word(): number {
    return this.#next(this.#words);
  }

  float(): number {
    return this.#next(this.#floats);
  }

  vector(): Vector {
    return { x: this.float(), y: this.float() };
  }

  size(): Size {
    return { width: this.float(), height: this.float() };
  }

  snapTable(): SnapTable {
    const count = this.word();
    const flags = this.word();
    const period = this.float();
    const points = [];
    while (points.length < count) {
      points.push({
        min: this.float(),
        max: this.float(),
        stop: this.word() !== 0,
      });
    }
    return {
      points,
      period: has(flags, 1) ? period : undefined,
      mandatory: has(flags, 0),
    };
  }

  #next(numbers: Uint32Array | Float32Array): number {
    const value = numbers[this.#at];
    if (value === undefined) throw new Error('a scroll op is cut short');
    this.#at += 1;
    return value;
  }
}

/** The data of container `id`, or an error when `data` is cut short. */
export function readContainer(id: number, data: Uint32Array): ScrollContainer {
  const words = new Words(data);
  const offset = words.vector();
  const scrollport = words.size();
  const scrollSize = words.size();
  const flags = words.word();
  const area = {
    scrollport,
    scrollSize,
    userScrollable: axes(flags, 0),
    chains: axes(flags, 2),
    circular: axes(flags, 4),
    capture: {
      x: CAPTURES[flags >> 6 & 3]!,
      y: CAPTURES[flags >> 8 & 3]!,
    },
  };
  const x = has(flags, 10) ? words.snapTable() : undefined;
  const y = has(flags, 11) ? words.snapTable() : undefined;
  return { id, data: { area, x, y }, offset };
}

function readAction(
  action: number,
  to: Vector,
  flags: number,
): ScrollAction {
  switch (action) {
    case 0:
      return { type: 'shift', by: to };
    case 1:
      return { type: 'place', to };
    case 2:
      return {
        type: 'glide',
        to,
        yieldsToPointer: has(flags, 0),
        keepsSpeed: has(flags, 1),
      };
    case 3:
      return {
        type: 'auto-scroll',
        rate: to.x,
        horizontal: has(flags, 0),
        stopAtEdge: has(flags, 1),
      };
    default:
      throw new Error(`a scroll command has no action ${String(action)}`);
  }
}

/** The command `command` is, or an error when it is none. */
export function readCommand(command: Uint32Array): ScrollCommand {
  if (command.length < COMMAND_WORDS) {
    throw new Error('a scroll op is cut short');
  }
  const words = new Words(command);
  const id = words.word();
  const number = words.word();
  const action = words.word();
  const to = words.vector();
  return { number, id, action: readAction(action, to, words.word()) };
}

function flagsOf({ ended, userMoved, state }: ScrollReport): number {
  return [
    ended,
    userMoved,
    state.pressed,
    state.flung,
    state.run === 'settles',
    state.run === 'requested',
    state.autoScroll === 'waits',
    state.autoScroll === 'runs',
  ].reduce((flags, set, at) => (set ? flags | 1 << at : flags), 0);
}

/** `reports` as `Engine.adoptScrollReports` reads them. */
export function encodeReports(
  { reports, applied }: ScrollReports,
): Float64Array {
  return new Float64Array([
    applied,
    ...reports.flatMap((report) => {
      const { id, offset, delta, state: { reach } } = report;
      return [
        id,
        offset.x,
        offset.y,
        delta.x,
        delta.y,
        flagsOf(report),
        reach.x,
        reach.y,
      ];
    }),
  ]);
}
