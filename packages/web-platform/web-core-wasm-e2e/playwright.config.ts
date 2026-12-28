// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The configuration of `web-core-e2e` (`playwrightConfigCommon` of
// `packages/web-platform/playwright-fixtures`), run against `web-core-wasm`.
// Kept: the test and expect timeouts (Playwright's defaults), retries,
// `forbidOnly`, `maxFailures`, the screenshot tolerance, the `Pixel 5` device and
// the Chromium switches. Changed:
//
// - two projects over the same tests instead of webkit, chromium and firefox:
//   `web-core-wasm` (the runtime under test) and `web-core`
//   (`@lynx-js/web-core` of this repository, which makes the expected
//   screenshots), both in the installed Google Chrome (`channel: 'chrome'`, or
//   the browser at `$CHROME`);
// - one snapshot directory for both projects (no project name in the path), so
//   the web-core-wasm project compares against what web-core drew;
// - `globalTimeout` 60 minutes instead of 20;
// - the server is `server.ts`, and there is no coverage fixture;
// - `--mute-audio`, so that a run plays no sound on the machine;
// - `LISTEN_PORT`, for two runs at once on one machine.
//
// Four spec files of `web-core-e2e` have no counterpart here:
//
// - `ssr-no-js.spec.ts` and `ssr-visibility.spec.ts`: server-side rendering,
//   which that package's dev server does with `@lynx-js/web-core/server`.
//   web-core-wasm has no `./server` entry;
// - `middleware.spec.ts`: the virtual files of
//   `@lynx-js/web-rsbuild-server-middleware`, a route of that dev server;
// - `web-core.test.ts`: its cards are JSON artifacts, which web-core-wasm refuses
//   ("it is a JSON artifact, which has no section bytes"), so no card of the
//   file starts.

import { defineConfig, devices } from '@playwright/test';

import type { RuntimeOptions } from './playwright-fixtures.ts';

process.env['LIBGL_ALWAYS_SOFTWARE'] = 'true'; // https://github.com/microsoft/playwright/issues/32151
process.env['GALLIUM_HUD_SCALE'] = '1';
const isCI = !!process.env['CI'];
// The tests read PORT themselves (`appOrigin` in two of them).
const port = process.env['PORT'] ?? '3080';
process.env['PORT'] = port;
// The cards name their images and chunks under `http://localhost:3080/dist/`,
// so a run beside another one keeps that origin and listens on
// `LISTEN_PORT`, to which Chrome is told to connect instead.
const listenPort = process.env['LISTEN_PORT'] ?? port;

const chrome = process.env['CHROME'];

const chromium = {
  ...devices['Pixel 5'],
  ...(chrome === undefined ? { channel: 'chrome' } : {}),
  launchOptions: {
    ...(chrome === undefined ? {} : { executablePath: chrome }),
    args: [
      '--browser-ui-tests-verify-pixels',
      '--browser-test',
      '--font-render-hinting=none',
      '--disable-skia-runtime-opts',
      '--disable-font-subpixel-positioning',
      '--disable-lcd-text',
      '--disable-composited-antialiasing',
      '--disable-system-font-check',
      '--force-device-scale-factor=1',
      '--touch-slop-distance=5',
      '--disable-low-res-tiling',
      '--disable-smooth-scrolling',
      '--disable-gpu',
      '--mute-audio',
      ...(listenPort === port ? [] : [
        `--host-resolver-rules=MAP localhost:${port} localhost:${listenPort},MAP *.localhost:${port} localhost:${listenPort}`,
      ]),
    ],
  },
};

export default defineConfig<RuntimeOptions>({
  globalTimeout: 60 * 60 * 1000,
  testDir: 'tests',
  testMatch: '**/tests/*',
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 20 : 0,
  maxFailures: isCI ? 16 : 0,
  reporter: [['html', { open: 'never' }]],
  snapshotPathTemplate:
    '{testDir}/{testFileName}-snapshots/{arg}-{platform}{ext}',
  use: {
    baseURL: `http://localhost:${port}/`,
    trace: 'on-first-retry',
  },
  expect: {
    toHaveScreenshot: {
      maxDiffPixelRatio: 0.01,
    },
  },
  projects: [
    { name: 'web-core-wasm', use: { ...chromium, runtime: 'web-core-wasm' } },
    { name: 'web-core', use: { ...chromium, runtime: 'web-core' } },
  ],
  webServer: {
    command: 'node server.ts',
    url: `http://localhost:${listenPort}`,
    reuseExistingServer: !isCI,
    env: { PORT: listenPort },
  },
});
