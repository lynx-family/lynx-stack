// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import {
  test,
  expect,
  swipe,
  dragAndHold,
  isWebCoreWasm,
  viewTag,
  waitForFirstContent,
} from '../fixtures.js';
import type { Locator, Page, Worker } from '@playwright/test';
import type { LynxViewElement } from '@lynx-js/web-core/client';
import { expectedImage } from '../accepted-differences.js';
import { ENGINE_WORKER } from './web-core-wasm/support/client-files.js';
import { timedSwipe } from './web-core-wasm/support/input.js';
const isSSR = !!process.env['ENABLE_SSR'];

const wait = async (ms: number) => {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

const diffScreenShot = async (
  page: Page,
  caseName: string,
  subcaseName: string,
  label: string = 'index',
  screenshotOptions?: Parameters<
    ReturnType<typeof expect<Page>>['toHaveScreenshot']
  >[0],
) => {
  const image = [
    `${caseName}`,
    `${subcaseName}`,
    `${label}.png`,
  ];
  await expect(page).toHaveScreenshot(expectedImage(image, test.info()), {
    maxDiffPixelRatio: 0,
    fullPage: true,
    animations: 'allow',
    ...screenshotOptions,
  });
};

const scrollSwiperToCurrent = async (page: Page, testId: string) => {
  // web-core-wasm: no component of web-elements to ask; the swiper has to
  // show its current item without it.
  if (isWebCoreWasm(test.info())) return;
  await page.getByTestId(testId).evaluate((element) => {
    const current = Number(element.getAttribute('current'));
    if (!Number.isFinite(current)) {
      return;
    }
    (
      element as HTMLElement & {
        scrollTo(options: { index: number; smooth: boolean }): void;
      }
    ).scrollTo({ index: current, smooth: false });
  });
};

// web-core-wasm draws a card in plain elements, so no web-elements name, shadow
// tree or attribute of a component is there to find. A box the browser scrolls
// has the element of its extent as its first child, and a list's cells are the
// other children of the list.
const scroller = (page: Page, upstream: string) =>
  isWebCoreWasm(test.info())
    ? page.locator(':has(> [l-extent])').first()
    : page.locator(upstream);

const listCells = (page: Page) =>
  isWebCoreWasm(test.info())
    ? page.locator(':has(> [l-extent]) > :not([l-extent])')
    : page.locator('list-item');

const control = (page: Page, name: 'input' | 'textarea') =>
  page.locator(viewTag()).first().locator(name).first();

// The element that draws a text: in web-core-wasm the run in it, if it has one.
const textRun = (page: Page, selector: string) =>
  page.locator(`${selector} [l-run], ${selector}:not(:has([l-run]))`);

// web-core-wasm: the engine's Worker, one for the page, which starts with the
// client entry and stays when the views are gone.
const isEngineWorker = (worker: Worker) => ENGINE_WORKER.test(worker.url());

// web-core-wasm: the attributes of a card's elements are the engine's, so one is
// set through the Element PAPI of the card's main-thread script. That is in the
// engine's Worker, whose global object has nothing of a card. So a test calls
// this before it opens the card: the Worker's file is served with a module ahead
// of it that keeps the object standing for each card's global.
const keepCardScopes = async (page: Page) => {
  if (!isWebCoreWasm(test.info())) return;
  // The program defines `globalThis` on that object as it makes it.
  const keep = `
    const { defineProperty } = Object;
    self.cardScopes = [];
    Object.defineProperty = (target, name, descriptor) => {
      if (name === 'globalThis' && descriptor.value === target) {
        self.cardScopes.push(target);
      }
      return defineProperty(target, name, descriptor);
    };`;
  await page.route(ENGINE_WORKER, (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `import ${
        JSON.stringify(`data:text/javascript,${encodeURIComponent(keep)}`)
      }; import ${JSON.stringify(`${route.request().url()}?program`)};`,
    }));
};

const setCardAttribute = async (
  page: Page,
  selector: string,
  name: string,
  value: string,
) => {
  if (!isWebCoreWasm(test.info())) {
    return page.evaluate(([selector, name, value]) => {
      document.querySelector(lynxViewTag)!.shadowRoot!.querySelector(selector)
        ?.setAttribute(name, value);
    }, [selector, name, value] as const);
  }
  const engine = page.workers().find(isEngineWorker);
  if (engine === undefined) throw new Error('the page has no engine Worker');
  await engine.evaluate(([selector, name, value]) => {
    const [papi] = (globalThis as any).cardScopes;
    const element = papi.__QuerySelector(
      papi.__GetPageElement(),
      selector,
      {},
    );
    papi.__SetAttribute(element, name, value);
    papi.__FlushElementTree();
  }, [selector, name, value] as const);
};

const backgroundColorOf = (locator: Locator) =>
  locator.evaluate((element) => getComputedStyle(element).backgroundColor);

const GREEN = 'rgb(0, 128, 0)';
const PINK = 'rgb(255, 192, 203)';
const ORANGE = 'rgb(255, 165, 0)';
const WHEAT = 'rgb(245, 222, 179)';

const expectHasText = async (page: Page, text: string | RegExp) => {
  await expect(page.getByText(text)).toHaveCount(1);
};

const expectNoText = async (page: Page, text: string) => {
  await expect(page.getByText(text)).toHaveCount(0);
};

// What a card's layout is asserted by. Boxes are relative to the lynx-view and
// compared within 1 CSS px, since web-core-wasm rounds layout to device pixels.
type Box = { x: number; y: number; width: number; height: number };

const boxInView = (page: Page, selector: string) =>
  page.locator(selector).evaluate(
    (element, tag) => {
      const view = document.querySelector(tag)!.getBoundingClientRect();
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x: x - view.x, y: y - view.y, width, height };
    },
    viewTag(),
    { timeout: 1000 },
  ).catch(() => null);

/** The width of the page's first lynx-view, which `shell-project/index.css` sets. */
const viewWidth = (page: Page) => Math.min(page.viewportSize()!.width, 500);

const expectBoxes = async (
  page: Page,
  expected: Record<string, Partial<Box>>,
) => {
  await expect.poll(async () => {
    const differences: string[] = [];
    for (const [selector, box] of Object.entries(expected)) {
      const actual = await boxInView(page, selector);
      if (!actual) {
        differences.push(`${selector}: no box`);
        continue;
      }
      for (const key of ['x', 'y', 'width', 'height'] as const) {
        const value = box[key];
        if (value !== undefined && Math.abs(actual[key] - value) > 1) {
          differences.push(
            `${selector} ${key}: ${actual[key]}, expected ${value}`,
          );
        }
      }
    }
    return differences;
  }).toEqual([]);
};

/**
 * The last event a `basic-element-scroll-view-event-*` card heard. Called
 * before the card is opened.
 *
 * It is the text of the card's `#result`, which has `display: none`.
 * web-core-wasm, default pending a ruling: it has no browser element for a node
 * without a box, so there the event is read from the `console.log` the card's
 * handler makes of the same object.
 */
const cardEvents = (page: Page) => {
  if (!isWebCoreWasm(test.info())) {
    return async () =>
      JSON.parse((await page.locator('#result').textContent())!);
  }
  const logged: Promise<any>[] = [];
  page.on('console', (message) => {
    const argument = message.args()[0];
    if (argument !== undefined) {
      // A test may end while one is still on its way.
      logged.push(argument.jsonValue().catch(() => undefined));
    }
  });
  return async () => {
    const events = (await Promise.all(logged)).filter(value => value?.detail);
    expect(events).not.toHaveLength(0);
    return events.at(-1);
  };
};

/** Scrolls the element of the card a selector names, on web-core by its component's own `scrollTo`. */
const scrollToOffset = (page: Page, selector: string, offset: number) =>
  page.evaluate(([selector, offset, isWebCoreWasm]) => {
    document.querySelector(lynxViewTag)!.shadowRoot!.querySelector(selector)!
      .scrollTo(
        // @ts-expect-error
        isWebCoreWasm ? { left: offset, top: offset } : { offset },
      );
  }, [selector, offset, isWebCoreWasm(test.info())] as const);

const scrollListTo = (page: Page, top: number) =>
  scroller(page, 'x-list #content').evaluate((element, top) => {
    element.scrollTo(0, top);
  }, top);

// Cards whose tests fail on web-core-wasm because of what it does not support, by
// the owner's rulings. They run on web-core only.
const UNSUPPORTED: readonly (readonly [card: RegExp, reason: string])[] = [
  [
    /^(basic-lazy-component|config)-css-selector-false-(exchange-class|inline-remove-css-remove-inline|remove-all|remove-css-and-reuse-css|remove-inline-style-and-reuse-css)$|^basic-lazy-component-css-selector-false-(inline-css-change-same-time|multi-level-selector)$|^config-mixed-01$/,
    'web-core-wasm does not support enableCSSSelector: false (owner, 2026-10-13)',
  ],
  [
    /^api-inject-style-rules$/,
    'web-core-wasm does not apply injectStyleRules (owner, 2026-12-28)',
  ],
  [/^basic-ppx-unit$/, 'web-core-wasm has no ppx unit (owner, 2026-10-20)'],
  [
    /^basic-element-text-set-native-props-(text-do-not-change-inline-text|with-setData|with-maxlength)$/,
    'in web-core-wasm setNativeProps({ text }) replaces all contents of a text, where web-core sets its first raw text (owner, 2026-10-21)',
  ],
];

const goto = async (
  page: Page,
  testname: string,
  testname2?: string,
  hasDir?: boolean,
  // web-core-wasm: false for a test that holds back the first content.
  hasFirstContent = true,
) => {
  if (isWebCoreWasm(test.info())) {
    const unsupported = UNSUPPORTED.find(([card]) => card.test(testname));
    test.skip(unsupported !== undefined, unsupported?.[1]);
  }
  let url = isSSR ? `/ssr?casename=${testname}` : `/?casename=${testname}`;
  if (hasDir) {
    url += '&hasdir=true';
  }
  if (testname2) {
    url += `&casename2=${testname2}`;
  }
  await page.goto(url, {
    waitUntil: 'load',
  });
  if (hasFirstContent) await waitForFirstContent(page);
  await page.evaluate(() => document.fonts.ready);
  if (isSSR) await wait(300);
};

test.describe('reactlynx3 tests', () => {
  test.describe('CSS inheritance', () => {
    // web-core-wasm also has boxes and screenshots of its own. A size that follows
    // from a system font of the card is left out, as the fonts are the machine's.
    const boxes: Record<string, Partial<Box>> = {
      '#solid-parent': { x: 0, y: 0, width: 393, height: 96 },
      '#solid-text': { x: 0, y: 0, width: 393, height: 32 },
      '#wrapped-text': { x: 0, y: 32, width: 393, height: 32 },
      '#nested-parent': { x: 0, y: 64, width: 393, height: 32 },
      '#gradient-text': { x: 0, y: 96, width: 393, height: 24 },
      '#wrapped-gradient': { x: 0, y: 120, width: 393, height: 24 },
      '#override-text': { x: 0, y: 144, width: 393 },
      '#own-gradient': { x: 0, width: 393, height: 32 },
      '#update': { x: 0, width: 393, height: 24 },
    };
    for (const setting of ['true', 'false', 'default']) {
      test(`config-css-inheritance-${setting}`, async ({ page }, { title }) => {
        await goto(page, title);
        const enabled = setting === 'true';
        const own = async (label: string) => {
          if (!isWebCoreWasm(test.info())) return;
          await expectBoxes(page, boxes);
          await diffScreenShot(page, title, label);
        };
        const expectFont = async (selector: string, font: string) => {
          await expect(textRun(page, selector)).toHaveCSS('font-family', font);
        };
        const hostFont = await page.locator(viewTag()).evaluate(
          host => getComputedStyle(host).fontFamily,
        );
        for (const id of ['solid-text', 'wrapped-text', 'nested-text']) {
          const nested = id === 'nested-text';
          const parentFont = nested ? 'fantasy' : 'monospace';
          // On web-core-wasm a text in a text inherits its font either way.
          const inherits = enabled || (nested && isWebCoreWasm(test.info()));
          await expectFont(`#${id}`, inherits ? parentFont : hostFont);
          await expect(textRun(page, `#${id}`)).toHaveCSS(
            'color',
            enabled ? 'rgb(255, 0, 0)' : 'rgb(0, 0, 0)',
          );
        }
        await expectFont('#gradient-text', hostFont);
        await expectFont('#override-text', 'cursive');
        for (const id of ['#gradient-text', '#wrapped-gradient']) {
          const gradient = textRun(page, id);
          await expect(gradient).toHaveCSS(
            'background-image',
            enabled
              ? 'linear-gradient(rgb(255, 0, 0), rgb(0, 0, 255))'
              : 'none',
          );
          await expect(gradient).toHaveCSS(
            'color',
            enabled ? 'rgba(0, 0, 0, 0)' : 'rgb(0, 0, 0)',
          );
          if (enabled) {
            await expect(gradient).toHaveCSS('background-clip', 'text');
          }
        }
        const solid = textRun(page, '#solid-text');
        if (enabled) {
          await expect(textRun(page, '#wrapped-text')).toHaveCSS(
            'text-decoration-line',
            'underline',
          );
          for (
            const [property, value] of Object.entries({
              'font-size': '24px',
              'font-style': /^(italic|oblique 14deg)$/,
              'font-weight': '700',
              'letter-spacing': '2px',
              'line-height': '32px',
              'text-align': 'right',
              'text-decoration-line': 'underline',
              'text-shadow': 'rgb(0, 0, 255) 1px 2px 3px',
            })
          ) {
            await expect(solid).toHaveCSS(property, value);
          }
          // web-core-wasm orders the characters of a line in its engine and leaves
          // the browser no direction to apply.
          if (!isWebCoreWasm(test.info())) {
            await expect(solid).toHaveCSS('direction', 'rtl');
          }
        }
        for (
          const [property, value] of Object.entries({
            color: GREEN,
            'background-image': 'none',
            'background-clip': 'border-box',
            'font-size': '18px',
            'text-decoration-line': 'none',
          })
        ) {
          await expect(textRun(page, '#override-text')).toHaveCSS(
            property,
            value,
          );
        }
        await expect(textRun(page, '#own-gradient')).toHaveCSS(
          'background-image',
          'linear-gradient(rgb(255, 0, 0), rgb(0, 0, 255))',
        );
        await own('initial');
        await page.locator('#update').click();
        if (enabled) {
          await expect(solid).toHaveCSS('font-size', '30px');
          await expect(solid).toHaveCSS('color', 'rgba(0, 0, 0, 0)');
          await expect(solid).toHaveCSS(
            'background-image',
            'linear-gradient(rgb(0, 128, 0), rgb(0, 0, 255))',
          );
          await expect(solid).toHaveCSS('background-clip', 'text');
        } else {
          await expect(solid).toHaveCSS('color', 'rgb(0, 0, 0)');
          await expect(solid).toHaveCSS('background-image', 'none');
        }
        await own('updated');
      });
    }
  });
  test.describe('basic', () => {
    test('basic-pink-rect', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const target = await page.locator('#target');
      await expect(target).toHaveCSS('height', '100px');
      await expect(target).toHaveCSS('width', '100px');
      await expect(target).toHaveCSS('background-color', 'rgb(255, 192, 203)');
    });

    test('basic-reload', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const target = page.locator('#target');
      await target.click();
      await wait(100);
      await expect(await backgroundColorOf(target)).toBe(GREEN);
      await page.evaluate(() => {
        (document.querySelector(lynxViewTag) as LynxViewElement).reload();
      });
      await wait(100);
      await expect(await backgroundColorOf(target)).toBe(PINK);
    });
    test('basic-reload-page-only-one', async ({ page }) => {
      await goto(page, 'basic-reload');
      await wait(100);
      await page.evaluate(() => {
        (document.querySelector(lynxViewTag) as LynxViewElement).reload();
      });
      await wait(100);
      expect(await page.locator('#target').count()).toBe(1);
    });
    test('basic-bindtap', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const target = page.locator('#target');
      await target.click();
      await wait(100);
      await expect(await backgroundColorOf(target)).toBe(GREEN);
      await target.click();
      await wait(100);
      await expect(await backgroundColorOf(target)).toBe(PINK);
    });
    test('basic-global-bind', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const target = page.locator('#target');
      const observer = page.locator('#observer');

      await target.click();
      await wait(100);
      await expect(await backgroundColorOf(observer)).toBe(GREEN);
      await target.click();
      await wait(100);
      await expect(await backgroundColorOf(observer)).toBe(PINK);
    });
    test('basic-global-bindkeydown', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const observer = page.locator('#observer');
      await page.keyboard.press('a');
      await wait(100);
      await expect(await backgroundColorOf(observer)).toBe(GREEN);
    });
    test('basic-global-bindkeyup', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const observer = page.locator('#observer');
      await page.keyboard.down('a');
      await wait(100);
      // keyup hasn't fired yet — observer should still be pink.
      await expect(await backgroundColorOf(observer)).toBe(PINK);
      await page.keyboard.up('a');
      await wait(100);
      await expect(await backgroundColorOf(observer)).toBe(GREEN);
    });
    test('basic-global-bindkeydown-key', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const observer = page.locator('#observer');
      await page.keyboard.press('Enter');
      await wait(100);
      await expect(await observer.getAttribute('data-key')).toBe('Enter');
    });
    test('basic-global-bindkeydown-code', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const observer = page.locator('#observer');
      await page.keyboard.press('a');
      await wait(100);
      await expect(await observer.getAttribute('data-code')).toBe('KeyA');
    });
    test('basic-global-bindkeydown-shift', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const observer = page.locator('#observer');
      await page.keyboard.press('Shift+a');
      await wait(100);
      await expect(await backgroundColorOf(observer)).toBe(GREEN);
    });
    test('basic-bindkeydown-out-of-view-noop', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const observer = page.locator('#observer');
      await page.keyboard.press('a');
      await wait(100);
      // Non-global `bindKeydown` must NOT fire for an out-of-view keypress.
      await expect(await backgroundColorOf(observer)).toBe(PINK);
    });
    test('basic-bindtap-detail', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const target = page.locator('#target');
      await target.click();
      await wait(100);
      await expect(await backgroundColorOf(target)).toBe(GREEN);
      await target.click();
      await wait(100);
      await expect(await backgroundColorOf(target)).toBe(PINK);
    });
    test('basic-element-x-webview-bindmessage', async ({ page }, { title }) => {
      test.skip(isSSR, 'x-webview iframe messaging runs on the client');
      await goto(page, title);
      await expect(page.locator('#webview-message')).toHaveText(
        'hello from iframe',
      );
    });
    test('basic-event-target-id', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const target = page.locator('#target');
      await target.click();
      await wait(100);
      await expect(await backgroundColorOf(target)).toBe(GREEN);
      await target.click();
      await wait(100);
      await expect(await backgroundColorOf(target)).toBe(PINK);
    });
    test('basic-class-selector', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const computedStyle = await page.locator('#target').evaluate((dom) => {
        const style = getComputedStyle(dom);
        const height = style.height;
        const width = style.width;
        const backgroundColor = style.backgroundColor;
        return {
          height,
          width,
          backgroundColor,
        };
      });
      expect(computedStyle.height).toBe('100px');
      expect(computedStyle.width).toBe('100px');
      expect(computedStyle.backgroundColor).toBe('rgb(255, 192, 203)');
    });
    test('basic-setstate-in-constructor', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(200);
      const target = page.locator('#target');
      await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
    });
    test('basic-setsate-with-cb', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(400);
      await expectHasText(page, 'awesome');
      await expectNoText(page, 'success');
    });
    test('basic-globalProps', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      expect(await backgroundColorOf(page.locator('#target'))).toBe(PINK);
    });
    test('basic-dataprocessor', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      expect(await backgroundColorOf(page.locator('#target'))).toBe(GREEN);
    });
    test('basic-globalProps-reload', async ({ page }, {}) => {
      await goto(page, 'basic-globalProps');
      await wait(100);
      expect(await backgroundColorOf(page.locator('#target'))).toBe(PINK);
      await page.evaluate(() => {
        (document.querySelector(lynxViewTag) as LynxViewElement)
          ?.updateGlobalProps({
            backgroundColor: 'green',
          });
      });
      await wait(500);
      await page.evaluate(() => {
        (document.querySelector(lynxViewTag) as LynxViewElement)?.reload();
      });
      await wait(500);
      expect(await backgroundColorOf(page.locator('#target'))).toBe(GREEN);
    });
    test('basic-event-dataset', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      await page.locator('#target').click();
      await expect(
        page.locator('#val-a'),
        'currentTarget.dataset.camelCase works',
      ).toHaveCSS('background-color', GREEN);
      await expect(
        page.locator('#obj-a'),
        'currentTarget.dataset.object.member works',
      ).toHaveCSS('background-color', GREEN);
    });
    test('basic-event-bubble-dataset', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      await page.locator('#target').click();
      await expect(page.locator('#val-a'), 'target.dataset.camelCase works')
        .toHaveCSS('background-color', GREEN);
      await expect(page.locator('#obj-a'), 'target.dataset.object.member works')
        .toHaveCSS('background-color', GREEN);
    });
    test('basic-list-rendering', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      await expect(page.locator('#pink')).toHaveCSS('background-color', PINK);
      await expect(page.locator('#orange')).toHaveCSS(
        'background-color',
        ORANGE,
      );
      await expect(page.locator('#wheat')).toHaveCSS('background-color', WHEAT);
    });
    test('api-createLynxView-browserConfig', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const width = page.locator('#width');
      const height = page.locator('#height');
      await expect(width).toHaveText('1234');
      await expect(height).toHaveText('5678');
    });

    test('api-frame-element-map', async ({ page }, { title }) => {
      await goto(page, title);
      await expect(page.locator('#target')).toHaveJSProperty(
        'tagName',
        viewTag().toUpperCase(),
      );
    });

    test('api-frame-src', async ({ page }, { title }) => {
      await goto(page, title);
      await expect(page.locator('#frame-ready')).toHaveText('frame:ready');
    });

    test('api-frame-shadow-css', async ({ page }) => {
      test.skip(isSSR, 'Nested frame source loading runs on the client');
      await goto(page, 'api-frame-src');
      await expect(page.locator('#frame-ready')).toHaveText('frame:ready');
      // The frame is laid out as a view is in a page: it has the card's size, and
      // its own page starts at its corner with its width.
      await expectBoxes(page, {
        '#target': { x: 0, y: 0, width: 300, height: 120 },
        '#target [part="page"] > *': { x: 0, y: 0, width: 300 },
      });
    });

    test('api-frame-data', async ({ page }, { title }) => {
      await goto(page, title);
      await expect(page.locator('#frame-data')).toHaveText('data:from-data');
    });

    test('api-frame-data-update', async ({ page }, { title }) => {
      await goto(page, title);
      await expect(page.locator('#frame-data')).toHaveText('data:before');
      await page.locator('#update-frame-data').click();
      await expect(page.locator('#frame-data')).toHaveText('data:after');
    });

    test('api-frame-global-props', async ({ page }, { title }) => {
      await goto(page, title);
      await expect(page.locator('#frame-global-props')).toHaveText(
        'global:from-global-props',
      );
    });

    test('api-frame-bindload', async ({ page }, { title }) => {
      await goto(page, title);
      await expect(page.locator('#frame-load-status')).toHaveText('0');
      await expect(page.locator('#frame-load-message')).toHaveText('success');
      await expect(page.locator('#frame-load-url')).toContainText(
        '/dist/api-frame-inner.web.bundle',
      );
    });

    test('api-frame-auto-height', async ({ page }, { title }) => {
      await goto(page, title);
      const target = page.locator('#target');
      await expect(target).toHaveAttribute(
        'auto-height',
        'true',
      );
      await expect(target).not.toHaveAttribute(
        'height',
        'auto',
      );
      // The frame is as tall as its content. Each try reads both boxes, since a
      // font that loads late changes the height.
      await expect(async () => {
        const frame = (await boxInView(page, '#target'))!;
        const content = (await boxInView(page, '#target [part="page"] > *'))!;
        expect(content.height).toBeGreaterThan(0);
        expect(frame.height).toBeCloseTo(content.height, 0);
      }).toPass({ timeout: 5000 });
    });

    test('api-frame-auto-width', async ({ page }, { title }) => {
      await goto(page, title);
      await expect(page.locator('#target')).toHaveAttribute(
        'auto-width',
        'true',
      );
      await expect(page.locator('#target')).not.toHaveAttribute(
        'width',
        'auto',
      );
    });

    test('basic-bindtap-simultaneous', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const target = page.locator('#target');
      await target.click();
      await wait(100);
      await expect(await backgroundColorOf(target)).toBe(GREEN); // BTS check
      await expect(await target.getAttribute('data-mts-clicked')).toBe('true'); // MTS check
      await expect(page.locator('#bts-status')).toHaveText('BTS Clicked');
    });

    test('basic-main-query-selector', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const scrollView = scroller(page, 'scroll-view');
      const scrollTopBefore = await scrollView.evaluate((node) =>
        node.scrollTop
      );
      expect(scrollTopBefore).toBe(0);
      await page.locator('#tap-me').click();
      await wait(3000);
      const scrollTopAfter = await scrollView.evaluate((node) =>
        node.scrollTop
      );
      expect(scrollTopAfter).toBeGreaterThan(100);
    });

    test('basic-lynx-reload', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const target = page.locator('#target');
      await target.click();
      await wait(100);
      await expect(await backgroundColorOf(target)).toBe(GREEN);
      await page.locator('#reload').click();
      await wait(100);
      await expect(await backgroundColorOf(target)).toBe(PINK);
    });

    test(
      'basic-wrapper-element-do-not-impact-layout',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await expectBoxes(page, {
          '#parent': { x: 0, y: 0, width: 180, height: 100 },
          '#pink': { x: 0, y: 0, width: 60, height: 100 },
          '#orange': { x: 60, y: 0, width: 60, height: 100 },
          '#wheat': { x: 120, y: 0, width: 60, height: 100 },
        });
      },
    );
    test('basic-style-combinator', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const target = page.locator('#target');
      await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
    });
    test('basic-style-remove', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const target = page.locator('#target');
      await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
      await target.click();
      await expect(target).toHaveCSS('background-color', 'rgb(255, 192, 203)'); // pink
      await target.click();
      await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
    });
    test('basic-style-remove-one-property', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const target = page.locator('#target');
      await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
      await target.click();
      await expect(target).toHaveCSS('background-color', 'rgb(255, 192, 203)'); // pink
      await target.click();
      await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
    });
    test('basic-style-root-selector', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const target = page.locator('#target');
      await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
    });
    test('basic-page-container-layout', async ({ page }, { title }) => {
      await goto(page, title);
      await expectBoxes(page, {
        '#first': { x: 0, y: 0, width: 32, height: 16 },
        '#second': { x: 0, y: 16, width: 32, height: 16 },
      });
      await page.locator('#first').click();
      // A reversed linear row, whose two items share the width by weight.
      const half = viewWidth(page) / 2;
      await expectBoxes(page, {
        '#first': { x: half, y: 0, width: half, height: 16 },
        '#second': { x: 0, y: 0, width: half, height: 16 },
      });
    });
    test('basic-useeffect-hydrate', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      await expect(page.locator('#red')).toHaveCSS(
        'background-color',
        'rgb(255, 0, 0)',
      ); // red
      await expect(page.locator('#green')).toHaveCSS(
        'background-color',
        'rgb(0, 128, 0)',
      ); // green
      await expect(page.locator('#blue')).toHaveCSS(
        'background-color',
        'rgb(0, 0, 255)',
      ); // blue
      await expect(page.locator('#yellow')).toHaveCSS(
        'background-color',
        'rgb(255, 255, 0)',
      ); // yellow
    });
    test('basic-replaceelement', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      await expect(page.locator('#red')).toHaveCSS(
        'background-color',
        'rgb(255, 0, 0)',
      ); // red
      await expect(page.locator('#green')).toHaveCSS(
        'background-color',
        'rgb(0, 128, 0)',
      ); // green
      await expect(page.locator('#blue')).toHaveCSS(
        'background-color',
        'rgb(0, 0, 255)',
      ); // blue
      await expect(page.locator('#yellow')).toHaveCSS(
        'background-color',
        'rgb(255, 255, 0)',
      ); // yellow
    });
    test('basic-rpx-unit', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      if (isWebCoreWasm(test.info())) {
        // Owner's ruling 2026-12-22 (the engine resolves rpx, assert the
        // sizes): 20rpx of a 393 px view, with no `--rpx-unit`.
        await expectBoxes(page, {
          '#target': {
            x: 0,
            y: 0,
            width: 393 * 20 / 750,
            height: 393 * 20 / 750,
          },
        });
        return;
      }
      const lynxView = await page.locator(viewTag());
      await lynxView.evaluate((node) => {
        node.style.width = '50px';
        node.style.setProperty('--rpx-unit', '1cqw');
      });
      const target = await page.locator('#target');
      await expect(target).toHaveCSS('height', '10px'); // 20cqw, 50 / 100 * 20 = 10px
      await expect(target).toHaveCSS('width', '10px');
    });

    test('basic-rpx-unit-js-value', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      if (isWebCoreWasm(test.info())) {
        // Owner's ruling 2026-12-22 (the engine resolves rpx, assert the
        // sizes): 20rpx of a 393 px view, with no `--rpx-unit`.
        await expectBoxes(page, {
          '#target': {
            x: 0,
            y: 0,
            width: 393 * 20 / 750,
            height: 393 * 20 / 750,
          },
        });
        return;
      }
      const lynxView = await page.locator(viewTag());
      await lynxView.evaluate((node) => {
        node.style.width = '50px';
        node.style.setProperty('--rpx-unit', '1cqw');
      });
      const target = await page.locator('#target');
      await expect(target).toHaveCSS('height', '10px'); // 20cqw, 50 / 100 * 20 = 10px
      await expect(target).toHaveCSS('width', '10px');
    });

    test('basic-ppx-unit', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const lynxView = await page.locator(viewTag());
      await lynxView.evaluate((node) => {
        node.style.width = '50px';
      });
      const target = await page.locator('#target');
      await expect(target).toHaveCSS('height', '10px'); // 20cqw, 50 / 100 * 20 = 10px
      await expect(target).toHaveCSS('width', '10px');
    });

    test('basic-vw-vh-unit', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      if (isWebCoreWasm(test.info())) {
        // Owner's ruling 2026-12-22 (assert the sizes): 50vw and 50vh of the
        // 393 x 727 viewport without `transformVW` and `transformVH`, then 50%
        // of a 500 px view with them. It has no `--vw-unit` and `--vh-unit`.
        const lynxView = await page.locator(viewTag());
        await expectBoxes(page, {
          '#target': { x: 0, y: 0, width: 196.5, height: 363.5 },
        });

        // now make sure the cqw/cqh work
        await lynxView.evaluate((node: any) => {
          node.transformVW = true;
          node.transformVH = true;
          node.style.height = '500px';
          node.style.width = '500px';
          node.style.minHeight = '500px';
          node.style.minWidth = '500px';
          node.reload();
        });
        await wait(500); // Wait for the reload to rebuild the CSS properly

        await expectBoxes(page, {
          '#target': { x: 0, y: 0, width: 250, height: 250 },
        });
        return;
      }
      const lynxView = await page.locator(viewTag());
      await lynxView.evaluate((node: any) => {
        node.style.setProperty('--vh-unit', '10px');
        node.style.setProperty('--vw-unit', '10px');
        node.transformVW = true;
        node.transformVH = true;
        node.reload();
      });
      await wait(500); // Wait for the reload to rebuild the CSS properly

      const target = await page.locator('#target');
      await expect(target).toHaveCSS('width', '500px');
      await expect(target).toHaveCSS('height', '500px');

      // Now disable switches and assert it breaks out of the container dimension limits
      await lynxView.evaluate((node: any) => {
        node.transformVW = false;
        node.transformVH = false;
        node.reload();
      });
      await wait(500); // Wait for the reload to rebuild the CSS properly
      await expect(target).not.toHaveCSS('width', '25px');
      await expect(target).not.toHaveCSS('height', '50px');

      // now make sure the cqw/cqh work
      await lynxView.evaluate((node: any) => {
        node.transformVW = true;
        node.transformVH = true;
        node.style.height = '500px';
        node.style.width = '500px';
        node.style.minHeight = '500px';
        node.style.minWidth = '500px';
        node.style.setProperty('--vh-unit', '1cqh');
        node.style.setProperty('--vw-unit', '1cqw');
        node.reload();
      });
      await wait(500); // Wait for the reload to rebuild the CSS properly

      await expect(target).toHaveCSS('width', '250px');
      await expect(target).toHaveCSS('height', '250px');
    });

    test('basic-image', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const target = await page.locator('#target');
      await expect(target).toHaveCSS('height', '100px');
      await expect(target).toHaveCSS('width', '100px');
    });
    test('basic-scroll-view', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const target = await page.locator('#target');
      await expect(target).toHaveCSS('height', '100px');
      await expect(target).toHaveCSS('width', '100px');
      await expect(target).toHaveCSS('background-color', 'rgb(255, 192, 203)');
    });
    test('basic-mts-bindtap', async ({ page }, { title }) => {
      let eventHandlerTriggered = false;
      page.on('console', (message) => {
        if (message.text() === 'hello world') {
          eventHandlerTriggered = true;
        }
      });
      await goto(page, title);
      await wait(100);
      const target = page.locator('#target');
      await target.click();
      await wait(100);
      expect(eventHandlerTriggered).toBe(true);
    });
    test('basic-mts-systeminfo', async ({ page }, { title }) => {
      let eventHandlerTriggered = false;
      page.on('console', (message) => {
        if (message.text() === 'hello world') {
          eventHandlerTriggered = true;
        }
      });
      await goto(page, title);
      await wait(100);
      const target = page.locator('#target');
      await target.click();
      await wait(100);
      expect(eventHandlerTriggered).toBe(true);
    });

    test(
      'basic-mts-bindtouchstart',
      async ({ page, browserName, context }, { title }) => {
        test.skip(browserName !== 'chromium', 'not support CDPsession');
        await goto(page, title);
        await wait(300);
        const cdpSession = await context.newCDPSession(page);
        await swipe(cdpSession, {
          x: 20,
          y: 20,
          xDistance: 10,
          yDistance: 0,
        });
        if (isWebCoreWasm(test.info())) {
          for (const id of ['#target1', '#target2', '#target3', '#target4']) {
            await expect(page.locator(id)).toHaveCSS(
              'background-color',
              GREEN,
            );
          }
          return;
        }
        expect(page.locator('#target1'), 'has touches').toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green
        expect(page.locator('#target2'), 'has target touches').toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green
        expect(page.locator('#target3'), 'has changed touches').toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green
        expect(page.locator('#target4'), 'has detail.x and detail.y').toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green
      },
    );

    test(
      'basic-mts-bindtap-change-element-background',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        const target = page.locator('#target');
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
      },
    );
    test('basic-mts-mainthread-nested-ref', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const target = page.locator('#target');
      await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
    });
    test(
      'basic-mts-mainthread-ref',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        const target = page.locator('#target');
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
      },
    );
    test(
      'basic-mts-run-on-background',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(500);
        const target = page.locator('#target');
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
      },
    );
    test(
      'basic-mts-run-on-main-thread',
      async ({ page }, { title }) => {
        // TODO: @Yradex
        test.fixme(isSSR, 'reactlynx jsready bug');
        await goto(page, title);
        await wait(800);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
      },
    );

    test('basic-ref-main-invoke-ui-method', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const scrollView = page.locator('#scroll-view');
      const scrollTopBefore = await scrollView.evaluate((node) =>
        node.scrollTop
      );
      expect(scrollTopBefore).toBe(0);
      await page.locator('#target').click();
      await wait(2000);
      const scrollTopAfter = await scrollView.evaluate((node) =>
        node.scrollTop
      );
      expect(scrollTopAfter).toBeGreaterThan(100);
    });

    // lazy component
    test(
      'basic-lazy-component',
      async ({ page }, { title }) => {
        test.skip(isSSR, 'Lazy Component not support on SSR');
        await goto(page, title);
        await wait(500);
        await expect(page.locator('#target1')).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green
        await page.locator('#target2').click();
        await wait(100);
        await expect(page.locator('#target1')).toHaveCSS(
          'background-color',
          'rgb(255, 192, 203)',
        ); // pink
        await page.locator('#target2').click();
        await wait(100);
        await expect(page.locator('#target1')).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green
      },
    );
    // lazy component with relative path
    test(
      'basic-lazy-component-relative-path',
      async ({ page }, { title }) => {
        test.skip(isSSR, 'Lazy Component not support on SSR');
        await goto(page, title);
        await wait(500);
        await expect(page.locator('#target1')).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green
        await page.locator('#target2').click();
        await wait(100);
        await expect(page.locator('#target1')).toHaveCSS(
          'background-color',
          'rgb(255, 192, 203)',
        ); // pink
        await page.locator('#target2').click();
        await wait(100);
        await expect(page.locator('#target1')).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green
      },
    );
    test(
      'basic-lazy-component-mts-bindtap',
      async ({ page }, { title }) => {
        test.skip(isSSR, 'Lazy Component not support on SSR');
        await goto(page, title);
        await wait(500);
        const target = page.locator('#target');
        await expect(target).toHaveCSS(
          'background-color',
          'rgb(255, 192, 203)',
        ); // pink
        await target.click();
        await wait(100);
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
      },
    );
    test(
      'basic-lazy-component-fail',
      async ({ page }, { title }) => {
        test.skip(isSSR, 'Lazy Component not support on SSR');
        await goto(page, title);
        await wait(500);
        const result = await page.locator('#fallback').first().innerText();
        expect(result).toBe('Loading...');
      },
    );
    test(
      'basic-lazy-component-effect',
      async ({ page }, { title }) => {
        test.skip(isSSR, 'Lazy Component not support on SSR');
        await goto(page, title);
        await wait(500);
        await expect(page.locator('#target')).toHaveCSS(
          'background-color',
          'rgb(255, 192, 203)',
        ); // pink
      },
    );
    // use the same lazy component multiple times
    test(
      'basic-lazy-component-multi',
      async ({ page }, { title }) => {
        test.skip(isSSR, 'Lazy Component not support on SSR');
        await goto(page, title);
        await wait(500);
        await expect(page.locator('#target1').nth(0)).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green
        await expect(page.locator('#target1').nth(1)).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green
        await page.locator('#target2').nth(0).click();
        await wait(100);
        await expect(page.locator('#target1').nth(0)).toHaveCSS(
          'background-color',
          'rgb(255, 192, 203)',
        ); // pink
        await expect(page.locator('#target1').nth(1)).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green
        await page.locator('#target2').nth(1).click();
        await wait(100);
        await expect(page.locator('#target1').nth(0)).toHaveCSS(
          'background-color',
          'rgb(255, 192, 203)',
        ); // pink
        await expect(page.locator('#target1').nth(1)).toHaveCSS(
          'background-color',
          'rgb(255, 192, 203)',
        ); // pink
      },
    );
    // import the same lazy component multiple times and use it multiple times
    test(
      'basic-lazy-component-multi-import',
      async ({ page }, { title }) => {
        test.skip(isSSR, 'Lazy Component not support on SSR');
        await goto(page, title);
        await wait(500);
        await expect(page.locator('#target1').nth(0)).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green
        await expect(page.locator('#target1').nth(1)).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green
        await page.locator('#target2').nth(0).click();
        await wait(100);
        await expect(page.locator('#target1').nth(0)).toHaveCSS(
          'background-color',
          'rgb(255, 192, 203)',
        ); // pink
        await expect(page.locator('#target1').nth(1)).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green
        await page.locator('#target2').nth(1).click();
        await wait(100);
        await expect(page.locator('#target1').nth(0)).toHaveCSS(
          'background-color',
          'rgb(255, 192, 203)',
        ); // pink
        await expect(page.locator('#target1').nth(1)).toHaveCSS(
          'background-color',
          'rgb(255, 192, 203)',
        ); // pink
      },
    );
    // the card's style and lazy component are displayed correctly.
    test(
      'basic-lazy-component-css',
      async ({ page }, { title }) => {
        test.skip(isSSR, 'Lazy Component not support on SSR');
        await goto(page, title);
        await wait(500);
        // web-core-wasm, owner's ruling 2026-12-23 (keep native behaviour,
        // `docs/lynx-view-compat.md` of web-core-wasm, "A lazy bundle's style
        // sheet"): the sheet applies to the whole page, after the card's.
        const card = isWebCoreWasm(test.info())
          ? 'rgb(255, 165, 0)' // orange
          : 'rgb(255, 0, 0)'; // red
        await expect(page.locator('.container').nth(0)).toHaveCSS(
          'background-color',
          card,
        );
        await expect(page.locator('.container').nth(1)).toHaveCSS(
          'background-color',
          'rgb(255, 165, 0)',
        ); // orange
      },
    );
    // the card's style should not affect the lazy component.
    test(
      'basic-lazy-component-css-blank',
      async ({ page }, { title }) => {
        test.skip(isSSR, 'Lazy Component not support on SSR');
        await goto(page, title);
        await wait(500);
        await expect(page.locator('.container').nth(0)).toHaveCSS(
          'background-color',
          'rgb(255, 0, 0)',
        ); // red
        await expect(page.locator('.container').nth(1)).not.toHaveCSS(
          'background-color',
          'rgb(255, 165, 0)',
        ); // orange
      },
    );
    // two different lazy component
    // the styles between lazy components need to be independent
    test(
      'basic-lazy-component-css-multi',
      async ({ page }, { title }) => {
        test.skip(isSSR, 'Lazy Component not support on SSR');
        await goto(page, title);
        await wait(500);
        if (isWebCoreWasm(test.info())) {
          // Owner's ruling 2026-12-23 (keep native behaviour, as above): both
          // sheets apply to the whole page, and that of the bundle which
          // finished loading last, orange or gray, colours all three.
          const containers = page.locator('.container');
          await expect(containers).toHaveCount(3);
          const colors = await containers.evaluateAll((all) =>
            all.map((element) => getComputedStyle(element).backgroundColor)
          );
          expect(['rgb(255, 165, 0)', 'rgb(128, 128, 128)'])
            .toContain(colors[0]);
          expect(colors).toEqual([colors[0], colors[0], colors[0]]);
          return;
        }
        await expect(page.locator('.container').nth(0)).toHaveCSS(
          'background-color',
          'rgb(255, 0, 0)',
        ); // red
        await expect(page.locator('.container').nth(1)).toHaveCSS(
          'background-color',
          'rgb(255, 165, 0)',
        ); // orange
        await expect(page.locator('.container').nth(2)).toHaveCSS(
          'background-color',
          'rgb(128, 128, 128)',
        ); // gray
      },
    );
    // load lazy component when needed
    test(
      'basic-lazy-component-when-needed',
      async ({ page }, { title }) => {
        test.skip(isSSR, 'Lazy Component not support on SSR');
        await goto(page, title);
        await wait(500);
        await page.locator('#target').click();
        await wait(300);
        await expect(page.locator('#target1')).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green
        await page.locator('#target2').click();
        await wait(100);
        await expect(page.locator('#target1')).toHaveCSS(
          'background-color',
          'rgb(255, 192, 203)',
        ); // pink
        await page.locator('#target2').click();
        await wait(100);
        await expect(page.locator('#target1')).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green
      },
    );
    // load the same lazy component twice: use it directly, use it when needed
    test(
      'basic-lazy-component-when-need-with-itself',
      async ({ page }, { title }) => {
        test.skip(isSSR, 'Lazy Component not support on SSR');
        await goto(page, title);
        await wait(500);
        await page.locator('#target').click();
        await wait(300);
        await expect(page.locator('#target1').nth(0)).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green
        await page.locator('#target2').nth(0).click();
        await wait(100);
        await expect(page.locator('#target1').nth(0)).toHaveCSS(
          'background-color',
          'rgb(255, 192, 203)',
        ); // pink
        await page.locator('#target').click();
        await wait(100);
        await expect(page.locator('#target1').nth(0)).toHaveCSS(
          'background-color',
          'rgb(255, 192, 203)',
        ); // pink
        await expect(page.locator('#target1').nth(1)).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green
        await page.locator('#target2').nth(1).click();
        await wait(100);
        await expect(page.locator('#target1').nth(0)).toHaveCSS(
          'background-color',
          'rgb(255, 192, 203)',
        ); // pink
        await expect(page.locator('#target1').nth(1)).toHaveCSS(
          'background-color',
          'rgb(255, 192, 203)',
        ); // pink
      },
    );

    // lazy component with CSSOG
    test(
      'basic-lazy-component-css-selector-false-exchange-class',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(255, 255, 0)'); // yellow
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)'); // unset
      },
    );
    test(
      'basic-lazy-component-css-selector-false-inline-css-change-same-time',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(255, 255, 0)'); // yellow
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(255, 0, 0)'); // red
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(255, 255, 0)'); // yellow
      },
    );
    test(
      'basic-lazy-component-css-selector-false-inline-remove-css-remove-inline',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(255, 0, 0)'); // red
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(255, 0, 0)'); // red
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(255, 255, 0)'); // yellow
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)'); // unset
      },
    );
    test(
      'basic-lazy-component-css-selector-false-multi-level-selector',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        const target = page.locator('#target');
        await expect(target).toHaveCSS(
          'background-color',
          'rgb(255, 192, 203)',
        ); // pink
      },
    );
    test(
      'basic-lazy-component-css-selector-false-remove-all',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)'); // unset
      },
    );
    test(
      'basic-lazy-component-css-selector-false-remove-css-and-reuse-css',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(255, 255, 0)'); // yellow
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(255, 255, 0)'); // yellow
      },
    );
    test(
      'basic-lazy-component-css-selector-false-remove-css-and-style-collapsed',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(255, 255, 0)'); // yellow
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
      },
    );
    test(
      'basic-lazy-component-css-selector-false-remove-inline-style-and-reuse-css',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(255, 0, 0)'); // red
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
      },
    );
    test(
      'config-css-selector-false-type-selector',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(255, 255, 0)'); // yellow
        await expect(target).toHaveCSS('width', '100px');
        await expect(target).toHaveCSS('height', '100px');
      },
    );

    test(
      'basic-bindmouse',
      async ({ page, browserName, context }, { title }) => {
        test.skip(browserName !== 'chromium', 'not support CDPsession');
        await goto(page, title);
        await wait(300);
        await page.locator('#target').hover();
        await page.mouse.down();
        await page.mouse.up();
        if (isWebCoreWasm(test.info())) {
          for (const id of ['#target1', '#target2', '#target3']) {
            await expect(page.locator(id)).toHaveCSS(
              'background-color',
              GREEN,
            );
          }
          return;
        }
        expect(page.locator('#target1'), 'mouse down event captured').toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green
        expect(page.locator('#target2'), 'mouse up event captured').toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green
        expect(page.locator('#target3'), 'mouse move event captured').toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green
      },
    );
    test(
      'basic-bindwheel-view',
      async ({ page, browserName }, { title }) => {
        test.skip(
          browserName === 'webkit',
          'mouse wheel unsupported on webkit',
        );
        await goto(page, title);
        await wait(300);
        await page.locator('#target').hover();
        await page.mouse.wheel(0, 100);
        await expect(page.locator('#result')).toHaveText('wheel');
        await expect(page.locator('#indicator')).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        );
      },
    );

    test('basic-page-event', async ({ page }, { title }) => {
      await goto(page, title);
      const target = page.locator('#target');
      await expect(target).toHaveCSS('background-color', 'rgb(255, 192, 203)'); // pink
      await target.click();
      await wait(100);
      await expect(target).toHaveCSS(
        'background-color',
        'rgb(0, 128, 0)',
      ); // green;
    });

    test('basic-event-target-trigger', async ({ page }, { title }) => {
      await goto(page, 'basic-event-trigger');
      await page.locator('#target1').click();
      await wait(100);
      await expect(page.locator('#target')).toHaveText(
        // web-core-wasm, owner's ruling 2026-12-22, confirmed 2027-01-01: one
        // element keeps one handler per event name, as native Lynx does, so the
        // later `bindtap` replaces the `capture-bindtap`.
        isWebCoreWasm(test.info()) ? '[bind tap]' : '[capture tap][bind tap]',
      );
    });
    test('basic-event-child-trigger', async ({ page }, { title }) => {
      await goto(page, 'basic-event-trigger');
      await page.locator('#target2').click();
      await wait(100);
      await expect(page.locator('#target')).toHaveText(
        // web-core-wasm, owner's ruling 2026-12-22, confirmed 2027-01-01: one
        // element keeps one handler per event name, as native Lynx does, so the
        // later `bindtap` replaces the `capture-bindtap`.
        isWebCoreWasm(test.info()) ? '[bind tap]' : '[capture tap][bind tap]',
      );
    });
  });
  test.describe('basic-css', () => {
    test('basic-css-asset-in-css', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(500);
      await diffScreenShot(page, title, 'show-lynx-logo');
    });
    test('basic-css-var', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const computedStyle = await page.locator('#target').evaluate((dom) => {
        const style = getComputedStyle(dom);
        const backgroundColor = style.backgroundColor;
        return {
          backgroundColor,
        };
      });
      expect(computedStyle.backgroundColor).toBe('rgb(255, 192, 203)');
    });
    test('basic-color-not-inherit', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      await expect(page.locator('#target')).toHaveCSS('color', 'rgb(0, 0, 0)');
    });
    test('basic-globalThis-property-bts', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      await expect(page.locator('#target')).toHaveCSS('color', 'rgb(0, 0, 0)');
    });
    test('basic-globalThis-property-mts', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      await expect(page.locator('#target')).toHaveCSS('color', 'rgb(0, 0, 0)');
    });
    test('basic-css-compound-selector', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(500);
      await diffScreenShot(page, title, 'compound-selector');
    });
  });
  test.describe('apis', () => {
    test('api-animation-event', async ({ page }, { title }) => {
      await goto(page, title);
      await page.locator('#tap1').click();
      await wait(1500);
      await expect(page.locator('#blue0')).toHaveCSS(
        'background-color',
        'rgb(0, 0, 238)',
      );
      await expectHasText(page, 'transitionstart transitionend');
      await page.locator('#tap3').click();
      await wait(1500);
      await expect(page.locator('#blue0')).toHaveCSS(
        'background-color',
        'rgb(0, 0, 238)',
      );
      await expectHasText(
        page,
        'animationstart animationiteration animationend',
      );
      await page.locator('#tap2').click();
      await wait(1000);
      await expect(page.locator('#blue1')).toHaveCSS(
        'background-color',
        'rgb(0, 0, 238)',
      );
      await expectHasText(
        page,
        'transitionstart transitionend transitionstart transitionend',
      );
      await page.locator('#tap4').click();
      await wait(1000);
      await expect(page.locator('#blue1')).toHaveCSS(
        'background-color',
        'rgb(0, 0, 238)',
      );
      await expectHasText(
        page,
        'animationstart animationiteration animationend animationstart animationiteration animationend',
      );
    });
    test('api-get-fields', async ({ page }, { title }) => {
      await goto(page, title);
      // textContent, as innerText puts a line break between the lines of a wrapped
      // text, each of which web-core-wasm draws as an element of its own.
      await expect.poll(async () =>
        JSON.parse((await page.locator('#results').textContent())!)
      ).toEqual({
        single: {
          data: {
            id: 'target',
            dataset: {
              hello: 'world',
              count: 0,
              enabled: false,
              detail: { answer: 42 },
            },
            tag: 'text',
          },
          status: { code: 0, data: 'success' },
        },
        all: {
          data: [{ id: 'target', tag: 'text' }, { id: 'second', tag: 'view' }],
          status: { code: 0, data: 'success' },
        },
        missing: { data: null, status: { code: 2, data: 'node not found' } },
        empty: { data: [], status: { code: 0, data: 'success' } },
      });
    });
    test('api-get-path-info', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(500);
      expect(await backgroundColorOf(page.locator('#result'))).toBe(GREEN);
    });
    test('api-getJSModule', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(1000);
      expect(await backgroundColorOf(page.locator('#target'))).toBe(PINK);
    });
    test('api-requestAnimationFrame', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(1000);
      await page.getByText('requestAnimationFrame').click();
      await wait(100);
      await expectHasText(page, 'loop');
      await page.getByText('cancelAnimationFrame').click();
      await wait(100);
      await expectHasText(page, 'stop');
    });

    test(
      'api-nativemodules-bridge-call',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(500);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
      },
    );
    test(
      'api-nativemodules-call',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(200);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
      },
    );
    test(
      'api-nativemodules-call-delay',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(3000);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
      },
    );
    test('api-SelectorQuery', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(500);
      await diffScreenShot(page, title, 'index');
    });

    test(
      'api-SystemInfo',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(200);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
      },
    );

    test(
      'api-SystemInfo-height-width',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(200);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
      },
    );

    test('api-initdata', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      await expect(page.locator('#target')).toHaveCSS(
        'background-color',
        'rgb(0, 128, 0)',
      ); // green;
    });

    test('api-lynx-performance', async ({ page }, { title }) => {
      test.fixme(isSSR, 'implement performance API for SSR');
      // web-core-wasm, owner's ruling 2026-12-23: the legacy Timing API is not
      // added to web-core-wasm for now.
      test.skip(
        isWebCoreWasm(test.info()),
        'web-core-wasm has no legacy Timing API (lynx.performance.addTimingListener, the timing event)',
      );
      await goto(page, title);
      await wait(1000);
      await expect(page.locator('#target')).toHaveCSS(
        'background-color',
        'rgb(0, 128, 0)',
      ); // green;
      // now check the html event
      await wait(200);
      const timingKeys = await page.evaluate(() => {
        return Object.keys(globalThis.timing);
      });
      expect(timingKeys).toContainEqual('create_lynx_start');
      expect(timingKeys).toContainEqual('dispatch_start');
      expect(timingKeys).toContainEqual('layout_start');
      expect(timingKeys).toContainEqual('layout_end');
      expect(timingKeys).toContainEqual('load_core_start');
      expect(timingKeys).toContainEqual('ui_operation_flush_end');
      expect(timingKeys).toContainEqual('ui_operation_flush_start');
      expect(timingKeys).toContainEqual('decode_start');
      expect(timingKeys).toContainEqual('decode_end');
      expect(timingKeys).toContainEqual('lepus_execute_start');
      expect(timingKeys).toContainEqual('load_template_start');
      expect(timingKeys).toContainEqual('data_processor_start');
      expect(timingKeys).toContainEqual('data_processor_end');
    });

    test('api-updateData', async ({ page }, { title }) => {
      await goto(page, title);
      const target = page.locator('#target');
      await expect(target).toHaveCSS('background-color', 'rgb(255, 192, 203)'); // pink
      await page.evaluate(() => {
        (document.querySelector(lynxViewTag) as LynxViewElement).updateData({
          mockData: 'updatedData',
        });
      });
      await wait(50);
      await expect(target).toHaveCSS(
        'background-color',
        'rgb(0, 128, 0)',
      ); // green;
    });

    test('api-inject-style-rules', async ({ page }, { title }) => {
      await goto(page, title);
      const target = page.locator('#target');
      await expect(target).toHaveCSS(
        'background-color',
        'rgb(0, 128, 0)',
      ); // green;
    });

    test('api-updateData-callback', async ({ page }, { title }) => {
      let successCallback = false;
      await page.on('console', async (message) => {
        if (message.text() === 'update Data success') {
          successCallback = true;
        }
      });
      await goto(page, title);
      await wait(1000);
      await page.evaluate(() => {
        (document.querySelector(lynxViewTag) as LynxViewElement).updateData(
          { mockData: 'updatedData' },
          'default',
          () => {
            console.log('update Data success');
          },
        );
      });
      await wait(100);
      await expect(successCallback).toBe(true);
    });

    // use default
    test('api-updateData-processData', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const target = page.locator('#target');
      await wait(100);
      await expect(target).toHaveCSS(
        'background-color',
        'rgb(255, 192, 203)',
      ); // pink
      await page.evaluate(() => {
        (document.querySelector(lynxViewTag) as LynxViewElement).updateData({
          mockData: 'updatedData',
        });
      });
      await expect(target).toHaveCSS(
        'background-color',
        'rgb(0, 128, 0)',
      ); // green;
    });
    // not use default
    test(
      'api-updateData-processData-not-default',
      async ({ page }, { title }) => {
        await goto(page, 'api-updateData-processData');
        await wait(100);
        const target = page.locator('#target');
        await wait(100);
        await expect(target).toHaveCSS(
          'background-color',
          'rgb(255, 192, 203)',
        ); // pink
        await page.evaluate(() => {
          (document.querySelector(lynxViewTag) as LynxViewElement).updateData(
            { mockData: 'updatedData' },
            'useless',
          );
        });
        await wait(100);
        await expect(target).toHaveCSS(
          'background-color',
          'rgb(255, 192, 203)',
        ); // pink
        await wait(100);
        await page.evaluate(() => {
          (document.querySelector(lynxViewTag) as LynxViewElement).updateData(
            { mockData: 'updatedData' },
            'processData',
          );
        });
        await wait(100);
        await expect(target).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        ); // green;
      },
    );

    test('basic-at-rule-animation', async ({ page }, { title }) => {
      await goto(page, title);
      const target = page.locator('#target');
      await wait(400);
      await expect(target).toHaveCSS(
        'background-color',
        'rgb(0, 128, 0)',
      ); // green;
    });

    test('basic-at-rule-animation-from-to', async ({ page }, { title }) => {
      await goto(page, title);
      const target = page.locator('#target');
      await wait(400);
      await expect(target).toHaveCSS(
        'background-color',
        'rgb(0, 128, 0)',
      ); // green;
    });

    test('api-dispose', async ({ page }, { title }) => {
      const message: string[] = [];
      page.on('console', (msg) => {
        message.push(msg.text());
      });
      await goto(page, title);
      const target = page.locator('#target');
      await expect(target).toHaveCSS('background-color', 'rgb(255, 192, 203)'); // pink
      // The main-thread render can finish before the background effect is installed.
      await expect.poll(() => message).toContain('api-dispose-ready');
      const currentWorkerCount = page.workers().length;
      await page.evaluate(() => {
        document.querySelector(lynxViewTag)!.remove();
      });
      await expect.poll(() => message).toContain('fin');
      await expect.poll(() => currentWorkerCount - page.workers().length).toBe(
        1,
      );
    });

    test('api-error', async ({ page }, { title }) => {
      test.skip(isSSR, 'No need to test this on SSR');
      await goto(page, title);
      await wait(300);
      const target = await page.locator(viewTag());
      await expect(target).toHaveCSS('display', 'none');
    });
    test('api-error-detail', async ({ page }, { title }) => {
      test.skip(isSSR, 'No need to test this on SSR');
      let offset = false;
      await page.on('console', async (msg) => {
        const event = await msg.args()[0]?.evaluate((e) => {
          return {
            type: e.type,
            error: e.detail?.error,
            offset: e.detail?.sourceMap?.offset,
          };
        });
        if (!event || event.type !== 'error') {
          return;
        }
        if (
          typeof event.offset.line === 'number' && event.offset.line === 2
          && typeof event.offset.col === 'number' && event.offset.col === 0
          && event.error.message === 'error'
          && typeof event.error.stack === 'string'
          && event.error.stack !== ''
        ) {
          offset = true;
        }
      });
      await goto(page, 'api-error');
      await wait(500);
      expect(offset).toBe(true);
    });
    test('api-error-mts', async ({ page }, { title }) => {
      test.skip(isSSR, 'No need to test this on SSR');
      let fileName = false;
      await page.on('console', async (msg) => {
        const event = await msg.args()[0]?.evaluate((e) => {
          return {
            type: e.type,
            fileName: e.detail?.fileName,
          };
        });
        if (!event || event.type !== 'error') {
          return;
        }
        if (
          typeof event.fileName === 'string' && event.fileName === 'lepus.js'
        ) {
          fileName = true;
        }
      });
      await goto(page, 'api-error');
      await wait(500);
      expect(fileName).toBe(true);
    });
    test('api-error-bts', async ({ page }, { title }) => {
      let fileName = false;
      await page.on('console', async (msg) => {
        const event = await msg.args()[0]?.evaluate((e) => {
          return {
            type: e.type,
            fileName: e.detail?.fileName,
          };
        });
        if (!event || event.type !== 'error') {
          return;
        }
        if (
          typeof event.fileName === 'string'
          && event.fileName === 'app-service.js'
        ) {
          fileName = true;
        }
      });
      await goto(page, 'api-error');
      await wait(500);
      expect(fileName).toBe(true);
    });
    test('api-set-release', async ({ page }, { title }) => {
      test.skip(isSSR, 'No need to test this on SSR');
      let success = false;
      await page.on('console', async (msg) => {
        const event = await msg.args()[0]?.evaluate((e) => {
          return {
            type: e.type,
            message: e.detail?.error?.message,
            release: e.detail?.release,
          };
        });
        if (!event || event.type !== 'error' || event.message !== 'error') {
          return;
        }
        if (
          typeof event.release === 'string' && event.release === '1'
        ) {
          success = true;
        }
      });
      await goto(page, title);
      await wait(500);
      expect(success).toBe(true);
    });
    test('api-set-release-bts', async ({ page }, { title }) => {
      let success = false;
      await page.on('console', async (msg) => {
        const event = await msg.args()[0]?.evaluate((e) => {
          return {
            type: e.type,
            message: e.detail?.error?.message,
            release: e.detail?.release,
          };
        });
        if (
          !event || event.type !== 'error'
          || event.message !== 'loadCard failed Error: error'
        ) {
          return;
        }
        if (
          typeof event.release === 'string' && event.release === '111'
        ) {
          success = true;
        }
      });
      await goto(page, title);
      await wait(500);
      expect(success).toBe(true);
    });
    test('api-report-error', async ({ page }, { title }) => {
      let offset = false;
      await page.on('console', async (msg) => {
        const event = await msg.args()[0]?.evaluate((e) => {
          return {
            type: e.type,
            error: e.detail?.error,
            offset: e.detail?.sourceMap?.offset,
          };
        });
        if (!event || event.type !== 'error') {
          return;
        }
        if (
          typeof event.offset.line === 'number' && event.offset.line === 2
          && typeof event.offset.col === 'number' && event.offset.col === 0
          && event.error.message === 'Error: foo'
          && typeof event.error.stack === 'string'
          && event.error.stack !== ''
        ) {
          offset = true;
        }
      });
      await goto(page, title);
      await wait(200);
      await page.locator('#target').click();
      await wait(500);
      const target = await page.locator(viewTag());
      await expect(target).toHaveCSS('display', 'none');
      await expect(offset).toBe(true);
    });

    test('api-setSharedData', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      await expect(page.locator('#target')).toHaveCSS(
        'background-color',
        'rgb(0, 128, 0)',
      ); // green
    });

    test('api-shared-context', async ({ page }) => {
      await goto(page, 'api-setSharedData', 'api-getSharedData');
      await wait(100);
      await page.locator('#lynxview2').locator('#target').click();
      await expect(page.locator('#lynxview2').locator('#target')).toHaveCSS(
        'background-color',
        'rgb(0, 128, 0)',
      ); // green
    });

    // web-core-wasm: without the engine's Worker, which no view starts or
    // ends. web-core has none.
    const cardWorkerCount = (page: Page) =>
      page.workers().filter((worker) => !isEngineWorker(worker)).length;

    test('api-shared-context-worker-count', async ({ page }) => {
      await goto(page, 'api-setSharedData', 'api-getSharedData');
      await wait(100);
      expect(cardWorkerCount(page)).toBeLessThanOrEqual(3);
    });

    test('api-shared-context-worker-count-release', async ({ page }) => {
      await goto(page, 'api-setSharedData', 'api-getSharedData');
      await wait(100);
      expect(cardWorkerCount(page)).toBeLessThanOrEqual(3);
      await page.evaluate(() =>
        document.body.querySelector(lynxViewTag)?.remove()
      );
      await wait(100);
      expect(cardWorkerCount(page)).toBeLessThanOrEqual(2);
      await page.evaluate(() =>
        document.body.querySelector(lynxViewTag)?.remove()
      );
      await wait(100);
      expect(cardWorkerCount(page)).toBeLessThanOrEqual(1);
    });

    test.describe('api-exposure', () => {
      const module = 'exposure';
      test.fixme(isSSR, 'TODO: migrate exposure from web-elements to runtime');

      test(
        'api-exposure-no-fake-disappear',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(300);
          await expect(page.locator('#control')).toHaveCSS(
            'background-color',
            'rgb(0, 128, 0)', // green
          );
          await expect(page.locator('#target')).toHaveCSS(
            'background-color',
            'rgb(0, 128, 0)', // green
          );
        },
      );
      test(
        'api-exposure-area',
        async ({ page }, { title }) => {
          await goto(page, title);
          await diffScreenShot(page, module, title, 'initial');
          await scrollToOffset(page, '#x', 200);
          await wait(200);
          await diffScreenShot(
            page,
            module,
            title,
            'scroll-200-do-not-meet-exposure-area-requirement',
          );
          await wait(200);
          await scrollToOffset(page, '#x', 400);
          await diffScreenShot(page, module, title, 'scroll-200-green');
        },
      );

      test('api-exposure-basic', async ({ page, browserName }, { title }) => {
        test.skip(
          browserName === 'firefox',
          'test relies on the viewport width',
        );
        await goto(page, title);
        await wait(100);
        await diffScreenShot(page, module, title, '0-initial', {
          fullPage: true,
        });
        await wait(100);
        await scrollToOffset(page, '#x', 600);
        await wait(100);
        await diffScreenShot(page, module, title, '1-right-yellow', {
          fullPage: false,
        });
        await wait(100);
        await scrollToOffset(page, '#x', 0);
        await wait(100);
        await diffScreenShot(page, module, title, '2-white-back', {
          fullPage: false,
        });
        await wait(100);
        await scrollToOffset(page, '#y', 50);
        await wait(100);
        await diffScreenShot(page, module, title, '3-red-down', {
          fullPage: false,
        });
        await wait(100);
        await scrollToOffset(page, '#y', 0);
        await wait(100);
        await diffScreenShot(page, module, title, '4-white-down-back', {
          fullPage: false,
        });
      });

      test(
        'api-exposure-change-exposure-id',
        async ({ page, browserName }, { title }) => {
          test.skip(browserName !== 'chromium', 'flsky test');
          await goto(page, title);
          await wait(500);
          page.getByText('1').first().click();
          await wait(500);
          expect(await page.getByText('current: 1').count()).toBe(1);
          expect(await page.getByText('target index: 1').count()).toBe(1);
          page.getByText('2').first().click();
          await wait(500);
          expect(await page.getByText('current: 2').count()).toBe(1);
          expect(await page.getByText('target index: 2').count()).toBe(1);
          expect(await page.getByText('prev index: 1').count()).toBe(1);
          page.getByText('3').first().click();
          await wait(500);
          expect(await page.getByText('current: 3').count()).toBe(1);
          expect(await page.getByText('target index: 3').count()).toBe(1);
          expect(await page.getByText('prev index: 2').count()).toBe(1);
          page.getByText('4').first().click();
          await wait(500);
          expect(await page.getByText('current: 4').count()).toBe(1);
          expect(await page.getByText('target index: 4').count()).toBe(1);
          expect(await page.getByText('prev index: 3').count()).toBe(1);
        },
      );

      test('api-exposure-custom-event-handler', async ({ page }, { title }) => {
        await goto(page, title);
        await wait(500);
        await diffScreenShot(page, module, title, 'all-green', {
          fullPage: true,
        });
      });

      test(
        'api-exposure-dynamic-screen-margin',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(100);
          await diffScreenShot(page, module, title, '0-initial', {
            fullPage: true,
          });
          await wait(100);
          await page.evaluate(() => {
            document.querySelector(lynxViewTag)!.shadowRoot!.querySelector(
              '#y',
            )!.scrollTop = 200;
          });
          await wait(100);
          await diffScreenShot(
            page,
            module,
            title,
            '1-orange-half-do-trigger',
            { fullPage: false },
          );
          await wait(100);
          await page.evaluate(() => {
            document.querySelector(lynxViewTag)!.shadowRoot!.querySelector(
              '#y',
            )!.scrollTop = 800;
          });
          await wait(100);
          await diffScreenShot(
            page,
            module,
            title,
            '2-green-half-not-trigger',
            { fullPage: false },
          );
          await wait(100);
          await page.evaluate(() => {
            document.querySelector(lynxViewTag)!.shadowRoot!.querySelector(
              '#y',
            )!.scrollTop = 1000;
          });
          await wait(100);
          await diffScreenShot(page, module, title, '3-green-half-do-trigger', {
            fullPage: false,
          });
        },
      );
      test('api-exposure-dynamic-ui-margin', async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await diffScreenShot(page, module, title, '0-initial', {
          fullPage: true,
        });
        await wait(100);
        await page.evaluate(() => {
          document.querySelector(lynxViewTag)!.shadowRoot!.querySelector('#y')!
            .scrollTop = 200;
        });
        await wait(100);
        await diffScreenShot(page, module, title, '1-orange-half-do-trigger', {
          fullPage: false,
        });
        await wait(100);
        await page.evaluate(() => {
          document.querySelector(lynxViewTag)!.shadowRoot!.querySelector('#y')!
            .scrollTop = 800;
        });
        await wait(100);
        await diffScreenShot(page, module, title, '2-green-half-not-trigger', {
          fullPage: false,
        });
        await wait(100);
        await page.evaluate(() => {
          document.querySelector(lynxViewTag)!.shadowRoot!.querySelector('#y')!
            .scrollTop = 1000;
        });
        await wait(100);
        await diffScreenShot(page, module, title, '3-green-half-do-trigger', {
          fullPage: false,
        });
      });
      test('api-exposure-stop-events-has-complex-dataset', async ({ page }, {
        title,
      }) => {
        await goto(page, title);
        const message: string[] = [];
        await wait(200);
        await page.on('console', (msg) => {
          const text = msg.text();
          if (text.startsWith('pass')) {
            message.push(msg.text());
          }
        });
        await page.locator('#button').click();
        await wait(300);
        expect(message).toContain('pass:dataset2');
      });
      test('api-exposure-stop-events-has-dataset', async ({ page }, {
        title,
      }) => {
        const message: string[] = [];
        page.on('console', (msg) => {
          const text = msg.text();
          if (text.startsWith('pass')) {
            message.push(msg.text());
          }
        });
        await goto(page, title);
        await page.locator('#button').click();
        await wait(200);
        expect(message).toContain('pass:dataset1');
        expect(message).toContain('pass:dataset2');
      });
      test(
        'api-exposure-stop-exposure',
        async ({ page, browserName }, { title }) => {
          if (browserName === 'webkit') test.skip();
          await goto(page, title);
          await wait(300);
          page.getByText('lynx.stopExposure()').first().click();
          await wait(500);
          expect(await page.getByText('disexposure').count()).toBe(1);
          page.getByText('lynx.stopExposure({sendEvent: false})').first()
            .click();
          await wait(500);
          expect(await page.getByText('none').count()).toBe(1);
          page.getByText('lynx.stopExposure({sendEvent: true})').first()
            .click();
          await wait(500);
          expect(await page.getByText('disexposure').count()).toBe(1);
        },
      );
    });
    test('api-sendGlobalEvent', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const target = page.locator('#target');
      await expect(target).toHaveCSS('background-color', 'rgb(255, 192, 203)'); // pink
      await page.evaluate(() => {
        (document.querySelector(lynxViewTag) as LynxViewElement)
          .sendGlobalEvent('event-test', ['change']);
      });
      await wait(200);
      await expect(target).toHaveCSS(
        'background-color',
        'rgb(0, 128, 0)',
      ); // green;
    });
    test('api-devtool-event', async ({ page }, { title }) => {
      await goto(page, title);
      const target = page.locator('#target');
      await expect(target).toHaveText('ready');

      const data = JSON.stringify({ key: 'value' });
      const detail = await page.evaluate((data) => {
        const lynxView = document.querySelector(lynxViewTag) as LynxViewElement;
        const devtoolMessage = new Promise((resolve) => {
          lynxView.addEventListener(
            'devtoolMessage',
            (event) => resolve((event as CustomEvent).detail),
            { once: true },
          );
        });
        lynxView.sendDevtoolEvent('eventname', data);
        return devtoolMessage;
      }, data);

      await expect(target).toHaveText(data);
      expect(detail).toEqual({
        type: 'PreactDevtools',
        data,
      });
    });
    test('api-invoke-success', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const result = page.locator('#result');
      await expect(result).toHaveCSS('background-color', 'rgb(255, 192, 203)'); // pink
      await page.locator('#target').click();
      await wait(100);
      await expect(result).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
    });
    test('api-invoke-fail', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const result = page.locator('#result');
      await expect(result).toHaveCSS('background-color', 'rgb(255, 192, 203)'); // pink
      await page.locator('#target').click();
      await wait(100);
      await expect(result).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
    });
    test(
      'api-queueMicrotask',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(200);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
      },
    );
    test(
      'api-animate',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(500);
        await diffScreenShot(page, title, 'initial');
        await page.locator('#target').click();
        await wait(2000);
        await diffScreenShot(page, title, 'animate');
      },
    );
    test(
      'api-updateGlobalProps',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(200);
        await diffScreenShot(page, title, 'initial');
        await page.evaluate(() => {
          (document.querySelector(lynxViewTag) as any)?.updateGlobalProps({
            backgroundColor: 'blue',
          });
        });
        await wait(500);
        await diffScreenShot(page, title, 'blue');
      },
    );
    test(
      'api-global-disallowed-vars',
      async ({ page }, { title }) => {
        let mts = false;
        let bts = false;
        page.on('console', (message) => {
          if (message.text() === 'main thread: undefined, undefined') {
            mts = true;
          }
          if (message.text() === 'background thread: undefined, undefined') {
            bts = true;
          }
        });
        await goto(page, title);
        await wait(200);
        !isSSR && expect(mts).toBe(true);
        expect(bts).toBe(true);
      },
    );
    test(
      'api-globalThis',
      async ({ page }, { title }) => {
        let mts = false;
        let bts = false;
        page.on('console', (message) => {
          if (message.text() === 'mtsFoo 123') {
            mts = true;
          }
          if (message.text() === 'btsFoo 123') {
            bts = true;
          }
        });
        await goto(page, title);
        await wait(200);
        !isSSR && expect(mts).toBe(true);
        expect(bts).toBe(true);
      },
    );
    test('api-bindlauoutchange', async ({ page }, { title }) => {
      await goto(page, title);
      await wait(100);
      const target = page.locator('#target');
      await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
    });
    // Inject CSS for the lynx-view BEFORE the bundle loads, so the offset
    // (or transform) is in place by the time the first layoutchange fires.
    // Applying the offset after `goto` would race the initial layoutchange,
    // which can pass under viewport-relative behavior when the lynx-view
    // happens to still be at viewport origin.
    const installLynxViewStyle = async (page: Page, css: string) => {
      await page.addInitScript(([tag, rule]) => {
        const inject = () => {
          if (!document.head) return false;
          const style = document.createElement('style');
          style.textContent = `${tag} { ${rule} }`;
          document.head.appendChild(style);
          return true;
        };
        if (!inject()) {
          const observer = new MutationObserver(() => {
            if (inject()) observer.disconnect();
          });
          observer.observe(document.documentElement, {
            childList: true,
            subtree: true,
          });
        }
      }, [viewTag(), css] as const);
    };
    const offsetCss = 'margin-top: 200px; margin-left: 200px;';
    test(
      'api-bindlayoutchange-lynx-view-relative',
      async ({ page }, { title }) => {
        await installLynxViewStyle(page, offsetCss);
        await goto(page, title);
        // `toHaveCSS` polls up to its default timeout; no explicit wait needed.
        await expect(page.locator('#target')).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        );
      },
    );
    test(
      'api-bindtap-lynx-view-relative',
      async ({ page }, { title }) => {
        await installLynxViewStyle(page, offsetCss);
        await goto(page, title);
        // Locator-based click waits for the inner tap-area to be attached
        // and clicks its center — robust to bundle-load + display:flex
        // timing differences across Chromium/WebKit/Firefox.
        await page.locator('#tap-area').click();
        await expect(page.locator('#target')).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        );
      },
    );
    // No e2e for `bindtouchstart` here: the touch coordinate path is
    // unit-tested in web-core/tests/element-apis.spec.ts (`createCrossThreadEvent
    // properly sets touch detail x and y`, `createCrossThreadEvent clone
    // touches for untrusted events`). Firefox lacks touch emulation, and
    // the non-MTS `bindtouchstart` event-dispatch path is otherwise unused
    // in this test suite; chromium/webkit produced inconsistent results
    // here that couldn't be reproduced locally for diagnosis.
    test(
      'api-bindlayoutchange-lynx-view-relative-transformed',
      async ({ page }) => {
        // Reuses the api-bindlayoutchange-lynx-view-relative fixture but
        // shifts the lynx-view via CSS `transform` (which ResizeObserver
        // does NOT observe). Asserts the lazy first measurement still
        // captures the transformed viewport position.
        await installLynxViewStyle(page, 'transform: translate(200px, 200px);');
        await goto(page, 'api-bindlayoutchange-lynx-view-relative');
        await expect(page.locator('#target')).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        );
      },
    );
    test(
      'api-boundingclientrect-lynx-view-relative',
      async ({ page }, { title }) => {
        await installLynxViewStyle(page, offsetCss);
        await goto(page, title);
        // The fixture's componentDidMount fires the SelectorQuery+invoke
        // ~500 ms after mount; `toHaveCSS` polls within its default timeout.
        await expect(page.locator('#target')).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        );
      },
    );
  });

  test.describe('configs', () => {
    test(
      'config-css-remove-scope-false',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await expect(
          page.locator('#index'),
        ).toHaveCSS('background-color', 'rgb(255, 0, 0)');
        await expect(
          page.locator('#sub'),
        ).toHaveCSS('background-color', 'rgb(0, 128, 0)');
      },
    );
    test(
      'config-css-selector-false-reload',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await expect(
          page.locator('#target'),
        ).toHaveCSS('background-color', 'rgb(255, 0, 0)');
        await page.evaluate(() => {
          document.querySelector(lynxViewTag)?.reload();
        });
        await wait(1000);
        await expect(
          page.locator('#target'),
        ).toHaveCSS('background-color', 'rgb(255, 0, 0)');
      },
    );
    test(
      'config-css-remove-scope-false-import-css',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await expect(
          page.locator('#sub'),
        ).toHaveCSS('background-color', 'rgb(0, 128, 0)');
      },
    );
    test(
      'config-css-remove-scope-true',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await expect(
          page.locator('#index'),
        ).toHaveCSS('background-color', 'rgb(0, 128, 0)');
        await expect(
          page.locator('#sub'),
        ).toHaveCSS('background-color', 'rgb(0, 128, 0)');
      },
    );
    test(
      'config-css-remove-scope-false-display-linear',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await expectBoxes(page, {
          '#index': { x: 0, y: 0, width: 100, height: 100 },
          '#sub': { x: 0, y: 0, width: 100, height: 100 },
          '#first': { x: 0, y: 0, width: 20, height: 20 },
          '#second': { x: 0, y: 20, width: 20, height: 20 },
        });
      },
    );
    test(
      'config-css-selector-false-exchange-class',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(255, 255, 0)'); // yellow
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)'); // unset
      },
    );
    test(
      'config-css-selector-false-inline-css-change-same-time',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(255, 255, 0)'); // yellow
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(255, 0, 0)'); // red
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(255, 255, 0)'); // yellow
      },
    );
    test(
      'config-css-selector-false-inline-remove-css-remove-inline',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(255, 0, 0)'); // red
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(255, 0, 0)'); // red
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(255, 255, 0)'); // yellow
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)'); // unset
      },
    );
    test(
      'config-css-selector-false-multi-level-selector',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        const target = page.locator('#target');
        await expect(target).toHaveCSS(
          'background-color',
          'rgb(255, 192, 203)',
        ); // pink
      },
    );
    test(
      'config-css-selector-false-remove-all',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)'); // unset
      },
    );
    test(
      'config-css-selector-false-remove-css-and-reuse-css',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(255, 255, 0)'); // yellow
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(255, 255, 0)'); // yellow
      },
    );
    test(
      'config-css-selector-false-remove-css-and-style-collapsed',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(255, 255, 0)'); // yellow
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
      },
    );
    test(
      'config-css-selector-false-remove-inline-style-and-reuse-css',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(255, 0, 0)'); // red
        await target.click();
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
      },
    );
    test(
      'config-css-selector-false-type-selector',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(255, 255, 0)'); // yellow
        await expect(target).toHaveCSS('width', '100px');
        await expect(target).toHaveCSS('height', '100px');
      },
    );
    test(
      'config-splitchunk-single-vendor',
      async ({ page }, { title }) => {
        test.skip(true, 'incorrectly implemented test case');
        await goto(page, title, undefined, true);
        await wait(1500);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
      },
    );
    test(
      'config-splitchunk-split-by-experience',
      async ({ page }, { title }) => {
        test.skip(isSSR, 'incorrectly implemented test case');
        await goto(page, title, undefined, true);
        await wait(1500);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
      },
    );
    test(
      'config-splitchunk-split-by-module',
      async ({ page }, { title }) => {
        test.skip(isSSR, 'incorrectly implemented test case');
        await goto(page, title, undefined, true);
        await wait(1500);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
      },
    );

    test('config-mode-dev-with-all-in-one', async ({ page }, { title }) => {
      test.fixme(isSSR, 'implement dev mode for SSR');
      await goto(page, title, undefined, true);
      await wait(100);
      const target = page.locator('#target');
      await target.click();
      await wait(100);
      await expect(await backgroundColorOf(target)).toBe(GREEN);
      await target.click();
      await wait(100);
      await expect(await backgroundColorOf(target)).toBe(PINK);
    });

    test(
      'config-css-default-overflow-visible-unset',
      async ({ page }, { title }) => {
        await goto(page, title);
        await diffScreenShot(
          page,
          title,
          'index',
        );
      },
    );

    test(
      'config-mixed-01',
      async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        const target = page.locator('#target');
        await expect(target).toHaveCSS('background-color', 'rgb(0, 128, 0)'); // green
      },
    );
  });

  test.describe('elements', () => {
    test.describe('lynx-view', () => {
      const elementName = 'lynx-view';
      test('lynx-view styles are included in its shadow root', async ({ page }) => {
        await goto(page, 'basic-element-lynx-view-not-auto');
        await wait(100);
        // The view's own box in the page and the card's 100% view inside it.
        const box = await page.locator(viewTag()).evaluate((view) => {
          const { x, y, width, height } = view.getBoundingClientRect();
          return { x, y, width, height };
        });
        expect(box).toEqual({ x: 0, y: 0, width: viewWidth(page), height: 0 });
        await expectBoxes(page, {
          [`${viewTag()} [part="page"] > *`]: {
            x: 0,
            y: 0,
            width: viewWidth(page),
            height: 0,
          },
        });
      });
      test('basic-element-lynx-view-not-auto', async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await page.evaluate(() => {
          document.querySelector(lynxViewTag)!.removeAttribute('height');
          document.querySelector(lynxViewTag)!.removeAttribute('weight');
          document.querySelector(lynxViewTag)!.setAttribute(
            'style',
            'display:flex; width: 100vw; height: 100vh',
          );
        });
        await wait(200);
        await diffScreenShot(
          page,
          elementName,
          title,
        );
      });
    });
    test.describe('view', () => {
      const elementName = 'view';
      test(
        'basic-element-view-border-style-default',
        async ({ page }, { title }) => {
          await goto(page, title);
          await diffScreenShot(page, elementName, title);
        },
      );
    });
    test.describe('text', () => {
      test('basic-element-text-nest-text', async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await diffScreenShot(page, 'text', 'nest-text');
      });

      test('basic-element-text-baseline', async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await diffScreenShot(page, 'text', 'baseline');
      });

      test('basic-element-text-extra-font-family', async ({ page }, {
        title,
      }) => {
        await goto(page, title);
        await page.evaluate(async () => {
          await document.fonts.load(
            '18px "Press Start 2P E2E"',
            'EXTRA FONT 0123',
          );
          await document.fonts.ready;
        });
        await wait(100);
        await diffScreenShot(page, 'text', 'extra-font-family');
      });

      test('basic-element-text-nest-image', async ({ page }, { title }) => {
        await goto(page, title);
        await wait(500); // for image loading
        await diffScreenShot(page, 'text', 'nest-image');
      });

      test('basic-element-text-nest-view', async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await diffScreenShot(page, 'text', 'nest-view');
      });

      test(
        'basic-element-text-text-with-linear-gradient',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(100);
          await diffScreenShot(
            page,
            'text',
            'linear-gradient',
            'gradient-text',
          );
        },
      );
      test('basic-element-text-with-new-line', async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await diffScreenShot(page, 'text', 'raw-text-new-line');
      });
      test.describe('basic-element-text-text-selection', () => {
        const title = 'basic-element-text-text-selection';

        test('selection-true-boolean-flatten-false', async ({ page, browserName }) => {
          await goto(page, title);
          if (browserName === 'webkit') {
            test.skip(
              true,
              'the selection status cannot be screenshot on webkit',
            );
          } else {
            await page
              .getByText('text-selection-true-boolean-flatten-false')
              .first()
              .selectText();
          }
          await wait(1000);
          await diffScreenShot(
            page,
            'text',
            'text-selection',
            'text-selection-true-boolean-flatten-false',
            {
              threshold: 0.1,
              fullPage: false,
            },
          );
        });

        test('text-selection-true-string-flatten-false', async ({ page }) => {
          await goto(page, title);
          await page
            .getByText('text-selection-true-string-flatten-false')
            .first()
            .selectText();
          await wait(1000);
          await diffScreenShot(
            page,
            'text',
            'text-selection',
            'text-selection-true-string-flatten-false',
          );
        });

        test('text-selection-false-string-flatten-false', async ({ page, browserName }) => {
          test.skip(browserName === 'firefox', 'firefox headless issue');
          await goto(page, title);
          await page
            .getByText('text-selection-false-string-flatten-false')
            .first()
            .selectText();
          await wait(1000);
          await diffScreenShot(
            page,
            'text',
            'text-selection',
            'text-selection-false-string-flatten-false',
          );
        });

        test('text-selection-false-boolean-flatten-false', async ({ page, browserName }) => {
          test.skip(browserName === 'firefox', 'firefox headless issue');
          await goto(page, title);
          await page
            .getByText('text-selection-false-boolean-flatten-false')
            .first()
            .selectText();
          await wait(1000);
          await diffScreenShot(
            page,
            'text',
            'text-selection',
            'text-selection-false-boolean-flatten-false',
          );
        });
      });

      test(
        'basic-element-text-bindselectionchange',
        async ({ page }, { title }) => {
          await goto(page, title);
          const inlineText = page.locator('#inline-target');
          await expect(inlineText).toBeAttached();
          await wait(200);
          const selectInlineText = (
            anchorOffset: number,
            focusOffset: number,
          ) =>
            inlineText.evaluate((inlineText, { anchorOffset, focusOffset }) => {
              const textNode = document.createTreeWalker(
                inlineText,
                NodeFilter.SHOW_TEXT,
              ).nextNode();
              if (!textNode) throw new Error('Missing inline text node');
              document.getSelection()?.setBaseAndExtent(
                textNode,
                anchorOffset,
                textNode,
                focusOffset,
              );
              document.dispatchEvent(new Event('selectionchange'));
            }, { anchorOffset, focusOffset });

          await selectInlineText(1, 4);

          await expect(page.locator('.text-result')).toHaveText(
            '7-10-forward',
          );
          await expect(page.locator('.inline-text-result')).toHaveText(
            '1-4-forward',
          );

          await selectInlineText(4, 1);
          await expect(page.locator('.text-result')).toHaveText(
            '7-10-backward',
          );
          await expect(page.locator('.inline-text-result')).toHaveText(
            '1-4-backward',
          );
        },
      );

      test('basic-element-text-maxline', async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await diffScreenShot(page, 'text', 'maxline');
      });

      test(
        'basic-element-text-maxlength',
        async ({ page, browserName }, { title }) => {
          await goto(page, title);
          await wait(100);
          await diffScreenShot(page, 'text', 'maxlength');
        },
      );

      test(
        'basic-element-text-tail-color-convert',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(100);
          await diffScreenShot(page, 'text', 'tail-color-convert');
        },
      );

      test('basic-element-text-display-none', async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await diffScreenShot(page, 'text', 'display-none');
      });

      test(
        'basic-element-text-dynamic-text-style-update',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(100);
          await diffScreenShot(page, 'text', title, 'initial');
          await page.getByTestId('updateStyle').click();
          await diffScreenShot(
            page,
            'text',
            title,
            'updated',
          );
        },
      );

      test(
        'basic-element-text-linear-gradient-color',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(100);
          await diffScreenShot(page, 'text', 'linear-gradient-color');
          // Note that the color:linear-gradient() could be inherited on Android
          // TODO: fix this issue.
        },
      );

      test('basic-element-text-bindlayout', async ({ page }, { title }) => {
        await goto(page, title);
        const result = page.locator('#detail');
        await expect(result).toHaveText(/lineCount/);
        const detail = JSON.parse((await result.textContent())!);
        // web-core-wasm, default pending a ruling: it gives native's detail,
        // which has the text's `size` too.
        expect(Object.keys(detail).sort()).toEqual([
          'lineCount',
          'lines',
          ...(isWebCoreWasm(test.info()) ? ['size'] : []),
        ]);
        expect(detail.lineCount).toBeGreaterThan(1);
        expect(detail.lines).toHaveLength(detail.lineCount);
        for (const line of detail.lines) {
          expect(line).toEqual({
            start: expect.any(Number),
            end: expect.any(Number),
            ellipsisCount: 0,
          });
        }
        expect(detail.lines[0].start).toBe(0);
        expect(detail.lines.at(-1).end).toBe(
          'bind-layout-a-long-long-string'.length,
        );
      });

      test(
        'basic-element-text-maxline-with-setData',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(1500);
          await diffScreenShot(page, 'text/maxline-with-setData', 'index');
        },
      );

      test(
        'basic-element-text-set-native-props-text',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(500);
          const count = (await page.getByText('the count is:1').count())
            + (await await page.getByText('the count is:2').count());
          expect(count).toBe(1);
        },
      );

      test('basic-element-text-set-native-props-with-maxlength', async ({
        page,
      }, { title }) => {
        await goto(page, title);
        await wait(200);
        await diffScreenShot(
          page,
          'text/set-native-props-with-maxlength',
          'index',
        );
      });

      test(
        'basic-element-text-set-native-props-text-do-not-change-inline-text',
        async ({
          page,
        }, { title }) => {
          await goto(page, title);
          await wait(500);
          let count = await page.getByText('hello').count();
          expect(count).toBe(1);
          count = await page.getByText('--').count();
          expect(count).toBe(1);
          count = await page.getByText('world').count();
          expect(count).toBe(1);
        },
      );

      test(
        'basic-element-text-set-native-props-with-setData',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(300);
          // --initialtextinitial
          let count = await page.getByText('--').count();
          expect(count).toBe(1);
          count = await page.getByText('initial').count();
          expect(count).toBeGreaterThanOrEqual(1);
          await page.locator('#target').click();
          await wait(100);
          // nativeTextinitialtextinitial
          // -- -> nativeText
          count = await page.getByText('nativeText').count();
          expect(count).toBe(1);
          count = await page.getByText('initial').count();
          expect(count).toBeGreaterThanOrEqual(1);
          count = await page.getByText('--').count();
          expect(count).toBe(0);
          await page.locator('#target').click();
          await wait(100);
          // nativeTexthellotexthello
          count = await page.getByText('nativeText').count();
          expect(count).toBe(1);
          count = await page.getByText('hello').count();
          expect(count).toBeGreaterThanOrEqual(1);
          count = await page.getByText('initial').count();
          expect(count).toBe(0);
          await page.locator('#target').click();
          await wait(100);
          // 2ndNativeTexthellotexthello
          count = await page.getByText('2ndNative').count();
          expect(count).toBe(1);
          count = await page.getByText('hello').count();
          expect(count).toBeGreaterThanOrEqual(1);
          await page.locator('#target').click();
          await wait(100);
          // 2ndNativeworldtextworld
          count = await page.getByText('2ndNative').count();
          expect(count).toBe(1);
          count = await page.getByText('world').count();
          expect(count).toBeGreaterThanOrEqual(1);
        },
      );

      test('basic-element-text-word-break', async ({ page }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, 'text', 'word-break');
      });

      test('basic-element-text-color', async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await diffScreenShot(page, 'text', 'basic-element-text-color');
      });
    });
    test.describe('image', () => {
      test('basic-element-image-src', async ({ page }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, 'image', title);
      });
      test('basic-element-image-placeholder', async ({ page }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, 'image', 'placeholder');
      });

      test('basic-element-image-auto-size', async ({ page }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, 'image', 'auto-size', undefined, {
          fullPage: true,
        });
      });

      test(
        'basic-element-image-auto-size-with-padding',
        async ({ page }, { title }) => {
          await goto(page, title);
          await diffScreenShot(
            page,
            'image',
            'auto-size-with-padding',
            undefined,
            {
              fullPage: true,
            },
          );
        },
      );

      test(
        'basic-element-image-support-tap-event',
        async ({ page }, { title }) => {
          await goto(page, title);
          await page.locator('#img').first().click();
          await wait(100);
          expect(await page.locator('#result').getAttribute('class'))
            .toStrictEqual(
              'success',
            );
        },
      );

      test(
        'basic-element-image-border-radius',
        async ({ page }, { title }) => {
          await goto(page, title);
          await diffScreenShot(page, 'image', 'border-radius');
        },
      );
    });
    test.describe('x-blur-view', () => {
      const elementName = 'x-blur-view';
      test(
        'basic-element-x-blur-view-blur-radius',
        async ({ page, browserName }, { title }) => {
          test.skip(
            browserName !== 'chromium',
            'only chrome can show the blurred image in screenshot',
          );
          await goto(page, title);
          await diffScreenShot(page, elementName, title);
        },
      );
      test(
        'basic-element-x-blur-view-default',
        async ({ page, browserName }, { title }) => {
          test.skip(
            browserName !== 'chromium',
            'only chrome can show the blurred image in screenshot',
          );
          await goto(page, title);
          await diffScreenShot(page, elementName, title);
        },
      );
    });
    test.describe('x-foldview-ng', () => {
      const elementName = 'x-foldview-ng';
      test(
        'basic-element-x-foldview-ng-method-setFoldExpanded',
        async ({ page }, {
          title,
        }) => {
          await goto(page, title);
          await diffScreenShot(page, elementName, title, 'initial');
          await page.locator('#tap').click();
          await diffScreenShot(
            page,
            elementName,
            title,
            'should-be-scrolled-by-method',
          );
        },
      );
      test(
        'basic-element-x-foldview-ng-method-setFoldExpanded-overflow',
        async ({ page }, {
          title,
        }) => {
          await goto(page, title);
          await page.locator('#tap').click();
          await wait(100);
          // the header is 400px and the toolbar is 200px, so the foldview can
          // only be scrolled by 200px however large the requested offset is
          const scrollTop = await page.locator('#foldview').evaluate((
            element,
          ) => element.scrollTop);
          expect(scrollTop).toBe(200);
        },
      );
      test(
        'basic-element-x-foldview-ng-header-width',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(100);
          // the header is out of flow, it still has to fill the foldview
          await expect(page.locator('#header')).toHaveCSS('width', '300px');
        },
      );
    });
    test.describe('svg', () => {
      test('basic-element-svg-bindload', async ({ page }, { title }) => {
        test.skip(isSSR, 'the event is ignored in SSR');
        await goto(page, title);
        await expect(
          await page.locator('#result'),
        ).toHaveCSS(
          'background-color',
          'rgb(0, 128, 0)',
        );
      });

      test('basic-element-svg-hex-color', async ({ page }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, 'svg', 'hex-color');
      });

      test('basic-element-svg-utf8', async ({ page }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, 'svg', 'utf8');
      });

      test('basic-element-svg-with-css', async ({ page }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, 'svg', 'with-css');
      });

      test('basic-element-svg-with-position', async ({ page }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, 'svg', 'with-position');
      });

      test(
        'basic-element-svg-background-image',
        async ({ page }, { title }) => {
          await goto(page, title);
          await diffScreenShot(page, 'svg', 'background-image');
        },
      );
    });
    test.describe('scroll-view', () => {
      const elementName = 'scroll-view';
      test('basic-element-scroll-view-fixed', async ({ page }, { title }) => {
        await goto(page, title);
        await diffScreenShot(
          page,
          elementName,
          title,
          'initial',
        );
      });

      test(
        'basic-element-scroll-view-scrollable',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(100);

          const testScrollable = async (
            selector: string,
            layoutDirection: 'x' | 'y',
            xScrollable: boolean,
            yScrollable: boolean,
          ) => {
            // Chrome 160 computes `clip` where Playwright's own browsers compute
            // `hidden`.
            const notScrollable = /^(hidden|clip)$/;
            const locator = page.locator(selector);
            await expect(locator).toHaveCSS(
              'overflow-x',
              xScrollable ? 'scroll' : notScrollable,
            );
            await expect(locator).toHaveCSS(
              'overflow-y',
              yScrollable ? 'scroll' : notScrollable,
            );
            // The view's two items are side by side or one below the other. Each
            // try reads both boxes, since a font that loads late moves the view.
            await expect(async () => {
              const first = (await boxInView(page, `${selector} .first`))!;
              const second = (await boxInView(page, `${selector} .second`))!;
              expect(second.x - first.x)
                .toBeCloseTo(layoutDirection === 'x' ? 20 : 0, 0);
              expect(second.y - first.y)
                .toBeCloseTo(layoutDirection === 'x' ? 0 : 20, 0);
            }).toPass({ timeout: 5000 });
          };

          // horizontal layout(x), only when scroll-x is explicitly set as true
          await testScrollable('#scrollX', 'x', true, false);
          await testScrollable('#scrollXY', 'x', true, false);
          await testScrollable('#scrollXYFalse', 'x', true, false);

          // vertical layout(y)
          // await testScrollable('#scrollNoXNoY', 'y', false, true); //UB
          await testScrollable('#scrollYFalse', 'y', false, true);

          await testScrollable('#scrollY', 'y', false, true);
          // await testScrollable('#scrollXFalse', 'y', false, true); // UB
          await testScrollable('#scrollXFalseY', 'y', false, true);
          // await testScrollable('#scrollXFalseYFalse', 'y', false, true); // UB

          await page.locator('.toggle-scroll').click();
          await wait(50);
          await testScrollable('#scrollX', 'x', false, false);
          await testScrollable('#scrollY', 'y', false, false);
          await testScrollable('#scrollXY', 'x', false, false);
        },
      );

      test(
        'basic-element-scroll-view-event-scroll',
        async ({ page, browserName, context }, {
          title,
        }) => {
          test.skip(browserName !== 'chromium', 'not support CDPsession');
          const lastEvent = cardEvents(page);
          await goto(page, title);
          await wait(300);
          const cdpSession = await context.newCDPSession(page);
          await swipe(cdpSession, {
            x: 100,
            y: 300,
            xDistance: 0,
            yDistance: -100,
          });
          await wait(100);
          const eventDetails = await lastEvent();
          expect(eventDetails.type).toBe('scroll');
          expect(eventDetails.detail.scrollTop).not.toBe(undefined);
          expect(eventDetails.detail.scrollLeft).not.toBe(undefined);
          expect(eventDetails.detail.scrollHeight).not.toBe(undefined);
          expect(eventDetails.detail.scrollWidth).not.toBe(undefined);
        },
      );

      test(
        'basic-element-scroll-view-event-scrollend',
        async ({ page, browserName, context }, {
          title,
        }) => {
          const lastEvent = cardEvents(page);
          await goto(page, title);
          await wait(300);
          await scroller(page, 'scroll-view').evaluate((element) => {
            element.scrollTop = 200;
          });
          await wait(200);
          const eventDetails = await lastEvent();
          expect(eventDetails.type).toBe('scrollend');
          expect(eventDetails.detail.scrollTop).not.toBe(undefined);
          expect(eventDetails.detail.scrollLeft).not.toBe(undefined);
          expect(eventDetails.detail.scrollHeight).not.toBe(undefined);
          expect(eventDetails.detail.scrollWidth).not.toBe(undefined);
        },
      );

      test('basic-element-scroll-view-event-scrolltoupper', async ({
        page,
        browserName,
        context,
      }, { title }) => {
        test.skip(browserName !== 'chromium', 'not support CDPsession');
        const lastEvent = cardEvents(page);
        await goto(page, title);
        const cdpSession = await context.newCDPSession(page);
        await swipe(cdpSession, {
          x: 100,
          y: 300,
          xDistance: 0,
          yDistance: -200,
        });
        await wait(200);
        await swipe(cdpSession, {
          x: 100,
          y: 100,
          xDistance: 0,
          yDistance: 200,
        });
        await wait(600);
        const eventDetails = await lastEvent();
        expect(eventDetails.type).toBe('scrolltoupper');
        expect(eventDetails.detail.scrollTop).not.toBe(undefined);
        expect(eventDetails.detail.scrollLeft).not.toBe(undefined);
        expect(eventDetails.detail.scrollHeight).not.toBe(undefined);
        expect(eventDetails.detail.scrollWidth).not.toBe(undefined);
      });

      test('basic-element-scroll-view-event-scrolltolower', async ({
        page,
        browserName,
        context,
      }, { title }) => {
        test.skip(browserName !== 'chromium', 'not support CDPsession');
        const lastEvent = cardEvents(page);
        await goto(page, title);
        const cdpSession = await context.newCDPSession(page);
        await swipe(cdpSession, {
          x: 100,
          y: 500,
          xDistance: 0,
          yDistance: -450,
        });
        await wait(100);
        await swipe(cdpSession, {
          x: 100,
          y: 500,
          xDistance: 0,
          yDistance: -450,
        });
        await wait(100);
        const eventDetails = await lastEvent();
        expect(eventDetails.type).toBe('scrolltolower');
        expect(eventDetails.detail.scrollTop).not.toBe(undefined);
        expect(eventDetails.detail.scrollLeft).not.toBe(undefined);
        expect(eventDetails.detail.scrollHeight).not.toBe(undefined);
        expect(eventDetails.detail.scrollWidth).not.toBe(undefined);
      });

      test(
        'basic-element-scroll-view-scroll-to-index',
        async ({ page }, { title }) => {
          await goto(page, title);
          await diffScreenShot(page, title, 'green-blue');
        },
      );
    });
    test.describe('x-viewpager-ng', () => {
      const elementName = 'x-viewpager-ng';
      test('basic-element-x-viewpager-ng-allow-horizontal-gesture', async ({
        page,
        browserName,
        context,
      }, { title }) => {
        test.skip(browserName !== 'chromium', 'cannot swipe');
        await goto(page, title);
        await wait(100);
        await diffScreenShot(
          page,
          elementName,
          title,
          'initial',
        );
        const cdpSession = await context.newCDPSession(page);
        await swipe(cdpSession, {
          x: 100,
          y: 50,
          xDistance: 200,
          yDistance: 0,
        });
        await diffScreenShot(
          page,
          elementName,
          title,
          'swipe-not-change',
        );
      });
      test(
        'basic-element-x-viewpager-ng-bindchange',
        async ({ page, browserName, context }, {
          title,
        }) => {
          test.skip(browserName !== 'chromium', 'cannot swipe');
          await goto(page, title);
          await wait(100);
          const cdpSession = await context.newCDPSession(page);
          const eventDetails: any[] = [];
          page.on('console', async (msg) => {
            eventDetails.push(await msg.args()[0]!.jsonValue());
          });
          await swipe(cdpSession, {
            x: 300,
            y: 50,
            xDistance: -250,
            yDistance: 0,
          });
          await wait(1000);
          const lastEvent = eventDetails.pop();
          expect(lastEvent.index).toBe(1);
          expect(lastEvent.isDragged).not.toBe(undefined);
        },
      );
      test('basic-element-x-viewpager-ng-bindoffsetchange', async ({
        page,
        browserName,
        context,
      }, { title }) => {
        test.skip(browserName !== 'chromium', 'cannot swipe');
        await wait(100);
        await goto(page, title);
        await wait(100);
        const cdpSession = await context.newCDPSession(page);
        const offsets: any[] = [];
        page.on('console', async (msg) => {
          offsets.push(offsets);
        });
        await swipe(cdpSession, {
          x: 300,
          y: 50,
          xDistance: -250,
          yDistance: 0,
        });
        await wait(1000);

        expect(offsets.length).toBeGreaterThan(0);
      });
      test(
        'basic-element-x-viewpager-ng-exposure',
        async ({ page, browserName, context }, {
          title,
        }) => {
          test.skip(browserName !== 'chromium', 'cannot swipe');
          test.fixme(isSSR, 'SSR does not support exposure');
          await goto(page, title);
          await wait(100);
          const cdpSession = await context.newCDPSession(page);
          await swipe(cdpSession, {
            x: 300,
            y: 200,
            xDistance: -200,
            yDistance: 0,
          });
          await wait(1000);
          await diffScreenShot(page, elementName, title, 'exposure-1');
          await swipe(cdpSession, {
            x: 50,
            y: 200,
            xDistance: 200,
            yDistance: 0,
          });
          await wait(1000);
          await diffScreenShot(page, elementName, title, 'exposure-2');
        },
      );
      test(
        'basic-element-x-viewpager-ng-method-selecttab',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(100);
          await diffScreenShot(
            page,
            elementName,
            title,
            'initial',
          );
          await scroller(page, 'x-viewpager-ng').click();
          await diffScreenShot(
            page,
            elementName,
            title,
            'selecttab-1-green',
          );
        },
      );
      test(
        'basic-element-x-viewpager-ng-select-index',
        async ({ page }, { title }) => {
          await keepCardScopes(page);
          await goto(page, title);
          await diffScreenShot(
            page,
            elementName,
            title,
            'select-index',
          );
          await setCardAttribute(page, 'x-viewpager-ng', 'select-index', '3');
          await wait(1000);
          await diffScreenShot(
            page,
            elementName,
            title,
            'select-index-change',
          );
        },
      );
      test(
        'basic-element-x-viewpager-ng-item-position-absolute',
        async ({ page }, { title }) => {
          await goto(page, title);
          await diffScreenShot(
            page,
            elementName,
            title,
            'select-index',
          );
        },
      );
      test(
        'basic-element-x-viewpager-ng-bindchange-select-tab',
        async ({ page, browserName }, { title }) => {
          let changeCalledCount = 0;
          let currentIndex = 0;
          await page.on('console', async (msg) => {
            const event = await msg.args()[0]?.evaluate((e) => {
              return {
                type: e.type,
                current: e.detail?.index,
              };
            });
            if (!event) {
              return;
            }
            if (event.type === 'change') {
              changeCalledCount++;
              currentIndex = event.current;
            }
          });
          await goto(page, title);
          await wait(1000);

          await page.getByTestId('last').click();
          await wait(1000);
          expect(changeCalledCount).toBe(1);
          if (browserName !== 'webkit') {
            expect(currentIndex).toBe(5);
          }
          await page.getByTestId('first').click();
          await wait(1000);
          expect(changeCalledCount).toBe(2);
          if (browserName !== 'webkit') {
            expect(currentIndex).toBe(0);
          }
        },
      );
    });

    test.describe('x-input', () => {
      // input/placeholder test-case start
      test('basic-element-x-input-placeholder', async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await diffScreenShot(page, 'x-input', 'placeholder');
      });
      // input/placeholder test-case end
      test(
        'basic-element-x-input-placeholder-pseudo-element',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(100);
          await diffScreenShot(page, 'x-input', 'placeholder-pseudo-element');
        },
      );

      // input/type test-case start
      test('basic-element-x-input-type', async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await diffScreenShot(page, 'x-input', 'type');
      });
      // input/type test-case end

      // input/blur test-case start
      test('basic-element-x-input-blur', async ({ page }, { title }) => {
        await goto(page, title);
        await page.locator('.blur').click();
        await wait(100);
        const result = await page.locator('.result').first().innerText();
        await diffScreenShot(page, 'x-input', 'blur');
      });
      // input/blur test-case end

      // input/focus test-case start
      test(
        'basic-element-x-input-focus',
        async ({ page, browserName }, { title }) => {
          test.skip(browserName === 'firefox', 'flaky');
          await goto(page, title);
          await wait(100);
          await page.locator('.focus').click({ force: true });
          await expect(page.locator('.result').first()).toHaveText(
            'bindfocus',
          );
        },
      );
      // input/focus test-case end

      // input/bindfocus test-case start
      test('basic-element-x-input-bindfocus', async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await page.locator('input').click({ force: true });
        await wait(100);
        const result = await page.locator('.result').first().innerText();
        expect(result).toBe('bindfocus');
      });
      // input/bindfocus test-case end

      // input/bindconfirm test-case start
      test('basic-element-x-input-bindconfirm', async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await page.locator('input').press('Enter');
        await wait(100);
        const result = await page.locator('.result').first().innerText();
        expect(result).toBe('bindconfirm');
      });
      // input/bindconfirm test-case end

      // input/bindinput test-case start
      test('basic-element-x-input-bindinput', async ({ page }, { title }) => {
        await goto(page, title);
        const input = page.locator('input');
        const result = page.locator('.result').first();

        // Firefox CI can be slower to finish mounting/binding handlers; wait for initial render first.
        await expect(input).toBeVisible();
        await expect(input).toHaveValue('bindinput');

        await input.press('Enter');
        await input.fill('foobar');
        await expect(result).toHaveText('foobar-6-6');
      });
      // input/bindinput test-case start for <input>
      test('basic-element-input-bindinput', async ({ page }, { title }) => {
        await goto(page, title);
        await page.locator('input').press('Enter');
        await wait(200);
        await page.locator('input').fill('foobar');
        await wait(200);
        const result = await page.locator('.result').first().innerText();
        expect(result).toBe('foobar-6-6');
      });
      // input/bindinput test-case start for <x-input-ng>
      test(
        'basic-element-x-input-ng-bindinput',
        async ({ page }, { title }) => {
          await goto(page, title);
          await page.locator('input').press('Enter');
          await wait(200);
          await page.locator('input').fill('foobar');
          await wait(200);
          const result = await page.locator('.result').first().innerText();
          expect(result).toBe('foobar-6-6');
        },
      );
      // input/bindinput test-case end
      test(
        'basic-element-x-input-getValue',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(200);
          let val = false;
          let selectionBegin = false;
          let selectionEnd = false;
          await page.on('console', async (msg) => {
            const event = await msg.args()[0]?.evaluate((e) => ({
              ...e,
            }));
            if (!event) return;
            if (event.value === 'hello') {
              val = true;
            }
            if (event.selectionBegin === 2) {
              selectionBegin = true;
            }
            if (event.selectionEnd === 5) {
              selectionEnd = true;
            }
          });
          await control(page, 'input').evaluate((element) => {
            const inputDom = element as HTMLInputElement;
            inputDom.focus();
            inputDom.setSelectionRange(2, 5);
            document.querySelector(lynxViewTag)?.shadowRoot
              ?.querySelector(
                '#target',
              )?.click();
          });
          await wait(200);
          expect(val).toBe(true);
          expect(selectionBegin).toBe(true);
          expect(selectionEnd).toBe(true);
        },
      );
      test(
        'basic-element-x-input-bindselection',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(200);
          await control(page, 'input').evaluate((element) => {
            const inputDom = element as HTMLInputElement;
            inputDom.focus();
            inputDom.setSelectionRange(2, 5);
          });
          await expect(page.locator('.result').first()).toHaveText('2-5');
        },
      );
      test(
        'basic-element-x-input-input-filter',
        async ({ page }, { title }) => {
          await goto(page, title);
          await page.locator('input').press('Enter');
          await wait(200);
          await page.locator('input').fill('foobar!@#)');
          await wait(200);
          const result = await page.locator('.result').first().innerText();
          expect(result).toBe('foobar');
        },
      );
    });
    test.describe('x-overlay-ng', () => {
      test('basic-element-x-overlay-ng-demo', async ({ page }, { title }) => {
        test.fixme(isSSR, 'flaky');
        await goto(page, title);
        await wait(200);
        await diffScreenShot(page, 'x-overlay-ng/demo', '', 'initial');
        await wait(100);
        await page.mouse.click(10, 10);
        await wait(100);
        await diffScreenShot(page, 'x-overlay-ng/demo', '', 'show-dialog');
        await wait(100);
        await page.mouse.click(200, 50);
        await wait(100);
        await diffScreenShot(
          page,
          'x-overlay-ng/demo',
          '',
          'click-wrapper-dom-hide-dialog',
        );
      });
      test(
        'basic-element-x-overlay-ng-playground-test-1',
        async ({ page }) => {
          await goto(page, 'basic-element-x-overlay-ng-playground-test');
          await wait(200);
          await page.locator('#toggleModal1').click();
          await wait(50);
          await diffScreenShot(
            page,
            'x-overlay-ng/playground-test-1',
            '',
            'click-button-1',
            {
              clip: {
                x: 0,
                y: 0,
                width: 500,
                height: 300,
              },
            },
          );
          await page.mouse.click(63, 200);
          await wait(50);
          await diffScreenShot(
            page,
            'x-overlay-ng/playground-test-1',
            '',
            'click-overlay-content-do-not-through',
            {
              clip: {
                x: 0,
                y: 0,
                width: 500,
                height: 300,
              },
            },
          );
          await page.mouse.click(300, 200);
          await wait(50);
          await diffScreenShot(
            page,
            'x-overlay-ng/playground-test-1',
            '',
            'click-overlay-out-of-content-to-trigger-bottom-button',
            {
              clip: {
                x: 0,
                y: 0,
                width: 500,
                height: 300,
              },
            },
          );
          expect(
            await page.getByText('on Show').count(),
            'to have one on show event',
          ).toBe(1);
        },
      );
      test(
        'basic-element-x-overlay-ng-playground-test-2',
        async ({ page, browserName }) => {
          await goto(page, 'basic-element-x-overlay-ng-playground-test');
          await wait(200);
          await page.locator('#toggleModal2').click();
          await wait(50);
          await diffScreenShot(
            page,
            'x-overlay-ng/playground-test-2',
            '',
            'click-button-2',
          );
          if (browserName === 'webkit') {
            await page.mouse.click(40, 600);
            await wait(50);
          } else {
            await page.mouse.click(20, 700);
            await wait(50);
          }
          await diffScreenShot(
            page,
            'x-overlay-ng/playground-test-2',
            '',
            'click-close-button-in-overlay',
            {
              clip: {
                x: 0,
                y: 0,
                width: 200,
                height: 100,
              },
            },
          );
        },
      );
      test(
        'basic-element-x-overlay-ng-playground-test-3',
        async ({ page, browserName }) => {
          await goto(page, 'basic-element-x-overlay-ng-playground-test');
          await wait(200);
          await page.locator('#toggleModal3').click();
          await wait(50);
          await diffScreenShot(
            page,
            'x-overlay-ng/playground-test-3',
            '',
            'click-button-3',
            {
              clip: {
                x: 0,
                y: 450,
                width: 100,
                height: 100,
              },
            },
          );
          await page.mouse.click(100, 400); // click backdrop
          await wait(50);
          expect(
            await page.getByText('on Show').count(),
            'to have one on show event',
          ).toBe(1);
          expect(
            await page.getByText('on dismiss').count(),
            'to have one on dismiss event',
          ).toBe(1);
        },
      );
      test('basic-element-x-overlay-ng-playground-test-4-has-backdrop', async ({ page, browserName }) => {
        await goto(page, 'basic-element-x-overlay-ng-playground-test');
        await page.mouse.click(0, 0); // webkit needs this
        await wait(200);
        await page.locator('#toggleModal4').click({ force: true });
        await wait(50);
        await diffScreenShot(
          page,
          'x-overlay-ng/playground-test-4-has-backdrop',
          '',
          'click-button-4',
          {
            clip: {
              x: 0,
              y: 0,
              width: 100,
              height: 100,
            },
          },
        );
        await page.mouse.click(100, 330);
        await wait(100);
        await diffScreenShot(
          page,
          'x-overlay-ng/playground-test-4-has-backdrop',
          '',
          'click-button-4-again-will-handle-by-backdrop',
          {
            clip: {
              x: 0,
              y: 0,
              width: 100,
              height: 100,
            },
          },
        );
        await page.mouse.click(50, 50);
        await wait(50);
        await diffScreenShot(
          page,
          'x-overlay-ng/playground-test-4-has-backdrop',
          '',
          'click-close-button-to-close-overlay',
          {
            clip: {
              x: 0,
              y: 0,
              width: 100,
              height: 100,
            },
          },
        );
      });
      test(
        'basic-element-x-overlay-ng-counter-test2-could-show-all',
        async ({ page, browserName }, {
          title,
        }) => {
          test.skip(browserName === 'webkit', 'flaky');
          await goto(page, 'basic-element-x-overlay-ng-counter-test2');
          await wait(200);
          // y position
          const close = 350;
          const btn0 = 400;
          const btn1 = 450;
          const btn2 = 500;
          const btn3 = 550;
          for (const btnY of [btn0, btn1, btn2, btn3]) {
            await wait(100);
            await page.mouse.click(300, btnY);
          }
          await wait(1500);
          await diffScreenShot(
            page,
            'x-overlay-ng/counter-test2-could-show-all',
            '',
            'could-open-all-4',
            {
              clip: {
                x: 0,
                y: 260,
                width: 300,
                height: 200,
              },
            },
          );
          await page.mouse.click(300, close);
          await wait(1500);
          await diffScreenShot(
            page,
            'x-overlay-ng/counter-test2-could-show-all',
            '',
            'could-close-all-4',
            {
              clip: {
                x: 0,
                y: 300,
                width: 15,
                height: 200,
              },
              maxDiffPixelRatio: 0,
            },
          );
        },
      );
      test(
        'basic-element-x-overlay-ng-counter-test2-event-correct',
        async ({ page, browserName }, {
          title,
        }) => {
          test.skip(browserName === 'webkit', 'blank view');
          await goto(page, 'basic-element-x-overlay-ng-counter-test2');
          await wait(200);
          await wait(300);
          // y position
          const close = 350;
          const btn0 = 380;
          const btn1 = 450;
          const btn2 = 500;
          const btn3 = 550;

          await page.mouse.click(300, btn0);
          await wait(50);
          await page.mouse.click(50, 300);
          await wait(50);
          await page.mouse.click(300, btn0);
          await wait(50);
          expect(await page.getByText('目前计数为 1').count()).toBe(1);

          await page.mouse.click(300, btn1);
          await wait(50);
          await page.mouse.click(50, 300);
          await wait(50);
          await page.mouse.click(300, btn1);
          await wait(50);
          expect(await page.getByText('目前计数为 3').count()).toBe(1);

          await page.mouse.click(300, btn2);
          await wait(50);
          await page.mouse.click(50, 300);
          await wait(50);
          await page.mouse.click(300, btn2);
          await wait(50);
          expect(await page.getByText('目前计数为 6').count()).toBe(1);

          await page.mouse.click(300, btn3);
          await wait(50);
          await page.mouse.click(50, 270);
          await wait(50);
          await page.mouse.click(300, btn3);
          await wait(50);
          expect(await page.getByText('目前计数为 10').count()).toBe(1);
        },
      );
    });
    test.describe('x-refresh-view', () => {
      test(
        'basic-element-x-refresh-view-demo',
        async ({ page, browserName, context }, {
          title,
        }) => {
          test.skip(browserName !== 'chromium');
          await goto(page, title);
          await wait(500);
          await diffScreenShot(page, 'x-refresh-view/demo', 'initial');
          if (browserName === 'webkit') return; // cannot wheel;
          // pull down to load
          const cdpSession = await context.newCDPSession(page);
          let touchRelease = await dragAndHold(cdpSession, {
            x: 200,
            y: 500,
            xDistance: 0,
            yDistance: 100,
          });
          await diffScreenShot(page, 'x-refresh-view/demo', 'pull-down');
          await touchRelease();
          await wait(2000);
          await diffScreenShot(page, 'x-refresh-view/demo', 'pull-down-loaded');
          await wait(100);
          // pull up to load more
          touchRelease = await dragAndHold(cdpSession, {
            x: 200,
            y: 600,
            xDistance: 0,
            yDistance: -200,
          });
          await diffScreenShot(
            page,
            'x-refresh-view/demo',
            'pull-up',
            'index',
            {
              fullPage: true,
            },
          );
          await touchRelease();
          await wait(2000);
          await diffScreenShot(page, 'x-refresh-view/demo', 'pull-up-loaded');
        },
      );
    });
    test.describe('x-swiper', () => {
      test(
        'basic-element-x-swiper-indicator-dots',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(100);
          await diffScreenShot(page, 'x-swiper', 'indicator-dots', 'index', {
            animations: 'allow',
            fullPage: true,
          });
        },
      );
      test(
        'basic-element-x-swiper-indicator-color',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(100);
          await diffScreenShot(page, 'x-swiper', 'indicator-color', undefined, {
            animations: 'allow',
          });
        },
      );
      test('basic-element-x-swiper-current', async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await diffScreenShot(page, 'x-swiper', 'current-0', undefined, {
          animations: 'allow',
        });
        await page.getByTestId('swiper-1').click();
        // default duration is 500ms, add 100ms buffer time
        await wait(600);
        await diffScreenShot(page, 'x-swiper', 'current-1', undefined, {
          animations: 'allow',
        });
        await page.getByTestId('swiper-1').click();
        await wait(600);
        await diffScreenShot(page, 'x-swiper', 'current-2', undefined, {
          animations: 'allow',
        });
        await page.getByTestId('swiper-1').click();
        await wait(600);
        await diffScreenShot(page, 'x-swiper', 'current-3', undefined, {
          animations: 'allow',
        });
        await page.getByTestId('swiper-1').click();
        await wait(600);
        await diffScreenShot(page, 'x-swiper', 'current-4', undefined, {
          animations: 'allow',
        });
      });
      test(
        'basic-element-x-swiper-method-scroll-to',
        async ({ page, browserName }, { title }) => {
          test.skip(browserName == 'firefox');
          await goto(page, title);
          await wait(400);
          await diffScreenShot(page, 'x-swiper', 'scroll-to', '1', {
            animations: 'allow',
          });
          await page.locator('#swiper-1').click();
          // default duration is 500ms, add 100ms buffer time
          await wait(600);
          await diffScreenShot(page, 'x-swiper', 'scroll-to', '2', {
            animations: 'allow',
          });
          await page.locator('#swiper-1').click();
          await wait(600);
          await diffScreenShot(page, 'x-swiper', 'scroll-to', '3', {
            animations: 'allow',
          });
        },
      );
      test(
        'basic-element-x-swiper-mode-normal',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(100);
          await diffScreenShot(page, 'x-swiper', 'mode-normal', undefined, {
            animations: 'allow',
          });
          await page.getByTestId('normal').click();
          await wait(500);
          await diffScreenShot(
            page,
            'x-swiper',
            'mode-normal-last-child',
            undefined,
            { animations: 'allow' },
          );
        },
      );
      test(
        'basic-element-x-swiper-mode-carousel',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(100);
          await diffScreenShot(page, 'x-swiper', 'mode-carousel', undefined, {
            animations: 'allow',
          });
          await page.getByTestId('carousel').click();
          await wait(500);
          await diffScreenShot(
            page,
            'x-swiper',
            'mode-carousel-last-child',
            undefined,
            { animations: 'allow' },
          );
        },
      );
      test(
        'basic-element-x-swiper-mode-coverflow',
        async ({ page, browserName }, { title }) => {
          test.skip(
            browserName !== 'chromium',
            'do not support scroll-driven-animation',
          );
          await goto(page, title);
          await wait(200);
          await diffScreenShot(page, 'x-swiper', 'mode-coverflow', undefined, {
            animations: 'allow',
          });
          await page.getByTestId('coverflow').click();
          await wait(1000);
          await diffScreenShot(
            page,
            'x-swiper',
            'mode-coverflow-last-child',
            undefined,
            { animations: 'allow' },
          );
        },
      );
      test(
        'basic-element-x-swiper-mode-flat-coverflow',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(100);
          await diffScreenShot(
            page,
            'x-swiper',
            'mode-flat-coverflow',
            undefined,
            { animations: 'allow' },
          );
          await page.getByTestId('flat-coverflow').click();
          await wait(1000);
          await diffScreenShot(
            page,
            'x-swiper',
            'mode-flat-coverflow-last-child',
            undefined,
            { animations: 'allow' },
          );
        },
      );
      test(
        'basic-element-x-swiper-mode-carry',
        async ({ page, browserName, context }, { title }) => {
          await goto(page, title);
          await wait(100);
          await diffScreenShot(page, 'x-swiper', 'mode-carry', undefined, {
            animations: 'allow',
          });
          test.skip(browserName !== 'chromium', 'do not support cdp session');
          const cdpSession = await context.newCDPSession(page);
          await dragAndHold(cdpSession, {
            x: 300,
            y: 50,
            xDistance: -250,
            yDistance: 0,
          });
          await diffScreenShot(
            page,
            'x-swiper',
            'mode-carry-inter-state',
            undefined,
            { animations: 'allow' },
          );
        },
      );
      test(
        'basic-element-x-swiper-swiper-dynamic',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(100);
          await diffScreenShot(
            page,
            'x-swiper',
            'dynamic-status-0',
            undefined,
            {
              animations: 'allow',
            },
          );
          await page.getByTestId('swiper-1').click();
          await wait(500);
          await diffScreenShot(
            page,
            'x-swiper',
            'dynamic-status-1',
            undefined,
            {
              animations: 'allow',
            },
          );
          await page.getByTestId('swiper-1').click();
          await wait(500);
          await diffScreenShot(
            page,
            'x-swiper',
            'dynamic-status-2',
            undefined,
            {
              animations: 'allow',
            },
          );
          await page.getByTestId('swiper-0').click();
          await wait(500);
          // Firefox keeps the old scroll offset when this click changes the
          // first swiper width; Chromium/WebKit snap to the current item.
          await scrollSwiperToCurrent(page, 'swiper-0');
          await diffScreenShot(
            page,
            'x-swiper',
            'dynamic-status-3',
            undefined,
            {
              animations: 'allow',
            },
          );
          await page.getByTestId('swiper-0').click();
          await wait(500);
          await scrollSwiperToCurrent(page, 'swiper-0');
          await diffScreenShot(
            page,
            'x-swiper',
            'dynamic-status-4',
            undefined,
            {
              animations: 'allow',
            },
          );
        },
      );
      test('basic-element-x-swiper-duration', async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await page.getByTestId('swiper-1').click();
        // custom duration is 200ms, add 100ms tolerance
        await wait(300);
        await diffScreenShot(page, 'x-swiper', 'duration', 'current-1', {
          animations: 'allow',
        });
        await page.getByTestId('swiper-1').click();
        await wait(300);
        await diffScreenShot(page, 'x-swiper', 'duration', 'current-2', {
          animations: 'allow',
        });
        await page.getByTestId('duration-100').click();
        await page.getByTestId('swiper-1').click();
        await wait(200);
        await diffScreenShot(page, 'x-swiper', 'duration', 'current-3', {
          animations: 'allow',
        });
        await page.getByTestId('swiper-1').click();
        await wait(200);
        await diffScreenShot(page, 'x-swiper', 'duration', 'current-4', {
          animations: 'allow',
        });
      });
      test('basic-element-x-swiper-autoplay', async ({ page }, { title }) => {
        await goto(page, title);
        // default duration: 500, interval: 5000
        await wait(5600);
        await diffScreenShot(page, 'x-swiper', 'autoplay-5', undefined, {
          animations: 'allow',
        });
        await page.getByTestId('autoplay').click();
        await wait(5600);
        await diffScreenShot(page, 'x-swiper', 'autoplay-10', undefined, {
          animations: 'allow',
        });
        await wait(5600);
        await diffScreenShot(page, 'x-swiper', 'autoplay-15', undefined, {
          animations: 'allow',
        });
        await page.getByTestId('autoplay').click();
        await wait(5500);
        await diffScreenShot(page, 'x-swiper', 'autoplay-20', undefined, {
          animations: 'allow',
        });
      });
      test(
        'basic-element-x-swiper-interval',
        async ({ page, browserName }, { title }) => {
          test.skip(
            browserName === 'firefox',
            'diffScreenShot cost too long time in firefox',
          );
          await goto(page, title);
          await wait(5600);
          await diffScreenShot(page, 'x-swiper', 'interval-1', undefined, {
            animations: 'allow',
          });
          await page.getByTestId('interval-1000').click();
          await wait(1600);
          await diffScreenShot(page, 'x-swiper', 'interval-2', undefined, {
            animations: 'allow',
          });
          await page.getByTestId('interval-0').click();
          await wait(600);
          await diffScreenShot(page, 'x-swiper', 'interval-3', undefined, {
            animations: 'allow',
          });
        },
      );
      test(
        'basic-element-x-swiper-circular-normal',
        async ({ page, browserName }, { title }) => {
          await goto(page, title);
          await wait(1000);
          await diffScreenShot(page, 'x-swiper', 'circular/normal', 'index');
          await page.getByTestId('next').click();
          await wait(2000);
          await diffScreenShot(page, 'x-swiper', 'circular/normal', 'index-1');
          await page.getByTestId('next').click();
          await wait(2000);
          await diffScreenShot(page, 'x-swiper', 'circular/normal', 'index-2');
          await page.getByTestId('next').click();
          await wait(2000);
          await diffScreenShot(page, 'x-swiper', 'circular/normal', 'index-3');
          await page.getByTestId('next').click();
          await wait(2000);
          await diffScreenShot(page, 'x-swiper', 'circular/normal', 'index-0');
        },
      );
      test(
        'basic-element-x-swiper-circular-carousel',
        async ({ page, browserName }, { title }) => {
          await goto(page, title);
          await wait(1000);
          await diffScreenShot(page, 'x-swiper', 'circular/carousel', 'index');
          await page.getByTestId('next').click();
          await wait(2000);
          await diffScreenShot(
            page,
            'x-swiper',
            'circular/carousel',
            'index-1',
          );
          await page.getByTestId('next').click();
          await wait(2000);
          await diffScreenShot(
            page,
            'x-swiper',
            'circular/carousel',
            'index-2',
          );
          await page.getByTestId('next').click();
          await wait(2000);
          await diffScreenShot(
            page,
            'x-swiper',
            'circular/carousel',
            'index-3',
          );
          await page.getByTestId('next').click();
          await wait(2000);
          await diffScreenShot(
            page,
            'x-swiper',
            'circular/carousel',
            'index-0',
          );
        },
      );
      test(
        'basic-element-x-swiper-circular-coverflow',
        async ({ page, browserName }, { title }) => {
          test.skip(browserName !== 'chromium');
          await goto(page, title);
          await wait(1000);
          await diffScreenShot(page, 'x-swiper', 'circular/coverflow', 'index');
          await page.getByTestId('next').click();
          await wait(2000);
          await diffScreenShot(
            page,
            'x-swiper',
            'circular/coverflow',
            'index-1',
          );
          await page.getByTestId('next').click();
          await wait(2000);
          await diffScreenShot(
            page,
            'x-swiper',
            'circular/coverflow',
            'index-2',
          );
          await page.getByTestId('next').click();
          await wait(2000);
          await diffScreenShot(
            page,
            'x-swiper',
            'circular/coverflow',
            'index-3',
          );
          await page.getByTestId('next').click();
          await wait(2000);
          await diffScreenShot(
            page,
            'x-swiper',
            'circular/coverflow',
            'index-0',
          );
        },
      );
      test(
        'basic-element-x-swiper-circular-flat-coverflow',
        async ({ page, browserName }, { title }) => {
          test.skip(browserName == 'firefox');
          await goto(page, title);
          await wait(1000);
          await diffScreenShot(
            page,
            'x-swiper',
            'circular/flat-coverflow',
            'index',
          );
          await page.getByTestId('next').click();
          await wait(2000);
          await diffScreenShot(
            page,
            'x-swiper',
            'circular/flat-coverflow',
            'index-1',
          );
          await page.getByTestId('next').click();
          await wait(2000);
          await diffScreenShot(
            page,
            'x-swiper',
            'circular/flat-coverflow',
            'index-2',
          );
          await page.getByTestId('next').click();
          await wait(2000);
          await diffScreenShot(
            page,
            'x-swiper',
            'circular/flat-coverflow',
            'index-3',
          );
          await page.getByTestId('next').click();
          await wait(2000);
          await diffScreenShot(
            page,
            'x-swiper',
            'circular/flat-coverflow',
            'index-0',
          );
        },
      );
      test(
        'basic-element-x-swiper-circular-carry',
        async ({ page, browserName }, { title }) => {
          await goto(page, title);
          await wait(1000);
          await diffScreenShot(page, 'x-swiper', 'circular/carry', 'index');
          await page.getByTestId('next').click();
          await wait(2000);
          await diffScreenShot(page, 'x-swiper', 'circular/carry', 'index-1');
          await page.getByTestId('next').click();
          await wait(2000);
          await diffScreenShot(page, 'x-swiper', 'circular/carry', 'index-2');
          await page.getByTestId('next').click();
          await wait(2000);
          await diffScreenShot(page, 'x-swiper', 'circular/carry', 'index-3');
          await page.getByTestId('next').click();
          await wait(2000);
          await diffScreenShot(page, 'x-swiper', 'circular/carry', 'index-0');
        },
      );
      test(
        'basic-element-x-swiper-page-margin',
        async ({ page, browserName }, { title }) => {
          test.skip(browserName === 'webkit', 'flaky');
          await goto(page, title);
          await wait(100);
          await diffScreenShot(page, 'x-swiper', 'page-margin', 'index', {
            fullPage: true,
            animations: 'allow',
          });
          await page.getByTestId('next').click();
          await wait(600);
          await diffScreenShot(page, 'x-swiper', 'page-margin-1', 'index', {
            fullPage: true,
            animations: 'allow',
          });
        },
      );
      test(
        'basic-element-x-swiper-vertical',
        async ({ page, browserName }, { title }) => {
          test.skip(browserName === 'webkit', 'scroll driven animation');
          await goto(page, title);
          await wait(100);
          await diffScreenShot(
            page,
            'x-swiper',
            'vertical/current-0',
            'index',
            {
              fullPage: true,
              animations: 'allow',
            },
          );
          await page.getByTestId('next').click();
          await wait(600);
          await diffScreenShot(
            page,
            'x-swiper',
            'vertical/current-1',
            'index',
            {
              fullPage: true,
              animations: 'allow',
            },
          );
        },
      );
      test(
        'basic-element-x-swiper-bindchange',
        async ({ page, browserName, context }, { title }) => {
          test.skip(browserName === 'firefox');
          await goto(page, title);
          const autoplay = [null, false, false, false];
          let manual = false;
          let programming = false;
          await page.on('console', async (msg) => {
            const event = await msg.args()[0]?.evaluate((e) => {
              return {
                type: e.type,
                dataset: { testid: e?.target?.dataset?.testid },
                detail: { current: e?.detail?.current },
              };
            });
            if (!event) return;
            if (
              event.type === 'change'
              && event.dataset.testid === 'autoplay'
            ) {
              autoplay[event.detail.current] = true;
            }

            if (
              event.type === 'change'
              && event.dataset.testid === 'manual'
            ) {
              manual = event.detail.current === 1;
            }

            if (
              event.type === 'change'
              && event.dataset.testid === 'programming'
            ) {
              programming = event.detail.current === 1;
            }
          });
          await page.getByTestId('next').click();
          await wait(6600);
          if (browserName === 'chromium') {
            const cdpSession = await context.newCDPSession(page);
            if (isWebCoreWasm(test.info())) {
              // Owner's ruling 2027-01-01: a swipe at the pace of a hand, 200px
              // in half a second. The release is a fling here, which adds about
              // another 200px, so it ends near the start of the second item,
              // 393px away. The burst below is so fast that it ends on the third.
              await timedSwipe(
                cdpSession,
                { x: 300, y: 50 },
                { x: -200, y: 0 },
                400,
                'fling',
              );
            } else {
              await swipe(cdpSession, {
                x: 300,
                y: 50,
                xDistance: -100,
                yDistance: 0,
              });
            }
            await wait(1000);
          }

          // we may miss the first one
          expect(autoplay[2]).toBe(true);
          expect(autoplay[3]).toBe(true);
          expect(programming).toBe(true);
          if (browserName === 'chromium') {
            expect(manual).toBe(true);
          }
        },
      );
      test(
        'basic-element-x-swiper-bindscrollstart',
        async ({ page, browserName, context }, { title }) => {
          const autoplay = [false, false, false];
          let manual = false;
          let programming = false;
          await page.on('console', async (msg) => {
            const event = await msg.args()[0]?.evaluate((e) => ({
              type: e.type,
              dataset: { testid: e?.target?.dataset?.testid },
              detail: {
                current: e?.detail?.current,
                isDragged: e?.detail?.isDragged,
              },
            }));
            if (!event) return;
            if (
              event.type === 'scrollstart'
              && event.dataset.testid === 'autoplay'
              && event.detail.isDragged === false
            ) {
              autoplay[event.detail.current] = true;
            }

            if (
              event.type === 'scrollstart'
              && event.dataset.testid === 'manual'
              && event.detail.isDragged === true
            ) {
              manual = event.detail.current === 0;
            }

            if (
              event.type === 'scrollstart'
              && event.dataset.testid === 'programming'
              && event.detail.isDragged === false
            ) {
              programming = event.detail.current === 0;
            }
          });
          await goto(page, title);
          await wait(1000);
          await page.getByTestId('next').click();
          await wait(6600);
          if (browserName === 'chromium') {
            const cdpSession = await context.newCDPSession(page);
            await swipe(cdpSession, {
              x: 300,
              y: 50,
              xDistance: -200,
              yDistance: 0,
            });
            await wait(1000);
          }

          expect(autoplay[0] && autoplay[1] && autoplay[2]).toBe(true);
          expect(programming).toBe(true);
          if (browserName === 'chromium') {
            expect(manual).toBe(true);
          }
        },
      );
      test(
        'basic-element-x-swiper-bindscrollend',
        async ({ page, browserName, context }, { title }) => {
          await goto(page, title);
          const autoplay = [null, false, false, false];
          let manual = false;
          let programming = false;
          await page.on('console', async (msg) => {
            const event = await msg.args()[0]?.evaluate((e) => ({
              type: e.type,
              dataset: { testid: e?.target?.dataset?.testid },
              detail: {
                current: e?.detail?.current,
              },
            }));
            if (!event) return;
            if (
              event.type === 'scrollend'
              && event.dataset.testid === 'autoplay'
            ) {
              autoplay[event.detail.current] = true;
            }

            if (
              event.type === 'scrollend' && event.dataset.testid === 'manual'
            ) {
              manual = true;
            }

            if (
              event.type === 'scrollend'
              && event.dataset.testid === 'programming'
            ) {
              programming = event.detail.current === 1;
            }
          });
          await page.getByTestId('next').click();
          await wait(6600);
          if (browserName === 'chromium') {
            const cdpSession = await context.newCDPSession(page);
            await swipe(cdpSession, {
              x: 300,
              y: 50,
              xDistance: -200,
              yDistance: 0,
            });
            // web-core-wasm: the engine's own inertia takes this swipe two
            // items on, and is at rest after more than 3 s.
            await wait(isWebCoreWasm(test.info()) ? 5000 : 1000);
          }
          // we may miss the first one
          expect(autoplay[2]).toBe(true);
          expect(autoplay[3]).toBe(true);
          expect(programming).toBe(true);
          if (browserName === 'chromium') {
            expect(manual).toBe(true);
          }
        },
      );
    });

    test.describe('x-textarea', () => {
      // x-textarea/disabled test-case start
      test('basic-element-x-textarea-disabled', async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await diffScreenShot(page, 'x-textarea', 'disabled/default', 'index', {
          fullPage: true,
          maxDiffPixelRatio: 0.02,
        });
        await page.locator('.block').first().click();
        await diffScreenShot(page, 'x-textarea', 'disabled/true', 'index', {
          fullPage: true,
        });
        await page.locator('.block').first().click();
        await diffScreenShot(page, 'x-textarea', 'disabled/false', 'index', {
          fullPage: true,
          maxDiffPixelRatio: 0.02,
        });
      });
      // x-textarea/focus test-case end

      // x-textarea/maxlength test-case start
      test(
        'basic-element-x-textarea-maxlength',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(100);
          await diffScreenShot(
            page,
            'x-textarea',
            'maxlength/default',
            'index',
            {
              maxDiffPixelRatio: 0.02,
            },
          );
          await page.getByTestId('setValue').click();
          await page.getByTestId('setLength').click();
          await page.getByTestId('setValueLength').click();
          await page.getByTestId('setLengthValue').click();
          await page.getByTestId('setLengthAndValue').click();
          await page.getByTestId('setValueAndLength').click();
          await diffScreenShot(
            page,
            'x-textarea',
            'maxlength/dynamic',
            'index',
            {
              maxDiffPixelRatio: 0.02,
            },
          );
        },
      );
      // x-textarea/maxlength test-case end

      // x-textarea/maxlines test-case start
      test('basic-element-x-textarea-maxlines', async ({ page }, { title }) => {
        await goto(page, title);
        await wait(100);
        await diffScreenShot(
          page,
          'x-textarea',
          'maxlines/init-value',
          'index',
          {
            maxDiffPixelRatio: 0.02,
          },
        );
        await page.getByTestId('setValue').click();
        await diffScreenShot(
          page,
          'x-textarea',
          'maxlines/update-value',
          'index',
          {
            maxDiffPixelRatio: 0.02,
          },
        );
      });
      // x-textarea/maxlines test-case end

      // x-textarea/min-height-max-height test-case start
      test(
        'basic-element-x-textarea-min-height-max-height',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(100);
          await diffScreenShot(
            page,
            'x-textarea',
            'min-height-max-height/min-height',
            'index',
            {
              maxDiffPixelRatio: 0.02,
            },
          );
          await page.getByTestId('setValue').click();
          await diffScreenShot(
            page,
            'x-textarea',
            'min-height-max-height/max-height',
            'index',
            {
              maxDiffPixelRatio: 0.02,
            },
          );
        },
      );
      // x-textarea/min-height-max-height test-case end

      // x-textarea/placeholder test-case start
      test(
        'basic-element-x-textarea-placeholder',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(100);
          await diffScreenShot(
            page,
            'x-textarea',
            'placeholder/init-value',
            'index',
            {
              maxDiffPixelRatio: 0.02,
            },
          );
          await page.locator('.block').first().click();
          await diffScreenShot(
            page,
            'x-textarea',
            'placeholder/update-value',
            'index',
            {
              maxDiffPixelRatio: 0.02,
            },
          );
        },
      );
      // x-textarea/placeholder test-case end

      // x-textarea/placeholder-style test-case start
      test(
        'basic-element-x-textarea-placeholder-style',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(100);
          await diffScreenShot(
            page,
            'x-textarea',
            'placeholder-style/init-value',
            'index',
            {
              maxDiffPixelRatio: 0.02,
            },
          );
          await page.locator('.block').first().click();
          await diffScreenShot(
            page,
            'x-textarea',
            'placeholder-style/update-value',
            'index',
            {
              maxDiffPixelRatio: 0.02,
            },
          );
        },
      );
      // x-textarea/placeholder-style test-case end

      // x-textarea/placeholder-font-size test-case start
      test(
        'basic-element-x-textarea-placeholder-font-size',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(100);
          await diffScreenShot(
            page,
            'x-textarea',
            'placeholder-font-size/font-size',
            'index',
            {
              maxDiffPixelRatio: 0.02,
            },
          );
        },
      );
      // x-textarea/placeholder-font-size test-case end

      // x-textarea/bindinput test-case start
      test(
        'basic-element-x-textarea-bindinput',
        async ({ page }, { title }) => {
          await goto(page, title);
          let bindfocus = false;
          let bindblur = false;
          let bindinput = false;
          page.on('console', async (msg) => {
            const event = await msg.args()[0]?.jsonValue();
            if (typeof event !== 'object') return;
            // NOTE: dataset is not included in the previous json value, so we should
            // manually find it from the JSHandle.
            const dataset = await (
              await (await msg.args()[0]!.getProperty('target')).getProperty(
                'dataset',
              )
            ).jsonValue();
            if (
              event.type === 'focus'
              && dataset.testid === 'textarea'
              && event.detail.value === ''
            ) {
              bindfocus = true;
            }

            if (
              event.type === 'blur'
              && dataset.testid === 'textarea'
              && event.detail.value === ''
            ) {
              bindblur = true;
            }

            if (
              event.type === 'input'
              && dataset.testid === 'textarea'
              && event.detail.value === 'value'
              && event.detail.selectionStart === 5
              && event.detail.selectionEnd === 5
            ) {
              bindinput = true;
            }
          });
          await wait(100);
          await page.locator('textarea')?.click({ force: true });
          await wait(50);
          await page.locator('textarea')?.blur();
          await wait(50);
          await page.locator('textarea')?.fill('value');
          await wait(100);
          expect(bindblur).toBeTruthy();
          expect(bindfocus).toBeTruthy();
          expect(bindinput).toBeTruthy();
        },
      );
      // x-textarea/bindinput test-case end
      test(
        'basic-element-x-textarea-getValue',
        async ({ page, browserName }, { title }) => {
          test.skip(browserName === 'webkit');
          await goto(page, title);
          await wait(200);
          let val = false;
          let selectionBegin = false;
          let selectionEnd = false;
          await page.on('console', async (msg) => {
            const event = await msg.args()[0]?.evaluate((e) => ({
              ...e,
            }));
            if (!event) return;
            if (event.value === 'hello') {
              val = true;
            }
            if (event.selectionBegin === 2) {
              selectionBegin = true;
            }
            if (event.selectionEnd === 5) {
              selectionEnd = true;
            }
          });
          await control(page, 'textarea').evaluate((element) => {
            const inputDom = element as HTMLTextAreaElement;
            inputDom.focus();
            inputDom.setSelectionRange(2, 5);
            document.querySelector(lynxViewTag)?.shadowRoot?.querySelector(
              '#target',
            )?.click();
          });
          await wait(200);
          expect(val).toBe(true);
          expect(selectionBegin).toBe(true);
          expect(selectionEnd).toBe(true);
        },
      );
      test(
        'basic-element-x-textarea-bindselection',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(200);
          await control(page, 'textarea').evaluate((element) => {
            const textareaDom = element as HTMLTextAreaElement;
            textareaDom.focus();
            textareaDom.setSelectionRange(2, 5);
          });
          await expect(page.locator('.result').first()).toHaveText('2-5');
        },
      );

      test(
        'basic-element-x-textarea-input-filter',
        async ({ page }, { title }) => {
          await goto(page, title);
          await page.locator('textarea').press('Enter');
          await wait(200);
          await page.locator('textarea').fill('foobar!@#)');
          await wait(200);
          const result = await page.locator('.result').first().innerText();
          expect(result).toBe('foobar');
        },
      );
      test(
        'basic-element-x-textarea-color',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(500);
          await diffScreenShot(page, 'x-textarea', title, 'initial');
        },
      );
    });
    test.describe('x-audio-tt', () => {
      test('basic-element-x-audio-tt-play', async ({ page }, { title }) => {
        // test.skip(true, 'lynx.createSelectorQuery is not supported'); // FIXME
      });
    });

    test.describe('list', () => {
      const elementName = 'list';
      test(
        'basic-element-list-basic',
        async ({ page, browserName }, { title }) => {
          let scrolled = false;
          let scrollend = false;
          await page.on('console', async (msg) => {
            const event = await msg.args()[0]?.evaluate((e) => ({
              type: e.type,
            }));
            if (!event) return;
            if (event.type === 'scroll') {
              scrolled = true;
            }
            if (event.type === 'scrollend') {
              scrollend = true;
            }
          });

          await goto(page, title);
          await diffScreenShot(page, elementName, title);
          await scrollListTo(page, 500);
          await wait(1000);
          expect(scrolled).toBeTruthy();
          expect(scrollend).toBeTruthy();
        },
      );
      test(
        'basic-element-list-bindwheel',
        async ({ page, browserName }, { title }) => {
          test.skip(
            browserName === 'webkit',
            'mouse wheel unsupported on webkit',
          );
          await goto(page, title);
          await wait(300);
          await page.locator('#target').hover();
          await page.mouse.wheel(0, 100);
          await expect(page.locator('#result')).toHaveText('wheel');
          await expect(page.locator('#indicator')).toHaveCSS(
            'background-color',
            'rgb(0, 128, 0)',
          );
        },
      );
      test(
        'basic-element-list-basic-size',
        async ({ page, browserName }, { title }) => {
          let scrolled = false;
          let scrollend = false;
          await page.on('console', async (msg) => {
            const event = await msg.args()[0]?.evaluate((e) => ({
              type: e.type,
            }));
            if (!event) return;
            if (event.type === 'scroll') {
              scrolled = true;
            }
            if (event.type === 'scrollend') {
              scrollend = true;
            }
          });

          await goto(page, title);
          await diffScreenShot(page, elementName, title);
          await scrollListTo(page, 500);
          await wait(1000);
          expect(scrolled).toBeTruthy();
          expect(scrollend).toBeTruthy();
        },
      );
      test(
        'basic-element-list-scroll-to-position',
        async ({ page }, { title }) => {
          await goto(page, title);
          await diffScreenShot(page, elementName, title, 'initial');
          await wait(1000);
          await page.locator('#scrollToPosition').click();
          await diffScreenShot(page, elementName, title, 'scroll-to-position');
        },
      );
      test(
        'basic-element-list-remove-action',
        async ({ page }, { title }) => {
          page.on('console', msg => console.log('[PAGE]', msg.text()));
          test.skip(isSSR, 'not support on SSR');
          await goto(page, title);

          // Initial state: loading = true
          // Expected: 1, 2, 3, 5
          await wait(500);
          await expect(listCells(page).count()).resolves.toBe(4);
          let ids = await listCells(page).evaluateAll((items) =>
            items.map((i) => i.id)
          );
          expect(ids).toEqual(['1', '2', '3', '5']);

          // First click: loading = false
          // Expected: 1, 4, 5
          await page.locator('#target').click();
          await wait(1000);
          await expect(listCells(page).count()).resolves.toBe(3);
          ids = await listCells(page).evaluateAll((items) =>
            items.map((i) => i.id)
          );
          expect(ids).toEqual(['1', '4', '5']);

          // Second click: loading = true
          // Expected: 1, 2, 3, 5
          await page.locator('#target').click();
          await wait(1000);
          await expect(listCells(page).count()).resolves.toBe(4);
          ids = await listCells(page).evaluateAll((items) =>
            items.map((i) => i.id)
          );
          expect(ids).toEqual(['1', '2', '3', '5']);
        },
      );
      test(
        'basic-element-list-waterfall',
        async ({ page }, { title }) => {
          await goto(page, title);
          await wait(500);
          await diffScreenShot(page, elementName, title, 'initial');
        },
      );

      test(
        'basic-element-list-estimated-main-axis-size-px',
        async ({ page, browserName }, { title }) => {
          await goto(page, title);
          // web-core-wasm, default pending a ruling (a list builds its cells
          // lazily, as native Lynx does): until it is scrolled to, the cell is
          // not built and has no element, only its place in the list's scroll
          // range. The range less the 14 cells before it is its height: 300px
          // each once built, and the list's own 500px each before, as they have
          // no estimate. web-core has the cell itself at that size.
          if (isWebCoreWasm(test.info())) {
            await expect(page.locator('#target')).toHaveCount(0);
            await expect.poll(() =>
              scroller(page, 'x-list #content').evaluate((element) => {
                const built = element.querySelectorAll(
                  ':scope > :not([l-extent])',
                ).length;
                return element.scrollHeight - 300 * built - 500 * (14 - built);
              })
            ).toBe(100);
          } else {
            expect(
              await page.locator('#target').evaluate((e) =>
                getComputedStyle(e).getPropertyValue('height')
              ),
            )
              .toBe(
                '100px',
              );
          }
          await scrollListTo(page, 5000);
          await wait(500);
          expect(
            await page.locator('#target').evaluate((e) =>
              getComputedStyle(e).getPropertyValue('height')
            ),
          )
            .toBe(
              '200px',
            );
        },
      );
    });
  });

  test.describe('linear layout', () => {
    test('basic-linear-margin-not-collapse', async ({ page }, { title }) => {
      await goto(page, title);
      const boundingRact = await page.locator('#container').boundingBox();
      expect(boundingRact!.height).toEqual(360);
    });
    test('basic-linear-absolute-not-in-flow', async ({ page }, { title }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
    });
    test('basic-linear-item-use-order', async ({ page }, { title }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
    });
    test.skip('linear-item-use-order-affect-z-layout', async ({ page }, {
      title,
    }) => {
      /**
       * FIXME: z-index issue
       */
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
    });
    test('basic-linear-orientation-vertical-with-direction', async ({ page }, {
      title,
    }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
    });
    test(
      'basic-linear-orientation-horizontal-with-direction',
      async ({ page }, {
        title,
      }) => {
        await goto(page, title);
        await diffScreenShot(page, title, 'index');
      },
    );
    test('basic-linear-item-do-not-shrink', async ({ page }, { title }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
    });
    test('basic-linear-weight-not-assign-full-free-space', async ({ page }, {
      title,
    }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
      const boundingRact1 = await page.locator('#weight1').boundingBox();
      expect(boundingRact1!.width).toEqual(10);
      const boundingRact2 = await page.locator('#weight2').boundingBox();
      expect(boundingRact2!.width).toEqual(20);
    });
    test(
      'basic-linear-sum-of-item-weight-larger-than-container-weight-sum',
      async ({
        page,
      }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, title, 'index');
        const boundingRact1 = await page.locator('#weight1').boundingBox();
        expect(boundingRact1!.width).toEqual(20);
        const boundingRact2 = await page.locator('#weight2').boundingBox();
        expect(boundingRact2!.width).toEqual(40);
      },
    );
    test('basic-linear-weight-sum-equal-to-item-weight', async ({ page }, {
      title,
    }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
      const boundingRact1 = await page.locator('#weight1').boundingBox();
      expect(boundingRact1!.width).toEqual(20);
      const boundingRact2 = await page.locator('#weight2').boundingBox();
      expect(boundingRact2!.width).toEqual(40);
    });
    test('basic-linear-weight-sum-is-zero', async ({ page }, { title }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
    });
    test('basic-linear-weight-sum-is-float', async ({ page }, { title }) => {
      await goto(page, title);
      const boundingRact1 = await page.locator('#weight0').boundingBox();
      expect(boundingRact1!.width).toEqual(100);
    });
    test(
      'basic-linear-weight-calced-less-than-size',
      async ({ page }, { title }) => {
        await goto(page, title);
        const boundingRact1 = await page.locator('#weight0').boundingBox();
        expect(boundingRact1!.width).toEqual(100);
      },
    );
    test('basic-linear-weight-calced-large-than-size', async ({ page }, {
      title,
    }) => {
      await goto(page, title);
      const boundingRact1 = await page.locator('#weight0').boundingBox();
      expect(boundingRact1!.width).toEqual(100);
    });
    test(
      'basic-linear-item-do-not-respond-to-flex',
      async ({ page }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, title, 'index');
      },
    );
    test('basic-linear-item-do-not-respond-to-flex-basis', async ({ page }, {
      title,
    }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
    });
    test(
      'basic-linear-row-container-main-axis-graverty-right-left-with-direction-rtl',
      async ({
        page,
      }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, title, 'index');
      },
    );
    test(
      'basic-linear-row-container-main-axis-justify-content-right-left-with-direction-rtl',
      async ({
        page,
      }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, title, 'index');
      },
    );
    test(
      'basic-linear-row-container-main-axis-justify-content-start-end-with-direction-rtl',
      async ({
        page,
      }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, title, 'index');
      },
    );
    test(
      'basic-linear-row-container-main-axis-graverty-top-bottom-with-direction-rtl',
      async ({
        page,
      }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, title, 'index');
      },
    );
    test(
      'basic-linear-row-container-main-axis-graverty-start-end-with-direction-rtl',
      async ({
        page,
      }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, title, 'index');
      },
    );
    test(
      'basic-linear-column-container-main-axis-graverty-top-bottom-with-direction-rtl',
      async ({
        page,
      }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, title, 'index');
      },
    );
    test(
      'basic-linear-column-container-main-axis-graverty-right-left-with-direction-rtl',
      async ({
        page,
      }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, title, 'index');
      },
    );
    test(
      'basic-linear-column-container-main-axis-graverty-start-end-with-direction-rtl',
      async ({
        page,
      }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, title, 'index');
      },
    );
    test(
      'basic-linear-row-container-main-axis-graverty-center',
      async ({ page }, {
        title,
      }) => {
        await goto(page, title);
        await diffScreenShot(page, title, 'index');
      },
    );
    test(
      'basic-linear-column-container-main-axis-graverty-center',
      async ({ page }, {
        title,
      }) => {
        await goto(page, title);
        await diffScreenShot(page, title, 'index');
      },
    );
    test('basic-linear-graverty-space-between', async ({ page }, { title }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
    });
    test('basic-linear-row-cross-gravity', async ({ page }, { title }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
    });
    test('basic-linear-column-cross-gravity', async ({ page }, { title }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
    });
    test('basic-linear-column-align-items', async ({ page }, { title }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
    });
    test(
      'basic-linear-column-container-items-layout-gravity',
      async ({ page }, {
        title,
      }) => {
        await goto(page, title);
        await diffScreenShot(page, title, 'index');
      },
    );
    test('basic-linear-column-container-items-align-self', async ({ page }, {
      title,
    }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
    });
    test('basic-linear-row-container-items-layout-gravity', async ({ page }, {
      title,
    }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
    });
    test('basic-linear-child-container-wrap', async ({ page }, { title }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
    });
    test('basic-linear-default-orientation', async ({ page }, { title }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
    });
    test('basic-linear-grand-kid-weight', async ({ page }, { title }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
    });
    test(
      'basic-linear-column-container-main-axis-justify-content-right-left-with-direction-rtl',
      async ({ page }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, title, 'index');
      },
    );
    test(
      'basic-linear-column-container-main-axis-justify-content-center',
      async ({ page }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, title, 'index');
      },
    );
    test(
      'basic-linear-column-container-main-axis-justify-content-start-end-with-direction-rtl',
      async ({ page }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, title, 'index');
      },
    );

    test(
      'config-css-default-display-linear-false',
      async ({ page }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, title, '');
      },
    );
  });
  test.describe('flex layout', () => {
    test(
      'basic-flex-item-main-axis-content-based-min-size-not-from-content-size-suggestion',
      async ({
        page,
      }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, title, 'index');
      },
    );
    test('basic-flex-item-not-shrink-to-zero', async ({ page }, { title }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
    });
    test('basic-flex-item-shrink', async ({ page }, { title }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
    });
    test('basic-flex-nested-linear-setting', async ({ page }, { title }) => {
      await goto(page, title);
      await expectBoxes(page, {
        '#parent': { x: 0, y: 0, width: viewWidth(page), height: 200 },
        '#child': { x: 0, y: 0, width: 100, height: 100 },
        // The flex column has its own space-between, and wraps.
        '#sibling': { x: 0, y: 150, width: 100, height: 50 },
        '#wrapped': { x: viewWidth(page) / 2, y: 0, width: 100, height: 100 },
        // The linear column has `linear-gravity: space-between`, which has no
        // effect in web-core-wasm (owner, 2026-12-22, `gravity` in
        // `accepted-differences.ts`).
        '#first': { x: 0, y: 0, width: 20, height: 20 },
        '#second': {
          x: 0,
          y: isWebCoreWasm(test.info()) ? 20 : 80,
          width: 20,
          height: 20,
        },
      });
    });
    test('basic-flex-with-overflow', async ({ page }, { title }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
    });
    test('basic-flex-1', async ({ page }, { title }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
    });
    test(
      'basic-flex-column-container-main-axis-justify-content-start-end-with-direction-rtl',
      async ({ page }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, title, 'index');
      },
    );
    test(
      'basic-flex-column-container-items-align-self',
      async ({ page }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, title, 'index');
      },
    );
    test('basic-flex-column-align-items', async ({ page }, { title }) => {
      await goto(page, title);
      await diffScreenShot(page, title, 'index');
    });
    test(
      'basic-flex-row-container-main-axis-justify-content-start-end-with-direction-rtl',
      async ({ page }, { title }) => {
        await goto(page, title);
        await diffScreenShot(page, title, 'index');
      },
    );
  });

  test.describe('external-bundle', () => {
    test('async-external-env', async ({ page }, testInfo) => {
      const messages: string[] = [];
      const errors: string[] = [];
      page.on('console', message => messages.push(message.text()));
      page.on('pageerror', error => errors.push(error.message));
      let counterRequested = false;
      page.on('request', request => {
        if (request.url().endsWith('/greeting.web.bundle')) {
          counterRequested = true;
        }
      });
      let externalRequested = false;
      let releaseExternal!: () => void;
      const externalReady = new Promise<void>(resolve => {
        releaseExternal = resolve;
      });
      await page.route('**/react.web.bundle', async route => {
        externalRequested = true;
        await externalReady;
        await route.continue();
      });
      try {
        // web-core-wasm: the card has no content until this test lets the
        // external bundle through.
        await goto(page, testInfo.title, undefined, false, false);
        await expect.poll(() => externalRequested).toBe(true);
        // The ordinary module must evaluate successfully while ReactLynx's
        // actual external bundle is still blocked by the network route.
        await expect.poll(() =>
          messages.some(message => message.includes('async-external-env:ready'))
        ).toBe(true);
      } finally {
        releaseExternal();
        await testInfo.attach('startup-log', {
          body: JSON.stringify({ messages, errors }, null, 2),
          contentType: 'application/json',
        });
      }
      // web-core-wasm, owner's ruling 2026-10-20: the engine's
      // `SystemInfo.platform` is a string of its own and not `web`.
      await expectHasText(
        page,
        isWebCoreWasm(testInfo) ? /^Platform: \w+$/ : 'Platform: web',
      );
      await expectHasText(page, 'Count: 0');
      await page.locator('#counter').click();
      await expectHasText(page, 'Count: 1');
      // The counter belongs to a different entry in the same compilation.
      expect(counterRequested).toBe(false);
      expect(errors).toEqual([]);
    });

    test('external-empty-first-screen', async ({ page }, { title }) => {
      await goto(page, title);
      await expectHasText(page, 'External count: 0');
      await page.locator('#external-counter').click();
      await expectHasText(page, 'External count: 1');
    });

    test('external-bundle', async ({ page }, { title }) => {
      await goto(page, title);
      // The external module is fetched + evaluated via lynx.fetchBundle +
      // lynx.loadScript (background and main-thread layers) and rendered.
      await expectHasText(page, 'hello-from-external');
      // The external bundle's pre-processed style section is applied through the
      // wasm style engine (push_style_sheet) during lynx.fetchBundle, so the
      // element receives its background-color. (background-color, unlike color,
      // does not inherit, so this proves the rule reached a real stylesheet.)
      await expect(page.locator('#target')).toHaveCSS(
        'background-color',
        'rgb(1, 2, 3)',
      );
    });
  });
});
