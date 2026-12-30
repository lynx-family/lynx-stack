// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Shows a card a spec has written as Lynx XML, in a view whose place and size the
// spec chooses. A compiled ReactLynx card is shown by the shell page itself
// (`/?casename=…`), which gives the view its own size.

import type { Page } from '@playwright/test';
import type { LynxViewElement } from '@lynx-js/web-core/client';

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
