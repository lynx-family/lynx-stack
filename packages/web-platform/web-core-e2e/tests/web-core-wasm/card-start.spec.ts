// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What a card has as it starts: the data, the global properties and the resources
// the page gives while the bundle is still on its way, a lazy component that comes
// after the first screen, and a script that runs once.

import type { LynxViewElement } from '@lynx-js/web-core/client';

import { expect } from '../../fixtures.js';
import { STYLE, test, urlOf } from './support/card-view.js';
import { desktop } from './support/input.js';
import { openRuntimePage } from './support/runtime-page.js';
import { drawn } from './support/view.js';

test.use(desktop);

test('what the page sends while the bundle is fetched reaches the card', async ({ page, card }) => {
  await openRuntimePage(page);
  await page.evaluate(([url, style]) => {
    const i18n = (locale: string, text: string) => ({
      options: { locale, channel: '1', fallback_url: '' },
      resource: { text },
    });
    const view = document.createElement(lynxViewTag) as LynxViewElement;
    view.id = 'view';
    view.style.cssText = style!;
    view.url = url!;
    view.initI18nResources = [i18n('en', 'hello')];
    view.addEventListener('fetch', (event) => {
      const { request, respondWith } = event as Event & {
        request: Request;
        respondWith: (response: Promise<Response>) => void;
      };
      respondWith.call(
        event,
        // In a later task, when the view has the instance it waits with.
        new Promise((resolve) => {
          setTimeout(() => {
            view.updateData({ mockData: 'updatedData' });
            view.updateGlobalProps({ early: true });
            // Nobody listens yet, which is no error.
            view.sendGlobalEvent('early', []);
            view.updateI18nResources(
              [i18n('de', 'hallo')],
              i18n('de', '').options,
            );
            resolve(fetch(request));
          });
        }),
      );
    });
    document.body.append(view);
  }, [urlOf('api-updateData'), STYLE]);
  await drawn(card.view);
  await expect(card.element('#target'))
    .toHaveCSS('background-color', 'rgb(0, 128, 0)');
  expect(
    await card.run(
      `_I18nResourceTranslation({ locale: 'de', channel: '1', fallback_url: '' })`,
    ),
  ).toEqual({ text: 'hallo' });
  expect(await card.run('lynx.__globalProps.early')).toBe(true);
});

test('a view as tall as its page grows with a lazy component, which one fetch event brings for both scripts', async ({ page, card }) => {
  await openRuntimePage(page);
  const LAZY = '/dist/config-lazy-component-bindtap.web.bundle';
  const CARD = urlOf('basic-lazy-component');
  await page.evaluate(([url, lazy]) => {
    const view = document.createElement(lynxViewTag) as LynxViewElement;
    view.id = 'view';
    view.style.cssText = 'width: 400px; height: auto';
    view.setAttribute('height', 'auto');
    // What `SystemInfo` has of the screen, over what is measured.
    view.browserConfig = { pixelRatio: 3, pixelWidth: 1234 } as never;
    const fetched: string[] = [];
    const lazyAsked = new Promise<void>((resolve) => {
      Object.assign(globalThis, { fetched, answerLazy: resolve });
    });
    view.addEventListener('fetch', (event) => {
      const { request, respondWith } = event as Event & {
        request: Request;
        respondWith: (response: Promise<Response>) => void;
      };
      const { pathname } = new URL(request.url);
      fetched.push(pathname);
      if (pathname === lazy) {
        respondWith.call(event, lazyAsked.then(() => fetch(request)));
      }
    });
    view.url = url!;
    document.body.append(view);
  }, [CARD, LAZY]);
  const { view } = card;
  const fetched = () =>
    page.evaluate(() =>
      (globalThis as unknown as { fetched: string[] }).fetched
    );
  await expect(card.element('#fallback')).toBeVisible();
  const heightOf = async (element: typeof view) =>
    (await element.boundingBox())!.height;
  const fallback = await heightOf(card.element('#fallback'));
  expect(fallback).toBeGreaterThan(0);
  await expect.poll(() => heightOf(view)).toBe(fallback);
  await expect.poll(fetched).toEqual([CARD, LAZY]);

  await page.evaluate(() => {
    (globalThis as unknown as { answerLazy: () => void }).answerLazy();
  });
  const box = card.element('#target1');
  await expect(box).toHaveCSS('background-color', 'rgb(0, 128, 0)');
  await expect.poll(() => heightOf(view)).toBe(100);
  // The pixel ratio of the page is not that of the layout.
  expect((await box.boundingBox())!.width).toBe(100);
  expect(
    await card.run(
      `(({ pixelRatio, pixelWidth }) => [pixelRatio, pixelWidth])(lynx.SystemInfo)`,
    ),
  ).toEqual([3, 1234]);
  await card.element('#target2').click();
  await expect(box).toHaveCSS('background-color', 'rgb(255, 192, 203)');

  // The card has its own bundle, and both scripts that of the component.
  expect(
    await card.run(
      `['${CARD}', '${LAZY}'].map((url) => lynx.fetchBundle(url).wait(5).code)`,
    ),
  ).toEqual([0, 0]);
  expect(await fetched()).toEqual([CARD, LAZY]);
  expect(
    await card.run(
      `new Promise((resolve) => {
        lynx.fetchBundle('/dist/none.web.bundle').then(({ code, errorMsg }) => resolve([code, errorMsg]))
      })`,
    ),
  ).toEqual([
    -1,
    expect.stringMatching(/Failed to fetch template: Not Found$/),
  ]);
});

test('a script runs once, without the names of the Worker, which keeps them', async ({ page, engine, card }) => {
  const lines: string[] = [];
  page.on('console', (message) => lines.push(message.text()));
  await card.show('api-global-disallowed-vars');
  const LINE = 'main thread: undefined, undefined';
  await expect.poll(() => lines).toContain(LINE);
  // A second line would come after the first. Nothing says that there is none, so
  // a late one can only be missed.
  await page.waitForTimeout(300);
  expect(lines.filter((line) => line === LINE)).toHaveLength(1);
  expect(
    await engine.worker.evaluate(() => [typeof navigator, typeof postMessage]),
  ).toEqual(['object', 'function']);
});
