// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The CSS hot update of a shown card (`ts/engine-worker/entry-style.ts` of
// `web-core-wasm`). The card has the main-thread half of the runtime of
// `@lynx-js/css-extract-webpack-plugin`, and the specs send the event of the other
// half from its background script, with a bundle in base64 as a development server
// makes it.
//
// An update passes through both scripts, the page and its decode worker, and
// says nothing when it has applied or was left out. The updates of a card are taken
// in their order, so a test that says an update did nothing sends a later one that
// does and looks for what both have asked of the page.

import type { Page, Worker } from '@playwright/test';
import { encode as encodeBundle } from '@lynx-js/web-core/encode';

import { backgroundWith } from './support/background-card.js';
import { type CardView, test as base } from './support/card-view.js';
import { expect } from './support/expect.js';
import { desktop } from './support/input.js';

declare global {
  /** Sends the event of the plugin's background half. Only in the card's background script. */
  // eslint-disable-next-line no-var
  var hotUpdate: (data: {
    cssId: string;
    content: string;
    deps: Record<string, string[]>;
    entry: string | undefined;
  }) => void;
}

const CARD = '/dist/web-core-wasm-hot-update.web.bundle';

type Keyframes = Record<string, [property: string, from: string, to: string]>;

/** Those of the card. The browser runs `fade` and `still`, the engine samples `grow`. */
const KEYFRAMES: Keyframes = {
  fade: ['opacity', '0', '0.5'],
  still: ['opacity', '0', '0.5'],
  grow: ['width', '0px', '1000px'],
};
/** The duration of those animations in the card. */
const DURATION = 100_000;

const declarations = (style: Record<string, string>) =>
  Object.entries(style).map(([name, value]) => ({ name, value }));

/** The bundle of an update that gives `.test` the declarations of `style`. */
function updateBundle(
  style?: Record<string, string>,
  { keyframes = {}, appType = 'card', manifest = {} }: {
    keyframes?: Keyframes;
    appType?: string;
    manifest?: Record<string, string>;
  } = {},
): Buffer {
  const rules = style === undefined ? [] : [{
    type: 'StyleRule',
    selectorText: { value: '.test' },
    style: declarations(style),
    variables: {},
  }];
  const animations = Object.entries(keyframes).map(
    ([name, [property, from, to]]) => ({
      type: 'KeyframesRule',
      name: { value: name },
      styles: Object.entries({ from, to }).map(([key, value]) => ({
        keyText: { value: key },
        style: declarations({ [property]: value }),
      })),
    }),
  );
  return Buffer.from(encodeBundle(
    {
      styleInfo: { '0': [...rules, ...animations] },
      manifest,
      cardType: 'react',
      appType,
      pageConfig: {},
      lepusCode: {},
      customSections: {},
      elementTemplates: {},
    } as unknown as Parameters<typeof encodeBundle>[0],
  ));
}

const base64 = (bundle: Buffer): string => bundle.toString('base64');

interface Box {
  width: number;
  height: number;
  color: string;
  opacity: string;
  /** The top of the row after it. */
  next: number;
}

const RED: Box = {
  width: 100,
  height: 40,
  color: 'rgb(255, 0, 0)',
  opacity: '0.5',
  next: 40,
};

/** An update, and what the card shows with it: the opacity of the card's own rule is gone. */
const colored = (width: number, height: number, color: string) => ({
  content: base64(
    updateBundle({
      width: `${width}px`,
      height: `${height}px`,
      'background-color': color,
    }),
  ),
  box: { width, height, color, opacity: '1', next: height } satisfies Box,
});
const BLUE = colored(60, 20, 'rgb(0, 0, 255)');
const GREEN = colored(70, 25, 'rgb(0, 128, 0)');
const YELLOW = colored(80, 30, 'rgb(255, 255, 0)');

interface SendOptions {
  entry?: string;
  cssId?: string;
  deps?: Record<string, string[]>;
}

class HotCard {
  readonly #card: CardView;
  #background!: Worker;
  readonly warnings: string[] = [];
  readonly errors: string[] = [];
  /** The paths the page has requested. */
  readonly requests: string[] = [];

  constructor(card: CardView) {
    this.#card = card;
  }

  get page(): Page {
    return this.#card.page;
  }

  async open(): Promise<void> {
    this.page.on('console', (message) => {
      const type = message.type();
      if (type === 'warning') this.warnings.push(message.text());
      if (type === 'error') this.errors.push(message.text());
    });
    this.page.on('request', (request) => {
      this.requests.push(new URL(request.url()).pathname);
    });
    await this.#card.show('web-core-wasm-hot-update');
    this.#background = await backgroundWith(this.page, 'hotUpdate');
    await this.shows(RED);
  }

  /** Sends an event for each of `contents`, in one task. */
  async send(
    contents: string[],
    { entry, cssId = '0', deps = {} }: SendOptions = {},
  ): Promise<void> {
    await this.#background.evaluate((updates) => {
      for (const update of updates) hotUpdate(update);
    }, contents.map((content) => ({ cssId, content, deps, entry })));
  }

  element(id: string) {
    return this.#card.element(`#${id}`);
  }

  async shows(box: Box): Promise<void> {
    await expect.poll(async (): Promise<Box> => {
      const [test, after] = await Promise.all(
        ['test', 'after'].map((id) => this.element(id).boundingBox()),
      );
      const { color, opacity } = await this.element('test').evaluate(
        (element) => {
          const { backgroundColor, opacity } = getComputedStyle(element);
          return { color: backgroundColor, opacity };
        },
      );
      const { width, height } = test!;
      return { width, height, color, opacity, next: after!.y };
    }).toEqual(box);
  }

  /** How many bundles the card has had the page take apart. */
  decoded(): Promise<number> {
    return this.page.evaluate(() =>
      engineCards[0]!.received.filter((message) =>
        message.type === 'pageRequest' && message['call'] === 'decodeBundle'
      ).length
    );
  }
}

const test = base.extend<{ hot: HotCard }>({
  hot: async ({ card }, use) => {
    const hot = new HotCard(card);
    await hot.open();
    await use(hot);
    // No update ever fetches anything of the card again.
    expect(hot.requests.filter((path) => path === CARD)).toHaveLength(1);
  },
});

test.use(desktop);

test('an update replaces the sheet of the card, once for all the ids of one event', async ({ hot }) => {
  const requests = hot.requests.length;
  await hot.send([BLUE.content], {
    entry: '__Card__',
    cssId: '1000',
    deps: { '1000': ['1001', '1002'] },
  });
  await hot.shows(BLUE.box);
  expect(await hot.decoded()).toBe(1);
  // The same content again is not taken apart.
  await hot.send([BLUE.content, BLUE.content, GREEN.content]);
  await hot.shows(GREEN.box);
  expect(await hot.decoded()).toBe(2);
  expect(hot.requests.slice(requests)).toEqual([]);
  expect([hot.warnings, hot.errors]).toEqual([[], []]);
});

test('of two updates of one task the later stays', async ({ hot }) => {
  await hot.send([GREEN.content, YELLOW.content]);
  await hot.shows(YELLOW.box);
  expect(await hot.decoded()).toBe(2);
});

test('the card is named by its URL as given or by the absolute one', async ({ hot }) => {
  await hot.send([GREEN.content], { entry: CARD });
  await hot.shows(GREEN.box);
  await hot.send([YELLOW.content], {
    entry: new URL(CARD, hot.page.url()).href,
  });
  await hot.shows(YELLOW.box);
});

test('an update of a lazy bundle is refused, with one warning for the bundle', async ({ hot }) => {
  const lazy = 'https://cards.example/lazy.web.bundle';
  const other = 'https://cards.example/other.web.bundle';
  await hot.send([BLUE.content, GREEN.content], { entry: lazy });
  await hot.send([BLUE.content], { entry: other });
  await hot.send([YELLOW.content]);
  await hot.shows(YELLOW.box);
  expect(await hot.decoded()).toBe(1);
  expect(hot.warnings).toEqual(
    [lazy, other].map((entry) =>
      `web-core-wasm does not support the CSS hot update of a lazy bundle: ${entry}`
    ),
  );
});

test('the bundle of a lazy component that is sent for the card is left out, with its script', async ({ page, hot }) => {
  // The decode worker makes the URL of a script, and the page gives it up.
  await page.evaluate(() => {
    const revoked: string[] = [];
    Object.assign(globalThis, { revoked });
    const { revokeObjectURL } = URL;
    URL.revokeObjectURL = (url) => {
      revoked.push(url);
      revokeObjectURL.call(URL, url);
    };
  });
  await hot.send([YELLOW.content]);
  await hot.shows(YELLOW.box);
  await hot.send([
    base64(updateBundle({ width: '10px', height: '10px' }, {
      appType: 'DynamicComponent',
      manifest: { '/app-service.js': 'globalThis.ran = 1' },
    })),
  ]);
  await expect.poll(() =>
    page.evaluate(() =>
      (globalThis as unknown as { revoked: string[] }).revoked.length
    )
  ).toBe(1);
  // The content that applies is known after the one that does not.
  await hot.send([YELLOW.content]);
  await hot.send([YELLOW.content, BLUE.content]);
  await hot.shows(BLUE.box);
  expect(await hot.decoded()).toBe(3);
});

/** `bundle` with the content of its `StyleInfo` section overwritten. */
function withBrokenStyleInfo(bundle: Buffer): Buffer {
  const broken = Buffer.from(bundle);
  for (let at = 12; at < broken.length;) {
    const length = broken.readUInt32LE(at + 4);
    if (broken.readUInt32LE(at) === 2) {
      broken.fill(255, at + 8, at + 8 + length);
    }
    at += 8 + length;
  }
  return broken;
}

test('contents that cannot be read are an error each, and change nothing', async ({ hot }) => {
  const small = updateBundle({ width: '10px', height: '10px' });
  const wrong = [
    '***',
    base64(Buffer.from('neither of the two')),
    base64(small.subarray(0, -20)),
    base64(withBrokenStyleInfo(small)),
  ];
  await hot.send([YELLOW.content]);
  await hot.shows(YELLOW.box);
  for (const [index, content] of wrong.entries()) {
    // Three calls of one event, for one error.
    await hot.send([content], { cssId: '1', deps: { '1': ['2', '3'] } });
    await expect.poll(() => hot.errors).toHaveLength(index + 1);
    expect(hot.errors[index]).toMatch(/^the CSS hot update failed: /);
    await hot.shows(YELLOW.box);
  }
  await hot.send([BLUE.content]);
  await hot.shows(BLUE.box);
  // One without rules is an update too.
  await hot.send([base64(updateBundle())]);
  await hot.shows({
    width: 0,
    height: 0,
    color: 'rgba(0, 0, 0, 0)',
    opacity: '1',
    next: 0,
  });
  expect(hot.errors).toHaveLength(wrong.length);
});

test('the animations that run go on with the new keyframes', async ({ page, hot }) => {
  const animations = (id: string) =>
    hot.element(id).evaluate((element) =>
      element.getAnimations().map((animation) => ({
        startTime: animation.startTime,
        playState: animation.playState,
        opacities: (animation.effect as KeyframeEffect).getKeyframes()
          .map(({ opacity }) => opacity),
      }))
    );
  /** What each row is at, as the end its value would reach after the whole duration. */
  const ends = () =>
    page.evaluate((duration) => {
      const view = document.querySelector(lynxViewTag)!.shadowRoot!;
      const row = (id: string) => view.getElementById(id)!;
      const [still] = row('still').getAnimations();
      const progress =
        (Number(document.timeline.currentTime) - Number(still!.startTime))
        / duration;
      return {
        progress,
        fade: Number(getComputedStyle(row('fade')).opacity) / progress,
        grow: row('grow').getBoundingClientRect().width / progress,
      };
    }, DURATION);
  // The engine's row is drawn a frame or two after its time.
  const expectEnds = async (fade: number, grow: number) => {
    await expect.poll(async () => {
      const now = await ends();
      return now.progress > 0.02
        && Math.abs(now.fade / fade - 1) < 0.02
        && Math.abs(now.grow / grow - 1) < 0.1;
    }, { message: `to end at ${fade} and ${grow}` }).toBe(true);
  };

  await expectEnds(0.5, 1000);
  const [before] = await animations('fade');
  expect(before).toMatchObject({
    playState: 'running',
    opacities: ['0', '0.5'],
  });
  expect(await animations('over')).toEqual([]);
  const still = await hot.element('still').evaluateHandle((element) =>
    element.getAnimations()[0]!
  );

  await hot.send([
    base64(updateBundle({
      width: '100px',
      height: '40px',
      'background-color': RED.color,
      opacity: RED.opacity,
    }, {
      keyframes: {
        ...KEYFRAMES,
        fade: ['opacity', '0', '1'],
        grow: ['width', '0px', '3000px'],
      },
    })),
  ]);
  // It keeps its start, and the one that is over does not start again.
  await expect.poll(() => animations('fade'))
    .toEqual([{ ...before, opacities: ['0', '1'] }]);
  await expectEnds(1, 3000);
  expect(await animations('over')).toEqual([]);
  // One whose keyframes are the same is the same animation of the browser.
  expect(
    await hot.element('still').evaluate(
      (element, still) =>
        element.getAnimations()[0] === still && still.playState === 'running',
      still,
    ),
  ).toBe(true);
  await hot.shows(RED);
});
