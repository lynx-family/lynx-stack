// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A document of a spec's own with the runtime of `web-core-wasm` and no view, for
// what the shell document cannot give: response headers, the place of the views in
// a page with styles of the spec's. Its two web fonts are registered with the runtime, so that a card is
// laid out in the same fonts on every machine.

import type { Page } from '@playwright/test';

import { CLIENT } from './client-files.js';

export interface RuntimePage {
  /** The rules of the document's sheet. */
  css?: string;
  /** The nonce its script has, under a policy that lets no other script run. */
  nonce?: string;
}

/** Opens the document. The runtime has been imported and has the fonts when this returns. */
export async function openRuntimePage(
  page: Page,
  { css = '', nonce }: RuntimePage = {},
): Promise<void> {
  await page.route('**/runtime.html', (route) =>
    route.fulfill({
      headers: {
        'content-type': 'text/html; charset=utf-8',
        ...(nonce === undefined ? {} : {
          'content-security-policy':
            `script-src 'nonce-${nonce}' 'strict-dynamic'; object-src 'none'; base-uri 'none'`,
        }),
      },
      body: `<!doctype html><html><head><meta charset="utf-8">
<link rel="icon" href="data:,">
<style>body { margin: 0; font-family: 'Noto Sans SC' } ${css}</style></head><body>
<script type="module" nonce="${nonce ?? ''}">
  const { addEngineFont } = await import('${CLIENT}')
  await Promise.all([
    addEngineFont('Noto Sans SC', '/resources/NotoSansSC-Regular.woff2'),
    addEngineFont('Press Start 2P', '/resources/PressStart2P-Regular.ttf'),
  ])
  globalThis.runtimeReady = true
</script></body></html>`,
    }));
  await page.goto('/runtime.html');
  await page.waitForFunction(() => 'runtimeReady' in globalThis);
}
