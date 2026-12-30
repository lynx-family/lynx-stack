// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A browser whose scripts have `gc()`, for a spec that asks whether an object of
// the engine's Worker can be collected. Playwright's `page.requestGC()` collects
// what the page holds and not the heap of a Worker.
//
// It is a fixture `browser`, and not `launchOptions`, for the reason given in
// `browser.ts`.

import type {
  Browser,
  PlaywrightWorkerArgs,
  PlaywrightWorkerOptions,
} from '@playwright/test';

export const collectingBrowser: [
  (
    options:
      & Pick<PlaywrightWorkerArgs, 'playwright'>
      & Pick<PlaywrightWorkerOptions, 'launchOptions'>,
    use: (browser: Browser) => Promise<void>,
  ) => Promise<void>,
  { scope: 'worker'; timeout: number },
] = [
  async ({ playwright, launchOptions }, use) => {
    const browser = await playwright.chromium.launch({
      ...launchOptions,
      args: [...launchOptions.args!, '--js-flags=--expose-gc'],
    });
    await use(browser);
    await browser.close();
  },
  // No limit, as that of Playwright: a loaded machine starts and ends it slowly.
  { scope: 'worker', timeout: 0 },
];
