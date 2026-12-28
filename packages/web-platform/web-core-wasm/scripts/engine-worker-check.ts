// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The engine's Worker (`ts/engine-worker/`) in a real Chrome: that cards run
// there and draw in the page, that the cards of one Worker are apart, and what is
// left of a card that is closed.
//
//   pnpm turbo build --filter @lynx-js/web-core-wasm
//   node scripts/engine-worker-check.ts [--chrome <path>]
//
// The cards are Lynx XML written here, a compiled ReactLynx card, and
// `web-core-wasm-page`, to which a case adds elements in its scope (`inEngine`).
// Every case ends with no view, no background Worker and no live engine.
// Checked:
//
// - First screens, what a background script and a tap change, in one Worker, with
//   no `<iframe>`; three views of one task have one instance and one font file.
// - The names of a card, which no other card sees, and what it replaces.
// - A relative URL a card fetches, against the document's base URL.
// - Errors: of an entry, a promise, a timer, with the release of their moment; a
//   rejection with two views, which is nobody's; a message the engine cannot
//   read and an error it throws, which end their own view.
// - A view removed at each of 25 instants of its boot, and one while the Worker
//   waits for its module: no error, its engine freed once, its scope collected. The engine of a view with a second card and of one
//   that failed to start is freed once too.
// - Code of a card that outlives its view, in promises, timers, frames and a port
//   of its own, closed at 20 instants: nothing on the console, no call of a freed
//   engine, and what the closed card still calls throws or does nothing.
// - The memory after 20 views is no larger than after the third.
// - After a trap a running view answers an event, and the next views share a new
//   instance, for which the page sends the font again; also where the card caught the trap.
// - A turn of the wheel is taken in its listener, over a scroller and only on its
//   axis, and scrolls.
// - The blur of a focused field that a flush removes is reported once, and a
//   control and the engine have one value where both post at once
//   (`docs/text-field.md`).
// - Answers about several pictures cause one flush, then the `load` events.
// - A page whose Content-Security-Policy has a nonce and no `eval` draws a card;
//   a Worker file served with a policy needs `'unsafe-eval'` in it.
// - A `<page>` of markup beside a main-thread script.
// - A `<frame>` and its card: both first screens, the height the outer card is
//   told, and that the removal of the outer view ends both.
// - What an inspector reads of the engine (`src/binding/inspect.rs`), and its
//   edits (`CardRequests`), drawn without a flush of the card's.
// - What a card's two scripts tell each other is on no channel of the page. What
//   needs the element is asked of the page and answered, and what the element
//   sends the background script comes in the order of its calls. Queries are
//   answered in their order.
// - A lazy component both scripts ask for is fetched and installed once, and
//   drawn with its style sheet.
// - `mainThreadModules`: read at the first line of a card, by default export and
//   by namespace; one that cannot be imported is one error; a map assigned later;
//   a module two views share.
// - Two frames with a background Worker in common, the page's and a
//   `SharedWorker`: a frame that is removed ends its card there, and the other
//   card goes on, its animation frames from the engine's Worker.
// - A Worker that cannot be loaded is the error of the view that needs it, and
//   the next view starts another.

import {
  encode as encodeBundle,
  encodeLynxXML,
} from '@lynx-js/web-core/encode';
import { existsSync } from 'node:fs';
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
import {
  ENGINE_TAP,
  engineRecord,
  engineWorkers,
  inEngine,
  inWorker,
  tapEngineWorkers,
} from './engine-tap.ts';
import { readMatchedStyles } from '../ts/shared/matched-styles.ts';

const packages = path.resolve(dist, '../..');
const PAGE_CARD = 'web-core-wasm-page';
const files: Record<string, string> = {
  '/card.web.bundle': path.join(
    packages,
    `web-core-wasm-fixtures/dist/${PAGE_CARD}/${PAGE_CARD}.web-${PAGE_CARD}.bundle`,
  ),
  '/react.web.bundle': path.join(
    packages,
    'web-core-wasm-fixtures/dist/web-core-e2e/basic-bindtap.web.bundle',
  ),
  '/roboto.ttf': path.join(
    packages,
    'web-core-engine/tests/fixtures/Roboto-Regular.ttf',
  ),
};
if (!Object.values(files).every((file) => existsSync(file))) {
  throw new Error(
    'a card is missing: run `pnpm turbo build --filter @lynx-js/web-core-wasm-fixtures` first',
  );
}

function encodeXml(xml: string): Uint8Array {
  const encoded = encodeLynxXML(xml);
  if (!encoded.success) throw new Error(encoded.message);
  return encoded.buffer;
}

function encode(main: string, background = ''): Uint8Array {
  const script = background === ''
    ? ''
    : `<script thread="background">${background}</script>`;
  return encodeXml(
    `<lynx engine-version="4.2"><script thread="main">${main}</script>${script}</lynx>`,
  );
}

/** The Lynx names a card has as globals, but for the Element PAPI. */
const LYNX_NAMES = [
  '__globalProps',
  'SystemInfo',
  'lynx',
  '__OnLifecycleEvent',
  '__LoadLepusChunk',
  '_AddEventListener',
  '_ReportError',
  '_SetSourceMapRelease',
  '_I18nResourceTranslation',
  '__QueryComponent',
  '__LoadStyleSheet',
  '__AdoptStyleSheet',
  '__Card__',
];

const bad = encode('let = = 1');

/** A card that keeps what its own code reads, for `checkStartNames`. */
const startNames = encode(
  `
const thrown = (run) => { try { run(); return 'nothing' } catch (error) { return error.name } }
globalThis.atStart = {
  absent: ${
    JSON.stringify(LYNX_NAMES)
  }.filter((name) => globalThis[name] === undefined),
  same: lynx === globalThis.lynx && SystemInfo === globalThis.SystemInfo && __Card__ === globalThis.__Card__,
  modules: typeof NativeModules,
  undefinedNames: [typeof navigator, typeof postMessage, typeof window],
  navigator: thrown(() => { navigator = 1 }),
  postMessage: thrown(() => { postMessage = 1 }),
  window: thrown(() => { window = 1 }),
  receiver: typeof this,
}
globalThis.props = () => __globalProps
lynx.getJSContext().addEventListener('props', ({ data }) => { globalThis.backgroundProps = data })
const createView = __CreateView
globalThis.created = 0
globalThis.__CreateView = (...values) => { created += 1; return createView(...values) }
globalThis.renderPage = () => {
  const page = __CreatePage('0', 0)
  __AppendElement(page, __CreateView(0))
}
`,
  `
const app = lynx.getApp()
app.updateGlobalProps = (props) => {
  lynx.__globalProps = props
  lynx.getCoreContext().dispatchEvent({ type: 'props', data: lynx.__globalProps })
}
`,
);
/** The header of `bad`, then a section of scripts (3) with one byte of content. */
const broken = Uint8Array.from([
  ...bad.subarray(0, 12),
  ...[3, 0, 0, 0],
  ...[1, 0, 0, 0],
  ...[7],
]);

const BOX = `
const box = (id, style) => {
  const element = __CreateView(0)
  __SetID(element, id)
  __SetInlineStyles(element, style)
  return element
}
`;

/** A lazy component: a box its style sheet sizes. */
const part = encodeBundle(
  {
    styleInfo: {
      '0': [{
        type: 'StyleRule',
        selectorText: { value: '.part' },
        style: [{ name: 'width', value: '44px' }, {
          name: 'height',
          value: '12px',
        }],
        variables: {},
      }],
    },
    manifest: {},
    cardType: 'react',
    appType: 'DynamicComponent',
    pageConfig: {},
    lepusCode: {
      root:
        `module.exports = () => { const part = __CreateView(0); __SetID(part, 'part'); __SetClasses(part, 'part'); return part }`,
    },
    customSections: {},
    elementTemplates: {},
  } as unknown as Parameters<typeof encodeBundle>[0],
);

/** The files of the main-thread modules, by path. `state.js` counts its calls. */
const modules: Record<string, string> = {
  '/modules/device.js':
    `export default { invoke: (method, ...given) => [method, ...given] }`,
  '/modules/bare.js': `export const name = 'bare'`,
  '/modules/throws.js': `throw new TypeError('no module')`,
  '/modules/state.js':
    `let calls = 0; export default { invoke: () => calls += 1 }`,
};

const cards: Record<string, Uint8Array> = {
  part,
  scripts: encode(
    `${BOX}
globalThis.renderPage = () => {
  __AppendElement(__CreatePage('0', 0), box('drawn', 'width: 30px; height: 20px'))
}
globalThis.lepus = (data) => { globalThis.called = data }
lynx.getJSContext().addEventListener('say', ({ data }) => { globalThis.said = data })
globalThis.ask = () => lynx.getJSContext().dispatchEvent({ type: 'ask', data: 'main' })`,
    `
const app = lynx.getApp()
globalThis.heard = []
app.updateGlobalProps = ({ step }) => heard.push(step)
app.GlobalEventEmitter.addListener('step', (step) => heard.push(step))
lynx.getCoreContext().addEventListener('ask', ({ data }) => {
  heard.push(data)
  lynx.getCoreContext().dispatchEvent({ type: 'say', data: 'background' })
})
globalThis.lepus = () => new Promise((done) => lynx.getNativeApp().callLepusMethod('lepus', { called: true }, done))
globalThis.query = () => new Promise((done) => lynx.createSelectorQuery().select('#drawn').fields({ id: true }, ({ id }) => done(id)).exec())
globalThis.queries = () => new Promise((done) => {
  const answers = []
  for (const selector of ['#drawn', '#nothing', '#drawn', '#none']) {
    const answered = () => { if (answers.push(selector) === 4) done(answers) }
    lynx.createSelectorQuery().select(selector).invoke({ method: 'boundingClientRect', success: answered, fail: answered }).exec()
  }
})
globalThis.native = () => new Promise((done) => NativeModules.bridge.call('ask', { a: 1 }, done))
globalThis.running = true`,
  ),
  lazy: encode(
    `
globalThis.renderPage = () => {
  const page = __CreatePage('0', 0)
  __QueryComponent('/part.web.bundle', ({ code, data }) => {
    __AppendElement(page, data.evalResult())
    __FlushElementTree()
  })
}
lynx.getJSContext().addEventListener('fetched', ({ data }) => { globalThis.fetched = data })`,
    `lynx.fetchBundle('/part.web.bundle').then(({ code }) => lynx.getCoreContext().dispatchEvent({ type: 'fetched', data: code }))`,
  ),
  modules: encode(`
const read = globalThis.read = (name) => lynx.module(name)?.invoke?.('get', 1) ?? lynx.module(name)?.name ?? typeof lynx.module(name)
globalThis.atStart = ['device', 'bare', 'gone', 'other'].map(read)
globalThis.renderPage = () => { __CreatePage('0', 0) }`),
  shares: encode(
    `
globalThis.renderPage = () => { __CreatePage('0', 0) }
globalThis.answers = {}
lynx.getJSContext().addEventListener('say', ({ data }) => { Object.assign(answers, data) })
globalThis.ask = () => lynx.getJSContext().dispatchEvent({ type: 'ask', data: 0 })`,
    `
const { label } = lynx.__globalProps
let ticks = 0
let worst = 0
const frame = (time) => {
  ticks += 1
  worst = Math.max(worst, Math.abs(performance.now() - time))
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
const shared = globalThis.endedCards ??= []
lynx.getApp().callDestroyLifetimeFun = () => { shared.push(label) }
const say = () => lynx.getCoreContext().dispatchEvent({ type: 'say', data: { ended: [...shared], frames: ticks, worst, own: typeof globalThis.requestAnimationFrame } })
lynx.getCoreContext().addEventListener('ask', say)
say()`,
  ),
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
  fetches: encode(`
globalThis.renderPage = () => {
  __CreatePage('0', 0)
  const { fetch: member } = globalThis
  Promise.all([
    fetch('device.js'),
    member(new URL('bare.js', new URL('/modules/', __Card__))),
    fetch(new Request(new URL('/modules/state.js', __Card__), { method: 'HEAD' })),
    fetch('bare.js', { method: 'HEAD' }),
  ]).then((responses) => {
    globalThis.fetched = responses.map(({ url, ok }) => [new URL(url).pathname, ok])
  })
  fetch('http://[').catch(({ name }) => { globalThis.refused = name })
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
  startNames,
  bad,
  broken,
  markup: encodeXml(
    `<lynx engine-version="4.2"><page><view id="drawn" style="width: 30px; height: 20px"/></page><script thread="main">globalThis.ran = (globalThis.ran ?? 0) + 1</script></lynx>`,
  ),
  outer: encode(`${BOX}
globalThis.renderPage = () => {
  const page = __CreatePage('0', 0)
  __SetInlineStyles(page, 'display: flex; flex-direction: column')
  const frame = __CreateElement('frame', 0)
  __SetID(frame, 'frame')
  __SetAttribute(frame, 'src', '/inner.web.bundle')
  __SetAttribute(frame, 'auto-height', '')
  __AppendElement(page, frame)
  __AppendElement(page, box('drawn', 'width: 30px; height: 20px'))
}`),
  inner: encode(`${BOX}
globalThis.renderPage = () => {
  __AppendElement(__CreatePage('0', 0), box('inside', 'width: 40px; height: 50px'))
}`),
  // Each loop goes on by itself until a call of the engine throws.
  outlives: encode(`${BOX}
globalThis.renderPage = () => {
  const drawn = box('drawn', 'width: 30px; height: 20px')
  const page = __CreatePage('0', 0)
  __AppendElement(page, drawn)
  let turn = 0
  const runs = globalThis.runs = { promise: 0, timer: 0, frame: 0, port: 0, rectangle: 0, bundle: 0 }
  const use = (name) => {
    runs[name] += 1
    turn += 1
    __AddInlineStyle(drawn, 'width', (30 + turn % 7) + 'px')
    __FlushElementTree()
  }
  const forever = async (name, wait) => { for (;;) { await wait(); use(name) } }
  forever('promise', () => fetch('data:,'))
  forever('rectangle', () => new Promise((resolve) => __InvokeUIMethod(drawn, 'boundingClientRect', {}, resolve)))
  forever('bundle', () => new Promise((resolve) => lynx.fetchBundle('/none' + turn + '.web.bundle').then(resolve, resolve)))
  setInterval(() => use('timer'), 1)
  const frame = () => { requestAnimationFrame(frame); use('frame') }
  frame()
  const { port1, port2 } = new MessageChannel()
  port1.onmessage = () => { use('port'); port2.postMessage(0) }
  port2.postMessage(0)
}`),
};

const NONCE = 'bm9uY2U=';
const PAGE_POLICY =
  `script-src 'nonce-${NONCE}' 'strict-dynamic' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'`;
/** The policies the engine Worker's file is served with, by the query of its URL. */
const WORKER_POLICIES: Record<string, string> = {
  'with-eval': `script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'`,
  'without-eval': `script-src 'self' 'wasm-unsafe-eval'`,
};

const page = (before: string, attributes = ''): string =>
  `<!doctype html><html><head><meta charset="utf-8"><style>body { margin: 0; height: 3000px }</style></head><body><script type="module" ${attributes}>${before}
${ENGINE_TAP}
window.errors = []
window.loads = []
document.addEventListener('error', (event) => {
  if (event.detail === undefined) return
  const { error, fileName } = event.detail
  errors.push([event.target.id, error instanceof Error ? error.name + ': ' + error.message : error, fileName])
}, true)
document.addEventListener('load', (event) => { if (event.target.localName === '${lynxViewTag}') loads.push(event.target.id) }, true)
const { addEngineFont } = await import('/dist/runtime/fonts.js')
await addEngineFont('Roboto', '/roboto.ttf')
await import('/dist/client/index.js')
window.openCard = (id, card = 'card', globalProps = {}, more = {}) => {
  const view = document.createElement('${lynxViewTag}')
  view.id = id
  view.style.cssText = 'display: block; width: 300px; height: 200px'
  Object.assign(view, { globalProps }, more)
  view.url = '/' + card + '.web.bundle'
  document.body.append(view)
}
window.rootOf = (id) => document.getElementById(id).shadowRoot
window.boxOf = (id, inside) => {
  const { width, height } = rootOf(id).getElementById(inside)?.getBoundingClientRect() ?? {}
  return [width, height]
}
window.hasText = (id) => rootOf(id).querySelectorAll('[l-run], [l-loose]').length > 0
window.pictureOf = (turn) => 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="' + (10 + turn) + '" height="10"/>')
window.fetches = []
document.addEventListener('fetch', ({ request }) => fetches.push(new URL(request.url).pathname), true)
window.typesOf = (messages) => [...new Set(messages.map(({ type }) => type))]
window.ready = true
</script></body></html>`;

/** A frame that cannot have a Worker of the top-level page, and so has a `SharedWorker`. */
const PARTITIONED =
  `Object.defineProperty(window, 'credentialless', { value: true })`;

/** Asks for a file that is not there in the place of the first two engine Workers, the entry's and the first view's. */
const MISSING = `
let missing = 2
window.Worker = class extends Worker {
  constructor(url, options) {
    super(String(url).includes('/dist/engine-worker/') && missing-- > 0 ? '/missing.js' : url, options)
  }
}`;

/** Asks for the engine Worker's file with a query. */
const queried = (query: string): string => `
window.Worker = class extends Worker {
  constructor(url, options) {
    super(String(url).includes('/dist/engine-worker/') ? url + '?${query}' : url, options)
  }
}`;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Opens a view, with `web-core-wasm-page` when no card is named, and waits for its `load`. */
async function open(id: string, card = 'card', props = {}): Promise<void> {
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

/** Waits until `expression` holds in the engine's Worker. */
async function workerComesTo(
  expression: string,
  what: string,
  timeout = 5000,
): Promise<void> {
  const deadline = Date.now() + timeout;
  while (!(await inWorker<boolean>(expression))) {
    if (Date.now() > deadline) {
      check(false, `timed out waiting for ${what}`);
      return;
    }
    await sleep(20);
  }
}

const backgrounds = new Set<string>();
/** What the scripts of any Worker wrote as an error, or threw with nothing to catch it. */
const complaints: string[] = [];
function watch({ method, params }: DevToolsEvent): void {
  const id = params['sessionId'] as string;
  if (method === 'Target.attachedToTarget') {
    const { url } = params['targetInfo'] as { url: string };
    if (url.includes('/dist/background/')) backgrounds.add(id);
    // A Worker that ends as it starts has no session to answer.
    session.send('Runtime.enable', {}, id).catch(() => undefined);
  } else if (method === 'Target.detachedFromTarget') {
    backgrounds.delete(id);
  } else if (
    method === 'Runtime.consoleAPICalled' && params['type'] === 'error'
  ) {
    const args = params['args'] as { value?: unknown; description?: string }[];
    complaints.push(
      args.map(({ value, description }) => String(value ?? description)).join(
        ' ',
      ),
    );
  } else if (method === 'Runtime.exceptionThrown') {
    const { text, exception } = params['exceptionDetails'] as {
      text: string;
      exception?: { description?: string };
    };
    complaints.push(exception?.description ?? text);
  }
}

/** How many engines the Worker had before this case. */
let earlier = 0;
/** What `expression` is of each `engine` this case made, in their order. */
const enginesOf = <T>(expression: string): Promise<T[]> =>
  inWorker<T[]>(
    `tap.engines.slice(${String(earlier)}).map((engine) => ${expression})`,
  );

/** Removes the views and ends the case: every engine is freed once, and no background Worker is left. */
async function close(...ids: string[]): Promise<void> {
  await evaluate(
    `${
      JSON.stringify(ids)
    }.forEach((id) => document.getElementById(id)?.remove())`,
  );
  await workerComesTo(
    `tap.engines.every(({ freed }) => freed > 0)`,
    `the engines of ${ids.join()} are freed`,
  );
  const deadline = Date.now() + 5000;
  while (backgrounds.size > 0 && Date.now() < deadline) await sleep(20);
  same(
    [
      [...new Set(await enginesOf<number>('engine.freed'))],
      await inWorker(`tap.late`),
      backgrounds.size,
    ],
    [[1], 0, 0],
    `${ids.join()}: each engine is freed once and called no more, and no background Worker is left`,
  );
  earlier = await inWorker<number>(`tap.engines.length`);
  await evaluate(
    `(engines.length = errors.length = loads.length = 0, void 0)`,
  );
}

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
    await enginesOf('engine.instance'),
    [0, 0, 0],
    'and an engine each of one instance',
  );
  same(await evaluate(`errors`), [], 'no error is reported');
  await close('plain', 'talks', 'react');
}

async function checkTogether(): Promise<void> {
  await evaluate(`['one', 'two', 'three'].forEach((id) => openCard(id))`);
  await waitFor(`loads.length === 3`, 'three views created in one task');
  same(
    [
      await evaluate(
        `[new Set(engines.map(({ card }) => card)).size, engines.map(({ view }) => hasText(view.id)), errors, engineFonts]`,
      ),
      await enginesOf('engine.instance'),
      await inWorker(
        `[tap.instances.length, new Set(tap.engines.slice(${
          String(earlier)
        }).map(({ pointer }) => pointer)).size]`,
      ),
    ],
    [[3, [true, true, true], [], ['Roboto']], [0, 0, 0], [1, 3]],
    'three views created in one task are a card each, drawn, and an engine each of one WebAssembly instance',
  );
  same(
    await inWorker(`tap.fontFiles`),
    [2],
    'which holds the bytes of their one font once, beside the sample\'s',
  );
  await evaluate(`document.getElementById('two').remove()`);
  await sleep(100);
  same(
    await inEngine(`typeof __GetPageElement`, 'three'),
    'function',
    'the others go on without the removed one',
  );
  await close('one', 'three');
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

/** The document's base URL is changed while the view starts, so it is neither the page's own URL nor the Worker's. */
async function checkFetch(): Promise<void> {
  await evaluate(`(() => {
    const base = document.createElement('base')
    base.href = '/modules/'
    document.head.append(base)
    openCard('fetches', 'fetches')
  })()`);
  await waitFor(`loads.includes('fetches')`, 'a card that fetches');
  await evaluate(`document.querySelector('base').remove()`);
  await waitFor(
    `engineOf('fetches').run('globalThis.fetched !== undefined && globalThis.refused !== undefined')`,
    'the answers a card fetched',
  );
  same(
    await inEngine(`[fetched, refused]`, 'fetches'),
    [
      [
        ['/modules/device.js', true],
        ['/modules/bare.js', true],
        ['/modules/state.js', true],
        ['/modules/bare.js', true],
      ],
      'TypeError',
    ],
    'a card fetches relative to the base URL of the document of its view',
  );
  await close('fetches');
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

async function checkBroken(): Promise<void> {
  const broken: [string, () => Promise<unknown>][] = [
    [
      'a message the engine cannot read',
      () => evaluate(`engineOf('broken').deliverToEngine({ type: 'resize' })`),
    ],
    ['an error the engine throws', async () => {
      await inWorker(
        `void (({ exports }) => { const { engine_resize } = exports; exports.engine_resize = (_, ...rest) => engine_resize(0, ...rest) })(${await engineRecord(
          'broken',
        )})`,
      );
      await evaluate(`engineOf('broken').deliverToEngine(${RESIZE})`);
    }],
  ];
  for (const [what, cause] of broken) {
    await open('broken');
    await open('whole');
    await cause();
    await waitFor(`errors.length > 0`, `${what}: an error`);
    await sleep(100);
    const errors = await evaluate<[string, string][]>(`errors`);
    console.log(`${what}: ${JSON.stringify(errors)}`);
    same(
      errors.map(([id]) => id),
      ['broken'],
      `${what} is reported once, by its own view`,
    );
    await inEngine(
      `(__AddInlineStyle(__GetPageElement(), 'background-color', 'rgb(1, 2, 3)'), __FlushElementTree(), void 0)`,
      'whole',
    );
    await waitFor(
      `getComputedStyle(rootOf('whole').querySelector('[l-root]')).backgroundColor === 'rgb(1, 2, 3)'`,
      `${what}: the other view goes on`,
    );
    await open('next');
    same(
      await enginesOf('engine.instance'),
      [0, 0, 0],
      `${what} does not retire the instance`,
    );
    await close('broken', 'whole', 'next');
  }
}

/** What the main-thread script reports and throws, as `error` events. */
async function checkScriptErrors(): Promise<void> {
  await open('script');
  await evaluate(`(() => {
    window.details = []
    document.getElementById('script').addEventListener('error', ({ detail }) => details.push(detail))
  })()`);
  await inEngine(
    `void (() => {
      const [reported, released, timer, promise, unset] = ['reported', 'released', 'timer', 'promise', 'unset'].map((text) => new TypeError(text))
      _ReportError(reported)
      _SetSourceMapRelease({ release: '1' })
      _ReportError(released)
      setTimeout(() => {
        void Promise.reject(promise)
        setTimeout(() => { _SetSourceMapRelease({}); _ReportError(unset) }, 50)
        throw timer
      })
    })()`,
    'script',
  );
  await waitFor(`details.length === 5`, 'the errors of a script');
  same(
    await evaluate(
      `details.map(({ error, release, fileName, sourceMap }) => [error.message, error instanceof TypeError, error.stack.includes(error.message), String(release), fileName, sourceMap])`,
    ),
    [
      ['reported', ''],
      ['released', '1'],
      ['timer', '1'],
      ['promise', '1'],
      ['unset', 'undefined'],
    ].map(([message, release]) => [
      message,
      true,
      true,
      release,
      'lepus.js',
      { offset: { line: 2, col: 0 } },
    ]),
    'each event has the error and the release set before it',
  );
  await close('script');
}

async function checkEnd(): Promise<void> {
  await open('ticks', 'ticks');
  await workerComesTo(
    `counts.interval > 3 && counts.frame > 3`,
    'the timers and the frames of a card',
  );
  await evaluate(`document.getElementById('ticks').remove()`);
  await sleep(100);
  const stopped = await inWorker(`counts`);
  await sleep(200);
  same(await inWorker(`counts`), stopped, 'those of a removed view end');
  same(
    await evaluate(`engines.at(-1).sent.at(-1).type`),
    'close',
    'and the last message is its end',
  );
  await close('ticks');
}

async function checkRemovedWhileBooting(): Promise<void> {
  await inWorker(`tap.scopes.clear()`);
  // The first four after that many messages in either direction, of which a card
  // has three before its first screen; the others at every 0.6 ms after the card
  // is opened.
  await evaluate(`(async () => {
    const pause = () => new Promise((resolve) => {
      const { port1, port2 } = new MessageChannel()
      port1.onmessage = resolve
      port2.postMessage(0)
    })
    for (let step = 0; step < 25; step += 1) {
      const first = engines.length
      openCard('early' + step)
      const view = document.getElementById('early' + step)
      if (step < 4) {
        await new Promise((resolve) => {
          let left = step
          const count = () => { if (left-- === 0) resolve() }
          engineSent = engineReceived = count
          count()
        })
      } else {
        while (engines.length === first) await pause()
        for (const deadline = performance.now() + (step - 3) * 0.6; performance.now() < deadline;) await pause()
      }
      view.remove()
    }
    engineSent = engineReceived = undefined
  })()`);
  await sleep(200);
  const scopes = await inWorker<number>(
    `(self.scopes = [...tap.scopes.values()].map((scope) => new WeakRef(scope)), tap.scopes.clear(), scopes.length)`,
  );
  const freed = await enginesOf<number>('engine.freed');
  console.log(
    `views removed while they boot: ${String(scopes)} cards, ${
      String(freed.length)
    } engines`,
  );
  same(
    [
      await evaluate(
        `[errors, document.querySelectorAll('${lynxViewTag}').length]`,
      ),
      scopes >= 24,
      freed.length > 0 && freed.length < scopes,
      [...new Set(freed)],
    ],
    [[[], 0], true, true, [1]],
    'a view removed while it boots reports nothing, and the engine of each that had one is freed once',
  );
  let left = -1;
  for (let turn = 0; turn < 20 && left !== 0; turn += 1) {
    await session.send('HeapProfiler.collectGarbage', {}, engineWorkers[0]);
    await sleep(50);
    left = await inWorker<number>(
      `scopes.filter((scope) => scope.deref() !== undefined).length`,
    );
  }
  same(left, 0, 'the scopes of removed views are collected');
  await open('after');
  same(await evaluate(`errors`), [], 'a view created after them is drawn');
  await close('after');
}

/** A card closed while the Worker waits for the engine's module, and another that goes on. */
async function checkRemovedBeforeInstance(): Promise<void> {
  const inside = await openPage('held');
  await evaluate(
    `(${inside}.openCard('gone', 'plain'), ${inside}.openCard('stays', 'plain'))`,
  );
  await waitFor(
    `${inside}.engines.length === 2 && ${inside}.engines.every(({ sent }) => sent.at(-1)?.type === 'start')`,
    'two cards that wait for the module',
  );
  await evaluate(`${inside}.document.getElementById('gone').remove()`);
  await sleep(50);
  releaseModule?.();
  await waitFor(`${inside}.loads.length === 1`, 'the card that stays');
  same(
    [
      await evaluate(
        `[${inside}.loads, ${inside}.errors, ${inside}.engines[0].received.length]`,
      ),
      await inWorker(`tap.engines.length`, engineWorkers[1]),
    ],
    [[['stays'], [], 0], 1],
    'a card closed while the Worker waits for its module gets no engine and says nothing',
  );
  await evaluate(`frame.remove()`);
}

async function checkFreed(): Promise<void> {
  await open('freed');
  await evaluate(
    `(loads.length = 0, document.getElementById('freed').url = '/card.web.bundle?again', void 0)`,
  );
  await waitFor(`loads.length === 1`, 'the view is drawn with its second card');
  await sleep(100);
  same(
    await enginesOf('engine.freed'),
    [1, 0],
    'the engine of the first card is freed, and that of the second is not',
  );
  await close('freed');

  await evaluate(`openCard('failed', 'broken')`);
  await waitFor(
    `errors.length === 1`,
    'a view whose bundle has a broken section fails',
  );
  same(
    (await enginesOf('engine.pointer')).length,
    1,
    'it had an engine',
  );
  await close('failed');
}

/** Code of a card that goes on after its view is removed. */
async function checkOutlives(): Promise<void> {
  complaints.length = 0;
  await inWorker(`tap.scopes.clear()`);
  await open('beside', 'plain');
  for (let turn = 0; turn < 20; turn += 1) {
    await open('outlives', 'outlives');
    await sleep(turn * 4);
    await evaluate(
      `(document.getElementById('outlives').remove(), loads.length = 0)`,
    );
  }
  await sleep(300);
  const runs =
    `[...tap.scopes.values()].slice(1).map(({ runs }) => ({ ...runs }))`;
  const counted = await inWorker<Record<string, number>[]>(runs);
  await sleep(300);
  same(
    await inWorker(runs),
    counted,
    'no promise, timer, frame or port of a removed view goes on',
  );
  const totals = Object.fromEntries(
    Object.keys(counted[0] ?? {}).map((
      name,
    ) => [name, counted.reduce((sum, each) => sum + (each[name] ?? 0), 0)]),
  );
  console.log(`runs before and at the end: ${JSON.stringify(totals)}`);
  check(
    counted.length === 20 && Object.keys(totals).length === 6
      && Object.values(totals).every((total) => total > 0),
    `each of them ran in a card: ${JSON.stringify(totals)}`,
  );
  same(
    [complaints, await evaluate(`errors`), await inWorker(`tap.late`)],
    [[], [], 0],
    'a removed view writes nothing on the console, reports nothing and calls no freed engine',
  );

  // Every function of the closed card's scope, with an element and without.
  const answers = await inWorker<Record<string, string[]>>(`(() => {
    const scope = [...tap.scopes.values()].at(-1)
    const answers = {}
    for (const name of Object.keys(scope)) {
      if (!name.startsWith('_') || typeof scope[name] !== 'function') continue
      for (const given of [[], [0], ['view', 0], [{}, 'name', 'value']]) {
        let answer = 'nothing'
        try { scope[name](...given) } catch (error) { answer = error.message }
        ;(answers[answer] ??= []).push(name)
      }
    }
    return answers
  })()`);
  const closed = new Set(answers['the card is closed']);
  console.log(
    `functions of a closed card that say so: ${String(closed.size)}`,
  );
  await sleep(100);
  check(
    closed.size > 5 && closed.has('__CreateView')
      && closed.has('__FlushElementTree'),
    `a closed card's calls of its engine are refused: ${
      JSON.stringify(answers)
    }`,
  );
  same(
    [complaints, await evaluate(`errors`), await inWorker(`tap.late`)],
    [[], [], 0],
    'and none reaches the freed engine or another view',
  );
  await close('beside');
}

async function checkMemory(): Promise<void> {
  const sizes: number[] = [];
  for (let turn = 0; turn < 20; turn += 1) {
    await open('turn');
    await close('turn');
    sizes.push(
      await inWorker<number>(`tap.instances[0].memory.buffer.byteLength`),
    );
  }
  console.log(
    `the instance's memory after each of 20 views: ${
      sizes.map((size) => String(size / 65536)).join()
    } pages`,
  );
  check(
    sizes[19]! <= sizes[2]!,
    `it is no larger after the twentieth view than after the third: ${sizes.join()}`,
  );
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

const RESIZE =
  `{ type: 'resize', viewport: { width: 10, height: 10, snapRatio: 1, autoHeight: false } }`;

/**
 * Makes one function of an engine trap while it holds the engine: `loadBundle` with
 * a string past the end of the memory, which only a check can write, since the
 * glue copies what it is given into the memory first.
 */
const trap = async (view: string, name: string): Promise<void> => {
  await inWorker(
    `void ((record) => { record.exports.${name} = () => tap.instances[record.instance].engine_loadBundle(record.pointer, 0xfffffff0, 8, 0xfffffff0, 8) })(${await engineRecord(
      view,
    )})`,
  );
};

async function checkRetirement(): Promise<void> {
  for (const caught of [false, true]) {
    const what = caught ? 'a trap the card catches' : 'a trap in a message';
    await open('broken');
    await open('whole');
    await inEngine(
      `(__AddEventListener(__GetPageElement(), 'tap', () => { __AddInlineStyle(__GetPageElement(), 'background-color', 'rgb(4, 5, 6)'); __FlushElementTree() }, {}), __FlushElementTree(), void 0)`,
      'whole',
    );
    const before = await inWorker<number>(
      `${await engineRecord('whole')}.instance`,
    );
    const fonts = await evaluate<number>(`engineFonts.length`);
    if (caught) {
      await trap('broken', 'engine_flush');
      same(
        await inEngine(
          `(() => { try { __FlushElementTree() } catch (error) { return [error.name, error instanceof Error] } })()`,
          'broken',
        ),
        ['RuntimeError', true],
        `${what}: is an error of the card`,
      );
    } else {
      await trap('broken', 'engine_resize');
      await evaluate(`engineOf('broken').deliverToEngine(${RESIZE})`);
      await waitFor(`errors.length > 0`, `${what}: an error`);
      const errors = await evaluate<[string, string][]>(`errors`);
      console.log(`${what}: ${JSON.stringify(errors)}`);
      check(
        errors.length === 1 && errors[0]?.[0] === 'broken'
          && errors[0][1].includes('RuntimeError'),
        `${what} is reported once, by its own view: ${JSON.stringify(errors)}`,
      );
    }
    await evaluate(`rootOf('whole').querySelector('[l-root]').click()`);
    await waitFor(
      `getComputedStyle(rootOf('whole').querySelector('[l-root]')).backgroundColor === 'rgb(4, 5, 6)'`,
      `${what}: a running view of the instance answers an event`,
    );
    await open('next');
    await open('other');
    same(
      [
        await enginesOf('engine.instance'),
        await evaluate(`hasText('next')`),
        engineWorkers.length,
      ],
      [[before, before, before + 1, before + 1], true, 1],
      `${what}: the next views are drawn and share a new instance of the same Worker`,
    );
    same(
      [
        await inWorker(`tap.fontFiles.at(-1)`),
        await evaluate(`engineFonts.slice(${String(fonts)})`),
      ],
      [1, ['Roboto']],
      `${what}: the font was sent again, once, and is in the new instance once`,
    );
    await close('broken', 'whole', 'next', 'other');
  }
}

async function checkFocus(): Promise<void> {
  await open('focus');
  await inEngine(
    `void (() => {
      const page = __GetPageElement()
      const field = globalThis.field = __CreateElement('input', 0)
      __SetID(field, 'field')
      __AddInlineStyle(field, 'width', '100px')
      __AddInlineStyle(field, 'height', '30px')
      __AppendElement(page, field)
      __FlushElementTree()
    })()`,
    'focus',
  );
  const control =
    `document.getElementById('focus').shadowRoot.querySelector('#field input')`;
  if (await waitFor(`${control} !== null`, 'the field is drawn')) {
    await evaluate(`${control}.focus()`);
    await sleep(50);
    await evaluate(`(async () => {
      const { UiOpApplier } = await import('/dist/applier.js')
      const { apply } = UiOpApplier.prototype
      window.order = []
      UiOpApplier.prototype.apply = function (buffer) {
        order.push('apply')
        document.addEventListener('blur', () => order.push('blur'), { capture: true, once: true })
        apply.call(this, buffer)
        order.push('applied')
      }
      window.engineSent = (engine, message) => { if (message.type === 'field') order.push('field ' + message.report.type) }
    })()`);
    await inEngine(
      `void (__RemoveElement(__GetPageElement(), field), __FlushElementTree())`,
      'focus',
    );
    await sleep(100);
    const order = await evaluate<string[]>(`order`);
    console.log(`a flush that removes the focused field: ${order.join(', ')}`);
    check(
      order[0] === 'apply'
        && order.filter((step) => step === 'field blur').length === 1,
      `the blur a flush causes is reported once: ${order.join(', ')}`,
    );
  }
  await evaluate(`void (window.engineSent = undefined)`);
  same(await evaluate(`errors`), [], 'no error of a focus');
  await close('focus');
}

async function checkBothPost(): Promise<void> {
  await open('fields');
  await inEngine(
    `void (() => {
      for (const id of ['composed', 'edited']) {
        const field = globalThis[id] = __CreateElement('input', 0)
        __SetID(field, id)
        __AddInlineStyle(field, 'width', '100px')
        __AddInlineStyle(field, 'height', '30px')
        __AppendElement(__GetPageElement(), field)
      }
      __SetAttribute(edited, 'input-filter', '[a-z]')
      __FlushElementTree()
    })()`,
    'fields',
  );
  const control = (id: string): string =>
    `document.getElementById('fields').shadowRoot.querySelector('#${id} input')`;
  const values = async (id: string): Promise<unknown[]> => {
    await sleep(100);
    return [
      await evaluate(`${control(id)}.value`),
      await inEngine(
        `new Promise((done) => __InvokeUIMethod(${id}, 'getValue', {}, ({ data }) => done(data.value)))`,
        'fields',
      ),
    ];
  };
  await waitFor(`${control('edited')} !== null`, 'the fields are drawn');
  await evaluate(`${control('composed')}.focus()`);
  await session.send('Input.imeSetComposition', {
    text: 'ab',
    selectionStart: 2,
    selectionEnd: 2,
  });
  await sleep(50);
  await inEngine(
    `void (__InvokeUIMethod(composed, 'blur', {}, () => {}), __FlushElementTree(), __InvokeUIMethod(composed, 'setValue', { value: 'script' }, () => {}), __FlushElementTree())`,
    'fields',
  );
  same(
    await values('composed'),
    ['script', 'script'],
    'a script writes the value of a field whose composition its last flush ended',
  );
  await evaluate(
    `(${
      control('edited')
    }.focus(), document.execCommand('insertText', false, 'a'), document.execCommand('delete'), document.execCommand('insertText', false, '1'))`,
  );
  same(
    await values('edited'),
    ['1', '1'],
    'three edits in one script, the first refused',
  );
  await close('fields');
}

async function checkPictures(): Promise<void> {
  await open('pictures');
  // The card's start still flushes after `load`, by `__FlushElementTree` and by
  // the commit after an entry. Those pass before the flushes of the answers are
  // counted.
  await sleep(300);
  // The answers of the check are there before the page has asked for a picture.
  await evaluate(
    `void (window.engineReceived = ({ deliverToEngine }, { type }) => {
    if (type !== 'flush') return
    window.engineReceived = undefined
    for (const turn of [5, 4, 3, 2, 1, 0]) {
      const source = pictureOf(turn)
      deliverToEngine({ type: 'pictureEvent', kind: 'loaded', source, width: 10 + turn, height: 10 })
      deliverToEngine({ type: 'pictureEvent', kind: 'ready', source })
    }
  })`,
  );
  const sources = await evaluate<string[]>(
    `[0, 1, 2, 3, 4, 5].map(pictureOf)`,
  );
  await inEngine(
    `(async () => {
      const record = ${await engineRecord('pictures')}
      const engine = await tap.handle(record)
      const { exports } = record
      const { engine_flush, engine_tick } = exports
      const flushes = { flush: 0, tick: 0 }
      globalThis.pictures = [];
      ${JSON.stringify(sources)}.forEach((source, turn) => {
        const picture = __CreateElement('image', 0)
        __SetAttribute(picture, 'auto-size', '')
        __AddInlineStyle(picture, 'flex-shrink', '0')
        __SetAttribute(picture, 'src', source)
        __AddEventListener(picture, 'load', () => {
          const rectangle = engine.laidOutRect(__GetElementUniqueID(picture))
          pictures.push([turn, rectangle.includes((10 + turn) + '2:10'), { ...flushes }])
        }, {})
        __AppendElement(__GetPageElement(), picture)
      })
      __FlushElementTree()
      exports.engine_flush = (...given) => { flushes.flush += 1; return engine_flush(...given) }
      exports.engine_tick = (...given) => { flushes.tick += 1; return engine_tick(...given) }
    })()`,
    'pictures',
  );
  await sleep(300);
  same(
    await inEngine(`pictures.slice(0, 6)`, 'pictures'),
    [5, 4, 3, 2, 1, 0].map((turn) => [turn, true, { flush: 0, tick: 1 }]),
    'one flush lays out every picture before the load events, which come in the order of the answers',
  );
  await close('pictures');
}

let releaseModule: (() => void) | undefined;

/** Opens a page of its own in a frame. */
async function openPage(name: string): Promise<string> {
  await evaluate(
    `(() => { window.frame = document.createElement('iframe'); frame.style.cssText = 'width: 400px; height: 400px'; frame.src = '/page/${name}'; document.body.append(frame) })()`,
  );
  const inside = `frame.contentWindow`;
  await waitFor(`${inside}.ready === true`, `the page ${name}`);
  return inside;
}

async function checkPolicy(): Promise<void> {
  const inside = await openPage('nonce');
  same(
    await evaluate(
      `(() => { try { return ${inside}.eval('1') } catch (error) { return error.name } })()`,
    ),
    'EvalError',
    'the policy refuses eval',
  );
  await evaluate(`${inside}.openCard('view')`);
  await waitFor(
    `${inside}.loads.length === 1 || ${inside}.errors.length > 0`,
    'the card under a policy',
  );
  same(
    await evaluate(
      `[${inside}.loads, ${inside}.errors, ${inside}.hasText('view')]`,
    ),
    [['view'], [], true],
    'a card is drawn where scripts need a nonce',
  );
  const reported = async (page: string): Promise<unknown> => {
    await evaluate(`${page}.openCard('bad', 'bad')`);
    await waitFor(
      `${page}.errors.length > 0`,
      'the error of a card that does not parse',
    );
    return evaluate(`${page}.errors.splice(0)`);
  };
  const [free, bound] = [await reported('window'), await reported(inside)];
  console.log(`a script that does not parse: ${JSON.stringify(free)}`);
  same(bound, free, 'a syntax error is reported the same under the policy');
  await checkStartNames('window', 'without a policy');
  await checkStartNames(inside, 'under a policy');
  await evaluate(`frame.remove()`);
  await close('bad');
}

/** The policy that counts for a card's script is the one its Worker's file is served with. */
async function checkWorkerPolicy(): Promise<void> {
  for (const name of Object.keys(WORKER_POLICIES)) {
    const inside = await openPage(name);
    await evaluate(`${inside}.openCard('view', 'plain')`);
    await waitFor(
      `${inside}.loads.length + ${inside}.errors.length > 0`,
      `the card of a Worker served ${name}`,
    );
    const [loads, errors] = await evaluate<[string[], [string, string][]]>(
      `[${inside}.loads, ${inside}.errors]`,
    );
    if (name === 'with-eval') {
      same([loads, errors], [['view'], []], `a card is drawn ${name}`);
    } else {
      console.log(`a Worker served ${name}: ${JSON.stringify(errors)}`);
      check(
        loads.length === 0 && errors.length === 1
          && errors[0]![1].includes('unsafe-eval'),
        `a view reports it once: ${JSON.stringify(errors)}`,
      );
    }
    await evaluate(`frame.remove()`);
  }
}

/** What the code of the `startNames` card reads, in the page `page`. */
async function checkStartNames(page: string, what: string): Promise<void> {
  await evaluate(`${page}.openCard('names', 'startNames', { first: 1 })`);
  await waitFor(
    `${page}.loads.includes('names') || ${page}.errors.some(([id]) => id === 'names')`,
    `${what}: the card that reads its names`,
  );
  const inCard = <T>(expression: string): Promise<T> =>
    evaluate(`${page}.engineOf('names').run(${JSON.stringify(expression)})`);
  same(
    await inCard(`atStart`),
    {
      absent: [],
      same: true,
      modules: 'undefined',
      undefinedNames: ['undefined', 'undefined', 'undefined'],
      navigator: 'TypeError',
      postMessage: 'TypeError',
      window: 'nothing',
      receiver: 'undefined',
    },
    `${what}: the names at the first line of a card`,
  );
  same(
    await inCard(`created`),
    1,
    `${what}: a bare call uses the function the card replaced`,
  );
  const update = (props: string): Promise<void> =>
    evaluate(
      `${page}.document.getElementById('names').updateGlobalProps(${props})`,
    );
  await update(`{ second: 2 }`);
  same(
    await inCard(`props()`),
    { first: 1, second: 2 },
    `${what}: code that has already run reads the new global props`,
  );
  await update(`{ third: 3 }`);
  await waitFor(
    `${page}.engineOf('names').run('globalThis.backgroundProps?.third === 3')`,
    `${what}: the background script hears of the new global props`,
  );
  same(
    await inCard(`[props(), backgroundProps]`),
    [{ first: 1, second: 2, third: 3 }, { first: 1, second: 2, third: 3 }],
    `${what}: both threads have the same global props`,
  );
  await evaluate(`${page}.document.getElementById('names').remove()`);
}

async function checkMarkupPage(): Promise<void> {
  await open('markup', 'markup');
  same(
    [
      await evaluate(`boxOf('markup', 'drawn')`),
      await inEngine('ran', 'markup'),
    ],
    [[30, 20], 1],
    'a <page> is drawn and the main-thread script beside it has run',
  );
  await close('markup');
}

async function checkFrame(): Promise<void> {
  await open('outer', 'outer');
  const root = `rootOf('outer')`;
  const nested = `${root}.querySelector('${lynxViewTag}')`;
  await waitFor(
    `${nested}?.shadowRoot.getElementById('inside') != null && ${nested}.getBoundingClientRect().height === 50`,
    'the frame is as tall as its card',
  );
  same(
    await evaluate(`(() => {
      const inside = ${nested}.shadowRoot.getElementById('inside').getBoundingClientRect()
      const drawn = ${root}.getElementById('drawn').getBoundingClientRect()
      const [outer, inner] = engines
      return [engines.length, outer.view.id, inner.view === ${nested}, [inside.width, inside.height], [drawn.width, drawn.height, drawn.top - inside.top], outer.sent.filter(({ type }) => type === 'frameHeight').map(({ height }) => height)]
    })()`),
    [2, 'outer', true, [40, 50], [30, 20, 50], [50]],
    'a card and the card of its frame are drawn, and the first is told the height of the second',
  );
  same(
    [await enginesOf('[engine.instance, engine.freed]'), engineWorkers.length],
    [[[0, 0], [0, 0]], 1],
    'both run on one instance',
  );
  await evaluate(`document.getElementById('outer').remove()`);
  await sleep(200);
  same(
    [
      await evaluate(`engines.map(({ sent }) => sent.at(-1).type)`),
      await enginesOf('engine.freed'),
      await evaluate(`errors`),
    ],
    [['close', 'close'], [1, 1], []],
    'the removal of the outer view ends both',
  );
  await close('outer');
}

async function checkInspector(): Promise<void> {
  await open('inspected');
  await inEngine(
    `void (() => {
      const page = __GetPageElement()
      const box = __CreateView(0)
      __SetID(box, 'box')
      __SetClasses(box, 'box')
      __SetInlineStyles(box, 'position: absolute; width: 40px; height: 30px')
      const field = __CreateElement('x-input', 0)
      __AppendElement(page, box)
      __AppendElement(page, field)
      __FlushElementTree()
    })()`,
    'inspected',
  );
  await waitFor(
    `rootOf('inspected').querySelector('#box') !== null`,
    'the inspected box is drawn',
  );
  const drawn = `(() => {
    const element = rootOf('inspected').querySelector('#box')
    return [element.getBoundingClientRect().width, getComputedStyle(element).opacity].join(' ')
  })()`;
  await inWorker(`(async () => {
    const engine = await tap.handle(${await engineRecord('inspected')})
    const page = engine.createPage()
    const [box, field] = Array.from(engine.childNodeIds(page)).slice(-2)
    self.inspected = { engine, page, box, field }
  })()`);
  /** One of `InspectorCalls`, as the page's side makes it. */
  let asked = 0;
  const request = async <T>(call: string, ...args: unknown[]): Promise<T> => {
    asked += 1;
    const id = -asked;
    await evaluate(
      `engineOf('inspected').deliverToEngine(${
        JSON.stringify({
          type: 'request',
          id,
          call: 'inspect',
          args: [call, args],
        })
      })`,
    );
    const answer =
      `engineOf('inspected').received.find((message) => message.type === 'answer' && message.id === ${
        String(id)
      })`;
    await waitFor(`${answer} !== undefined`, `the answer to ${call}`);
    const { failed, value } = await evaluate<
      { failed: boolean; value: { value: T } }
    >(answer);
    check(!failed && !('refused' in value), `${call} is not refused`);
    return value.value;
  };
  same(
    await inWorker(`(() => {
      const { engine, page, box, field } = inspected
      const root = engine.shadowRoot(field)
      const texts = []
      const walk = (node) => { if (engine.nodeType(node) === 3) texts.push(typeof engine.nodeText(node)); engine.childNodeIds(node).forEach(walk) }
      walk(root)
      return [
        engine.nodeOf(engine.wireId(box)) === box,
        engine.nodeOf(4294967294) === undefined,
        [engine.parentNode(page), page, root].map((node) => engine.nodeType(node)),
        engine.shadowHost(root) === field,
        engine.shadowRoot(box) === undefined,
        engine.nodeText(box) === undefined,
        texts.length > 0 && texts.every((type) => type === 'string'),
      ]
    })()`),
    [true, true, [9, 1, 11], true, true, true, true],
    'an inspector finds the nodes of the card, those of a shadow tree included',
  );
  same(
    await inWorker(`(() => {
      const { engine, box } = inspected
      const model = engine.boxModel(box)
      const thrown = (run) => { try { run(); return 'nothing' } catch (error) { return error.message } }
      const gone = engine.createElement('view')
      engine.dropElement(gone)
      return [model.length, ...model.slice(-2), thrown(() => engine.nodeType(gone)), thrown(() => engine.removeInspectorSheet(7))]
    })()`),
    [
      34,
      40,
      30,
      'Engine.nodeType received a stale node id',
      'no inspector sheet has the number 7',
    ],
    'the box model is 34 numbers, and what names nothing throws',
  );

  const sheet = await request<number>('createSheet');
  await request(
    'setSheetText',
    sheet,
    '.other {} .box { opacity: 0.5; width: 60px !important }',
  );
  await waitFor(
    `${drawn} === '60 0.5'`,
    'a sheet of the inspector is drawn',
  );
  const { inline, rules } = readMatchedStyles(
    await inWorker<string[]>(`inspected.engine.matchedStyles(inspected.box)`),
  );
  same(
    inline.map(({ name, value }) => `${name}: ${value}`),
    ['position: absolute', 'width: 40px', 'height: 30px'],
    'the matched styles have the inline declarations',
  );
  same(rules.at(-1), {
    origin: 'author',
    sheet: { number: sheet, index: 1 },
    selectors: [{ text: '.box', matches: true }],
    declarations: [
      { name: 'opacity', value: '0.5', important: false },
      { name: 'width', value: '60px', important: true },
    ],
  }, 'and the rule of the sheet last, by its number and index');
  check(
    rules[0]?.origin === 'user-agent' && rules[0].sheet === undefined,
    'and a rule of the engine without a sheet first',
  );

  await request('setSheetText', sheet, '.box { opacity: 0.25 }');
  await waitFor(`${drawn} === '40 0.25'`, 'its other text is drawn');
  const text = 'position: absolute;  width: 50px !important';
  const box = await inWorker<number>(`inspected.box`);
  const before = await inWorker<string>(
    `inspected.engine.getAttribute(inspected.box, 'style')`,
  );
  await request('editStyles', [{
    target: { node: box },
    range: {
      startLine: 0,
      startColumn: 0,
      endLine: 0,
      endColumn: before.length,
    },
    text,
  }]);
  await waitFor(`${drawn} === '50 0.25'`, 'an inline style is drawn');
  same(
    await inWorker(`inspected.engine.getAttribute(inspected.box, 'style')`),
    text,
    'and read as it was written',
  );
  await request('removeSheets', [sheet]);
  await waitFor(`${drawn} === '50 1'`, 'a removed sheet is gone');
  same(await evaluate(`errors`), [], 'no error of the inspected view');
  await close('inspected');
}

/** The value of `expression` in the background Worker of the one view. */
const inBackground = <T>(expression: string): Promise<T> =>
  evaluate<T>(expression, [...backgrounds].at(-1));

/** Waits for the background script of the one view to have run. */
async function backgroundRuns(): Promise<void> {
  const deadline = Date.now() + 5000;
  while (
    backgrounds.size !== 1
    || !(await inBackground<boolean>(`globalThis.running === true`))
  ) {
    if (Date.now() > deadline) throw new Error('no background script');
    await sleep(20);
  }
}

async function checkScripts(): Promise<void> {
  await open('scripts', 'scripts');
  await backgroundRuns();
  await sleep(200);
  /** The types of the messages between the page and the card while `run` runs. */
  const onThePage = async (
    run: () => Promise<unknown>,
  ): Promise<{ value: unknown; sent: string[]; received: string[] }> => {
    const counts = `[engineOf('scripts').sent, engineOf('scripts').received]`;
    const before = await evaluate<number[]>(
      `${counts}.map(({ length }) => length)`,
    );
    const value = await run();
    await sleep(50);
    const [sent, received] = await evaluate<[string[], string[]]>(
      `${counts}.map((messages, at) => typesOf(messages.slice(${
        JSON.stringify(before)
      }[at])))`,
    );
    return { value, sent, received };
  };
  same(
    await onThePage(async () => {
      await inEngine(`ask()`, 'scripts');
      await inBackground(`lepus()`);
      return [
        await inBackground(`query()`),
        await inBackground(`heard`),
        await inEngine(`[said, called]`, 'scripts'),
      ];
    }),
    {
      value: ['drawn', ['main'], ['background', { called: true }]],
      sent: [],
      received: [],
    },
    'an event each way, a call and a query of the background script are on no channel of the page',
  );
  same(
    await inBackground(`queries()`),
    ['#drawn', '#nothing', '#drawn', '#none'],
    'queries are answered in their order, whether or not the page is asked',
  );
  await evaluate(
    `void (document.getElementById('scripts').onNativeModulesCall = (name, data, module) => Promise.resolve([name, data, module]))`,
  );
  same(
    await onThePage(() => inBackground(`native()`)),
    {
      value: ['ask', { a: 1 }, 'bridge'],
      sent: ['pageAnswer'],
      received: ['pageRequest'],
    },
    'a call of a native module is answered by the page',
  );
  await evaluate(`((view) => {
    view.updateGlobalProps({ step: 1 })
    view.sendGlobalEvent('step', [2])
    view.updateGlobalProps({ step: 3 })
    view.sendGlobalEvent('step', [4])
  })(document.getElementById('scripts'))`);
  await sleep(100);
  same(
    await inBackground(`heard`),
    ['main', 1, 2, 3, 4],
    'global events and updates come in the order the page sent them',
  );
  await close('scripts');
}

async function checkLazyComponent(): Promise<void> {
  await evaluate(`void (fetches.length = 0)`);
  await open('lazy', 'lazy');
  await waitFor(
    `boxOf('lazy', 'part')[0] === 44 && boxOf('lazy', 'part')[1] === 12`,
    'a lazy component is drawn with its style sheet',
  );
  await waitFor(
    `engineOf('lazy').run('globalThis.fetched === 0')`,
    'the background script has the bundle too',
  );
  same(
    await evaluate(
      `[fetches.filter((path) => path === '/part.web.bundle').length, engineOf('lazy').received.filter(({ type, call }) => type === 'pageRequest' && call === 'loadBundle').length, errors]`,
    ),
    [1, 1, []],
    'a bundle both scripts ask for is fetched once, by the page',
  );
  await close('lazy');
}

let releaseHeld: (() => void) | undefined;

async function checkModules(): Promise<void> {
  const url = (name: string): string => `/modules/${name}.js`;
  await evaluate(
    `openCard('modules', 'modules', {}, { mainThreadModules: ${
      JSON.stringify({
        device: url('device'),
        bare: url('bare'),
        gone: url('throws'),
      })
    } })`,
  );
  await waitFor(`loads.includes('modules')`, 'a card with a failing module');
  same(
    await inEngine(`atStart`, 'modules'),
    [['get', 1], 'bare', 'undefined', 'undefined'],
    'the first line of a card reads a default export, a namespace, and nothing for a module that failed or is not named',
  );
  const origin = await evaluate<string>(`location.origin`);
  same(
    await evaluate(`errors`),
    [[
      'modules',
      `Error: the main-thread module gone at ${origin}${
        url('throws')
      } failed to load: no module`,
      `${origin}${url('throws')}`,
    ]],
    'the module that failed is one error of the view',
  );

  // `held` answers when the check says so.
  await evaluate(
    `void (errors.length = 0, document.getElementById('modules').mainThreadModules = { bare: '${
      url('bare')
    }', other: new URL('/dist/held.js', location.href) })`,
  );
  await sleep(100);
  const names = `['device', 'bare', 'other'].map(read)`;
  same(
    await inEngine(names, 'modules'),
    ['undefined', 'bare', 'undefined'],
    'a name a later map leaves out is gone, and a new one is not there before it is loaded',
  );
  releaseHeld?.();
  await waitFor(
    `engineOf('modules').run("lynx.module('other') !== undefined")`,
    'the new module',
  );
  same(
    await inEngine(names, 'modules'),
    ['undefined', 'bare', 'held'],
    'which is then read',
  );
  await evaluate(
    `void (document.getElementById('modules').mainThreadModules = { bad: 'http://[' })`,
  );
  await sleep(50);
  check(
    (await evaluate<[string, string][]>(`errors`)).length === 1,
    'a value that is no URL is one error',
  );
  await evaluate(
    `openCard('beside', 'modules', {}, { mainThreadModules: { state: '${
      url('state')
    }' } })`,
  );
  await waitFor(`loads.includes('beside')`, 'a second view');
  await evaluate(
    `void (document.getElementById('modules').mainThreadModules = { state: '${
      url('state')
    }' })`,
  );
  await waitFor(
    `engineOf('modules').run("lynx.module('state') !== undefined")`,
    'the module of the second view in the first',
  );
  same(
    [
      await inEngine(`read('state')`, 'beside'),
      await inEngine(`read('state')`, 'modules'),
      await inEngine(`read('state')`, 'beside'),
    ],
    [1, 2, 3],
    'two views that name one URL share the module and its state',
  );
  await close('modules', 'beside');
}

/** Two frames whose cards share a background Worker, the first of which is removed. */
async function checkSharedByFrames(): Promise<void> {
  for (const [name, own] of [['owned', 'function'], ['shared', 'undefined']]) {
    const what = name === 'owned'
      ? 'a Worker the page owns'
      : 'a SharedWorker';
    await evaluate(`(() => {
      window.frames2 = ['a', 'b'].map((id) => {
        const frame = document.createElement('iframe')
        frame.style.cssText = 'width: 400px; height: 300px'
        frame.src = '/page/${String(name)}'
        document.body.append(frame)
        return frame
      })
      window.askOf = (at) => {
        const inside = frames2[at].contentWindow
        return inside.engineOf('view').run('(ask(), new Promise((done) => setTimeout(() => done(answers), 50)))')
      }
    })()`);
    await waitFor(
      `frames2.every(({ contentWindow }) => contentWindow.ready === true)`,
      `${what}: two frames`,
    );
    await evaluate(
      `frames2.forEach(({ contentWindow }, at) => contentWindow.openCard('view', 'shares', { label: 'ab'[at] }, { lynxGroupId: 3, lynxGroupScope: 'page' }))`,
    );
    for (const at of [0, 1]) {
      await waitFor(
        `frames2[${
          String(at)
        }].contentWindow.engineOf('view')?.run('globalThis.answers?.ended !== undefined').catch(() => false)`,
        `${what}: the background script of frame ${String(at)}`,
      );
    }
    type Answers = {
      ended: string[];
      frames: number;
      worst: number;
      own: string;
    };
    await sleep(100);
    const before = await evaluate<Answers>(`askOf(1)`);
    same(
      [before.ended, before.own],
      [[], own],
      `${what}: both cards run`,
    );
    check(
      before.frames > 1 && before.worst < 1000,
      `${what}: a background script has animation frames, whose time is its own clock's: ${
        JSON.stringify(before)
      }`,
    );
    const { received } = await evaluate<{ received: string[] }>(
      `(({ received }) => ({ received: frames2[1].contentWindow.typesOf(received) }))(frames2[1].contentWindow.engineOf('view'))`,
    );
    check(
      !received.includes('pageRequest'),
      `${what}: which the page is not asked for: ${received.join()}`,
    );
    await evaluate(`frames2[0].remove()`);
    await sleep(200);
    const after = await evaluate<Answers>(`askOf(1)`);
    same(
      after.ended,
      ['a'],
      `${what}: a frame that is removed ends its card there`,
    );
    check(
      after.frames > before.frames,
      `${what}: and the other goes on: ${JSON.stringify([before, after])}`,
    );
    await evaluate(`frames2[1].remove()`);
    await sleep(100);
  }
}

async function checkMissingWorker(): Promise<void> {
  await openPage('missing');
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

const pages: Record<string, string> = {
  nonce: page('', `nonce="${NONCE}"`),
  missing: page(MISSING),
  owned: page(''),
  shared: page(PARTITIONED),
  held: page(queried('held')),
  ...Object.fromEntries(
    Object.keys(WORKER_POLICIES).map((name) => [name, page(queried(name))]),
  ),
};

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
  serve({ pathname }) {
    const name = /^\/page\/([\w-]+)$/.exec(pathname)?.[1] ?? '';
    if (pages[name] !== undefined) {
      return {
        text: pages[name],
        type: 'text/html; charset=utf-8',
        ...(name === 'nonce' ? { policy: PAGE_POLICY } : {}),
      };
    }
    if (modules[pathname] !== undefined) {
      return { text: modules[pathname], type: 'text/javascript' };
    }
    if (files[pathname] !== undefined) return { file: files[pathname] };
    const text = cards[/^\/(\w+)\.web\.bundle$/.exec(pathname)?.[1] ?? ''];
    return text && { text, type: 'application/octet-stream' };
  },
  serveDist({ pathname, search }, { referer }) {
    if (pathname === '/dist/held.js') {
      return new Promise((resolve) => {
        releaseHeld = () => {
          resolve({
            text: `export const name = 'held'`,
            type: 'text/javascript',
          });
        };
      });
    }
    if (pathname.endsWith('.wasm') && referer?.endsWith('?held') === true) {
      return new Promise((resolve) => {
        releaseModule = () => {
          resolve({ file: path.join(dist, pathname.slice('/dist/'.length)) });
        };
      });
    }
    const policy = WORKER_POLICIES[search.slice(1)];
    if (policy === undefined) return undefined;
    return {
      file: path.join(dist, pathname.slice('/dist/'.length)),
      policy,
    };
  },
  async prepare() {
    session.listen(watch);
    await tapEngineWorkers();
  },
  async run() {
    await workerComesTo(
      `tap.engines.length === 1 && tap.engines[0].freed === 1`,
      'the sample',
    );
    earlier = 1;
    await checkFirstScreens();
    await checkTogether();
    await checkNames();
    await checkFetch();
    await checkErrors();
    await checkBroken();
    await checkScriptErrors();
    await checkEnd();
    await checkRemovedWhileBooting();
    await checkRemovedBeforeInstance();
    await checkFreed();
    await checkOutlives();
    await checkMemory();
    await checkWheel();
    await checkFocus();
    await checkBothPost();
    await checkPictures();
    await checkMarkupPage();
    await checkFrame();
    await checkInspector();
    await checkScripts();
    await checkLazyComponent();
    await checkModules();
    await checkSharedByFrames();
    await checkPolicy();
    await checkWorkerPolicy();
    await checkRetirement();
    await checkMissingWorker();
  },
});
