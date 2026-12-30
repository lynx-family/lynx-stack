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
// `cardMessages` of the page has the messages it posted. The record of a card has
// those of the card and what the engine sent it, each flush as a copy of its
// buffer, taken before the page applies it (`flushes.ts` reads them).
//
// `workerTap` (`worker-tap.ts` of `web-core-wasm`, whose own tests use it too)
// runs in the engine's Worker. The Worker's script is served with an
// import of it in front, and a module evaluates its imports in their order, so it
// runs before every other module of the Worker. It leaves the global `tap`.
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

import { workerTap } from '../../../../web-core-wasm/tests/support/worker-tap.ts';
import { expect, test as base } from '../../../fixtures.js';

/** A message of a card, with the members the specs read. */
export interface CardMessage {
  type: string;
  [member: string]: unknown;
}

/** What the page knows of one card. */
interface CardRecord {
  /** The card's number on the Worker's channel. */
  card: number;
  view: Element | undefined;
  /** What the page has sent for the card, in order. */
  sent: CardMessage[];
  /** What the engine has sent to it, in order. The buffer of a flush is a copy. */
  received: CardMessage[];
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
  /** The families of the fonts the page has sent to the engine's Worker. */
  // eslint-disable-next-line no-var
  var fontsSent: string[];
}

function pageTap(): void {
  globalThis.engineCards = [];
  globalThis.cardMessages = [];
  globalThis.fontsSent = [];
  let opened: CardRecord | undefined;
  const { observe } = ResizeObserver.prototype;
  ResizeObserver.prototype.observe = function(target, options) {
    if (opened !== undefined && target.localName === lynxViewTag) {
      opened.view = target;
      opened = undefined;
    }
    observe.call(this, target, options);
  };
  const recordOf = (card: number | undefined) =>
    engineCards.find((record) => record.card === card);
  globalThis.Worker = class extends Worker {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      this.addEventListener('message', ({ data }) => {
        const message = data?.message as CardMessage | undefined;
        recordOf(data?.card)?.received.push(
          message!.type === 'flush' ? structuredClone(message!) : message!,
        );
      });
    }
    override postMessage(
      data:
        | { card?: number; message?: CardMessage; font?: { family: string } }
        | undefined,
      options?: StructuredSerializeOptions | Transferable[],
    ): void {
      if (data?.card !== undefined && data.message?.type === 'open') {
        opened = { card: data.card, view: undefined, sent: [], received: [] };
        engineCards.push(opened);
      }
      if (data?.font !== undefined) fontsSent.push(data.font.family);
      if (data?.message !== undefined) {
        cardMessages.push(data.message);
        recordOf(data.card)?.sent.push(data.message);
      }
      const post = () => {
        super.postMessage(data, options as StructuredSerializeOptions);
      };
      const held = globalThis.heldPosts;
      if (held === undefined) post();
      else held.push(post);
    }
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
   * Removes the views of the page. Every engine is then freed, once, and none was
   * called after it.
   */
  async end(): Promise<void> {
    await this.#page.evaluate(() => {
      for (const view of [...document.querySelectorAll(lynxViewTag)]) {
        view.remove();
      }
    });
    await expect.poll(() =>
      this.worker.evaluate(() => ({
        left: tap.engines.filter(({ freed }) => freed === 0).length,
        again: tap.engines.filter(({ freed }) => freed > 1).length,
        late: tap.late,
      }))
    ).toEqual({ left: 0, again: 0, late: 0 });
  }

  /** The messages of a type the page has sent for the card of `view`, without what a start transfers. */
  sent(view: Locator, type: string): Promise<CardMessage[]> {
    return view.evaluate(
      (element, type) =>
        engineCards.findLast(({ view }) => view === element)!.sent
          .filter((message) => message.type === type)
          .map(({ bundle: _, ...message }) => message as CardMessage),
      type,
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
