// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What a card has as it starts: the data, the global properties and the resources
// the page gives while the bundle is still on its way, and a script that runs once.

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
