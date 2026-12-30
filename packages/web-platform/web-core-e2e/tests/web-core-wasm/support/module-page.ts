// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A blank document of the dev server's origin, for a spec of one module of
// `web-core-wasm` without a view. The spec imports the built module in the page
// from `DIST` of `applier-page.ts`. `applier-page.ts` opens a document with a
// shadow root, fonts and an applier, which these specs do not need.

import type { Page } from '@playwright/test';

const PATH = '/module.html';

/** Opens the document with `body` and the rules `css`. */
export async function openModulePage(
  page: Page,
  { css = '', body = '' }: { css?: string; body?: string } = {},
): Promise<void> {
  await page.route(`**${PATH}`, (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html><head><meta charset="utf-8">
<link rel="icon" href="data:,"><style>
body { margin: 0 }
${css}</style></head><body>${body}</body></html>`,
    }));
  await page.goto(PATH);
}

/**
 * How long a spec waits before it says that nothing more has come, in ms. A
 * slower machine cannot make such an assertion fail.
 */
export const SETTLE_MS = 200;
