// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Cards of `web-core-wasm` that are scrolled by the wheel, the mouse, the keys
// and a finger, and by the browser itself. The rules of the scroll machine have
// their unit tests (`tests/scroll/` of `web-core-wasm`), as has which event is
// given to it (`tests/runtime/scroll-input.test.ts`); here is that real input
// gets there, that the browser is left what is its own, and what the card hears.
//
// What has to be done before the listener of an event returns is asked with
// events the page dispatches itself, and read in the same task.
//
// What these tests cannot show: the touch stream of a device, which of a real
// finger's pans the browser takes by `touch-action`, and any browser but Chrome.

import type { Locator } from '@playwright/test';

import { expect } from '../../fixtures.js';
import { desktop, REST_MS, touch } from './support/input.js';
import { MIDDLE, type Scrolling, test } from './support/scroll.js';

/** The way a finger moves before it scrolls. */
const SLOP = 8;
/** Longer than the 500 ms of a long press. */
const LONG_MS = 700;
/** An event nobody expects has been heard by then. */
const SETTLE_MS = 200;
/**
 * The speed of a fling that has to be running still when something else happens.
 * Its velocity halves about every 350 ms, so it runs for several seconds.
 */
const FAST = 6000;

test.use({ ...desktop, hasTouch: true });

test.describe('the wheel', () => {
  test('scrolls a column and not the page around it', async ({ scrolling }) => {
    await scrolling.open('web-core-wasm-scroll', 'column');
    expect(await scrolling.wheel(0, 100)).toBe(true);
    await scrolling.expectRest('column', [0, 100]);
    await scrolling.expectPageStill();
    await expect.poll(() => scrolling.heard()).toContain('scroll column');
  });

  test('is taken at the end of a column too', async ({ scrolling }) => {
    await scrolling.open('web-core-wasm-scroll', 'column');
    expect(await scrolling.wheel(0, 9000)).toBe(true);
    await scrolling.expectRest('column', [0, 1700]);
    expect(await scrolling.wheel(0, 100)).toBe(true);
    await scrolling.expectRest('column', [0, 1700]);
    await scrolling.expectPageStill();
  });

  test('is the pager\'s sideways and the page\'s downwards', async ({ scrolling, page }) => {
    await scrolling.open('web-core-wasm-scroll-pager', 'pager');
    for (const left of [300, 600]) {
      expect(await scrolling.wheel(200, 0)).toBe(true);
      await scrolling.expectRest('pager', [left, 0]);
    }
    // The last page has nothing that scrolls downwards.
    expect(await scrolling.wheel(0, 60)).toBe(false);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
    await scrolling.expectRest('pager', [600, 0]);
  });

  test('is not a column\'s sideways, nor beside it in the view', async ({ scrolling }) => {
    await scrolling.open('web-core-wasm-scroll', 'column');
    expect(await scrolling.wheel(40, 0)).toBe(false);
    // The column is 300px wide, and the view is wider.
    const beside = { x: 360, y: 200 };
    const { x, width } = (await scrolling.view.boundingBox())!;
    expect(x + width).toBeGreaterThan(beside.x);
    expect(await scrolling.wheel(0, 40, beside)).toBe(false);
    await scrolling.expectRest('column', [0, 0]);
    await scrolling.engine.end();
  });

  test('is the column\'s downwards over a row that scrolls sideways', async ({ scrolling }) => {
    await scrolling.open('web-core-wasm-scroll-nested', 'inner');
    await scrolling.wheel(0, 100, { x: 200, y: 75 });
    await scrolling.expectRest('outer', [0, 100]);
    expect(await scrolling.at('inner')).toEqual([0, 0]);
  });

  test('folds a header first and scrolls the content back first', async ({ scrolling }) => {
    await scrolling.open('web-core-wasm-scroll-fold', 'fold');
    for (
      const [by, fold, inner] of [
        [100, 100, 0],
        [100, 200, 0],
        [100, 200, 100],
        [-150, 150, 0],
        [-100, 50, 0],
      ] as const
    ) {
      await scrolling.wheel(0, by);
      await scrolling.expectRest('fold', [0, fold]);
      await scrolling.expectRest('inner', [0, inner]);
    }
  });

  test('is a text area\'s with more to show', async ({ scrolling, page }) => {
    await scrolling.open('web-core-wasm-scroll-controls', 'column');
    const area = page.locator('#area').locator('textarea')
      .or(page.locator('textarea#area'));
    await area.evaluate((element: HTMLTextAreaElement) => {
      element.value = 'line\n'.repeat(40);
      element.scrollTop = 0;
    });
    expect(await scrolling.wheel(0, 40, { x: 200, y: 125 })).toBe(false);
    await expect.poll(() => area.evaluate(({ scrollTop }) => scrollTop))
      .toBe(40);
    await scrolling.expectRest('column', [0, 0]);
  });

  test('has scrolled as its listener returns', async ({ scrolling }) => {
    await scrolling.open('web-core-wasm-scroll', 'column');
    const done = await scrolling.scroller('column').evaluate((scroller) => {
      const event = new WheelEvent('wheel', {
        deltaY: 30,
        bubbles: true,
        composed: true,
        cancelable: true,
      });
      scroller.dispatchEvent(event);
      return [event.defaultPrevented, scroller.scrollTop];
    });
    expect(done).toEqual([true, 30]);
  });
});

test.describe('a finger', () => {
  test('scrolls a column less the slop, and makes no tap', async ({ scrolling, page }) => {
    await scrolling.open('web-core-wasm-scroll', 'column');
    await scrolling.drag(MIDDLE, 0, -100 - SLOP);
    await scrolling.expectRest('column', [0, 100]);
    await expect.poll(() => scrolling.heard()).toContain('scroll column');
    expect(await scrolling.presses()).toEqual([]);
    await page.touchscreen.tap(MIDDLE.x, MIDDLE.y);
    await expect.poll(() => scrolling.presses()).toEqual(['tap column']);
  });

  test('has scrolled as the listener of its move returns', async ({ scrolling }) => {
    await scrolling.open('web-core-wasm-scroll', 'column');
    const tops = await scrolling.scroller('column').evaluate((scroller) => {
      const point = (type: string, clientY: number) =>
        scroller.dispatchEvent(
          new PointerEvent(type, {
            pointerId: 77,
            pointerType: 'touch',
            isPrimary: true,
            button: type === 'pointermove' ? -1 : 0,
            buttons: 1,
            clientX: 200,
            clientY,
            bubbles: true,
            composed: true,
            cancelable: true,
          }),
        );
      point('pointerdown', 200);
      const tops = [195, 140, 100].map((y) => {
        point('pointermove', y);
        return scroller.scrollTop;
      });
      point('pointercancel', 100);
      return tops;
    });
    expect(tops).toEqual([0, 60 - SLOP, 100 - SLOP]);
  });

  test('stops a fling, which is no press of the card', async ({ scrolling, page }) => {
    await scrolling.open('web-core-wasm-scroll-controls', 'column');
    const session = await scrolling.session;
    await scrolling.everyFrame('column');
    // Where the column is as a finger comes down.
    await scrolling.scroller('column').evaluate((element) => {
      const downs: number[] = [];
      Object.assign(globalThis, { downs });
      document.addEventListener('pointerdown', () => {
        downs.push(element.scrollTop);
      }, true);
    });
    const downs = () =>
      page.evaluate(() => (globalThis as unknown as { downs: number[] }).downs);

    await scrolling.fling({ x: 200, y: 300 }, 0, -240, FAST);
    // Further than the finger went: the fling goes on after it.
    await expect.poll(async () => (await scrolling.at('column'))[1])
      .toBeGreaterThan(400);
    await scrolling.forget();
    await touch(session, 'touchStart', [MIDDLE]);
    const [, held] = await scrolling.rest('column');
    await page.waitForTimeout(LONG_MS);
    expect(await scrolling.at('column')).toEqual([0, held]);
    // The nearest pixel to where it was. Left alone, it went on by hundreds.
    expect(Math.abs(held - (await downs())[1]!)).toBeLessThanOrEqual(1);
    await touch(session, 'touchEnd', []);
    await page.waitForTimeout(SETTLE_MS);
    expect(await scrolling.presses()).toEqual([]);

    // Nor is a click of a pointer before the next press.
    const click = (detail: number) =>
      page.locator('#column').evaluate((column, detail) => {
        column.dispatchEvent(
          new MouseEvent('click', { detail, bubbles: true, composed: true }),
        );
      }, detail);
    await click(1);
    // One no pointer made is a tap.
    await click(0);
    await expect.poll(() => scrolling.presses()).toEqual(['tap column']);
    await scrolling.forget();
    // A press outside the view is the next press.
    await page.touchscreen.tap(20, 20);
    await click(1);
    await expect.poll(() => scrolling.presses()).toEqual(['tap column']);

    const tops = (await page.evaluate(() => offsetsSeen)).map(([, top]) => top);
    // It never goes back, but to the nearest pixel at rest.
    tops.forEach((top, at) => {
      expect(top).toBeGreaterThanOrEqual((tops[at - 1] ?? 0) - 1);
    });

    await scrolling.forget();
    await touch(session, 'touchStart', [MIDDLE]);
    await expect.poll(() => scrolling.presses()).toEqual(['longpress column']);
    await touch(session, 'touchEnd', []);
  });

  test('goes on scrolling when the row under it goes', async ({ scrolling, page }) => {
    await scrolling.open('web-core-wasm-scroll', 'column');
    const session = await scrolling.session;
    // On the row that is 250 px down the column.
    await touch(session, 'touchStart', [{ x: 200, y: 320 }]);
    await touch(session, 'touchMove', [{ x: 200, y: 280 }]);
    await scrolling.expectRest('column', [0, 40 - SLOP]);
    await scrolling.engine.run(
      `void (() => {
        const [column, row] = ['#column', '#column5'].map((id) =>
          __QuerySelector(__GetPageElement(), id, {}));
        __RemoveElement(column, row);
        __FlushElementTree();
      })()`,
      scrolling.view,
    );
    await expect(page.locator('#column5')).toHaveCount(0);
    await touch(session, 'touchMove', [{ x: 200, y: 240 }]);
    await page.waitForTimeout(REST_MS);
    await touch(session, 'touchEnd', []);
    await scrolling.expectRest('column', [0, 80 - SLOP]);
  });

  test('scrolls a pager or the column in it, by its direction', async ({ scrolling }) => {
    await scrolling.open('web-core-wasm-scroll-pager', 'pager');
    await scrolling.drag(MIDDLE, -40, -100);
    const [left, inner] = await scrolling.rest('inner0');
    expect(left).toBe(0);
    expect(inner).toBeGreaterThan(80);
    await scrolling.expectRest('pager', [0, 0]);
    await scrolling.drag(MIDDLE, -180, -40);
    await scrolling.expectRest('pager', [300, 0]);
    expect(await scrolling.at('inner0')).toEqual([0, inner]);
    await scrolling.fling({ x: 100, y: 200 }, 100, 0, 1500);
    await scrolling.expectRest('pager', [0, 0]);
  });

  test('folds a header first and scrolls the content back first', async ({ scrolling }) => {
    await scrolling.open('web-core-wasm-scroll-fold', 'fold');
    await scrolling.drag({ x: 200, y: 330 }, 0, -250 - SLOP);
    await scrolling.expectRest('fold', [0, 200]);
    await scrolling.expectRest('inner', [0, 50]);
    await scrolling.drag(MIDDLE, 0, 100 + SLOP);
    await scrolling.expectRest('fold', [0, 150]);
    await scrolling.expectRest('inner', [0, 0]);
  });

  test('scrolls from an input', async ({ scrolling }) => {
    await scrolling.open('web-core-wasm-scroll-controls', 'column');
    await scrolling.drag({ x: 200, y: 75 }, 0, -20 - SLOP);
    await scrolling.expectRest('column', [0, 20]);
  });
});

test.describe('the axes a scroller takes', () => {
  const claims = (scrolling: Scrolling, ids: string[]) =>
    Promise.all(ids.map((id) =>
      scrolling.scroller(id).evaluate((element) => [
        element.getAttribute('l-scrolls'),
        getComputedStyle(element.lastElementChild!).touchAction,
      ])
    ));

  test('are those of a pager and of a column in it that scrolls', async ({ scrolling }) => {
    await scrolling.open('web-core-wasm-scroll-pager', 'pager');
    expect(await claims(scrolling, ['pager', 'inner0', 'inner1'])).toEqual([
      ['x', 'pan-y pinch-zoom'],
      ['xy', 'pinch-zoom'],
      // Its rows fit.
      ['x', 'pan-y pinch-zoom'],
    ]);
  });

  test('are those of a column and of a row in it', async ({ scrolling }) => {
    await scrolling.open('web-core-wasm-scroll-nested', 'inner');
    expect(await claims(scrolling, ['outer', 'inner'])).toEqual([
      ['y', 'pan-x pinch-zoom'],
      ['xy', 'pinch-zoom'],
    ]);
  });
});

test.describe('a press on a control', () => {
  /** What each press is on, and how far a pull of 60 px on it scrolls by default. */
  const PARTS = [
    'input',
    'textarea',
    'video',
    'iframe',
    'text',
    'unselectable',
    'row',
  ] as const;
  type Part = typeof PARTS[number];
  const PULLED = 60 - SLOP;

  const part = ({ page }: Scrolling, name: Part): Locator => {
    switch (name) {
      case 'text':
      case 'unselectable':
        // The run that draws the text, or the element itself where it does.
        return page.locator(`#${name} [l-run], #${name}:not(:has([l-run]))`)
          .first();
      case 'row':
        return page.locator('#column6');
      default:
        return page.locator(`#column ${name}`);
    }
  };

  const open = async (scrolling: Scrolling) => {
    await scrolling.open('web-core-wasm-scroll-controls', 'column');
    for (const name of PARTS) {
      await part(scrolling, name).waitFor({ state: 'attached' });
    }
  };

  /** How far a press on each part that moves up by 60 px scrolls the column, in the task of its events. */
  const pull = async (scrolling: Scrolling, pointerType: 'touch' | 'mouse') => {
    const moved: Partial<Record<Part, number>> = {};
    for (const name of PARTS) {
      moved[name] = await part(scrolling, name).evaluate(
        (element, pointerType) => {
          const scroller = element.closest('#column')!;
          const before = scroller.scrollTop;
          let after = before;
          for (
            const [type, clientY, button] of [
              ['pointerdown', 200, 0],
              ['pointermove', 140, -1],
              ['pointercancel', 140, 0],
            ] as const
          ) {
            if (type === 'pointercancel') after = scroller.scrollTop;
            element.dispatchEvent(
              new PointerEvent(type, {
                pointerId: 77,
                pointerType,
                isPrimary: true,
                button,
                buttons: 1,
                clientX: 200,
                clientY,
                bubbles: true,
                composed: true,
                cancelable: true,
              }),
            );
          }
          return after - before;
        },
        pointerType,
      );
    }
    return moved;
  };

  const none: Record<Part, number> = {
    input: 0,
    textarea: 0,
    video: 0,
    iframe: 0,
    text: 0,
    unselectable: 0,
    row: 0,
  };

  test('of a finger scrolls but on what the browser operates by it', async ({ scrolling }) => {
    await open(scrolling);
    expect(await pull(scrolling, 'touch')).toEqual({
      ...none,
      input: PULLED,
      text: PULLED,
      unselectable: PULLED,
      row: PULLED,
    });
  });

  test('of a mouse scrolls with the option alone, and not where it selects', async ({ scrolling }) => {
    await open(scrolling);
    expect(await pull(scrolling, 'mouse')).toEqual(none);
    await scrolling.view.evaluate((view) => {
      Object.assign(view, { mouseDragScroll: true });
    });
    expect(await pull(scrolling, 'mouse')).toEqual({
      ...none,
      unselectable: PULLED,
      row: PULLED,
    });
  });

  for (
    const [name, pointerType, stops] of [
      ['textarea', 'touch', false],
      ['video', 'touch', false],
      ['iframe', 'touch', false],
      ['input', 'mouse', false],
      ['input', 'touch', true],
    ] as const
  ) {
    test(`of a ${pointerType} on the ${name} ${stops ? 'stops' : 'leaves'} a fling`, async ({ scrolling }) => {
      await open(scrolling);
      // The page presses in the frames after the finger lifted, so the time the
      // test's own calls take does not count.
      const element = part(scrolling, name);
      await element.evaluate((element, pointerType) => {
        const scroller = element.closest('#column')!;
        const offsets = new Promise<number[]>((resolve) => {
          document.addEventListener('pointerup', async () => {
            const frames = async (count: number) => {
              for (let at = 0; at < count; at += 1) {
                await new Promise((next) => requestAnimationFrame(next));
              }
              return scroller.scrollTop;
            };
            const lifted = await frames(1);
            const pressed = await frames(3);
            element.dispatchEvent(
              new PointerEvent('pointerdown', {
                pointerId: 77,
                pointerType,
                isPrimary: true,
                buttons: 1,
                clientX: 200,
                clientY: 200,
                bubbles: true,
                composed: true,
                cancelable: true,
              }),
            );
            resolve([lifted, pressed, await frames(6)]);
          }, { once: true });
        });
        Object.assign(globalThis, { offsets });
      }, pointerType);
      await scrolling.fling({ x: 200, y: 340 }, 0, -240, FAST);
      const [lifted, pressed, later] = await scrolling.page.evaluate(() =>
        (globalThis as unknown as { offsets: Promise<number[]> }).offsets
      );
      expect(pressed).toBeGreaterThan(lifted!);
      if (stops) expect(Math.abs(later! - pressed!)).toBeLessThanOrEqual(1);
      else expect(later).toBeGreaterThan(pressed! + 10);
    });
  }
});

test.describe('a scroll the browser makes', () => {
  test('is heard, is not written back and is where the engine goes on from', async ({ scrolling, page }) => {
    await scrolling.open('web-core-wasm-scroll', 'column');
    await scrolling.scroller('column').evaluate((scroller) => {
      const { scrollTo } = scroller;
      const writes: unknown[] = [];
      Object.assign(globalThis, { writes });
      scroller.scrollTo = (...to: unknown[]) => {
        writes.push(to);
        (scrollTo as (...to: unknown[]) => void).apply(scroller, to);
      };
      scroller.scrollTop = 333;
    });
    await expect.poll(() => scrolling.heard()).toContain('scroll column');
    await scrolling.expectRest('column', [0, 333]);
    expect(
      await page.evaluate(() =>
        (globalThis as unknown as { writes: unknown[] }).writes
      ),
    ).toEqual([]);
    await scrolling.wheel(0, 100);
    await scrolling.expectRest('column', [0, 433]);
  });

  test('for a key goes to its end with no write against it', async ({ scrolling, page }) => {
    await scrolling.open('web-core-wasm-scroll', 'column');
    await page.mouse.click(MIDDLE.x, MIDDLE.y);
    await scrolling.everyFrame('column');
    await page.keyboard.press('PageDown');
    await expect.poll(async () => (await scrolling.at('column'))[1])
      .toBeGreaterThan(0);
    const [, end] = await scrolling.rest('column');
    // Most of the 300 px the column shows.
    expect(end).toBeGreaterThan(150);
    const tops = (await page.evaluate(() => offsetsSeen)).map(([, top]) => top);
    expect(tops).toEqual(tops.toSorted((a, b) => a - b));
    await scrolling.wheel(0, 50);
    await scrolling.expectRest('column', [0, end + 50]);
  });
});

test('a mouse drags with the option alone, past the edge of the view too', async ({ scrolling, page }) => {
  const { mouse } = page;
  const pull = async () => {
    await mouse.move(MIDDLE.x, MIDDLE.y);
    await mouse.down();
    await mouse.move(MIDDLE.x, 20, { steps: 4 });
    await page.waitForTimeout(REST_MS);
    await mouse.up();
  };
  await scrolling.open('web-core-wasm-scroll', 'column');
  await pull();
  await scrolling.expectRest('column', [0, 0]);
  await scrolling.view.evaluate((view) => {
    view.setAttribute('mouse-drag-scroll', '');
  });
  await scrolling.forget();
  await pull();
  await scrolling.expectRest('column', [0, 180 - SLOP]);
  await expect.poll(() => scrolling.heard()).toContain('scroll column');
  expect(await scrolling.presses()).toEqual([]);
  // The button is up.
  await mouse.move(MIDDLE.x, 120);
  await scrolling.expectRest('column', [0, 180 - SLOP]);
  await scrolling.view.evaluate((view) => {
    view.removeAttribute('mouse-drag-scroll');
  });
  await pull();
  await scrolling.expectRest('column', [0, 180 - SLOP]);
});

test.describe('a frame', () => {
  const OVER_SCROLLS = { x: 200, y: 125 };
  const OVER_STILL = { x: 200, y: 175 };

  const open = async (scrolling: Scrolling) => {
    await scrolling.open('web-core-wasm-scroll-nested', 'outer');
    await scrolling.scroller('framed').waitFor({ state: 'attached' });
    await scrolling.page.locator('#still #target').waitFor({
      state: 'attached',
    });
  };

  test('that scrolls takes the wheel, also at its end', async ({ scrolling }) => {
    await open(scrolling);
    for (const [by, to] of [[60, 60], [100, 100], [100, 100]] as const) {
      expect(await scrolling.wheel(0, by, OVER_SCROLLS)).toBe(true);
      await scrolling.expectRest('framed', [0, to]);
    }
    await scrolling.expectRest('outer', [0, 0]);
  });

  test('that scrolls takes a drag, which taps in no view', async ({ scrolling }) => {
    await open(scrolling);
    await scrolling.drag(OVER_SCROLLS, 0, -40 - SLOP);
    await scrolling.expectRest('framed', [0, 40]);
    await scrolling.expectRest('outer', [0, 0]);
    await scrolling.page.waitForTimeout(SETTLE_MS);
    expect(await scrolling.presses()).toEqual([]);
  });

  test('with nothing to scroll leaves both to the card around it', async ({ scrolling }) => {
    await open(scrolling);
    expect(await scrolling.wheel(0, 40, OVER_STILL)).toBe(true);
    await scrolling.expectRest('outer', [0, 40]);
    await scrolling.drag({ x: 200, y: 135 }, 0, 20 + SLOP);
    await scrolling.expectRest('outer', [0, 20]);
  });

  test('has the mouseDragScroll of the view around it', async ({ scrolling }) => {
    await open(scrolling);
    await scrolling.view.evaluate((view) => {
      Object.assign(view, { mouseDragScroll: true });
    });
    const options = await scrolling.page.locator('#scrolls').evaluate((
      frame,
    ) =>
      [frame, ...frame.querySelectorAll('*')].filter(({ shadowRoot }) =>
        shadowRoot !== null
      ).map((view) => (view as { mouseDragScroll?: boolean }).mouseDragScroll)
    );
    expect(options).toEqual([true]);
  });
});
