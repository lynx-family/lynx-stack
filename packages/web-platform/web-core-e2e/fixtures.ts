// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The fixtures of the specs that run against two runtimes: `@lynx-js/web-core`
// in the projects `webkit`, `chromium` and `firefox`, and
// `@lynx-js/web-core-wasm` in the project `web-core-wasm`, which sets the option
// `runtime`.
//
// `test` is that of `@lynx-js/playwright-fixtures` with a `context` whose pages
// have the tag of the runtime's element in `globalThis.lynxViewTag`, for the
// shell script and for code a spec evaluates in a page. For web-core-wasm the
// context also names the runtime to the dev server
// (`shell-project/webCoreWasmMiddleware.ts`) on every shell document a test
// opens, in every frame and on every origin. The other projects get no route.
// A test that cannot pass on web-core-wasm yet (`web-core-wasm-pending.ts`) is
// skipped there with its reason. One that only lacks an expected image runs on
// CI, where it writes the image and is expected to fail.
//
// The tags are written here a second time, because neither package exports its
// tag to a program without a DOM: they are `ts/shared/lynx-view-tag.ts` of
// `web-core-wasm` and `LynxViewElement.tag` of `web-core`.

import { test as base } from '@lynx-js/playwright-fixtures';
import type { Page } from '@playwright/test';

import { isWebCoreWasm } from './accepted-differences.js';
import { RUNTIME_HEADER } from './shell-project/webCoreWasmMiddleware.js';
import { pendingKey, WEB_CORE_WASM_PENDING } from './web-core-wasm-pending.js';

export { dragAndHold, expect, swipe } from '@lynx-js/playwright-fixtures';
export { isWebCoreWasm };

declare global {
  /** The tag of the element of the runtime under test. */
  // eslint-disable-next-line no-var
  var lynxViewTag: string;
}

const RUNTIME_TAGS = {
  'web-core': 'lynx-view',
  'web-core-wasm': 'lynx-view-exp',
} as const;

export interface RuntimeOptions {
  runtime: keyof typeof RUNTIME_TAGS;
}

const isShellDocument = (url: URL) =>
  url.pathname === '/' || url.pathname === '/index.html';

export const test = base.extend<RuntimeOptions & { pending: void }>({
  runtime: ['web-core', { option: true }],
  pending: [async ({ runtime }, use, info) => {
    const pending = runtime === 'web-core-wasm'
      ? WEB_CORE_WASM_PENDING.get(pendingKey(info.titlePath))
      : undefined;
    if (pending !== undefined) {
      const { reason, observed } = pending;
      const text = observed === undefined ? reason : `${reason}: ${observed}`;
      if (reason === 'expected image not committed' && process.env['CI']) {
        info.fail(true, text);
      } else {
        info.skip(true, text);
      }
    }
    await use();
  }, { auto: true }],
  context: async ({ context, runtime }, use) => {
    await context.addInitScript((tag) => {
      globalThis.lynxViewTag = tag;
    }, RUNTIME_TAGS[runtime]);
    if (runtime === 'web-core-wasm') {
      await context.route(isShellDocument, (route) =>
        route.continue({
          headers: { ...route.request().headers(), [RUNTIME_HEADER]: runtime },
        }));
    }
    await use(context);
    if (runtime === 'web-core-wasm') {
      // The coverage of a page starts when the page opens and nothing awaits it,
      // so a test that ends at once, as one that skips itself does, would fail in
      // it. An answer from the page comes after it.
      await Promise.all(
        context.pages().map((page) => page.evaluate(() => {}).catch(() => {})),
      );
    }
  },
});

/** The tag of the element of the runtime under test. */
export const viewTag = (): string =>
  RUNTIME_TAGS[isWebCoreWasm(test.info()) ? 'web-core-wasm' : 'web-core'];

/**
 * How long `waitForFirstContent` waits for a page that never has content. The
 * bound leaves room for a loaded machine.
 */
const FIRST_CONTENT_TIMEOUT = 5000;

/**
 * On web-core-wasm, wait until every view in the page has its first content: a
 * child of the page root (`[part="page"]`) in its shadow root. A card's `<frame>`
 * is a view in that shadow root and is waited for in the same way. On web-core
 * it does nothing.
 *
 * The tests were written for web-core, which has a card's first content at or
 * right after the page's load, and several act a fixed 100 ms later.
 * web-core-wasm compiles its engine first and has it later. The start-up time is
 * not what these tests are about, so they start from the same state in both
 * runtimes. A test's own waits are unchanged.
 *
 * It never fails a test and never waits without a bound. A page without a view
 * (one the test creates later) is not waited for, and a view that gets no
 * content (an empty card, a failed load) is given up after
 * `FIRST_CONTENT_TIMEOUT`; the test's own expectations then decide.
 */
export const waitForFirstContent = async (page: Page): Promise<void> => {
  if (!isWebCoreWasm(test.info())) return;
  // `page.evaluate` and not `page.waitForFunction`: after the latter the
  // page's first screenshot resizes the viewport to 1x1 and back, which a card
  // sees as its elements disappearing and appearing (`uidisappear`,
  // `uiappear`). Seen with Playwright 1.61.1 and Chrome 160.
  await page.evaluate(async ([tag, timeout]) => {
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
};
