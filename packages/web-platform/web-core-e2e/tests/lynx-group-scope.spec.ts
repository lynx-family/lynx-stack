// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { expect, isWebCoreWasm, test } from '../fixtures.js';
import type { Page } from '@playwright/test';

const port = process.env['PORT'] ?? 3080;
const appOrigin = `http://localhost:${port}`;
const green = 'rgb(0, 128, 0)';
const transparent = 'rgba(0, 0, 0, 0)';

const card = (casename: string, scope = 'page') =>
  `${appOrigin}/?casename=${casename}&lynx-group-id=1&lynx-group-scope=${scope}`;
const setter = card('api-setSharedData');
const getter = card('api-getSharedData');

// The frames are small enough that all cards are visible and can be clicked.
const iframes = (
  srcs: Record<string, string>,
  attributes = 'width="120" height="120"',
) =>
  Object.entries(srcs).map(([id, src]) =>
    `<iframe id="${id}" ${attributes} src="${
      src.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
    }"></iframe>`
  ).join('');
const embed = (html: string, origin = appOrigin) =>
  `${origin}/resources/frames.html?html=${encodeURIComponent(html)}`;
/** A frame of another origin, and in another storage partition. */
const otherSite = (html: string) =>
  iframes(
    { site: `data:text/html,${encodeURIComponent(html)}` },
    'width="350" height="350"',
  );

const frame = (page: Page, ...path: string[]) =>
  path.reduce<Pick<Page, 'frameLocator' | 'locator'>>(
    (parent, id) => parent.frameLocator(`#${id}`),
    page,
  );

const expectSetterStarted = (page: Page, ...path: string[]) =>
  expect(frame(page, ...path).locator('#target'))
    .toHaveCSS('background-color', green);

/** Show the shared data of the getter, which is transparent if there is none. */
const expectSharedColor = async (
  page: Page,
  color: string,
  ...path: string[]
) => {
  const target = frame(page, ...path).locator('#target');
  // The getter is orange until it reads the data.
  await expect(target).toHaveCSS('background-color', 'rgb(255, 165, 0)');
  await target.click();
  await expect(target).toHaveCSS('background-color', color);
};

/** Run in the frame that embeds the cards. */
const addFrame = (
  embedder: { evaluate: Page['evaluate'] },
  id: string,
  src: string,
) =>
  embedder.evaluate(([id, src]) => {
    const iframe = document.createElement('iframe');
    iframe.id = id!;
    iframe.src = src!;
    document.body.append(iframe);
  }, [id, src]);
const removeFrame = (embedder: { evaluate: Page['evaluate'] }, id: string) =>
  embedder.evaluate((id) => document.getElementById(id)!.remove(), id);

/** Count the cards of every dedicated background worker on the page. */
const countCards = async (page: Page) => {
  const counts = await Promise.all(
    page.workers().map((worker) =>
      worker.evaluate(() =>
        'nativeConsole' in globalThis
          ? Object.keys(globalThis)
            .filter((key) => key.startsWith('napiLoaderOnRT')).length
          : undefined
      ).catch(() => undefined) // The worker stopped in the meantime.
    ),
  );
  return counts.filter((count) => count !== undefined).sort();
};

test.describe('lynx-group-scope', () => {
  test.skip(
    !!process.env['ENABLE_SSR'],
    'Only affects background workers',
  );

  test('disposing a card releases its NAPI loader in a group worker', async ({ page }) => {
    await page.goto(
      `${appOrigin}/?casename=api-setSharedData&casename2=api-getSharedData`,
    );
    await expect.poll(() => countCards(page)).toStrictEqual([2]);
    await page.evaluate(() => document.querySelector('#lynxview1')!.remove());
    await expect.poll(() => countCards(page)).toStrictEqual([1]);
  });

  test('document does not share a worker between frames', async ({ page }) => {
    await page.goto(embed(iframes({
      setter: card('api-setSharedData', 'document'),
      getter: card('api-getSharedData', 'document'),
    })));
    await expect.poll(() => countCards(page)).toStrictEqual([1, 1]);
  });

  test.describe('page, with a same-origin page', () => {
    test('shares a worker between frames', async ({ page }) => {
      await page.goto(embed(iframes({ setter, getter })));
      await expectSetterStarted(page, 'setter');
      await expect.poll(() => countCards(page)).toStrictEqual([2]);
      await expectSharedColor(page, green, 'getter');
    });

    test('the worker outlives its first frame and stops with its last', async ({ page }) => {
      await page.goto(embed(`<body>${iframes({ setter })}`));
      await expectSetterStarted(page, 'setter');
      await addFrame(page, 'getter', getter);
      await expect.poll(() => countCards(page)).toStrictEqual([2]);

      // Removing a frame does not disconnect the views inside it.
      await removeFrame(page, 'setter');
      await expect.poll(() => countCards(page)).toStrictEqual([1]);
      await expectSharedColor(page, green, 'getter');

      await removeFrame(page, 'getter');
      await expect.poll(() => page.workers().length).toBe(0);
    });

    test('destroys the card of a frame that navigates away', async ({ page }) => {
      await page.goto(embed(iframes({ setter, getter })));
      await expect.poll(() => countCards(page)).toStrictEqual([2]);
      await page.evaluate((src) => {
        (document.getElementById('setter') as HTMLIFrameElement).src = src;
      }, embed(''));
      await expect.poll(() => countCards(page)).toStrictEqual([1]);
    });
  });

  test.describe('page, without a same-origin page', () => {
    const siteFrame = async (page: Page) =>
      (await (await page.waitForSelector('#site')).contentFrame())!;

    test('shares a worker between frames embedded by another site', async ({ page, browserName }) => {
      test.skip(
        isWebCoreWasm(test.info()),
        'runs on a desktop page, below',
      );
      test.skip(
        browserName !== 'chromium',
        'Only Chromium always resolves subdomains of localhost',
      );
      await page.goto(
        embed(iframes({ setter, getter }), `http://other.localhost:${port}`),
      );
      await expectSetterStarted(page, 'setter');
      await expectSharedColor(page, green, 'getter');
      expect(await countCards(page)).toStrictEqual([]);
    });

    // With the `Pixel 5` emulation Playwright's click in a frame of another site
    // is refused: it finds the page's own `<html>` at the point.
    test.describe('on a desktop page', () => {
      test.use({
        viewport: { width: 1280, height: 720 },
        userAgent: undefined,
        deviceScaleFactor: 1,
        isMobile: false,
        hasTouch: false,
      });
      test.skip(
        ({ runtime }) => runtime !== 'web-core-wasm',
        'the other projects run the test above',
      );
      test('shares a worker between frames embedded by another site', async ({ page }) => {
        await page.goto(
          embed(iframes({ setter, getter }), `http://other.localhost:${port}`),
        );
        await expectSetterStarted(page, 'setter');
        await expectSharedColor(page, green, 'getter');
        expect(await countCards(page)).toStrictEqual([]);
      });
    });

    test('shares a worker below a frame of another site', async ({ page }) => {
      // `window.top` is same-origin, but its worker could not load the cards.
      await page.goto(embed(otherSite(iframes({ setter, getter }))));
      await expectSetterStarted(page, 'site', 'setter');
      await expectSharedColor(page, green, 'site', 'getter');
      expect(await countCards(page)).toStrictEqual([]);
    });

    test('shares a worker between credentialless frames', async ({ page, browserName }) => {
      test.skip(browserName !== 'chromium', 'Only Chromium supports it');
      await page.goto(embed(
        iframes({ setter, getter }, 'credentialless width="120" height="120"'),
      ));
      await expectSetterStarted(page, 'setter');
      await expectSharedColor(page, green, 'getter');
      expect(await countCards(page)).toStrictEqual([]);
    });

    test('the worker outlives its first frame and stops with its last', async ({ page }) => {
      await page.goto(embed(otherSite(`<body>${iframes({ setter })}`)));
      await expectSetterStarted(page, 'site', 'setter');
      const site = await siteFrame(page);
      await addFrame(site, 'getter', getter);
      await expect(frame(page, 'site', 'getter').locator('#target'))
        .toBeVisible();

      await removeFrame(site, 'setter');
      await expectSharedColor(page, green, 'site', 'getter');

      // The next card starts in a new worker without the shared data.
      await removeFrame(site, 'getter');
      await addFrame(site, 'getter2', getter);
      await expectSharedColor(page, transparent, 'site', 'getter2');
    });

    test('does not share a worker with another tab', async ({ page, context }) => {
      await page.goto(embed(otherSite(iframes({ setter }))));
      await expectSetterStarted(page, 'site', 'setter');
      const otherTab = await context.newPage();
      await otherTab.goto(embed(otherSite(iframes({ getter }))));
      await expectSharedColor(otherTab, transparent, 'site', 'getter');
    });

    test('supports requestAnimationFrame', async ({ page }) => {
      await page.goto(
        embed(otherSite(iframes({ raf: card('api-requestAnimationFrame') }))),
      );
      const raf = frame(page, 'site', 'raf');
      await raf.locator('#start').click();
      await expect(raf.getByText('loop', { exact: true })).toBeVisible();
      await raf.locator('#stop').click();
      await expect(raf.getByText('stop', { exact: true })).toBeVisible();
      expect(await countCards(page)).toStrictEqual([]);
    });

    for (
      const { name, prepare } of [
        {
          name: 'inside a shadow root',
          prepare: async (page: Page) => {
            await page.goto(embed(otherSite('<body><div id="host"></div>')));
            await (await siteFrame(page)).evaluate((html) => {
              document.getElementById('host')!
                .attachShadow({ mode: 'open' }).innerHTML = html;
            }, iframes({ setter }));
          },
        },
        {
          name: 'without SharedWorker support',
          prepare: async (page: Page) => {
            await page.addInitScript(() => {
              delete (globalThis as Partial<typeof globalThis>).SharedWorker;
            });
            await page.goto(embed(otherSite(iframes({ setter }))));
          },
        },
      ]
    ) {
      test(`warns and uses the document ${name}`, async ({ page }) => {
        const warning = page.waitForEvent('console', {
          predicate: (message) =>
            message.type() === 'warning'
            && message.text().includes('using "document" instead'),
        });
        await prepare(page);
        await warning;
        await expectSetterStarted(page, 'site', 'setter');
        await expect.poll(() => countCards(page)).toStrictEqual([1]);
      });
    }
  });
});
