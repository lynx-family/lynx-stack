// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the specs that scroll cards share: `scrolling`, a card of
// `tests/reactlynx/web-core-wasm-scroll*` with the calls that scroll it and that
// read its offsets, in a browser that animates its own scrolls.
//
// An offset is read from the element the browser scrolls, which for some Lynx
// elements is inside the element with the card's `id`. It has the box of the
// scrollable extent (`l-extent`) as a child.

import type { CDPSession, Locator, Page } from '@playwright/test';

import { dragAndHold, expect } from '../../../fixtures.js';
import { scrollingBrowser } from './browser.js';
import { openCase } from './card.js';
import { type EngineTap, test as base } from './engine-tap.js';
import { type Point, REST_MS, timedSwipe } from './input.js';

export type Offset = [left: number, top: number];

declare global {
  /** Whether each `wheel` the page had was prevented. */
  // eslint-disable-next-line no-var
  var wheels: boolean[];
  /** What `everyFrame` has read. */
  // eslint-disable-next-line no-var
  var offsetsSeen: Offset[];
}

/**
 * How long an offset has to be the same to be at rest, in ms: longer than the end
 * of a fling takes for one pixel, which is about 350 ms, and than the 100 ms after
 * which the runtime lets a turn of the wheel settle.
 */
const STILL_MS = 500;

/**
 * The frames that have to show it in that time, so that a page that is held up is
 * not taken for one at rest. They do not measure the time, because browsers differ
 * in how many frames a second they have.
 */
const STILL_FRAMES = 24;

/** A point in the middle of every scroller of the cards. */
export const MIDDLE: Point = { x: 200, y: 200 };

export class Scrolling {
  readonly page: Page;
  readonly engine: EngineTap;
  #session: Promise<CDPSession> | undefined;

  constructor(page: Page, engine: EngineTap) {
    this.page = page;
    this.engine = engine;
  }

  /** Opens the card `casename` and waits for the scroller `id`. */
  async open(casename: string, id: string): Promise<void> {
    await openCase(this.page, casename);
    await this.page.evaluate(() => {
      globalThis.wheels = [];
      addEventListener('wheel', (event) => {
        wheels.push(event.defaultPrevented);
      });
    });
    await this.scroller(id).waitFor({ state: 'attached' });
  }

  get session(): Promise<CDPSession> {
    return this.#session ??= this.page.context().newCDPSession(this.page);
  }

  get view(): Locator {
    return this.page.locator('#lynxview1');
  }

  /** The element the browser scrolls for the element `id` of the card. */
  scroller(id: string): Locator {
    return this.page.locator(
      `#${id}:has(> [l-extent]), #${id} :has(> [l-extent])`,
    ).first();
  }

  at(id: string): Promise<Offset> {
    return this.scroller(id).evaluate((
      { scrollLeft, scrollTop },
    ) => [scrollLeft, scrollTop]);
  }

  /** The offset of `id` once it is at rest. */
  rest(id: string): Promise<Offset> {
    return this.scroller(id).evaluate(
      (element, [ms, frames]) =>
        new Promise<Offset>((resolve) => {
          let still = 0;
          let since = performance.now();
          let before: Offset = [element.scrollLeft, element.scrollTop];
          const frame = () => {
            const now: Offset = [element.scrollLeft, element.scrollTop];
            if (String(now) === String(before)) still += 1;
            else {
              still = 0;
              since = performance.now();
            }
            before = now;
            if (still >= frames && performance.now() - since >= ms) {
              resolve(now);
            } else requestAnimationFrame(frame);
          };
          requestAnimationFrame(frame);
        }),
      [STILL_MS, STILL_FRAMES] as const,
    );
  }

  /** That `id` comes to rest at `offset`. */
  async expectRest(id: string, offset: Offset): Promise<void> {
    await expect.poll(() => this.at(id)).toEqual(offset);
    expect(await this.rest(id)).toEqual(offset);
  }

  /** That the page around the view has not scrolled. */
  async expectPageStill(): Promise<void> {
    expect(await this.page.evaluate(() => scrollY)).toBe(0);
  }

  /** One turn of the wheel; whether something prevented its default. */
  async wheel(x: number, y: number, at = MIDDLE): Promise<boolean> {
    const { page } = this;
    const count = await page.evaluate(() => wheels.length);
    await page.mouse.move(at.x, at.y);
    await page.mouse.wheel(x, y);
    await page.waitForFunction((count) => wheels.length > count, count);
    return page.evaluate(() => wheels.at(-1)!);
  }

  /** A finger that moves by `(x, y)` and rests before it lifts. */
  async drag(from: Point, x: number, y: number): Promise<void> {
    const lift = await dragAndHold(await this.session, {
      ...from,
      xDistance: x,
      yDistance: y,
    });
    await this.page.waitForTimeout(REST_MS);
    await lift();
  }

  /** A finger that lifts while it moves at `speed` px per second. */
  async fling(
    from: Point,
    x: number,
    y: number,
    speed: number,
  ): Promise<void> {
    await timedSwipe(await this.session, from, { x, y }, speed, 'fling');
  }

  /** What the card has heard, as `<type> <id>`. */
  async heard(): Promise<string[]> {
    return this.engine.run<string[]>('globalThis.heard ?? []', this.view);
  }

  async forget(): Promise<void> {
    await this.engine.run('void (globalThis.heard = [])', this.view);
  }

  /** The `tap` and `longpress` events the card has heard. */
  async presses(): Promise<string[]> {
    return (await this.heard()).filter((name) => !name.startsWith('scroll'));
  }

  /** Reads the offset of `id` in every frame from now on, until the next page. */
  async everyFrame(id: string): Promise<void> {
    await this.scroller(id).evaluate((element) => {
      const run: Offset[] = [];
      globalThis.offsetsSeen = run;
      const frame = () => {
        run.push([element.scrollLeft, element.scrollTop]);
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
  }
}

export const test = base.extend<{ scrolling: Scrolling }>({
  browser: scrollingBrowser(1),
  scrolling: async ({ page, engine }, use) => {
    await use(new Scrolling(page, engine));
  },
});
