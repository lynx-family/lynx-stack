// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the element of `web-core-wasm` does that only a browser can show: the
// place of its document-level rules in the cascade, the style sheets of its
// shadow root, and the page that has the client of `@lynx-js/web-core` too. The
// rest of the element is tested in Node, against a runtime made for the test
// (`tests/client/lynx-view.test.ts` of `web-core-wasm`).

import type { LynxViewElement } from '@lynx-js/web-core/client';

import { expect, test } from '../../fixtures.js';
import { openCard } from './support/card.js';
import { CLIENT } from './support/client-files.js';

const CARD =
  '<lynx engine-version="4.2"><page><view style="width: 10px; height: 10px"></view></page></lynx>';

test('the document-level rules come before the rules of the page', async ({ page }) => {
  await page.goto('/');
  await page.addStyleTag({
    content: 'lynx-view-exp { width: 100px; container-type: normal }',
  });
  const styles = await page.evaluate(() => {
    const styleOf = (attribute?: string) => {
      const view = document.createElement(lynxViewTag);
      if (attribute !== undefined) view.setAttribute(attribute, '');
      document.body.append(view);
      const { display, width, containerName, containerType } = getComputedStyle(
        view,
      );
      return { display, width, containerName, containerType };
    };
    return {
      sheets: document.adoptedStyleSheets.length,
      plain: styleOf(),
      transformVH: styleOf('transform-vh'),
    };
  });
  // The entry adopts no sheet into the document.
  expect(styles.sheets).toBe(0);
  expect(styles.plain).toEqual({
    display: 'none',
    width: '100px',
    containerName: 'lynx-view',
    containerType: 'normal',
  });
  // A rule of the package that is more specific than the page's.
  expect(styles.transformVH.containerType).toBe('size');
});

test('a new url and a disconnection empty the sheets of the shadow root', async ({ page }) => {
  await openCard(page, CARD, 'width: 100px; height: 100px');
  const view = page.locator('#view');
  await view.evaluate((element) => {
    const root = element.shadowRoot!;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('.of-the-first-card {}');
    root.adoptedStyleSheets.push(sheet);
    root.querySelector('[part="page"]')!.id = 'first-page';
    (element as LynxViewElement).url = '/card.lynxml?again';
  });
  await expect(page.locator('#view [part="page"]:not(#first-page) > *'))
    .toHaveCount(1);
  const shown = await view.evaluate(({ shadowRoot }) => ({
    pages: shadowRoot!.querySelectorAll('[part="page"]').length,
    old:
      shadowRoot!.adoptedStyleSheets.filter(({ cssRules }) =>
        cssRules[0]?.cssText.startsWith('.of-the-first-card')
      ).length,
  }));
  expect(shown).toEqual({ pages: 1, old: 0 });

  const removed = await view.elementHandle();
  await removed!.evaluate((element) => {
    element.shadowRoot!.adoptedStyleSheets.push(new CSSStyleSheet());
    element.remove();
  });
  await expect.poll(() =>
    removed!.evaluate(({ shadowRoot }) => [
      shadowRoot!.childNodes.length,
      shadowRoot!.adoptedStyleSheets.length,
    ])
  ).toEqual([0, 0]);
});

test('shows a card beside the client of web-core, without its injectStyleRules', async ({ page }) => {
  const logged: Record<string, string[]> = { error: [], warning: [] };
  page.on('console', (message) => {
    logged[message.type()]?.push(message.text());
  });
  const webCore = '/node_modules/@lynx-js/web-core/dist/client_prod/static';
  await page.route('**/both.html', (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html><head>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="${webCore}/css/client.css">
<style>
  body { margin: 0 }
  lynx-view, lynx-view-exp { position: absolute; top: 0; width: 200px; height: 200px }
  lynx-view-exp { left: 300px }
</style></head><body><script type="module">
  await import('${webCore}/js/client.js')
  await import('${CLIENT}')
  for (const tag of ['lynx-view', 'lynx-view-exp']) {
    const view = document.createElement(tag)
    view.url = '/dist/basic-bindtap.web.bundle'
    if (tag === 'lynx-view-exp') {
      view.injectStyleRules = [
        '#target { background-color: rgb(1, 2, 3) !important }',
        '#target { margin-top: 9px !important }',
      ]
    }
    document.body.append(view)
  }
</script></body></html>`,
    }));
  await page.goto('/both.html');
  for (const [tag, x] of [['lynx-view', 0], ['lynx-view-exp', 300]] as const) {
    const target = page.locator(`${tag} #target`);
    await expect(target).toHaveCSS('background-color', 'rgb(255, 192, 203)');
    expect(await target.boundingBox())
      .toEqual({ x, y: 0, width: 100, height: 100 });
    // The handler is in the card's background script.
    await target.click();
    await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)');
  }
  expect(
    await page.evaluate(() =>
      customElements.get('lynx-view') !== customElements.get('lynx-view-exp')
    ),
  ).toBe(true);
  expect(logged['error']).toEqual([]);
  expect(
    logged['warning']!.filter((text) => text.includes('injectStyleRules')),
  ).toEqual([
    '[lynx-view-exp] this runtime does not apply injectStyleRules',
  ]);
});
