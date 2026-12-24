// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@lynx-js/playwright-fixtures';
import { executeTemplate } from '@lynx-js/web-core/server';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pinkRectBundlePath = path.join(
  __dirname,
  '../dist/basic-pink-rect.web.bundle',
);

function buildSsrPageHtml(extraAttrs = ''): string {
  const buffer = fs.readFileSync(pinkRectBundlePath);
  const viewAttrs = [
    'id="ssr-view"',
    'height="auto"',
    'url="/dist/ssr/basic-pink-rect.web.bundle"',
    extraAttrs,
  ].filter(Boolean).join(' ');

  const ssrHtml = executeTemplate(
    buffer,
    {},
    {},
    [],
    false,
    false,
    viewAttrs,
  );
  if (!ssrHtml) {
    throw new Error('executeTemplate returned empty SSR HTML');
  }

  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="UTF-8">',
    '<link rel="stylesheet" href="/node_modules/@lynx-js/web-core/dist/client_prod/static/css/client.css">',
    '<script type="module" src="/node_modules/@lynx-js/web-core/dist/client_prod/static/js/client.js"></script>',
    '</head>',
    `<body>${ssrHtml}</body>`,
    '</html>',
  ].join('\n');
}

test.describe('SSR host visibility while loading client bundle', () => {
  test('keeps lynx-view visible after removing the ssr attribute before the bundle responds', async ({ page }) => {
    let releaseBundle!: () => void;
    const bundleGate = new Promise<void>((resolve) => {
      releaseBundle = resolve;
    });
    let bundleRequested!: () => void;
    const bundleRequestedPromise = new Promise<void>((resolve) => {
      bundleRequested = resolve;
    });

    await page.route('**/ssr-visibility-case', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: buildSsrPageHtml(),
      });
    });

    await page.route(
      '**/dist/ssr/basic-pink-rect.web.bundle*',
      async (route) => {
        bundleRequested();
        await bundleGate;
        await route.continue();
      },
    );

    await page.goto('/ssr-visibility-case', {
      waitUntil: 'domcontentloaded',
    });

    const lynxView = page.locator('lynx-view');
    await bundleRequestedPromise;
    await expect(lynxView).not.toHaveAttribute('ssr');
    await expect(lynxView).toHaveCSS('display', 'flex');

    const boxWhileLoading = await lynxView.boundingBox();
    expect(boxWhileLoading).not.toBeNull();
    expect(boxWhileLoading!.width).toBeGreaterThan(0);
    expect(boxWhileLoading!.height).toBeGreaterThan(0);

    releaseBundle();
    await expect(lynxView).toHaveCSS('display', 'flex');
  });

  test('preserves an explicit inline display style on lynx-view[ssr]', async ({ page }) => {
    let releaseBundle!: () => void;
    const bundleGate = new Promise<void>((resolve) => {
      releaseBundle = resolve;
    });
    let bundleRequested!: () => void;
    const bundleRequestedPromise = new Promise<void>((resolve) => {
      bundleRequested = resolve;
    });

    await page.route('**/ssr-visibility-hidden-case', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: buildSsrPageHtml('style="display: none"'),
      });
    });

    await page.route(
      '**/dist/ssr/basic-pink-rect.web.bundle*',
      async (route) => {
        bundleRequested();
        await bundleGate;
        await route.continue();
      },
    );

    await page.goto('/ssr-visibility-hidden-case', {
      waitUntil: 'domcontentloaded',
    });

    const lynxView = page.locator('lynx-view');
    await bundleRequestedPromise;
    await expect(lynxView).not.toHaveAttribute('ssr');
    await expect(lynxView).toHaveCSS('display', 'none');

    releaseBundle();
  });
});
