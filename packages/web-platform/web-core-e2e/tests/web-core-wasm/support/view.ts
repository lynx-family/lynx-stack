// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Views of bundles in a page a spec has opened, each with the place and the size
// the spec gives it, where the shell document has one view with a size of its own.
// A card written in a spec is shown by `card.ts`.

import type { Locator, Page } from '@playwright/test';
import type { LynxViewElement } from '@lynx-js/web-core/client';

/** Adds the view `#id` of the bundle at `url`, and does not wait for its card. */
export async function addView(
  page: Page,
  id: string,
  url: string,
  style: string,
): Promise<Locator> {
  await page.evaluate(({ id, url, style }) => {
    const view = document.createElement(lynxViewTag) as LynxViewElement;
    view.id = id;
    view.style.cssText = style;
    view.url = url;
    document.body.append(view);
  }, { id, url, style });
  return page.locator(`#${id}`);
}

/** Waits until the view has its first content. */
export const drawn = (view: Locator): Promise<void> =>
  view.locator('[part="page"] > *').first().waitFor({ state: 'attached' });
