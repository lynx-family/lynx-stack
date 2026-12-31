// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A `<list>` of 10,000 rows in a window of four (`web-core-wasm-long-list*`). The
// engine has the place of every row and the page has the elements of the built
// ones alone, so a scroll goes to rows that were not there as it began. Each test
// states where it ends and which rows are in the window then, each drawn where
// the engine has it and with its contents.

import { expect } from '../../fixtures.js';
import { scrollingBrowser } from './support/browser.js';
import { type CardView, test as base } from './support/card-view.js';
import { desktop } from './support/input.js';
import { boxOf, listRows } from './support/list-rows.js';

const ROWS = 10_000;
/** The size of a row, and its estimate. */
const ROW = 100;
const WINDOW = 400;
/** Over the number of rows built around a window of four, and far under the number of all. */
const FEW = 60;

// A smooth scroll is asserted, which the suite's browser does not animate.
const test = base.extend({ browser: scrollingBrowser(1) });

test.use({ ...desktop, hasTouch: true });

interface Shown {
  row: number;
  top: number;
  /** Whether it is drawn where the engine has it. */
  inPlace: boolean;
  /** Whether what the card puts in it is drawn, as tall as it. */
  filled: boolean;
}

/** The rows of the list in its window. */
const shown = async (card: CardView): Promise<Shown[]> =>
  (await listRows(card, '#list')).flatMap((row, at) => {
    const [, top, , height] = boxOf(row);
    if (top >= WINDOW || top + height <= 0) return [];
    return [{
      row: at,
      top,
      inPlace: String(row.drawn) === String(row.laidOut),
      filled: row.cell === height,
    }];
  });

const rowsAt = (top: number): Shown[] =>
  [0, 1, 2, 3].map((at) => ({
    row: top / ROW + at,
    top: at * ROW,
    inPlace: true,
    filled: true,
  }));

const topOf = async (card: CardView): Promise<number> =>
  (await card.rest('list'))[1];

/** Opens a long list, and waits until it has its rows and is at rest. */
async function open(card: CardView, casename: string): Promise<void> {
  await card.show(casename);
  await card.expectDrawn('#cell-3');
  await expect.poll(async () => (await listRows(card, '#list')).length)
    .toBe(ROWS);
  await card.rest('list');
}

const elementsOf = (card: CardView): Promise<number> =>
  card.element('#list').evaluate((list) => list.childElementCount);

test('only the rows around the window have an element, and the extent is that of all', async ({ card }) => {
  await open(card, 'web-core-wasm-long-list');
  for (const top of [0, 4000]) {
    await card.scroll('#list', { top });
    await expect.poll(() => shown(card)).toEqual(rowsAt(top));
    await card.expectRest('list', [0, top]);
    await expect.poll(async () => {
      const built = (await listRows(card, '#list'))
        .filter(({ drawn }) => drawn !== undefined).length;
      // One more is the element of the extent.
      return { built, others: await elementsOf(card) - built };
    }).toEqual({ built: expect.any(Number), others: 1 });
    expect(await elementsOf(card)).toBeGreaterThan(5);
    expect(await elementsOf(card)).toBeLessThan(FEW);
    expect(
      await card.element('#list').evaluate((list) => list.scrollHeight),
    ).toBe(ROWS * ROW);
  }
});

test.describe('a list that snaps to its rows ends on the start of one', () => {
  const jump = (card: CardView, smooth: boolean) =>
    card.invoke('#list', 'scrollToPosition', { position: 500, smooth });
  const ends: [
    name: string,
    scroll: (card: CardView) => Promise<unknown>,
    top: number,
  ][] = [
    [
      'after a scroll by more than half a row',
      (card) => card.scroll('#list', { top: 60 }),
      100,
    ],
    [
      'after a scroll to rows that are not built',
      (card) => card.scroll('#list', { top: 4000 }),
      4000,
    ],
    ['after a jump', (card) => jump(card, false), 50_000],
    ['after a smooth jump', (card) => jump(card, true), 50_000],
  ];
  for (const [name, scroll, top] of ends) {
    test(name, async ({ card }) => {
      await open(card, 'web-core-wasm-long-list-snap');
      expect(await elementsOf(card)).toBeLessThan(FEW);
      await scroll(card);
      await card.expectRest('list', [0, top]);
      await expect.poll(() => shown(card)).toEqual(rowsAt(top));
    });
  }

  test('after a fling', async ({ card }) => {
    await open(card, 'web-core-wasm-long-list-snap');
    expect(await elementsOf(card)).toBeLessThan(FEW);
    await card.fling({ x: 200, y: 300 }, 0, -250, 12_000);
    // The motion may stand still for some frames on the last pixel before it.
    await expect.poll(async () => {
      const top = await topOf(card);
      return top >= 300 && top % ROW === 0;
    }).toBe(true);
    await expect.poll(async () => shown(card))
      .toEqual(rowsAt(await topOf(card)));
  });
});

for (const smooth of [false, true]) {
  test(`a ${smooth ? 'smooth ' : ''}jump past rows that change size as they are built ends on its row`, async ({ card }) => {
    await open(card, 'web-core-wasm-long-list-short');
    await card.invoke('#list', 'scrollToPosition', { position: 500, smooth });
    const target = async () => {
      await card.rest('list');
      const rows = await listRows(card, '#list');
      const [, top, , height] = rows[500] === undefined
        ? []
        : boxOf(rows[500]);
      return {
        first: rows.findIndex((row) => boxOf(row)[1] + boxOf(row)[3] > 0),
        top,
        height,
        drawn: await card.isDrawn('#cell-500'),
      };
    };
    await expect.poll(target)
      .toEqual({ first: 500, top: 0, height: 60, drawn: true });
  });
}
