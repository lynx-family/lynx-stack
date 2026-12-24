// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { expect, test } from '@lynx-js/playwright-fixtures';
import type { Page } from '@playwright/test';
import { renderToLynxXMLAsync } from '@lynx-js/react/server';
import {
  Suspense,
  createElement,
  useInitData,
  useMainThreadRef,
  useState,
} from '@lynx-js/react/server/runtime';
import type { LynxFetchEvent, LynxViewElement } from '@lynx-js/web-core/client';
import { encodeLynxXML } from '@lynx-js/web-core/encode';
import { executeTemplate } from '@lynx-js/web-core/server';

const serveLynxXML = (page: Page, source: string) =>
  page.addInitScript((xml) => {
    document.addEventListener('fetch', (event) => {
      const fetchEvent = event as LynxFetchEvent;
      if (fetchEvent.request.url.endsWith('.lynxml')) {
        fetchEvent.respondWith(
          new Response(xml, {
            status: 200,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          }),
        );
      }
    });
  }, source);

function createAsyncResource<T>(key: string, value: T): () => T {
  let state:
    | { status: 'idle' }
    | { status: 'pending'; promise: Promise<void> }
    | { status: 'done'; data: T } = {
      status: 'idle',
    };
  return () => {
    if (state.status === 'done') return state.data;
    if (state.status === 'pending') throw state.promise;
    const promise = new Promise<void>((resolve) => {
      setTimeout(() => {
        state = { status: 'done', data: value };
        resolve();
      }, 5);
    });
    state = { status: 'pending', promise };
    throw promise;
  };
}

function buildSampleApp(readFeed: () => Array<{ id: string; title: string }>) {
  function AsyncFeed() {
    const items = readFeed();
    return createElement(
      'list',
      {
        'list-type': 'single',
        'span-count': 1,
        id: 'feed-list',
        className: 'feed',
      },
      items.map((item) =>
        createElement(
          'list-item',
          { key: item.id, 'item-key': item.id, className: 'feed-item' },
          createElement('text', {
            id: `item-${item.id}`,
            className: 'item-title',
          }, item.title),
        )
      ),
    );
  }

  return function ReactLynxSSRApp() {
    const initData = useInitData<{ userName?: string }>();
    const [count] = useState(7);
    const mtRef = useMainThreadRef<unknown>(null);

    return createElement(
      'page',
      {
        id: 'ssr-page',
        className: 'page-root',
        'data-rendered-by': 'reactlynx-server',
      },
      createElement(
        'scroll-view',
        { id: 'scroller', 'scroll-y': true, className: 'scroller' },
        createElement(
          'view',
          {
            id: 'hero',
            className: 'hero',
            style: { padding: 16, flex: 1 },
            bindtap: () => {},
            'main-thread:ref': mtRef,
          },
          createElement(
            'text',
            { id: 'greeting', className: 'greeting' },
            'Hello ',
            createElement('text', {
              id: 'username',
              style: { fontWeight: 700, color: 'rgb(37, 99, 235)' },
            }, initData.userName ?? 'Lynx'),
          ),
          createElement(
            'text',
            { id: 'counter', className: 'counter' },
            `Count: ${count}`,
          ),
        ),
        createElement(
          Suspense,
          { fallback: createElement('text', null, 'Loading...') },
          createElement(AsyncFeed, null),
        ),
      ),
    );
  };
}

const sampleCss = [
  '.page-root { background-color: rgb(248, 250, 252); }',
  '.hero { display: flex; flex-direction: column; }',
  '.greeting { color: rgb(15, 23, 42); font-size: 20px; }',
  '.item-title { color: rgb(5, 150, 105); }',
].join('\n');

test.describe('@lynx-js/react/server -> .lynxml on Lynx for Web', () => {
  test('renders server-generated .lynxml directly in <lynx-view>', async ({ page }) => {
    const readFeed = createAsyncResource('client-feed', [
      { id: '1', title: 'First SSR Item' },
      { id: '2', title: 'Second SSR Item' },
    ]);
    const App = buildSampleApp(readFeed);

    const lynxml = await renderToLynxXMLAsync(createElement(App, null), {
      engineVersion: '4.2',
      styles: [sampleCss],
      initData: { userName: 'ReactLynx' },
    });

    await serveLynxXML(page, lynxml);
    await page.goto('/?resourceName=reactlynx-server.lynxml', {
      waitUntil: 'load',
    });

    await expect(page.locator('#greeting')).toHaveText('Hello ReactLynx');
    await expect(page.locator('#counter')).toHaveText('Count: 7');
    await expect(page.locator('#item-1')).toHaveText('First SSR Item');
    await expect(page.locator('#item-2')).toHaveText('Second SSR Item');

    await expect(page.locator('#ssr-page')).toHaveCSS(
      'background-color',
      'rgb(248, 250, 252)',
    );
    await expect(page.locator('#ssr-page')).toHaveAttribute(
      'data-rendered-by',
      'reactlynx-server',
    );
    await expect(page.locator('#username')).toHaveCSS(
      'color',
      'rgb(37, 99, 235)',
    );
    await expect(page.locator('#item-1')).toHaveCSS(
      'color',
      'rgb(5, 150, 105)',
    );
    await expect(page.locator('#scroller')).toHaveAttribute('scroll-y', 'true');
    await expect(page.locator('#feed-list')).toHaveAttribute(
      'data-ssr-tag',
      'list',
    );
  });

  test('renders server-generated .lynxml via web-core encodeLynxXML + executeTemplate (Declarative Shadow DOM)', async ({ page }) => {
    const readFeed = createAsyncResource('dsd-feed', [
      { id: '1', title: 'Shadow DOM Ready' },
    ]);
    const App = buildSampleApp(readFeed);

    const lynxml = await renderToLynxXMLAsync(createElement(App, null), {
      engineVersion: '4.2',
      styles: [sampleCss],
      initData: { userName: 'WebCore' },
    });

    const encoded = encodeLynxXML(lynxml);
    expect(encoded.success).toBe(true);
    if (!encoded.success) {
      throw new Error(encoded.message);
    }

    const ssrHtml = executeTemplate(
      Buffer.from(encoded.buffer),
      {},
      {},
      [],
      false,
      false,
      'id="reactlynx-ssr-view" height="auto"',
    );
    expect(ssrHtml).toContain('<template shadowrootmode="open">');
    expect(ssrHtml).toContain('Hello ');
    expect(ssrHtml).toContain('WebCore');
    expect(ssrHtml).toContain('Shadow DOM Ready');

    await page.route('**/reactlynx-server-dsd', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: [
          '<!DOCTYPE html>',
          '<html lang="en">',
          '<head>',
          '<meta charset="UTF-8">',
          '<link rel="stylesheet" href="/node_modules/@lynx-js/web-core/dist/client_prod/static/css/client.css">',
          '<script type="module" src="/node_modules/@lynx-js/web-core/dist/client_prod/static/js/client.js"></script>',
          '</head>',
          `<body>${ssrHtml}</body>`,
          '</html>',
        ].join('\n'),
      });
    });

    await page.goto('/reactlynx-server-dsd', { waitUntil: 'load' });
    await expect(page.locator('#greeting')).toHaveText('Hello WebCore');
    await expect(page.locator('#item-1')).toHaveText('Shadow DOM Ready');
    await expect(page.locator('#ssr-page')).toHaveCSS(
      'background-color',
      'rgb(248, 250, 252)',
    );

    const pageNodes = await page.evaluate(() => {
      const view = document.querySelector(
        '#reactlynx-ssr-view',
      ) as LynxViewElement;
      return view.shadowRoot?.querySelectorAll('[part="page"]').length ?? 0;
    });
    expect(pageNodes).toBe(1);
  });
});
