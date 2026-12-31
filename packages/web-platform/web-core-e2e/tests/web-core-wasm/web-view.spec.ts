// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The `<iframe>` of an `x-webview` (`ts/runtime/web-view.ts` of `web-core-wasm`)
// with pages the browser loads: its loads, the messages of its own page and of no
// other, `reload`, and what the sheet of a view states against the browser's own.
// The attributes and the list of the methods are tested in Node
// (`tests/runtime/web-view.test.ts` of `web-core-wasm`).

import type { Page } from '@playwright/test';

import type * as Layout from '../../../web-core-wasm/ts/engine-layout.ts';
import type * as WebViews from '../../../web-core-wasm/ts/runtime/web-view.ts';
import { test as base } from '../../fixtures.js';
import { DIST } from './support/applier-page.js';
import { browserRules } from './support/browser-rules.js';
import { expect } from './support/expect.js';
import { openModulePage } from './support/module-page.js';

type Told = [name: string, detail: Record<string, unknown>, bubbles: boolean];

declare global {
  /* eslint-disable no-var */
  var webView: WebViews.WebView;
  var webViewFrame: HTMLIFrameElement;
  /** What the web view has told. */
  var webViewEvents: Told[];
  /* eslint-enable no-var */
}

const GREETING = { type: 'greeting', list: [1, 2] };

class Frames {
  readonly page: Page;
  /** How often the server was asked for the page of the frame. */
  served = 0;

  constructor(page: Page) {
    this.page = page;
  }

  async open(): Promise<void> {
    const { page } = this;
    await page.route('**/frame.html', (route) => {
      this.served += 1;
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><script>parent.postMessage(${
          JSON.stringify(GREETING)
        }, '*')</script>`,
      });
    });
    await openModulePage(page);
    await page.evaluate(async (dist) => {
      const { WebView }: typeof WebViews = await import(
        `${dist}/runtime/web-view.js`
      );
      globalThis.webViewEvents = [];
      globalThis.webViewFrame = document.createElement('iframe');
      globalThis.webView = new WebView(
        webViewFrame,
        (...told) => webViewEvents.push(told),
      );
    }, DIST);
  }

  /** Shows the page of the server and waits for what it tells. */
  async show(): Promise<void> {
    await this.page.evaluate(() => {
      webView.parameterChanged('src', '/frame.html');
      document.body.append(webViewFrame);
    });
    await this.tells('load', 'bindload', 'message', 'bindmessage');
  }

  /** Waits until each of `names` has been told. */
  async tells(...names: string[]): Promise<void> {
    await expect.poll(async () => (await this.told()).map(([name]) => name))
      .toEqual(expect.arrayContaining(names));
  }

  told(): Promise<Told[]> {
    return this.page.evaluate(() => webViewEvents);
  }

  async forget(): Promise<void> {
    await this.page.evaluate(() => {
      webViewEvents.length = 0;
    });
  }

  /** The window `from` posts `data` to the page; answers once the page has had it. */
  async post(from: 'page' | 'frame', data: string): Promise<void> {
    await this.page.evaluate(
      ([from, data]) =>
        new Promise<void>((resolve) => {
          addEventListener('message', () => resolve(), { once: true });
          // The source of a message is the window whose function posts it.
          const source = from === 'page' ? window : webViewFrame.contentWindow!;
          (source as unknown as typeof globalThis).eval(
            `parent.postMessage(${JSON.stringify(data)}, '*')`,
          );
        }),
      [from, data] as const,
    );
  }
}

const test = base.extend<{ frames: Frames }>({
  frames: async ({ page }, use) => {
    const frames = new Frames(page);
    await frames.open();
    await use(frames);
  },
});

test('a frame that was given no page tells no load', async ({ page, frames }) => {
  await page.evaluate(() =>
    new Promise<void>((resolve) => {
      // This listener comes after that of the web view.
      webViewFrame.addEventListener('load', () => resolve());
      document.body.append(webViewFrame);
    })
  );
  expect(await frames.told()).toEqual([]);
});

test('the load and the message of the page are told under both names', async ({ page, frames }) => {
  await frames.show();
  const url = await page.evaluate(() => `${location.origin}/frame.html`);
  const told = await frames.told();
  expect(told.filter(([name]) => name.endsWith('message'))).toEqual([
    ['message', { msg: GREETING, data: GREETING }, true],
    ['bindmessage', { msg: GREETING }, true],
  ]);
  expect(told.filter(([name]) => name.endsWith('load'))).toEqual([
    ['load', { url }, true],
    ['bindload', { url }, true],
  ]);
});

test('only a message of the frame is told, until the web view is disposed of', async ({ page, frames }) => {
  await frames.show();
  await frames.forget();
  await frames.post('page', 'own');
  expect(await frames.told()).toEqual([]);
  await frames.post('frame', 'mine');
  expect((await frames.told()).map(([, { msg }]) => msg))
    .toEqual(['mine', 'mine']);

  await frames.forget();
  await page.evaluate(() => {
    webView.dispose();
  });
  await frames.post('frame', 'late');
  await page.evaluate(() => {
    webViewFrame.remove();
  });
  expect(await frames.told()).toEqual([]);
});

test('reload asks for the page again', async ({ page, frames }) => {
  await frames.show();
  await frames.forget();
  await page.evaluate(() => {
    void webView.methods.reload({});
  });
  await frames.tells('bindload', 'bindmessage');
  expect(frames.served).toBe(2);
});

test('html is shown in place of src, and the text false is no html', async ({ page, frames }) => {
  await frames.show();
  await frames.forget();
  await page.evaluate(() => {
    webView.parameterChanged(
      'html',
      '<script>parent.postMessage("from html", "*")</script>',
    );
  });
  await frames.tells('message', 'load');
  expect((await frames.told()).find(([name]) => name === 'message')?.[1])
    .toMatchObject({ msg: 'from html' });

  await frames.forget();
  await page.evaluate(() => {
    webView.parameterChanged('html', 'false');
  });
  await frames.tells('message');
  expect((await frames.told()).find(([name]) => name === 'message')?.[1])
    .toMatchObject({ msg: GREETING });
  expect(
    await page.evaluate(() => [
      webViewFrame.hasAttribute('srcdoc'),
      webViewFrame.getAttribute('src'),
    ]),
  ).toEqual([false, '/frame.html']);
});

// The whole list, so that a rule a later browser adds fails here.
test('the browser has a border and a clip for an <iframe>, and the sheet of a view states its own', async ({ page, frames: _ }) => {
  expect(await browserRules(page, 'iframe')).toEqual([
    ...['bottom', 'left', 'right', 'top'].flatMap((side) => [
      `border-${side}-style: inset`,
      `border-${side}-width: 2px`,
    ]),
    'overflow-clip-margin: content-box',
    'overflow-x: clip',
    'overflow-y: clip',
  ]);
  expect(
    await page.evaluate(async (dist) => {
      const { engineLayoutSheet }: typeof Layout = await import(
        `${dist}/engine-layout.js`
      );
      const root = document.body.appendChild(document.createElement('div'))
        .attachShadow({ mode: 'open' });
      root.adoptedStyleSheets = [engineLayoutSheet()];
      const { borderTopWidth, borderTopStyle, overflow, overflowClipMargin } =
        getComputedStyle(root.appendChild(document.createElement('iframe')));
      return [borderTopWidth, borderTopStyle, overflow, overflowClipMargin];
    }, DIST),
  ).toEqual(['0px', 'solid', 'clip', 'content-box']);
});
