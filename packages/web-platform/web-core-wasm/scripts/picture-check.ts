// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Checks `ts/runtime/picture-loader.ts` in headless Chrome: each source is
// requested once, though the server marks every answer `no-store`, whatever
// draws it and whenever; the answers (natural size, ready, failed); inline
// markup; and that a picture's `<img>` stays inside its content box. The list
// of what Chrome's own sheet gives an `<img>` is compared whole, so a new
// entry of a later Chrome fails here.
//
// Run after `pnpm turbo build --filter @lynx-js/web-core-wasm`:
//   node scripts/picture-check.ts [--chrome <path>]

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  check,
  evaluate,
  runCheckPage,
  same,
  session,
  waitFor,
} from './chrome-check.ts';

const star = fileURLToPath(
  new URL('../../web-core-e2e/resources/star.png', import.meta.url),
);
const svg = (width: number, height: number, color = 'rgb(255,0,0)'): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${String(width)}" height="${
    String(height)
  }"><rect width="100%" height="100%" fill="${color}"/></svg>`;
const requests: string[] = [];
const headers: Record<string, unknown[]> = {};

const html =
  `<!doctype html><meta charset="utf-8"><style>* { overflow: visible; overflow-clip-margin: 0px; } body { margin: 0 }</style><body><script type="module">
import { PictureLoader } from '/dist/runtime/picture-loader.js'
import { engineLayoutSheet } from '/dist/engine-layout.js'
const root = document.body.appendChild(document.createElement('div')).attachShadow({ mode: 'open' })
root.adoptedStyleSheets = [engineLayoutSheet()]
window.root = root
window.events = []
window.resolved = []
const inner = new PictureLoader((source) => { resolved.push(source); return source.startsWith('app:') ? '/pictures/' + source.slice(4) : source }, (event) => events.push(event))
window.loader = { load: (source, markup, more = {}) => inner.load(source, { markup, crossorigin: null, referrerpolicy: null, ...more }), show: (e, s) => inner.show(e, s), forget: (s) => inner.forget(s), dispose: () => inner.dispose() }
window.picture = (style) => { const e = document.createElement('img'); e.alt = ''; e.style.cssText = style; root.append(e); return e }
window.of = (source) => events.filter((e) => e.source === source)
window.loaded = (element) => new Promise((resolve) => { if (element.complete) resolve(); else element.addEventListener('load', () => resolve(), { once: true }) })
window.settle = (ms = 100) => new Promise((resolve) => setTimeout(resolve, ms))
window.painted = async (png) => {
  const image = new Image()
  image.src = 'data:image/png;base64,' + png
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  const context = canvas.getContext('2d')
  context.drawImage(image, 0, 0)
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
  let box = null
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] === 255 && data[i + 1] === 255 && data[i + 2] === 255) continue
    const x = (i / 4) % canvas.width, y = Math.floor(i / 4 / canvas.width)
    box = box === null ? [x, y, x + 1, y + 1] : [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x + 1), Math.max(box[3], y + 1)]
  }
  return box
}
window.ready = true
</script>`;

/** The bounds of what is not white in the top left 200 px. */
async function painted(): Promise<number[] | null> {
  const { data } = (await session.send('Page.captureScreenshot', {
    format: 'png',
    clip: { x: 0, y: 0, width: 200, height: 200, scale: 1 },
  })) as { data: string };
  return evaluate(`painted(${JSON.stringify(data)})`);
}

const count = (file: string): number =>
  requests.filter((request) => request === `/pictures/${file}`).length;

async function run(): Promise<void> {
  // One request, whether an element asks after the source is ready, while it
  // is under way, or together with others.
  await evaluate(`loader.load('app:late.svg', null)`);
  await waitFor(`of('app:late.svg').length === 2`, 'a loaded picture');
  same(await evaluate(`of('app:late.svg')`), [
    { kind: 'loaded', source: 'app:late.svg', width: 40, height: 20 },
    { kind: 'ready', source: 'app:late.svg' },
  ], 'the answers of a source');
  same(
    await evaluate(
      `(() => { const e = picture('width: 40px; height: 20px'); loader.show(e, 'app:late.svg'); return [e.complete, e.naturalWidth, e.getAttribute('src')] })()`,
    ),
    [true, 40, '/pictures/late.svg'],
    'a ready picture is there in the turn that shows it',
  );
  await evaluate(`(async () => {
    loader.load('app:early.svg', null)
    const some = [1, 2, 3].map(() => picture('width: 4px; height: 4px'))
    for (const e of some) loader.show(e, 'app:early.svg')
    await Promise.all(some.map(loaded))
    await settle()
    const later = picture('width: 4px; height: 4px')
    loader.show(later, 'app:early.svg')
    await loaded(later)
  })()`);
  same(
    [count('late.svg'), count('early.svg')],
    [1, 1],
    'each source is requested once',
  );
  same(
    await evaluate(`resolved`),
    ['app:late.svg', 'app:early.svg'],
    'the hook hears each name once, as the card wrote it',
  );

  // A source changed before it has loaded, and one taken away.
  same(
    await evaluate(`(async () => {
      const e = picture('width: 4px; height: 4px')
      loader.load('app:first.svg', null)
      loader.load('app:second.svg', null)
      loader.show(e, 'app:first.svg')
      loader.show(e, 'app:second.svg')
      await loaded(e)
      await settle()
      const late = picture('width: 4px; height: 4px')
      loader.show(late, 'app:first.svg')
      const there = late.complete
      loader.show(e, null)
      return [there, e.hasAttribute('src')]
    })()`),
    [true, false],
    'a source nothing has drawn yet is still held, and no source is no picture',
  );
  same([count('first.svg'), count('second.svg')], [1, 1], 'one request each');

  // Failures, and what a raster file and a file cut short answer.
  await evaluate(
    `loader.load('app:missing.png', null); loader.load('app:star.png', null)`,
  );
  await waitFor(
    `of('app:missing.png').length === 1 && of('app:star.png').length === 2`,
    'a missing and a raster picture',
  );
  same(await evaluate(`of('app:missing.png')`), [{
    kind: 'failed',
    source: 'app:missing.png',
  }], 'a missing file fails and is never ready');
  const raster = await evaluate<{ width: number; height: number }[]>(
    `of('app:star.png')`,
  );
  check(
    (raster[0]?.width ?? 0) > 0 && (raster[0]?.height ?? 0) > 0,
    `a PNG has its size: ${JSON.stringify(raster)}`,
  );
  await evaluate(
    `fetch('/pictures/star.png').then((r) => r.arrayBuffer()).then((b) => { window.cut = URL.createObjectURL(new Blob([b.slice(0, b.byteLength * 0.8)])); loader.load(cut, null) })`,
  );
  await waitFor(
    `window.cut !== undefined && of(cut).length === 2`,
    'a file cut short',
  );
  same(
    await evaluate(`of(cut).map((e) => e.kind)`),
    ['loaded', 'ready'],
    'a file cut short is drawn, as a browser draws it',
  );

  // Inline markup: loaded as text, with every character a URL would lose.
  const markup =
    `<svg xmlns="http://www.w3.org/2000/svg"\nwidth="12"\nheight="7"><!-- 50% #é "字" --><rect width="12" height="7" fill="#f00"/></svg>`;
  await evaluate(
    `loader.load('svg-content:a', ${
      JSON.stringify(markup)
    }); loader.load('svg-content:b', '<svg'); loader.load('svg-content:c', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"/>')`,
  );
  await waitFor(
    `['a', 'b', 'c'].every((n) => of('svg-content:' + n).length === (n === 'b' ? 1 : 2))`,
    'inline markup',
  );
  same(
    await evaluate(
      `['a', 'b', 'c'].map((n) => { const [e] = of('svg-content:' + n); return [e.kind, e.width ?? null, e.height ?? null] })`,
    ),
    [['loaded', 12, 7], ['failed', null, null], ['loaded', 150, 150]],
    'the sizes of inline markup',
  );
  same(
    await evaluate(
      `resolved.filter((source) => source.startsWith('svg-content'))`,
    ),
    [],
    'the hook is not asked for markup',
  );

  // Forgotten sources answer nothing and can be loaded again.
  await evaluate(
    `(async () => { events.length = 0; loader.load('app:slow.svg', null); loader.forget('app:slow.svg'); loader.forget('svg-content:a'); await settle(300) })()`,
  );
  same(await evaluate(`events`), [], 'a forgotten source answers nothing');
  same(
    await evaluate(
      `(() => { try { loader.show(picture(''), 'svg-content:a') } catch (error) { return error.message } })()`,
    ),
    'picture svg-content:a is shown before it is loaded',
    'and is not shown',
  );
  await evaluate(`loader.load('svg-content:a', ${JSON.stringify(markup)})`);
  await waitFor(`of('svg-content:a').length === 2`, 'the same markup again');

  // A request's CORS mode and referrer policy are the element's, and one request serves both.
  await evaluate(
    `(async () => { loader.load('app:cors.svg', null, { crossorigin: 'anonymous', referrerpolicy: 'no-referrer' }); const e = picture('width: 4px; height: 4px'); e.crossOrigin = 'anonymous'; e.referrerPolicy = 'no-referrer'; loader.show(e, 'app:cors.svg'); await loaded(e); await settle() })()`,
  );
  same([count('cors.svg'), headers['/pictures/cors.svg']], [1, [
    'cors',
    undefined,
  ]], 'the mode and the referrer of a request');

  // What Chrome's sheet gives an <img>, and what is stated against `*`.
  same(
    await evaluate(`(() => {
      const frame = document.createElement('iframe')
      document.body.append(frame)
      const d = frame.contentDocument
      const [img, plain] = ['img', 'x-plain'].map((tag) => d.body.appendChild(d.createElement(tag)))
      const [a, b] = [img, plain].map((e) => d.defaultView.getComputedStyle(e))
      const found = [...a].filter((name) => a.getPropertyValue(name) !== b.getPropertyValue(name) && !/^(width|height|inline-size|block-size|perspective-origin|transform-origin|overflow-(block|inline))$/.test(name)).map((name) => name + ': ' + a.getPropertyValue(name))
      frame.remove()
      return found.sort()
    })()`),
    [
      'overflow-clip-margin: content-box',
      'overflow-x: clip',
      'overflow-y: clip',
    ],
    'Chrome\'s own rules for an <img>',
  );
  same(
    await evaluate(
      `(() => { const s = getComputedStyle(picture('overflow: visible')); return [s.overflow, s.overflowClipMargin] })()`,
    ),
    ['clip', 'content-box'],
    'the stated values hold against * and an inline overflow',
  );

  // What is drawn.
  await evaluate(`root.replaceChildren()`);
  await evaluate(
    `loader.show(picture('position: absolute; left: 10px; top: 10px; width: 80px; height: 60px'), 'app:missing.png')`,
  );
  await evaluate(`settle()`);
  same(
    await painted(),
    [10, 10, 90, 70],
    'a broken picture has the browser\'s outline and icon, as in web-core',
  );
  await evaluate(`(async () => {
    root.replaceChildren()
    loader.load('svg-content:red', ${JSON.stringify(svg(40, 10))})
    const e = picture('position: absolute; box-sizing: border-box; left: 10px; top: 20px; width: 100px; height: 60px; padding: 5px 6px 7px 8px; object-fit: cover; overflow: visible')
    loader.show(e, 'svg-content:red')
    await loaded(e)
    await settle()
  })()`);
  same(
    await painted(),
    [18, 25, 104, 73],
    'a cover picture fills its content box and leaves its padding',
  );

  // The end of the view.
  await evaluate(
    `(async () => { events.length = 0; loader.load('app:slow.svg', null); loader.dispose(); await settle(300) })()`,
  );
  same(await evaluate(`events`), [], 'a disposed loader answers nothing');
}

await runCheckPage({
  name: 'picture check',
  needs: ['runtime/picture-loader.js'],
  html,
  serve: (url, request) => {
    requests.push(url.pathname);
    headers[url.pathname] = [request['sec-fetch-mode'], request.referer];
    const file = path.basename(url.pathname);
    if (file === 'star.png') return { file: star };
    return url.pathname.startsWith('/pictures/') && file.endsWith('.svg')
      ? { text: svg(40, 20), type: 'image/svg+xml' }
      : undefined;
  },
  metrics: { width: 400, height: 400 },
  run,
});
