// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Browsers started with other command line flags than the suite's, for the specs
// that need one. A spec extends its `test` with `browser: scrollingBrowser(pixels)`
// or `browser: collectingBrowser`. It is the fixture `browser` and not
// `launchOptions`, because the project's configuration wins over a fixture of that
// name. One file can then have tests of more than one kind; Playwright runs each
// kind in workers of its own.

import type {
  Browser,
  PlaywrightWorkerArgs,
  PlaywrightWorkerOptions,
} from '@playwright/test';

type BrowserFixture = [
  (
    options:
      & Pick<PlaywrightWorkerArgs, 'playwright'>
      & Pick<PlaywrightWorkerOptions, 'launchOptions'>,
    use: (browser: Browser) => Promise<void>,
  ) => Promise<void>,
  { scope: 'worker'; timeout: number },
];

/** The fixture `browser` with the flags `flags` makes of the suite's. */
const browserWith = (
  flags: (suite: string[]) => string[],
): BrowserFixture => [
  async ({ playwright, launchOptions }, use) => {
    const browser = await playwright.chromium.launch({
      ...launchOptions,
      args: flags(launchOptions.args!),
    });
    await use(browser);
    await browser.close();
  },
  // No limit, as that of Playwright: a loaded machine starts and ends it slowly.
  { scope: 'worker', timeout: 0 },
];

/**
 * A browser that scrolls as a user's does, with `pixels` device pixels a CSS
 * pixel. Two flags of the suite are for its images: one turns the browser's scroll
 * animations off, and one forces one device pixel a CSS pixel, with which Chrome
 * keeps whole scroll offsets whatever `deviceScaleFactor` a page emulates.
 */
export const scrollingBrowser = (pixels: 1 | 2): BrowserFixture =>
  browserWith((suite) => [
    ...suite.filter((arg) =>
      arg !== '--disable-smooth-scrolling'
      && !arg.startsWith('--force-device-scale-factor')
    ),
    `--force-device-scale-factor=${String(pixels)}`,
  ]);

/**
 * A browser whose scripts have `gc()`, for a spec that asks whether an object of
 * the engine's Worker can be collected. Playwright's `page.requestGC()` collects
 * what the page holds and not the heap of a Worker.
 */
export const collectingBrowser: BrowserFixture = browserWith((suite) => [
  ...suite,
  '--js-flags=--expose-gc',
]);
