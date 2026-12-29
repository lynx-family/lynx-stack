// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The whole runtime in a real Chrome: `LynxViewElement` elements running the
// compiled `web-core-wasm-page` card of
// `packages/web-platform/web-core-wasm-fixtures` (its main-thread script beside
// the crate's WebAssembly in the engine's Worker, its app code in the BTS
// Worker), the flushes the engine posts, and the applier drawing them with
// plain elements.
//
//   pnpm turbo build --filter @lynx-js/web-core-wasm
//   node scripts/runtime-check.ts [--chrome <path>]
//
// The server sends no `Cross-Origin-Opener-Policy` or
// `Cross-Origin-Embedder-Policy` header, and the page asserts that it is not
// cross-origin isolated and has no `SharedArrayBuffer`: the runtime working
// there shows that the runtime needs neither.
//
// Every geometry assertion compares the browser's boxes with the engine's own
// numbers, read from the flushes themselves: `engine-tap.ts` sees
// each flush an engine posts, which the page decodes with `dist/ops.js`
// before the instance applies it, into the engine's tree, the last
// `SetLayout` and `SetText` of each node, and the op kinds of each flush.
// Checked: each platform node's border box against the engine's (absolute,
// summed up the engine tree), the element of each kind; for every text run,
// its start, its measured width against the engine's advance and its
// alphabetic baseline, within 0.5 px, in Roboto (registered with
// `addEngineFont` and served from `web-core-engine/tests/fixtures`); the wrap;
// the scroll-view's scrollable height against the engine's extent and native
// scrolling; the fixed box staying put when the scroll-view or the document
// scrolls; a tap's flush carrying only the expected op kinds and its position
// against the view; a click on a text run reported for the run's own
// node; a scroll of the list reported to the engine, whose scroll-view fires
// the `scroll` the card hears; a key outside the view reaching a global
// listener; a wheel turn; `load`, resize, a second view, a view with
// `height="auto"` (its height the page root's, one flush and no resize after
// it, not clipped when the page is taller than the browser viewport, the
// attribute removed and added again), the `error` event, removal, a page whose
// engine module fails to load, and the loose texts of
// `loose-text-card.ts` against their strict twins: lines, pointer targets and
// selections, by a mouse drag too. It prints the time from `start` to the
// first flush.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { encodeReports } from '../ts/scroll/machine/wire.ts';
import {
  check,
  evaluate,
  lynxViewTag,
  runCheckPage,
  same,
  session,
  waitFor,
} from './chrome-check.ts';
import { ENGINE_TAP, inWorker, tapEngineWorkers } from './engine-tap.ts';
import { LOOSE_CASES, UNCOVERED, looseTextCard } from './loose-text-card.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const crate = path.resolve(here, '..');
const fontDirectory = path.resolve(crate, '../web-core-engine/tests/fixtures');
const fonts: Record<string, string> = {
  'Roboto-Regular.ttf': 'font/ttf',
  'Ahem.ttf': 'font/ttf',
};
const cardBundle = path.resolve(
  crate,
  '../web-core-wasm-fixtures/dist/web-core-wasm-page/web-core-wasm-page.web-web-core-wasm-page.bundle',
);

// In the page: the record of each engine, which decodes every flush into its
// own numbers, and the comparisons, which run where the boxes are.
const pageScript = String.raw`
import { UiOpFlush } from '/dist/ops.js'
import { addEngineFont } from '/dist/runtime/fonts.js'

window.isolation = { crossOriginIsolated: self.crossOriginIsolated, sharedArrayBuffer: typeof SharedArrayBuffer }
window.settle = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms))

function decode(record, buffer) {
  const engine = record.engine
  const kinds = []
  const node = (id) => engine.nodes[id]
  const detach = (id) => {
    const parent = node(id).parent
    if (parent !== null && node(parent) !== undefined) node(parent).children = node(parent).children.filter((c) => c !== id)
    node(id).parent = null
  }
  new UiOpFlush(buffer).visit({
    create(id, kind) { kinds.push('create'); engine.nodes[id] = { kind, parent: null, children: [], layout: null } },
    insert(parent, child, before) {
      kinds.push('insert')
      detach(child)
      const list = node(parent).children
      const at = before === null ? list.length : list.indexOf(before)
      list.splice(at, 0, child)
      node(child).parent = parent
    },
    remove(parent, child) { kinds.push('remove'); detach(child) },
    destroy(id) { kinds.push('destroy'); detach(id); delete engine.nodes[id]; delete engine.texts[id]; delete engine.loose[id] },
    setAttribute() { kinds.push('set-attribute') },
    removeAttribute() { kinds.push('remove-attribute') },
    setStyle() { kinds.push('set-style') },
    removeStyle() { kinds.push('remove-style') },
    setLayout(id, x, y, w, h, pt, pr, pb, pl, bt, br, bb, bl, flags, sw, sh) {
      kinds.push('set-layout')
      node(id).layout = { x, y, w, h, pt, pr, pb, pl, bt, br, bb, bl, flags, sw, sh }
    },
    setText(id, text) {
      kinds.push('set-text')
      const lines = []
      while (text.nextLine()) {
        const line = { baseline: text.baseline, height: text.height, runs: [] }
        while (text.nextRun()) line.runs.push({ x: text.x, width: text.width, text: text.text, style: text.style, inline: text.inline })
        lines.push(line)
      }
      engine.texts[id] = lines
      delete engine.loose[id]
    },
    setLooseText(id, text, ends) {
      kinds.push('set-loose-text')
      engine.loose[id] = { text, breaks: ends.filter((word, at) => at % 3 === 2 && word === 1).length }
      delete engine.texts[id]
    },
    loadPicture() { kinds.push('load-picture') },
    forgetPicture() { kinds.push('forget-picture') },
    setPicture() { kinds.push('set-picture') },
    setParameter() { kinds.push('set-parameter') },
    enableEvent() { kinds.push('enable-event') },
    disableEvent() { kinds.push('disable-event') },
    setRoot(id) { kinds.push('set-root'); engine.root = id },
    setInline(id, parent) { kinds.push('set-inline'); node(id).inlineIn = parent },
    scroll() { kinds.push('scroll') },
    setAnimations() { kinds.push('set-animations') },
    finish() { kinds.push('finish') },
  })
  return kinds
}

${ENGINE_TAP}
window.records = []
const recordOf = (engine) => (records[engines.indexOf(engine)] ??= {
  flushes: [], errors: [], sent: [], engine: { nodes: {}, texts: {}, loose: {}, root: null }, startedAt: null, firstFlushMs: null,
})
window.engineReceived = (engine, message) => {
  const record = recordOf(engine)
  if (message.type === 'flush') {
    if (record.firstFlushMs === null && record.startedAt !== null) record.firstFlushMs = performance.now() - record.startedAt
    let kinds = null
    try { kinds = decode(record, message.buffer) } catch (error) { kinds = ['undecodable: ' + error.message] }
    record.flushes.push({ byteLength: message.buffer.byteLength, arrayBuffer: Object.prototype.toString.call(message.buffer), kinds })
  } else if (message.type === 'error' || message.type === 'scriptError') {
    record.errors.push(message)
  }
}
window.engineSent = (engine, message) => {
  const record = recordOf(engine)
  if (message.type === 'start') record.startedAt = performance.now()
  record.sent.push(JSON.parse(JSON.stringify(message)))
}

const NativeWorker = Worker
window.workerUrls = []
window.Worker = class extends NativeWorker {
  constructor(url, options) {
    super(url, options)
    workerUrls.push(String(url))
  }
}

const HTML_TAG = ['div', 'div', 'span', 'img', 'input', 'textarea', 'video', '${lynxViewTag}']

// The card marks the one element it makes a fixed containing block with
// the class 'fixed-block'; the engine's coordinates of a fixed box are against
// that element when it is an ancestor, else against the page root.
function engineOrigin(engine, id, elements) {
  const node = engine.nodes[id]
  const l = node.layout
  if (node.parent === null) return { x: 0, y: 0 }
  if ((l.flags & 1) !== 0) {
    let block = node.parent
    while (block !== engine.root && !elements.get(block)?.classList.contains('fixed-block')) block = engine.nodes[block].parent
    const origin = engineOrigin(engine, block, elements)
    const b = engine.nodes[block].layout
    return { x: origin.x + b.bl + l.x, y: origin.y + b.bt + l.y }
  }
  const parent = engineOrigin(engine, node.parent, elements)
  const p = engine.nodes[node.parent].layout
  return { x: parent.x + p.bl + l.x, y: parent.y + p.bt + l.y }
}

function pairs(view, engine) {
  const out = []
  const rootElement = [...view.shadowRoot.children].find((e) => e.hasAttribute('l-root'))
  const walk = (element, id) => {
    out.push({ element, id })
    const children = [...element.children].filter((e) => !['l-text', 'l-extent', 'l-break', 'l-hang'].some((name) => e.hasAttribute(name)))
    const ids = engine.nodes[id].children
    if (children.length !== ids.length) throw new Error('node ' + id + ' has ' + children.length + ' elements and ' + ids.length + ' engine children')
    children.forEach((child, index) => walk(child, ids[index]))
  }
  walk(rootElement, engine.root)
  return out
}
window.pairs = pairs

window.compareTree = (view, index) => {
  const engine = window.records[index].engine
  const errors = []
  let count = 0
  const all = pairs(view, engine)
  const elements = new Map(all.map(({ element, id }) => [id, element]))
  const root = all[0].element.getBoundingClientRect()
  for (const { element, id } of all) {
    count += 1
    const node = engine.nodes[id]
    const expectedTag = HTML_TAG[node.kind]
    if (element.localName !== expectedTag) errors.push(id + ': tag ' + element.localName + ' vs ' + expectedTag)
    const origin = engineOrigin(engine, id, elements)
    const rect = element.getBoundingClientRect()
    const got = { x: rect.left - root.left, y: rect.top - root.top, w: rect.width, h: rect.height }
    const want = { x: origin.x, y: origin.y, w: node.layout.w, h: node.layout.h }
    for (const key of ['x', 'y', 'w', 'h']) {
      if (Math.abs(got[key] - want[key]) > 1 / 64) errors.push(id + ' (' + element.localName + ') ' + key + ': ' + got[key] + ' vs ' + want[key])
    }
  }
  return { count, errors }
}

window.compareText = (view, index) => {
  const engine = window.records[index].engine
  const errors = []
  const lines = []
  let runs = 0
  let worst = { width: 0, x: 0, baseline: 0, box: 0 }
  for (const { element, id } of pairs(view, engine)) {
    const text = engine.texts[id]
    if (text === undefined) continue
    const layer = element.querySelector(':scope > [l-text]')
    const hostRect = element.getBoundingClientRect()
    const l = engine.nodes[id].layout
    const originX = hostRect.left + l.bl
    const originY = hostRect.top + l.bt
    const domLines = layer === null ? [] : [...layer.children]
    if (domLines.length !== text.length) errors.push(id + ': ' + domLines.length + ' lines vs ' + text.length)
    text.forEach((line, i) => {
      const domRuns = domLines[i] === undefined ? [] : domLines[i].matches('[l-run]') ? [domLines[i]] : [...domLines[i].querySelectorAll('[l-run]')]
      if (domRuns.length !== line.runs.length) errors.push(id + ' line ' + i + ': ' + domRuns.length + ' runs vs ' + line.runs.length)
      lines.push(line.runs.map((run) => run.text).join(''))
      line.runs.forEach((run, j) => {
        const element = domRuns[j]
        if (element === undefined) return
        runs += 1
        if (element.textContent !== run.text) errors.push(id + ' line ' + i + ' run ' + j + ': text ' + JSON.stringify(element.textContent) + ' vs ' + JSON.stringify(run.text))
        const range = document.createRange()
        range.selectNodeContents(element)
        const box = range.getBoundingClientRect()
        const rects = range.getClientRects().length
        const probe = document.createElement('span')
        probe.style.cssText = 'position: static; display: inline-block; width: 0; height: 0; vertical-align: baseline'
        element.append(probe)
        const baseline = probe.getBoundingClientRect().bottom
        probe.remove()
        const width = Math.abs(box.width - run.width)
        const x = Math.abs(box.left - (originX + run.x))
        const base = Math.abs(baseline - (originY + line.baseline))
        const own = element.getBoundingClientRect()
        const boxWidth = Math.abs(own.width - run.width)
        worst = { width: Math.max(worst.width, width), x: Math.max(worst.x, x), baseline: Math.max(worst.baseline, base), box: Math.max(worst.box, boxWidth) }
        if (boxWidth > 0.5) errors.push(JSON.stringify(run.text) + ': box width ' + own.width + ' vs advance ' + run.width)
        if (Math.abs(own.height - line.height) > 0.5) errors.push(JSON.stringify(run.text) + ': box height ' + own.height + ' vs line ' + line.height)
        const hit = view.shadowRoot.elementFromPoint(own.left + own.width / 2, own.top + own.height / 2)
        if (hit !== element) errors.push(JSON.stringify(run.text) + ': the element at its middle is ' + (hit === null ? 'none' : hit.localName))
        if (width > 0.5) errors.push(JSON.stringify(run.text) + ': width ' + box.width + ' vs advance ' + run.width)
        if (x > 0.5) errors.push(JSON.stringify(run.text) + ': x ' + (box.left - originX) + ' vs ' + run.x)
        if (base > 0.5) errors.push(JSON.stringify(run.text) + ': baseline ' + (baseline - originY) + ' vs ' + line.baseline)
        if (rects !== 1) errors.push(JSON.stringify(run.text) + ': the browser broke a run into ' + rects + ' lines')
      })
    })
  }
  return { runs, lines, errors, worst }
}

// Each loose text of the card against its strict twin, whose SetText has the
// place of every line. The marks that measure are put in a copy of the text.
// strictCases are the cases that are strict in both rows.
window.compareLoose = (view, index, cases, strictCases) => {
  const { engine } = window.records[index]
  const byName = new Map(pairs(view, engine).map((pair) => [pair.element.id, pair]))
  const errors = []
  const worst = { x: [0], width: [0], top: [0], baseline: [0] }
  let lines = 0
  cases.forEach((name, at) => {
    const loose = byName.get('loose-' + at), strict = byName.get('strict-' + at)
    const sent = engine.loose[loose.id], wire = engine.texts[strict.id]
    if (strictCases.includes(name)) {
      if (sent !== undefined || engine.texts[loose.id] === undefined) errors.push(name + ': loose')
      return
    }
    if (sent === undefined || wire === undefined || engine.texts[loose.id] !== undefined) {
      errors.push(name + ': not in the expected forms')
      return
    }
    const layout = engine.nodes[loose.id].layout, other = engine.nodes[strict.id].layout
    if (Math.abs(layout.w - other.w) > 1 / 64 || Math.abs(layout.h - other.h) > 1 / 64) errors.push(name + ': another box than its twin')
    if (loose.element.querySelector('[l-text], [l-run]') !== null) errors.push(name + ': runs in a loose text')
    if (loose.element.textContent !== sent.text) errors.push(name + ': other characters')
    if (loose.element.querySelectorAll('[l-break]').length !== sent.breaks) errors.push(name + ': other breaks')
    const copy = loose.element.cloneNode(true)
    loose.element.after(copy)
    const box = copy.getBoundingClientRect(), left = box.left + layout.bl, top = box.top + layout.bt
    const found = [[]]
    for (const node of [...copy.childNodes]) if (node.nodeType !== Node.TEXT_NODE) {
      if (node.hasAttribute('l-break')) found.push([])
      if (node.getBoundingClientRect().width !== 0) errors.push(name + ': a line end with a width')
    } else for (let i = 0; i < node.data.length; i += 1) {
      if (node.data[i] === '\n') found.push([])
      else found.at(-1).push([node, i])
    }
    let next = 0
    const height = wire[0].height
    found.forEach((characters, line) => {
      if (characters.length === 0) return
      const laid = wire[next++]
      if (laid === undefined) return
      lines += 1
      const drawn = laid.runs.map((run) => run.text).join('')
      const text = characters.map(([node, i]) => node.data[i]).join('')
      if (drawn.replace(/ +$/, '') !== text.replace(/ +$/, '')) errors.push(name + ' line ' + line + ': ' + JSON.stringify(text) + ' vs ' + JSON.stringify(drawn))
      const range = document.createRange()
      const rects = characters.map(([node, i]) => { range.setStart(node, i); range.setEnd(node, i + 1); return range.getBoundingClientRect() })
      const start = Math.min(...rects.map((rect) => rect.left)), end = Math.max(...rects.map((rect) => rect.right))
      const own = byName.get('strict-' + at).element
      const width = drawn === text ? laid.runs.reduce((sum, run) => sum + run.width, 0) : null
      const differs = (what, by) => {
        if (by > worst[what][0]) worst[what] = [by, name + ' line ' + line]
        if (by > (what === 'x' || what === 'width' ? 0.5 : 1.5)) errors.push(name + ' line ' + line + ': ' + what + ' differs by ' + by.toFixed(3))
      }
      differs('x', Math.abs(start - left - laid.runs[0].x))
      if (width !== null) differs('width', Math.abs(end - start - width))
      const [node, i] = characters[0]
      const marks = ['baseline', 'top'].map((align) => {
        const mark = document.createElement('span')
        mark.style.cssText = 'position: static; display: inline-block; width: 0; height: 0; vertical-align: ' + align
        return mark
      })
      const rest = node.splitText(i)
      rest.before(...marks)
      const [baseline, lineTop] = marks.map((mark) => mark.getBoundingClientRect().bottom - top)
      for (const mark of marks) mark.remove()
      node.data += rest.data
      rest.remove()
      differs('baseline', Math.abs(baseline - laid.baseline))
      differs('top', Math.abs(lineTop - layout.pt - line * height))
    })
    if (next !== wire.length) errors.push(name + ': ' + next + ' lines with characters vs ' + wire.length)
    copy.remove()
  })
  return { errors, worst, lines }
}

window.elementOf = (view, index, name) => pairs(view, window.records[index].engine).find(({ element }) => element.classList.contains(name))

window.loads = []
window.errorEvents = []
document.addEventListener('load', (event) => {
  if (event.target instanceof HTMLElement && event.target.localName === '${lynxViewTag}') {
    loads.push({ id: event.target.id, detail: event.detail, bubbles: event.bubbles, composed: event.composed, cancelable: event.cancelable })
  }
}, true)
document.addEventListener('error', (event) => {
  if (event.detail === undefined) return
  const d = event.detail
  errorEvents.push({
    host: event.target.id,
    fromShadowRoot: event.composedPath()[0] instanceof ShadowRoot,
    offset: d.sourceMap?.offset,
    isError: d.error instanceof Error,
    message: String(d.error?.message),
    release: d.release,
    fileName: d.fileName,
    bubbles: event.bubbles,
    composed: event.composed,
    cancelable: event.cancelable,
  })
}, true)
await Promise.all([addEngineFont('Roboto', '/fonts/Roboto-Regular.ttf'), addEngineFont('Ahem', '/fonts/Ahem.ttf')])
await import('/dist/client/index.js')
const a = document.createElement('${lynxViewTag}')
a.id = 'a'
a.url = '/card-a.web.bundle'
document.body.append(a)
window.a = a
window.ready = true
`;

const page = `<!doctype html>
<html><head><meta charset="utf-8">
<style>
body { margin: 0; height: 3000px }
#a { position: absolute; left: 10px; top: 20px; width: 400px; height: 300px }
#b { position: absolute; left: 10px; top: 400px; width: 300px; height: 280px }
#c { position: absolute; left: 450px; top: 20px; width: 300px }
</style>
</head>
<body>
<script type="module">${pageScript}</script>
</body></html>`;

const FAILS = 'module-fails';

/**
 * A page of its own, whose first request for the engine's module fails once
 * `failModule` is called. Its last view starts after the failure. The server
 * knows its engine Worker, which asks for the module, by the query of its URL.
 */
const failurePage = `<!doctype html>
<html><head><meta charset="utf-8">
<script>
  window.seen = []
  window.Worker = class extends Worker {
    constructor(url, options) {
      super(String(url).includes('/engine-worker/') ? url + '?${FAILS}' : url, options)
    }
  }
  addEventListener('unhandledrejection', (event) => seen.push('unhandled: ' + event.reason))
  window.open = (id) => {
    const view = document.createElement('${lynxViewTag}')
    view.style.cssText = 'width: 300px; height: 200px'
    view.addEventListener('error', (event) => seen.push(id + ' error: ' + event.detail.error.message))
    view.addEventListener('load', () => seen.push(id + ' load'))
    view.url = '/card-f.web.bundle'
    document.body.append(view)
  }
</script></head><body>
<script type="module">
  import { addEngineFont } from '/dist/runtime/fonts.js'
  await addEngineFont('Roboto', '/fonts/Roboto-Regular.ttf')
  await import('/dist/client/index.js')
  window.ready = true
</script>
</body></html>`;

let moduleRequests = 0;
let failModule: (() => void) | undefined;

async function checkModuleFailure(): Promise<void> {
  await evaluate(
    `(() => { const frame = document.createElement('iframe'); frame.src = '/module-failure'; document.body.append(frame); window.failure = frame.contentWindow; frame.onload = () => { window.failure = frame.contentWindow } })()`,
  );
  if (
    !(await waitFor(
      `failure.ready === true`,
      'the page whose engine module fails',
    ))
  ) return;
  await evaluate(`(failure.open('one'), failure.open('two'), settle(200))`);
  same(
    [moduleRequests, await evaluate(`failure.seen`)],
    [1, []],
    'two views wait for one request for the engine module',
  );
  failModule?.();
  await waitFor(`failure.seen.length === 2`, 'the two views to fail');
  const [one, two] = await evaluate<string[]>(`failure.seen`);
  check(
    one?.startsWith('one error: ') === true && one.includes('application/wasm')
      && two === one.replace('one', 'two'),
    `each waiting view reports the failure: ${JSON.stringify([one, two])}`,
  );
  await evaluate(`failure.open('three')`);
  await waitFor(`failure.seen.length === 3`, 'the view after the failure');
  same([moduleRequests, await evaluate(`failure.seen[2]`)], [
    2,
    'three load',
  ], 'the next view asks for the module again');
}

async function click(x: number, y: number): Promise<void> {
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    await session.send('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
  }
}

/** Texts whose characters the browser sets by itself, against the places the engine laid their lines at. */
async function checkLooseTexts(): Promise<void> {
  const index = await evaluate<number>(`records.length`);
  const view = `window.texts`;
  await evaluate(`(() => {
    const view = document.createElement('${lynxViewTag}')
    view.style.cssText = 'position: absolute; left: 10px; top: 20px; width: 400px; height: 600px'
    view.url = '/loose-texts.web.bundle'
    document.body.append(view)
    ${view} = view
  })()`);
  await waitFor(
    `records[${String(index)}]?.flushes.length > 0`,
    'the loose texts',
  );
  await evaluate(`settle(200)`);
  const names = JSON.stringify(LOOSE_CASES.map(({ name }) => name));
  // The boxes have the ascent and descent of Ahem and not those of Roboto, whose texts are therefore strict.
  const uncovered = LOOSE_CASES.flatMap((
    { name },
    at,
  ) => (name.endsWith(UNCOVERED)
    ? [{ name, at, strict: !name.startsWith('Ahem') }]
    : [])
  );
  const strictCases = JSON.stringify(
    uncovered.flatMap(({ name, strict }) => (strict ? [name] : [])),
  );
  const result = await evaluate<
    {
      errors: string[];
      worst: Record<string, [number, string?]>;
      lines: number;
    }
  >(`compareLoose(${view}, ${String(index)}, ${names}, ${strictCases})`);
  check(
    result.lines > 200 && result.errors.length === 0,
    `${
      String(result.lines)
    } lines of loose texts, starts and widths within 0.5 px and tops and baselines within 1.5 px of the engine's: ${
      result.errors.slice(0, 20).join('; ')
    } (${String(result.errors.length)})`,
  );
  console.log(
    `loose texts: ${String(result.lines)} lines, worst ${
      Object.entries(result.worst).map(([what, [by, where]]) =>
        `${what} ${by.toFixed(3)} px (${where ?? 'none'})`
      ).join(', ')
    }`,
  );

  const families = await evaluate<string[]>(
    `${
      JSON.stringify(uncovered)
    }.map(({ at, strict }) => { const text = ${view}.shadowRoot.getElementById('loose-' + at); return (strict ? text.querySelector('[l-run]') : text).style.fontFamily })`,
  );
  check(
    families.length === 12
      && families.every((family) => family === 'lynx-missing-font'),
    `the uncovered texts are drawn in the boxes: ${JSON.stringify(families)}`,
  );

  // The target of a point is the text, on its glyphs and beside them, in both forms.
  const at = LOOSE_CASES.findIndex(({ name }) =>
    name === 'Roboto 16, start, two sources'
  );
  const targets = async (form: string): Promise<unknown[]> => {
    const found: unknown[] = [];
    await evaluate(
      `${view}.shadowRoot.getElementById('${form}-${
        String(at)
      }').scrollIntoView({ block: 'center' })`,
    );
    await evaluate(`settle(100)`);
    const box = await evaluate<Rect>(
      `(({ left, top, width, height }) => ({ left, top, width, height }))(${view}.shadowRoot.getElementById('${form}-${
        String(at)
      }').getBoundingClientRect())`,
    );
    for (
      const [x, y] of [[8, 8], [120, 8], [20, box.height - 8], [
        box.width - 2,
        8,
      ]] as const
    ) {
      const before = await evaluate<number>(
        `records[${
          String(index)
        }].sent.filter((m) => m.type === 'event').length`,
      );
      await click(Math.round(box.left + x), Math.round(box.top + y));
      await waitFor(
        `records[${
          String(index)
        }].sent.filter((m) => m.type === 'event').length > ${String(before)}`,
        'the tap on a text',
      );
      found.push(
        await evaluate(`(() => {
          const { engine, sent } = records[${String(index)}]
          const { id } = pairs(${view}, engine).find(({ element }) => element.id === '${form}-${
          String(at)
        }')
          const target = sent.findLast((m) => m.type === 'event').target
          return target === id ? 'text' : target
        })()`),
      );
    }
    return found;
  };
  for (const form of ['strict', 'loose']) {
    same(
      await targets(form),
      ['text', 'text', 'text', 'text'],
      `the targets of points of a ${form} text of two sources`,
    );
  }

  // The mouse selects in a text with `text-selection`, whose box is not selectable, and in no other.
  const dragged = async (id: string): Promise<string> => {
    await evaluate(
      `${view}.shadowRoot.getElementById('${id}').scrollIntoView({ block: 'center' })`,
    );
    await evaluate(`settle(100)`);
    const box = await evaluate<Rect>(
      `(({ left, top, width, height }) => ({ left, top, width, height }))(${view}.shadowRoot.getElementById('${id}').getBoundingClientRect())`,
    );
    const y = Math.round(box.top + 8);
    const [from, to] = [Math.round(box.left + 2), Math.round(box.left + 70)];
    await session.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: from,
      y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
    for (const x of [from + 20, to]) {
      await session.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x,
        y,
        button: 'left',
        buttons: 1,
      });
    }
    await session.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: to,
      y,
      button: 'left',
      clickCount: 1,
    });
    await evaluate(`settle(60)`);
    const selected = await evaluate<string>(`getSelection().toString()`);
    await evaluate(`(getSelection().removeAllRanges(), settle(600))`);
    return selected;
  };
  const source = LOOSE_CASES[at]!.texts.join('');
  for (const form of ['strict', 'loose']) {
    const selected = await dragged(`${form}-${String(at)}`);
    check(
      selected.length > 3 && source.startsWith(selected),
      `a drag selects in a ${form} text with text-selection: ${
        JSON.stringify(selected)
      }`,
    );
  }
  same(
    await dragged('unselectable'),
    '',
    'a drag selects nothing in a text without text-selection',
  );

  // The same characters selected in both forms are the same units of the source.
  const wrapped = LOOSE_CASES.map(({ name }, index) => ({ name, index }))
    .filter(({ name }) =>
      name.startsWith('Roboto 16') && !name.includes('fit')
      && !name.includes('one line') && !name.includes('wider')
    );
  for (const { name, index: at } of wrapped) {
    const ends = await evaluate<unknown[]>(`(async () => {
      const root = ${view}.shadowRoot
      const answers = []
      for (const form of ['loose', 'strict']) {
        const text = root.getElementById(form + '-${String(at)}')
        const nodes = [], walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT)
        while (walker.nextNode()) if (walker.currentNode.data.trim() !== '') nodes.push(walker.currentNode)
        const last = nodes.at(-1), first = nodes[0], from = first.data.search(/\\S/) + 1
        for (const [anchor, focus] of [[[first, from], [last, last.data.length - 1]], [[last, last.data.length], [first, from]]]) {
          document.getSelection().setBaseAndExtent(...anchor, ...focus)
          await settle(60)
          answers.push(root.getElementById('row-' + form + '-${
      String(at)
    }').getAttribute('data-selection'))
        }
      }
      document.getSelection().removeAllRanges()
      await settle(30)
      return answers
    })()`);
    check(
      ends[0] !== null && ends[0] !== ends[1] && ends[0] === ends[2]
        && ends[1] === ends[3],
      `${name}: the selection of a loose text in the source: ${
        JSON.stringify(ends)
      }`,
    );
  }
  await evaluate(`${view}.remove()`);
}

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface EngineRecord {
  flushes: { byteLength: number; arrayBuffer: string; kinds: string[] }[];
  errors: unknown[];
  sent: { type: string; [key: string]: unknown }[];
  firstFlushMs: number | null;
}

async function record(index: number): Promise<EngineRecord> {
  return evaluate(
    `(() => { const { engine, ...rest } = records[${
      String(index)
    }]; return rest })()`,
  );
}

async function compareTree(
  view: string,
  index: number,
  label: string,
): Promise<void> {
  const result = await evaluate<{ count: number; errors: string[] }>(
    `compareTree(${view}, ${String(index)})`,
  );
  check(
    result.count > 10 && result.errors.length === 0,
    `${label}: ${String(result.count)} boxes against the engine's: ${
      result.errors.join('; ')
    }`,
  );
}

async function rectOf(
  view: string,
  index: number,
  name: string,
): Promise<Rect> {
  return evaluate(
    `(() => { const r = elementOf(${view}, ${String(index)}, ${
      JSON.stringify(name)
    }).element.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height } })()`,
  );
}

async function engineFreed(index: number): Promise<void> {
  await evaluate(`settle(50)`);
  const card = await evaluate<number>(`engines[${String(index)}].card`);
  same(
    await inWorker(`tap.engineOf(${String(card)}).freed`),
    1,
    'the engine is freed with the view',
  );
}

async function run(): Promise<void> {
  same(await evaluate(`isolation`), {
    crossOriginIsolated: false,
    sharedArrayBuffer: 'undefined',
  }, 'the page is not cross-origin isolated and has no SharedArrayBuffer');

  // First screen.
  await waitFor(`loads.length >= 1`, 'the first load event');
  await evaluate(`document.fonts.ready`);
  await evaluate(`settle(100)`);
  same(
    await evaluate(`loads`),
    [{
      id: 'a',
      detail: {
        statusCode: 0,
        statusMessage: 'success',
        url: '/card-a.web.bundle',
      },
      bubbles: true,
      composed: true,
      cancelable: true,
    }],
    'load fires once on the host with web-core detail',
  );
  let a = await record(0);
  same(
    [
      await evaluate(`a.shadowRoot.querySelectorAll('iframe').length`),
      await inWorker(`[...tap.scopes.keys()]`),
    ],
    [0, [await evaluate(`engines[0].card`)]],
    'the card runs in the engine\'s Worker, and the view has no frame',
  );
  same(
    await evaluate(
      `workerUrls.map((url) => /\\/dist\\/([\\w-]+)\\//.exec(url)[1]).sort()`,
    ),
    ['background', 'decode-worker', 'engine-worker'],
    'the Workers are the BTS, the decode worker and the engine\'s',
  );
  check(
    a.flushes.length === 1
      && a.flushes[0]?.arrayBuffer === '[object ArrayBuffer]',
    `one flush arrived as an ArrayBuffer: ${
      JSON.stringify(a.flushes.map((f) => f.byteLength))
    }`,
  );
  same(
    a.sent.slice(0, 1).map((
      m,
    ) => [m.type, m['fonts'], m['url'], m['viewport']]),
    [
      ['start', ['Roboto', 'Ahem'], '/card-a.web.bundle', {
        width: 400,
        height: 300,
        snapRatio: 1,
        autoWidth: false,
        autoHeight: false,
      }],
    ],
    'start with the aliases of the fonts, the url and the host content box',
  );
  console.log(
    `start to first flush: ${
      String(a.firstFlushMs?.toFixed(1))
    } ms, first flush ${String(a.flushes[0]?.byteLength)} bytes`,
  );
  check(
    await evaluate<boolean>(
      `document.fonts.check('16px Roboto') && document.fonts.check('16px Ahem')`,
    ),
    'the FontFaces are registered in the document',
  );
  same(
    await evaluate(
      `[[...a.shadowRoot.querySelectorAll('*')].filter((e) => e.localName.includes('-') || e.shadowRoot !== null).map((e) => e.localName), ['x-view', 'x-text', 'scroll-view'].filter((tag) => customElements.get(tag) !== undefined)]`,
    ),
    [[], []],
    'the card is drawn without a custom element or a shadow root of its own',
  );
  await compareTree('a', 0, 'first screen');

  // Text.
  const text = await evaluate<
    {
      runs: number;
      lines: string[];
      errors: string[];
      worst: { width: number; x: number; baseline: number; box: number };
    }
  >(`compareText(a, 0)`);
  check(
    text.runs >= 4 && text.errors.length === 0,
    `every text run against the engine within 0.5 px, its box the advance wide and the line tall, and the element at its middle (${
      String(text.runs)
    } runs): ${text.errors.join('; ')}`,
  );
  console.log(
    `text runs: ${String(text.runs)}, worst width ${
      text.worst.width.toFixed(3)
    } px, start ${text.worst.x.toFixed(3)} px, baseline ${
      text.worst.baseline.toFixed(3)
    } px, box width ${text.worst.box.toFixed(3)} px`,
  );
  check(
    text.lines.length >= 2,
    `the text wraps over at least two lines where the engine broke it: ${
      JSON.stringify(text.lines)
    }`,
  );
  check(
    text.lines[0]?.startsWith('Hello') === true,
    `the first line starts with the first word: ${JSON.stringify(text.lines)}`,
  );
  same(
    await evaluate(
      `(() => { const run = a.shadowRoot.querySelector('[l-run]'); const s = getComputedStyle(run); return [s.fontFamily, s.fontWeight, s.fontSynthesisWeight, s.fontStyle] })()`,
    ),
    ['Roboto', '400', 'none', 'normal'],
    'a run is drawn in the registered face with synthesis off',
  );

  // A view in another view's shadow tree, which the document's own sheets do
  // not reach, gets the package rules from a sheet the shadow root adopts.
  same(
    await evaluate(`(() => {
      const nested = document.createElement('${lynxViewTag}')
      a.shadowRoot.append(nested)
      const s = getComputedStyle(nested)
      const answer = [s.containerName, s.containerType, s.contain]
      nested.remove()
      return answer
    })()`),
    ['lynx-view', 'inline-size', 'strict'],
    'a view nested in a shadow root is styled by the package rules',
  );

  // The scroll-view scrolls natively, as far as the engine's extent.
  const list = await evaluate<
    {
      scrollHeight: number;
      clientHeight: number;
      extent: number;
      overflow: string;
    }
  >(`(() => {
    const { element, id } = elementOf(a, 0, 'list')
    const layout = records[0].engine.nodes[id].layout
    return { scrollHeight: element.scrollHeight, clientHeight: element.clientHeight, extent: layout.sh, overflow: getComputedStyle(element).overflowY }
  })()`);
  check(
    list.extent > list.clientHeight,
    `the scroll-view has more rows than fit: ${JSON.stringify(list)}`,
  );
  check(
    list.scrollHeight === Math.round(list.extent) && list.overflow === 'scroll',
    `the scrollable height is the engine's extent: ${JSON.stringify(list)}`,
  );
  const fixedPlain = await evaluate<Rect>(
    `(() => { const fixed = [...pairs(a, records[0].engine)].find(({ id }) => (records[0].engine.nodes[id].layout.flags & 1) !== 0); const r = fixed.element.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height } })()`,
  );
  const rowBefore = await rectOf('a', 0, 'row');
  const scrollFlushes = (await record(0)).flushes.length;
  await evaluate(
    `(() => { elementOf(a, 0, 'list').element.scrollTop = 50 })()`,
  );
  await waitFor(
    `elementOf(a, 0, 'list').element.id === 'scroll 50'`,
    'the bindscroll of the list',
  );
  await evaluate(`settle(50)`);
  const rowAfter = await rectOf('a', 0, 'row');
  a = await record(0);
  const listId = await evaluate<number>(`elementOf(a, 0, 'list').id`);
  same(
    await evaluate(
      `[...engines[0].sent.filter(({ type }) => type === 'scroll').at(-1).reports.at(-1)]`,
    ),
    [...encodeReports({
      applied: 0,
      reports: [{
        id: listId,
        offset: { x: 0, y: 50 },
        delta: { x: 0, y: 0 },
        ended: false,
        userMoved: false,
        state: {
          pressed: false,
          flung: false,
          run: 'none',
          autoScroll: 'off',
          reach: { x: 0, y: 0 },
        },
      }],
    })],
    'the scroll offset the browser reached is posted to the engine',
  );
  same(
    a.sent.filter((m) =>
      m.type === 'event' && String(m['name']).includes('scroll')
    ),
    [],
    'no scroll event is sent beside the offset: the listener heard the component of the scroll-view',
  );
  same(
    a.flushes.slice(scrollFlushes).map((f) => [...new Set(f.kinds)]),
    [['set-attribute', 'finish']],
    'adopting the offset sends nothing back; the one flush is the attribute the listener wrote from the detail',
  );
  const fixedAfterScroll = await evaluate<Rect>(
    `(() => { const fixed = [...pairs(a, records[0].engine)].find(({ id }) => (records[0].engine.nodes[id].layout.flags & 1) !== 0); const r = fixed.element.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height } })()`,
  );
  same(
    [
      await evaluate(`elementOf(a, 0, 'list').element.scrollTop`),
      rowAfter.top - rowBefore.top,
    ],
    [50, -50],
    'the scroll-view scrolls natively and moves its rows',
  );
  same(
    fixedAfterScroll,
    fixedPlain,
    'the fixed box does not move when the scroll-view scrolls',
  );
  await evaluate(`window.scrollTo(0, 100)`);
  await evaluate(`settle(50)`);
  const pageRoot = await evaluate<Rect>(
    `(() => { const r = [...a.shadowRoot.children].find((e) => e.hasAttribute('l-root')).getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height } })()`,
  );
  const fixedAfterPage = await evaluate<Rect>(
    `(() => { const fixed = [...pairs(a, records[0].engine)].find(({ id }) => (records[0].engine.nodes[id].layout.flags & 1) !== 0); const r = fixed.element.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height } })()`,
  );
  same(
    [fixedAfterPage.left - pageRoot.left, fixedAfterPage.top - pageRoot.top],
    [fixedPlain.left - 10, fixedPlain.top - 20],
    'the fixed box keeps its place in the page root when the document scrolls',
  );
  const pinned = await evaluate<
    {
      contain: string;
      x: number;
      y: number;
      flags: number;
      ex: number;
      ey: number;
    }
  >(`(() => {
    const { element, id } = pairs(a, records[0].engine).find(({ element }) => element.classList.contains('pinned'))
    const block = element.parentElement
    const r = element.getBoundingClientRect()
    const b = block.getBoundingClientRect()
    const s = getComputedStyle(block)
    const l = records[0].engine.nodes[id].layout
    return { contain: s.contain, x: r.left - b.left - parseFloat(s.borderLeftWidth), y: r.top - b.top - parseFloat(s.borderTopWidth), flags: l.flags, ex: l.x, ey: l.y }
  })()`);
  same(
    [pinned.contain.includes('paint'), pinned.flags & 1, pinned.x, pinned.y],
    [true, 1, pinned.ex, pinned.ey],
    'a fixed box against a contain: paint view is placed against that view in the browser too',
  );
  await evaluate(`window.scrollTo(0, 0)`);
  await evaluate(`(() => { elementOf(a, 0, 'list').element.scrollTop = 0 })()`);
  await waitFor(
    `elementOf(a, 0, 'list').element.id !== 'scroll 50'`,
    'the bindscroll of the list scrolled back',
  );
  await evaluate(`settle(50)`);

  // A tap changes the text and the button, and only that.
  const badge = await rectOf('a', 0, 'badge');
  const flushesBefore = (await record(0)).flushes.length;
  // At a whole pixel: Chrome rounds the position of a `click` event.
  const tapX = Math.round(badge.left + badge.width / 2);
  const tapY = Math.round(badge.top + badge.height / 2);
  await click(tapX, tapY);
  await waitFor(
    `records[0].flushes.length === ${String(flushesBefore + 1)}`,
    'the flush after a tap',
  );
  a = await record(0);
  const tap = a.sent.findLast((m) => m.type === 'event');
  same(
    tap === undefined ? null : tap['name'],
    'tap',
    'a tap is reported to the engine',
  );
  const hostRect = await evaluate<Rect>(
    `(() => { const r = a.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height } })()`,
  );
  same(
    tap === undefined ? null : [tap['bubbles'], tap['facts']],
    [true, {
      kind: 'press',
      x: tapX - hostRect.left,
      y: tapY - hostRect.top,
      clientX: tapX,
      clientY: tapY,
      pageX: tapX + await evaluate<number>('scrollX'),
      pageY: tapY + await evaluate<number>('scrollY'),
    }],
    'a tap carries its point from the view, the viewport and the document',
  );
  same(
    [...new Set(a.flushes.at(-1)?.kinds)],
    ['set-attribute', 'set-layout', 'set-style', 'set-text', 'finish'],
    'the tap flush carries the class, the moved inline box, the button colour and the text',
  );
  await evaluate(`settle(50)`);
  const tapped = await evaluate<{ lines: string[]; errors: string[] }>(
    `compareText(a, 0)`,
  );
  check(
    tapped.lines[0]?.startsWith('Tapped') === true
      && tapped.errors.length === 0,
    `the tap replaced the first word: ${JSON.stringify(tapped)}`,
  );
  same(
    await evaluate(
      `getComputedStyle(elementOf(a, 0, 'button').element).backgroundColor`,
    ),
    'rgb(204, 51, 85)',
    'the button takes its active colour',
  );
  await compareTree('a', 0, 'after the tap');

  // A click on something no listener hears is reported and changes nothing.
  const picture = await rectOf('a', 0, 'picture');
  const sentBefore = (await record(0)).sent.length;
  const flushCount = (await record(0)).flushes.length;
  await click(picture.left + 4, picture.top + 4);
  await evaluate(`settle(200)`);
  a = await record(0);
  same(
    [a.sent.length >= sentBefore, a.flushes.length],
    [true, flushCount],
    'a click elsewhere produces no flush',
  );

  // A click on a text run is reported for the inline element the run is in.
  const strong = await evaluate<
    {
      left: number;
      top: number;
      width: number;
      height: number;
      inline: number | null;
      host: number;
    }
  >(`(() => {
    const { element, id } = elementOf(a, 0, 'body')
    const lines = records[0].engine.texts[id]
    const runs = [...element.querySelectorAll('[l-run]')]
    const index = lines.flatMap((line) => line.runs).findIndex((run) => run.text === 'laid out')
    const r = runs[index].getBoundingClientRect()
    return { left: r.left, top: r.top, width: r.width, height: r.height, inline: lines.flatMap((line) => line.runs)[index].inline, host: id }
  })()`);
  const eventsBefore =
    (await record(0)).sent.filter((m) => m.type === 'event').length;
  await click(strong.left + strong.width / 2, strong.top + strong.height / 2);
  await waitFor(
    `records[0].sent.filter((m) => m.type === 'event').length === ${
      String(eventsBefore + 1)
    }`,
    'the tap on a text run',
  );
  const runTap = (await record(0)).sent.findLast((m) => m.type === 'event');
  check(
    strong.inline !== null && runTap?.['target'] === strong.inline,
    `a click on a text run reports the inline element it is in: ${
      JSON.stringify([runTap, strong])
    }`,
  );

  // A key pressed with nothing in the view focused reaches the global
  // listener, with the KeyboardEvent members.
  for (const type of ['rawKeyDown', 'keyUp']) {
    await session.send('Input.dispatchKeyEvent', {
      type,
      key: 'Q',
      code: 'KeyQ',
      windowsVirtualKeyCode: 81,
      modifiers: 8,
    });
  }
  await waitFor(
    `elementOf(a, 0, 'card').element.id.split('|')[0] === 'Q KeyQ true'`,
    'the global keydown listener',
  );
  same(
    await evaluate(`elementOf(a, 0, 'card').element.id.split('|')[0]`),
    'Q KeyQ true',
    'a keydown carries key, code and shiftKey',
  );
  a = await record(0);
  const key = a.sent.findLast((m) =>
    m.type === 'event' && m['name'] === 'keydown'
  );
  same(
    key === undefined ? null : key['target'],
    null,
    'a key outside the view names no target',
  );

  // A wheel turn over the card.
  const card = await rectOf('a', 0, 'card');
  const hostAtWheel = await evaluate<Rect>(
    `(() => { const r = a.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height } })()`,
  );
  await session.send('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x: card.left + 4,
    y: card.top + 4,
    deltaX: 0,
    deltaY: 30,
  });
  await waitFor(
    `elementOf(a, 0, 'card').element.id.split('|')[1] === 'wheel 30'`,
    'the bindwheel listener',
  );
  a = await record(0);
  const wheel = a.sent.findLast((m) =>
    m.type === 'event' && m['name'] === 'wheel'
  );
  same(
    wheel === undefined ? null : wheel['facts'],
    {
      kind: 'wheel',
      x: card.left + 4 - hostAtWheel.left,
      y: card.top + 4 - hostAtWheel.top,
      deltaX: 0,
      deltaY: 30,
    },
    'a wheel event carries its position against the view (read when the listener runs, before the document scrolls by it) and its delta',
  );
  await evaluate(`window.scrollTo(0, 0)`);
  same(
    await evaluate(`elementOf(a, 0, 'card').element.id.split('|')[1]`),
    'wheel 30',
    'a wheel event carries its type and delta',
  );

  // Resize.
  await evaluate(`a.style.width = '500px'`);
  await waitFor(
    `records[0].sent.some((m) => m.type === 'resize')`,
    'the resize message',
  );
  await waitFor(
    `records[0].flushes.length > ${String(flushCount)}`,
    'the flush after a resize',
  );
  a = await record(0);
  same(
    (a.sent.findLast((m) => m.type === 'resize')?.['viewport'] as {
      width: number;
    } | undefined)?.width,
    500,
    'resize sends the new content width',
  );
  await evaluate(`settle(50)`);
  await compareTree('a', 0, 'after resize');

  // A transformed ancestor does not change what the host reports.
  await evaluate(`document.body.style.transform = 'scale(0.5)'`);
  await evaluate(`settle(200)`);
  same(
    (await record(0)).sent.filter((m) => m.type === 'resize').length,
    1,
    'a transform on an ancestor sends no resize',
  );
  await evaluate(`document.body.style.transform = ''`);

  // A second view has its own engine.
  await evaluate(
    `(() => { const b = document.createElement('${lynxViewTag}'); b.id = 'b'; b.url = '/card-b.web.bundle'; document.body.append(b); window.b = b })()`,
  );
  await waitFor(`loads.length === 2`, 'the second view load');
  await evaluate(`settle(50)`);
  same(
    [
      await evaluate(`records.length`),
      (await record(1)).flushes.length,
      await evaluate(`loads[1].id`),
    ],
    [2, 1, 'b'],
    'the second view has its own engine and first screen',
  );
  await compareTree('b', 1, 'second view');
  same(
    await evaluate(`engineFonts`),
    ['Roboto', 'Ahem'],
    'the bytes of the fonts are sent once for both views',
  );

  // A view with height="auto" takes the page root's height and settles.
  await evaluate(
    `(() => { const c = document.createElement('${lynxViewTag}'); c.id = 'c'; c.setAttribute('height', 'auto'); c.url = '/card-c.web.bundle'; document.body.append(c); window.c = c })()`,
  );
  await waitFor(`loads.length === 3`, 'the auto-height view load');
  await evaluate(`settle(300)`);
  const autoView = async (): Promise<
    {
      host: number;
      root: number;
      contain: string;
      flushes: number;
      resizes: unknown[];
    }
  > =>
    evaluate(`(() => {
      const record = records[2]
      return {
        host: c.getBoundingClientRect().height,
        root: record.engine.nodes[record.engine.root].layout.h,
        contain: getComputedStyle(c).contain,
        flushes: record.flushes.length,
        resizes: record.sent.filter((m) => m.type === 'resize').map((m) => m.viewport),
      }
    })()`);
  let auto = await autoView();
  same(
    (await record(2)).sent.find((m) => m.type === 'start')?.['viewport'],
    {
      width: 300,
      height: 800,
      snapRatio: 1,
      autoWidth: false,
      autoHeight: true,
    },
    'an auto-height view sends its width and the browser viewport height',
  );
  check(
    auto.root > 100 && Math.abs(auto.host - auto.root) <= 1 / 64
      && auto.contain === 'content',
    `the auto-height host takes the page root's height: ${
      JSON.stringify(auto)
    }`,
  );
  same(
    [auto.flushes, auto.resizes],
    [1, []],
    'the auto-height view settles after its first flush',
  );
  await compareTree('c', 2, 'auto-height view');
  // The emulated scale factor changes `devicePixelRatio`, not what the browser snaps borders to.
  await session.send('Emulation.setDeviceMetricsOverride', {
    width: 800,
    height: 150,
    deviceScaleFactor: 2.75,
    mobile: false,
  });
  await waitFor(
    `records[2].sent.some((m) => m.type === 'resize')`,
    'the resize after the browser viewport shrinks',
  );
  await evaluate(`settle(200)`);
  auto = await autoView();
  check(
    auto.root > 150 && Math.abs(auto.host - auto.root) <= 1 / 64
      && JSON.stringify(auto.resizes)
        === JSON.stringify([{
          width: 300,
          height: 150,
          snapRatio: 1,
          autoWidth: false,
          autoHeight: true,
        }]),
    `a page taller than the browser viewport is not clipped: ${
      JSON.stringify(auto)
    }`,
  );
  same(
    await evaluate(`devicePixelRatio`),
    2.75,
    'the emulated ratio is not the one sent',
  );
  await session.send('Emulation.setDeviceMetricsOverride', {
    width: 800,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await waitFor(
    `records[2].sent.filter((m) => m.type === 'resize').length === 2`,
    'the resize after the browser viewport grows back',
  );
  const flushesOfC = (await autoView()).flushes;
  await evaluate(`c.removeAttribute('height')`);
  await waitFor(
    `records[2].flushes.length > ${String(flushesOfC)}`,
    'the flush after height="auto" is removed',
  );
  await evaluate(`settle(100)`);
  auto = await autoView();
  same([auto.host, auto.root, auto.resizes.at(-1)], [0, 0, {
    width: 300,
    height: 0,
    snapRatio: 1,
    autoWidth: false,
    autoHeight: false,
  }], 'without height="auto" the host has no height and the page follows it');
  await evaluate(`c.setAttribute('height', 'auto')`);
  await waitFor(
    `records[2].flushes.length > ${String(auto.flushes)}`,
    'the flush after height="auto" is added again',
  );
  await evaluate(`settle(200)`);
  const again = await autoView();
  check(
    again.root > 100 && Math.abs(again.host - again.root) <= 1 / 64
      && again.flushes === auto.flushes + 1,
    `height="auto" added again lays the page out to its content once: ${
      JSON.stringify(again)
    }`,
  );
  await evaluate(`c.remove()`);
  await engineFreed(2);

  // Removing a view frees its engine and empties its shadow root.
  const flushesOfA = (await record(0)).flushes.length;
  await evaluate(`a.remove()`);
  await engineFreed(0);
  await evaluate(`settle(200)`);
  a = await record(0);
  same(
    [a.sent.at(-1)?.type, a.flushes.length],
    ['close', flushesOfA],
    'close is the last message and no flush follows',
  );
  same(
    await evaluate(
      `[a.shadowRoot.childNodes.length, a.shadowRoot.adoptedStyleSheets.length]`,
    ),
    [0, 0],
    'the removed view has an empty shadow root',
  );

  // A flush the applier rejects is reported with web-core's error detail and ends the card.
  same(await evaluate(`errorEvents`), [], 'no error event so far');
  await evaluate(
    `engines[1].deliver({ type: 'flush', buffer: new ArrayBuffer(8) })`,
  );
  same(
    await evaluate(`errorEvents`),
    [{
      host: 'b',
      fromShadowRoot: true,
      offset: { line: 2, col: 0 },
      isError: true,
      message: 'the buffer is shorter than the header',
      release: '',
      fileName: '',
      bubbles: true,
      composed: true,
      cancelable: true,
    }],
    'a bad flush becomes one error event on the shadow root with web-core detail',
  );
  const bButton = await rectOf('b', 1, 'button');
  const sentBeforeError = (await record(1)).sent.length;
  await click(bButton.left + 10, bButton.top + 10);
  await evaluate(`settle(200)`);
  same(
    (await record(1)).sent.length,
    sentBeforeError,
    'after an error the view reports no more input',
  );
  await evaluate(`b.remove()`);
  await engineFreed(1);
  same(
    (await record(0)).errors.concat((await record(1)).errors),
    [],
    'no engine sent an error message',
  );
  await checkLooseTexts();
  await checkModuleFailure();
}

await runCheckPage({
  name: 'runtime check',
  needs: [
    'client/index.js',
    'engine-worker/index.js',
    'engine/web_core_wasm.js',
    'engine/web_core_wasm_bg.wasm',
    'ops.js',
    'runtime/fonts.js',
  ],
  html: page,
  metrics: { width: 800, height: 800 },
  prepare: tapEngineWorkers,
  serveDist(url, headers) {
    if (
      !url.pathname.endsWith('.wasm')
      || headers.referer?.endsWith(`?${FAILS}`) !== true
    ) return undefined;
    moduleRequests += 1;
    if (moduleRequests > 1) return undefined;
    return new Promise((resolve) => {
      failModule = () => {
        resolve({ text: '', type: 'text/plain' });
      };
    });
  },
  serve(url) {
    if (url.pathname === '/module-failure') {
      return { text: failurePage, type: 'text/html; charset=utf-8' };
    }
    if (
      url.pathname.startsWith('/fonts/')
      && fonts[url.pathname.slice('/fonts/'.length)] !== undefined
    ) {
      return {
        file: path.join(fontDirectory, url.pathname.slice('/fonts/'.length)),
      };
    }
    if (url.pathname === '/loose-texts.web.bundle') {
      return { text: looseTextCard(), type: 'application/octet-stream' };
    }
    if (/^\/card-[a-z]+\.web\.bundle$/.test(url.pathname)) {
      return { file: cardBundle };
    }
    return undefined;
  },
  run,
});
