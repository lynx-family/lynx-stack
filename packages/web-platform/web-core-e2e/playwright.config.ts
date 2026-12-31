// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { defineConfig } from '@playwright/test';
import { playwrightConfigCommon } from '@lynx-js/playwright-fixtures';
import type { RuntimeOptions } from './fixtures.js';

/**
 * Read environment variables from file.
 * https://github.com/motdotla/dotenv
 */
// require('dotenv').config();

// For a machine without Playwright's browsers: the Chromium projects run in the
// Chrome at `$CHROME`.
const chrome = process.env['CHROME'];
const browser = chrome === undefined ? {} : { executablePath: chrome };

const commonProjects = playwrightConfigCommon!.projects!;
const chromium = commonProjects.find(({ name }) => name === 'chromium')!.use!;

/**
 * See https://playwright.dev/docs/test-configuration.
 */
export default defineConfig<RuntimeOptions>({
  ...playwrightConfigCommon,
  projects: [
    ...commonProjects.map((project) => ({
      ...project,
      testIgnore: [
        '**/tests/web-core-wasm/**',
        '**/web-core-wasm-pending.spec.ts',
      ],
      ...(project.name === 'chromium' && {
        use: {
          ...chromium,
          launchOptions: { ...chromium.launchOptions, ...browser },
        },
      }),
    })),
    {
      // `@lynx-js/web-core-wasm`, compared with the images web-core draws in the
      // project `chromium`, or with one of its own where
      // `accepted-differences.ts` says so.
      name: 'web-core-wasm',
      // The second directory has the specs of this runtime alone. They assert
      // values and no images.
      testMatch: [
        playwrightConfigCommon!.testMatch as string,
        '**/tests/web-core-wasm/*.spec.ts',
      ],
      testIgnore: [
        // It has no server-side rendering.
        '**/ssr-no-js.spec.ts',
        '**/ssr-visibility.spec.ts',
        // Routes of the dev server, with no runtime of its own.
        '**/middleware.spec.ts',
        // The cards are JSON artifacts, which it refuses.
        '**/web-core.test.ts',
        // `web-core-wasm/cdp.spec.ts` is the test of its entry.
        '**/tests/cdp.spec.ts',
      ],
      snapshotPathTemplate:
        '{snapshotDir}/{testFileDir}/{testFileName}-snapshots/{arg}-chromium-{platform}{ext}',
      use: {
        ...chromium,
        launchOptions: {
          ...chromium.launchOptions,
          ...browser,
          args: [...chromium.launchOptions!.args!, '--mute-audio'],
        },
        runtime: 'web-core-wasm',
      },
    },
  ],
});
