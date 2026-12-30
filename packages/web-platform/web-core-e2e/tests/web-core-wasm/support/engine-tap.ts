// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What a spec sees of the engine, which runs in a Worker of the page. The
// shipped program has nothing for it: both halves replace functions of the
// browser before the program that calls them runs.
//
// `pageTap` runs in the page as an init script. It knows which view each card
// belongs to, which only the page can say: a card is a number in every message,
// and its view is the one whose size is observed next after its `open`, which the
// view's instance does in the same call. It can also keep what the page posts to
// the Worker, for a test of what the page does before the engine has answered, and
// `cardMessages` of the page has the messages it posted.
//
// `workerTap` runs in the engine's Worker. The Worker's script is served with an
// import of it in front, and a module evaluates its imports in their order, so it
// runs before every other module of the Worker. It leaves the global `tap`. The
// program marks the object that stands for a card's global object by defining
// `globalThis` on it, in the call that handles `open`.
//
// Each half is a function whose text is sent, so it reads nothing of this module.
//
// `test` has the fixture `engine`, which a spec asks for to have both halves. It
// installs them before the page loads anything. Every test of it fails when a
// view of its page reports an error.

import type {
  Locator,
  Page,
  Worker as PlaywrightWorker,
} from '@playwright/test';

import { expect, test as base } from '../../../fixtures.js';

/** What the page knows of one card. */
interface CardRecord {
  /** The card's number on the Worker's channel. */
  card: number;
  view: Element | undefined;
}

/** The Worker's global `tap`. */
interface WorkerTap {
  /** The global object of each card, by the card's number. */
  scopes: Map<number, object>;
  /** The value of `expression` in the scope of a card. */
  run: (card: number, expression: string) => unknown;
}

declare global {
  /** The cards of the page, in the order they were opened. */
  // eslint-disable-next-line no-var
  var engineCards: CardRecord[];
  /** The messages the page has posted for its cards. */
  // eslint-disable-next-line no-var
  var cardMessages: { type: string }[];
  /** What the page has posted to the engine's Worker since `hold`, each as the call that posts it. */
  // eslint-disable-next-line no-var
  var heldPosts: (() => void)[] | undefined;
  /** The messages of the `error` events of the page's views. */
  // eslint-disable-next-line no-var
  var viewErrors: string[];
  /** Only in the engine's Worker. */
  // eslint-disable-next-line no-var
  var tap: WorkerTap;
}

function pageTap(): void {
  globalThis.engineCards = [];
  globalThis.cardMessages = [];
  let opened: CardRecord | undefined;
  const { observe } = ResizeObserver.prototype;
  ResizeObserver.prototype.observe = function(target, options) {
    if (opened !== undefined && target.localName === lynxViewTag) {
      opened.view = target;
      opened = undefined;
    }
    observe.call(this, target, options);
  };
  globalThis.Worker = class extends Worker {
    override postMessage(
      data: { card?: number; message?: { type: string } } | undefined,
      options?: StructuredSerializeOptions | Transferable[],
    ): void {
      if (data?.card !== undefined && data.message?.type === 'open') {
        opened = { card: data.card, view: undefined };
        engineCards.push(opened);
      }
      if (data?.message !== undefined) cardMessages.push(data.message);
      const post = () => {
        super.postMessage(data, options as StructuredSerializeOptions);
      };
      const held = globalThis.heldPosts;
      if (held === undefined) post();
      else held.push(post);
    }
  };
}

function workerTap(): void {
  const scopes: WorkerTap['scopes'] = new Map();
  let opened: number;
  globalThis.tap = {
    scopes,
    run: (card, expression) =>
      (new Function(
        'scope',
        'expression',
        'with (scope) { return eval(expression) }',
      ) as (scope: object, expression: string) => unknown)(
        scopes.get(card)!,
        expression,
      ),
  };
  globalThis.addEventListener('message', ({ data }) => {
    if (data.message?.type === 'open') opened = data.card;
  });
  const { defineProperty } = Object;
  Object.defineProperty = (target, name, descriptor) => {
    if (name === 'globalThis' && descriptor.value === target) {
      scopes.set(opened, target as object);
    }
    return defineProperty(target, name, descriptor);
  };
}

const WORKER_PATH = '/engine-worker/index.js';
const TAP_PATH = '/engine-worker/tap.js';

export class EngineTap {
  readonly #page: Page;

  constructor(page: Page) {
    this.#page = page;
  }

  /** Taps every engine Worker the page starts from now on. */
  async install(): Promise<void> {
    const page = this.#page;
    await page.addInitScript(pageTap);
    await page.route(`**${TAP_PATH}`, (route) =>
      route.fulfill({
        contentType: 'text/javascript; charset=utf-8',
        body: `(${workerTap.toString()})()`,
      }));
    await page.route(`**${WORKER_PATH}`, async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        body: `import '.${TAP_PATH.slice(TAP_PATH.lastIndexOf('/'))}';\n`
          + await response.text(),
      });
    });
  }

  /** The engine's Worker, for `evaluate` with `tap`. */
  get worker(): PlaywrightWorker {
    const worker = this.#page.workers().find((worker) =>
      new URL(worker.url()).pathname.endsWith(WORKER_PATH)
    );
    if (worker === undefined) throw new Error('the page has no engine Worker');
    return worker;
  }

  /** Keeps what the page posts to the Worker until the answer is called, which posts it in its order. */
  async hold(): Promise<() => Promise<void>> {
    await this.#page.evaluate(() => {
      globalThis.heldPosts = [];
    });
    return () =>
      this.#page.evaluate(() => {
        const held = heldPosts!;
        globalThis.heldPosts = undefined;
        for (const post of held) post();
      });
  }

  /** The number of the card `view` shows. */
  cardOf(view: Locator): Promise<number> {
    return view.evaluate((element) =>
      engineCards.findLast(({ view }) => view === element)!.card
    );
  }

  /**
   * The value of `expression` in the scope of the card of `view`. It is evaluated
   * between two tasks of the Worker, whether or not the page has applied what the
   * card posted before.
   */
  async run<T>(expression: string, view: Locator): Promise<T> {
    return this.worker.evaluate(
      ([card, expression]) => tap.run(card, expression),
      [await this.cardOf(view), expression] as const,
    ) as Promise<T>;
  }
}

export const test = base.extend<{ engine: EngineTap; noViewError: void }>({
  noViewError: [async ({ page }, use) => {
    await page.addInitScript(() => {
      globalThis.viewErrors = [];
      addEventListener('error', (event) => {
        const { detail } = event as unknown as CustomEvent;
        if (detail !== undefined) {
          viewErrors.push(String(detail.error?.message));
        }
      }, true);
    });
    await use();
    expect(await page.evaluate(() => viewErrors)).toEqual([]);
  }, { auto: true }],
  engine: async ({ page }, use) => {
    const engine = new EngineTap(page);
    await engine.install();
    await use(engine);
  },
});
