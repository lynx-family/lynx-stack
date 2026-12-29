// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Scrolling in headless Chrome: first the page's modules (`ts/scroll/`) over
// plain `div`s with this script as the scroll machine, then cards that are
// scrolled by the mouse, the wheel, the keys and touch, sent over the DevTools
// protocol. What has to be done before the listener of an event returns is asked
// with events the page dispatches itself, and read in the same task.
//
//   pnpm turbo build --filter @lynx-js/web-core-wasm
//   node scripts/scroll-check.ts [--chrome <path>]
//
// At one device pixel per CSS pixel Chrome keeps whole offsets, so a second
// Chrome runs at two for the offsets with fractions. What the
// check cannot show: the touch stream of a device, which of a real finger's
// pans the browser takes by `touch-action`, and any browser but Chrome.

import { encodeLynxXML } from '@lynx-js/web-core/encode';

import {
  check,
  evaluate,
  lynxViewTag,
  mouse,
  type Point,
  runCheckPage,
  same,
  type Served,
  session,
  swipe,
  touch,
  waitFor,
} from './chrome-check.ts';
import { ENGINE_TAP, inEngine, tapEngineWorkers } from './engine-tap.ts';

const card = (body: string): Uint8Array => {
  const encoded = encodeLynxXML(
    `<lynx engine-version="4.2"><script thread="main">
globalThis.heard = []
globalThis.runWorklet = (value, [event]) => { heard.push(event.type + ' ' + event.currentTarget.id) }
globalThis.elements = {}
const add = (parent, tag, id, style, attributes = {}) => {
  const element = __CreateElement(tag, 0)
  __SetID(element, id)
  __SetInlineStyles(element, style)
  for (const [name, value] of Object.entries(attributes)) __SetAttribute(element, name, value)
  for (const name of ['scroll', 'tap', 'longpress']) __AddEvent(element, 'bindEvent', name, { type: 'worklet', value: {} })
  __AppendElement(parent, element)
  return elements[id] = element
}
const column = (parent, id, style, rows = 40) => {
  const scroller = add(parent, 'scroll-view', id, style, { 'scroll-orientation': 'vertical' })
  for (let i = 0; i < rows; i += 1) add(scroller, 'view', id + i, 'width: 100%; height: 50px; background-color: ' + (i % 2 ? 'silver' : 'white'))
  return scroller
}
globalThis.renderPage = () => {
  const page = __CreatePage('0', 0)
  ${body}
  __FlushElementTree()
}
</script></lynx>`,
  );
  if (!encoded.success) throw new Error(encoded.message);
  return encoded.buffer;
};

const PORT = 'width: 300px; height: 300px';
const FILL = 'width: 100%; height: 100%';
const cards = new Map([
  ['/column.web.bundle', card(`column(page, 'column', '${PORT}')`)],
  [
    '/pager.web.bundle',
    card(`const pager = add(page, 'x-viewpager-ng', 'pager', '${PORT}')
  for (const at of [0, 1, 2]) {
    const item = add(pager, 'x-viewpager-item-ng', 'page' + at, '${FILL}')
    if (at !== 2) column(item, 'inner' + at, '${FILL}', at === 0 ? 40 : 2)
  }`),
  ],
  [
    '/alone.web.bundle',
    card(`const pager = add(page, 'x-viewpager-ng', 'pager', '${PORT}')
  for (const at of [0, 1, 2]) add(pager, 'x-viewpager-item-ng', 'page' + at, '${FILL}')`),
  ],
  [
    '/across.web.bundle',
    card(`column(page, 'outer', '${PORT}')
  const inner = add(elements.outer0, 'scroll-view', 'inner', 'width: 100%; height: 50px', { 'scroll-orientation': 'horizontal' })
  for (const at of [0, 1, 2]) add(inner, 'view', 'cell' + at, 'width: 200px; height: 50px')`),
  ],
  [
    '/fold.web.bundle',
    card(`const fold = add(page, 'x-foldview-ng', 'fold', '${PORT}')
  add(fold, 'x-foldview-header-ng', 'header', 'width: 100%; height: 200px')
  add(fold, 'x-foldview-toolbar-ng', 'toolbar', 'width: 100%; height: 50px')
  column(add(fold, 'x-foldview-slot-ng', 'slot', '${FILL}'), 'inner', '${FILL}')`),
  ],
  [
    '/controls.web.bundle',
    card(`column(page, 'outer', '${PORT}')
  add(elements.outer0, 'x-input', 'input', 'width: 100%; height: 50px')
  add(elements.outer1, 'x-textarea', 'area', 'width: 100%; height: 50px')`),
  ],
  [
    '/frames.web.bundle',
    card(`column(page, 'outer', '${PORT}')
  add(elements.outer0, 'frame', 'scrolls', 'width: 100%; height: 50px', { src: '/small.web.bundle' })
  add(elements.outer1, 'frame', 'still', 'width: 100%; height: 50px', { src: '/still.web.bundle' })`),
  ],
  [
    '/small.web.bundle',
    card(`column(page, 'column', 'width: 300px; height: 50px', 3)`),
  ],
  [
    '/still.web.bundle',
    card(`add(page, 'view', 'box', 'width: 300px; height: 50px')`),
  ],
  // The boxes a press may be the browser's own on, and texts, in a long column.
  [
    '/presses.web.bundle',
    card(`column(page, 'column', '${PORT}', 400)
  const into = (at, tag, id) => add(elements['column' + at], tag, id, 'width: 100%; height: 50px')
  into(0, 'x-input', 'input')
  into(1, 'x-textarea', 'area')
  into(2, 'video', 'video')
  into(3, 'x-webview', 'web')
  for (const id of ['text', 'unselectable']) {
    const text = into(id === 'text' ? 4 : 5, 'text', id)
    __AppendElement(text, __CreateRawText('some words to press on'))
  }
  __AddInlineStyle(elements.text, 'user-select', 'text')`),
  ],
  [
    '/swiper.web.bundle',
    card(
      `const swiper = add(page, 'x-swiper', 'swiper', '${PORT}', { circular: true })
  for (const at of [0, 1, 2]) add(swiper, 'x-swiper-item', 'item' + at, '${FILL}')`,
    ),
  ],
]);

const page = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>
body { margin: 0; height: 3000px } * { box-sizing: border-box }
#root div { position: absolute; overflow-anchor: none }
</style></head><body><div id="root"></div>
<script type="module">
${ENGINE_TAP}
window.errors = []
document.addEventListener('error', (event) => { if (event.detail !== undefined) errors.push(String(event.detail.error?.message)) }, true)
import { Scrollers } from '/dist/scroll/scrollers.js'
import * as sticky from '/dist/scroll/sticky.js'
Object.assign(window, { sticky })
const box = window.box = (parent, left, top, width, height, css = '', text = '') => {
  const e = document.createElement('div')
  e.style.cssText = 'left:' + left + 'px;top:' + top + 'px;width:' + width + 'px;height:' + height + 'px;' + css
  e.textContent = text
  parent.append(e)
  return e
}
// Every module case starts on an empty page.
window.start = (css, count, horizontal, width = 400, height = 500, length = 100) => {
  window.scrollers?.dispose()
  const root = document.getElementById('root')
  root.replaceChildren()
  window.reports = []
  window.scrollers = new Scrollers(document.body, (id, { left, top }, atRest) => { reports.push({ left, top, atRest }) })
  window.s = box(root, 0, 0, width, height, css)
  window.cells = Array.from({ length: count }, (_, i) => horizontal
    ? box(s, i * length, 0, length, height, '', String(i))
    : box(s, 0, i * length, width, length, '', String(i)))
  scrollers.track(1, s, horizontal ? 'x' : 'y')
}
window.write = (left, top, moving = false) => { scrollers.write(1, { left, top }, moving) }
// The period of the row that is laid out, and whatever a flush moved in it.
window.wrap = (period) => {
  scrollers.wrap(1, period, 0)
  scrollers.afterFlush([], () => ({ left: 0, top: 0 }))
}

await import('/dist/client/index.js')
window.openCard = (url) => {
  window.scrollers?.dispose()
  document.getElementById('root').replaceChildren()
  document.getElementById('view')?.remove()
  const view = document.createElement('${lynxViewTag}')
  view.id = 'view'
  view.style.cssText = 'position: absolute; left: 50px; top: 50px; width: 300px; height: 300px'
  view.url = url
  document.body.append(view)
}
window.target = (id, root = document.getElementById('view')?.shadowRoot) => root?.getElementById(id) ?? null
window.scrollerOf = (id) => { const host = target(id); return host && [host, ...host.querySelectorAll('*')].find((e) => e.matches(':has(> [l-extent])')) }
window.at = (id) => { const e = scrollerOf(id); return [e.scrollLeft, e.scrollTop] }
// One pointer event the page makes itself, on \`element\`; what it does is done when this returns.
window.point = (element, type, pointerType, y, pointerId = 77) => element.dispatchEvent(new PointerEvent(type, {
  pointerId, pointerType, isPrimary: true, button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1,
  clientX: 200, clientY: y, bubbles: true, composed: true, cancelable: true,
}))
// How far a press on \`element\` that moves up by 60 px scrolls \`scroller\`, in one task.
window.pull = (element, pointerType, scroller) => {
  const before = scroller.scrollTop
  point(element, 'pointerdown', pointerType, 200)
  point(element, 'pointermove', pointerType, 140)
  const moved = scroller.scrollTop - before
  point(element, 'pointercancel', pointerType, 140)
  return Math.round(moved)
}
window.control = (id, tag) => [...target(id).querySelectorAll('*'), target(id)].find((e) => e.localName === tag)
window.wheels = []
window.addEventListener('wheel', (event) => wheels.push(event.defaultPrevented))
// What \`read\` gives, every frame until the next watch.
window.everyFrame = (read) => {
  const run = window.frames = []
  const frame = () => { if (window.frames !== run) return; run.push(read()); requestAnimationFrame(frame) }
  requestAnimationFrame(frame)
}
window.watch = (id) => { const e = scrollerOf(id); everyFrame(() => e.scrollLeft + e.scrollTop) }
window.ready = true
</script></body></html>`;

interface Report {
  left: number;
  top: number;
  atRest: boolean;
}

const MIDDLE: Point = { x: 200, y: 200 };

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));
const vertical = 'overflow-x:clip;overflow-y:scroll;';

/** Three frames: what an event moved has been written. */
const drawn = (): Promise<unknown> =>
  evaluate(
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve(0)))))`,
  );
const at = (id: string): Promise<[number, number]> =>
  evaluate<[number, number]>(`at(${JSON.stringify(id)})`);

/** The offset of a scroller once it is the same for 400 ms, longer than the end of a fling takes over a pixel. */
async function rest(id: string): Promise<[number, number]> {
  let before = await at(id);
  for (let still = 0; still < 8;) {
    await wait(50);
    const now = await at(id);
    still = String(now) === String(before) ? still + 1 : 0;
    before = now;
  }
  return before;
}

/** One turn of the wheel; whether something prevented its default. */
async function wheel(
  deltaX: number,
  deltaY: number,
  { x, y }: Point = MIDDLE,
): Promise<boolean | undefined> {
  await evaluate(`void (wheels.length = 0)`);
  await session.send('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x,
    y,
    deltaX,
    deltaY,
  });
  await drawn();
  return evaluate<boolean | undefined>(`wheels.at(-1)`);
}

/** A finger from one point to another, which rests before it lifts. */
const drag = (from: Point, x: number, y: number): Promise<number> =>
  swipe(from.x, from.y, x, y, 600, 'rest');

async function open(url: string, id: string): Promise<void> {
  await evaluate(`openCard('/${url}.web.bundle')`);
  await waitFor(`!!scrollerOf('${id}')`, `the card ${url}`);
  await drawn();
}

const heard = (): Promise<string[]> => inEngine<string[]>('heard');
const forget = (): Promise<unknown> => inEngine('void (heard.length = 0)');
const presses = async (): Promise<string[]> =>
  (await heard()).filter((name) => !name.startsWith('scroll'));

async function offsets(): Promise<void> {
  await evaluate(`start(${JSON.stringify(vertical)}, 60)`);
  await evaluate(`write(0, 700)`);
  same(await evaluate(`s.scrollTop`), 700, 'an offset is written in the flush');
  await drawn();
  same(await evaluate(`reports`), [], 'and is no move of the browser');
  await evaluate(
    `write(0, 700.3, true); window.up = s.scrollTop; write(0, 700.2, true); window.down = s.scrollTop; write(0, 700.4)`,
  );
  same(
    await evaluate(`[up, down, s.scrollTop]`),
    [701, 700, 700],
    'a browser of whole pixels gets the pixel ahead of the motion',
  );
  await evaluate(`s.scrollTop = 1234`);
  await waitFor(`reports.at(-1)?.atRest === true`, 'the report of a move');
  const reports = await evaluate<Report[]>(`reports`);
  same(
    [reports.at(-1)!.top, reports.filter(({ atRest }) => atRest).length],
    [1234, 1],
    'a move of the browser is reported, and once at rest',
  );
  await evaluate(`void (reports.length = 0)`);
  await evaluate(
    `scrollers.moving(s); s.parentElement.append(document.createElement('div')); s.parentElement.append(s); window.lost = s.scrollTop; scrollers.afterFlush([], () => ({ left: 0, top: 1234 }))`,
  );
  await drawn();
  same(
    await evaluate(`[lost, s.scrollTop, reports]`),
    [0, 1234, []],
    'a scroller put elsewhere stands where it stood, and says nothing',
  );
}

async function stickyBoxes(): Promise<void> {
  await evaluate(
    `start(${
      JSON.stringify(vertical)
    }, 20); window.head = box(s, 0, 100, 400, 50, 'z-index:1;'); window.foot = box(s, 10, 900, 300, 40)`,
  );
  const none = `{ top: null, right: null, bottom: null, left: null }`;
  await evaluate(
    `sticky.placeSticky(head, { box: { left: 0, top: 100, width: 400, height: 50 }, containing: { left: 0, top: 0, width: 400, height: 1000 }, insets: { ...${none}, top: 10 } });
    sticky.placeSticky(foot, { box: { left: 10, top: 900, width: 300, height: 40 }, containing: { left: 0, top: 300, width: 400, height: 1700 }, insets: { ...${none}, bottom: 0 } })`,
  );
  const tops = (which: string, offsets: number[]): Promise<number[]> =>
    evaluate(
      `${
        JSON.stringify(offsets)
      }.map((y) => { s.scrollTop = y; return ${which}.getBoundingClientRect().top })`,
    );
  same(await tops('head', [0, 50, 100, 500, 940, 1200]), [
    100,
    50,
    10,
    10,
    10,
    -200 - 50,
  ], 'a box with `top` sticks and leaves with its containing block');
  same(
    await tops('foot', [0, 200, 440, 480, 700]),
    [460, 460, 460, 420, 200],
    'a box with `bottom` sticks until its place shows',
  );
  same(await tops('foot', [0]), [460], 'at offset 0');
  same(
    await evaluate(
      `[foot.getBoundingClientRect().left, foot.offsetWidth, foot.offsetHeight]`,
    ),
    [10, 300, 40],
    'in its place across',
  );
  same(
    await evaluate(
      `(s.scrollTop = 300, [document.elementFromPoint(200, 30) === head, document.elementFromPoint(200, 200).textContent])`,
    ),
    [true, '5'],
    'the wrapper lets pointers through',
  );
  same(
    await evaluate(
      `[s.scrollHeight, sticky.stickyWrapperOf(head).parentElement === s]`,
    ),
    [2000, true],
    'and adds nothing to the range',
  );

  // Sideways, and from the right.
  await evaluate(
    `start('overflow-x:scroll;overflow-y:clip;', 20, true); window.side = box(s, 300, 0, 50, 100)`,
  );
  await evaluate(
    `sticky.placeSticky(side, { box: { left: 1000, top: 20, width: 50, height: 100 }, containing: { left: 0, top: 0, width: 2000, height: 500 }, insets: { ...${none}, right: 5 } })`,
  );
  same(
    await evaluate(
      `[0, 655, 800].map((x) => { s.scrollLeft = x; const r = side.getBoundingClientRect(); return [r.left, r.top] })`,
    ),
    [[345, 20], [345, 20], [200, 20]],
    'a box with `right`',
  );
  await evaluate(`sticky.releaseSticky(side)`);
  same(
    await evaluate(
      `[side.parentElement === s, side.style.position, side.style.marginRight]`,
    ),
    [true, '', ''],
    'a box sticky no longer',
  );
}

async function circular(): Promise<void> {
  await evaluate(
    `start('overflow-x:scroll;overflow-y:clip;', 4, true, 400, 200, 400); wrap(1600)`,
  );
  const shown = (left: number): Promise<unknown> =>
    evaluate(
      `(write(${
        String(left)
      }, 0, true), [s.scrollLeft, ...[0, 200, 399].map((x) => document.elementFromPoint(x, 100).textContent)])`,
    );
  same(await shown(0), [0, '0', '0', '0'], 'the first item');
  same(await shown(1300), [1300, '3', '3', '0'], 'the first after the last');
  same(await shown(1599.7), [1600, '0', '0', '0'], 'to the end of the period');
  same(await shown(0.2), [1, '0', '0', '1'], 'and on at its start');
  same(await shown(1599.7), [1599, '3', '0', '0'], 'and back over the seam');
  await evaluate(`wrap(0)`);
  same(
    await evaluate(
      `[s.scrollWidth, s.children.length, cells.every((c) => c.style.marginLeft === '')]`,
    ),
    [1600, 4, true],
    'circular no longer',
  );
}

async function wheels(): Promise<void> {
  await open('column', 'column');
  await forget();
  same(await wheel(0, 100), true, 'a wheel over a column is prevented');
  same(await rest('column'), [0, 100], 'and the engine scrolls by it');
  same(await evaluate(`scrollY`), 0, 'the page around does not');
  check((await heard()).includes('scroll column'), 'the card hears of it');
  same(await wheel(0, 9000), true, 'a wheel to the end');
  same(await wheel(0, 100), true, 'one at the end is prevented too');
  same(
    [await rest('column'), await evaluate(`scrollY`)],
    [[0, 1700], 0],
    'and moves nothing',
  );
  await evaluate(
    `void target('column').dispatchEvent(new WheelEvent('wheel', { deltaY: -2, deltaMode: 1, bubbles: true, composed: true, cancelable: true }))`,
  );
  await drawn();
  same(await rest('column'), [0, 1668], 'a wheel in lines');
  await session.send('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    ...MIDDLE,
    deltaX: 0,
    deltaY: -100,
    modifiers: 2,
  });
  await drawn();
  same(
    await evaluate(`wheels.at(-1)`),
    false,
    'the browser has one with control',
  );

  await open('alone', 'pager');
  same(
    await wheel(0, 60),
    false,
    'the page has a vertical wheel over a pager alone',
  );
  same(await rest('pager'), [0, 0], 'which moves nothing in the card');
  await waitFor(`scrollY > 0`, 'the page to scroll by it');
  await wait(300);
  await evaluate(`scrollTo({ top: 0, behavior: 'instant' })`);
  same(await wheel(200, 0), true, 'the pager has a horizontal one');
  same(await rest('pager'), [300, 0], 'which ends on a page');
}

/** What the listener of an event has to have done as it returns. */
async function inTheListener(): Promise<void> {
  await open('column', 'column');
  same(
    await evaluate(`(() => {
      const scroller = scrollerOf('column'), row = target('column0'), tops = []
      point(row, 'pointerdown', 'touch', 200)
      for (const y of [195, 140, 100]) {
        point(row, 'pointermove', 'touch', y)
        tops.push(scroller.scrollTop)
      }
      point(row, 'pointercancel', 'touch', 100)
      return tops
    })()`),
    [0, 52, 92],
    'a drag has moved the column when the event was dispatched',
  );
  same(
    await evaluate(`(() => {
      const row = target('column0'), scroller = scrollerOf('column')
      const prevent = (event) => { event.preventDefault() }
      row.addEventListener('pointerdown', prevent, { once: true })
      const prevented = pull(row, 'touch', scroller)
      return [prevented, pull(row, 'touch', scroller)]
    })()`),
    [0, 52],
    'a press whose pointerdown the page prevented drags nothing, and the next one drags',
  );
  const turn = (id: string, deltaX: number, deltaY: number): Promise<unknown> =>
    evaluate(`(() => {
      const scroller = scrollerOf('${id}')
      const before = [scroller.scrollLeft, scroller.scrollTop]
      const event = new WheelEvent('wheel', { deltaX: ${
      String(deltaX)
    }, deltaY: ${
      String(deltaY)
    }, bubbles: true, composed: true, cancelable: true })
      const goesOn = target('${id}').dispatchEvent(event)
      return [event.defaultPrevented, goesOn, scroller.scrollLeft - before[0], scroller.scrollTop - before[1]]
    })()`);
  same(
    await turn('column', 0, 30),
    [true, false, 0, 30],
    'a wheel along the column is taken and has scrolled it',
  );
  same(
    await turn('column', 30, 0),
    [false, true, 0, 0],
    'one across it is not taken',
  );
  same(await turn('column', 0, 0), [false, true, 0, 0], 'nor one of no turn');
  same(
    await evaluate(`(() => {
      const row = target('column0'), scroller = scrollerOf('column'), before = scroller.scrollTop
      row.addEventListener('wheel', (event) => { event.preventDefault() }, { once: true })
      row.dispatchEvent(new WheelEvent('wheel', { deltaY: 30, bubbles: true, composed: true, cancelable: true }))
      return scroller.scrollTop - before
    })()`),
    0,
    'one the page prevented moves nothing',
  );
}

/** Which presses scroll and stop, by what they are on and what makes them. */
async function pressed(): Promise<void> {
  await open('presses', 'column');
  await waitFor(
    `['input', 'textarea', 'video', 'iframe'].every((tag, at) => control(['input', 'area', 'video', 'web'][at], tag)) && target('text').childNodes.length > 0`,
    'the controls',
  );
  const view = `document.getElementById('view')`;
  const parts: [string, string][] = [
    ['input', `control('input', 'input')`],
    ['textarea', `control('area', 'textarea')`],
    ['video', `control('video', 'video')`],
    ['iframe', `control('web', 'iframe')`],
    ['text', `(target('text').querySelector('[l-run]') ?? target('text'))`],
    [
      'unselectable',
      `(target('unselectable').querySelector('[l-run]') ?? target('unselectable'))`,
    ],
    ['row', `target('column6')`],
  ];
  const all = async (pointerType: string): Promise<unknown> => {
    const moved: Record<string, number> = {};
    for (const [name, element] of parts) {
      moved[name] = await evaluate<number>(
        `pull(${element}, '${pointerType}', scrollerOf('column'))`,
      );
    }
    return moved;
  };
  const none = {
    input: 0,
    textarea: 0,
    video: 0,
    iframe: 0,
    text: 0,
    unselectable: 0,
    row: 0,
  };
  same(
    await all('touch'),
    { ...none, input: 52, text: 52, unselectable: 52, row: 52 },
    'a finger drags but on what the browser operates by it',
  );
  same(await all('mouse'), none, 'a mouse does not drag');
  await evaluate(`void (${view}.mouseDragScroll = true)`);
  same(
    await all('mouse'),
    { ...none, unselectable: 52, row: 52 },
    'with the option it does, but on a control and on text it can select',
  );
  await evaluate(`void (${view}.mouseDragScroll = false)`);

  for (
    const [name, pointerType, stops] of [
      ['textarea', 'touch', false],
      ['video', 'touch', false],
      ['iframe', 'touch', false],
      ['input', 'mouse', false],
      ['input', 'touch', true],
    ] as const
  ) {
    await swipe(200, 300, 0, -120, 1500);
    const element = parts.find(([part]) => part === name)![1];
    const [first, second, later] = await evaluate<number[]>(`(async () => {
      const scroller = scrollerOf('column')
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
      const first = scroller.scrollTop
      await frame(); await frame(); await frame()
      const second = scroller.scrollTop
      point(${element}, 'pointerdown', '${pointerType}', 200)
      for (let i = 0; i < 6; i += 1) await frame()
      return [first, second, scroller.scrollTop]
    })()`);
    check(
      second! > first! && later! > second! === !stops,
      `a press of a ${pointerType} on ${name} ${
        stops ? 'stops' : 'leaves'
      } a fling: ${String([first, second, later])}`,
    );
    await evaluate(`point(${element}, 'pointercancel', '${pointerType}', 200)`);
    await rest('column');
  }
}

async function touches(): Promise<void> {
  await open('column', 'column');
  await forget();
  await drag(MIDDLE, 0, -108);
  same(await rest('column'), [0, 100], 'a drag scrolls, less the slop');
  await drawn();
  same(await presses(), [], 'and makes no tap');
  await touch('touchStart', [MIDDLE]);
  await touch('touchEnd', []);
  await wait(200);
  same(
    [...new Set((await presses()).map((name) => name.split(' ')[0]))],
    ['tap'],
    'a short press makes one',
  );

  await evaluate(`watch('column')`);
  await swipe(200, 300, 0, -120, 1500);
  const lifted = (await at('column'))[1];
  await wait(120);
  await forget();
  await touch('touchStart', [MIDDLE]);
  await drawn();
  const [, held] = await at('column');
  check(held > lifted, `a fling goes on: ${String([lifted, held])}`);
  check(held < 1700, 'and is stopped before the end');
  await wait(600);
  same(await at('column'), [0, held], 'a finger stops it');
  await touch('touchEnd', []);
  await wait(200);
  same(await presses(), [], 'and makes no tap and no longpress');
  const click = async (detail: number): Promise<string[]> => {
    await forget();
    await evaluate(
      `void target('column').dispatchEvent(new MouseEvent('click', { detail: ${
        String(detail)
      }, bubbles: true, composed: true }))`,
    );
    await drawn();
    return presses();
  };
  same(await click(1), [], 'a click a pointer made is still of that press');
  same(await click(0), ['tap column'], 'one no pointer made is a tap');
  await touch('touchStart', [{ x: 20, y: 20 }]);
  await touch('touchEnd', []);
  await wait(200);
  same(await click(1), ['tap column'], 'a press outside the view ends that');
  const frames = await evaluate<number[]>(`frames`);
  check(
    frames.every((top, i) => i === 0 || top >= frames[i - 1]! - 1),
    `no frame of it goes back, but to the nearest pixel at rest: ${
      JSON.stringify(frames)
    }`,
  );
  await touch('touchStart', [MIDDLE]);
  await wait(700);
  await touch('touchEnd', []);
  await wait(200);
  check(
    (await presses()).some((name) => name.startsWith('longpress')),
    'the next press makes a longpress again',
  );

  // The row under the finger goes.
  await wheel(0, 100 - held);
  await rest('column');
  await touch('touchStart', [{ x: 200, y: 340 }]);
  await touch('touchMove', [{ x: 200, y: 300 }]);
  await drawn();
  const [, before] = await at('column');
  await inEngine(
    `(__RemoveElement(elements.column, elements.column7), __FlushElementTree(), 0)`,
  );
  await drawn();
  await touch('touchMove', [{ x: 200, y: 260 }]);
  await wait(250);
  await touch('touchEnd', []);
  const [, after] = await rest('column');
  check(
    Math.abs(after - before - 40) <= 1,
    `a drag goes on when its row went: ${String(after - before)}`,
  );
}

async function browserMoves(): Promise<void> {
  await open('column', 'column');
  await forget();
  await evaluate(`(() => {
    const scroller = scrollerOf('column')
    window.writes = 0
    scroller.scrollTo = function (...to) { writes += 1; return Element.prototype.scrollTo.apply(this, to) }
    scroller.scrollTop = 333
  })()`);
  await wait(700);
  check(
    (await heard()).includes('scroll column'),
    'the card hears of a scroll by the page',
  );
  same(
    [await at('column'), await evaluate(`writes`)],
    [[0, 333], 0],
    'which is not written back',
  );
  await wheel(0, 100);
  same(await rest('column'), [0, 433], 'and the engine goes on from there');

  await mouse('mouseMoved', MIDDLE);
  await mouse('mousePressed', MIDDLE);
  await mouse('mouseReleased', MIDDLE);
  await evaluate(`watch('column')`);
  for (const type of ['rawKeyDown', 'keyUp']) {
    await session.send('Input.dispatchKeyEvent', {
      type,
      key: 'PageDown',
      code: 'PageDown',
      windowsVirtualKeyCode: 34,
    });
  }
  await waitFor(`at('column')[1] > 433`, 'a scroll by the keyboard');
  const [, end] = await rest('column');
  const frames = await evaluate<number[]>(`frames`);
  check(
    end > 600 && frames.every((top, i) => i === 0 || top >= frames[i - 1]!),
    `a key scrolls on without a write against it: ${JSON.stringify(frames)}`,
  );
  await wait(700);
  await wheel(0, 50);
  same(await rest('column'), [0, end + 50], 'the engine has where it ended');
}

async function mouseDrags(): Promise<void> {
  const pull = async (): Promise<void> => {
    await mouse('mouseMoved', MIDDLE);
    await mouse('mousePressed', MIDDLE);
    for (const y of [180, 140, 100, 20]) {
      await mouse('mouseMoved', { x: 200, y }, true);
      await wait(16);
    }
    await wait(250);
    await mouse('mouseReleased', { x: 200, y: 20 });
  };
  const view = `document.getElementById('view')`;
  await open('column', 'column');
  await pull();
  same(await rest('column'), [0, 0], 'a mouse does not drag by default');
  await evaluate(`void (${view}.mouseDragScroll = true)`);
  same(
    await evaluate(`${view}.getAttribute('mouse-drag-scroll')`),
    '',
    'the property is an attribute too',
  );
  await forget();
  await pull();
  const [, dragged] = await rest('column');
  check(
    dragged > 160 && dragged <= 180,
    `with the option it does, past the edge of the view too: ${
      String(dragged)
    }`,
  );
  same(await presses(), [], 'and makes no tap');
  await mouse('mouseMoved', { x: 200, y: 120 });
  await drawn();
  same(
    await rest('column'),
    [0, dragged],
    'a released button drags no longer',
  );
  await evaluate(`${view}.removeAttribute('mouse-drag-scroll')`);
  await pull();
  same(await rest('column'), [0, dragged], 'nor does one without the option');
}

async function nested(): Promise<void> {
  const claims = (ids: string[]): Promise<unknown> =>
    evaluate(
      `${
        JSON.stringify(ids)
      }.map((id) => [scrollerOf(id).getAttribute('l-scrolls'), getComputedStyle(scrollerOf(id).lastElementChild).touchAction])`,
    );
  await open('pager', 'pager');
  same(
    await claims(['pager', 'inner0', 'inner1']),
    [['x', 'pan-y pinch-zoom'], ['xy', 'pinch-zoom'], [
      'x',
      'pan-y pinch-zoom',
    ]],
    'the axes of a column in a pager, and of one whose content fits',
  );
  await drag(MIDDLE, -40, -100);
  same(await rest('pager'), [0, 0], 'a drag along the column keeps the pager');
  const [, inner] = await rest('inner0');
  check(inner > 80, `and scrolls the column: ${String(inner)}`);
  await drag(MIDDLE, -180, -40);
  same(
    [await rest('pager'), await rest('inner0')],
    [[300, 0], [0, inner]],
    'a drag along the pager ends on a page and keeps the column',
  );
  await swipe(100, 200, 100, 0, 1500);
  same(await rest('pager'), [0, 0], 'a fling ends on a page too');

  await open('across', 'inner');
  same(
    await claims(['outer', 'inner']),
    [['y', 'pan-x pinch-zoom'], ['xy', 'pinch-zoom']],
    'the axes of a row in a column',
  );
  await wheel(0, 100, { x: 200, y: 75 });
  same(
    [await rest('outer'), await rest('inner')],
    [[0, 100], [0, 0]],
    'the column has a vertical wheel over the row',
  );

  await open('fold', 'inner');
  const steps: unknown[] = [];
  const both = async (): Promise<number[]> => [
    (await rest('fold'))[1],
    (await rest('inner'))[1],
  ];
  for (const by of [100, 100, 100, -150, -100]) {
    await wheel(0, by);
    steps.push(await both());
  }
  same(
    steps,
    [[100, 0], [200, 0], [200, 100], [150, 0], [50, 0]],
    'a wheel folds the header first and scrolls the content back first',
  );
  await wheel(0, -100);
  await drag({ x: 200, y: 330 }, 0, -258);
  same(await both(), [200, 50], 'a drag folds in the same order');
  await drag(MIDDLE, 0, 108);
  same(await both(), [150, 0], 'and back');
}

async function controls(): Promise<void> {
  await open('controls', 'outer');
  await drag({ x: 200, y: 75 }, 0, -28);
  same(await rest('outer'), [0, 20], 'a finger on an input scrolls');
  await wheel(0, -100);
  const area =
    `[...target('area').querySelectorAll('*')].find((e) => e.localName === 'textarea')`;
  await evaluate(
    `(() => { const area = ${area}; area.value = 'line\\n'.repeat(40); area.scrollTop = 0 })()`,
  );
  same(
    await wheel(0, 40, { x: 200, y: 125 }),
    false,
    'a text area with more to show has the wheel over it',
  );
  await wait(300);
  same(
    [await evaluate(`${area}.scrollTop`), await rest('outer')],
    [40, [0, 0]],
    'which scrolls it, and not the column',
  );
}

async function frames(): Promise<void> {
  await open('frames', 'outer');
  const inside = (id: string): string =>
    `[target('${id}'), ...target('${id}').querySelectorAll('*')].find((e) => e.shadowRoot)?.shadowRoot`;
  const top = `target('column', ${inside('scrolls')}).scrollTop`;
  await waitFor(
    `!!target('column', ${inside('scrolls')} ?? document) && !!target('box', ${
      inside('still')
    } ?? document)`,
    'the cards of the frames',
  );
  await drawn();
  const over = { x: 200, y: 75 };
  same(await wheel(0, 60, over), true, 'a wheel over a frame that scrolls');
  same(
    [await evaluate(top), await rest('outer')],
    [60, [0, 0]],
    'scrolls the frame alone',
  );
  await wheel(0, 100, over);
  await wheel(0, 100, over);
  same(
    [await evaluate(top), await rest('outer')],
    [100, [0, 0]],
    'also at its end',
  );
  await forget();
  await drag(over, 0, 48);
  same(
    [await evaluate(top), await rest('outer'), await presses()],
    [60, [0, 0], []],
    'and so does a drag, which taps in no view',
  );
  same(
    await wheel(0, 40, { x: 200, y: 125 }),
    true,
    'a wheel over a frame with nothing to scroll',
  );
  same(await rest('outer'), [0, 40], 'scrolls the outer card');
  await drag({ x: 200, y: 85 }, 0, 28);
  same(await rest('outer'), [0, 20], 'and so does a drag');
  await evaluate(
    `void (document.getElementById('view').mouseDragScroll = true)`,
  );
  same(
    await evaluate(`(${inside('scrolls')}).host.mouseDragScroll`),
    true,
    'a frame has the option of the view around it',
  );
}

/** The three items of a circular swiper, each 300 px: a period of 900. */
const PERIOD = 900;
interface SwiperFrame {
  offset: number;
  /** The left edge of each item, from that of the view. */
  items: number[];
}

/** The steps of the watched frames, each the shorter way over the seam. */
function stepsOf(watched: SwiperFrame[]): number[] {
  return watched.slice(1).map(({ offset }, i) => {
    const step = offset - watched[i]!.offset;
    return step - Math.round(step / PERIOD) * PERIOD;
  });
}

/** The seam of a circular container; `whole` where the browser keeps whole offsets. */
async function seam(whole: boolean): Promise<void> {
  const how = whole ? 'in whole pixels' : 'with fractions';
  await open('swiper', 'swiper');
  const shown = (): Promise<unknown> =>
    evaluate(
      `['item0', 'item1', 'item2'].filter((id) => Math.abs(target(id).getBoundingClientRect().left - 50) < 1)`,
    );
  const watched = async (
    move: () => Promise<unknown>,
  ): Promise<SwiperFrame[]> => {
    await evaluate(
      `void everyFrame(() => ({ offset: at('swiper')[0], items: ['item0', 'item1', 'item2'].map((id) => target(id).getBoundingClientRect().left - 50) }))`,
    );
    await move();
    await rest('swiper');
    return evaluate<SwiperFrame[]>(`frames`);
  };
  same(await shown(), ['item0'], `a circular swiper starts, ${how}`);
  const runs: [string, () => Promise<unknown>, 1 | -1, flung: boolean][] = [
    ['a drag back', () => drag({ x: 100, y: 200 }, 160, 0), -1, false],
    ['a drag on', () => drag({ x: 300, y: 200 }, -160, 0), 1, false],
    ['a fling back', () => swipe(150, 200, 120, 0, 1500), -1, true],
    ['a fling on', () => swipe(270, 200, -120, 0, 1500), 1, true],
  ];
  let first = 0;
  for (const [name, move, way, flung] of runs) {
    const run = await watched(move);
    const steps = stepsOf(run);
    const label = `${name}, ${how}`;
    check(
      run.some(({ offset }, i) =>
        i > 0 && Math.abs(offset - run[i - 1]!.offset) > PERIOD / 2
      ),
      `${label}, passes the seam`,
    );
    const total = steps.reduce((sum, step) => sum + step, 0) * way;
    const items = Math.round(total / 300);
    check(
      Math.abs(total - items * 300) < 1 && (flung ? items >= 1 : items === 1),
      `${label}, goes on by whole items, one after a drag: ${String(total)}`,
    );
    first = (first + way * items + 3 * PERIOD) % 3;
    same(await shown(), [`item${String(first)}`], `${label}, ends on its item`);
    check(
      steps.every((step) => step * way >= 0),
      `${label}, no frame goes against it: ${JSON.stringify(steps)}`,
    );
    const off = Math.max(
      ...run.slice(1).flatMap(({ items }, i) =>
        items.map((left, item) => {
          const before = run[i]!.items[item]!;
          const seen = Math.abs(left) < 300 && Math.abs(before) < 300;
          return seen ? Math.abs(left - before + steps[i]!) : 0;
        })
      ),
    );
    check(
      off < 0.01,
      `${label}, a shown item moves by the step of its frame: ${String(off)}`,
    );
    check(
      run.every(({ items }) => {
        const [first, second] = items.filter((left) => Math.abs(left) < 300)
          .sort((a, b) => a - b);
        return first !== undefined && first <= 0
          && (first === 0 || (second !== undefined && second <= first + 300));
      }),
      `${label}, no frame has a gap`,
    );
    if (whole) {
      check(
        run.every(({ offset }) => Number.isInteger(offset)),
        `${label}, every offset is whole`,
      );
    }
  }
  await drag({ x: 100, y: 200 }, 100, 0);
  await rest('swiper');
  same(
    await shown(),
    [`item${String(first)}`],
    `a short drag back returns, ${how}`,
  );
}

async function fractions(): Promise<void> {
  await evaluate(`start(${JSON.stringify(vertical)}, 60)`);
  same(
    await evaluate(`(write(0, 10.5, true), s.scrollTop)`),
    10.5,
    'a browser with fractions gets them',
  );
  await drawn();
  same(await evaluate(`reports`), [], 'and reports no move');
  await seam(false);
  same(await evaluate(`errors`), [], 'no card reports an error');
}

async function run(): Promise<void> {
  await offsets();
  await stickyBoxes();
  await circular();
  await wheels();
  await inTheListener();
  await pressed();
  await touches();
  await browserMoves();
  await mouseDrags();
  await nested();
  await controls();
  await frames();
  await seam(true);
  same(await evaluate(`errors`), [], 'no card reports an error');
}

const shared = {
  needs: [
    'scroll/scrollers.js',
    'client/index.js',
  ],
  html: page,
  serve: ({ pathname }: URL): Served | undefined => {
    const bundle = cards.get(pathname);
    return bundle && { text: bundle, type: 'application/octet-stream' };
  },
  metrics: { width: 400, height: 600 },
  prepare: async (): Promise<void> => {
    await tapEngineWorkers();
    await session.send('Emulation.setTouchEmulationEnabled', {
      enabled: true,
      maxTouchPoints: 1,
    });
  },
};
await runCheckPage({ ...shared, name: 'scroll check, whole offsets', run });
await runCheckPage({
  ...shared,
  name: 'scroll check',
  flags: ['--force-device-scale-factor=2'],
  run: fractions,
});
