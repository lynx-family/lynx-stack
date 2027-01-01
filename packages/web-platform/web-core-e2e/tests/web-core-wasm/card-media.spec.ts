// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The elements of a card that the page runs by itself: a picture, markup, a web
// view and a sound. Their events and the answers of their methods come to the
// background script through the engine, which has no element of the browser for
// any of them. The player of a sound is tested alone in `audio.spec.ts`.

import { test as base } from './support/card-view.js';
import { expect } from './support/expect.js';
import { desktop } from './support/input.js';
import { wav } from './support/wav.js';

const PICTURE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="30"><rect width="60" height="30"/></svg>';
/** What the server has under `/media/`. The source of one picture is not there. */
const MEDIA: Record<string, { contentType: string; body: string | Buffer }> = {
  'frame.html': {
    contentType: 'text/html; charset=utf-8',
    body:
      `<!doctype html><script>parent.postMessage('hello from the frame', '*')</script>`,
  },
  'tone.wav': { contentType: 'audio/wav', body: wav(0.3) },
  'picture.svg': { contentType: 'image/svg+xml', body: PICTURE },
  'placeholder.svg': { contentType: 'image/svg+xml', body: PICTURE },
};

const test = base.extend<{ media: void }>({
  media: [async ({ page, card }, use) => {
    await page.route('**/media/*', (route) => {
      const name = new URL(route.request().url()).pathname.split('/').pop()!;
      return route.fulfill(MEDIA[name] ?? { status: 404 });
    });
    await card.show('web-core-wasm-media');
    await use();
  }, { auto: true }],
});

test.use(desktop);

test('a picture is asked for by its CORS mode, and a placeholder stays where the source is missing', async ({ card }) => {
  const log = card.element('#log');
  await expect(log).toContainText('picture:60x30');
  await expect(log).toContainText('missing');
  const pictures = () =>
    Promise.all(
      ['#picture', '#missing'].map((selector) =>
        card.element(selector).evaluate((element) => {
          const { src, crossOrigin } = element as HTMLImageElement;
          return [new URL(src).pathname, crossOrigin];
        })
      ),
    );
  await expect.poll(pictures).toEqual([
    ['/media/picture.svg', 'anonymous'],
    ['/media/placeholder.svg', null],
  ]);
});

test('markup that changes is loaded and laid out again', async ({ card }) => {
  const drawing = card.element('#drawing');
  await expect(card.element('#log')).toContainText('drawing');
  await expect(drawing).toHaveCSS('width', '20px');
  await card.element('#redraw').click();
  await expect(drawing).toHaveCSS('width', '40px');
  await expect(drawing).toHaveCSS('height', '40px');
  await expect(card.element('#log')).toContainText(/drawing.* drawing/);
});

test('a web view has its own page, whose messages the card hears, and loads it again when it is told to', async ({ card }) => {
  const log = card.element('#log');
  await expect(log).toContainText('message:hello from the frame');
  await expect(log).toContainText(/ frame( |$)/);
  const frame = card.view.locator('iframe');
  await expect(frame).toHaveCount(1);
  await expect(frame).toHaveCSS('width', '100px');
  await expect(frame).toHaveCSS('height', '50px');
  await card.element('#reload').click();
  await expect(log).toContainText('reload:');
  await expect(log).toContainText(/message:.* message:/);
});

test('a sound plays when the background script asks, and has no element in the view', async ({ card }) => {
  const log = card.element('#log');
  await expect(card.view.locator('audio')).toHaveCount(0);
  await card.element('#play').click();
  await expect(log).toContainText(
    'play:{"currentSrcID":"tone","loadingSrcID":""}',
  );
  for (const event of ['loading', 'success', 'state:']) {
    await expect(log).toContainText(event);
  }
  await expect(card.view.locator('audio')).toHaveCount(0);
});
