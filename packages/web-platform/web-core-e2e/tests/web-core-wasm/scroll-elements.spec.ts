// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The page's scroll modules of `web-core-wasm` (`ts/scroll/scrollers.ts`,
// `circular.ts` and `sticky.ts`) over plain `div`s, with the test in the place of
// the scroll machine: what the browser has once an offset is written, and where it
// draws a sticky box and the items of a circular container. No card is shown.
// Each expectation is about one scroller of the browser, which jsdom has not.

import type { Page } from '@playwright/test';

import { expect, test } from '../../fixtures.js';
import { scrollingBrowser } from './support/browser.js';
import { desktop } from './support/input.js';
import { DIST } from './support/applier-page.js';

interface Offset {
  left: number;
  top: number;
}

interface Scrollers {
  track(id: number, element: HTMLElement, axes: string): void;
  moving(element: HTMLElement): void;
  wrap(id: number, x: number, y: number): void;
  write(id: number, offset: Offset, moves: boolean): void;
  afterFlush(moved: number[], offsetOf: () => Offset): void;
}

interface StickyBox {
  box: Offset & { width: number; height: number };
  containing: Offset & { width: number; height: number };
  insets: Record<'top' | 'right' | 'bottom' | 'left', number | null>;
}

declare global {
  /* eslint-disable no-var */
  var Scrollers: new(
    container: ParentNode,
    moved: (id: number, offset: Offset, atRest: boolean) => void,
  ) => Scrollers;
  var placeSticky: (element: HTMLElement, box: StickyBox) => void;
  var releaseSticky: (element: HTMLElement) => void;
  var stickyWrapperOf: (element: HTMLElement) => HTMLElement;
  var scrollers: Scrollers;
  /** The moves of the browser `scrollers` has reported. */
  var reports: (Offset & { atRest: boolean })[];
  /** The scroll container, tracked as 1. */
  var port: HTMLElement;
  /** Appends a box to `parent`. */
  var box: (
    parent: HTMLElement,
    ...sides: [left: number, top: number, width: number, height: number]
  ) => HTMLElement;
  /** Writes an offset as a frame of the machine does. */
  var write: (left: number, top: number, moves?: boolean) => void;
  /* eslint-enable no-var */
}

/** A container `width` by `height` over `count` boxes in a row, each `length` long and with its number as text. */
interface Row {
  axis: 'x' | 'y';
  count: number;
  width: number;
  height: number;
  length: number;
}

const COLUMN: Row = {
  axis: 'y',
  count: 60,
  width: 400,
  height: 500,
  length: 100,
};

async function show(page: Page, row: Row): Promise<void> {
  await page.goto('/');
  await page.addStyleTag({
    content: 'div { box-sizing: border-box; overflow-anchor: none }',
  });
  await page.addScriptTag({
    type: 'module',
    content: `import { Scrollers } from '${DIST}/scroll/scrollers.js'
      import { placeSticky, releaseSticky, stickyWrapperOf } from '${DIST}/scroll/sticky.js'
      Object.assign(globalThis, { Scrollers, placeSticky, releaseSticky, stickyWrapperOf })`,
  });
  await page.waitForFunction(() => 'placeSticky' in globalThis);
  await page.evaluate(({ axis, count, width, height, length }) => {
    globalThis.box = (parent, left, top, width, height) => {
      const element = document.createElement('div');
      element.style.cssText = `position: absolute; left: ${left}px; `
        + `top: ${top}px; width: ${width}px; height: ${height}px`;
      parent.append(element);
      return element;
    };
    globalThis.port = box(document.body, 0, 0, width, height);
    port.style.overflow = axis === 'x' ? 'scroll clip' : 'clip scroll';
    for (let at = 0; at < count; at += 1) {
      (axis === 'x'
        ? box(port, at * length, 0, length, height)
        : box(port, 0, at * length, width, length)).textContent = String(at);
    }
    globalThis.reports = [];
    globalThis.scrollers = new Scrollers(
      document.body,
      (_, offset, atRest) => reports.push({ ...offset, atRest }),
    );
    globalThis.write = (left, top, moves = false) => {
      scrollers.write(1, { left, top }, moves);
    };
    scrollers.track(1, port, axis);
  }, row);
}

/** Waits for two frames: the browser has dispatched the `scroll` of every offset written before. */
const drawn = (page: Page) =>
  page.evaluate(() =>
    new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    })
  );

const reported = (page: Page) => page.evaluate(() => reports);

test.describe('with one device pixel a CSS pixel', () => {
  test.use(desktop);

  test('an offset is there as it is written, and is no move of the browser', async ({ page }) => {
    await show(page, COLUMN);
    const written = await page.evaluate(() => {
      write(0, 700);
      return port.scrollTop;
    });
    expect(written).toBe(700);
    await drawn(page);
    expect(await reported(page)).toEqual([]);
  });

  test('a browser of whole pixels gets the pixel ahead of the motion', async ({ page }) => {
    await show(page, COLUMN);
    const written = await page.evaluate(() => {
      const top = (offset: number, moves: boolean) => {
        write(0, offset, moves);
        return port.scrollTop;
      };
      return [
        top(700, false),
        top(700.3, true),
        top(700.2, true),
        top(700.4, false),
      ];
    });
    expect(written).toEqual([700, 701, 700, 700]);
  });

  test('a move of the browser is reported, and once at rest', async ({ page }) => {
    await show(page, COLUMN);
    await page.evaluate(() => {
      port.scrollTop = 1234;
    });
    await expect.poll(async () => (await reported(page)).at(-1))
      .toEqual({ left: 0, top: 1234, atRest: true });
    await drawn(page);
    expect((await reported(page)).filter(({ atRest }) => atRest))
      .toHaveLength(1);
  });

  test('a scroller put elsewhere stands where it stood, and says nothing', async ({ page }) => {
    await show(page, COLUMN);
    const offsets = await page.evaluate(() => {
      write(0, 1234);
      scrollers.moving(port);
      document.body.append(document.createElement('div'));
      document.body.append(port);
      const lost = port.scrollTop;
      scrollers.afterFlush([], () => ({ left: 0, top: 1234 }));
      return [lost, port.scrollTop];
    });
    expect(offsets).toEqual([0, 1234]);
    await drawn(page);
    expect(await reported(page)).toEqual([]);
  });

  test('a box with `top` sticks and leaves with its containing block', async ({ page }) => {
    await show(page, { ...COLUMN, count: 20 });
    const seen = await page.evaluate(() => {
      const head = box(port, 0, 100, 400, 50);
      placeSticky(head, {
        box: { left: 0, top: 100, width: 400, height: 50 },
        containing: { left: 0, top: 0, width: 400, height: 1000 },
        insets: { top: 10, right: null, bottom: null, left: null },
      });
      const at = (offset: number) => {
        port.scrollTop = offset;
        return head.getBoundingClientRect().top;
      };
      return {
        tops: [0, 50, 100, 500, 940, 1200].map(at),
        through: at(300) === 10 && [
          document.elementFromPoint(200, 30) === head,
          document.elementFromPoint(200, 200)!.textContent,
        ],
        range: port.scrollHeight,
        wrapped: stickyWrapperOf(head).parentElement === port,
      };
    });
    expect(seen).toEqual({
      tops: [100, 50, 10, 10, 10, -250],
      // The wrapper is as large as the containing block and lets pointers through.
      through: [true, '5'],
      range: 2000,
      wrapped: true,
    });
  });

  test('a box with `bottom` sticks until its place shows', async ({ page }) => {
    await show(page, { ...COLUMN, count: 20 });
    const seen = await page.evaluate(() => {
      const foot = box(port, 10, 900, 300, 40);
      placeSticky(foot, {
        box: { left: 10, top: 900, width: 300, height: 40 },
        containing: { left: 0, top: 300, width: 400, height: 1700 },
        insets: { top: null, right: null, bottom: 0, left: null },
      });
      return {
        tops: [0, 200, 440, 480, 700, 0].map((offset) => {
          port.scrollTop = offset;
          return foot.getBoundingClientRect().top;
        }),
        across: [
          foot.getBoundingClientRect().left,
          foot.offsetWidth,
          foot.offsetHeight,
        ],
      };
    });
    expect(seen).toEqual({
      tops: [460, 460, 460, 420, 200, 460],
      across: [10, 300, 40],
    });
  });

  test('a box with `right` sticks sideways, and is back in its place once it is not sticky', async ({ page }) => {
    await show(page, { ...COLUMN, axis: 'x', count: 20 });
    const seen = await page.evaluate(() => {
      const side = box(port, 1000, 20, 50, 100);
      placeSticky(side, {
        box: { left: 1000, top: 20, width: 50, height: 100 },
        containing: { left: 0, top: 0, width: 2000, height: 500 },
        insets: { top: null, right: 5, bottom: null, left: null },
      });
      const places = [0, 655, 800].map((offset) => {
        port.scrollLeft = offset;
        const { left, top } = side.getBoundingClientRect();
        return [left, top];
      });
      releaseSticky(side);
      const { position, marginRight } = side.style;
      return {
        places,
        released: [side.parentElement === port, position, marginRight],
      };
    });
    expect(seen).toEqual({
      places: [[345, 20], [345, 20], [200, 20]],
      released: [true, '', ''],
    });
  });

  test('a circular row shows its first item after its last', async ({ page }) => {
    // Four items as wide as the port: a period of 1600.
    await show(page, {
      axis: 'x',
      count: 4,
      width: 400,
      height: 200,
      length: 400,
    });
    const seen = await page.evaluate(() => {
      const wrap = (period: number) => {
        scrollers.wrap(1, period, 0);
        scrollers.afterFlush([], () => ({ left: 0, top: 0 }));
      };
      wrap(1600);
      const shown = [0, 1300, 1599.7, 0.2, 1599.7].map((left) => {
        write(left, 0, true);
        return [
          port.scrollLeft,
          ...[0, 200, 399].map((x) =>
            document.elementFromPoint(x, 100)!.textContent
          ),
        ];
      });
      wrap(0);
      const items = [...port.children] as HTMLElement[];
      return {
        shown,
        range: port.scrollWidth,
        margins: items.map(({ style }) => style.marginLeft),
      };
    });
    expect(seen).toEqual({
      shown: [
        [0, '0', '0', '0'],
        [1300, '3', '3', '0'],
        // Forward to the end of the period and on at its start, then back.
        [1600, '0', '0', '0'],
        [1, '0', '0', '1'],
        [1599, '3', '0', '0'],
      ],
      // It is not circular any more: the items alone, with no margin.
      range: 1600,
      margins: ['', '', '', ''],
    });
  });
});

const fractionsTest = test.extend({ browser: scrollingBrowser(2) });

fractionsTest.describe('with two device pixels a CSS pixel', () => {
  fractionsTest.use({ ...desktop, deviceScaleFactor: 2 });

  fractionsTest(
    'a browser with fractions gets them, and reports no move',
    async ({ page }) => {
      await show(page, COLUMN);
      const written = await page.evaluate(() => {
        write(0, 10.5, true);
        return port.scrollTop;
      });
      expect(written).toBe(10.5);
      await drawn(page);
      expect(await reported(page)).toEqual([]);
    },
  );
});
