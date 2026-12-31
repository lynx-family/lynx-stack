// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the browser's own style sheet gives an element, for the kinds the runtime
// draws with elements the browser has rules for.

import type { Page } from '@playwright/test';

/**
 * The computed values a `tag` has and an element without rules has not, as
 * `<name>: <value>`, in a document without a sheet. The values that follow from
 * the size, and the logical names of physical ones, are left out.
 */
export function browserRules(page: Page, tag: string): Promise<string[]> {
  return page.evaluate((tag) => {
    const frame = document.body.appendChild(document.createElement('iframe'));
    const blank = frame.contentDocument!;
    const [ruled, plain] = [tag, 'x-plain'].map((tag) =>
      frame.contentWindow!.getComputedStyle(
        blank.body.appendChild(blank.createElement(tag)),
      )
    ) as [CSSStyleDeclaration, CSSStyleDeclaration];
    const derived =
      /^(width|height|inline-size|block-size|perspective-origin|transform-origin|overflow-(block|inline)|border-(block|inline)-.*)$/;
    const found = [...ruled]
      .filter((name) =>
        !derived.test(name)
        && ruled.getPropertyValue(name) !== plain.getPropertyValue(name)
      )
      .map((name) => `${name}: ${ruled.getPropertyValue(name)}`)
      .sort();
    frame.remove();
    return found;
  }, tag);
}
