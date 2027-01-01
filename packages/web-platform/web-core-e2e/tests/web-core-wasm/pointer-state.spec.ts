// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `:active` and `:hover` of a card's rules in `web-core-wasm`, under the mouse
// and fingers. What is read is the computed style of the drawn elements. The page
// also records what each flush leaves of the two states, so one that lasted for a
// flush only is seen, and the `event` messages it posts to the engine, so an
// extra one is seen too.

import type { Page } from '@playwright/test';

import { expect } from '../../fixtures.js';
import { openCase } from './support/card.js';
import { test as base } from './support/engine-tap.js';
import { desktop, type Point, touch } from './support/input.js';

interface State {
  active: string[];
  hovered: string[];
}

declare global {
  /* eslint-disable no-var */
  /** The pointer events a shadow root or the document has a listener for. */
  var pointerListeners: string[];
  /** The events of a press the window has had. */
  var pressEvents: string[];
  /** The state after each flush, without those that left it as it was. */
  var flushes: State[];
  var readState: () => State;
  /* eslint-enable no-var */
}

/** A flush or a message nobody expects has come by then. */
const SETTLE_MS = 200;
/** Longer than a press takes to start the browser's own drag of a selection on macOS. */
const HOLD_MS = 200;
/** A point of the page outside the view. */
const OUTSIDE = { x: 600, y: 400 };

function watchPage(): void {
  const names = new Set([
    'pointerdown',
    'pointerup',
    'pointercancel',
    'pointerover',
    'pointerout',
  ]);
  globalThis.pointerListeners = [];
  for (const target of [ShadowRoot.prototype, document]) {
    const { addEventListener } = target;
    target.addEventListener = function(
      this: EventTarget,
      ...args: Parameters<EventTarget['addEventListener']>
    ) {
      if (names.has(args[0])) pointerListeners.push(args[0]);
      addEventListener.apply(
        this as Document,
        args as Parameters<Document['addEventListener']>,
      );
    };
  }
  globalThis.pressEvents = [];
  for (
    const name of ['pointerdown', 'pointerup', 'pointercancel', 'dragstart']
  ) {
    window.addEventListener(name, () => pressEvents.push(name), true);
  }
}

class States {
  readonly #page: Page;

  constructor(page: Page) {
    this.#page = page;
  }

  /** Opens the card and records its flushes. */
  async open(): Promise<void> {
    const page = this.#page;
    await openCase(page, 'web-core-wasm-pointer-state');
    await page.waitForFunction(() => {
      const root = document.querySelector('#lynxview1')!.shadowRoot!;
      const picture = root.querySelector<HTMLImageElement>('#picture');
      return picture !== null && picture.complete && picture.naturalWidth > 0
        && root.querySelector('#first')!.getBoundingClientRect().height === 40;
    });
    await page.evaluate(() => {
      const root = document.querySelector('#lynxview1')!.shadowRoot!;
      const boxes = [...root.querySelectorAll('.box, #picture')];
      const which = (
        property: 'backgroundColor' | 'opacity',
        value: string,
      ) =>
        boxes.filter((box) => getComputedStyle(box)[property] === value)
          .map(({ id }) => id);
      globalThis.readState = () => ({
        active: which('backgroundColor', 'rgb(255, 0, 0)'),
        hovered: which('opacity', '0.5'),
      });
      globalThis.flushes = [];
      new MutationObserver(() => {
        const now = readState();
        if (JSON.stringify(flushes.at(-1)) !== JSON.stringify(now)) {
          flushes.push(now);
        }
      }).observe(root, { subtree: true, childList: true, attributes: true });
    });
    await this.expect([], []);
  }

  /** Waits for the state, and that no later flush changes it. */
  async expect(active: string[], hovered: string[]): Promise<void> {
    const read = () => this.#page.evaluate(() => readState());
    await expect.poll(read).toEqual({ active, hovered });
    await this.#page.waitForTimeout(SETTLE_MS);
    expect(await read()).toEqual({ active, hovered });
  }

  /** The point 20 px below the middle of the top edge of the box `id`. */
  async middle(id: string): Promise<Point> {
    const { x, y, width } = (await this.#page.locator(`#${id}`).boundingBox())!;
    return { x: x + width / 2, y: y + 20 };
  }

  /** Runs `step` and gives the flushes and the messages it made. */
  async during(
    step: () => Promise<void>,
  ): Promise<
    { events: [name: string, hasTarget: boolean][]; flushes: State[] }
  > {
    await this.#page.evaluate(() => {
      cardMessages.length = flushes.length = 0;
    });
    await step();
    return {
      events: await posted(this.#page),
      flushes: await this.#page.evaluate(() => flushes),
    };
  }
}

/** The `event` messages the page has posted. */
const posted = (page: Page) =>
  page.evaluate(() =>
    cardMessages.filter(({ type }) => type === 'event').map((message) => {
      const { name, target } = message as unknown as {
        name: string;
        target: unknown;
      };
      return [name, target !== null] as [string, boolean];
    })
  );

const test = base.extend<{ states: States }>({
  states: async ({ page, engine: _ }, use) => {
    await page.addInitScript(watchPage);
    await use(new States(page));
  },
});

test.use(desktop);

test('a card with such rules has one listener for each event, and the release on the document too', async ({ page, states }) => {
  await states.open();
  expect((await page.evaluate(() => pointerListeners)).toSorted()).toEqual([
    'pointercancel',
    'pointercancel',
    'pointerdown',
    'pointerout',
    'pointerover',
    'pointerup',
    'pointerup',
  ]);
});

test('a card without them has no pointer listener and posts no event', async ({ page, states: _ }) => {
  await openCase(page, 'basic-pink-rect');
  const { mouse } = page;
  await page.locator('#target').hover();
  await mouse.down();
  await mouse.move(OUTSIDE.x, OUTSIDE.y);
  await mouse.up();
  await page.waitForTimeout(SETTLE_MS);
  expect(await page.evaluate(() => pointerListeners)).toEqual([]);
  expect(await posted(page)).toEqual([]);
});

test('the mouse hovers one box at a time, with one message and one flush for each', async ({ page, states }) => {
  await states.open();
  const { mouse } = page;
  const first = await states.middle('first');
  const second = await states.middle('second');
  const entered = await states.during(async () => {
    await mouse.move(first.x, first.y);
    await states.expect([], ['first']);
  });
  expect(entered.events).toEqual([['pointerover', true]]);
  const moved = await states.during(async () => {
    await mouse.move(second.x, second.y);
    await states.expect([], ['second']);
  });
  expect(moved).toEqual({
    events: [['pointerover', true]],
    flushes: [{ active: [], hovered: ['second'] }],
  });
  const left = await states.during(async () => {
    await mouse.move(OUTSIDE.x, OUTSIDE.y);
    await states.expect([], []);
  });
  expect(left.events).toEqual([['pointerout', true]]);
});

test('a pressed box is active until the release, wherever that is', async ({ page, states }) => {
  await states.open();
  const { mouse } = page;
  const first = await states.middle('first');
  const second = await states.middle('second');
  await mouse.move(first.x, first.y);
  await mouse.down();
  await states.expect(['first'], ['first']);
  await mouse.move(second.x, second.y);
  await states.expect(['first'], ['second']);
  await mouse.up();
  await states.expect([], ['second']);
  expect(await page.evaluate(() => getSelection()!.type)).toBe('None');

  // Had the press above selected something, this one would make Chrome drag the
  // selection and cancel the pointer: at once on Linux, and on macOS for a press
  // that was held.
  await mouse.move(first.x, first.y);
  await mouse.down();
  await page.waitForTimeout(HOLD_MS);
  await mouse.move(OUTSIDE.x, OUTSIDE.y);
  await states.expect(['first'], []);
  const released = await states.during(async () => {
    await mouse.up();
    await states.expect([], []);
  });
  expect(released.events).toEqual([['pointerup', false]]);
  // A press that starts there is not the card's.
  const elsewhere = await states.during(async () => {
    await mouse.down();
    await mouse.up();
    await states.expect([], []);
  });
  expect(elsewhere.events).toEqual([]);
});

test('a box with listeners has the states too, and its card hears each event once', async ({ page, states }) => {
  await states.open();
  const { mouse } = page;
  const log = page.locator('#log');
  const listen = page.locator('#listen');
  await listen.click();
  await expect(listen).toHaveCSS('background-color', 'rgb(0, 0, 255)');
  const heard = await states.middle('heard');
  const second = await states.middle('second');
  await mouse.move(heard.x, heard.y);
  await mouse.down();
  await states.expect(['heard'], ['heard']);
  await mouse.up();
  await expect(log).toHaveText('over down up');
  const crossed = await states.during(async () => {
    await mouse.move(second.x, second.y);
    await states.expect([], ['second']);
    await expect(log).toHaveText('over down up out');
  });
  // Without a listener the `pointerout` of a crossing is not sent.
  expect(crossed.events).toEqual([['pointerout', true], ['pointerover', true]]);
  expect(crossed.flushes.filter(({ hovered }) => hovered.length !== 1))
    .toEqual([]);

  await mouse.move(heard.x, heard.y);
  await mouse.down();
  await mouse.move(OUTSIDE.x, OUTSIDE.y);
  await mouse.up();
  await states.expect([], []);
  // The release outside the view ends the press and is no event of the box.
  await expect(log).toHaveText('over down up out over down out');
});

test('a release outside the window ends the press', async ({ page, states }) => {
  await states.open();
  const { mouse } = page;
  const first = await states.middle('first');
  await mouse.move(first.x, first.y);
  await mouse.down();
  await states.expect(['first'], ['first']);
  await mouse.move(-30, -30);
  await mouse.up();
  await states.expect([], []);
});

// An `<img>` is draggable by default, whatever its `user-select` is.
test('a press on a picture that moves is not a drag of the image', async ({ page, states }) => {
  await states.open();
  const { mouse } = page;
  const picture = await states.middle('picture');
  const first = await states.middle('first');
  await mouse.move(picture.x, picture.y);
  await mouse.down();
  await page.waitForTimeout(HOLD_MS);
  await mouse.move(first.x, first.y);
  await states.expect(['picture'], ['first']);
  await mouse.up();
  await states.expect([], ['first']);
  expect(await page.evaluate(() => pressEvents))
    .toEqual(['pointerdown', 'pointerup']);
});

test.describe('with fingers', () => {
  test.use({ hasTouch: true });

  test('the first presses and the second does not', async ({ page, context, states }) => {
    await states.open();
    const session = await context.newCDPSession(page);
    const first = await states.middle('first');
    const second = await states.middle('second');
    await touch(session, 'touchStart', [first]);
    await states.expect(['first'], ['first']);
    await touch(session, 'touchStart', [first, second]);
    await states.expect(['first'], ['second']);
    await touch(session, 'touchEnd', []);
    await states.expect([], []);
  });

  test('one that scrolls presses no longer', async ({ page, context, states }) => {
    await states.open();
    const session = await context.newCDPSession(page);
    const { x, y } = await states.middle('tall');
    await touch(session, 'touchStart', [{ x, y }]);
    await states.expect(['tall'], ['tall']);
    for (let step = 1; step <= 6; step += 1) {
      await touch(session, 'touchMove', [{ x, y: y - step * 10 }]);
    }
    await states.expect([], ['tall']);
    expect(await page.evaluate(() => pressEvents)).toEqual(['pointerdown']);
    await touch(session, 'touchEnd', []);
    await states.expect([], []);
  });
});
