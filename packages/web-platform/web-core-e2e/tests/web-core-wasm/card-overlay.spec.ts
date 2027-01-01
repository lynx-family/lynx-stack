// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `x-overlay-ng` of a card in a page that has more than the view. An open overlay
// covers the view and nothing else: it stays on the view while the page and a
// scroller around the view scroll, is clipped with it, and leaves what is beside
// the view to the page. The images of `reactlynx.spec.ts` show a view as large as
// the window, where a box that covers the window would look the same.
//
// The card is `web-core-wasm-overlay`, whose overlays are in a transformed box
// inside a small scroller.

import type { Page } from '@playwright/test';

import { type CardView, test, urlOf } from './support/card-view.js';
import { expect } from './support/expect.js';
import { desktop, type Point } from './support/input.js';
import { openRuntimePage } from './support/runtime-page.js';

test.use(desktop);

/**
 * Opens a page that scrolls, with a scroller `#frame` of 260 by 400 at (60, 90)
 * and a button `#outside` beside it, and adds the card to the scroller.
 */
async function openStage(page: Page, style: string): Promise<void> {
  await openRuntimePage(page, {
    css: `
      #frame { position: absolute; left: 60px; top: 90px; width: 260px; height: 400px; overflow: scroll }
      #filler { height: 1500px }
      #outside { position: absolute; left: 400px; top: 200px; width: 60px; height: 30px }
      #tall { height: 3000px }`,
  });
  await page.evaluate(([url, style]) => {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div id="frame"><div id="filler"></div></div><button id="outside"></button><div id="tall"></div>',
    );
    const view = document.createElement(lynxViewTag);
    view.id = 'view';
    view.style.cssText = style!;
    if (view.style.height === 'auto') view.setAttribute('height', 'auto');
    view.setAttribute('url', url!);
    document.getElementById('frame')!.append(view);
  }, [urlOf('web-core-wasm-overlay'), style]);
}

/** That the child of the overlay has the view's rectangle, with its corner at the right and bottom edge. Answers the rectangle. */
async function expectCovered(card: CardView) {
  let box: { x: number; y: number; width: number; height: number };
  await expect.poll(async () => {
    const [view, full, corner] = await Promise.all([
      card.view.boundingBox(),
      card.element('#full').boundingBox(),
      card.element('#corner').boundingBox(),
    ]);
    box = view!;
    const { x, y, width, height } = box;
    const expected = [
      box,
      { x: x + width - 20, y: y + height - 20, width: 20, height: 20 },
    ];
    return JSON.stringify([full, corner]) === JSON.stringify(expected)
      ? 'covered'
      : [full, corner, expected];
  }).toBe('covered');
  return box!;
}

const centerOf = async (card: CardView, selector: string): Promise<Point> => {
  const { x, y, width, height } = (await card.element(selector)
    .boundingBox())!;
  return { x: x + width / 2, y: y + height / 2 };
};

test('an open overlay covers the view where it is, and nothing beside it', async ({ page, card }) => {
  await openStage(
    page,
    'position: absolute; left: 20px; top: 50px; width: 200px; height: 300px',
  );
  const log = card.element('#log');
  const root = card.view.locator('[part="page"]');
  const offsets = () =>
    page.evaluate(() => [
      document.getElementById('frame')!.scrollTop,
      scrollY,
    ]);
  const scrollTo = (frame: number, top: number) =>
    page.evaluate(([frame, top]) => {
      document.getElementById('frame')!.scrollTop = frame!;
      window.scrollTo(0, top!);
    }, [frame, top]);
  /** Turns the wheel over the view and waits until the page has heard it and drawn two frames. */
  const wheel = async () => {
    await page.mouse.move(180, 250);
    const heard = await page.evaluateHandle(() => {
      const wheel = new Promise<void>((resolve) => {
        addEventListener('wheel', () => {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => resolve());
          });
        }, { capture: true, once: true });
      });
      return { wheel };
    });
    await page.mouse.wheel(0, 60);
    await heard.evaluate(({ wheel }) => wheel);
  };

  await card.element('#open').click();
  await expect(log).toHaveText('show');
  const { x, y } = await expectCovered(card);
  expect([x, y]).toEqual([80, 140]);
  const idsAt = (points: [number, number][]) =>
    page.evaluate(
      (points) => points.map(([x, y]) => document.elementFromPoint(x, y)?.id),
      points,
    );
  expect(
    await idsAt([
      [x - 5, y + 10],
      [x + 205, y + 10],
      [x + 5, y + 10],
      [x + 195, y + 290],
    ]),
  ).toEqual(['filler', 'filler', 'view', 'view']);

  // A click on the button of the page comes to it, and so does the focus.
  const outside = page.locator('#outside');
  await outside.click();
  await outside.focus();
  await expect(outside).toBeFocused();

  // What is under the overlay hears no tap, which its own content takes.
  await expect(root).toHaveJSProperty('inert', true);
  const below = await centerOf(card, '#below');
  await page.mouse.click(below.x, below.y);
  await expect(log).toHaveText('show full');

  await wheel();
  expect(await offsets()).toEqual([0, 0]);
  await scrollTo(30, 40);
  expect((await expectCovered(card)).y).toBe(y - 70);
  await scrollTo(200, 40);
  await expectCovered(card);
  // Above the scroller, where the view and the overlay are clipped.
  expect(await idsAt([[180, 40]])).not.toEqual(['view']);
  await scrollTo(0, 0);
  await card.view.evaluate((view) => {
    view.style.width = '150px';
    view.style.height = '240px';
  });
  await expect.poll(async () => (await expectCovered(card)).width).toBe(150);

  await card.element('#corner').click();
  await expect(log).toHaveText('show full dismiss');
  await expect(card.element('#full')).toHaveCount(0);
  await expect(root).toHaveJSProperty('inert', false);
  // The wheel over the view scrolls what is around it again.
  await wheel();
  await expect.poll(async () => (await offsets())[0]).toBeGreaterThan(0);
});

test('an overlay that lets events pass takes those of its own boxes alone', async ({ page, card }) => {
  await card.show('web-core-wasm-overlay');
  await card.element('#open-through').click();
  const small = card.element('#small');
  await expect(small).toHaveCSS('height', '30px');
  const below = await centerOf(card, '#below');
  await page.mouse.click(below.x, below.y);
  await expect(card.element('#log')).toHaveText('below');
  await small.click();
  await expect(small).toHaveCount(0);
});

test('an overlay is as tall as a view whose height is that of its page', async ({ page, card }) => {
  await openStage(
    page,
    'position: absolute; left: 20px; top: 50px; width: 200px; height: auto',
  );
  await card.element('#open').click();
  await expect(card.element('#log')).toHaveText('show');
  const { height } = await expectCovered(card);
  expect(height).toBeGreaterThan(100);
  expect(height).toBeLessThan(400);
  await card.element('#full').click();
  await expect(card.element('#log')).toHaveText('show full');
  // The text takes more lines in a narrow view.
  await card.view.evaluate((view) => {
    view.style.width = '30px';
  });
  await expect.poll(async () => (await expectCovered(card)).height)
    .toBeGreaterThan(height);
  await card.element('#corner').click();
  await expect(card.element('#full')).toHaveCount(0);
});
