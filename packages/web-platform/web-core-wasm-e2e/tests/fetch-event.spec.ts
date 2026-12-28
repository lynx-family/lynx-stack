// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { expect, test } from '../playwright-fixtures.ts';
import type { Page } from '@playwright/test';
import type { LynxFetchEvent } from '@lynx-js/web-core/client';

const port = process.env['PORT'] ?? 3080;
const appOrigin = `http://localhost:${port}`;
const pink = 'rgb(255, 192, 203)';

declare global {
  var fetchEventUrls: string[];
  var bodyChunksPosted: number;
}

/**
 * Answers every `fetch` event from a listener on the document, which the event
 * bubbles to. A request for the bundle `from` is answered with the bundle `to`,
 * which proves the view used the response instead of fetching by itself.
 */
const answerFetchEvents = (page: Page, from = '', to = '') =>
  page.addInitScript(({ from, to }) => {
    globalThis.fetchEventUrls = [];
    document.addEventListener('fetch', (event) => {
      const fetchEvent = event as LynxFetchEvent;
      const { url } = fetchEvent.request;
      globalThis.fetchEventUrls.push(url);
      fetchEvent.respondWith(
        from && url.includes(from)
          ? fetch(url.replace(from, to))
          : fetch(fetchEvent.request),
      );
    });
  }, { from, to });

test.describe('lynx-view fetch event', () => {
  test('renders the bundle a listener responds with', async ({ page }) => {
    await answerFetchEvents(page, 'fetch-event-alias', 'basic-pink-rect');
    // There is no such bundle: the view only renders through the listener.
    await page.goto('/?casename=fetch-event-alias', { waitUntil: 'load' });

    await expect(page.locator('#target')).toHaveCSS('background-color', pink);
    expect(await page.evaluate(() => globalThis.fetchEventUrls)).toEqual([
      `${appOrigin}/dist/fetch-event-alias.web.bundle`,
    ]);
  });

  test('draws the card where streams are not transferable', async ({ page }) => {
    await page.addInitScript(() => {
      // Behave like a browser that cannot transfer a ReadableStream.
      globalThis.bodyChunksPosted = 0;
      const postMessage = MessagePort.prototype.postMessage as (
        this: MessagePort,
        message: unknown,
        options?: Transferable[] | StructuredSerializeOptions,
      ) => void;
      MessagePort.prototype.postMessage = function(
        this: MessagePort,
        message: unknown,
        options?: Transferable[] | StructuredSerializeOptions,
      ) {
        const transfer = Array.isArray(options)
          ? options
          : options?.transfer ?? [];
        if (transfer.some((item) => item instanceof ReadableStream)) {
          throw new DOMException('Not transferable', 'DataCloneError');
        }
        if ((message as { type?: unknown } | null)?.type === 'chunk') {
          globalThis.bodyChunksPosted++;
        }
        postMessage.call(this, message, options);
      };
    });
    await answerFetchEvents(page, 'fetch-event-alias', 'basic-pink-rect');
    await page.goto('/?casename=fetch-event-alias', { waitUntil: 'load' });

    await expect(page.locator('#target')).toHaveCSS('background-color', pink);
    // web-core-wasm-e2e: that the body goes through a port in chunks is how
    // web-core reaches its decode Worker; web-core-wasm reads it on the page's
    // thread.
    if (test.info().project.name === 'web-core') {
      expect(await page.evaluate(() => globalThis.bodyChunksPosted))
        .toBeGreaterThan(0);
    }
  });

  test('answers the external bundles of the view', async ({ page }) => {
    await answerFetchEvents(page);
    await page.goto('/?casename=external-bundle', { waitUntil: 'load' });

    await expect(page.getByText('hello-from-external')).toHaveCount(1);
    await expect(page.locator('#target')).toHaveCSS(
      'background-color',
      'rgb(1, 2, 3)',
    );
    expect(await page.evaluate(() => globalThis.fetchEventUrls)).toEqual([
      `${appOrigin}/dist/external-bundle.web.bundle`,
      `${appOrigin}/resources/external-bundle/greeting.web.bundle`,
    ]);
  });
});
