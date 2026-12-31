// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A page with the UI-op applier of `web-core-wasm` and no runtime. A spec writes
// the ops with the package's test encoder, and `flush` applies them in the page to
// the open shadow root of a host, as the element of a view holds them.
//
// The page is a blank document of the dev server's origin, which serves the
// package's built modules. Its viewport is 800 by 600 with one device pixel a CSS
// px, so that a border is as wide as the ops say.
//
// `test` has the fixture `applierPage`, whose page has the globals `shadow` and,
// after `makeApplier` or a spec's own, `applier`.

import type { Page } from '@playwright/test';
import type * as Applier from '@lynx-js/web-core-wasm/ui-op-applier';

import {
  type Box,
  Encoder,
} from '../../../../web-core-wasm/tests/support/encoder.ts';
import { test as base } from '../../../fixtures.js';

export { Encoder };

/** Where the dev server has the built modules of the package. */
export const DIST = '/node_modules/@lynx-js/web-core-wasm/dist';

/** The view: the size of the host, which is at the origin of the page. */
export const VIEW: Box = { x: 0, y: 0, width: 800, height: 600 };

declare global {
  /** The shadow root the applier is given. */
  // eslint-disable-next-line no-var
  var shadow: ShadowRoot;
  // eslint-disable-next-line no-var
  var applier: Applier.UiOpApplier;
  /** `applier.js`. */
  // eslint-disable-next-line no-var
  var applierModule: typeof Applier;
}

/**
 * Two web fonts, so that a spec has the same fonts on every machine. `Tall` is
 * the other with an ascent of nearly two times its size.
 */
const FONTS = `
@font-face { font-family: Pixel; src: url(/resources/PressStart2P-Regular.ttf) }
@font-face { font-family: Tall; src: url(/resources/PressStart2P-Regular.ttf); ascent-override: 190%; descent-override: 100% }`;

const DOCUMENT = `<!doctype html><html><head><meta charset="utf-8">
<link rel="icon" href="data:,"><style>
body { margin: 0 }
#host { position: absolute; left: 0; top: 0; width: 800px; height: 600px }
#host::part(page) { width: 10px; height: 10px }
${FONTS}</style></head><body><div id="host"></div></body></html>`;

export type Rect = [left: number, top: number, width: number, height: number];

export class ApplierPage {
  readonly page: Page;
  readonly encoder: Encoder = new Encoder();

  constructor(page: Page) {
    this.page = page;
  }

  async open(): Promise<void> {
    const { page } = this;
    await page.route('**/applier.html', (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: DOCUMENT,
      }));
    await page.goto('/applier.html');
    await page.evaluate(async (dist) => {
      globalThis.applierModule = await import(`${dist}/applier.js`);
      globalThis.shadow = document.getElementById('host')!
        .attachShadow({ mode: 'open' });
      shadow.adoptedStyleSheets = [applierModule.engineLayoutSheet()];
      await Promise.all(
        ['Pixel', 'Tall'].map((name) => document.fonts.load(`20px ${name}`)),
      );
    }, DIST);
  }

  /** An applier that reports nothing and scrolls nothing. */
  async makeApplier(): Promise<void> {
    await this.page.evaluate(() => {
      globalThis.applier = new applierModule.UiOpApplier(shadow);
    });
  }

  /** Applies what the encoder has. */
  async flush(): Promise<void> {
    await this.page.evaluate((bytes) => {
      applier.apply(Uint8Array.from(bytes).buffer);
    }, this.takeFlush());
  }

  /** What the encoder has as the bytes of a flush, for a spec that applies it itself. */
  takeFlush(): number[] {
    return [...new Uint8Array(this.encoder.finish())];
  }

  rect(id: number): Promise<Rect> {
    return this.page.evaluate((id) => {
      const { left, top, width, height } = applier.elementOf(id)!
        .getBoundingClientRect();
      return [left, top, width, height];
    }, id);
  }

  /** The node of the element at a point of the view. */
  hit(x: number, y: number): Promise<number | null> {
    return this.page.evaluate(
      ([x, y]) => applier.idOf(shadow.elementFromPoint(x, y)!),
      [x, y] as const,
    );
  }
}

export const test = base.extend<{ applierPage: ApplierPage }>({
  viewport: { width: VIEW.width, height: VIEW.height },
  deviceScaleFactor: 1,
  isMobile: false,
  hasTouch: false,
  applierPage: async ({ page }, use) => {
    const applierPage = new ApplierPage(page);
    await applierPage.open();
    await use(applierPage);
  },
});
