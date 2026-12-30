// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The pictures of a view (`ts/runtime/picture-loader.ts` of `web-core-wasm`) with
// the browser's own requests and decoder: that a source is requested once though
// the server marks every answer `no-store`, whatever draws it and whenever, what
// is told of each source, and where a picture is drawn. The names the view's hook
// is asked for are tested in Node (`tests/runtime/picture-loader.test.ts` of
// `web-core-wasm`).
//
// That a loaded picture is there without a second request comes from the browser's
// own cache of images, and Playwright turns the browser's caches off in a page as
// soon as a route is registered for it. So nothing is intercepted here: each test
// has an HTTP server of its own for the document, the built modules and the
// pictures, which also sees the headers as the browser sends them.
//
// For the same reason `test` is Playwright's own and not that of `fixtures.ts`,
// which registers a route for the shell document. What that one adds and is absent
// here: the tag of the runtime's element and the header that names the runtime,
// which only a shell document uses, the skipping of the tests listed in
// `web-core-wasm-pending.ts`, so an entry for this file has no effect, and the
// record of JavaScript coverage, which covers `web-core` and the shell.

import { readFile } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

import { test as base, type Page } from '@playwright/test';

import type * as Layout from '../../../web-core-wasm/ts/engine-layout.ts';
import type { PictureRequest } from '../../../web-core-wasm/ts/ops.ts';
import type * as Loader from '../../../web-core-wasm/ts/runtime/picture-loader.ts';
import type { PictureEvent } from '../../../web-core-wasm/ts/runtime/protocol.ts';
import { browserRules } from './support/browser-rules.js';
import { expect } from './support/expect.js';
import { desktop } from './support/input.js';
import { SETTLE_MS } from './support/module-page.js';

declare global {
  /* eslint-disable no-var */
  var pictureRoot: ShadowRoot;
  var pictureLoader: Loader.PictureLoader;
  /** What the loader has told. */
  var pictureEvents: PictureEvent[];
  /** Adds an `<img>` with the inline style `style`. */
  var addPicture: (style?: string) => HTMLImageElement;
  /** Resolves once the element has loaded what it shows. */
  var pictureLoaded: (element: HTMLImageElement) => Promise<void>;
  /* eslint-enable no-var */
}

const svg = (width: number, height: number): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="rgb(255,0,0)"/></svg>`;

const PLAIN: PictureRequest = {
  markup: null,
  crossorigin: null,
  referrerpolicy: null,
};

const DOCUMENT = `<!doctype html><html><head><meta charset="utf-8">
<link rel="icon" href="data:,"><style>body { margin: 0 }</style></head><body></body></html>`;

/** The built modules of `web-core-wasm`, which the server has at `/dist/`. */
const DIST = path.join(import.meta.dirname, '../../../web-core-wasm/dist');
const STAR = path.join(import.meta.dirname, '../../resources/star.png');

/** The type and the body of what the server has at `pathname`. */
async function content(
  pathname: string,
): Promise<[type: string, body: string | Uint8Array] | undefined> {
  if (pathname === '/') return ['text/html; charset=utf-8', DOCUMENT];
  if (pathname === '/pictures/star.png') {
    return ['image/png', await readFile(STAR)];
  }
  if (/^\/pictures\/.*\.svg$/.test(pathname)) {
    return ['image/svg+xml', svg(40, 20)];
  }
  if (/^\/dist\/.*\.js$/.test(pathname)) {
    return [
      'text/javascript; charset=utf-8',
      await readFile(path.join(DIST, pathname.slice('/dist/'.length))),
    ];
  }
  return undefined;
}

interface PictureServer {
  port: number;
  /** The file and the headers of each request for a picture. */
  requests: { file: string; headers: IncomingHttpHeaders }[];
}

class Pictures {
  readonly page: Page;
  readonly server: PictureServer;

  constructor(page: Page, server: PictureServer) {
    this.page = page;
    this.server = server;
  }

  async open(): Promise<void> {
    const { page, server } = this;
    await page.goto(`http://127.0.0.1:${server.port}/`);
    await page.evaluate(async () => {
      const { PictureLoader }: typeof Loader = await import(
        `${location.origin}/dist/runtime/picture-loader.js`
      );
      const { engineLayoutSheet }: typeof Layout = await import(
        `${location.origin}/dist/engine-layout.js`
      );
      globalThis.pictureRoot = document.body
        .appendChild(document.createElement('div'))
        .attachShadow({ mode: 'open' });
      pictureRoot.adoptedStyleSheets = [engineLayoutSheet()];
      globalThis.pictureEvents = [];
      globalThis.pictureLoader = new PictureLoader(
        (source) => source.replace(/^app:/, '/pictures/'),
        (event) => pictureEvents.push(event),
      );
      globalThis.addPicture = (style = 'width: 4px; height: 4px') => {
        const element = document.createElement('img');
        element.alt = '';
        element.style.cssText = style;
        pictureRoot.append(element);
        return element;
      };
      globalThis.pictureLoaded = (element) =>
        new Promise((resolve) => {
          if (element.complete) resolve();
          else {
            element.addEventListener('load', () => resolve(), { once: true });
          }
        });
    });
  }

  async load(source: string, markup: string | null = null): Promise<void> {
    await this.page.evaluate(
      ([source, request]) => pictureLoader.load(source, request),
      [source, { ...PLAIN, markup }] as const,
    );
  }

  /** What has been told of `source`. */
  told(source: string): Promise<PictureEvent[]> {
    return this.page.evaluate(
      (source) => pictureEvents.filter((event) => event.source === source),
      source,
    );
  }

  /** Waits until `count` events of `source` have been told. */
  async tells(source: string, count: number): Promise<PictureEvent[]> {
    await expect.poll(async () => (await this.told(source)).length)
      .toBe(count);
    return this.told(source);
  }

  /** How often the server was asked for `file`, once a request nobody expects has come. */
  async asked(...files: string[]): Promise<number[]> {
    await this.page.waitForTimeout(SETTLE_MS);
    return files.map((name) =>
      this.server.requests.filter(({ file }) => file === name).length
    );
  }

  /** The bounds of what is not white in the top left 200 px: left, top, right and bottom. */
  async painted(): Promise<number[]> {
    const image = await this.page.screenshot({
      clip: { x: 0, y: 0, width: 200, height: 200 },
    });
    return this.page.evaluate(async (data) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const { width, height } = image;
      const context = new OffscreenCanvas(width, height).getContext('2d')!;
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, width, height).data;
      const box = [width, height, 0, 0] as [number, number, number, number];
      for (let at = 0; at < pixels.length; at += 4) {
        if (pixels.subarray(at, at + 3).every((value) => value === 255)) {
          continue;
        }
        const x = (at / 4) % width;
        const y = Math.floor(at / 4 / width);
        box[0] = Math.min(box[0], x);
        box[1] = Math.min(box[1], y);
        box[2] = Math.max(box[2], x + 1);
        box[3] = Math.max(box[3], y + 1);
      }
      return box;
    }, image.toString('base64'));
  }
}

const test = base.extend<{ pictureServer: PictureServer; pictures: Pictures }>({
  // One for each test, so that no request of another test is counted.
  // eslint-disable-next-line no-empty-pattern
  pictureServer: async ({}, use) => {
    const requests: PictureServer['requests'] = [];
    const server = createServer((request, response) => {
      const { pathname } = new URL(request.url!, 'http://localhost');
      if (pathname.startsWith('/pictures/')) {
        requests.push({
          file: path.basename(pathname),
          headers: request.headers,
        });
      }
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Access-Control-Allow-Origin', '*');
      content(pathname).catch(() => undefined).then((found) => {
        if (found === undefined) {
          response.writeHead(404).end();
          return;
        }
        const [type, body] = found;
        response.writeHead(200, { 'Content-Type': type }).end(body);
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve)
    );
    await use({ port: (server.address() as AddressInfo).port, requests });
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  },
  pictures: async ({ page, pictureServer }, use) => {
    const pictures = new Pictures(page, pictureServer);
    await pictures.open();
    await use(pictures);
  },
});

test.use(desktop);

test('a picture that is ready is there in the turn that shows it', async ({ page, pictures }) => {
  await pictures.load('app:late.svg');
  expect(await pictures.tells('app:late.svg', 2)).toEqual([
    { kind: 'loaded', source: 'app:late.svg', width: 40, height: 20 },
    { kind: 'ready', source: 'app:late.svg' },
  ]);
  expect(
    await page.evaluate(() => {
      const element = addPicture('width: 40px; height: 20px');
      pictureLoader.show(element, 'app:late.svg');
      const { complete, naturalWidth } = element;
      return [complete, naturalWidth, element.getAttribute('src')];
    }),
  ).toEqual([true, 40, '/pictures/late.svg']);
  expect(await pictures.asked('late.svg')).toEqual([1]);
});

test('a source several elements show, before and after it has loaded, is requested once', async ({ page, pictures }) => {
  await pictures.load('app:early.svg');
  await page.evaluate(async () => {
    const first = [1, 2, 3].map(() => addPicture());
    for (const element of first) pictureLoader.show(element, 'app:early.svg');
    await Promise.all(first.map(pictureLoaded));
  });
  await pictures.tells('app:early.svg', 2);
  await page.evaluate(async () => {
    const later = addPicture();
    pictureLoader.show(later, 'app:early.svg');
    await pictureLoaded(later);
  });
  expect(await pictures.asked('early.svg')).toEqual([1]);
});

test('a source nothing has drawn yet is held, and no source is no picture', async ({ page, pictures }) => {
  await pictures.load('app:first.svg');
  await pictures.load('app:second.svg');
  await page.evaluate(async () => {
    const element = addPicture();
    pictureLoader.show(element, 'app:first.svg');
    pictureLoader.show(element, 'app:second.svg');
    await pictureLoaded(element);
  });
  await pictures.tells('app:first.svg', 2);
  await pictures.tells('app:second.svg', 2);
  expect(
    await page.evaluate(() => {
      const late = addPicture();
      pictureLoader.show(late, 'app:first.svg');
      const { complete } = late;
      pictureLoader.show(late, null);
      return [complete, late.hasAttribute('src')];
    }),
  ).toEqual([true, false]);
  expect(await pictures.asked('first.svg', 'second.svg')).toEqual([1, 1]);
});

test('a missing file fails and is never ready', async ({ page, pictures }) => {
  await pictures.load('app:missing.png');
  await pictures.tells('app:missing.png', 1);
  await page.waitForTimeout(SETTLE_MS);
  expect(await pictures.told('app:missing.png')).toEqual([
    { kind: 'failed', source: 'app:missing.png' },
  ]);
});

test('a PNG has its size, and one cut short is drawn, as a browser draws it', async ({ page, pictures }) => {
  await pictures.load('app:star.png');
  const [loaded, ready] = await pictures.tells('app:star.png', 2);
  if (loaded?.kind !== 'loaded') throw new Error('the PNG did not load');
  expect(loaded.width).toBeGreaterThan(0);
  expect(loaded.height).toBeGreaterThan(0);
  expect(ready?.kind).toBe('ready');

  const cut = await page.evaluate(async () => {
    const file = await (await fetch('/pictures/star.png')).arrayBuffer();
    return URL.createObjectURL(
      new Blob([file.slice(0, file.byteLength * 0.8)]),
    );
  });
  await pictures.load(cut);
  expect((await pictures.tells(cut, 2)).map(({ kind }) => kind))
    .toEqual(['loaded', 'ready']);
});

test('inline markup has the size it states, whatever characters it has', async ({ pictures }) => {
  // Every kind of character a URL would lose.
  await pictures.load(
    'svg-content:a',
    `<svg xmlns="http://www.w3.org/2000/svg"\nwidth="12"\nheight="7"><!-- 50% #é "字" --><rect width="12" height="7" fill="#f00"/></svg>`,
  );
  await pictures.load('svg-content:b', '<svg');
  await pictures.load(
    'svg-content:c',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"/>',
  );
  expect((await pictures.tells('svg-content:a', 2))[0])
    .toMatchObject({ kind: 'loaded', width: 12, height: 7 });
  expect((await pictures.tells('svg-content:b', 1))[0]?.kind).toBe('failed');
  expect((await pictures.tells('svg-content:c', 2))[0])
    .toMatchObject({ kind: 'loaded', width: 150, height: 150 });
});

test('a forgotten source and a disposed loader tell nothing', async ({ page, pictures }) => {
  for (const end of ['forget', 'dispose'] as const) {
    await page.evaluate(([end, request]) => {
      const source = `app:${end}.svg`;
      pictureLoader.load(source, request);
      pictureLoader[end](source);
    }, [end, PLAIN] as const);
    await page.waitForTimeout(SETTLE_MS);
    expect(await page.evaluate(() => pictureEvents)).toEqual([]);
  }
  // Either can be loaded again.
  await pictures.load('app:forget.svg');
  await pictures.tells('app:forget.svg', 2);
});

// The pictures are another origin's: the same server under its other name. For it
// the browser sends the page's origin in the mode `cors` alone.
test('a request has the CORS mode and the referrer policy of the element, which it serves too', async ({ page, pictures }) => {
  // The first says what the browser sends for an element without the two.
  const given: PictureRequest[] = [
    PLAIN,
    { markup: null, crossorigin: 'anonymous', referrerpolicy: 'no-referrer' },
  ];
  await page.evaluate(async ([given, port]) => {
    for (const [index, request] of given.entries()) {
      const source = `http://localhost:${port}/pictures/${index}.svg`;
      pictureLoader.load(source, request);
      const element = addPicture();
      element.crossOrigin = request.crossorigin;
      element.referrerPolicy = request.referrerpolicy ?? '';
      pictureLoader.show(element, source);
      await pictureLoaded(element);
    }
  }, [given, pictures.server.port] as const);
  expect(await pictures.asked('0.svg', '1.svg')).toEqual([1, 1]);
  const { origin } = new URL(page.url());
  expect(
    pictures.server.requests.map(({ headers }) => [
      headers['sec-fetch-mode'],
      headers.origin,
      headers.referer,
    ]),
  ).toEqual([['no-cors', undefined, `${origin}/`], [
    'cors',
    origin,
    undefined,
  ]]);
});

// The whole list, so that a rule a later browser adds fails here.
test('the browser has three rules for an <img>, which the sheet of a view states', async ({ page, pictures: _ }) => {
  expect(await browserRules(page, 'img')).toEqual([
    'overflow-clip-margin: content-box',
    'overflow-x: clip',
    'overflow-y: clip',
  ]);
  // They hold against the rule for every element and an inline `overflow`.
  expect(
    await page.evaluate(() => {
      const { overflow, overflowClipMargin } = getComputedStyle(
        addPicture('overflow: visible'),
      );
      return [overflow, overflowClipMargin];
    }),
  ).toEqual(['clip', 'content-box']);
});

test('a broken picture has the browser\'s outline and icon, as in web-core', async ({ page, pictures }) => {
  await pictures.load('app:missing.png');
  await pictures.tells('app:missing.png', 1);
  await page.evaluate(() => {
    pictureLoader.show(
      addPicture(
        'position: absolute; left: 10px; top: 10px; width: 80px; height: 60px',
      ),
      'app:missing.png',
    );
  });
  await expect.poll(() => pictures.painted()).toEqual([10, 10, 90, 70]);
});

test('a cover picture fills its content box and leaves its padding', async ({ page, pictures }) => {
  await pictures.load('svg-content:red', svg(40, 10));
  await page.evaluate(async () => {
    const element = addPicture(
      'position: absolute; box-sizing: border-box; left: 10px; top: 20px; width: 100px; height: 60px; padding: 5px 6px 7px 8px; object-fit: cover; overflow: visible',
    );
    pictureLoader.show(element, 'svg-content:red');
    await pictureLoaded(element);
  });
  await expect.poll(() => pictures.painted()).toEqual([18, 25, 104, 73]);
});
