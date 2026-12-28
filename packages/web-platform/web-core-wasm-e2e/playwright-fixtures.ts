// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The fixtures of this package's tests, in place of the `test` of
// `@lynx-js/playwright-fixtures`, which records web-core's coverage: the
// `runtime` option, set by each Playwright project, and a `context` that sends it
// to the server on every shell document a test opens (`runtimes.ts`), in every
// frame and on every origin. `viewTag` is the tag of the runtime's element; code
// that runs in a shell page has it as `lynxViewTag`, which the server writes
// there. `waitForFirstContent` is what the specs' `goto` helpers wait on after
// they have opened a card.

import { test as base } from '@playwright/test';
import type { Page } from '@playwright/test';

import { RUNTIME_HEADER, RUNTIME_TAGS, type Runtime } from './runtimes.ts';

export { expect } from '@playwright/test';
export { dragAndHold, swipe } from '@lynx-js/playwright-fixtures/src/utils.ts';

export interface RuntimeOptions {
  runtime: Runtime;
}

const isShellDocument = (url: URL) =>
  url.pathname === '/' || url.pathname === '/index.html';

export const test = base.extend<RuntimeOptions>({
  runtime: ['web-core-wasm', { option: true }],
  context: async ({ context, runtime }, use) => {
    await context.route(isShellDocument, (route) =>
      route.continue({
        headers: { ...route.request().headers(), [RUNTIME_HEADER]: runtime },
      }));
    await use(context);
  },
});

/** The tag of the element of the runtime under test. */
export const viewTag = (): string => {
  const { runtime } = test.info().project.use as RuntimeOptions;
  return RUNTIME_TAGS[runtime];
};

/**
 * How long `waitForFirstContent` waits for a page that never has content. The
 * bound leaves room for a loaded machine.
 */
const FIRST_CONTENT_TIMEOUT = 5000;

/**
 * Wait until every view in the page has its first content: a child of the page
 * root (`[part="page"]`) in its shadow root. A card's `<frame>` is a view in that
 * shadow root and is waited for in the same way.
 *
 * It is for both projects. The tests were written for web-core, which has a
 * card's first content at or right after the page's load, and several act a
 * fixed 100 ms later. web-core-wasm compiles its engine first and has it later.
 * The start-up time is not what these tests are about, so they start from the
 * same state in both runtimes. A test's own waits are unchanged.
 *
 * It never fails a test and never waits without a bound. A page without a view
 * (one the test creates later) is not waited for, and a view that gets no
 * content (an empty card, a failed load) is given up after
 * `FIRST_CONTENT_TIMEOUT`; the test's own expectations then decide.
 */
export const waitForFirstContent = (page: Page): Promise<void> =>
  // `page.evaluate` and not `page.waitForFunction`: after the latter the
  // page's first screenshot resizes the viewport to 1x1 and back, which a card
  // sees as its elements disappearing and appearing (`uidisappear`,
  // `uiappear`). Seen with Playwright 1.66.1 and Chrome 160, in both projects.
  page.evaluate(async ([tag, timeout]) => {
    const haveContent = (root: ParentNode): boolean =>
      [...root.querySelectorAll(tag)].every(
        ({ shadowRoot }) =>
          shadowRoot != null
          && shadowRoot.querySelector('[part="page"]')?.firstElementChild
            != null
          && haveContent(shadowRoot),
      );
    const end = performance.now() + timeout;
    while (!haveContent(document) && performance.now() < end) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }, [viewTag(), FIRST_CONTENT_TIMEOUT] as const);
