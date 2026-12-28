// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `lynx.createIntersectionObserver` of a card, in a real Chrome: the shared
// `web-core-wasm:intersection-observer` over the browser's observers
// (`ts/runtime/intersection-observers.ts`), asked for by the background script
// and answered there.
//
//   pnpm turbo build --filter @lynx-js/web-core-wasm
//   node scripts/intersection-check.ts [--chrome <path>]
//
// The view stands at (30, 40) in the page, so a rectangle that is not in the
// view's coordinates is seen. The first two cases are the two tests of
// `web-core-e2e`'s `web-core.test.ts` over the same API; that file runs over
// JSON templates, which this runtime does not read.

import { encodeLynxXML } from '@lynx-js/web-core/encode';

import type { DevToolsEvent } from './chrome.ts';
import {
  check,
  evaluate,
  lynxViewTag,
  runCheckPage,
  same,
  session,
  waitFor,
} from './chrome-check.ts';
import { ENGINE_TAP, inEngine } from './engine-tap.ts';

const MAIN = `
globalThis.els = {}
globalThis.add = (parent, id, style, tag = 'view') => {
  const element = tag === 'scroll-view' ? __CreateScrollView(0) : __CreateView(0)
  __SetID(element, id)
  __SetInlineStyles(element, style)
  __AppendElement(parent, element)
  return els[id] = element
}
globalThis.renderPage = () => {
  const page = globalThis.els.page = __CreatePage('0', 0)
  add(page, 'target', 'width: 100px; height: 80px')
  const root = add(page, 'root', 'position: relative; width: 100px; height: 100px; overflow: hidden')
  add(root, 'half', 'position: absolute; left: 50px; width: 100px; height: 100px')
  const scroller = add(page, 'scroller', 'width: 200px; height: 60px', 'scroll-view')
  __SetAttribute(scroller, 'scroll-y', true)
  add(scroller, 'space', 'width: 200px; height: 100px')
  add(scroller, 'far', 'width: 200px; height: 40px')
  add(scroller, 'end', 'width: 200px; height: 200px')
  add(page, 'below', 'position: absolute; top: 330px; left: 0px; width: 50px; height: 50px')
  add(page, 'hidden', 'display: none; position: absolute; left: 150px; top: 10px; width: 40px; height: 20px')
  __FlushElementTree()
}
`;
const BACKGROUND = `
globalThis.seen = {}
globalThis.live = {}
globalThis.watch = (name, selector, options, root = (observer) => observer.relativeToViewport()) => {
  seen[name] = []
  const observer = live[name] = lynx.createIntersectionObserver({ componentId: '' }, { initialRatio: -1, ...options })
  root(observer)
  observer.observe(selector, (entry) => { seen[name].push(entry) })
}
`;
const card = encodeLynxXML(
  `<lynx engine-version="4.2"><script thread="main">${MAIN}</script><script thread="background">${BACKGROUND}</script></lynx>`,
);
if (!card.success) throw new Error(card.message);
const { buffer } = card;

const html =
  `<!doctype html><html><head><meta charset="utf-8"><style>body { margin: 0 }</style></head><body><script type="module">
${ENGINE_TAP}
window.errors = []
document.addEventListener('error', (event) => { if (event.detail !== undefined) errors.push(String(event.detail.error?.message)) }, true)
await import('/dist/client/index.js')
window.openCard = (id) => new Promise((resolve) => {
  const view = document.createElement('${lynxViewTag}')
  view.id = id
  view.style.cssText = 'display: flex; position: absolute; left: 30px; top: 40px; width: 300px; height: 300px'
  view.url = '/card.web.bundle'
  view.addEventListener('load', () => resolve(), { once: true })
  document.body.append(view)
})
window.ready = true
</script></body></html>`;

const workers: string[] = [];
function watchWorkers(event: DevToolsEvent): void {
  if (event.method !== 'Target.attachedToTarget') return;
  const { type, url } = event.params['targetInfo'] as {
    type: string;
    url: string;
  };
  if (type === 'worker' && url.includes('/background/')) {
    workers.push(event.params['sessionId'] as string);
  }
}

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
interface Entry {
  isIntersecting: boolean;
  intersectionRatio: number;
  relativeRect: Rect;
  boundingClientRect: Rect;
  intersectionRect: Rect;
  observerId: string;
  time: number;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));
const inBackground = <T>(expression: string): Promise<T> =>
  evaluate<T>(expression, workers.at(-1));
const sides = (
  { left, top, right, bottom }: Rect,
): number[] => [left, top, right, bottom];
const watch = (
  name: string,
  selector: string,
  options = '{}',
  root = '',
): Promise<void> =>
  inBackground(
    `watch(${JSON.stringify(name)}, ${JSON.stringify(selector)}, ${options}${
      root === '' ? '' : `, ${root}`
    })`,
  );

/** The entries of observer `name` once there are `count` and no more come. */
async function seen(name: string, count: number): Promise<Entry[]> {
  const read = (): Promise<Entry[]> =>
    inBackground(`seen[${JSON.stringify(name)}]`);
  for (
    const deadline = Date.now() + 5000;
    (await read()).length < count && Date.now() < deadline;
  ) await sleep(20);
  await sleep(100);
  const entries = await read();
  check(
    entries.length === count,
    `${name}: ${String(entries.length)} entries, not ${String(count)}: ${
      JSON.stringify(entries)
    }`,
  );
  return entries;
}
const brief = (entries: Entry[]): [boolean, number][] =>
  entries.map((
    entry,
  ) => [entry.isIntersecting, Math.round(entry.intersectionRatio * 100) / 100]);
const style = (id: string, text: string): Promise<void> =>
  inEngine(
    `(__SetInlineStyles(els.${id}, ${
      JSON.stringify(text)
    }), __FlushElementTree(), void 0)`,
  );

async function run(): Promise<void> {
  await evaluate(`openCard('view')`);
  if (
    !(await waitFor(
      `engineOf('view').view.shadowRoot.querySelector('[part="page"]') !== null`,
      'the card is drawn',
    ))
  ) return;
  for (
    const deadline = Date.now() + 5000;
    workers.length === 0 && Date.now() < deadline;
  ) await sleep(20);
  for (
    const deadline = Date.now() + 5000;
    (await inBackground<string>('typeof watch')) !== 'function'
    && Date.now() < deadline;
  ) await sleep(20);

  await watch('visible', '#target', '{ thresholds: [0] }');
  const [visible] = await seen('visible', 1);
  same(
    [
      visible?.isIntersecting,
      visible?.intersectionRatio,
      visible?.observerId,
      visible?.time,
    ],
    [true, 1, 'target', 0],
    'a visible target',
  );
  same(
    visible && sides(visible.boundingClientRect),
    [0, 0, 100, 80],
    'its rectangle is in the view\'s coordinates',
  );
  same(
    visible?.intersectionRect,
    visible?.boundingClientRect,
    'and is the whole intersection',
  );
  same(
    visible && sides(visible.relativeRect),
    [0, 0, 300, 300],
    'the implicit root is the view\'s box',
  );

  await watch(
    'half',
    '#half',
    '{ thresholds: [0.5] }',
    `(observer) => observer.relativeTo('#root')`,
  );
  const [half] = await seen('half', 1);
  same(half && [half.intersectionRatio, sides(half.relativeRect)], [0.5, [
    0,
    80,
    100,
    180,
  ]], 'half of a target in a root element');
  await style(
    'half',
    'position: absolute; left: 40px; width: 100px; height: 100px',
  );
  same(
    brief(await seen('half', 2)),
    [[true, 0.5], [true, 0.6]],
    'an exact threshold is left upward',
  );

  await watch('scrolled', '#far', '{ thresholds: [0, 0.5] }');
  same(
    brief(await seen('scrolled', 1)),
    [[false, 0]],
    'a target its scroll-view clips',
  );
  await evaluate(
    `(() => { const view = document.getElementById('view'); [...view.shadowRoot.querySelectorAll('*')].find((element) => element.scrollHeight === 340 && element.clientHeight === 60).scrollTop = 70 })()`,
  );
  same(
    brief(await seen('scrolled', 2)).at(-1),
    [true, 0.75],
    'the browser scrolls it in, across both thresholds',
  );

  await watch('plain', '#below');
  await watch(
    'margin',
    '#below',
    '{}',
    `(observer) => observer.relativeToViewport({ bottom: 100 })`,
  );
  await watch(
    'percent',
    '#below',
    '{}',
    `(observer) => observer.relativeToViewport({ bottom: '20%' })`,
  );
  same(brief(await seen('plain', 1)), [[false, 0]], 'a target below the view');
  const [margin] = await seen('margin', 1);
  same(margin && [margin.isIntersecting, sides(margin.relativeRect)], [true, [
    0,
    0,
    300,
    400,
  ]], 'a margin of 100px reaches it');
  const [percent] = await seen('percent', 1);
  same(percent && [percent.isIntersecting, sides(percent.relativeRect)], [
    true,
    [0, 0, 300, 360],
  ], 'and one of 20%');

  await watch('hidden', '#hidden');
  const [hidden] = await seen('hidden', 1);
  same(
    hidden
      && [
        hidden.isIntersecting,
        hidden.intersectionRatio,
        sides(hidden.boundingClientRect),
        sides(hidden.intersectionRect),
      ],
    [false, 0, [0, 0, 0, 0], [0, 0, 0, 0]],
    'a target without an element',
  );
  await style(
    'hidden',
    'position: absolute; left: 150px; top: 10px; width: 40px; height: 20px',
  );
  const shown = (await seen('hidden', 2)).at(-1);
  same(shown && [shown.isIntersecting, sides(shown.boundingClientRect)], [
    true,
    [150, 10, 190, 30],
  ], 'is observed when its element is created');
  await style('hidden', 'display: none');
  same(
    brief(await seen('hidden', 3)),
    [[false, 0], [true, 1], [false, 0]],
    'and is out again when the element is destroyed',
  );
  await style(
    'hidden',
    'position: absolute; left: 150px; top: 10px; width: 40px; height: 20px',
  );
  same(
    brief(await seen('hidden', 4)).at(-1),
    [true, 1],
    'and in when it has another',
  );

  await watch('unflushed', '#unflushed');
  same(
    await seen('unflushed', 0),
    [],
    'a selector without a node observes nothing',
  );
  await inEngine(
    `(add(els.page, 'late', 'position: absolute; left: 200px; top: 200px; width: 10px; height: 10px'), void 0)`,
  );
  await watch('late', '#late');
  same(
    brief(await seen('late', 1)),
    [[true, 1]],
    'a node no flush has drawn before is',
  );

  await style('root', 'display: none');
  same(
    brief(await seen('half', 3)).at(-1),
    [false, 0],
    'a root whose element is destroyed',
  );
  await style(
    'root',
    'position: relative; width: 100px; height: 100px; overflow: hidden',
  );
  same(brief(await seen('half', 4)).at(-1), [true, 0.6], 'and created again');

  await inBackground(`void live.scrolled.disconnect()`);
  await sleep(100);
  await evaluate(
    `(() => { const view = document.getElementById('view'); [...view.shadowRoot.querySelectorAll('*')].find((element) => element.scrollHeight === 340 && element.clientHeight === 60).scrollTop = 0 })()`,
  );
  await seen('scrolled', 2);

  same(await evaluate('errors'), [], 'no error is reported');

  await evaluate(
    `(window.last = engineOf('view'), window.ended = [last.sent.length, last.received.length], last.view.remove(), void 0)`,
  );
  await evaluate(`openCard('next')`);
  await sleep(300);
  same(
    await evaluate(
      `[last.sent.filter(({ type }) => type === 'intersections').length > 0, last.sent.slice(ended[0]).filter(({ type }) => type === 'intersections').length, [...new Set(last.received.slice(ended[1]).map(({ type }) => type))].sort(), errors]`,
    ),
    [
      true,
      0,
      ['disposed', 'dropIntersectionObserver'],
      [],
    ],
    'a view removed with observers live drops them and is sent no entry',
  );
}

await runCheckPage({
  name: 'intersection check',
  needs: ['client/index.js', 'engine-worker/index.js', 'background/index.js'],
  html,
  metrics: { width: 800, height: 600 },
  serve: (
    url,
  ) => (url.pathname === '/card.web.bundle'
    ? { text: buffer, type: 'application/octet-stream' }
    : undefined),
  prepare: async () => {
    session.listen(watchWorkers);
    await session.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    });
  },
  run,
});
