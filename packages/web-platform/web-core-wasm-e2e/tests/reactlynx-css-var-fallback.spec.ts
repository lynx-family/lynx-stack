// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { test, expect, waitForFirstContent } from '../playwright-fixtures.ts';
import type { Page } from '@playwright/test';

const isSSR = !!process.env['ENABLE_SSR'];

const wait = async (ms: number) => {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

const goto = async (page: Page, testname: string) => {
  const url = isSSR ? `/ssr?casename=${testname}` : `/?casename=${testname}`;
  await page.goto(url, {
    waitUntil: 'load',
  });
  // web-core-wasm-e2e, default pending a ruling: both projects start a test
  // from the card's first content. The start-up time is measured separately
  // and is not what these tests are about.
  await waitForFirstContent(page);
  await page.evaluate(() => document.fonts.ready);
  if (isSSR) await wait(300);
};

test.describe('reactlynx3 tests', () => {
  test.describe('basic-css', () => {
    test(
      'basic-css-var-fallback-background-color',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await expect(page.locator('#target')).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        );
      },
    );

    test(
      'basic-css-var-nested-fallback-background-color',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await expect(page.locator('#target')).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        );
      },
    );
  });
});
