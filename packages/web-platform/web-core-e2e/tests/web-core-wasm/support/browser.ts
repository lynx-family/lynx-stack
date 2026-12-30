// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A browser that scrolls as a user's does. Two command line flags of the suite
// are for its images: one turns the browser's scroll animations off, and one
// forces one device pixel a CSS pixel, with which Chrome keeps whole scroll
// offsets whatever `deviceScaleFactor` a page emulates.
//
// A spec extends its `test` with `browser: scrollingBrowser(pixels)`. It is the
// fixture `browser` and not `launchOptions`, because the project's configuration
// wins over a fixture of that name. One file can then have tests of both kinds;
// Playwright runs each kind in workers of its own.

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

/** The fixture `browser` with `pixels` device pixels a CSS pixel. */
export const scrollingBrowser = (pixels: 1 | 2): BrowserFixture => [
  async ({ playwright, launchOptions }, use) => {
    const args = launchOptions.args!.filter((arg) =>
      arg !== '--disable-smooth-scrolling'
      && !arg.startsWith('--force-device-scale-factor')
    );
    const browser = await playwright.chromium.launch({
      ...launchOptions,
      args: [...args, `--force-device-scale-factor=${String(pixels)}`],
    });
    await use(browser);
    await browser.close();
  },
  // No limit, as that of Playwright: a loaded machine starts and ends it slowly.
  { scope: 'worker', timeout: 0 },
];
