// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The engine's Worker (`ts/engine-worker/`) in a real Chrome: that cards run
// there and draw in the page, and that the cards of one Worker are apart.
//
//   pnpm turbo build --filter @lynx-js/web-core-wasm
//   node scripts/engine-worker-check.ts [--chrome <path>]
//
// The cards are Lynx XML written here, but for one compiled ReactLynx card. A
// card says what it found by `_ReportError`, whose value the element's `error`
// event carries. `SETUP` runs in the Worker before its program: it counts the
// WebAssembly instances and engines, and makes a call trap. Checked:
//
// - The first screen of a card with a main-thread script alone, from the one
//   Worker of the page, with no `<iframe>`.
// - A card whose background script changes what is drawn, and a ReactLynx card
//   whose state a tap changes.
// - What the names of a card are, one written on `globalThis` and read bare
//   among them, and that two views do not see each other's.
// - An error the entry throws, one of a promise, and one of a page with two
//   views, which is nobody's.
// - The timers and frames of a removed view end, and its engine is freed.
// - A turn of the wheel is taken in its listener, over a scroller and only on
//   its axis, and scrolls.
// - After a trap the next view runs on a second instance of the same Worker.
// - A Worker that cannot be loaded is the error of the view that needs it, and
//   the next view starts another.

import { encodeLynxXML } from '@lynx-js/web-core/encode';
import path from 'node:path';

import type { DevToolsEvent } from './chrome.ts';
import {
  check,
  dist,
  evaluate,
  lynxViewTag,
  mouse,
  runCheckPage,
  same,
  session,
  waitFor,
} from './chrome-check.ts';

function encode(main: string, background = ''): Uint8Array {
  const script = background === ''
    ? ''
    : `<script thread="background">${background}</script>`;
  const encoded = encodeLynxXML(
    `<lynx engine-version="4.2"><script thread="main">${main}</script>${script}</lynx>`,
  );
  if (!encoded.success) throw new Error(encoded.message);
  return encoded.buffer;
}

const BOX = `
const box = (id, style) => {
  const element = __CreateView(0)
  __SetID(element, id)
  __SetInlineStyles(element, style)
  return element
}
`;

const cards: Record<string, Uint8Array> = {
  plain: encode(`${BOX}
globalThis.renderPage = () => {
  __AppendElement(__CreatePage('0', 0), box('drawn', 'width: 30px; height: 20px; background-color: rgb(1, 2, 3)'))
}`),
  talks: encode(
    `${BOX}
let drawn
globalThis.renderPage = () => {
  drawn = box('drawn', 'width: 30px; height: 20px')
  __AppendElement(__CreatePage('0', 0), drawn)
}
lynx.getJSContext().addEventListener('wide', ({ data }) => {
  __AddInlineStyle(drawn, 'width', data + 'px')
  __FlushElementTree()
})`,
    `lynx.getCoreContext().dispatchEvent({ type: 'wide', data: 70 })`,
  ),
  names: encode(`
const thrown = (run) => { try { run(); return 'nothing' } catch (error) { return error.name } }
globalThis.written = 1
const read = written
written = 2
globalThis.renderPage = () => {
  __CreatePage('0', 0)
  const { queueMicrotask: queue, structuredClone: clone } = globalThis
  globalThis.queueMicrotask(() => {
    _ReportError({
      read,
      written: globalThis.written,
      self: self === globalThis,
      standard: globalThis.Object === Object,
      constructors: typeof globalThis.URL,
      clone: clone([1])[0] + globalThis.structuredClone([1])[0],
      receiver: typeof this,
      absent: [typeof navigator, typeof postMessage, typeof window, typeof document],
      unwritten: thrown(() => { neverWritten = 1 }),
      frames: typeof globalThis.requestAnimationFrame,
      now: globalThis.performance.now() > 0,
    })
  })
}`),
  label: encode(`
globalThis.renderPage = () => {
  __CreatePage('0', 0)
  globalThis.label = lynx.__globalProps.label
  Array = undefined
  setTimeout(() => { _ReportError([label, typeof globalThis.ownOf]) }, 100)
  globalThis['ownOf' + label] = true
}`),
  fails: encode(`${BOX}
globalThis.renderPage = () => {
  __AppendElement(__CreatePage('0', 0), box('drawn', 'width: 30px; height: 20px'))
  Promise.reject(new TypeError('left'))
  Promise.reject({ uncloned: () => {}, toString: () => 'a function inside' })
}
throw new RangeError('entry')`),
  rejects: encode(`
globalThis.renderPage = () => {
  __CreatePage('0', 0)
  setTimeout(() => { Promise.reject(new Error('whose')) }, 300)
}`),
  ticks: encode(`
const counts = Function('return this')().counts = { interval: 0, frame: 0 }
globalThis.renderPage = () => {
  __CreatePage('0', 0)
  setInterval(() => { counts.interval += 1 }, 1)
  const frame = () => { counts.frame += 1; lynx.requestAnimationFrame(frame) }
  frame()
}`),
  scrolls: encode(`${BOX}
globalThis.renderPage = () => {
  const scroller = __CreateScrollView(0)
  __SetID(scroller, 'scroller')
  __SetAttribute(scroller, 'scroll-y', true)
  __SetInlineStyles(scroller, 'width: 100px; height: 100px')
  __AppendElement(scroller, box('tall', 'width: 100px; height: 1000px'))
  __AppendElement(__CreatePage('0', 0), scroller)
}`),
  traps: encode(`
globalThis.renderPage = () => {
  __CreatePage('0', 0)
  setTimeout(() => {
    Function('return this')().traps = true
    try { __FlushElementTree() } catch (error) { _ReportError([error.name, error instanceof Error]) }
  }, 100)
}`),
};

const react = path.resolve(
  dist,
  '../../web-core-wasm-fixtures/dist/web-core-e2e/basic-bindtap.web.bundle',
);

/** `traps` makes the next flush the glue's call with a string past the end of the memory, which leaves the engine borrowed. */
const SETUP = String.raw`
self.instances = 0
self.engines = 0
self.traps = false
const { instantiate } = WebAssembly
WebAssembly.instantiate = async (module, imports) => {
  const { exports } = await instantiate.call(WebAssembly, module, imports)
  self.instances += 1
  return { module, instance: { exports: {
    ...exports,
    engine_new(...values) {
      self.engines += 1
      return exports.engine_new(...values)
    },
    __wbg_engine_free(...values) {
      self.engines -= 1
      return exports.__wbg_engine_free(...values)
    },
    engine_flush(pointer) {
      if (!self.traps) return exports.engine_flush(pointer)
      self.traps = false
      return exports.engine_loadBundle(pointer, 0xfffffff0, 8, 0xfffffff0, 8)
    },
  } } }
}
`;

const page = (before: string): string =>
  `<!doctype html><html><head><meta charset="utf-8"><style>body { margin: 0; height: 3000px }</style></head><body><script type="module">${before}
window.errors = []
window.loads = []
document.addEventListener('error', (event) => {
  if (event.detail === undefined) return
  const { error, fileName } = event.detail
  errors.push([event.target.id, error instanceof Error ? error.name + ': ' + error.message : error, fileName])
}, true)
document.addEventListener('load', (event) => { if (event.target.localName === '${lynxViewTag}') loads.push(event.target.id) }, true)
await import('/dist/client/index.js')
window.openCard = (id, card, globalProps = {}) => {
  const view = document.createElement('${lynxViewTag}')
  view.id = id
  view.style.cssText = 'display: block; width: 300px; height: 200px'
  view.globalProps = globalProps
  view.url = '/' + card + '.web.bundle'
  document.body.append(view)
}
window.boxOf = (id, inside) => {
  const { width, height } = document.getElementById(id).shadowRoot.getElementById(inside)?.getBoundingClientRect() ?? {}
  return [width, height]
}
window.ready = true
</script></body></html>`;

/** Asks for a file that is not there in the place of the first two engine Workers, the entry's and the first view's. */
const MISSING = `
let missing = 2
const { Worker } = window
window.Worker = class extends Worker {
  constructor(url, options) {
    super(String(url).includes('/dist/engine-worker/') && missing-- > 0 ? '/missing.js' : url, options)
  }
}`;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function open(id: string, card: string, props = {}): Promise<void> {
  await evaluate(
    `openCard(${JSON.stringify(id)}, ${JSON.stringify(card)}, ${
      JSON.stringify(props)
    })`,
  );
  await waitFor(
    `loads.includes(${JSON.stringify(id)})`,
    `the view ${id} is drawn`,
  );
}

const close = (...ids: string[]): Promise<void> =>
  evaluate(
    `(${
      JSON.stringify(ids)
    }.forEach((id) => document.getElementById(id).remove()), errors.length = loads.length = 0, void 0)`,
  );

const engineWorkers: string[] = [];

/** Runs `SETUP` in the engine's Worker before its program, and lets every Worker go on. */
async function attached(event: DevToolsEvent): Promise<void> {
  if (event.method !== 'Target.attachedToTarget') return;
  const id = event.params['sessionId'] as string;
  const { url } = event.params['targetInfo'] as { url: string };
  if (url.includes('/dist/engine-worker/')) {
    engineWorkers.push(id);
    await evaluate(SETUP, id);
  }
  await session.send('Runtime.runIfWaitingForDebugger', {}, id);
}

const inWorker = <T>(expression: string): Promise<T> =>
  evaluate<T>(expression, engineWorkers[0]);

async function checkFirstScreens(): Promise<void> {
  await open('plain', 'plain');
  same(await evaluate(`boxOf('plain', 'drawn')`), [30, 20], 'a card is drawn');
  same(
    await evaluate(
      `[document.querySelectorAll('iframe').length, document.getElementById('plain').shadowRoot.querySelectorAll('iframe').length]`,
    ),
    [0, 0],
    'no frame is made',
  );
  await open('talks', 'talks');
  await waitFor(
    `boxOf('talks', 'drawn')[0] === 70`,
    'what the background script says is drawn',
  );
  await open('react', 'react');
  const color =
    `getComputedStyle(document.getElementById('react').shadowRoot.getElementById('target')).backgroundColor`;
  same(
    await evaluate(color),
    'rgb(255, 192, 203)',
    'a ReactLynx card is drawn',
  );
  await evaluate(
    `document.getElementById('react').shadowRoot.getElementById('target').click()`,
  );
  await waitFor(
    `${color} === 'rgb(0, 128, 0)'`,
    'a tap reaches the background script and its update is drawn',
  );
  same(engineWorkers.length, 1, 'three views have one engine Worker');
  same(
    await inWorker(`[instances, engines]`),
    [1, 3],
    'and an engine each of one instance',
  );
  same(await evaluate(`errors`), [], 'no error is reported');
  await close('plain', 'talks', 'react');
}

async function checkNames(): Promise<void> {
  await open('names', 'names');
  await waitFor(`errors.length > 0`, 'the card says what its names are');
  same(await evaluate(`errors`), [['names', {
    read: 1,
    written: 2,
    self: true,
    standard: true,
    constructors: 'function',
    clone: 2,
    receiver: 'undefined',
    absent: ['undefined', 'undefined', 'undefined', 'undefined'],
    unwritten: 'ReferenceError',
    frames: 'function',
    now: true,
  }, 'lepus.js']], 'the names of a card');
  await close('names');
  await evaluate(
    `(openCard('left', 'label', { label: 'left' }), openCard('right', 'label', { label: 'right' }))`,
  );
  await waitFor(`errors.length === 2`, 'two views say their global');
  same(
    await evaluate(`errors.map(([id, value]) => [id, value]).sort()`),
    [['left', ['left', 'undefined']], ['right', ['right', 'undefined']]],
    'each view reads its own global of one name',
  );
  same(
    await inWorker(
      `[typeof label, typeof ownOfleft, typeof lynx, typeof Array, typeof __CreateView]`,
    ),
    ['undefined', 'undefined', 'undefined', 'function', 'undefined'],
    'nothing of a card is on the global object of the Worker',
  );
  await close('left', 'right');
}

async function checkErrors(): Promise<void> {
  await open('fails', 'fails');
  await waitFor(`errors.length >= 3`, 'the errors of a script');
  same(await evaluate(`errors`), [
    ['fails', 'RangeError: entry', 'lepus.js'],
    ['fails', 'TypeError: left', 'lepus.js'],
    ['fails', 'Error: a function inside', 'lepus.js'],
  ], 'an entry that throws and rejections are errors of the card');
  same(
    await evaluate(`boxOf('fails', 'drawn')`),
    [30, 20],
    'which is drawn all the same',
  );
  await close('fails');
  await open('rejects', 'rejects');
  await open('beside', 'plain');
  await sleep(500);
  same(
    await evaluate(`errors`),
    [],
    'a rejection with two views is reported by neither',
  );
  await close('rejects', 'beside');
}

async function checkEnd(): Promise<void> {
  await open('ticks', 'ticks');
  const deadline = Date.now() + 5000;
  while (
    !(await inWorker<boolean>(`counts.interval > 3 && counts.frame > 3`))
  ) {
    if (Date.now() > deadline) break;
    await sleep(20);
  }
  check(
    await inWorker(`counts.interval > 3 && counts.frame > 3`),
    'the timers and the frames of a card run',
  );
  await close('ticks');
  await sleep(100);
  const stopped = await inWorker(`counts`);
  await sleep(200);
  same(await inWorker(`counts`), stopped, 'those of a removed view end');
  same(await inWorker(`engines`), 0, 'every engine is freed');
}

async function checkWheel(): Promise<void> {
  await open('scrolls', 'scrolls');
  await evaluate(`(window.turns = [], window.scrollTo(0, 0),
    document.addEventListener('wheel', (event) => { turns.push(event.defaultPrevented) }))`);
  const scroller =
    `document.getElementById('scrolls').shadowRoot.getElementById('scroller')`;
  const top =
    `[...document.getElementById('scrolls').shadowRoot.querySelectorAll('*')].some((element) => element.scrollTop > 0)`;
  const at = await evaluate<{ x: number; y: number }>(
    `(({ x, y }) => ({ x: x + 50, y: y + 50 }))(${scroller}.getBoundingClientRect())`,
  );
  await mouse('mouseMoved', at);
  const turn = async (
    x: number,
    deltaX: number,
    deltaY: number,
  ): Promise<void> => {
    await session.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x,
      y: at.y,
      deltaX,
      deltaY,
    });
  };
  await turn(at.x, 0, 40);
  await waitFor(top, 'a turn over the scroller scrolls it');
  await turn(at.x, 40, 0);
  await turn(at.x + 150, 0, 40);
  await waitFor(`turns.length === 3`, 'three turns');
  same(
    await evaluate(`turns`),
    [true, false, false],
    'a turn is taken over the scroller on its axis alone',
  );
  await close('scrolls');
}

async function checkRetirement(): Promise<void> {
  await open('traps', 'traps');
  await waitFor(`errors.length > 0`, 'a trap the card catches');
  same(
    await evaluate(`errors[0][1]`),
    ['RuntimeError', true],
    'a trap is an error of the card',
  );
  await open('next', 'plain');
  same(await evaluate(`boxOf('next', 'drawn')`), [30, 20], 'the next is drawn');
  same(await inWorker(`instances`), 2, 'on a second instance');
  same(engineWorkers.length, 1, 'of the same Worker');
  await close('traps', 'next');
}

async function checkMissingWorker(): Promise<void> {
  await evaluate(
    `(() => { window.frame = document.createElement('iframe'); frame.src = '/missing-worker'; document.body.append(frame) })()`,
  );
  await waitFor(`frame.contentWindow.ready === true`, 'the second page');
  await sleep(200);
  await evaluate(`frame.contentWindow.openCard('first', 'plain')`);
  await waitFor(
    `frame.contentWindow.errors.length > 0`,
    'the view whose Worker is missing reports it',
  );
  await evaluate(`frame.contentWindow.openCard('second', 'plain')`);
  await waitFor(
    `frame.contentWindow.loads.includes('second')`,
    'the next view starts another Worker',
  );
  same(
    await evaluate(
      `frame.contentWindow.errors.map(([id, error]) => [id, error])`,
    ),
    [['first', 'Error: the engine\'s Worker failed to load']],
    'a missing Worker is the error of one view',
  );
  await evaluate(`frame.remove()`);
}

await runCheckPage({
  name: 'engine worker check',
  needs: [
    'client/index.js',
    'engine-worker/index.js',
    'background/index.js',
    'engine/web_core_wasm.js',
    'engine/web_core_wasm_bg.wasm',
  ],
  html: page(''),
  metrics: { width: 800, height: 800 },
  serve(url) {
    if (url.pathname === '/missing-worker') {
      return { text: page(MISSING), type: 'text/html' };
    }
    if (url.pathname === '/react.web.bundle') return { file: react };
    const text = cards[/^\/(\w+)\.web\.bundle$/.exec(url.pathname)?.[1] ?? ''];
    return text && { text, type: 'application/octet-stream' };
  },
  async prepare() {
    session.listen((event) => void attached(event));
    await session.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
    });
  },
  async run() {
    await checkFirstScreens();
    await checkNames();
    await checkErrors();
    await checkEnd();
    await checkWheel();
    await checkRetirement();
    await checkMissingWorker();
  },
});
