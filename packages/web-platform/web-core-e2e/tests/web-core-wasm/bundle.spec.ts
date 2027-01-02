// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Bundles through the browser's own Workers and network: what a view makes of a
// load that works and of one that fails, what is left of a view's bundle when it is
// removed, and that the style sheet of a bundle a card loads applies to the whole
// page, once. The sections of a load and its
// errors are tested in Node (`tests/runtime/resource-loader.test.ts` of
// `web-core-wasm`).

import { encode as encodeBundle } from '@lynx-js/web-core/encode';

import { expect, test as base } from '../../fixtures.js';
import { backgroundWorkers } from './support/background-card.js';
import { ENGINE_WORKER, MARKUP_ENCODER } from './support/client-files.js';
import { test } from './support/engine-tap.js';
import { addView } from './support/view.js';

declare global {
  /** The ids of the views that had a `load` event, and what each `error` event of a view says. */
  // eslint-disable-next-line no-var
  var viewEvents: { loads: string[]; errors: string[][] };
}

const CARD = '/dist/web-core-wasm-bundle-styles.web.bundle';
const STYLE = 'display: block; width: 300px; height: 100px';

// A ReactLynx card is never served as Lynx XML, which this test is about.
const XML =
  '<lynx engine-version="4.2"><page><view style="width: 10px; height: 10px"></view></page></lynx>';

// Not a test of `engine-tap.ts`, which fails a test whose view reports an error:
// two views of this one do.
base(
  'a view draws a bundle or Lynx XML, and a broken load is its error event',
  async ({ page }) => {
    await page.route(
      '**/card.lynxml',
      (route) =>
        route.fulfill({ contentType: 'text/plain; charset=utf-8', body: XML }),
    );
    // Whole sections, and then an empty one with a label no bundle has.
    await page.route('**/label.web.bundle', async (route) => {
      const response = await route.fetch({
        url: new URL(CARD, page.url()).href,
      });
      await route.fulfill({
        contentType: 'application/octet-stream',
        body: Buffer.concat([
          await response.body(),
          Buffer.from([8, 0, 0, 0, 0, 0, 0, 0]),
        ]),
      });
    });
    await page.route('**/card.json', (route) =>
      route.fulfill({
        contentType: 'application/json',
        body: '{"styleInfo":{}}',
      }));
    await page.goto('/');
    await page.evaluate(() => {
      globalThis.viewEvents = { loads: [], errors: [] };
      document.addEventListener('load', ({ target }) => {
        const { id, localName } = target as Element;
        if (localName === lynxViewTag) viewEvents.loads.push(id);
      }, true);
      document.addEventListener('error', (event: Event) => {
        // A resource that fails to load has an event of this name too.
        if (!(event instanceof CustomEvent)) return;
        const { target, detail } = event as CustomEvent<
          { error: Error; release: string; fileName: string }
        >;
        const { error, release, fileName } = detail;
        viewEvents.errors.push([
          (target as Element).id,
          error.message,
          release,
          fileName,
        ]);
      }, true);
    });
    await addView(page, 'one', CARD, STYLE);
    await addView(page, 'two', CARD, STYLE);
    await addView(page, 'xml', '/card.lynxml', STYLE);
    await addView(page, 'label', '/label.web.bundle', STYLE);
    await addView(page, 'json', '/card.json', STYLE);
    await expect.poll(() =>
      page.evaluate(() => ({
        loads: viewEvents.loads.toSorted(),
        errors: viewEvents.errors.toSorted(),
      }))
    ).toEqual({
      loads: ['one', 'two', 'xml'],
      errors: [
        [
          'json',
          expect.stringContaining('Cannot post raw sections of'),
          '',
          '',
        ],
        ['label', 'Unknown section label: 8', '', ''],
      ],
    });
    // Nothing of the broken bundle is drawn, though its own sections are whole.
    const drawn = (id: string) => page.locator(`#${id} [part="page"] > *`);
    await expect(drawn('one')).not.toHaveCount(0);
    await expect(drawn('xml')).toHaveCount(1);
    await expect(drawn('label')).toHaveCount(0);
    // No decode worker exists; the views share one engine Worker, which loads the Lynx XML compiler once.
    const engineWorkers = page.workers().filter((worker) =>
      ENGINE_WORKER.test(worker.url())
    );
    expect(engineWorkers).toHaveLength(1);
    expect(
      page.workers().some((worker) => worker.url().includes('decode-worker')),
    ).toBe(false);
    expect(
      (await engineWorkers[0]!.evaluate(() =>
        performance.getEntriesByType('resource').map(({ name }) => name)
      )).filter((name) => MARKUP_ENCODER.test(name)).length,
    ).toBe(1);
  },
);

// As above, the view reports an error.
base(
  'a view whose bundle cannot be loaded keeps no background Worker',
  async ({ page }) => {
    const answer = Promise.withResolvers<void>();
    await page.route('**/none.web.bundle', async (route) => {
      await answer.promise;
      await route.fulfill({ status: 404 });
    });
    await page.goto('/');
    await page.evaluate(() => {
      globalThis.viewEvents = { loads: [], errors: [] };
      document.addEventListener('error', (event: Event) => {
        if (!(event instanceof CustomEvent)) return;
        viewEvents.errors.push([event.detail.error.message]);
      }, true);
    });
    await addView(page, 'none', '/none.web.bundle', STYLE);
    await expect.poll(() => backgroundWorkers(page).length).toBe(1);
    answer.resolve();
    await expect.poll(() => page.evaluate(() => viewEvents.errors))
      .toEqual([['Failed to fetch template: Not Found']]);
    await expect.poll(() => backgroundWorkers(page).length).toBe(0);
  },
);

test('the URLs of the scripts of a view are revoked once it is removed', async ({ engine, page }) => {
  await page.goto('/');
  const view = await addView(page, 'view', CARD, STYLE);
  await expect(view.locator('#apart')).toBeAttached();
  const [start] = await engine.sent(view, 'start');
  const urls = Object.values(start!['manifest'] as Record<string, string>);
  /** Whether each URL has a script of ReactLynx, or nothing. */
  const scripts = () =>
    page.evaluate((urls) =>
      Promise.all(
        urls.map((url) =>
          fetch(url).then(
            async (response) =>
              (await response.text()).includes('__runtime_configs__'),
            () => undefined,
          )
        ),
      ), urls);
  expect(await scripts()).toContain(true);
  await engine.end();
  await expect.poll(scripts).toEqual(urls.map(() => undefined));
});

const RED = 'rgb(255, 0, 0)';
const GREEN = 'rgb(0, 128, 0)';
const BLUE = 'rgb(0, 0, 255)';

const backgrounds = (colors: Record<string, string>) =>
  Object.entries(colors).map(([name, color]) => ({
    type: 'StyleRule',
    selectorText: { value: `.${name}` },
    style: [{ name: 'background-color', value: color }],
    variables: {},
  }));

/**
 * A lazy bundle that gives the classes in `colors` a background, in its `StyleInfo`
 * and in its `CSS` section, and those in `apart` in the section of that name alone.
 */
function lazyBundle(
  colors: Record<string, string>,
  apart: Record<string, string>,
): Buffer {
  const section = (ruleList: unknown[]) => ({
    encoding: 'CSS',
    content: { ruleList },
  });
  return Buffer.from(encodeBundle(
    {
      styleInfo: { '0': backgrounds(colors) },
      manifest: {},
      cardType: 'react',
      appType: 'DynamicComponent',
      pageConfig: {},
      // ReactLynx calls what the main-thread script of a component exports.
      lepusCode: { root: 'module.exports = () => "component"' },
      customSections: {
        CSS: section(backgrounds(colors)),
        apart: section(backgrounds(apart)),
      },
      elementTemplates: {},
    } as unknown as Parameters<typeof encodeBundle>[0],
  ));
}

// The card has four views, red by its own style. The calls a component makes when
// it is loaded are made in the card's scope, one after another.
test('the style sheet of a bundle a card loads applies to the page once', async ({ engine, page }) => {
  const bundles = {
    first: lazyBundle({ both: BLUE, first: BLUE }, { apart: BLUE }),
    second: lazyBundle({ both: GREEN, second: GREEN }, {}),
  };
  for (const [name, body] of Object.entries(bundles)) {
    await page.route(
      `**/${name}.web.bundle`,
      (route) =>
        route.fulfill({ contentType: 'application/octet-stream', body }),
    );
  }
  await page.goto('/');
  const view = await addView(page, 'view', CARD, STYLE);
  await expect(view.locator('#apart')).toBeAttached();
  const colors = () =>
    view.evaluate(({ shadowRoot }) =>
      Object.fromEntries(
        ['both', 'first', 'second', 'apart'].map((id) => [
          id,
          getComputedStyle(shadowRoot!.getElementById(id)!).backgroundColor,
        ]),
      )
    );
  const card = { both: RED, first: RED, second: RED, apart: RED };
  await expect.poll(colors).toEqual(card);

  // No call of the card applies the sheet of a bundle it has fetched.
  await engine.run(
    `new Promise((resolve) => { lynx.fetchBundle('/first.web.bundle').then(() => resolve()) })`,
    view,
  );
  const first = { ...card, both: BLUE, first: BLUE };
  await expect.poll(colors).toEqual(first);
  // That of a component it has queried comes after the one before it.
  await engine.run(
    `new Promise((resolve) => { __QueryComponent('/second.web.bundle', () => resolve()) })`,
    view,
  );
  const second = { ...first, both: GREEN, second: GREEN };
  await expect.poll(colors).toEqual(second);

  // Adopting the section of a sheet that applies already adds nothing. The
  // opacity comes with the same flush and says that it was applied.
  const adopt = (section: string) =>
    `__AdoptStyleSheet(__LoadStyleSheet('${section}', '/first.web.bundle'));`;
  await engine.run(
    `${adopt('CSS')} ${adopt('CSS')}
    __AddInlineStyle(__QuerySelector(__GetPageElement(), '#both', {}), 'opacity', '0.5')
    __FlushElementTree()`,
    view,
  );
  await expect(view.locator('#both')).toHaveCSS('opacity', '0.5');
  expect(await colors()).toEqual(second);
  // One the `StyleInfo` does not have applies when it is adopted.
  await engine.run(`${adopt('apart')} __FlushElementTree()`, view);
  await expect.poll(colors).toEqual({ ...second, apart: BLUE });
});
