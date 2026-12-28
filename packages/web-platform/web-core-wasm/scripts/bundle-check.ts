// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Checks how a bundle is loaded (`ts/runtime/resource-loader.ts` and the decode
// worker) in headless Chrome: the request and its `fetch` event, what a load
// answers for a bundle, for Lynx XML, and for what is neither, that a bundle
// which breaks in a later section gives nothing, that loads of one URL do not
// mix, and that the document has one decode worker. It also checks that the
// style sheet of a bundle a card loads applies to the whole page, once.
//
// Run after `pnpm turbo build --filter @lynx-js/web-core-wasm`:
//   node scripts/bundle-check.ts [--chrome <path>]

import {
  encode as encodeBundle,
  encodeLynxXML,
} from '@lynx-js/web-core/encode';

import { bundleSections } from './bundle-sections.ts';
import {
  check,
  evaluate,
  lynxViewTag,
  runCheckPage,
  same,
  waitFor,
} from './chrome-check.ts';

const xml = (color: string): string =>
  `<lynx engine-version="4.2"><style>.a { color: ${color} }</style><script thread="main">
const page = __CreatePage('0', 0)
__SetClasses(page, 'a')
__FlushElementTree()
</script></lynx>`;

function encode(color: string): Uint8Array<ArrayBuffer> {
  const encoded = encodeLynxXML(xml(color));
  if (!encoded.success) throw new Error(encoded.message);
  return Uint8Array.from(encoded.buffer);
}
const red = encode('red');
const blue = encode('blue');

const two = (extra: string): string =>
  xml('red').replace(
    '</lynx>',
    `<script thread="background">globalThis.ran = 1</script>${extra}</lynx>`,
  );

type Tasm = Parameters<typeof encodeBundle>[0];

const backgrounds = (rules: Record<string, string>): unknown[] =>
  Object.entries(rules).map(([name, color]) => ({
    type: 'StyleRule',
    selectorText: { value: `.${name}` },
    style: [{ name: 'background-color', value: color }],
    variables: {},
  }));

/** A lazy bundle with `rules` in its `StyleInfo` and in its `CSS` section, and `apart` in a section alone. */
function lazyBundle(
  rules: Record<string, string>,
  apart: Record<string, string>,
): Uint8Array {
  const section = (ruleList: unknown[]): unknown => ({
    encoding: 'CSS',
    content: { ruleList },
  });
  return encodeBundle(
    {
      styleInfo: { '0': backgrounds(rules) },
      manifest: {},
      cardType: 'react',
      appType: 'DynamicComponent',
      pageConfig: {},
      lepusCode: { root: 'module.exports = "component"' },
      customSections: {
        CSS: section(backgrounds(rules)),
        apart: section(backgrounds(apart)),
      },
      elementTemplates: {},
    } as unknown as Tasm,
  );
}

/** A card that leaves the page one function per step. The first two flush nothing. */
const lazyStyles = `<lynx engine-version="4.2"><style>
.both, .first, .second, .apart { background-color: red; height: 10px }
</style><script thread="main">
const page = __CreatePage('0', 0)
for (const name of ['both', 'first', 'second', 'apart']) {
  const element = __CreateView(0)
  __SetID(element, name)
  __SetClasses(element, name)
  __AppendElement(page, element)
}
__FlushElementTree()
const adopt = (section) => __AdoptStyleSheet(__LoadStyleSheet(section, '/first.web.bundle'))
parent.styleSteps = {
  first: () => lynx.fetchBundle('/first.web.bundle').then(() => parent.stepped('first')),
  second: () => __QueryComponent('/second.web.bundle', () => parent.stepped('second')),
  adopt: () => { adopt('CSS'); adopt('CSS'); __FlushElementTree() },
  apart: () => { adopt('apart'); __FlushElementTree() },
}
</script></lynx>`;

const files: Record<string, string | Uint8Array> = {
  '/lazy-styles.xml': lazyStyles,
  '/first.web.bundle': lazyBundle(
    { both: 'blue', first: 'blue' },
    { apart: 'blue' },
  ),
  '/second.web.bundle': lazyBundle({ both: 'green', second: 'green' }, {}),
  '/red.web.bundle': red,
  '/blue.web.bundle': blue,
  '/cut.web.bundle': red.subarray(0, red.length - 20),
  '/label.web.bundle': Uint8Array.from([...red, 8, 0, 0, 0, 0, 0, 0, 0]),
  '/card.xml': xml('red'),
  '/two.xml': two(''),
  '/named-script.xml': two(
    '<script thread="background" src="https://cards.example/a.js"></script>',
  ),
  '/named-style.xml': two('<style src="https://cards.example/a.css"></style>'),
  '/several.xml': two('<script thread="background">1</script>'),
  '/other.bin': 'neither a bundle nor a card',
  '/card.json': '{"styleInfo":{}}',
};
/** The `Accept` header of each request, by path. */
const accepts: [string, string | undefined][] = [];

const html = `<!doctype html><meta charset="utf-8"><body><script type="module">
window.errors = []
document.addEventListener('error', (event) => { if (event.detail) errors.push([event.target.id, event.detail.error.message, event.detail.release, event.detail.fileName]) }, true)
window.loads = []
window.revoked = []
const { revokeObjectURL } = URL
URL.revokeObjectURL = (url) => { revoked.push(url); revokeObjectURL.call(URL, url) }
window.readable = (url) => fetch(url).then((response) => response.text(), () => undefined)
document.addEventListener('load', (event) => { if (event.target.localName === '${lynxViewTag}') loads.push(event.target.id) }, true)
await import('/dist/client/index.js')
const { loadBundle } = await import('/dist/runtime/resource-loader.js')
const describe = (sections) => Object.fromEntries(Object.entries(sections).map(([name, value]) => [name, typeof value === 'string' ? JSON.parse(value) : value.constructor.name + ' ' + [...value].join()]).sort(([a], [b]) => a < b ? -1 : 1))
window.manifests = new Map()
window.load = (path, listener) => {
  const target = new EventTarget()
  if (listener) target.addEventListener('fetch', listener)
  return loadBundle(target, location.origin + path).then(({ sections, manifest }) => { manifests.set(path, manifest); return describe(sections) }, (error) => error.name + ': ' + error.message)
}
window.bytes = async (path) => (await fetch(path)).arrayBuffer()
window.openCard = (id, url) => {
  const view = document.createElement('${lynxViewTag}')
  view.id = id
  view.style.cssText = 'display: block; width: 300px; height: 100px'
  view.url = url
  document.body.append(view)
}
window.ready = true
</script>`;

function described(bundle: Uint8Array): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(bundleSections(bundle)).map(([name, value]) => [
      name,
      typeof value === 'string'
        ? JSON.parse(value) as unknown
        : `Uint8Array ${[...(value as Uint8Array)].join()}`,
    ]).sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)),
  );
}

async function run(): Promise<void> {
  same(
    await evaluate(`load('/red.web.bundle')`),
    described(red),
    'a load gives each section with the bytes the bundle has',
  );
  const asked = accepts.find(([path]) => path === '/red.web.bundle');
  check(
    asked?.[1] === 'application/octet-stream, application/json',
    `the request has an Accept header: ${JSON.stringify(asked)}`,
  );
  same(
    await evaluate(
      `new Promise((resolve) => load('/red.web.bundle', (event) => { event.respondWith(bytes('/red.web.bundle').then((body) => new Response(body))); resolve([event.type, event.request.url === location.origin + '/red.web.bundle', event.request.headers.get('Accept'), event.bubbles, event.composed]) }))`,
    ),
    ['fetch', true, asked?.[1], true, true],
    'the fetch event has the same request',
  );

  const requests = accepts.length;
  const answered = (response: string): Promise<unknown> =>
    evaluate(
      `load('/none.web.bundle', (event) => event.respondWith(${response}))`,
    );
  same(
    await answered(
      `bytes('/blue.web.bundle').then((body) => new Response(body))`,
    ),
    described(blue),
    'a listener answers for the network',
  );
  check(
    !accepts.slice(requests).some(([path]) => path === '/none.web.bundle'),
    'and the bundle is not requested',
  );
  const failures: [string, unknown, string][] = [
    [
      'a missing bundle',
      await evaluate(`load('/none.web.bundle')`),
      'Error: Failed to fetch template: Not Found',
    ],
    [
      'an answer with another status',
      await answered(
        `new Response('x', { status: 201, statusText: 'Created' })`,
      ),
      'Error: Failed to fetch template: Created',
    ],
    [
      'an answer that is no response',
      await answered(`'text'`),
      'TypeError: respondWith() did not resolve to a Response.',
    ],
    [
      'an answer that rejects',
      await answered(`Promise.reject(new Error('offline'))`),
      'TypeError: The fetch event response was rejected: offline',
    ],
    [
      'an unknown section after whole ones',
      await evaluate(`load('/label.web.bundle')`),
      'Error: Unknown section label: 8',
    ],
  ];
  for (const [what, failure, text] of failures) same(failure, text, what);
  const texts = await evaluate<unknown[]>(
    `Promise.all(['/cut.web.bundle', '/other.bin', '/card.json'].map((path) => load(path)))`,
  );
  for (const text of texts) console.log(String(text));
  check(
    texts.every((text) => typeof text === 'string'),
    'a cut bundle, a file that is none and a JSON artifact fail',
  );
  check(
    String(texts[2]).includes('Cannot post raw sections of'),
    `a JSON artifact fails with the worker's reason: ${String(texts[2])}`,
  );

  const compiled = await evaluate<Record<string, unknown> | string>(
    `load('/card.xml')`,
  );
  same(
    typeof compiled === 'string' ? compiled : Object.keys(compiled),
    Object.keys(described(red)),
    'Lynx XML is compiled to the sections of a bundle',
  );

  // The background scripts are a blob URL each, made in the decode worker.
  await evaluate(`load('/two.xml')`);
  const paths = `Object.keys(manifests.get('/two.xml'))`;
  const script = `manifests.get('/two.xml')['/app-service.js']`;
  same(
    await evaluate(paths),
    ['/app-service.js'],
    'a load gives the background scripts by path',
  );
  check(
    (await evaluate<string>(`readable(${script})`)).includes(
      'globalThis.ran = 1',
    ),
    'whose URL gives the script',
  );
  same(
    await evaluate(`(URL.revokeObjectURL(${script}), readable(${script}))`),
    undefined,
    'and which the page can revoke',
  );
  for (
    const path of ['/named-script.xml', '/named-style.xml', '/several.xml']
  ) {
    const before = await evaluate<number>(`revoked.length`);
    same(
      await evaluate(`load('${path}')`),
      'Error: this card names a script or style sheet by URL, or has several scripts of one thread, which web-core-wasm does not support yet',
      `${path} is refused`,
    );
    check(
      (await evaluate<number>(`revoked.length`)) > before,
      `and the script URLs of ${path} are revoked`,
    );
  }

  same(
    await evaluate(
      `Promise.all([
        load('/same.web.bundle', (event) => event.respondWith(new Promise((resolve) => setTimeout(resolve, 50)).then(() => bytes('/red.web.bundle')).then((body) => new Response(body)))),
        load('/same.web.bundle', (event) => event.respondWith(bytes('/blue.web.bundle').then((body) => new Response(body)))),
        load('/same.web.bundle', (event) => event.respondWith(bytes('/cut.web.bundle').then((body) => new Response(body)))).then((failed) => typeof failed),
      ])`,
    ),
    [described(red), described(blue), 'string'],
    'three loads of one URL at once each get their own answer',
  );

  await evaluate(
    `(openCard('one', '/red.web.bundle'), openCard('two', '/red.web.bundle'), openCard('xml', '/card.xml'), openCard('cut', '/label.web.bundle'), openCard('json', '/card.json'), void 0)`,
  );
  await waitFor(
    `loads.length === 3 && errors.length === 2`,
    'three views are drawn and two fail',
  );
  same(
    await evaluate(`[loads.toSorted(), errors.toSorted()]`),
    [
      ['one', 'two', 'xml'],
      [
        ['cut', 'Unknown section label: 8', '', ''],
        ['json', String(texts[2]).replace(/^Error: /, ''), '', ''],
      ],
    ],
    'a failed load is an error event of its view',
  );
  same(
    await evaluate(
      `['xml', 'cut'].map((id) => document.getElementById(id).shadowRoot.querySelector('[l-root].a') !== null)`,
    ),
    [true, false],
    'nothing of the broken bundle is drawn',
  );
  await evaluate(`openCard('gone', '/two.xml')`);
  await waitFor(`loads.includes('gone')`, 'a view with a background script');
  const kept = await evaluate<number>(`revoked.length`);
  await evaluate(`document.getElementById('gone').remove()`);
  await waitFor(
    `revoked.length === ${String(kept + 1)}`,
    'the script URL of a removed view to be revoked',
  );
  same(
    await evaluate(`readable(revoked.at(-1))`),
    undefined,
    'a removed view leaves no script URL',
  );
  await checkLazyStyles();
  same(
    await evaluate(
      `performance.getEntriesByType('resource').filter(({ name }) => name.endsWith('/dist/decode-worker/index.js')).length`,
    ),
    1,
    'the document has started one decode worker',
  );
}

/** The backgrounds of `lazyStyles`' views. */
async function checkLazyStyles(): Promise<void> {
  const colors = (): Promise<Record<string, string>> =>
    evaluate(
      `Object.fromEntries(['both', 'first', 'second', 'apart'].map((id) => [id, getComputedStyle(document.getElementById('styles').shadowRoot.querySelector('#' + id)).backgroundColor]))`,
    );
  const [red, green, blue] = [
    'rgb(255, 0, 0)',
    'rgb(0, 128, 0)',
    'rgb(0, 0, 255)',
  ] as const;
  await evaluate(
    `(window.steps = [], window.stepped = (name) => { steps.push(name) }, openCard('styles', '/lazy-styles.xml'), void 0)`,
  );
  await waitFor(`loads.includes('styles')`, 'the card of the lazy styles');
  const card = { both: red, first: red, second: red, apart: red };
  same(await colors(), card, 'the card has its own colours');
  await evaluate(`void styleSteps.first()`);
  await waitFor(`steps.includes('first')`, 'the first lazy bundle');
  const first = { ...card, both: blue, first: blue };
  same(
    await colors(),
    first,
    'the sheet of a fetched bundle applies to the page, with no call of the card',
  );
  await evaluate(`void styleSteps.second()`);
  await waitFor(`steps.includes('second')`, 'the second lazy bundle');
  const second = { ...first, both: green, second: green };
  same(
    await colors(),
    second,
    'so does the sheet of a queried component, after the one before it',
  );
  await evaluate(`void styleSteps.adopt()`);
  same(
    await colors(),
    second,
    'adopting the section of a sheet that applies already adds nothing',
  );
  await evaluate(`void styleSteps.apart()`);
  same(
    await colors(),
    { ...second, apart: blue },
    'a section the StyleInfo does not have applies when it is adopted',
  );
}

await runCheckPage({
  name: 'bundle check',
  needs: ['client/index.js', 'decode-worker/index.js'],
  html,
  serve(url, headers) {
    accepts.push([url.pathname, headers.accept]);
    const text = files[url.pathname];
    return text === undefined
      ? undefined
      : { text, type: 'application/octet-stream' };
  },
  run,
});
