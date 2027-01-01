// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What a compiled card shows on the page: the styles of a box and of a text, the
// font of an `@font-face` rule, a picture and a text field, each as the browser
// has it after the engine laid the card out.

import type { LynxViewElement } from '@lynx-js/web-core/client';

import { expect } from '../../fixtures.js';
import { STYLE, test, urlOf } from './support/card-view.js';
import { desktop } from './support/input.js';
import { openRuntimePage } from './support/runtime-page.js';
import { drawn } from './support/view.js';

test.use(desktop);

/** What `.paint` of the card sets, as the browser serializes it. */
const PAINTED: Record<string, string> = {
  'background-attachment': 'fixed',
  'border-image-source': 'linear-gradient(rgb(255, 0, 0), rgb(0, 0, 255))',
  'border-image-slice': '30% fill',
  'border-image-width': '1 2px 3% auto',
  'border-image-outset': '1 2px',
  'border-image-repeat': 'round space',
  'mask-image':
    'url("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), linear-gradient(rgb(0, 0, 0), rgb(0, 0, 0))',
  '-webkit-mask-position-x': 'calc(100% - 5px), 10px',
  '-webkit-mask-position-y': 'calc(100% - 3px), 20%',
  'mask-size': 'cover, 100px auto',
  'mask-repeat': 'no-repeat, repeat-x',
  'mask-clip': 'content-box, padding-box',
  'mask-origin': 'padding-box, content-box',
  'mask-composite': 'exclude, intersect',
  'mask-mode': 'alpha, luminance',
  'object-position': 'calc(100% - 5px) 3px',
  'image-rendering': 'pixelated',
  'paint-order': 'stroke markers',
  'transform-box': 'fill-box',
};

/** The initial value of each. */
const INITIAL: Record<string, string> = {
  'background-attachment': 'scroll',
  'border-image-source': 'none',
  'border-image-slice': '100%',
  'border-image-width': '1',
  'border-image-outset': '0',
  'border-image-repeat': 'stretch',
  'mask-image': 'none',
  '-webkit-mask-position-x': '0%',
  '-webkit-mask-position-y': '0%',
  'mask-size': 'auto',
  'mask-repeat': 'repeat',
  'mask-clip': 'border-box',
  'mask-origin': 'border-box',
  'mask-composite': 'add',
  'mask-mode': 'match-source',
  'object-position': '50% 50%',
  'image-rendering': 'auto',
  'paint-order': 'normal',
  'transform-box': 'view-box',
};

test('the properties that only paint reach the browser, and are inherited where they are', async ({ card }) => {
  await card.show('web-core-wasm-paint');
  const names = Object.keys(PAINTED);
  const values = await card.styles('#target', names);
  expect(Object.fromEntries(names.map((name, at) => [
    name,
    // Some versions of Chrome leave the second `auto` of a size out.
    name === 'mask-size'
      ? values[at]!.replace(/(?<=^|, )[\d.]+px(?=,|$)/g, '$& auto')
      : values[at],
  ]))).toEqual(PAINTED);
  expect(
    await card.styles('#child', [
      'image-rendering',
      'paint-order',
      'mask-image',
    ]),
  ).toEqual(['pixelated', 'stroke markers', 'none']);

  // A tap takes the class away.
  await card.element('#child').click();
  await expect.poll(async () => {
    const values = await card.styles('#target', names);
    return Object.fromEntries(names.map((name, at) => [name, values[at]]));
  }).toEqual(INITIAL);
});

test('a gradient as the colour of a text is its background, clipped to transparent characters', async ({ card }) => {
  await card.show('basic-element-text-color');
  await expect(card.element('[part="page"]')).toContainText('hello lynx');
  expect(await card.textStyles('color')).toEqual(['rgba(0, 0, 0, 0)']);
  expect(await card.textStyles('background-clip')).toEqual(['text']);
  expect(await card.textStyles('background-image'))
    .toEqual(['linear-gradient(rgb(0, 128, 0), rgb(255, 255, 0))']);
});

test('a text has the weight of the card, which the browser draws without a stroke', async ({ card }) => {
  await card.show('web-core-wasm-text-weight');
  expect(await card.textStyles('font-weight', '#weights'))
    .toEqual(['500', '600', '700', '900']);
  expect(await card.textStyles('font-weight', '#nested'))
    .toEqual(['700', '700']);
  expect(await card.textStyles('-webkit-text-stroke-width', '#nested'))
    .toEqual(['0px', '0px']);
});

test('the texts of a card are in the font of its `@font-face` rule once it is loaded', async ({ page, card }) => {
  const asked: string[] = [];
  page.on('request', (request) => {
    // Not the one in `/resources/`, which the page has under another name.
    if (/\/dist\/.*PressStart2P-Regular[^/]*\.ttf$/.test(request.url())) {
      asked.push(request.url());
    }
  });
  await card.show('basic-element-text-extra-font-family');
  // Each character is 1 em wide.
  await expect.poll(() =>
    card.view.evaluate(({ shadowRoot }) =>
      [...shadowRoot!.querySelectorAll<HTMLElement>('[l-run], [l-loose]')]
        .filter((run) => run.textContent !== '')
        .map((run) => {
          const range = document.createRange();
          range.selectNodeContents(run);
          return [
            run.textContent,
            run.style.fontFamily,
            range.getBoundingClientRect().width,
          ];
        })
    )
  ).toEqual([
    ['EXTRA FONT 0123', '"Press Start 2P E2E"', 15 * 18],
    ['SHADOW ROOT HOST', '"Press Start 2P E2E"', 16 * 14],
  ]);
  // By the engine's Worker, and by the page unless its cache has the file.
  expect(asked.length).toBeGreaterThanOrEqual(1);
  expect(asked.length).toBeLessThanOrEqual(2);
});

test('a picture is fetched from the URL resolveResource answers', async ({ page, card }) => {
  await page.route('**/resolved/*', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>',
    }));
  await openRuntimePage(page);
  await page.evaluate(([url, style]) => {
    const view = document.createElement(lynxViewTag) as LynxViewElement;
    view.id = 'view';
    view.style.cssText = style!;
    view.url = url!;
    Object.assign(view, {
      resolveResource: (src: string) => `/resolved/${src.split('/').pop()}`,
    });
    document.body.append(view);
  }, [urlOf('basic-element-image-src'), STYLE]);
  await drawn(card.view);
  await expect(card.element('#target')).toHaveJSProperty('naturalWidth', 9);
  expect(
    await card.element('#target').evaluate((image: HTMLImageElement) =>
      new URL(image.src).pathname
    ),
  ).toMatch(/^\/resolved\/lynx-logo\.[^/]*jpeg$/);
});

test('an auto-size picture keeps its ratio where its row or its column sizes it', async ({ card }) => {
  await card.show('basic-element-image-auto-size');
  // 128 px by 128 px of its own, in a row 400 px tall and a column 40 px wide.
  await expect.poll(() =>
    card.view.locator('img').evaluateAll((images) =>
      (images as HTMLElement[]).slice(0, 2)
        .map(({ offsetWidth, offsetHeight }) => [offsetWidth, offsetHeight])
    )
  ).toEqual([[400, 400], [40, 40]]);
});

test.describe('the control of a text field', () => {
  for (
    const [casename, field] of [
      ['basic-element-x-input-placeholder-pseudo-element', '.target'],
      ['basic-element-x-textarea-getValue', '.input'],
    ] as const
  ) {
    test(`lies over the whole field in ${casename}`, async ({ card }) => {
      await card.show(casename);
      const size = (element: HTMLElement | SVGElement) => {
        const { offsetWidth, offsetHeight } = element as HTMLElement;
        return [offsetWidth, offsetHeight];
      };
      const host = card.element(field);
      expect(await host.evaluate(size)).toEqual([300, 40]);
      expect(await host.locator('input, textarea').evaluate(size))
        .toEqual([300, 40]);
    });
  }

  test('has the ::placeholder rule of the card', async ({ card }) => {
    await card.show('basic-element-x-input-placeholder-pseudo-element');
    expect(
      await card.element('.target input').evaluate((control) => {
        const { color, fontSize, fontWeight } = getComputedStyle(
          control,
          '::placeholder',
        );
        return [color, fontSize, fontWeight];
      }),
    ).toEqual(['rgb(255, 0, 0)', '20px', '700']);
  });

  test('has the value of a textarea', async ({ card }) => {
    await card.show('basic-element-x-textarea-getValue');
    await expect(card.element('.input textarea')).toHaveValue('hello');
  });

  test('is focused by the time a press on the border of the field is released', async ({ page, card }) => {
    await card.show('basic-element-x-input-bindinput');
    const control = card.element('input');
    await expect(control).toHaveValue('bindinput');
    await card.view.evaluate(({ shadowRoot }) => {
      document.addEventListener('mouseup', () => {
        document.title = String(shadowRoot!.activeElement?.localName);
      }, { once: true });
    });
    const { x, y } = (await control.boundingBox())!;
    await page.mouse.click(x + 0.5, y + 0.5);
    await expect(page).toHaveTitle('input');
    // The caret is before the first character, where the press was.
    await page.keyboard.insertText('x');
    await expect(control).toHaveValue('xbindinput');
  });
});
