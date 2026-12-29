// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `tap` and `longpress` of a card in headless Chrome, under real mouse and touch
// input sent over the DevTools protocol: when each is dispatched, which `tap` a
// handled `longpress` takes the place of, and the whole event object. The unit
// tests (`tests/runtime/long-press.test.ts`) have the time and the distance to
// the millisecond and the pixel; what is held here is held well past them.
//
// The card keeps every event its listeners hear in `heard` of its realm. The
// page is scrolled and the view does not stand at its origin, so a coordinate
// from the wrong corner fails.
//
// Run after `pnpm turbo build --filter @lynx-js/web-core-wasm`:
//   node scripts/gesture-check.ts [--chrome <path>]

import { encodeLynxXML } from '@lynx-js/web-core/encode';

import {
  check,
  evaluate,
  lynxViewTag,
  mouse,
  type Point,
  runCheckPage,
  same,
  session,
  touch,
  waitFor,
} from './chrome-check.ts';
import { ENGINE_TAP, inEngine, tapEngineWorkers } from './engine-tap.ts';

/** Longer than the time of a long press, and shorter. */
const LONG_MS = 600;
const SHORT_MS = 200;
/** Every event a release makes has been handled by then. */
const SETTLE_MS = 200;
/** `longPressDuration` of the second card. */
const OWN_MS = 1200;

const card = (config: string): Uint8Array => {
  const encoded = encodeLynxXML(
    `<lynx engine-version="4.2"${config}><script thread="main">
globalThis.heard = []
const plain = ({ id, dataset }) => ({ id, dataset })
const listen = (element, name, form = 'bindEvent') => __AddEvent(element, form, name, { type: 'worklet', value: {} })
globalThis.runWorklet = (value, [event]) => {
  const { target, currentTarget, stopPropagation, stopImmediatePropagation, ...rest } = event
  heard.push({ ...rest, target: plain(target), currentTarget: plain(currentTarget) })
}
globalThis.elements = {}
globalThis.renderPage = () => {
  const page = __CreatePage('0', 0)
  const add = (parent, element, id, style) => {
    __SetID(element, id)
    __SetInlineStyles(element, style)
    __AppendElement(parent, element)
    return elements[id] = element
  }
  const box = 'width: 200px; height: 40px'
  const both = add(page, __CreateView(0), 'both', box)
  listen(both, 'longpress')
  listen(both, 'tap')
  const outer = add(page, __CreateView(0), 'outer', box)
  listen(outer, 'longpress', 'capture-bind')
  listen(add(outer, __CreateView(0), 'inner', box), 'tap')
  listen(add(page, __CreateView(0), 'plain', box), 'tap')
  listen(add(page, __CreateView(0), 'gone', box), 'longpress')
  const scroller = add(page, __CreateScrollView(0), 'scroller', 'width: 200px; height: 100px')
  __SetAttribute(scroller, 'scroll-orientation', 'vertical')
  const tall = add(scroller, __CreateView(0), 'tall', 'width: 200px; height: 600px')
  listen(tall, 'longpress')
  listen(tall, 'tap')
  __FlushElementTree()
}
</script></lynx>`,
  );
  if (!encoded.success) throw new Error(encoded.message);
  return encoded.buffer;
};

const cards = new Map([
  ['/card.web.bundle', card('')],
  [
    '/slow.web.bundle',
    card(` config='{"longPressDuration":${String(OWN_MS)}}'`),
  ],
]);

const html =
  `<!doctype html><html><head><meta charset="utf-8"><style>body { margin: 0; height: 3000px }</style></head><body><script type="module">
${ENGINE_TAP}
window.errors = []
document.addEventListener('error', (event) => { if (event.detail !== undefined) errors.push(String(event.detail.error?.message)) }, true)
await import('/dist/client/index.js')
window.openCard = (url) => {
  document.getElementById('view')?.remove()
  const view = document.createElement('${lynxViewTag}')
  view.id = 'view'
  view.style.cssText = 'position: absolute; left: 50px; top: 160px; width: 300px; height: 300px'
  view.url = url
  document.body.append(view)
}
window.target = (id) => document.getElementById('view')?.shadowRoot?.getElementById(id) ?? null
window.scrollTo(0, 100)
window.dom = []
for (const name of ['click', 'pointercancel', 'contextmenu']) window.addEventListener(name, () => dom.push(name), true)
window.ready = true
</script></body></html>`;

const VIEW = { left: 50, top: 60 };
const SCROLLED = 100;

interface Heard {
  type: string;
  timestamp: number;
  currentTarget: { id: string };
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const at = (id: string): Promise<Point> =>
  evaluate<Point>(`(() => {
    const { left, top } = target('${id}').getBoundingClientRect()
    return { x: left + 30, y: top + 20 }
  })()`);

const heard = (): Promise<Heard[]> => inEngine<Heard[]>('heard');

const names = async (): Promise<string[]> =>
  (await heard()).map(({ type, currentTarget }) =>
    `${type} ${currentTarget.id}`
  );

/** Forgets what was heard, runs `step`, and says what is heard once it is over. */
async function during(step: () => Promise<void>): Promise<string[]> {
  await inEngine('void (heard.length = 0)');
  await evaluate('void (dom.length = 0)');
  await step();
  await sleep(SETTLE_MS);
  return names();
}

async function open(url: string): Promise<void> {
  await evaluate(`openCard('${url}')`);
  await waitFor(
    `target('tall')?.getBoundingClientRect().height === 600`,
    `${url} is drawn`,
  );
}

/** The whole object of the last event heard, a `type` on `id` at `point`. */
async function checkObject(
  type: string,
  id: string,
  point: Point,
): Promise<void> {
  const event = (await heard()).at(-1);
  check(
    typeof event?.timestamp === 'number' && event.timestamp > 0,
    `the timestamp of a ${type}: ${String(event?.timestamp)}`,
  );
  const x = point.x - VIEW.left;
  const y = point.y - VIEW.top;
  const element = { id, dataset: {} };
  const touches = [{
    identifier: 0,
    x,
    y,
    pageX: x,
    pageY: y,
    clientX: x,
    clientY: y,
  }];
  const expected: Record<string, unknown> = {
    type,
    detail: { x, y },
    params: {},
    touches,
    changedTouches: touches,
    clientX: point.x,
    clientY: point.y,
    pageX: point.x,
    pageY: point.y + SCROLLED,
    target: element,
    currentTarget: element,
  };
  const sorted = (value: object): unknown =>
    Object.entries(value).filter(([key]) =>
      key !== 'timestamp' && key !== 'eventPhase'
    ).toSorted(([a], [b]) => a < b ? -1 : 1);
  same(
    sorted(event ?? {}),
    sorted(expected),
    `the object of a ${type} on ${id}`,
  );
}

async function press(point: Point, ms: number, to = point): Promise<void> {
  await mouse('mouseMoved', point);
  await mouse('mousePressed', point);
  if (to !== point) await mouse('mouseMoved', to, true);
  await sleep(ms);
  await mouse('mouseReleased', to);
}

async function withMouse(): Promise<void> {
  const [both, inner, plain] = [
    await at('both'),
    await at('inner'),
    await at('plain'),
  ];
  same(
    await during(async () => {
      await mouse('mouseMoved', both);
      await mouse('mousePressed', both);
      await sleep(LONG_MS);
      same(
        await names(),
        ['longpress both'],
        'a mouse held down makes a longpress before its release',
      );
      await checkObject('longpress', 'both', both);
      await mouse('mouseReleased', both);
    }),
    ['longpress both'],
    'a handled longpress is one event and takes the place of the tap',
  );
  same(
    await evaluate('dom'),
    ['click'],
    'though the browser has made the click',
  );

  same(
    await during(() => press(both, SHORT_MS)),
    ['tap both'],
    'a release before the time makes a tap alone',
  );
  await checkObject('tap', 'both', both);

  same(
    await during(() => press(inner, LONG_MS)),
    ['longpress outer'],
    'a longpress an ancestor hears takes the place of the tap',
  );
  same(
    await during(() => press(plain, LONG_MS)),
    ['tap plain'],
    'a longpress nobody on the path hears leaves the tap',
  );

  same(
    await during(() => press(both, LONG_MS, { x: both.x + 6, y: both.y })),
    ['longpress both'],
    'a move of 6 px is none',
  );
  await checkObject('longpress', 'both', both);
  const moved = { x: both.x + 12, y: both.y };
  same(
    await during(() => press(both, LONG_MS, moved)),
    ['tap both'],
    'a move of 12 px ends the long press and is still a click',
  );
  await checkObject('tap', 'both', moved);

  same(
    await during(async () => {
      await press(both, LONG_MS);
      await evaluate(`target('both').click()`);
    }),
    ['longpress both', 'tap both'],
    '`HTMLElement.click()` makes a tap, also after a long press',
  );
  const outside = { x: 500, y: 500 };
  same(
    await during(async () => {
      await mouse('mouseMoved', both);
      await mouse('mousePressed', both);
      await mouse('mouseMoved', outside, true);
      await sleep(LONG_MS);
      await mouse('mouseReleased', outside);
    }),
    [],
    'a press that leaves the view at once makes neither',
  );

  const gone = await at('gone');
  const remove = '__RemoveElement(__GetPageElement(), elements.gone)';
  same(
    await during(async () => {
      await press(gone, LONG_MS);
      await mouse('mousePressed', gone);
      await inEngine(`(${remove}, __FlushElementTree(), void 0)`);
      await sleep(LONG_MS);
      await mouse('mouseReleased', gone);
    }),
    ['longpress gone'],
    'an element taken out of the page during the press hears none',
  );
}

async function withTouch(): Promise<void> {
  await session.send('Emulation.setTouchEmulationEnabled', {
    enabled: true,
    maxTouchPoints: 2,
  });
  const [both, inner, tall] = [
    await at('both'),
    await at('inner'),
    await at('tall'),
  ];
  same(
    await during(async () => {
      await touch('touchStart', [both]);
      await sleep(LONG_MS);
      same(
        await names(),
        ['longpress both'],
        'a finger held down makes a longpress before it lifts',
      );
      await checkObject('longpress', 'both', both);
      await touch('touchEnd', []);
    }),
    ['longpress both'],
    'and no tap',
  );
  console.log(
    `a finger held down, in the browser: ${
      JSON.stringify(await evaluate('dom'))
    }`,
  );
  same(
    await during(async () => {
      await touch('touchStart', [both]);
      await touch('touchEnd', []);
    }),
    ['tap both'],
    'a finger that lifts makes a tap',
  );
  await checkObject('tap', 'both', both);
  same(
    await during(async () => {
      await touch('touchStart', [both]);
      await touch('touchStart', [both, inner]);
      await sleep(LONG_MS);
      await touch('touchEnd', []);
    }),
    [],
    'a second finger ends the long press',
  );
  same(
    await during(async () => {
      await touch('touchStart', [tall]);
      for (let step = 1; step <= 6; step++) {
        await touch('touchMove', [{ x: tall.x, y: tall.y - step * 10 }]);
      }
      await sleep(LONG_MS);
      await touch('touchEnd', []);
    }),
    [],
    'a finger that scrolls makes neither',
  );
  same(
    [
      await evaluate(
        `target('tall').parentElement.closest('[l-scrolls]').scrollTop`,
      ),
      (await evaluate<string[]>('dom')).includes('pointercancel'),
    ],
    [52, false],
    'the engine scrolled with it, less the slop, and the browser did not',
  );
  await session.send('Emulation.setTouchEmulationEnabled', { enabled: false });
}

/** The card's own time. */
async function withConfiguration(): Promise<void> {
  await open('/slow.web.bundle');
  const both = await at('both');
  same(
    await during(() => press(both, LONG_MS)),
    ['tap both'],
    '`longPressDuration` of the bundle replaces the 500 ms',
  );
  same(
    await during(() => press(both, OWN_MS + 100)),
    ['longpress both'],
    'and is reached',
  );
}

async function run(): Promise<void> {
  await open('/card.web.bundle');
  await withMouse();
  await withTouch();
  await withConfiguration();
  same(await evaluate('errors'), [], 'no error event of the view');
}

await runCheckPage({
  name: 'gesture check',
  needs: ['client/index.js', 'engine-worker/index.js'],
  html,
  serve: ({ pathname }) => {
    const text = cards.get(pathname);
    return text && { text, type: 'application/octet-stream' };
  },
  metrics: { width: 800, height: 600 },
  prepare: tapEngineWorkers,
  run,
});
