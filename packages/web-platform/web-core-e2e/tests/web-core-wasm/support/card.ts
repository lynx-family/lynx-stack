// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Shows a card: a compiled ReactLynx case in the shell page's own view, or one a
// spec has written as Lynx XML, in a view whose place and size the spec chooses.

import type { Page } from '@playwright/test';
import type { LynxViewElement } from '@lynx-js/web-core/client';

/** Where `openCase` puts the top left corner of the view, in both directions. */
export const VIEW_AT = 50;

/**
 * Opens the case `casename` of `tests/reactlynx/` in the shell page. The page is
 * then taller than the window and the view does not stand at its origin, so that
 * the page around the view can be pressed and scrolled. Answers once the view has
 * its first content.
 */
export async function openCase(page: Page, casename: string): Promise<void> {
  await page.goto(`/?casename=${casename}`);
  await page.addStyleTag({
    content: `body { position: static; box-sizing: border-box; height: 3000px; `
      + `padding: ${String(VIEW_AT)}px }`,
  });
  await page.locator('#lynxview1 [part="page"] > *').first().waitFor({
    state: 'attached',
  });
}

/**
 * Serves `source` and shows it in a new view, `#view`, with the inline style
 * `style`. Answers once the view has its first content. The page is the shell
 * document without a card: the runtime and the suite's font are in it.
 */
export async function openCard(
  page: Page,
  source: string,
  style: string,
): Promise<void> {
  await page.route('**/card.lynxml*', (route) =>
    route.fulfill({
      contentType: 'text/plain; charset=utf-8',
      body: source,
    }));
  await page.goto('/');
  await page.evaluate((style) => {
    const view = document.createElement(lynxViewTag) as LynxViewElement;
    view.id = 'view';
    view.style.cssText = style;
    view.url = '/card.lynxml';
    document.body.append(view);
  }, style);
  await page.locator('#view [part="page"] > *').first().waitFor({
    state: 'attached',
  });
}
