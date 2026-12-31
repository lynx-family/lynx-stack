// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Scroll-driven animations of a card in `web-core-wasm`: the engine gives them to
// the browser (`src/engine/animation.rs`), which samples them in the frame that
// draws the offset.
//
// The card `web-core-wasm-progress` is shown twice in one page: as it is, and with
// `ScrollTimeline` and `ViewTimeline` taken from the page, where the engine
// computes every value. The second is what the first is compared with, so no
// expected value is written here.
//
// At rest, a finger that stays down keeps a scroller at an offset between its snap
// positions, and the values of both views at the same offsets are compared. The
// browser's are read first, once they are the same for three frames. The engine's
// come with a message of its Worker, which a loaded machine delays, so they are
// waited for until they are the browser's.
//
// In motion, every frame of a fling is read, and each value is compared with the
// one at rest for the offset of that same frame, for the items in the scrollport.
//
// A frame is read where it is laid out and no script of it is left to run, in the
// callback of a `ResizeObserver`. In a task after the frame, the page may have
// applied another flush: the offset read there is the next frame's, and the
// browser samples its timelines for that only as it makes the next frame.

import type { CDPSession, Page } from '@playwright/test';

import { test as base } from './support/engine-tap.js';
import { expect } from './support/expect.js';
import {
  desktop,
  type Point,
  REST_MS,
  timedSwipe,
  touch,
} from './support/input.js';
import { addView } from './support/view.js';

type Value = [opacity: string, transform: string];

/** The scrollers of the card, by their `id`. */
type Scroller = 'cover' | 'circle' | 'list';

interface Frame {
  offset: number;
  values: Value[];
  /** Which of them stood in the scrollport. */
  seen: boolean[];
}

/** What the page reads of the view it shows. `what` is a swiper, for its items, or the `id` of an element. */
interface Reader {
  elements: (what: string) => HTMLElement[];
  offset: (id: string) => number;
  middle: (id: string) => Point;
  values: (what: string) => Value[];
  /** What `get` answers in the next frame, as that frame is drawn. */
  inFrame: <T>(get: () => T) => Promise<T>;
  /** Every frame until the scroller has moved and stood still for 60 of them. */
  record: (id: string) => Promise<Frame[]>;
}

declare global {
  /* eslint-disable no-var */
  var reader: Reader;
  var recorded: Promise<Frame[]>;
  /* eslint-enable no-var */
}

function installReader(): void {
  const root = () => document.querySelector(lynxViewTag)!.shadowRoot!;
  /** The element the browser scrolls, which has the box of the extent as a child. */
  const scrollerOf = (id: string) =>
    root().querySelector<HTMLElement>(
      `#${id}:has(> [l-extent]), #${id} :has(> [l-extent])`,
    )!;
  const elements: Reader['elements'] = (what) =>
    what === 'cover' || what === 'circle'
      ? ([...scrollerOf(what).children] as HTMLElement[]).filter((element) =>
        !element.hasAttribute('l-extent')
        && element.style.visibility !== 'hidden'
      )
      : [root().querySelector<HTMLElement>(`#${what}`)!];
  const read = (elements: HTMLElement[]) =>
    elements.map((element): Value => {
      const { opacity, transform } = getComputedStyle(element);
      return [opacity, transform];
    });
  const probe = document.createElement('div');
  probe.style.cssText =
    'position: absolute; visibility: hidden; width: 1px; height: 1px';
  document.body.append(probe);
  let atEnd: (() => void) | undefined;
  new ResizeObserver(() => {
    atEnd?.();
    atEnd = undefined;
  }).observe(probe);
  const inFrame: Reader['inFrame'] = (get) =>
    new Promise((resolve) => {
      requestAnimationFrame(() => {
        probe.style.width = probe.style.width === '1px' ? '2px' : '1px';
        atEnd = () => resolve(get());
      });
    });
  globalThis.reader = {
    elements,
    inFrame,
    offset: (id) => scrollerOf(id)[id === 'list' ? 'scrollTop' : 'scrollLeft'],
    values: (what) => read(elements(what)),
    middle: (id) => {
      const { left, top, width, height } = scrollerOf(id)
        .getBoundingClientRect();
      return { x: left + width / 2, y: top + height / 2 };
    },
    record: async (id) => {
      const scroller = scrollerOf(id);
      const items = elements(id);
      const frames: Frame[] = [];
      for (let still = 0, moved = false; !moved || still < 60;) {
        const frame = await inFrame(() => {
          const offset = scroller.scrollLeft;
          return {
            offset,
            values: read(items),
            seen: items.map(({ offsetLeft, offsetWidth }) =>
              offsetLeft < offset + scroller.clientWidth
              && offsetLeft + offsetWidth > offset
            ),
          };
        });
        still = frames.at(-1)?.offset === frame.offset ? still + 1 : 0;
        moved ||= frames.length > 0 && still === 0;
        frames.push(frame);
      }
      return frames;
    },
  };
}

/** Stylo solves a Bezier easing to 1/200 of its input, which turns an item by up to half a degree. */
const NEAR = 0.01;
const NEAR_PX = 0.6;

/** The 16 numbers of a computed `transform`. */
function numbers(transform: string): number[] {
  const matrix = /^matrix(3d)?\((.*)\)$/.exec(transform);
  const values = matrix?.[2]!.split(',').map(Number) ?? [1, 0, 0, 1, 0, 0];
  if (matrix?.[1] !== undefined) return values;
  const [a, b, c, d, e, f] = values as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  return [a, b, 0, 0, c, d, 0, 0, 0, 0, 1, 0, e, f, 0, 1];
}

/** How far apart two values are, in units of what is allowed. */
function apart(left: Value, right: Value): number {
  const [a, b] = [numbers(left[1]), numbers(right[1])];
  return Math.max(
    Math.abs(Number(left[0]) - Number(right[0])) / NEAR,
    ...a.map((value, index) =>
      Math.abs(value - b[index]!) / (index >= 12 ? NEAR_PX : NEAR)
    ),
  );
}

const equal = (left: Value[], right: Value[], seen?: boolean[]): boolean =>
  left.length === right.length
  && left.every((value, index) =>
    seen?.[index] === false || apart(value, right[index]!) <= 1
  );

/** How far a finger goes before it drags. */
const SLOP = 8;
/** The offsets of the circular one stay under this. */
const PERIOD = 900;
/** The largest offset of the others. */
const END = { cover: 720, list: 620 };
/** Where each stands at first; the circular one has its first item in the middle, over the seam of its period. */
const HOME = { cover: 0, circle: 840, list: 0 };

/** How long a scroller may take to follow the finger, in ms. */
const REACH_MS = 10_000;

class Progress {
  readonly page: Page;
  readonly #session: CDPSession;

  constructor(page: Page, session: CDPSession) {
    this.page = page;
    this.#session = session;
  }

  /** Shows the card in place of the one before, with or without the timelines of the browser. */
  async show(timelines: boolean): Promise<void> {
    const { page } = this;
    await page.evaluate((timelines) => {
      document.querySelector(lynxViewTag)?.remove();
      const names = globalThis as unknown as Record<string, unknown>;
      for (const name of ['ScrollTimeline', 'ViewTimeline']) {
        names[`kept${name}`] ??= names[name];
        if (timelines) names[name] = names[`kept${name}`];
        else delete names[name];
      }
    }, timelines);
    // A finger that takes the circular one over two periods stays in the window.
    await addView(
      page,
      'view',
      '/dist/web-core-wasm-progress.web.bundle',
      'position: absolute; left: 1100px; top: 450px; width: 400px; height: 500px',
    );
    await page.locator('#view #ticking').waitFor({ state: 'attached' });
    await expect.poll(async () => (await this.values('circle')).length)
      .toBe(5);
  }

  offset(id: Scroller): Promise<number> {
    return this.page.evaluate((id) => reader.offset(id), id);
  }

  middle(id: Scroller): Promise<Point> {
    return this.page.evaluate((id) => reader.middle(id), id);
  }

  values(what: string): Promise<Value[]> {
    return this.page.evaluate(
      (what) => reader.inFrame(() => reader.values(what)),
      what,
    );
  }

  /** The values once they are the same for three frames. */
  still(what: string): Promise<Value[]> {
    return this.page.evaluate(async (what) => {
      for (let still = 0, before = '';;) {
        const values = await reader.inFrame(() => reader.values(what));
        const now = JSON.stringify(values);
        still = now === before ? still + 1 : 0;
        before = now;
        if (still === 2) return values;
      }
    }, what);
  }

  /** Until the scroller has stood still for 30 frames. */
  async settled(id: Scroller): Promise<void> {
    await this.page.evaluate(async (id) => {
      for (let still = 0, before = Number.NaN; still < 30;) {
        const now = await reader.inFrame(() => reader.offset(id));
        still = now === before ? still + 1 : 0;
        before = now;
      }
    }, id);
  }

  /** Until the scroller stands at `offset`. It looks in every frame, as a fling has over a hundred offsets. */
  async #reaches(id: Scroller, offset: number): Promise<void> {
    await this.page.evaluate(async ([id, offset, limit]) => {
      const end = performance.now() + limit;
      while (reader.offset(id) !== offset) {
        if (performance.now() > end) {
          throw new Error(
            `${id} stands at ${String(reader.offset(id))}, not at ${
              String(offset)
            }`,
          );
        }
        await reader.inFrame(() => {});
      }
    }, [id, offset, REACH_MS] as const);
  }

  /** How many animations of the browser each element of `what` has. */
  animations(what: string): Promise<number[]> {
    return this.page.evaluate(
      (what) =>
        reader.elements(what).map((element) => element.getAnimations().length),
      what,
    );
  }

  /**
   * Takes the scroller through `offsets` with one finger that stays down, and calls
   * `at` at each. `offsets` go on over the seam of the circular one.
   */
  async hold(
    id: Scroller,
    offsets: number[],
    at: (offset: number) => Promise<void> = async () => {},
  ): Promise<void> {
    const from = await this.middle(id);
    const start = await this.offset(id);
    await touch(this.#session, 'touchStart', [from]);
    let slop = 0;
    for (const offset of offsets) {
      const by = offset - start;
      // The finger stays where it is for the offset the scroller starts at.
      if (by !== 0 || slop !== 0) {
        slop ||= Math.sign(by) * SLOP;
        const travel = by + slop;
        await touch(this.#session, 'touchMove', [
          id === 'list'
            ? { x: from.x, y: from.y - travel }
            : { x: from.x - travel, y: from.y },
        ]);
      }
      await this.#reaches(
        id,
        id === 'circle' ? offset % PERIOD : Math.min(offset, END[id]),
      );
      await at(offset);
    }
    await this.page.waitForTimeout(REST_MS);
    await touch(this.#session, 'touchEnd', []);
    await this.settled(id);
  }

  /** Back to where every scroller starts. */
  async home(id: Scroller): Promise<void> {
    await this.hold(id, [HOME[id]]);
    expect(await this.offset(id)).toBe(HOME[id]);
  }

  /** The values of `what` at each of `offsets`. */
  async valuesAt(
    id: Scroller,
    what: string,
    offsets: number[],
  ): Promise<Map<number, Value[]>> {
    const values = new Map<number, Value[]>();
    await this.hold(id, offsets, async (offset) => {
      values.set(offset, await this.still(what));
    });
    return values;
  }

  /** Every frame of a finger that lifts while it moves, and of the fling. */
  async fling(id: Scroller): Promise<Frame[]> {
    const { page } = this;
    await page.evaluate((id) => {
      globalThis.recorded = reader.record(id);
    }, id);
    await timedSwipe(
      this.#session,
      await this.middle(id),
      { x: -300, y: 0 },
      1500,
      'fling',
    );
    return page.evaluate(() => recorded);
  }
}

const test = base.extend<{ progress: Progress }>({
  progress: async ({ page, context }, use) => {
    await page.goto('/');
    await page.evaluate(installReader);
    await use(new Progress(page, await context.newCDPSession(page)));
  },
});

test.use({
  ...desktop,
  viewport: { width: 2600, height: 1400 },
  hasTouch: true,
});

const CASES: {
  title: string;
  id: Scroller;
  what: string;
  offsets: number[];
}[] = [
  {
    title: 'the items of a coverflow swiper',
    id: 'cover',
    what: 'cover',
    offsets: [0, 75, 150, 211, 300, 640, 900, 1200],
  },
  {
    // `ts/scroll/circular.ts` moves its items by a margin.
    title: 'the items of a circular one over more than a period',
    id: 'circle',
    what: 'circle',
    offsets: [0, 40, 150, 301, 740, 1120, 1340, 1499, 1700],
  },
  {
    title: 'an item that snaps',
    id: 'list',
    what: 'turn',
    offsets: [0, 37, 100, 150, 179, 260],
  },
  {
    // `ts/scroll/sticky.ts` holds it.
    title: 'a sticky item',
    id: 'list',
    what: 'stick',
    offsets: [0, 60, 150, 170, 230, 300, 380, 420],
  },
  {
    title: 'an item on a scroll() timeline',
    id: 'list',
    what: 'reveal',
    offsets: [0, 90, 200, 420],
  },
];

for (const { title, id, what, offsets } of CASES) {
  test(`${title}: the browser has the values of the engine at every offset`, async ({ progress }) => {
    await progress.show(true);
    for (const count of await progress.animations(what)) expect(count).toBe(1);
    const values = await progress.valuesAt(id, what, offsets);
    await progress.home(id);

    await progress.show(false);
    for (const count of await progress.animations(what)) expect(count).toBe(0);
    await progress.hold(id, offsets, async (offset) => {
      const browser = values.get(offset)!;
      await expect.poll(async () => {
        const engine = await progress.values(what);
        return equal(browser, engine) ? 'equal' : { browser, engine };
      }, `${what} at ${String(offset)}`).toBe('equal');
    });
    await progress.home(id);
  });
}

test('an element with an animation on the clock too has both in one place', async ({ progress }) => {
  await progress.show(true);
  expect(await progress.animations('ticking')).toEqual([2]);
  await progress.show(false);
  expect(await progress.animations('ticking')).toEqual([0]);
});

test('the browser is told of no snapping, and the sticky box is in its wrapper', async ({ page, progress }) => {
  await progress.show(true);
  expect(
    await page.evaluate(() => {
      const turn = reader.elements('turn')[0]!;
      return [
        turn.style.transform !== '',
        getComputedStyle(turn).scrollSnapAlign,
      ];
    }),
  ).toEqual([true, 'none']);
  expect(
    await page.evaluate(() =>
      reader.elements('stick')[0]!.parentElement!.hasAttribute('l-sticky')
    ),
  ).toBe(true);
});

for (const id of ['cover', 'circle'] as const) {
  test(`every frame of a fling has the values of its own offset: ${id}`, async ({ progress }) => {
    // The finger goes to each offset the fling had.
    test.setTimeout(120_000);
    await progress.show(true);
    const frames = await progress.fling(id);
    await progress.home(id);
    const moving = frames.filter(({ offset }, index) =>
      index > 0 && offset !== frames[index - 1]!.offset
    );
    expect(moving.length).toBeGreaterThan(5);
    const offsets = [...new Set(moving.map(({ offset }) => offset))]
      .toSorted((a, b) => a - b);
    const belongs = await progress.valuesAt(id, id, offsets);
    const late = moving.filter(({ offset, values, seen }) =>
      !equal(values, belongs.get(offset)!, seen)
    );
    expect(late).toEqual([]);
    await progress.home(id);
  });
}
