// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The cells of a `<list>` that is longer than its window: which ones the card
// builds, where they are as their sizes become known, and what a cell keeps while
// the engine skips its contents, which is also what `content-visibility: auto`
// does for a box of the card.
//
// `long-lists.spec.ts` has the lists of 10,000 rows.

import { expect } from '../../fixtures.js';
import { type CardView, test } from './support/card-view.js';
import { desktop } from './support/input.js';
import { boxOf, listRows } from './support/list-rows.js';

test.use(desktop);

/** The boxes of the rows `at` of a list, against the list. */
const boxes = async (card: CardView, selector: string, at: number[]) => {
  const rows = await listRows(card, selector);
  return at.map((row) => rows[row] && boxOf(rows[row]));
};

const topOf = (card: CardView, selector: string): Promise<number> =>
  card.element(selector).evaluate((element) => element.scrollTop);

test('a cell is built near the window, and what is shown stays as cells change size', async ({ card }) => {
  await card.show('web-core-wasm-list');
  // Twelve rows of cells are built, 60 px tall, and the others have the estimate.
  // The first cell is as wide as both columns.
  await expect.poll(() => boxes(card, '#list', [0, 1, 2, 3, 20, 99])).toEqual([
    [0, 0, 400, 60],
    [0, 70, 190, 60],
    [210, 70, 190, 60],
    [0, 140, 190, 60],
    [210, 700, 190, 60],
    [0, 5020, 190, 100],
  ]);
  await expect(card.element('#cell-20')).toBeAttached();
  expect(
    [...new Set((await listRows(card, '#list')).map((row) => boxOf(row)[3]))]
      .toSorted((a, b) => a - b),
  ).toEqual([60, 100]);
  await expect(card.view.locator('#cell-60')).toHaveCount(0);

  // The rows of cells built above the window come out 40 px shorter each, and the
  // offset follows for the five of them.
  await card.scroll('#list', { top: 2000 });
  await expect.poll(async () => {
    const rows = await listRows(card, '#list');
    return {
      top: await topOf(card, '#list'),
      cell: rows[45] && boxOf(rows[45])[1],
      unbuilt: rows.findIndex((row) => {
        const [, top, , height] = boxOf(row);
        return top + height > 0 && top < 400 && row.cell === undefined;
      }),
    };
  }).toEqual({ top: 1800, cell: 10, unbuilt: -1 });
  await expect(card.element('#cell-1')).toBeAttached();
  await card.expectDrawn('#cell-1', false);
  await card.expectOffset('#list', 0, 1800);

  await card.scroll('#list', { top: 0 });
  await card.expectDrawn('#cell-1');
  await card.expectDrawn('#cell-2');
  await card.expectOffset('#list', 0, 0);
});

test('the cells after one that a tap removes move to its place', async ({ card }) => {
  await card.show('web-core-wasm-list');
  await expect(card.element('#cell-2')).toBeAttached();
  await card.element('#cell-2').click();
  await expect(card.view.locator('#cell-1')).toHaveCount(0);
  await expect.poll(async () => (await listRows(card, '#list')).length)
    .toBe(99);
  await expect.poll(() => boxes(card, '#list', [0, 1, 2])).toEqual([
    [0, 0, 400, 60],
    [0, 70, 190, 60],
    [210, 70, 190, 60],
  ]);
  const place = async (id: string) => {
    const list = (await card.element('#list').boundingBox())!;
    const { x, y } = (await card.element(id).boundingBox())!;
    return [x - list.x, y - list.y];
  };
  expect([await place('#cell-2'), await place('#cell-3')])
    .toEqual([[0, 70], [210, 70]]);
});

test('a waterfall puts each cell in the shorter column', async ({ card }) => {
  await card.show('basic-element-list-waterfall');
  await expect.poll(async () => (await listRows(card, '.list')).length)
    .toBe(19);
  await expect.poll(() => boxes(card, '.list', [0, 1, 2, 3])).toEqual([
    [0, 0, 240, 185],
    [250, 0, 240, 295],
    [0, 185, 240, 172],
    [250, 295, 240, 335],
  ]);
});

const input = (card: CardView, selector: string) =>
  card.element(selector).locator('input');

test('a cell that was far away has the same elements, with their text and offset', async ({ page, card }) => {
  await card.show('web-core-wasm-skipped');
  await expect(card.element('#label-0')).toHaveText('label 0');
  await input(card, '#typed').fill('typed');
  // The browser skips no contents with the focus or the caret in them.
  await input(card, '#typed').blur();
  await page.evaluate(() => getSelection()!.removeAllRanges());
  await card.scroll('#inner', { top: 70 });
  await card.expectOffset('#inner', 0, 70);
  const field = await card.element('#typed').elementHandle();

  await card.scroll('#list', { top: 3000 });
  await card.expectDrawn('#typed', false);
  await card.expectDrawn('#cell-37');
  await card.scroll('#list', { top: 0 });
  await card.expectDrawn('#typed');
  expect(
    await card.element('#typed').evaluate(
      (element, field) => element === field,
      field,
    ),
  ).toBe(true);
  await expect(input(card, '#typed')).toHaveValue('typed');
  await card.expectOffset('#inner', 0, 70);
  await expect(card.element('#label-0')).toHaveText('label 0');
});

test('a text that changes while its cell is skipped is new once the cell is near', async ({ card }) => {
  await card.show('web-core-wasm-skipped');
  const label = card.element('#label-0');
  await expect(label).toHaveText('label 0');
  await card.scroll('#list', { top: 3000 });
  await card.expectDrawn('#cell-0', false);
  await card.element('#rename').click();
  // The engine has the new text, and keeps its layout for later.
  await expect.poll(() =>
    card.run(
      `__GetAttributeByName(__FirstElement(__QuerySelector(__GetPageElement(), '#label-0', {})), 'text')`,
    )
  ).toBe('renamed');
  await expect(label).toHaveText('label 0');
  await card.scroll('#list', { top: 0 });
  await card.expectDrawn('#cell-0');
  await expect(label).toHaveText('renamed');
});

test('a box that hides its contents draws none of them, and has them back as they were', async ({ card }) => {
  await card.show('web-core-wasm-skipped');
  await input(card, '#boxed').fill('boxed');
  await expect(card.element('#boxed')).toBeVisible();
  const atMiddle = () =>
    card.element('#box').evaluate((element) => {
      const { left, top } = element.getBoundingClientRect();
      // The field is at the top left corner of the box.
      return (element.getRootNode() as ShadowRoot)
        .elementFromPoint(left + 50, top + 10)!.closest('[id]')!.id;
    });
  expect(await atMiddle()).toBe('boxed');
  await card.element('#toggle').click();
  await card.expectDrawn('#boxed', false);
  expect(await atMiddle()).toBe('box');
  await expect(card.element('#box')).toHaveCSS('height', '40px');
  await card.element('#toggle').click();
  await card.expectDrawn('#boxed');
  expect(await atMiddle()).toBe('boxed');
  await expect(input(card, '#boxed')).toHaveValue('boxed');
});

test('the contents of an `auto` box are there once it is near, and stay', async ({ card }) => {
  await card.show('web-core-wasm-skipped');
  await expect(card.element('#auto')).toHaveCSS('content-visibility', 'auto');
  await expect(card.view.locator('#leaf')).toHaveCount(0);

  await card.scroll('#page', { top: 10_000 });
  await card.expectDrawn('#leaf');
  // The 5000 px before the box and its own 40 px, less the 100 px of the window.
  await card.expectOffset('#page', 0, 4940);
  const leaf = await card.element('#leaf').elementHandle();

  await card.scroll('#page', { top: 0 });
  await card.expectDrawn('#leaf', false);
  expect(
    await card.element('#leaf').evaluate(
      (element, leaf) => element === leaf,
      leaf,
    ),
  ).toBe(true);
  expect(
    await card.element('#auto').evaluate((element: HTMLElement) =>
      element.offsetHeight
    ),
  ).toBe(40);
});

test('a point beside skipped contents hits what is drawn there', async ({ card }) => {
  await card.show('web-core-wasm-skipped');
  await input(card, '#boxed').fill('boxed');
  await card.scroll('#list', { top: 3000 });
  await card.expectDrawn('#typed', false);
  await card.scroll('#list', { top: 0 });
  await card.expectDrawn('#typed');
  expect(
    await card.element('#boxed').evaluate((element) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return (element.getRootNode() as ShadowRoot)
        .elementFromPoint(left + width / 2, top + height / 2)!
        .closest('[id]')!.id;
    }),
  ).toBe('boxed');
});

test('a jump ends where it was sent, on cells in their places', async ({ card }) => {
  const HEIGHT = 80;
  await card.show('web-core-wasm-skipped');
  await expect(card.element('#label-0')).toHaveText('label 0');
  for (const top of [3000, 500, 4000, 1510, 2400, 0]) {
    await card.scroll('#list', { top });
    const first = Math.floor(top / HEIGHT);
    await card.expectDrawn(`#cell-${first}`);
    await card.expectDrawn(`#cell-${first + 1}`);
    expect(await card.rest('list')).toEqual([0, top]);
    const rows = await listRows(card, '#list');
    const within = rows.flatMap((row, at) => {
      const [, y, , height] = row.drawn ?? [0, 0, 0, 0];
      return y < 100 && y + height > 0 ? [[at, y, height]] : [];
    });
    expect(within).toEqual(
      [first, first + 1, first + 2]
        .map((at) => [at, at * HEIGHT - top, HEIGHT])
        .filter(([, y]) => y! < 100),
    );
    expect(rows.filter((row) => boxOf(row)[3] !== HEIGHT)).toEqual([]);
  }
});
