// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The flat forms of `ts/scroll/machine/wire.ts`. The writers of the ops and the
// reader of the reports below follow the layout at the head of that file, as the
// engine's do, so every field and every flag is read back. What the engine really
// writes is in `tests/data/ops-v5.bin` (`tests/runtime/ops.test.ts`).
//
// `tests/data/scroll-reports.json` holds messages of reports as named fields and
// as the array they are sent as.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from '@rstest/core';

import {
  AXES,
  type ScrollAxes,
  type ScrollCapture,
} from '../../ts/scroll/machine/area.ts';
import {
  isMoving,
  type ScrollAction,
  type ScrollCommand,
  type ScrollContainer,
  type ScrollReport,
  type ScrollReports,
} from '../../ts/scroll/machine/data.ts';
import type { SnapTable } from '../../ts/scroll/machine/snap.ts';
import {
  encodeReports,
  readCommand,
  readContainer,
} from '../../ts/scroll/machine/wire.ts';
import { at, type AxisNames, box, container } from './played.ts';

const FIXTURE = path.resolve(
  import.meta.dirname,
  '../data/scroll-reports.json',
);

const CAPTURES: ScrollCapture[] = [
  'auto',
  'nearest',
  'nearest-forward',
  'nearest-backward',
];

/** `flags` as the bits of a word, the first of them the lowest. */
function bits(...flags: boolean[]): number {
  return flags.reduce((word, set, at) => word + (set ? 2 ** at : 0), 0);
}

/** The bits of `value` as a 32-bit float. */
function float(value: number): number {
  return new Uint32Array(new Float32Array([value]).buffer)[0] ?? 0;
}

function tableWords(table: SnapTable | undefined): number[] {
  if (table === undefined) return [];
  const { points, period, mandatory } = table;
  return [
    points.length,
    bits(mandatory, period !== undefined),
    float(period ?? 0),
    ...points.flatMap(({ min, max, stop }) => [
      float(min),
      float(max),
      bits(stop),
    ]),
  ];
}

function containerWords({ data, offset }: ScrollContainer): number[] {
  const { area, x, y } = data;
  const both = (axes: ScrollAxes): boolean[] => [axes.x, axes.y];
  const flags = bits(
    ...[area.userScrollable, area.chains, area.circular].flatMap(both),
  )
    + CAPTURES.indexOf(area.capture.x) * 64
    + CAPTURES.indexOf(area.capture.y) * 256
    + (x === undefined ? 0 : 1024)
    + (y === undefined ? 0 : 2048);
  return [
    offset.x,
    offset.y,
    area.scrollport.width,
    area.scrollport.height,
    area.scrollSize.width,
    area.scrollSize.height,
  ].map(float).concat(flags, tableWords(x), tableWords(y));
}

/** `count` positions whose numbers a 32-bit float holds. */
function table(
  count: number,
  period: number | undefined,
  mandatory: boolean,
): SnapTable {
  const points = [0, 100.25, 200.5].slice(0, count);
  return {
    points: points.map((min, index) => ({
      min,
      max: min + 7.5,
      stop: index === 1,
    })),
    period,
    mandatory,
  };
}

test('a container is read back as it was written', () => {
  const areas: [
    AxisNames,
    AxisNames,
    AxisNames,
    ScrollCapture,
    ScrollCapture,
  ][] = [
    ['x', 'y', '', 'auto', 'nearest'],
    ['y', '', 'x', 'nearest-forward', 'nearest-backward'],
    ['', 'x', 'y', 'nearest-backward', 'auto'],
    ['', '', '', 'auto', 'auto'],
  ];
  const tables: [SnapTable | undefined, SnapTable | undefined][] = [
    [undefined, undefined],
    [table(3, undefined, true), undefined],
    [undefined, table(1, 400.5, false)],
    [table(0, undefined, false), table(2, 12, true)],
  ];
  for (const [user, chains, circular, captureX, captureY] of areas) {
    for (const [x, y] of tables) {
      const data = box({
        port: [100.25, 60.5],
        size: [300, 960.125],
        user,
        chains,
        circular,
        capture: { x: captureX, y: captureY },
        ...(x === undefined ? {} : { x }),
        ...(y === undefined ? {} : { y }),
      });
      const sent = container(7, data, at(0.125, 33.5));
      const words = Uint32Array.from(containerWords(sent));
      expect(readContainer(7, words)).toStrictEqual(sent);
      expect(() => readContainer(7, words.subarray(0, -1))).toThrow(
        'cut short',
      );
    }
  }
});

function commandWords({ id, number, action }: ScrollCommand): Uint32Array {
  const words = (
    kind: number,
    { x, y }: { x: number; y: number },
    ...flags: boolean[]
  ): Uint32Array =>
    Uint32Array.of(id, number, kind, float(x), float(y), bits(...flags));
  switch (action.type) {
    case 'shift':
      return words(0, action.by);
    case 'place':
      return words(1, action.to);
    case 'glide':
      return words(2, action.to, action.yieldsToPointer, action.keepsSpeed);
    case 'auto-scroll':
      return words(3, at(action.rate, 0), action.horizontal, action.stopAtEdge);
  }
}

test('a command is read back as it was written', () => {
  const to = at(-1.125, 900.75);
  const flags = [[false, false], [true, false], [false, true], [
    true,
    true,
  ]] as const;
  const actions: ScrollAction[] = [
    { type: 'shift', by: to },
    { type: 'place', to },
    ...flags.flatMap(([first, second]): ScrollAction[] => [
      { type: 'glide', to, yieldsToPointer: first, keepsSpeed: second },
      {
        type: 'auto-scroll',
        rate: -60.5,
        horizontal: first,
        stopAtEdge: second,
      },
    ]),
  ];
  for (const action of actions) {
    const command = { number: 0xffff_ffff, id: 3, action };
    const words = commandWords(command);
    expect(readCommand(words)).toStrictEqual(command);
    expect(() => readCommand(words.subarray(1))).toThrow('cut short');
  }
  expect(() => readCommand(Uint32Array.of(0, 1, 4, 0, 0, 0))).toThrow(
    'action 4',
  );
});

/** Every state a report can have, each with every pair of `ended` and `userMoved`. */
function everyReport(): ScrollReport[] {
  const has = (word: number, bit: number): boolean => (word >> bit & 1) !== 0;
  const reports: ScrollReport[] = [];
  for (const run of ['none', 'settles', 'requested'] as const) {
    for (const autoScroll of ['off', 'waits', 'runs'] as const) {
      for (let word = 0; word < 16; word += 1) {
        reports.push({
          id: 0xffff_ffff - word,
          offset: at(0.1, 1234.567),
          delta: at(-0.3, 1 / 3),
          ended: has(word, 0),
          userMoved: has(word, 1),
          state: {
            pressed: has(word, 2),
            flung: has(word, 3),
            run,
            autoScroll,
            reach: at(12.7, -9.9),
          },
        });
      }
    }
  }
  return reports;
}

test('reports are written as they are read', () => {
  const reports = everyReport();
  const fields = encodeReports({ reports, applied: 0xffff_ffff });
  expect(fields).toHaveLength(1 + 8 * reports.length);
  expect(fields[0]).toBe(0xffff_ffff);
  for (const [index, report] of reports.entries()) {
    const { id, offset, delta, state } = report;
    const flags = bits(
      report.ended,
      report.userMoved,
      state.pressed,
      state.flung,
      state.run === 'settles',
      state.run === 'requested',
      state.autoScroll === 'waits',
      state.autoScroll === 'runs',
    );
    const points = [offset, delta, state.reach].map((vector) =>
      AXES.map((axis) => vector[axis])
    );
    const [offsets = [], deltas = [], reach = []] = points;
    expect([...fields.subarray(1 + 8 * index, 9 + 8 * index)])
      .toStrictEqual([id, ...offsets, ...deltas, flags, ...reach]);
    // The flags of a container that moves: all but the first two and `waits`.
    expect((flags & 0xbc) !== 0).toBe(isMoving(state));
  }
});

test('the messages of the fixture are written as it says', () => {
  const fixture = JSON.parse(
    readFileSync(FIXTURE, 'utf8'),
  ) as { reports: ScrollReports; fields: number[] }[];
  expect(fixture.length).toBeGreaterThan(0);
  for (const { reports, fields } of fixture) {
    expect([...encodeReports(reports)]).toStrictEqual(fields);
  }
});
