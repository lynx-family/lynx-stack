// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The widths the engine of `web-core-wasm` measured in its Worker against the
// widths the page draws. The card `web-core-wasm-text-width` has each text twice:
// as one text the browser sets, whose box has the engine's width, and as the
// engine's runs, each with its advance. Both are compared with the rectangle of
// the characters drawn.
//
// The first view is in "Noto Sans SC" and the second in Georgia, by the
// `font-family` of its element, which a text that names no family has.
//
// Three families are not there at first, and their texts are compared before and
// after: `Late` is the card's own `@font-face`, whose file the test holds back;
// `Added` is registered by the page after the first screen; `Ranged` is a face of
// the card for the capitals alone.
//
// Which faces the Worker is given is tested without a browser in
// `tests/engine-worker/fonts.test.ts` of that package.

import type { Page } from '@playwright/test';
import type { LynxViewElement } from '@lynx-js/web-core/client';

import { expect } from '../../fixtures.js';
import { cases } from '../reactlynx/web-core-wasm-text-width/cases.js';
import { test } from './support/engine-tap.js';
import { desktop } from './support/input.js';
import { CLIENT } from './support/client-files.js';

/** A width the engine measured and the drawn one. */
type Pair = [measured: number, drawn: number];

interface Widths {
  name: string;
  loose: Pair[];
  runs: Pair[];
}

/** Two steps of 1/64 px, in which the browser lays out: one of each width. */
const ROUNDED = 2 / 64;
/**
 * How much wider a text of `words` may be measured, in px: an element kerns a
 * letter with the space beside it in every font, and a canvas in some.
 */
const SPACES_NOT_KERNED = 4;

const NO_FAMILY = 'no family of its own: latin';
const PRESS_START = 'resources/PressStart2P-Regular.ttf';

const indexOf = (name: string) => cases.findIndex((one) => one.name === name);

/** The widths of every text of the view `id`. */
async function widthsOf(page: Page, id: string): Promise<Widths[]> {
  const widths = await page.locator(`#${id}`).evaluate((view, count) => {
    const root = view.shadowRoot!;
    const pair = (element: HTMLElement): Pair => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return [
        Number.parseFloat(element.style.width),
        range.getBoundingClientRect().width,
      ];
    };
    return Array.from({ length: count }, (_, at) => ({
      loose: [
        ...root.querySelectorAll<HTMLElement>(`#loose-${String(at)}[l-loose]`),
      ].map(pair),
      runs: [
        ...root.querySelectorAll<HTMLElement>(`#strict-${String(at)} [l-run]`),
      ].map(pair),
    }));
  }, cases.length);
  return widths.map((one, at) => ({ name: cases[at]!.name, ...one }));
}

const widthOf = (widths: Widths[], name: string) =>
  widths.find((one) => one.name === name)!.loose[0]![0];

/** That every text is drawn as wide as it was measured. */
function expectDrawnAsMeasured(widths: Widths[]): void {
  // A text with a right-to-left part has runs in both forms.
  const missing = widths.filter(({ name, loose, runs }) =>
    runs.length === 0 || (loose.length === 0 && !/arabic|mixed/.test(name))
  );
  expect(missing).toEqual([]);
  const wrong = widths.flatMap(({ name, loose, runs }) =>
    [...loose, ...runs].filter(([measured, drawn]) => {
      const allowed = name.endsWith(': words') && measured > drawn
        ? SPACES_NOT_KERNED
        : ROUNDED;
      return !(Math.abs(measured - drawn) <= allowed);
    }).map(([measured, drawn]) => ({ name, measured, drawn }))
  );
  expect(wrong).toEqual([]);
}

/** The families the text that names none is drawn in, in both its forms. */
const inherited = (page: Page, id: string) =>
  page.locator(`#${id}`).locator(
    `#loose-${String(indexOf(NO_FAMILY))}, #strict-${
      String(indexOf(NO_FAMILY))
    } [l-run]`,
  ).evaluateAll((elements) =>
    elements.map((element) => getComputedStyle(element).fontFamily)
  );

const addFont = (page: Page, family: string, url: string) =>
  page.evaluate(async ([client, family, url]) => {
    const { addEngineFont } = await import(client);
    await addEngineFont(family, url);
  }, [CLIENT, family, url] as const);

test.use(desktop);

test('text is measured as it is drawn', async ({ page, engine: _ }) => {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('https://fonts.test/*', async (route) => {
    if (route.request().url().endsWith('/late.ttf')) await released;
    await route.fulfill({
      path: PRESS_START,
      headers: { 'access-control-allow-origin': '*' },
    });
  });
  await page.goto('/');
  await addFont(page, 'Press Start 2P', `/${PRESS_START}`);
  const open = async (id: string, family: string) => {
    await page.evaluate(([id, family]) => {
      const view = document.createElement(lynxViewTag) as LynxViewElement;
      view.id = id;
      view.style.cssText =
        'position: absolute; left: 0; top: 0; width: 3000px; height: 6000px';
      view.style.fontFamily = family;
      view.url = '/dist/web-core-wasm-text-width.web.bundle';
      document.body.append(view);
    }, [id, family] as const);
    await page.locator(`#${id} #strict-${String(cases.length - 1)}`).waitFor({
      state: 'attached',
    });
  };
  /** The capitals come from the ranged face once it has loaded. */
  const rangedLoaded = () =>
    page.evaluate(() =>
      [...document.fonts].some(({ family, status }) =>
        family.replaceAll('"', '') === 'Ranged' && status === 'loaded'
      )
    );

  await open('one', '"Noto Sans SC"');
  await expect.poll(rangedLoaded).toBe(true);
  // The engine lays the text out again once its own copy of the face has loaded.
  await expect.poll(async () =>
    widthOf(await widthsOf(page, 'one'), 'Ranged: latin')
  )
    .not.toBe(widthOf(await widthsOf(page, 'one'), 'Late: latin'));
  const before = await widthsOf(page, 'one');
  expectDrawnAsMeasured(before);
  expect(await inherited(page, 'one'))
    .toEqual(['"Noto Sans SC"', '"Noto Sans SC"']);
  expect(widthOf(before, NO_FAMILY)).toBe(widthOf(before, 'web font: latin'));

  release();
  await addFont(page, 'Added', `/${PRESS_START}?added`);
  // The glyphs of that font are as wide as its size.
  const wide = widthOf(before, 'web font, synthesized: latin') * 16 / 13;
  for (const family of ['Late', 'Added']) {
    const name = `${family}: latin`;
    expect(widthOf(before, name)).not.toBe(wide);
    await expect.poll(async () => widthOf(await widthsOf(page, 'one'), name))
      .toBe(wide);
  }
  const after = await widthsOf(page, 'one');
  expectDrawnAsMeasured(after);
  // Its capitals alone are in the wide font.
  const ranged = widthOf(after, 'Ranged: latin');
  expect(ranged).toBeGreaterThan(widthOf(before, 'Late: latin'));
  expect(ranged).toBeLessThan(wide);

  const faces = () =>
    page.evaluate(() =>
      [...document.fonts].map(({ family }) => family.replaceAll('"', ''))
        .toSorted()
    );
  const families = [
    'Added',
    'Late',
    // The rule of the shell page, and the face it registers with the engine.
    'Noto Sans SC',
    'Noto Sans SC',
    'Press Start 2P',
    'Ranged',
  ];
  expect(await faces()).toEqual(families);

  await open('two', 'Georgia');
  await expect.poll(async () =>
    widthOf(await widthsOf(page, 'two'), 'Late: latin')
  )
    .toBe(wide);
  const second = await widthsOf(page, 'two');
  expectDrawnAsMeasured(second);
  expect(await inherited(page, 'two')).toEqual(['Georgia', 'Georgia']);
  expect(widthOf(second, NO_FAMILY)).not.toBe(widthOf(before, NO_FAMILY));
  // The rules of the card are those of the first view.
  expect(await faces()).toEqual(families);
});
