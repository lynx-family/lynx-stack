// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the elements of the UI-op applier are in a browser: the boxes against the
// values of `SetLayout`, the base values of the engine's sheet, the page root
// against an outer `::part(page)` rule, the containment, the layer above the page
// and the scroll ops. The tree, the nodes of a text and the listeners are tested
// in Node (`tests/runtime/applier.test.ts` of `web-core-wasm`), and the place of
// each glyph is in `applier-text.spec.ts`.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  f32,
  scrollContainerWords,
} from '../../../web-core-wasm/tests/support/encoder.ts';
import { TEXT_HOST_ATTRIBUTE } from '../../../web-core-wasm/ts/engine-layout.ts';
import {
  LAYOUT_CONTAINED,
  LAYOUT_FIXED,
  LAYOUT_SCROLL_EXTENT,
  NONE,
} from '../../../web-core-wasm/ts/ops.ts';
import type * as Driver from '../../../web-core-wasm/ts/scroll/driver.ts';
import { ScrollOpcode } from '../../../web-core-wasm/ts/scroll/ops.ts';
import { expect, viewTag } from '../../fixtures.js';
import {
  type ApplierPage,
  DIST,
  type Rect,
  test,
  VIEW,
} from './support/applier-page.js';

declare global {
  /** The flat arrays of reports the scroll driver has posted. */
  // eslint-disable-next-line no-var
  var scrollReports: number[][];
  /** The names of the calls into any scroll machine, in their order. */
  // eslint-disable-next-line no-var
  var machineCalls: string[];
}

/** The browser keeps a length of its layout in this unit. */
const LAYOUT_UNIT = 1 / 64;

/** An element of a kind, and the `user-select` the sheet gives it for the engine's `auto`. */
interface BaseKind {
  tag: string;
  attribute?: string;
  userSelect: 'none' | 'text';
}

// `tests/data/forwarded-base.json` is written by a Rust test of the engine.
test('an element of every kind has the base values the engine assumes', async ({ applierPage }) => {
  const base = JSON.parse(
    readFileSync(
      path.join(
        import.meta.dirname,
        '../../../web-core-wasm/tests/data/forwarded-base.json',
      ),
      'utf8',
    ),
  ) as Record<string, string>;
  // The sheet has a value of its own for each kind in the place of this one.
  expect(base['user-select']).toBe('auto');
  const kinds: BaseKind[] = [
    ...['div', 'img', 'video', viewTag(), 'iframe'].map((tag) => ({
      tag,
      userSelect: 'none' as const,
    })),
    { tag: 'div', attribute: TEXT_HOST_ATTRIBUTE, userSelect: 'text' },
    ...['input', 'textarea'].map((tag) => ({
      tag,
      userSelect: 'text' as const,
    })),
  ];
  const { compared, wrong } = await applierPage.page.evaluate(
    ({ base, kinds }) => {
      // Another value of every property that inherits.
      const around = document.createElement('div');
      around.style.cssText =
        'visibility: hidden; pointer-events: none; user-select: all; cursor: wait; image-rendering: pixelated; paint-order: stroke';
      shadow.append(around);
      const wrong: string[] = [];
      let compared = 0;
      for (const { tag, attribute, userSelect } of kinds) {
        const element = document.createElement(tag);
        const stated = document.createElement(tag);
        if (attribute !== undefined) element.setAttribute(attribute, '');
        around.append(element, stated);
        const values = { ...base, 'user-select': userSelect };
        for (const [name, value] of Object.entries(values)) {
          stated.style.setProperty(name, value);
        }
        const has = getComputedStyle(element);
        const wants = getComputedStyle(stated);
        for (const name of Object.keys(base)) {
          compared += 1;
          const actual = has.getPropertyValue(name);
          const expected = wants.getPropertyValue(name);
          if (actual !== expected) {
            wrong.push(
              `${tag} ${attribute ?? ''} ${name}: ${actual}, not ${expected}`,
            );
          }
        }
      }
      return { compared, wrong };
    },
    { base, kinds },
  );
  expect(wrong).toEqual([]);
  expect(compared).toBeGreaterThan(400);
});

// The document's `::part(page)` rule asks for 10 px of every page root.
test('the page root keeps its size against a ::part(page) rule', async ({ applierPage }) => {
  const { encoder, page } = applierPage;
  await applierPage.makeApplier();
  const size = (id: number) =>
    page.evaluate((id) => {
      const element = applier.elementOf(id)!;
      const { width, height } = getComputedStyle(element);
      return {
        size: [width, height],
        priority: ['width', 'height'].map((name) =>
          element.style.getPropertyPriority(name)
        ),
        part: element.getAttribute('part'),
      };
    }, id);
  const asRoot = (...size: string[]) => ({
    size,
    priority: ['important', 'important'],
    part: 'page',
  });
  const asBox = (...size: string[]) => ({
    size,
    priority: ['', ''],
    part: null,
  });
  const box = (width: number, height: number) => ({
    x: 0,
    y: 0,
    width,
    height,
  });

  // Laid out before `SetRoot`.
  encoder.create(0, 'box').create(1, 'box').insert(0, 1)
    .setLayout(0, box(300, 200)).setLayout(1, box(30, 20)).setRoot(0);
  await applierPage.flush();
  expect(await size(0)).toEqual(asRoot('300px', '200px'));
  expect(await size(1)).toEqual(asBox('30px', '20px'));
  // And after it.
  encoder.setLayout(0, box(310, 210));
  await applierPage.flush();
  expect(await size(0)).toEqual(asRoot('310px', '210px'));
  // A root another one replaces is a box like any other.
  encoder.create(2, 'box').setRoot(2).setLayout(2, box(320, 220)).insert(2, 0);
  await applierPage.flush();
  expect(await size(0)).toEqual(asBox('310px', '210px'));
  expect(await size(2)).toEqual(asRoot('320px', '220px'));
});

/** An applier with a page root as large as the view. */
async function openRoot(applierPage: ApplierPage): Promise<void> {
  await applierPage.makeApplier();
  applierPage.encoder.create(0, 'box').setRoot(0).setLayout(0, VIEW);
}

test('nested boxes with paddings and borders are where SetLayout puts them', async ({ applierPage }) => {
  await openRoot(applierPage);
  applierPage.encoder.create(1, 'box').create(2, 'box').create(3, 'box')
    .create(4, 'picture')
    .insert(0, 1).insert(1, 2).insert(2, 3).insert(1, 4)
    .setLayout(1, {
      x: 10.25,
      y: 20,
      width: 300,
      height: 200,
      padding: [5, 6, 7, 8],
      border: [1, 2, 3, 4],
    })
    .setLayout(2, {
      x: 15,
      y: 25.5,
      width: 100,
      height: 50,
      padding: [2, 2, 2, 2],
      border: [3, 3, 3, 3],
    })
    .setLayout(3, { x: 4, y: 6, width: 10, height: 10 })
    .setLayout(4, {
      x: 150,
      y: 100,
      width: 40,
      height: 30,
      border: [1, 1, 1, 1],
    });
  await applierPage.flush();
  // A box is placed from the padding box of its parent.
  const rects: [id: number, rect: Rect][] = [
    [1, [10.25, 20, 300, 200]],
    [2, [10.25 + 4 + 15, 20 + 1 + 25.5, 100, 50]],
    [3, [10.25 + 4 + 15 + 3 + 4, 20 + 1 + 25.5 + 3 + 6, 10, 10]],
    [4, [10.25 + 4 + 150, 20 + 1 + 100, 40, 30]],
  ];
  for (const [id, expected] of rects) {
    const rect = await applierPage.rect(id);
    for (const [side, value] of rect.entries()) {
      expect(
        Math.abs(value - expected[side]!),
        `node ${id}: ${JSON.stringify(rect)} and ${JSON.stringify(expected)}`,
      ).toBeLessThanOrEqual(LAYOUT_UNIT);
    }
  }
});

test('the edges of a box are written when they are not 0 and taken back', async ({ applierPage }) => {
  const { encoder, page } = applierPage;
  await openRoot(applierPage);
  encoder.create(1, 'box').insert(0, 1);
  const edges = () =>
    page.evaluate(() => {
      const element = applier.elementOf(1)!;
      return [getComputedStyle(element), element.style].map(
        ({ padding, borderWidth, position }) => [
          padding,
          borderWidth,
          position,
        ],
      );
    });
  const box = { x: 10.25, y: 20, width: 300, height: 200 };
  const layout = async (
    padding: [number, number, number, number],
    border: [number, number, number, number],
    flags = 0,
  ) => {
    encoder.setLayout(1, { ...box, padding, border }, flags);
    await applierPage.flush();
  };

  const both = [
    ['5px 6px 7px 8px', '1px 2px 3px 4px', 'absolute'],
    ['5px 6px 7px 8px', '1px 2px 3px 4px', ''],
  ];
  await layout([5, 6, 7, 8], [1, 2, 3, 4]);
  expect(await edges()).toEqual(both);
  await layout([0, 0, 0, 0], [0, 0, 0, 0]);
  expect(await edges()).toEqual([['0px', '0px', 'absolute'], ['', '', '']]);
  await layout([0, 6, 0, 0], [0, 0, 3, 0], LAYOUT_FIXED);
  expect(await edges()).toEqual([
    ['0px 6px 0px 0px', '0px 0px 3px', 'fixed'],
    ['0px 6px 0px 0px', '0px 0px 3px', 'fixed'],
  ]);
  await layout([5, 6, 7, 8], [1, 2, 3, 4]);
  expect(await edges()).toEqual(both);

  // A border of whole device pixels, as wide as the engine's arithmetic has it.
  await layout([0, 0, 0, 0], [Math.fround(5.0000005), 2, 2, 0]);
  expect((await edges())[0]![1]).toBe('5px 2px 2px 0px');
});

test('a box that never had an edge has the four declarations of its rectangle', async ({ applierPage }) => {
  await openRoot(applierPage);
  applierPage.encoder.create(1, 'box').insert(0, 1)
    .setLayout(1, { x: 4, y: 6, width: 10, height: 10 });
  await applierPage.flush();
  expect(
    await applierPage.page.evaluate(() => {
      const element = applier.elementOf(1)!;
      const { padding, borderWidth } = getComputedStyle(element);
      return [padding, borderWidth, [...element.style]];
    }),
  ).toEqual(['0px', '0px', ['left', 'top', 'width', 'height']]);
});

// Node 3 is in 2 in 1, and 4 is a later sibling of 1 that covers it.
test('a box is contained where the engine allows it', async ({ applierPage }) => {
  const { encoder, page } = applierPage;
  const square = { x: 500, y: 100, width: 100, height: 100 };
  const middle = { x: 10, y: 10, width: 50, height: 50 };
  const inner = { x: 5, y: 5, width: 20, height: 20 };
  const around = (flags: number) =>
    encoder.setLayout(1, square, flags).setLayout(2, middle, flags);
  const state = () =>
    page.evaluate(() =>
      [1, 2, 3].map((id) => {
        const element = applier.elementOf(id)!;
        return [
          element.hasAttribute('l-contained'),
          getComputedStyle(element).contain,
          element.style.contain,
        ];
      })
    );
  /** The node on top where all four boxes are. */
  const top = () => applierPage.hit(520, 120);
  const contained = [true, 'size layout', ''];
  const plain = [false, 'none', ''];

  await openRoot(applierPage);
  encoder.create(1, 'box').create(2, 'box').create(3, 'box').create(4, 'box')
    .insert(0, 1).insert(1, 2).insert(2, 3).insert(0, 4);
  around(LAYOUT_CONTAINED).setLayout(3, inner).setLayout(4, square);
  await applierPage.flush();
  expect(await state()).toEqual([contained, contained, plain]);
  expect(await applierPage.rect(3)).toEqual([515, 115, 20, 20]);
  expect(await top()).toBe(4);

  // A card's own `contain` wins until the card takes it away.
  encoder.setStyle(2, 'contain', 'paint');
  await applierPage.flush();
  expect(await state()).toEqual([contained, [true, 'paint', 'paint'], plain]);
  encoder.removeStyle(2, 'contain');
  await applierPage.flush();
  expect(await state()).toEqual([contained, contained, plain]);

  // A box in it that became fixed is placed against the page root.
  around(0).setLayout(3, { ...inner, x: 4, y: 6 }, LAYOUT_FIXED);
  await applierPage.flush();
  expect(await state()).toEqual([plain, plain, plain]);
  expect(await applierPage.rect(3)).toEqual([4, 6, 20, 20]);

  around(LAYOUT_CONTAINED).setLayout(3, inner);
  await applierPage.flush();
  expect(await state()).toEqual([contained, contained, plain]);
  expect(await top()).toBe(4);
  // A box in it with a `z-index` lies over a later sibling of its ancestor.
  around(0).setStyle(3, 'z-index', '1');
  await applierPage.flush();
  expect(await state()).toEqual([plain, plain, plain]);
  expect(await top()).toBe(3);
});

test('a scroller scrolls as far as the engine says, over its paddings', async ({ applierPage }) => {
  const { encoder, page } = applierPage;
  await openRoot(applierPage);
  encoder.create(1, 'box').create(2, 'box').create(3, 'box')
    .insert(0, 1).insert(0, 2).insert(2, 3)
    .setLayout(1, { x: 4, y: 6, width: 10, height: 10 }, LAYOUT_SCROLL_EXTENT, [
      10,
      250,
    ])
    .setStyle(1, 'overflow-y', 'scroll')
    .setLayout(
      2,
      { x: 0, y: 0, width: 50, height: 40, padding: [3, 4, 5, 6] },
      LAYOUT_SCROLL_EXTENT,
      [50, 208],
    )
    .setStyle(2, 'overflow-y', 'scroll')
    .setLayout(3, { x: 6, y: 3, width: 40, height: 200 });
  await applierPage.flush();
  const extents = await page.evaluate(() =>
    [1, 2].map((id) => {
      const { scrollWidth, scrollHeight, clientWidth } = applier.elementOf(id)!;
      return [scrollWidth, scrollHeight, clientWidth];
    })
  );
  expect(extents).toEqual([[10, 250, 10], [50, 208, 50]]);
  // The extent moves nothing.
  expect(await applierPage.rect(3)).toEqual([6, 3, 40, 200]);
});

test('the layer above the page covers the view and is no target itself', async ({ applierPage }) => {
  const { encoder, page } = applierPage;
  await openRoot(applierPage);
  encoder.create(1, 'box').create(2, 'box').insert(NONE, 2).insert(NONE, 1, 2)
    .setLayout(1, { x: 700, y: 0, width: 200, height: 50 })
    .setLayout(2, { x: 0, y: 0, width: 50, height: 50 }, LAYOUT_FIXED);
  await applierPage.flush();
  const layer = await page.evaluate(() => {
    const layer = applier.elementOf(1)!.parentElement!;
    const { left, top, width, height } = layer.getBoundingClientRect();
    return {
      inShadow: layer.parentNode === shadow,
      afterPage: applier.elementOf(0)!.nextElementSibling === layer,
      entries: [...layer.children].map((entry) => applier.idOf(entry)),
      rect: [left, top, width, height],
      node: applier.idOf(layer),
      overflow: getComputedStyle(layer).overflow,
    };
  });
  expect(layer).toEqual({
    inShadow: true,
    afterPage: true,
    entries: [1, 2],
    rect: [0, 0, 800, 600],
    node: null,
    overflow: 'clip',
  });
  expect([
    await applierPage.hit(740, 10),
    await applierPage.hit(10, 10),
    await applierPage.hit(400, 10),
  ]).toEqual([1, 2, 0]);

  encoder.remove(NONE, 1).destroy(1).destroy(2);
  await applierPage.flush();
  expect(await applierPage.hit(10, 10)).toBe(0);
});

// What `ts/scroll/` does with the ops has specs of its own; here each op stands
// where it does in a flush: a scroller tracked at an offset, one moved in the
// tree, a sticky box among its siblings and a second offset.
test('the scroll ops of a flush', async ({ applierPage }) => {
  const { encoder, page } = applierPage;
  await page.evaluate(async (dist) => {
    const { ScrollDriver }: typeof Driver = await import(
      `${dist}/scroll/driver.js`
    );
    const { Machine } = await import(`${dist}/scroll/machine/machine.js`);
    const { ScrollMachine } = await import(
      `${dist}/scroll/machine/scroll-machine.js`
    );
    globalThis.machineCalls = [];
    for (const prototype of [Machine.prototype, ScrollMachine.prototype]) {
      for (
        const [name, { value }] of Object.entries(
          Object.getOwnPropertyDescriptors(prototype),
        )
      ) {
        if (typeof value !== 'function' || name === 'constructor') continue;
        prototype[name] = function(...given: unknown[]) {
          machineCalls.push(name);
          return value.apply(this, given);
        };
      }
    }
    globalThis.scrollReports = [];
    globalThis.applier = new applierModule.UiOpApplier(shadow, {
      scroll: new ScrollDriver(shadow, devicePixelRatio, (reports) => {
        scrollReports.push(...reports.map((report) => [...report]));
      }),
    });
  }, DIST);
  /** The `scroll` event of a write has been dispatched by then. */
  const frames = () =>
    page.evaluate(() =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      })
    );
  /** Applies what the encoder has and answers the calls into the machine that made. */
  const callsOfFlush = () =>
    page.evaluate((bytes) => {
      machineCalls.length = 0;
      applier.apply(Uint8Array.from(bytes).buffer);
      return [...machineCalls];
    }, applierPage.takeFlush());
  /** The offset of the scroller, and where the two boxes in it are from its top. */
  const places = () =>
    page.evaluate(() => {
      const [top, first, second] = [2, 3, 4].map((id) =>
        applier.elementOf(id)!.getBoundingClientRect().top
      ) as [number, number, number];
      return [applier.elementOf(2)!.scrollTop, first - top, second - top];
    });
  /** The children of the scroller: the node of each, and of what is in it. */
  const children = () =>
    page.evaluate(() =>
      [...applier.elementOf(2)!.children].map((child) =>
        [child, child.firstElementChild].map((element) =>
          element === null ? null : applier.idOf(element)
        )
      )
    );
  const port = { x: 0, y: 0, width: 50, height: 40 };
  const scroller = (offset: number, height: number) =>
    encoder.setLayout(2, port, LAYOUT_SCROLL_EXTENT, [50, height])
      .setScrollContainer(
        2,
        2,
        scrollContainerWords([0, offset], [50, 40], [50, height], 2 | 4 | 8),
      );
  const holder = { x: 0, y: 0, width: 60, height: 60 };

  // 3 and the sticky 4 are in the scroller 2, which is in 1.
  encoder.create(0, 'box').setRoot(0).setLayout(0, VIEW)
    .create(1, 'box').create(2, 'box').create(3, 'box').create(4, 'box')
    .insert(0, 1).insert(1, 2).insert(2, 3).insert(2, 4)
    .setLayout(1, holder).setStyle(2, 'overflow-y', 'scroll')
    .setLayout(3, { x: 0, y: 0, width: 50, height: 10 })
    .setLayout(4, { x: 0, y: 10, width: 50, height: 10 });
  scroller(30, 400).raw(ScrollOpcode.SetSticky, [
    4,
    1,
    f32(0),
    0,
    0,
    0,
    ...[0, 10, 50, 10, 0, 0, 50, 400].map(f32),
  ]);
  await applierPage.flush();
  await frames();
  expect(await places()).toEqual([30, -30, 0]);
  // A written offset is not reported, and the browser pans the other axis.
  expect(await page.evaluate(() => scrollReports)).toEqual([]);
  expect(
    await page.evaluate(() =>
      getComputedStyle(applier.elementOf(3)!).touchAction
    ),
  ).toBe('pan-x pinch-zoom');

  // The scroller moves in the tree, and 3 leaves its place and comes back to it.
  encoder.create(5, 'box').insert(0, 5).setLayout(5, holder)
    .insert(5, 2).remove(2, 3).insert(2, 3, 4);
  await applierPage.flush();
  expect(await places()).toEqual([30, -30, 0]);
  expect(await children()).toEqual([[2, null], [3, null], [2, 4]]);

  // Command 1 puts the scroller at (0, 100); 4 is released to where it is laid out.
  encoder.raw(ScrollOpcode.ScrollCommand, [2, 1, 1, f32(0), f32(100), 0])
    .raw(ScrollOpcode.ClearSticky, [4])
    .setLayout(4, { x: 0, y: 110, width: 50, height: 10 });
  await applierPage.flush();
  await frames();
  expect(await places()).toEqual([100, -100, 10]);
  expect(await children()).toEqual([[2, null], [3, null], [4, null]]);

  // The command is confirmed, and content that grew is no report.
  scroller(100, 500);
  await applierPage.flush();
  await frames();
  expect(await page.evaluate(() => scrollReports)).toEqual([[1]]);

  // A flush with nothing for the machine, and one that only moves a scroller.
  encoder.setLayout(5, { ...holder, width: 70 });
  expect(await callsOfFlush()).toEqual([]);
  encoder.insert(1, 2);
  expect(await callsOfFlush()).toEqual(['offset']);
  expect((await places())[0]).toBe(100);
});
