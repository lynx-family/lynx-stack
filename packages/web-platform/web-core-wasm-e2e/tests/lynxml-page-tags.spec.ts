// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { expect, test } from '../playwright-fixtures.ts';
import type { Page } from '@playwright/test';
import type { LynxFetchEvent, LynxViewElement } from '@lynx-js/web-core/client';
import { encodeLynxXML } from '@lynx-js/web-core/encode';
import { executeTemplate } from '@lynx-js/web-core/server';
import { isWebCoreWasm } from '../accepted-differences.ts';

const skipExternal = () =>
  // web-core-wasm-e2e: the runtime refuses such a card with this message.
  test.skip(
    isWebCoreWasm(test.info()),
    'web-core-wasm does not support a script or style sheet named by URL, or several scripts of one thread, yet',
  );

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

test.describe('Lynx XML <page> tags in browser', () => {
  test('renders a static <page> document without <script thread="main">', async ({ page }) => {
    const source = [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<style>',
      '.counter { padding: 24px; background-color: rgb(240, 248, 255); }',
      '.badge { color: rgb(20, 60, 120); }',
      '</style>',
      '<page class="counter" id="page-root" data-kind="static">',
      '  <text id="title" class="badge">Hello &amp; Lynx &copy;</text>',
      '  <view id="linear-box" style="display: linear"><text>Inside</text></view>',
      '  <scroll-view id="scroller" scroll-y></scroll-view>',
      '</page>',
      '</lynx>',
    ].join('\n');

    await serveLynxXML(page, source);
    await page.goto('/?resourceName=static-page.lynxml', { waitUntil: 'load' });

    await expect(page.locator('#title')).toHaveText('Hello & Lynx \u00a9');
    await expect(page.locator('#title')).toHaveCSS('color', 'rgb(20, 60, 120)');
    await expect(page.locator('#page-root')).toHaveCSS(
      'background-color',
      'rgb(240, 248, 255)',
    );
    // web-core-wasm-e2e, owner's ruling 2026-12-22 (tests reading the DOM are
    // rewritten): the page of web-core-wasm has boxes the engine laid out and
    // none of the card's attributes and tags, so there the boxes are read.
    if (isWebCoreWasm(test.info())) {
      const [box, scroller] = await Promise.all(
        ['#linear-box', '#scroller'].map((id) =>
          page.locator(id).evaluate((element) => {
            const { x, y, width, height } = element.getBoundingClientRect();
            return { x, bottom: y + height, y, width, height };
          })
        ),
      );
      await expect(page.locator('#linear-box')).toHaveText('Inside');
      expect(box!.height).toBeGreaterThan(0);
      expect(scroller).toEqual({ ...box, y: box!.bottom, height: 0 });
      await expect(page.locator('#scroller')).toHaveCSS('overflow-y', 'scroll');
      return;
    }
    await expect(page.locator('#page-root')).toHaveAttribute(
      'data-kind',
      'static',
    );
    await expect(page.locator('#linear-box')).toHaveCSS('display', 'flex');
    await expect(page.locator('#scroller')).toHaveAttribute('scroll-y', 'true');
    const scrollerTag = await page.locator('#scroller').evaluate((el) =>
      el.tagName.toLowerCase()
    );
    expect(scrollerTag).toBe('scroll-view');
  });

  test('renders and runs interactive tagged-counter <page> + <script thread="main">', async ({ page }) => {
    const source = [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<style>',
      '.counter { padding: 24px; }',
      '.button { padding: 12px; background-color: #e4efff; }',
      '</style>',
      '<page class="counter">',
      '  <text id="init-label">pending</text>',
      '  <text id="count">0</text>',
      '  <view id="increment" class="button"><text>Add one</text></view>',
      '</page>',
      '<script thread="main">',
      'globalThis.processData = (raw) => ({',
      '  label: raw && raw.mockData ? "data:" + raw.mockData : "none",',
      '});',
      'lynx.getEngine().addEventListener("__RenderPage", (event) => {',
      '  const data = event.data && event.data[0];',
      '  const page = __GetPageElement();',
      '  const initLabel = __QuerySelector(page, "#init-label", {});',
      '  const initRaw = initLabel && __GetChildren(initLabel)[0];',
      '  if (initRaw && data && data.label) {',
      '    __SetAttribute(initRaw, "text", data.label);',
      '  }',
      '  const button = __QuerySelector(page, "#increment", {});',
      '  const label = __QuerySelector(page, "#count", {});',
      '  const rawText = label && __GetChildren(label)[0];',
      '  if (button && rawText) {',
      '    let count = 0;',
      '    const options = {};',
      '    function increment() {',
      '      count += 1;',
      '      __SetAttribute(rawText, "text", String(count));',
      '      __FlushElementTree();',
      '    }',
      '    __AddEventListener(button, "tap", increment, options);',
      '    lynx.getNative().addEventListener("__DestroyLifetime", () => {',
      '      __RemoveEventListener(button, "tap", increment, options);',
      '    });',
      '  }',
      '});',
      '</script>',
      '</lynx>',
    ].join('\n');

    await serveLynxXML(page, source);
    await page.goto('/?resourceName=tagged-counter.lynxml', {
      waitUntil: 'load',
    });

    const count = page.locator('#count');
    const button = page.locator('#increment');
    await expect(page.locator('#init-label')).toHaveText('data:mockData');
    await expect(count).toHaveText('0');
    await expect(button).toHaveCSS('background-color', 'rgb(228, 239, 255)');
    await expect(button).toHaveText('Add one');

    await button.click();
    await expect(count).toHaveText('1');

    await button.click();
    await expect(count).toHaveText('2');
  });

  test('reports a decode error on malformed <page> bare text', async ({ page }) => {
    const source =
      '<lynx engine-version="4.2"><page><view>bare text</view></page></lynx>';

    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        errors.push(msg.text());
      }
    });
    await serveLynxXML(page, source);
    if (isWebCoreWasm(test.info())) {
      // web-core-wasm-e2e: the runtime reports the error with the view's
      // `error` event and writes nothing on the console.
      await page.addInitScript(() => {
        document.addEventListener('error', (event) => {
          console.error(
            (event as unknown as CustomEvent<{ error: Error }>).detail.error
              .message,
          );
        }, true);
      });
    }
    await page.goto('/?resourceName=bad-page.lynxml', { waitUntil: 'load' });

    await expect.poll(() =>
      errors.some((text) => text.includes('must be wrapped in \'<text>\''))
    ).toBe(true);
  });

  test('hands over from real SSR HTML to CSR with capture listener and survives reload without duplicating static nodes', async ({ page }) => {
    // web-core-wasm-e2e: the page of this test is web-core's in any project.
    test.skip(
      isWebCoreWasm(test.info()),
      'web-core-wasm has no server-side rendering',
    );
    const pageMarkup = [
      '<page class="counter" id="page-root">',
      '  <text id="status">ssr-initial</text>',
      '  <text id="count">0</text>',
      '  <view id="increment" class="button"><text>Add one</text></view>',
      '</page>',
    ].join('\n');
    const ssrSource = [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      pageMarkup,
      '</lynx>',
    ].join('\n');
    const csrSource = [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      pageMarkup,
      '<script thread="main">',
      'lynx.getEngine().addEventListener("__RenderPage", () => {',
      '  const page = __GetPageElement();',
      '  const status = __QuerySelector(page, "#status", {});',
      '  const statusRaw = status && __GetChildren(status)[0];',
      '  if (statusRaw) {',
      '    __SetAttribute(statusRaw, "text", "hydrated");',
      '  }',
      '  const button = __QuerySelector(page, "#increment", {});',
      '  const countLabel = __QuerySelector(page, "#count", {});',
      '  const countRaw = countLabel && __GetChildren(countLabel)[0];',
      '  if (button && countRaw) {',
      '    let count = 0;',
      '    const options = {};',
      '    function increment() {',
      '      count += 1;',
      '      __SetAttribute(countRaw, "text", String(count));',
      '      __FlushElementTree();',
      '    }',
      '    __AddEventListener(button, "tap", increment, options);',
      '    lynx.getNative().addEventListener("__DestroyLifetime", () => {',
      '      __RemoveEventListener(button, "tap", increment, options);',
      '    });',
      '  }',
      '}, { capture: true });',
      '</script>',
      '</lynx>',
    ].join('\n');

    const encoded = encodeLynxXML(ssrSource);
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
      'id="ssr-view" height="auto"',
    );
    expect(ssrHtml).toBeDefined();
    expect(ssrHtml).toContain('<template shadowrootmode="open">');
    expect(ssrHtml).toContain('part="page"');

    await page.route('**/lynxml-ssr-handover', async (route) => {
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
    await serveLynxXML(page, csrSource);

    await page.goto('/lynxml-ssr-handover', { waitUntil: 'load' });

    // Before CSR runs, the SSR declarative shadow DOM page must already be visible.
    await expect(page.locator('#status')).toHaveText('ssr-initial');
    await expect(page.locator('#count')).toHaveText('0');
    const ssrPageCount = await page.evaluate(() => {
      const view = document.querySelector('lynx-view') as LynxViewElement;
      const pages = view.shadowRoot!.querySelectorAll('[part="page"]');
      (window as unknown as { __ssrPage?: Element | undefined }).__ssrPage =
        pages[0];
      return pages.length;
    });
    expect(ssrPageCount).toBe(1);

    // Start CSR handover on the existing SSR <lynx-view>.
    await page.evaluate(() => {
      const view = document.querySelector('lynx-view') as LynxViewElement;
      view.setAttribute('url', '/resources/ssr-handover.lynxml');
    });

    await expect(page.locator('#status')).toHaveText('hydrated');
    const afterHandover = await page.evaluate(() => {
      const view = document.querySelector('lynx-view') as LynxViewElement;
      const pages = view.shadowRoot!.querySelectorAll('[part="page"]');
      const ssrPage = (window as unknown as { __ssrPage?: Element }).__ssrPage;
      (window as unknown as { __csrPage?: Element | undefined }).__csrPage =
        pages[0];
      return {
        pageCount: pages.length,
        ssrPageConnected: ssrPage?.isConnected ?? true,
        replacedPage: pages[0] !== ssrPage,
      };
    });
    expect(afterHandover).toEqual({
      pageCount: 1,
      ssrPageConnected: false,
      replacedPage: true,
    });

    await page.locator('#increment').click();
    await expect(page.locator('#count')).toHaveText('1');

    // Trigger real reload() and confirm no duplicate static trees or leaked listeners.
    await page.evaluate(() => {
      const view = document.querySelector('lynx-view') as LynxViewElement;
      view.reload();
    });

    await expect(page.locator('#count')).toHaveText('0');
    await expect(page.locator('#status')).toHaveText('hydrated');
    const afterReload = await page.evaluate(() => {
      const view = document.querySelector('lynx-view') as LynxViewElement;
      const shadow = view.shadowRoot!;
      const csrPage = (window as unknown as { __csrPage?: Element }).__csrPage;
      return {
        pageCount: shadow.querySelectorAll('[part="page"]').length,
        buttonCount: shadow.querySelectorAll('#increment').length,
        previousCsrPageConnected: csrPage?.isConnected ?? true,
      };
    });
    expect(afterReload).toEqual({
      pageCount: 1,
      buttonCount: 1,
      previousCsrPageConnected: false,
    });

    await page.locator('#increment').click();
    await expect(page.locator('#count')).toHaveText('1');
  });
});

test('loads ordered Lynx XML scripts and styles through the view fetch event', async ({ page }) => {
  skipExternal();
  const logs: string[] = [];
  page.on('console', message => logs.push(message.text()));
  await serveLynxXML(
    page,
    `<lynx engine-version="4.2">
    <base href="https://example.org/assets/"/>
    <style>.box { background-color: red; }</style>
    <style src="missing.css"/>
    <style src="./theme.css"/>
    <style>.box { height: 36px; }</style>
    <page><view class="box" id="box"/></page>
    <script thread="background">globalThis.order = ['worker'];</script>
    <script thread="background" src="worker.js"/>
    <script thread="main">globalThis.order = ['inline'];</script>
    <script thread="main" src="main.js"/>
    <script thread="main" async="false" src="async.js"/>
    <script thread="main" src="missing.js"/>
    <script thread="main">console.log("main:" + globalThis.order.join(","));</script>
    <script thread="background" src="missing.js"/>
    <script thread="background" async src="async.js"/>
    <script thread="background">console.log("background:" + globalThis.order.join(","));</script>
  </lynx>`,
  );
  await page.addInitScript(() => {
    const workerRequested = new Promise<void>(resolve => {
      document.addEventListener('worker-requested', () => resolve());
    });
    const release = new Promise<void>(resolve => {
      document.addEventListener('release-scripts', () => resolve());
    });
    document.addEventListener('fetch', event => {
      const request = event as LynxFetchEvent;
      const url = new URL(request.request.url);
      if (url.origin !== 'https://example.org') return;
      switch (url.pathname) {
        case '/assets/theme.css':
          request.respondWith(
            new Response('.box { background-color: #123456; height: 10px; }'),
          );
          break;
        case '/assets/main.js':
          // The background request must proceed while the main script waits.
          request.respondWith(
            workerRequested.then(() =>
              new Response('globalThis.order.push("external");')
            ),
          );
          break;
        case '/assets/worker.js':
          document.dispatchEvent(new Event('worker-requested'));
          request.respondWith(
            new Response('globalThis.order.push("external");'),
          );
          break;
        case '/assets/missing.css':
        case '/assets/missing.js':
          request.respondWith(new Response(null, { status: 404 }));
          break;
        case '/assets/async.js':
          request.respondWith(
            release.then(() =>
              new Response(
                'console.log("async:" + globalThis.order.join(","));',
              )
            ),
          );
          break;
      }
    });
  });
  await page.goto('/?resourceName=external.lynxml');
  await expect(page.locator('#box')).toHaveCSS(
    'background-color',
    'rgb(18, 52, 86)',
  );
  await expect(page.locator('#box')).toHaveCSS('height', '36px');
  await expect.poll(() => logs.join('\n')).toContain('main:inline,external');
  await expect.poll(() => logs.join('\n')).toContain(
    'background:worker,external',
  );
  expect(logs.join('\n')).not.toContain('async:');
  await page.evaluate(() =>
    document.dispatchEvent(new Event('release-scripts'))
  );
  await expect.poll(() => logs.join('\n')).toContain('async:inline,external');
  await expect.poll(() => logs.join('\n')).toContain('async:worker,external');
});

test('a precompiled card can render from an external main script alone', async ({ page }) => {
  skipExternal();
  const compiled = encodeLynxXML(`<lynx engine-version="4.2">
    <script thread="main" src="https://example.org/render.js"/>
    <style src="https://example.org/page.css"/>
  </lynx>`);
  if (!compiled.success) throw new Error(compiled.message);
  await page.route(
    '**/resources/external.web.bundle',
    route => route.fulfill({ body: Buffer.from(compiled.buffer) }),
  );
  const headers = { 'Access-Control-Allow-Origin': '*' };
  await page.route('https://example.org/render.js', route =>
    route.fulfill({
      headers,
      body:
        'globalThis.renderPage = () => __SetID(__CreatePage("0", 0), "external-page");',
    }));
  await page.route('https://example.org/page.css', route =>
    route.fulfill({
      headers,
      body: '#external-page { background-color: #123456; }',
    }));
  await page.goto('/?resourceName=external.web.bundle');
  await expect(page.locator('#external-page')).toHaveCSS(
    'background-color',
    'rgb(18, 52, 86)',
  );
});
