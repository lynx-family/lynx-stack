// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The background script of a card, for a spec that calls what the script calls.
// `engine.run` evaluates in the scope of the main-thread script, which the tap of
// the engine's Worker knows. The Worker of the background scripts needs no tap:
// what a card's script leaves on its global can be read there, and the cards of
// these specs leave the names they are given. `web-core-wasm-background` leaves
// them in `backgroundCards`.

import type { Locator, Page, Worker } from '@playwright/test';

import { BACKGROUND_WORKER } from './client-files.js';
import type { EngineTap } from './engine-tap.js';
import { expect } from './expect.js';

/** The URL of the card that leaves its names. */
export const BACKGROUND_CARD = '/dist/web-core-wasm-background.web.bundle';

export interface BundleRecord {
  url: string;
  code: number;
  errorMsg: string;
}

/** The members of the background script's `lynx` the specs use. */
export interface BackgroundLynx {
  __globalProps: Record<string, unknown>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  createIntersectionObserver(component: object, options: object): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  createSelectorQuery(): any;
  fetchBundle(url: string): Promise<BundleRecord>;
  getApp(): object;
  getCoreContext(): {
    dispatchEvent(event: { type: string; data: unknown }): void;
  };
  getNativeApp(): {
    id: string;
    callLepusMethod(
      name: string,
      data: unknown,
      callback: (answer: unknown) => void,
    ): void;
  };
  getSharedData(key: string): unknown;
  queueMicrotask(callback: () => void): void;
  registerSharedDataObserver(
    observer: (change: Record<string, unknown>) => void,
  ): void;
  reportError(error: Error): void;
  requireModuleAsync(
    url: string,
    callback: (error: Error | null, value: unknown) => void,
  ): void;
  setSharedData(key: string, value: unknown): void;
}

export interface BackgroundCard {
  lynx: BackgroundLynx;
  NativeModules: {
    bridge: {
      call(
        name: string,
        data: unknown,
        callback: (answer: unknown) => void,
      ): void;
    };
  };
  setTimeout: typeof setTimeout;
  setInterval: typeof setInterval;
  requestAnimationFrame: typeof requestAnimationFrame;
  /** What the card has heard, each as its name and the values. */
  heard: unknown[][];
}

declare global {
  /** Each card of a Worker of background scripts, by the `name` of its global properties or `view`. */
  // eslint-disable-next-line no-var
  var backgroundCards: Record<string, BackgroundCard>;
}

export const backgroundWorkers = (page: Page): Worker[] =>
  page.workers().filter((worker) => BACKGROUND_WORKER.test(worker.url()));

/** The one Worker of background scripts, once the script of a card has left `name` on its global. */
export async function backgroundWith(
  page: Page,
  name: string,
): Promise<Worker> {
  await expect.poll(async () => {
    const [worker] = backgroundWorkers(page);
    return await worker?.evaluate((name) => name in globalThis, name);
  }, { message: `a background script that leaves ${name}` }).toBe(true);
  const [worker, ...others] = backgroundWorkers(page);
  expect(others).toEqual([]);
  return worker!;
}

/** The number of messages between the page and the engine's Worker for the card of `view`. */
export const messageCount = (view: Locator): Promise<[number, number]> =>
  view.evaluate((element) => {
    const { sent, received } = engineCards.findLast(({ view }) =>
      view === element
    )!;
    return [sent.length, received.length];
  });

/** The types of those messages since there were `count`. */
export const messagesSince = (
  view: Locator,
  [sent, received]: [number, number],
): Promise<{ sent: string[]; received: string[] }> =>
  view.evaluate((element, [sent, received]) => {
    const card = engineCards.findLast(({ view }) => view === element)!;
    const types = (messages: { type: string }[]) =>
      messages.map(({ type }) => type);
    return {
      sent: types(card.sent.slice(sent)),
      received: types(card.received.slice(received)),
    };
  }, [sent, received] as const);

/** Waits for what the engine's Worker has posted before this to be on the page. */
export async function turnOfEngine(
  page: Page,
  engine: EngineTap,
  view: Locator,
): Promise<void> {
  await engine.run('0', view);
  await page.evaluate(() =>
    new Promise<void>((resolve) => {
      setTimeout(resolve);
    })
  );
}
