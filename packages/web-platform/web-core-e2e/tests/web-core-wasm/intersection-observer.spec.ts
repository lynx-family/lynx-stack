// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `lynx.createIntersectionObserver` of a card: an observer the background script
// makes, which is the browser's own in the page, and the entries its callback gets.
// The rectangles are the browser's, so the view does not stand at the origin of
// the page, where one that is not counted from the corner of the view would look
// right. The choice of the thresholds, the margins and the targets is tested in
// Node against a made-up observer (`tests/builtins/intersection-observer.test.ts` of
// `web-core-wasm`).

import type { Worker } from '@playwright/test';

import {
  type BackgroundLynx,
  backgroundWith,
  backgroundWorkers,
} from './support/background-card.js';
import { type CardView, test as base } from './support/card-view.js';
import { expect } from './support/expect.js';
import { desktop } from './support/input.js';
import { addView, drawn } from './support/view.js';

/** The place of the view in the page. */
const AT = { x: 30, y: 40 };
const STYLE =
  `position: absolute; left: ${AT.x}px; top: ${AT.y}px; width: 300px; height: 300px`;

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
interface Entry {
  isIntersecting: boolean;
  intersectionRatio: number;
  relativeRect: Rect;
  boundingClientRect: Rect;
  intersectionRect: Rect;
  observerId: string;
  time: number;
}

declare global {
  /* eslint-disable no-var */
  /** The `lynx` of the card. */
  var cardLynx: BackgroundLynx;
  /** What each observer of `observe` has given its callback. */
  var entriesOf: Record<string, Entry[]>;
  var observers: Record<string, { disconnect(): void }>;
  /* eslint-enable no-var */
}

type Margins = Record<string, number | string>;

interface Options {
  thresholds?: number[];
  /** The selector of the root, in place of the view. */
  root?: string;
  margins?: Margins;
}

const sides = ({ left, top, right, bottom }: Rect) => [
  left,
  top,
  right,
  bottom,
];

class Observers {
  readonly card: CardView;
  #background!: Worker;

  constructor(card: CardView) {
    this.card = card;
  }

  async open(): Promise<void> {
    await this.card.show('web-core-wasm-intersection', STYLE);
    this.#background = await backgroundWith(this.card.page, 'cardLynx');
  }

  /** Observes `#<target>` under the name `name`, or that of the target. */
  async observe(
    target: string,
    { root, margins = {}, ...options }: Options = {},
    name = target,
  ): Promise<void> {
    await this.#background.evaluate(
      ([name, target, options, root, margins]) => {
        const entries: Entry[] = [];
        (globalThis.entriesOf ??= {})[name] = entries;
        const observer = cardLynx.createIntersectionObserver(
          { componentId: '' },
          { initialRatio: -1, ...options },
        );
        (globalThis.observers ??= {})[name] = observer;
        if (root === undefined) observer.relativeToViewport(margins);
        else observer.relativeTo(root, margins);
        observer.observe(`#${target}`, (entry: Entry) => entries.push(entry));
      },
      [name, target, options, root, margins] as const,
    );
  }

  async disconnect(name: string): Promise<void> {
    await this.#background.evaluate((name) => {
      observers[name]!.disconnect();
    }, name);
  }

  entries(name: string): Promise<Entry[]> {
    return this.#background.evaluate((name) => entriesOf[name]!, name);
  }

  /** That the entries of `name` come to be these and, by the next one of `#target`, no others. */
  async expect(name: string, expected: [is: boolean, ratio: number][]) {
    const read = async () =>
      (await this.entries(name)).map((
        { isIntersecting, intersectionRatio },
      ) => [isIntersecting, Math.round(intersectionRatio * 100) / 100]);
    await expect.poll(read, { message: name }).toEqual(expected);
    await this.turn();
    expect(await read(), name).toEqual(expected);
  }

  /** The first entry of a new observer of `#target`: what the browser had to tell before has come. */
  async turn(): Promise<void> {
    await this.observe('target', {}, 'turn');
    await expect.poll(async () => (await this.entries('turn')).length).toBe(1);
  }

  /** Sets CSS properties of the node `#<id>`. */
  async set(id: string, style: Record<string, string>): Promise<void> {
    await this.card.run(
      `void (() => {
        const element = __QuerySelector(__GetPageElement(), '#${id}', {})
        for (const [name, value] of Object.entries(${JSON.stringify(style)})) {
          __AddInlineStyle(element, name, value)
        }
        __FlushElementTree()
      })()`,
    );
  }
}

const test = base.extend<{ observers: Observers }>({
  observers: async ({ card }, use) => {
    const observers = new Observers(card);
    await observers.open();
    await use(observers);
  },
});

test.use(desktop);

test('a target in sight is given with its rectangles from the corner of the view', async ({ observers }) => {
  await observers.observe('target', { thresholds: [0] });
  await observers.expect('target', [[true, 1]]);
  const [entry] = await observers.entries('target');
  expect(entry).toMatchObject({ observerId: 'target', time: 0 });
  expect(sides(entry!.boundingClientRect)).toEqual([0, 0, 100, 80]);
  expect(entry!.intersectionRect).toEqual(entry!.boundingClientRect);
  // The root is the box of the view.
  expect(sides(entry!.relativeRect)).toEqual([0, 0, 300, 300]);
});

test('a part of a target in a root is told as it grows over a threshold, which it stood on', async ({ observers }) => {
  await observers.observe('half', { root: '#root', thresholds: [0.5] });
  await observers.expect('half', [[true, 0.5]]);
  const [entry] = await observers.entries('half');
  expect(sides(entry!.relativeRect)).toEqual([0, 80, 100, 180]);
  await observers.set('half', { left: '40px' });
  await observers.expect('half', [[true, 0.5], [true, 0.6]]);
});

test('a target the browser scrolls into sight is told once for two thresholds, and not after disconnect', async ({ card, observers }) => {
  await observers.observe('far', { thresholds: [0, 0.5] });
  await observers.expect('far', [[false, 0]]);
  await card.scroll('#scroller', { top: 70 });
  await observers.expect('far', [[false, 0], [true, 0.75]]);
  await observers.disconnect('far');
  // The page drops the observer before what the card does next.
  await observers.turn();
  await card.scroll('#scroller', { top: 0 });
  await observers.expect('far', [[false, 0], [true, 0.75]]);
});

test('the margins of the view reach a target below it', async ({ observers }) => {
  await observers.observe('below', {}, 'none');
  await observers.observe('below', { margins: { bottom: 100 } }, 'pixels');
  await observers.observe('below', { margins: { bottom: '20%' } }, 'percent');
  await observers.expect('none', [[false, 0]]);
  await observers.expect('pixels', [[true, 1]]);
  await observers.expect('percent', [[true, 0.6]]);
  const roots = await Promise.all(
    ['pixels', 'percent'].map(async (name) =>
      sides((await observers.entries(name))[0]!.relativeRect)
    ),
  );
  expect(roots).toEqual([[0, 0, 300, 400], [0, 0, 300, 360]]);
});

test('a target without a box is out of sight until it has one, and each time again', async ({ observers }) => {
  await observers.observe('hidden');
  await observers.expect('hidden', [[false, 0]]);
  const [first] = await observers.entries('hidden');
  const [left, top, right, bottom] = sides(first!.boundingClientRect);
  expect([right! - left!, bottom! - top!]).toEqual([0, 0]);
  await observers.set('hidden', { display: 'flex' });
  await observers.expect('hidden', [[false, 0], [true, 1]]);
  const shown = (await observers.entries('hidden')).at(-1)!;
  expect(sides(shown.boundingClientRect)).toEqual([150, 10, 190, 30]);
  await observers.set('hidden', { display: 'none' });
  await observers.expect('hidden', [[false, 0], [true, 1], [false, 0]]);
  await observers.set('hidden', { display: 'flex' });
  await observers.expect('hidden', [
    [false, 0],
    [true, 1],
    [false, 0],
    [true, 1],
  ]);
});

test('a selector that finds nothing observes nothing, and a node no flush has drawn is found', async ({ card, observers }) => {
  await observers.observe('late');
  await observers.expect('late', []);
  await card.run(
    `void (() => {
      const late = __CreateView(0)
      __SetID(late, 'late')
      __SetInlineStyles(late, 'position: absolute; left: 200px; top: 200px; width: 10px; height: 10px')
      __AppendElement(__GetPageElement(), late)
    })()`,
  );
  await observers.observe('late', {}, 'found');
  await observers.expect('found', [[true, 1]]);
  await observers.expect('late', []);
});

test('a root that loses its box leaves its targets out of sight until it has one again', async ({ observers }) => {
  await observers.observe('half', { root: '#root' });
  await observers.expect('half', [[true, 0.5]]);
  await observers.set('root', { display: 'none' });
  await observers.expect('half', [[true, 0.5], [false, 0]]);
  await observers.set('root', { display: 'flex' });
  await observers.expect('half', [[true, 0.5], [false, 0], [true, 0.5]]);
});

test('a view that is removed has no entry after its end', async ({ page, card, observers }) => {
  await observers.observe('target');
  await observers.observe('far');
  await observers.expect('far', [[false, 0]]);
  const messages = () =>
    page.evaluate(() => {
      const { sent, received } = engineCards[0]!;
      return {
        sent: sent.map(({ type }) => type),
        last: received.at(-1)!.type,
      };
    });
  const before = (await messages()).sent;
  expect(before).toContain('intersections');
  await card.view.evaluate((view) => {
    view.remove();
  });
  await expect.poll(async () => (await messages()).last)
    .toBe('backgroundEnded');
  await expect.poll(() => backgroundWorkers(page)).toEqual([]);
  // A later view gives the browser time for what it would still have told.
  await drawn(
    await addView(
      page,
      'next',
      '/dist/web-core-wasm-intersection.web.bundle',
      STYLE,
    ),
  );
  expect((await messages()).sent).toEqual([...before, 'close']);
});
