// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `tap` and `longpress` of a card under real mouse and touch input: when each is
// dispatched, which `tap` a handled `longpress` takes the place of, and the whole
// event object. The unit tests (`tests/runtime/long-press.test.ts` of
// `web-core-wasm`) have the time and the distance to the millisecond and the
// pixel; what is held here is held well past them.
//
// The card keeps every event its listeners hear in `heard` of its scope. The page
// is scrolled and the view does not stand at its origin, so a coordinate from
// the wrong corner fails.

import type { CDPSession, Page } from '@playwright/test';

import { dragAndHold, expect } from '../../fixtures.js';
import { openCard } from './support/card.js';
import { type EngineTap, test } from './support/engine-tap.js';

/** Longer than the time of a long press, and shorter. */
const LONG_MS = 600;
const SHORT_MS = 200;
/** An event nobody expects has been heard by then. */
const SETTLE_MS = 200;
/** `longPressDuration` of the card that has one. */
const OWN_MS = 1200;

const SCROLLED = 100;
const VIEW = { left: 50, top: 60 };
const VIEW_STYLE = `position: absolute; left: ${VIEW.left}px; top: ${
  VIEW.top + SCROLLED
}px; width: 300px; height: 300px`;

const card = (config = ''): string =>
  `<lynx engine-version="4.2"${config}><script thread="main">
globalThis.heard = []
const plain = ({ id, dataset }) => ({ id, dataset })
const listen = (element, name, form = 'bindEvent') => __AddEvent(element, form, name, { type: 'worklet', value: {} })
globalThis.runWorklet = (value, [event]) => {
  const { target, currentTarget, stopPropagation, stopImmediatePropagation, ...rest } = event
  heard.push({ ...rest, target: plain(target), currentTarget: plain(currentTarget) })
}
globalThis.elements = {}
globalThis.renderPage = () => {
  const page = __CreatePage('0', 0)
  const add = (parent, element, id, style) => {
    __SetID(element, id)
    __SetInlineStyles(element, style)
    __AppendElement(parent, element)
    return elements[id] = element
  }
  const box = 'width: 200px; height: 40px'
  const both = add(page, __CreateView(0), 'both', box)
  listen(both, 'longpress')
  listen(both, 'tap')
  const outer = add(page, __CreateView(0), 'outer', box)
  listen(outer, 'longpress', 'capture-bind')
  listen(add(outer, __CreateView(0), 'inner', box), 'tap')
  listen(add(page, __CreateView(0), 'plain', box), 'tap')
  listen(add(page, __CreateView(0), 'gone', box), 'longpress')
  const scroller = add(page, __CreateScrollView(0), 'scroller', 'width: 200px; height: 100px')
  __SetAttribute(scroller, 'scroll-orientation', 'vertical')
  const tall = add(scroller, __CreateView(0), 'tall', 'width: 200px; height: 600px')
  listen(tall, 'longpress')
  listen(tall, 'tap')
  __FlushElementTree()
}
</script></lynx>`;

interface Point {
  x: number;
  y: number;
}

interface Heard {
  type: string;
  timestamp: number;
  currentTarget: { id: string };
}

declare global {
  /** The messages of the view's `error` events. */
  // eslint-disable-next-line no-var
  var viewErrors: string[];
  /** The types of the events the browser made of the input. */
  // eslint-disable-next-line no-var
  var browserEvents: string[];
}

class Gestures {
  readonly page: Page;
  readonly #engine: EngineTap;

  constructor(page: Page, engine: EngineTap) {
    this.page = page;
    this.#engine = engine;
  }

  async open(source: string): Promise<void> {
    const { page } = this;
    await page.addInitScript(() => {
      globalThis.viewErrors = [];
      globalThis.browserEvents = [];
      addEventListener('error', (event) => {
        const { detail } = event as unknown as CustomEvent;
        if (detail !== undefined) {
          viewErrors.push(String(detail.error?.message));
        }
      }, true);
      for (const name of ['click', 'pointercancel']) {
        addEventListener(name, () => browserEvents.push(name), true);
      }
    });
    await openCard(page, source, VIEW_STYLE);
    await page.addStyleTag({
      content: 'body { position: static; height: 3000px }',
    });
    await page.evaluate((top) => {
      scrollTo(0, top);
    }, SCROLLED);
    await expect(page.locator('#tall')).toHaveCSS('height', '600px');
  }

  /** A point of the element with this id. */
  async at(id: string): Promise<Point> {
    const { x, y } = (await this.page.locator(`#${id}`).boundingBox())!;
    return { x: x + 30, y: y + 20 };
  }

  /** What the browser made of the input. */
  browser(): Promise<string[]> {
    return this.page.evaluate(() => browserEvents);
  }

  /** The value of `expression` in the card's scope. */
  run<T>(expression: string): Promise<T> {
    return this.#engine.run<T>(expression, this.page.locator('#view'));
  }

  /** That the card has heard `expected` since it was opened, and nothing else. */
  async expectHeard(expected: string[]): Promise<void> {
    const names = async () =>
      (await this.run<Heard[]>('heard')).map(({ type, currentTarget }) =>
        `${type} ${currentTarget.id}`
      );
    await expect.poll(names).toEqual(expected);
    await this.page.waitForTimeout(SETTLE_MS);
    expect(await names()).toEqual(expected);
  }

  /** The whole object of the last event heard, a `type` on `id` at `point`. */
  async expectLast(type: string, id: string, point: Point): Promise<void> {
    const { eventPhase: _, ...event } = (await this.run<
      (Heard & { eventPhase?: number })[]
    >('heard')).at(-1)!;
    expect(event.timestamp).toBeGreaterThan(0);
    const x = point.x - VIEW.left;
    const y = point.y - VIEW.top;
    const element = { id, dataset: {} };
    const touches = [{
      identifier: 0,
      x,
      y,
      pageX: x,
      pageY: y,
      clientX: x,
      clientY: y,
    }];
    expect(event).toStrictEqual({
      timestamp: event.timestamp,
      type,
      detail: { x, y },
      params: {},
      touches,
      changedTouches: touches,
      clientX: point.x,
      clientY: point.y,
      pageX: point.x,
      pageY: point.y + SCROLLED,
      target: element,
      currentTarget: element,
    });
  }

  /** Holds the mouse button at `point` for `ms`, and releases it there or at `to`. */
  async press(point: Point, ms: number, to = point): Promise<void> {
    const { mouse } = this.page;
    await mouse.move(point.x, point.y);
    await mouse.down();
    if (to !== point) await mouse.move(to.x, to.y);
    await this.page.waitForTimeout(ms);
    await mouse.up();
  }
}

const gestureTest = test.extend<{ gestures: Gestures; config: string }>({
  config: ['', { option: true }],
  gestures: async ({ page, engine, config }, use) => {
    const gestures = new Gestures(page, engine);
    await gestures.open(card(config));
    await use(gestures);
    expect(await page.evaluate(() => viewErrors)).toEqual([]);
  },
});

const desktop = {
  viewport: { width: 800, height: 600 },
  userAgent: undefined,
  deviceScaleFactor: 1,
  isMobile: false,
};

gestureTest.describe('with the mouse', () => {
  gestureTest.use({ ...desktop, hasTouch: false });

  gestureTest(
    'a held button makes a longpress before its release and no tap',
    async ({ gestures, page }) => {
      const both = await gestures.at('both');
      await page.mouse.move(both.x, both.y);
      await page.mouse.down();
      await page.waitForTimeout(LONG_MS);
      await gestures.expectHeard(['longpress both']);
      await gestures.expectLast('longpress', 'both', both);
      await page.mouse.up();
      await gestures.expectHeard(['longpress both']);
      expect(await gestures.browser()).toEqual(['click']);
    },
  );

  gestureTest(
    'a release before the time makes a tap alone',
    async ({ gestures }) => {
      const both = await gestures.at('both');
      await gestures.press(both, SHORT_MS);
      await gestures.expectHeard(['tap both']);
      await gestures.expectLast('tap', 'both', both);
    },
  );

  gestureTest(
    'a longpress an ancestor hears takes the place of the tap',
    async ({ gestures }) => {
      await gestures.press(await gestures.at('inner'), LONG_MS);
      await gestures.expectHeard(['longpress outer']);
    },
  );

  gestureTest(
    'a longpress nobody on the path hears leaves the tap',
    async ({ gestures }) => {
      await gestures.press(await gestures.at('plain'), LONG_MS);
      await gestures.expectHeard(['tap plain']);
    },
  );

  gestureTest(
    'a move of 6 px does not end the long press',
    async ({ gestures }) => {
      const both = await gestures.at('both');
      await gestures.press(both, LONG_MS, { x: both.x + 6, y: both.y });
      await gestures.expectHeard(['longpress both']);
      await gestures.expectLast('longpress', 'both', both);
    },
  );

  gestureTest(
    'a move of 12 px ends the long press and is still a click',
    async ({ gestures }) => {
      const both = await gestures.at('both');
      const moved = { x: both.x + 12, y: both.y };
      await gestures.press(both, LONG_MS, moved);
      await gestures.expectHeard(['tap both']);
      await gestures.expectLast('tap', 'both', moved);
    },
  );

  gestureTest(
    'HTMLElement.click() makes a tap, also after a long press',
    async ({ gestures, page }) => {
      await gestures.press(await gestures.at('both'), LONG_MS);
      await page.locator('#both').evaluate((element) => {
        (element as HTMLElement).click();
      });
      await gestures.expectHeard(['longpress both', 'tap both']);
    },
  );

  gestureTest(
    'a press that leaves the view at once makes neither',
    async ({ gestures }) => {
      await gestures.press(await gestures.at('both'), LONG_MS, {
        x: 500,
        y: 500,
      });
      await gestures.expectHeard([]);
    },
  );

  gestureTest(
    'an element taken out of the page during the press hears none',
    async ({ gestures, page }) => {
      const gone = await gestures.at('gone');
      await gestures.press(gone, LONG_MS);
      await page.mouse.down();
      await gestures.run(
        '(__RemoveElement(__GetPageElement(), elements.gone), __FlushElementTree(), void 0)',
      );
      await page.waitForTimeout(LONG_MS);
      await page.mouse.up();
      await gestures.expectHeard(['longpress gone']);
    },
  );

  gestureTest.describe(
    'and longPressDuration in the card\'s configuration',
    () => {
      gestureTest.use({
        config: ` config='{"longPressDuration":${String(OWN_MS)}}'`,
      });

      gestureTest('the default time makes a tap', async ({ gestures }) => {
        await gestures.press(await gestures.at('both'), LONG_MS);
        await gestures.expectHeard(['tap both']);
      });

      gestureTest(
        'the card\'s time makes a longpress',
        async ({ gestures }) => {
          await gestures.press(await gestures.at('both'), OWN_MS + 100);
          await gestures.expectHeard(['longpress both']);
        },
      );
    },
  );
});

gestureTest.describe('with a finger', () => {
  gestureTest.use({ ...desktop, hasTouch: true });

  /** One event of the fingers, at `points` after it. */
  const touch = (
    session: CDPSession,
    type: 'touchStart' | 'touchEnd',
    points: Point[],
  ) =>
    session.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points.map((point, id) => ({ ...point, id })),
    });

  gestureTest(
    'a held finger makes a longpress before it lifts and no tap',
    async ({ gestures, page, context }) => {
      const session = await context.newCDPSession(page);
      const both = await gestures.at('both');
      await touch(session, 'touchStart', [both]);
      await page.waitForTimeout(LONG_MS);
      await gestures.expectHeard(['longpress both']);
      await gestures.expectLast('longpress', 'both', both);
      await touch(session, 'touchEnd', []);
      await gestures.expectHeard(['longpress both']);
    },
  );

  gestureTest('a finger that lifts makes a tap', async ({ gestures, page }) => {
    const both = await gestures.at('both');
    await page.touchscreen.tap(both.x, both.y);
    await gestures.expectHeard(['tap both']);
    await gestures.expectLast('tap', 'both', both);
  });

  gestureTest(
    'a second finger ends the long press',
    async ({ gestures, page, context }) => {
      const session = await context.newCDPSession(page);
      const both = await gestures.at('both');
      await touch(session, 'touchStart', [both]);
      await touch(session, 'touchStart', [both, await gestures.at('inner')]);
      await page.waitForTimeout(LONG_MS);
      await touch(session, 'touchEnd', []);
      await gestures.expectHeard([]);
    },
  );

  gestureTest(
    'a finger that scrolls makes neither',
    async ({ gestures, page, context }) => {
      const session = await context.newCDPSession(page);
      const release = await dragAndHold(session, {
        ...await gestures.at('tall'),
        xDistance: 0,
        yDistance: -60,
      });
      await page.waitForTimeout(LONG_MS);
      await release();
      await gestures.expectHeard([]);
      // The engine scrolled with the finger, less the slop, and the browser did not.
      expect(
        await page.locator('#tall').evaluate((element) =>
          element.parentElement!.closest('[l-scrolls]')!.scrollTop
        ),
      ).toBe(52);
      expect(await gestures.browser()).not.toContain('pointercancel');
    },
  );
});
