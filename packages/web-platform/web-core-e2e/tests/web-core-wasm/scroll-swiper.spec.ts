// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The seam of a circular swiper under a finger: the container's offset goes back
// by the period while its items are moved, and no frame may show one without
// the other. Every frame of a run is read, in a browser that keeps whole offsets
// and in one that keeps fractions.
//
// Each run crosses the seam as it starts: forward from the last item, which a
// drag back has shown before, and back from the first.

import type { Page } from '@playwright/test';

import { expect } from '../../fixtures.js';
import { scrollingBrowser } from './support/browser.js';
import { desktop, timedSwipe } from './support/input.js';
import { type Scrolling, test } from './support/scroll.js';

const CASE = 'web-core-wasm-scroll-swiper';
/** Three items of 300 px. */
const WIDTH = 300;
const PERIOD = 3 * WIDTH;
/**
 * The speeds of a finger, in px per second. A step between two frames is taken
 * for the shorter way over the seam, so a page may be held up for 450 ms at the
 * faster one, which moves by less than half a period in that time.
 */
const DRAGGED = 600;
const FLUNG = 1000;

interface Frame {
  offset: number;
  /** The left edge of each item, from that of the swiper. */
  items: number[];
}

declare global {
  // eslint-disable-next-line no-var
  var swiperFrames: Frame[];
}

/** The items that fill the swiper. */
const shown = (page: Page) =>
  page.locator('#swiper').evaluate((swiper) =>
    ['item0', 'item1', 'item2'].filter((id) =>
      Math.abs(
        swiper.querySelector(`#${id}`)!.getBoundingClientRect().left
          - swiper.getBoundingClientRect().left,
      ) < 1
    )
  );

const watch = (scrolling: Scrolling) =>
  scrolling.scroller('swiper').evaluate((scroller) => {
    const run: Frame[] = [];
    globalThis.swiperFrames = run;
    const items = ['item0', 'item1', 'item2'].map((id) =>
      scroller.querySelector(`#${id}`)!
    );
    const frame = () => {
      const { left } = scroller.getBoundingClientRect();
      run.push({
        offset: scroller.scrollLeft,
        items: items.map((item) => item.getBoundingClientRect().left - left),
      });
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });

/** The step of each frame from the one before, the shorter way over the seam. */
const stepsOf = (run: Frame[]) =>
  run.slice(1).map(({ offset }, at) => {
    const step = offset - run[at]!.offset;
    return step - Math.round(step / PERIOD) * PERIOD;
  });

const isShown = (left: number) => Math.abs(left) < WIDTH;

for (const pixels of [1, 2] as const) {
  const swiperTest = pixels === 1
    ? test
    : test.extend({ browser: scrollingBrowser(pixels) });

  swiperTest.describe(
    pixels === 1 ? 'in whole pixels' : 'with fractions',
    () => {
      swiperTest.use({ ...desktop, deviceScaleFactor: pixels, hasTouch: true });

      for (
        const [name, start, way, release] of [
          ['a drag back', 'item0', -1, 'rest'],
          ['a drag on', 'item2', 1, 'rest'],
          ['a fling back', 'item0', -1, 'fling'],
          ['a fling on', 'item2', 1, 'fling'],
        ] as const
      ) {
        swiperTest(`${name} passes the seam`, async ({ scrolling, page }) => {
          await scrolling.open(CASE, 'swiper');
          await expect.poll(() => shown(page)).toEqual(['item0']);
          if (start === 'item2') {
            // Past half an item.
            await scrolling.drag({ x: 100, y: 200 }, 200, 0);
            await scrolling.rest('swiper');
            expect(await shown(page)).toEqual(['item2']);
          }
          await watch(scrolling);
          await timedSwipe(
            await scrolling.session,
            { x: way === 1 ? 300 : 100, y: 200 },
            { x: -way * 160, y: 0 },
            release === 'rest' ? DRAGGED : FLUNG,
            release,
          );
          await scrolling.rest('swiper');
          const run = await page.evaluate(() => swiperFrames);
          const steps = stepsOf(run);

          // The offset itself went over the seam.
          const jumps = run.slice(1).map(({ offset }, at) =>
            Math.abs(offset - run[at]!.offset)
          );
          expect(Math.max(...jumps)).toBeGreaterThan(PERIOD / 2);

          // By whole items, and by one after a drag.
          const total = steps.reduce((sum, step) => sum + step, 0) * way;
          const items = Math.round(total / WIDTH);
          expect(Math.abs(total - items * WIDTH)).toBeLessThan(1);
          if (release === 'rest') expect(items).toBe(1);
          else expect(items).toBeGreaterThanOrEqual(1);
          const last = (Number(start.at(-1)) + way * items + 3 * PERIOD) % 3;
          expect(await shown(page)).toEqual([`item${String(last)}`]);

          // No frame goes against the finger.
          expect(steps.filter((step) => step * way < 0)).toEqual([]);

          // An item two frames show moves by the step between them.
          const off = run.slice(1).flatMap(({ items }, at) =>
            items.flatMap((left, item) => {
              const before = run[at]!.items[item]!;
              return isShown(left) && isShown(before)
                ? [Math.abs(left - before + steps[at]!)]
                : [];
            })
          );
          expect(Math.max(...off)).toBeLessThan(0.01);

          // The items in view leave no gap.
          const gaps = run.filter(({ items }) => {
            const [first, second] = items.filter(isShown).sort((a, b) => a - b);
            return !(first === 0
              || (first! < 0 && second !== undefined
                && second <= first! + WIDTH));
          });
          expect(gaps).toEqual([]);

          if (pixels === 1) {
            expect(run.filter(({ offset }) => !Number.isInteger(offset)))
              .toEqual([]);
          }
        });
      }

      swiperTest('a short drag back returns', async ({ scrolling, page }) => {
        await scrolling.open(CASE, 'swiper');
        await expect.poll(() => shown(page)).toEqual(['item0']);
        await scrolling.drag({ x: 100, y: 200 }, 100, 0);
        await scrolling.expectRest('swiper', [0, 0]);
        expect(await shown(page)).toEqual(['item0']);
      });
    },
  );
}
