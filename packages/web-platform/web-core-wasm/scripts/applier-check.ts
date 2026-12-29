// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The applier in a real Chrome: flushes built in Node by the test encoder
// are applied to the open shadow root of a host element, as a `LynxViewElement`
// will hold them, and the DOM is read back through the DevTools protocol.
//
//   pnpm turbo build --filter @lynx-js/web-core-wasm
//   node scripts/applier-check.ts [--chrome <path>]
//
// It asserts the tree after create, insert, move, remove and destroy; the
// border boxes of nested boxes with paddings and borders against the
// `SetLayout` values; that each text run's first glyph starts at its `x` and
// each line's alphabetic baseline lies at its `baseline`, within 0.5 px, for
// fonts with different ascents; that each run's box is the engine's advance
// wide (to 1/64 px) and its line's height tall, and that `elementFromPoint` at
// its middle is the run; that the text layer covers the host's padding box, and
// that a text can be selected unless the engine says otherwise; that a line's
// box is the one of its runs; the scroll extent's place; the element of every
// kind; the layer above the page; the page root's size against an outer
// `::part(page)` rule; the containment `SetLayout` allows, its loss when a box
// below becomes fixed or gets a `z-index`, and a card's own `contain`; `idOf`
// on runs; events, the scroll ops, `scrollerAbove`, `onFlush`, the sequence and
// protocol errors, and `dispose`. The exposure services run over a second
// applier with a scroll container of their own: what each node hears, the
// batched records, the attributes, the switch, a node destroyed and created
// again, and `dispose`. A loose text: its nodes and their sources, where its
// lines end, what a later one keeps, and the change to and from runs.
//
// `runForwardedBase` compares what an element of every kind has while the
// engine sends it nothing with what the engine assumes
// (`tests/data/forwarded-base.json`, which a Rust test writes), with the
// sheet's `user-select` of the kind in the place of `auto`, below an element
// that has another value of every property that inherits.
//
// Measurement: a run's first-glyph x is the left edge of a `Range` over its
// first character, which is the pen position where the glyph's advance
// starts. A baseline is read from a zero-size `inline-block` probe appended
// to the run: an inline-block with no line boxes has its baseline at its
// bottom margin edge, so the probe's bottom is the run's baseline. Both are
// exact to Chrome's layout unit (1/64 px).
//
// Nothing but Node and Chrome: a static server and `chrome.ts`'s DevTools
// client.

import { readFileSync } from 'node:fs';

import {
  check,
  evaluate,
  lynxViewTag,
  runCheckPage,
  same,
} from './chrome-check.ts';
import { TEXT_HOST_ATTRIBUTE } from '../ts/engine-layout.ts';
import {
  LAYOUT_CONTAINED,
  LAYOUT_FIXED,
  LAYOUT_SCROLL_EXTENT,
  NONE,
} from '../ts/ops.ts';
import { ScrollOpcode } from '../ts/scroll/ops.ts';
import {
  Encoder,
  f32,
  kindNames,
  type Line,
  scrollContainerWords,
} from './encoder.ts';

const page = `<!doctype html>
<html><head><meta charset="utf-8"><style>body { margin: 0 } #host::part(page), .outer::part(page) { width: 10px; height: 10px }</style></head>
<body>
<div id="host" style="position: absolute; left: 0; top: 0; width: 800px; height: 600px"></div>
<script type="module">
import { UiOpApplier, engineLayoutSheet } from '/dist/applier.js'
import { ExposureServices } from '/dist/runtime/exposure-services.js'
import { ScrollDriver } from '/dist/scroll/driver.js'
import { Machine } from '/dist/scroll/machine/machine.js'
import { ScrollMachine } from '/dist/scroll/machine/scroll-machine.js'
// The names of the calls into any scroll machine, in their order.
window.machineCalls = []
for (const prototype of [Machine.prototype, ScrollMachine.prototype]) {
  for (const [name, { value }] of Object.entries(Object.getOwnPropertyDescriptors(prototype))) {
    if (typeof value !== 'function' || name === 'constructor') continue
    prototype[name] = function (...given) {
      window.machineCalls.push(name)
      return value.apply(this, given)
    }
  }
}
window.ScrollDriver = ScrollDriver
const host = document.getElementById('host')
const shadow = host.attachShadow({ mode: 'open' })
shadow.adoptedStyleSheets = [engineLayoutSheet()]
const sentinel = document.createElement('span')
sentinel.id = 'sentinel'
shadow.append(sentinel)
window.flushes = []
window.listens = []
window.reports = []
window.shadow = shadow
window.engineSheet = engineLayoutSheet()
window.applier = new UiOpApplier(shadow, {
  onFlush: (info) => window.flushes.push(info),
  onListen: (id, name, enabled) => window.listens.push([id, name, enabled]),
  scroll: new ScrollDriver(shadow, devicePixelRatio, (reports) => window.reports.push(...reports.map((taken) => [...taken]))),
})
const bytes = (base64) => {
  const text = atob(base64)
  const buffer = new ArrayBuffer(text.length)
  const view = new Uint8Array(buffer)
  for (let i = 0; i < text.length; i += 1) view[i] = text.charCodeAt(i)
  return buffer
}
window.bytes = bytes
window.applyFlush = (base64) => window.applier.apply(bytes(base64))
window.tryFlush = (applier, base64) => {
  try {
    applier.apply(bytes(base64))
    return null
  } catch (error) {
    return { name: error.name, opcode: error.opcode, id: error.id, expected: error.expected, received: error.received }
  }
}
window.exposure = { appears: [], batches: [] }
const exposureHost = document.createElement('div')
exposureHost.style.cssText = 'position: absolute; left: 0; top: 0; width: 400px; height: 300px'
window.exposureHost = exposureHost
document.body.append(exposureHost)
const exposureShadow = exposureHost.attachShadow({ mode: 'open' })
exposureShadow.adoptedStyleSheets = [engineLayoutSheet()]
window.exposureServices = new ExposureServices({
  elementOf: (id) => window.exposureApplier.elementOf(id),
  scrollerAbove: (element) => window.exposureApplier.scrollerAbove(element),
  onAppear: (id, name) => window.exposure.appears.push([id, name]),
  onRecords: (records) => window.exposure.batches.push(records.map((r) => [r.target, r.exposureID, r.exposureScene, r.appeared])),
})
window.exposureApplier = new UiOpApplier(exposureShadow, {
  onFlush: () => window.exposureServices.afterFlush(),
  onListen: (id, name, enabled) => window.exposureServices.listenerChanged(id, name, enabled),
  onElement: (id) => window.exposureServices.elementChanged(id),
  onAttribute: (id, name) => window.exposureServices.attributeChanged(id, name),
})
window.applyExposureFlush = (base64) => window.exposureApplier.apply(bytes(base64))
window.settleExposure = async () => {
  await new Promise((resolve) => setTimeout(resolve, 200))
  const { appears, batches } = window.exposure
  window.exposure = { appears: [], batches: [] }
  // The browser runs the observers of one frame in an order of its own.
  const byNode = (a, b) => a[0] - b[0]
  return { appears: appears.sort(byNode), batches: batches.map((batch) => batch.sort(byNode)) }
}
window.freshApplier = (host = document.createElement('div')) => new UiOpApplier(host.attachShadow({ mode: 'open' }))
window.ready = true
</script>
</body></html>`;

function near(
  actual: number,
  expected: number,
  message: string,
  tolerance = 0.5,
): void {
  check(
    Math.abs(actual - expected) <= tolerance,
    `${message}: ${String(actual)} vs ${String(expected)}`,
  );
}

function base64(buffer: ArrayBuffer): string {
  return Buffer.from(buffer).toString('base64');
}

async function apply(buffer: ArrayBuffer): Promise<void> {
  await evaluate(`applyFlush(${JSON.stringify(base64(buffer))})`);
}

async function childIds(id: number): Promise<number[]> {
  return evaluate(
    `[...applier.elementOf(${
      String(id)
    }).children].map((e) => applier.idOf(e))`,
  );
}

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

async function rect(id: number): Promise<Rect> {
  return evaluate(
    `(() => { const r = applier.elementOf(${
      String(id)
    }).getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height } })()`,
  );
}

/** The document's `::part(page)` rule asks for 10 px of every page root. */
async function runRootSize(): Promise<void> {
  const size = (id: number): string =>
    `(() => { const e = outer.elementOf(${
      String(id)
    }), s = getComputedStyle(e), p = (name) => e.style.getPropertyPriority(name); return [s.width, s.height, p('width'), p('height'), e.getAttribute('part')] })()`;
  const encoder = new Encoder();
  const flush = async (): Promise<void> => {
    await evaluate(
      `outer.apply(bytes(${JSON.stringify(base64(encoder.finish()))}))`,
    );
  };
  await evaluate(
    `(() => { const host = document.createElement('div'); host.className = 'outer'; document.body.append(host); window.outerHost = host; window.outer = freshApplier(host) })()`,
  );
  const box = (width: number, height: number) => ({
    x: 0,
    y: 0,
    width,
    height,
  });
  encoder.create(0, 'box').create(1, 'box').insert(0, 1).setLayout(
    0,
    box(300, 200),
  ).setLayout(1, box(30, 20)).setRoot(0);
  await flush();
  same(await evaluate(size(0)), [
    '300px',
    '200px',
    'important',
    'important',
    'page',
  ], 'a root laid out before SetRoot keeps its size against ::part(page)');
  same(
    await evaluate(size(1)),
    ['30px', '20px', '', '', null],
    'a box in it has normal declarations',
  );
  encoder.setLayout(0, box(310, 210));
  await flush();
  same(await evaluate(size(0)), [
    '310px',
    '210px',
    'important',
    'important',
    'page',
  ], 'and a root laid out after it');
  encoder.create(2, 'box').setRoot(2).setLayout(2, box(320, 220)).insert(2, 0);
  await flush();
  same(
    await evaluate(`[${size(0)}, ${size(2)}]`),
    [['310px', '210px', '', '', null], [
      '320px',
      '220px',
      'important',
      'important',
      'page',
    ]],
    'a root another one replaces is a box like any other',
  );
  await evaluate(`outer.dispose(), outerHost.remove()`);
}

/** Node 72 is in 71 in 70, and 75 is a later sibling of 70 that covers it. */
async function runContainment(encoder: Encoder): Promise<void> {
  const square = { x: 500, y: 100, width: 100, height: 100 };
  const middle = { x: 10, y: 10, width: 50, height: 50 };
  const inner = { x: 5, y: 5, width: 20, height: 20 };
  const around = (flags: number): void => {
    encoder.setLayout(70, square, flags).setLayout(71, middle, flags);
  };
  const state = (): Promise<unknown> =>
    evaluate(
      `[70, 71, 72].map((id) => { const e = applier.elementOf(id); return [e.hasAttribute('l-contained'), getComputedStyle(e).contain, e.style.contain] })`,
    );
  const hit = (): Promise<number> =>
    evaluate(`applier.idOf(shadow.elementFromPoint(520, 120))`);
  const contained = [true, 'size layout', ''];
  const plain = [false, 'none', ''];

  encoder.create(70, 'box').create(71, 'box').create(72, 'box').create(
    75,
    'box',
  );
  encoder.insert(0, 70).insert(70, 71).insert(71, 72).insert(0, 75);
  around(LAYOUT_CONTAINED);
  encoder.setLayout(72, inner).setLayout(75, square);
  await apply(encoder.finish());
  same(
    await state(),
    [contained, contained, plain],
    'a contained node has the attribute and the containment',
  );
  same(
    await rect(72),
    { left: 515, top: 115, width: 20, height: 20 },
    'and what is in it keeps its place',
  );
  same(await hit(), 75, 'a later sibling lies over it');

  encoder.setStyle(71, 'contain', 'paint');
  await apply(encoder.finish());
  same(
    await state(),
    [contained, [true, 'paint', 'paint'], plain],
    'a card\'s own contain wins',
  );
  encoder.removeStyle(71, 'contain');
  await apply(encoder.finish());
  same(
    await state(),
    [contained, contained, plain],
    'until the card takes it away',
  );

  around(0);
  encoder.setLayout(72, { ...inner, x: 4, y: 6 }, LAYOUT_FIXED);
  await apply(encoder.finish());
  same(
    await state(),
    [plain, plain, plain],
    'the attribute goes with the flag',
  );
  same(
    await rect(72),
    { left: 4, top: 6, width: 20, height: 20 },
    'a box that became fixed is placed against the page root',
  );

  around(LAYOUT_CONTAINED);
  encoder.setLayout(72, inner);
  await apply(encoder.finish());
  same(
    [await state(), await hit()],
    [[contained, contained, plain], 75],
    'and it comes back',
  );
  around(0);
  encoder.setStyle(72, 'z-index', '1');
  await apply(encoder.finish());
  same(
    [await state(), await hit()],
    [[plain, plain, plain], 72],
    'a box with a z-index lies over a later sibling of its ancestor',
  );
  encoder.destroy(75).destroy(70).destroy(71).destroy(72);
  await apply(encoder.finish());
}

async function runExposure(): Promise<void> {
  const encoder = new Encoder();
  const flush = () =>
    evaluate(`applyExposureFlush(${JSON.stringify(base64(encoder.finish()))})`);
  const scroll = (top: number) =>
    evaluate(`void (exposureApplier.elementOf(1).scrollTop = ${String(top)})`);
  const settled = (batches: unknown[], appears: unknown[], message: string) =>
    evaluate(`settleExposure()`).then((actual) => {
      same(actual, { appears, batches }, `exposure: ${message}`);
    });

  encoder.create(0, 'box').create(1, 'box').setRoot(0).insert(0, 1);
  encoder.setLayout(0, { x: 0, y: 0, width: 400, height: 300 }).setStyle(
    1,
    'overflow-y',
    'scroll',
  );
  encoder.setLayout(
    1,
    { x: 0, y: 0, width: 400, height: 300 },
    LAYOUT_SCROLL_EXTENT,
    [400, 1000],
  );
  const box = (id: number, y: number) => {
    encoder.create(id, 'box').insert(1, id).setLayout(id, {
      x: 0,
      y,
      width: 100,
      height: 100,
    });
  };
  box(2, 0);
  encoder.setAttribute(2, 'exposure-id', 'a').setAttribute(
    2,
    'exposure-scene',
    's',
  );
  box(3, 600);
  encoder.setAttribute(3, 'exposure-id', 'b').setAttribute(
    3,
    'exposure-area',
    '50%',
  );
  box(4, 100);
  encoder.enableEvent(4, 'uiappear');
  box(5, 0);
  await flush();
  await settled(
    [[[2, 'a', 's', true], [4, null, '', true]]],
    [[2, 'uiappear'], [4, 'uiappear']],
    'a node with an exposure-id and one with a listener appear, in one batch',
  );

  await scroll(340);
  await settled(
    [[[2, 'a', 's', false], [4, null, '', false]]],
    [[2, 'uidisappear'], [4, 'uidisappear']],
    'scrolled out, and 40% of a node that asks for 50%',
  );
  await scroll(360);
  await settled([[[3, 'b', '', true]]], [[3, 'uiappear']], '60% of it');
  await scroll(400);
  await settled([], [], 'an exposed node does not appear again');

  encoder.setAttribute(3, 'exposure-id', 'c').setAttribute(
    2,
    'exposure-id',
    'd',
  );
  await flush();
  await settled(
    [[[2, 'a', 's', false], [3, 'b', '', false], [3, 'c', '', true]]],
    [[3, 'uiappear']],
    'a changed exposure-id is a disexposure of the old one, exposed or not, and a new exposure',
  );

  await evaluate(`exposureServices.switchExposureService(false, true)`);
  await settled(
    [[[3, 'c', '', false]]],
    [],
    'stopExposure records a disexposure and fires no element event',
  );
  await evaluate(`exposureServices.switchExposureService(false, true)`);
  await settled([], [], 'a second stop records nothing');
  await scroll(0);
  await settled(
    [[[2, 'd', 's', true], [3, 'c', '', false], [4, null, '', true]]],
    [[2, 'uiappear'], [3, 'uidisappear'], [4, 'uiappear']],
    'a stop holds back neither element events nor later records',
  );
  await evaluate(`exposureServices.switchExposureService(true, true)`);
  await settled(
    [[[2, 'd', 's', true], [4, null, '', true]]],
    [],
    'resumeExposure records an exposure of each exposed node',
  );
  await evaluate(
    `(exposureServices.switchExposureService(false, false), exposureServices.switchExposureService(true, true))`,
  );
  await settled(
    [[[2, 'd', 's', true], [4, null, '', true]]],
    [],
    'a stop without sendEvent records nothing, the resume does',
  );

  encoder.destroy(2);
  box(2, 0);
  encoder.setAttribute(2, 'exposure-id', 'd').setAttribute(
    2,
    'exposure-scene',
    's',
  );
  await flush();
  await settled([], [], 'a node created again in the same flush stays exposed');
  encoder.destroy(2).disableEvent(4, 'uiappear');
  await flush();
  await settled(
    [[[2, 'd', 's', false]]],
    [[2, 'uidisappear']],
    'a destroyed node disappears, one whose last listener goes is let go of',
  );

  box(6, 320);
  encoder.setAttribute(6, 'exposure-id', 'e').setAttribute(
    6,
    'exposure-screen-margin-bottom',
    '50px',
  );
  box(7, 320);
  encoder.setAttribute(7, 'exposure-id', 'f').setAttribute(
    7,
    'exposure-screen-margin-bottom',
    '10px',
  );
  box(8, 280);
  encoder.setAttribute(8, 'exposure-id', 'g').setAttribute(
    8,
    'exposure-ui-margin-top',
    '50%',
  );
  box(9, 10);
  encoder.setAttribute(9, 'exposure-id', 'h').setAttribute(
    9,
    'exposure-area',
    '500',
  ).setAttribute(9, 'exposure-ui-margin-top', 'npx');
  await flush();
  await settled(
    [[[6, 'e', '', true], [8, 'g', '', true], [9, 'h', '', true]]],
    [[6, 'uiappear'], [8, 'uiappear'], [9, 'uiappear']],
    'the margins, and values IntersectionObserver refuses',
  );

  await evaluate(`exposureServices.dispose()`);
  await scroll(600);
  await settled([], [], 'nothing after dispose');
  await evaluate(`exposureHost.remove()`);
}

/** An element of a kind, and the `user-select` the sheet gives it for the engine's `auto`. */
interface BaseKind {
  tag: string;
  attribute?: string;
  userSelect: 'none' | 'text';
}

// Runs in the page: what is wrong, a line for each value.
const compareBase = (
  base: Record<string, string>,
  kinds: BaseKind[],
  engineSheet: CSSStyleSheet,
): { compared: number; wrong: string[] } => {
  const host = document.createElement('div');
  host.style.cssText = 'display: block; width: 400px';
  document.body.append(host);
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.adoptedStyleSheets = [engineSheet];
  const around = document.createElement('div');
  around.style.cssText =
    'visibility: hidden; pointer-events: none; user-select: all; cursor: wait; image-rendering: pixelated; paint-order: stroke';
  shadow.append(around);
  const wrong: string[] = [];
  let compared = 0;
  for (const { tag, attribute, userSelect } of kinds) {
    const element = document.createElement(tag);
    const stated = document.createElement(tag);
    if (attribute !== undefined) element.setAttribute(attribute, '');
    around.append(element, stated);
    for (
      const [name, value] of Object.entries({
        ...base,
        'user-select': userSelect,
      })
    ) stated.style.setProperty(name, value);
    const [has, wants] = [getComputedStyle(element), getComputedStyle(stated)];
    for (const name of Object.keys(base)) {
      compared += 1;
      const [actual, expected] = [
        has.getPropertyValue(name),
        wants.getPropertyValue(name),
      ];
      if (actual !== expected) {
        wrong.push(
          `${tag} ${attribute ?? ''} ${name}: ${actual}, not ${expected}`,
        );
      }
    }
  }
  host.remove();
  return { compared, wrong };
};

async function runForwardedBase(): Promise<void> {
  const forwarded = readFileSync(
    new URL('../tests/data/forwarded-base.json', import.meta.url),
    'utf8',
  );
  same(
    (JSON.parse(forwarded) as Record<string, string>)['user-select'],
    'auto',
    'the user-select the engine does not send',
  );
  const kinds: BaseKind[] = [
    ...['div', 'img', 'video', lynxViewTag, 'iframe'].map((tag) => ({
      tag,
      userSelect: 'none' as const,
    })),
    { tag: 'div', attribute: TEXT_HOST_ATTRIBUTE, userSelect: 'text' },
    ...['input', 'textarea'].map((tag) => ({
      tag,
      userSelect: 'text' as const,
    })),
  ];
  const { compared, wrong } = await evaluate<
    { compared: number; wrong: string[] }
  >(`(${compareBase.toString()})(${forwarded}, ${
    JSON.stringify(kinds)
  }, engineSheet)`);
  check(
    compared > 400,
    `the base values of every kind of element were compared: ${
      String(compared)
    }`,
  );
  check(
    wrong.length === 0,
    `base values (${String(wrong.length)} wrong):\n${
      wrong.slice(0, 60).join('\n')
    }`,
  );
}

async function run(): Promise<void> {
  await runForwardedBase();
  await runRootSize();
  await runExposure();
  const encoder = new Encoder();

  // Tree: create, insert with and without `before`, move, remove, destroy.
  encoder.create(0, 'box').create(1, 'box').create(2, 'box').create(3, 'box');
  encoder.setRoot(0).insert(0, 1).insert(0, 2).insert(0, 3, 2);
  encoder.setLayout(0, { x: 0, y: 0, width: 800, height: 600 });
  await apply(encoder.finish(true));
  check(
    (await evaluate<string>(
      `applier.elementOf(0).tagName + '/' + applier.elementOf(0).getAttribute('part') + '/' + (applier.elementOf(0).parentNode === shadow)`,
    ))
      === 'DIV/page/true',
    'page root is a div with part="page" in the shadow root',
  );
  check(
    (await childIds(0)).join() === '1,3,2',
    `insert before: ${(await childIds(0)).join()}`,
  );
  const kinds = new Encoder();
  kindNames.forEach((kind, id) => {
    kinds.create(id, kind);
  });
  same(
    await evaluate(
      `(() => { const fresh = freshApplier(); fresh.apply(bytes(${
        JSON.stringify(base64(kinds.finish()))
      })); return ${
        JSON.stringify(kindNames)
      }.map((_, id) => { const e = fresh.elementOf(id); return e.localName + (e.hasAttribute('${TEXT_HOST_ATTRIBUTE}') ? '[host]' : '') + (e.getAttribute('draggable') === 'false' ? '[still]' : '') }).join() })()`,
    ),
    `div,div[host],span,img[still],input,textarea,video,${lynxViewTag},iframe,audio`,
    'the element of every kind, the text host marked and the picture not draggable',
  );

  encoder.remove(0, 3).insert(0, 3).remove(0, 1).insert(3, 1);
  await apply(encoder.finish());
  check(
    (await childIds(0)).join() === '2,3',
    `after move: ${(await childIds(0)).join()}`,
  );
  check((await childIds(3)).join() === '1', 'node 1 moved under 3');

  encoder.remove(0, 2).destroy(2).destroy(1);
  await apply(encoder.finish());
  check(
    (await childIds(0)).join() === '3',
    `after destroy: ${(await childIds(0)).join()}`,
  );
  check((await childIds(3)).join() === '', 'destroyed child left its parent');
  check(
    await evaluate<boolean>(
      `applier.elementOf(2) === undefined && applier.elementOf(1) === undefined`,
    ),
    'destroyed nodes are forgotten',
  );
  check(
    (await evaluate<{ sequence: number; firstScreen: boolean }[]>(`flushes`))
      .map((f) => `${String(f.sequence)}:${String(f.firstScreen)}`).join()
      === '0:true,1:false,2:false',
    'onFlush reports each sequence and the first-screen flag',
  );

  // Geometry: nested boxes with paddings and borders.
  encoder.destroy(3);
  encoder.create(10, 'box').create(11, 'box').create(12, 'box').create(
    13,
    'picture',
  );
  encoder.insert(0, 10).insert(10, 11).insert(11, 12).insert(10, 13);
  encoder.setLayout(10, {
    x: 10.25,
    y: 20,
    width: 300,
    height: 200,
    padding: [5, 6, 7, 8],
    border: [1, 2, 3, 4],
  });
  encoder.setLayout(11, {
    x: 15,
    y: 25.5,
    width: 100,
    height: 50,
    padding: [2, 2, 2, 2],
    border: [3, 3, 3, 3],
  });
  encoder.setLayout(12, { x: 4, y: 6, width: 10, height: 10 });
  encoder.setLayout(13, {
    x: 150,
    y: 100,
    width: 40,
    height: 30,
    border: [1, 1, 1, 1],
  });
  encoder.setStyle(10, 'background-color', 'rgb(0, 128, 0)');
  await apply(encoder.finish());
  const expected: [number, Rect][] = [
    [10, { left: 10.25, top: 20, width: 300, height: 200 }],
    [11, { left: 10.25 + 4 + 15, top: 20 + 1 + 25.5, width: 100, height: 50 }],
    [12, {
      left: 10.25 + 4 + 15 + 3 + 4,
      top: 20 + 1 + 25.5 + 3 + 6,
      width: 10,
      height: 10,
    }],
    [13, { left: 10.25 + 4 + 150, top: 20 + 1 + 100, width: 40, height: 30 }],
  ];
  const geometry: string[] = [];
  for (const [id, want] of expected) {
    const got = await rect(id);
    geometry.push(`node ${String(id)}: ${JSON.stringify(got)}`);
    near(got.left, want.left, `node ${String(id)} left`, 1 / 64);
    near(got.top, want.top, `node ${String(id)} top`, 1 / 64);
    near(got.width, want.width, `node ${String(id)} width`, 1 / 64);
    near(got.height, want.height, `node ${String(id)} height`, 1 / 64);
  }
  check(
    (await evaluate<string>(
      `getComputedStyle(applier.elementOf(10)).backgroundColor`,
    )) === 'rgb(0, 128, 0)',
    'SetStyle reaches the element',
  );

  // An edge that is 0 is not written, and one that becomes 0 is taken back.
  const edges =
    `(() => { const e = applier.elementOf(10), s = getComputedStyle(e); return [s.padding, s.borderWidth, s.position, e.style.padding, e.style.borderWidth, e.style.position] })()`;
  const boxed = { x: 10.25, y: 20, width: 300, height: 200 };
  same(await evaluate(edges), [
    '5px 6px 7px 8px',
    '1px 2px 3px 4px',
    'absolute',
    '5px 6px 7px 8px',
    '1px 2px 3px 4px',
    '',
  ], 'a padding and a border');
  encoder.setLayout(10, boxed);
  await apply(encoder.finish());
  same(
    await evaluate(edges),
    ['0px', '0px', 'absolute', '', '', ''],
    'both become 0',
  );
  encoder.setLayout(10, {
    ...boxed,
    padding: [0, 6, 0, 0],
    border: [0, 0, 3, 0],
  }, LAYOUT_FIXED);
  await apply(encoder.finish());
  same(await evaluate(edges), [
    '0px 6px 0px 0px',
    '0px 0px 3px',
    'fixed',
    '0px 6px 0px 0px',
    '0px 0px 3px',
    'fixed',
  ], 'one side of each, on a fixed node');
  encoder.setLayout(10, {
    ...boxed,
    padding: [5, 6, 7, 8],
    border: [1, 2, 3, 4],
  });
  await apply(encoder.finish());
  same(await evaluate(edges), [
    '5px 6px 7px 8px',
    '1px 2px 3px 4px',
    'absolute',
    '5px 6px 7px 8px',
    '1px 2px 3px 4px',
    '',
  ], 'and back');
  same(
    await evaluate(
      `(() => { const s = getComputedStyle(applier.elementOf(12)); return [s.padding, s.borderWidth, applier.elementOf(12).style.length] })()`,
    ),
    ['0px', '0px', 4],
    'a box without edges has four declarations',
  );

  // Text: two lines, four fonts with different ascents, an inline image.
  const host = { x: 50, y: 300 };
  const hostBorder = 2;
  const lines: Line[] = [
    {
      baseline: 40,
      height: 48,
      runs: [
        {
          x: 0,
          width: 70,
          text: 'Hello ',
          style: 'font: 24px Georgia; color: rgb(0, 0, 0)',
        },
        { x: 73.5, width: 60, text: 'world', style: 'font: 18px Menlo' },
        { x: 200.3, width: 80, text: 'Zap', style: 'font: 20px Zapfino' },
      ],
    },
    {
      baseline: 100.75,
      height: 37.5,
      runs: [
        { x: 5.25, width: 90, text: 'Big', style: 'font: 30px Helvetica' },
        { x: 150, width: 50, text: 'mono', style: 'font: 12px "Courier New"' },
      ],
    },
  ];
  encoder.create(20, 'text').create(23, 'picture').insert(0, 20);
  encoder.setLayout(20, {
    x: host.x,
    y: host.y,
    width: 600,
    height: 150,
    padding: [10, 10, 10, 10],
    border: [2, 2, 2, 2],
  });
  encoder.setText(20, lines);
  encoder.insert(20, 23);
  encoder.setLayout(23, { x: 300, y: 20, width: 24, height: 24 });
  await apply(encoder.finish());
  check(
    await evaluate<boolean>(
      `applier.elementOf(20).firstElementChild.hasAttribute('l-text') && applier.elementOf(20).lastElementChild === applier.elementOf(23)`,
    ),
    'text layer is the host first child and an appended engine child follows it',
  );
  near((await rect(23)).width, 24, 'an inline image has its box', 1 / 64);
  near(
    (await rect(23)).left,
    host.x + hostBorder + 300,
    'inline image left',
    1 / 64,
  );

  const measured = await evaluate<
    {
      x: number;
      baseline: number;
      top: number;
      width: number;
      height: number;
      hit: boolean;
      id: number | null;
      fontFamily: string;
    }[][]
  >(`(() => {
    const layer = applier.elementOf(20).firstElementChild
    return [...layer.children].map((line) => [...line.querySelectorAll('[l-run]')].map((run) => {
      const range = document.createRange()
      range.setStart(run.firstChild, 0)
      range.setEnd(run.firstChild, 1)
      const glyph = range.getBoundingClientRect()
      const probe = document.createElement('span')
      probe.style.cssText = 'position: static; display: inline-block; width: 0; height: 0; vertical-align: baseline'
      run.append(probe)
      const baseline = probe.getBoundingClientRect().bottom
      probe.remove()
      const box = run.getBoundingClientRect()
      const hit = shadow.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === run
      return { x: glyph.left, baseline, top: box.top, width: box.width, height: box.height, hit, id: applier.idOf(run.firstChild), fontFamily: getComputedStyle(run).fontFamily }
    }))
  })()`);
  const hostRect = await rect(20);
  const selectable =
    `getComputedStyle(applier.elementOf(20).querySelector('[l-run]')).userSelect`;
  encoder.setStyle(20, 'user-select', 'none');
  await apply(encoder.finish());
  check(
    (await evaluate<string>(selectable)) === 'none',
    'a text is not selectable when the engine says so',
  );
  encoder.removeStyle(20, 'user-select');
  await apply(encoder.finish());
  check(
    (await evaluate<string>(selectable)) === 'text',
    'and its runs are when it does not',
  );
  // What the page around the view gives its text reaches no glyph.
  const leaked = await evaluate<string[]>(`(() => {
    const run = applier.elementOf(20).querySelector('[l-run]')
    const read = () => { const s = getComputedStyle(run); const b = run.getBoundingClientRect(); return { ...Object.fromEntries([...s].map((p) => [p, s.getPropertyValue(p)])), '-webkit-text-stroke-width': s.webkitTextStrokeWidth, box: [b.left, b.top, b.width, b.height].join() } }
    const before = read()
    const kept = host.style.cssText
    host.style.cssText += '; color: rgb(200, 0, 0); font: italic 700 40px/3 Courier; font-variant-caps: small-caps; font-kerning: none; font-feature-settings: "liga" 0; font-variation-settings: "wght" 900; letter-spacing: 5px; word-spacing: 7px; text-transform: uppercase; text-shadow: 1px 1px red; text-indent: 9px; text-align: right; direction: rtl; -webkit-text-stroke: 2px blue; -webkit-text-fill-color: blue; text-emphasis: dot; text-rendering: optimizeSpeed; tab-size: 3; white-space: pre-wrap; visibility: hidden; cursor: wait; pointer-events: none'
    const after = read()
    host.style.cssText = kept
    return Object.keys(before).filter((p) => before[p] !== after[p]).map((p) => p + ': ' + after[p] + ', not ' + before[p])
  })()`);
  same(
    leaked,
    [],
    'nothing a run inherits comes from the page around the view',
  );
  const layerRect = await evaluate<
    { left: number; top: number; width: number; height: number }
  >(`(() => {
    const r = applier.elementOf(20).firstElementChild.getBoundingClientRect()
    return { left: r.left, top: r.top, width: r.width, height: r.height }
  })()`);
  near(
    layerRect.left,
    hostRect.left + hostBorder,
    'the text layer starts at the padding box',
    1 / 64,
  );
  near(
    layerRect.top,
    hostRect.top + hostBorder,
    'the text layer starts at the padding box top',
    1 / 64,
  );
  near(
    layerRect.width,
    hostRect.width - 2 * hostBorder,
    'the text layer is as wide as the padding box',
    1 / 64,
  );
  near(
    layerRect.height,
    hostRect.height - 2 * hostBorder,
    'the text layer is as tall as the padding box',
    1 / 64,
  );
  const text: string[] = [];
  let maxError = 0;
  lines.forEach((line, l) => {
    line.runs.forEach((want, r) => {
      const got = measured[l]?.[r];
      if (got === undefined) {
        check(false, `run ${String(l)}.${String(r)} missing`);
        return;
      }
      const wantX = hostRect.left + hostBorder + want.x;
      const wantBaseline = hostRect.top + hostBorder + line.baseline;
      maxError = Math.max(
        maxError,
        Math.abs(got.x - wantX),
        Math.abs(got.baseline - wantBaseline),
      );
      text.push(
        `line ${String(l)} run ${String(r)} (${got.fontFamily}): x ${
          got.x.toFixed(4)
        } want ${wantX.toFixed(4)}, `
          + `baseline ${got.baseline.toFixed(4)} want ${
            wantBaseline.toFixed(4)
          }, ascent-side ${(got.baseline - got.top).toFixed(3)}`,
      );
      near(got.x, wantX, `run ${String(l)}.${String(r)} x`);
      near(
        got.baseline,
        wantBaseline,
        `run ${String(l)}.${String(r)} baseline`,
      );
      near(
        got.width,
        want.width,
        `run ${String(l)}.${String(r)} box width`,
        1 / 64,
      );
      near(
        got.height,
        line.height ?? 0,
        `run ${String(l)}.${String(r)} box height`,
        1 / 64,
      );
      check(
        got.hit,
        `run ${String(l)}.${String(r)} is the element at its middle`,
      );
      check(
        got.id === 20,
        `run ${String(l)}.${String(r)} idOf ${String(got.id)}`,
      );
    });
  });
  const lineBoxes = await evaluate<{ line: number[]; runs: number[][] }[]>(
    `(() => {
    const edges = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom] }
    return [...applier.elementOf(20).querySelectorAll('[l-line]')].map((line) => ({ line: edges(line), runs: [...line.children].map(edges) }))
  })()`,
  );
  check(lineBoxes.length === lines.length, 'one line element per line');
  lineBoxes.forEach(({ line, runs }, l) => {
    const union = [0, 1, 2, 3].map((side) =>
      (side < 2 ? Math.min : Math.max)(...runs.map((run) => run[side] ?? NaN))
    );
    line.forEach((edge, side) => {
      near(
        edge,
        union[side] ?? NaN,
        `line ${String(l)}: the box is the one of its runs, side ${
          String(side)
        }`,
        1 / 64,
      );
    });
  });
  const ascents = new Set(
    measured.flat().map((run) => Math.round((run.baseline - run.top) * 4)),
  );
  check(
    ascents.size >= 3,
    `fonts with different ascents were measured (${[...ascents].join()})`,
  );

  encoder.setText(20, [{
    baseline: 20,
    runs: [{ x: 1, width: 5, text: 'again', style: 'font: 16px Georgia' }],
  }]);
  await apply(encoder.finish());
  check(
    (await evaluate<number>(
      `applier.elementOf(20).firstElementChild.querySelectorAll('[l-run]').length`,
    )) === 1,
    'a later SetText replaces the earlier one',
  );
  encoder.setText(20, [
    {
      baseline: 20,
      height: 20,
      runs: [
        {
          x: 0,
          width: 40,
          text: 'pass',
          style: 'font: 16px Georgia; pointer-events: none',
        },
        { x: 40, width: 40, text: 'hit', style: 'font: 16px Georgia' },
      ],
    },
  ]);
  await apply(encoder.finish());
  check(
    (await evaluate<string>(
      `[...applier.elementOf(20).querySelectorAll('[l-run]')].map((run) => {
      const box = run.getBoundingClientRect()
      return shadow.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === run
    }).join()`,
    )) === 'false,true',
    'a pointer passes through a run whose style is pointer-events: none and hits the other',
  );

  // Lines of one run are the runs themselves: placed, hit and copied as runs of
  // a longer line, and the strut they share scrolls nothing around the text.
  const single = [
    {
      baseline: 40.25,
      height: 48,
      x: 3.5,
      width: 60,
      text: 'Zap',
      style: 'font: 20px Zapfino',
    },
    {
      baseline: 70,
      height: 18,
      x: 0,
      width: 50,
      text: 'mono',
      style: 'font: 12px "Courier New"',
    },
    {
      baseline: 60,
      height: 0.5,
      x: 200,
      width: 30,
      text: 'flat',
      style: 'font: 16px Georgia',
    },
    {
      baseline: 90,
      height: 20,
      x: 7,
      width: 30,
      text: 'pass',
      style: 'font: 16px Georgia; pointer-events: none',
    },
  ];
  encoder.setText(
    20,
    single.map(({ baseline, height, ...run }) => ({
      baseline,
      height,
      runs: [run],
    })),
  );
  encoder.setStyle(20, 'overflow', 'visible');
  await apply(encoder.finish());
  const alone = await evaluate<
    {
      only: boolean;
      runs: {
        x: number;
        baseline: number;
        box: number[];
        hit: boolean;
        id: number | null;
      }[];
      words: string;
      copied: string;
      extent: number[];
      inner: number[];
    }
  >(`(() => {
    const host = applier.elementOf(20), layer = host.firstElementChild
    const origin = layer.getBoundingClientRect()
    const runs = [...layer.children]
    const range = document.createRange()
    range.selectNodeContents(layer)
    const selection = getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    const copied = selection.toString()
    selection.removeAllRanges()
    return {
      only: layer.querySelectorAll('*').length === runs.length && runs.every((run) => run.matches('span[l-run]')),
      runs: runs.map((run) => {
        const glyph = document.createRange()
        glyph.setStart(run.firstChild, 0)
        glyph.setEnd(run.firstChild, 1)
        const x = glyph.getBoundingClientRect().left - origin.left
        const probe = document.createElement('span')
        probe.style.cssText = 'position: static; display: inline-block; width: 0; height: 0; vertical-align: baseline'
        run.append(probe)
        const baseline = probe.getBoundingClientRect().bottom - origin.top
        probe.remove()
        const box = run.getBoundingClientRect()
        return { x, baseline, box: [box.left - origin.left, box.width, box.height], hit: shadow.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === run, id: applier.idOf(run.firstChild) }
      }),
      words: layer.innerText,
      copied,
      extent: [host.scrollWidth, host.scrollHeight],
      inner: [host.clientWidth, host.clientHeight],
    }
  })()`);
  check(alone.only, 'a line of one run is one element');
  single.forEach((want, i) => {
    const got = alone.runs[i]!;
    near(got.x, want.x, `single run ${String(i)} x`);
    near(got.baseline, want.baseline, `single run ${String(i)} baseline`);
    near(got.box[0]!, want.x, `single run ${String(i)} box left`, 1 / 64);
    near(got.box[1]!, want.width, `single run ${String(i)} box width`, 1 / 64);
    near(
      got.box[2]!,
      want.height,
      `single run ${String(i)} box height`,
      1 / 64,
    );
    if (want.height > 1) {
      check(
        got.hit === (want.text !== 'pass'),
        `single run ${String(i)} is hit as its style says`,
      );
    }
    check(got.id === 20, `single run ${String(i)} idOf ${String(got.id)}`);
  });
  same(
    alone.words.split(/\n+/),
    ['Zap', 'mono', 'flat', 'pass'],
    'the words of single runs are in the order of the lines',
  );
  same(
    alone.copied.replace(/\n+/g, ''),
    'Zapmonoflatpass',
    'and so are the selected ones',
  );
  same(alone.extent, alone.inner, 'the strut adds no scrollable overflow');

  // Inline elements: one element per node whatever its lines, nested, its
  // box the content area, its runs a line tall and where they were.
  encoder.create(24, 'inline').setAttribute(24, 'id', 'outer').setInline(
    24,
    20,
  );
  encoder.create(25, 'inline').setAttribute(25, 'id', 'inner').setInline(
    25,
    24,
  );
  const georgia = 'font: 16px Georgia';
  encoder.setText(20, [
    {
      baseline: 30,
      height: 40,
      runs: [
        { x: 0, width: 30, text: 'a', style: georgia, contentHeight: 18 },
        {
          x: 32,
          width: 40,
          text: 'b',
          style: georgia,
          contentHeight: 18,
          inline: 24,
        },
        {
          x: 75,
          width: 20,
          text: 'c',
          style: georgia,
          contentHeight: 18,
          inline: 25,
        },
        {
          x: 95,
          width: 20,
          text: 'd',
          style: georgia,
          contentHeight: 18,
          inline: 24,
        },
      ],
    },
    {
      baseline: 70,
      height: 40,
      runs: [{
        x: 0,
        width: 10,
        text: 'e',
        style: georgia,
        contentHeight: 18,
        inline: 24,
      }],
    },
  ]);
  await apply(encoder.finish());
  const inline = await evaluate<{
    shape: string;
    runs: number[][];
    outer: number[];
    inner: number[];
    ids: (number | null)[];
    unique: number;
    reached: string;
  }>(`(() => {
    const host = applier.elementOf(20)
    const layer = host.firstElementChild
    const origin = layer.getBoundingClientRect()
    const box = (e) => { const r = e.getBoundingClientRect(); return [r.left - origin.left, r.top - origin.top, r.width, r.height] }
    const shape = (e) => e.hasAttribute('l-run') ? e.localName + ':' + e.textContent : e.localName + '(' + [...e.children].map(shape).join() + ')'
    const outer = applier.elementOf(24)
    return {
      shape: [...layer.children].map(shape).join(),
      runs: [...layer.querySelectorAll('[l-run]')].map(box),
      outer: box(outer),
      inner: box(applier.elementOf(25)),
      ids: [outer, applier.elementOf(25), outer.firstElementChild.firstChild, layer.lastElementChild.firstElementChild].map((e) => applier.idOf(e)),
      unique: layer.querySelectorAll('#outer').length,
      reached: outer.textContent + getComputedStyle(outer).userSelect,
    }
  })()`);
  check(
    inline.shape
      === 'div(span:a,span(span:b,span(span:c),span:d)),div(span(span:e))',
    `runs are inside their inline elements: ${inline.shape}`,
  );
  const wanted = [[0, 30], [32, 40], [75, 20], [95, 20], [0, 10]];
  inline.runs.forEach(([x, , width, height], i) => {
    near(x!, wanted[i]![0]!, `inline run ${String(i)} start`, 1 / 64);
    near(width!, wanted[i]![1]!, `inline run ${String(i)} width`, 1 / 64);
    near(height!, 40, `inline run ${String(i)} height`, 1 / 64);
  });
  near(
    inline.runs[1]![1]!,
    inline.runs[0]![1]!,
    'a run in an inline element is level with one outside',
    1 / 64,
  );
  near(
    inline.outer[0]!,
    32,
    'the inline element starts at its first run',
    1 / 64,
  );
  near(inline.outer[2]!, 83, 'and ends at its last', 1 / 64);
  near(inline.outer[3]!, 18, 'and is its font tall', 1 / 64);
  near(
    inline.outer[1]!,
    inline.runs[1]![1]! + 11,
    'centred in the line',
    1 / 64,
  );
  near(inline.inner[0]!, 75, 'a nested element starts at its run', 1 / 64);
  near(inline.inner[2]!, 20, 'and is as wide', 1 / 64);
  check(
    JSON.stringify(inline.ids) === '[24,25,24,24]',
    `idOf inside an inline element: ${JSON.stringify(inline.ids)}`,
  );
  encoder.setStyle(20, 'pointer-events', 'none');
  await apply(encoder.finish());
  same(
    await evaluate(
      `[...applier.elementOf(20).querySelectorAll('[l-run]')].map((run) => getComputedStyle(run).pointerEvents)`,
    ),
    ['none', 'auto', 'auto', 'auto', 'auto'],
    'a run takes the pointer as its text does, one in an inline element by its own style',
  );
  encoder.removeStyle(20, 'pointer-events');
  await apply(encoder.finish());
  check(inline.unique === 1, 'an element over two lines is in the page once');
  check(
    inline.reached === 'bcdtext',
    `the element holds its text and can be selected as its text host can: ${inline.reached}`,
  );
  encoder.setText(20, [{
    baseline: 30,
    height: 40,
    runs: [{ x: 0, width: 30, text: 'a', style: georgia, contentHeight: 18 }],
  }]);
  encoder.destroy(25).destroy(24);
  await apply(encoder.finish());
  check(
    (await evaluate<number>(
      `applier.elementOf(20).querySelectorAll('[l-inline]').length`,
    )) === 0,
    'and leaves with its runs',
  );
  encoder.create(24, 'inline').setInline(24, 20);
  encoder.setText(20, [
    {
      baseline: 30,
      height: 40,
      runs: [
        { x: 0, width: 30, text: 'a', style: georgia, contentHeight: 18 },
        {
          x: 30,
          width: 40,
          text: 'more',
          style: georgia,
          contentHeight: 18,
          inline: 24,
        },
      ],
    },
  ]);
  await apply(encoder.finish());
  near(
    (await rect(24)).width,
    40,
    'the inline element of a truncation marker is shown',
    1 / 64,
  );
  encoder.destroy(24);
  encoder.setText(20, []);
  await apply(encoder.finish());
  check(
    (await evaluate<string>(
      `[...applier.elementOf(20).children].map((e) => applier.idOf(e)).join()`,
    )) === '23',
    'SetText with no lines removes the layer',
  );

  // A loose text: its characters in the host.
  const contents =
    `[...applier.elementOf(20).childNodes].map((node) => node === applier.elementOf(23) ? 'picture' : [node.nodeName, node.textContent, applier.idOf(node.firstChild ?? node)].join())`;
  encoder.setStyle(20, 'font-family', 'Georgia').setStyle(
    20,
    'font-size',
    '20px',
  ).setStyle(20, 'line-height', '30px').setStyle(20, 'text-align', 'end');
  encoder.setLooseText(20, 'one\ntwo three');
  await apply(encoder.finish());
  same(
    await evaluate(contents),
    ['#text,one\ntwo three,20', 'picture'],
    'the characters of a loose text are the host\'s',
  );
  const place = await evaluate<
    {
      rects: number[][];
      host: number[];
      space: string;
      trim: string;
      synthesis: string;
    }
  >(`(() => {
    const host = applier.elementOf(20), range = document.createRange(), s = getComputedStyle(host), box = host.getBoundingClientRect()
    range.selectNodeContents(host.firstChild)
    return { rects: [...range.getClientRects()].map((r) => [r.left, r.right, r.top]), host: [box.left, box.right, box.top], space: s.whiteSpace, trim: s.textSpacingTrim, synthesis: s.fontSynthesis }
  })()`);
  same(
    [place.space, place.trim, place.synthesis],
    ['pre', 'space-all', 'none'],
    'the base of a loose text',
  );
  const right = place.host[1]! - 12;
  near(
    place.rects[0]![1]!,
    right,
    'the first line ends at the content box',
    1 / 32,
  );
  near(place.rects.at(-1)![1]!, right, 'and so does the last', 1 / 32);
  near(
    place.rects.at(-1)![2]! - place.rects[0]![2]!,
    30,
    'a line height apart',
    1 / 64,
  );
  const leakedLoose = await evaluate<string[]>(`(() => {
    const text = applier.elementOf(20), range = document.createRange()
    const read = () => { range.selectNodeContents(text.firstChild); const b = range.getBoundingClientRect(); return [b.left, b.top, b.width, b.height, getComputedStyle(text).color].join() }
    const before = read(), kept = host.style.cssText
    host.style.cssText += '; color: red; font: italic 700 40px/3 Courier; letter-spacing: 5px; word-spacing: 7px; text-transform: uppercase; text-indent: 9px; text-align: center; text-align-last: center; direction: rtl; font-synthesis: weight; white-space: normal'
    const after = read()
    host.style.cssText = kept
    return before === after ? [] : [before, after]
  })()`);
  same(
    leakedLoose,
    [],
    'what the page around the view gives its text moves no loose text',
  );
  await evaluate(`window.characters = applier.elementOf(20).firstChild`);
  encoder.setLooseText(20, 'three');
  await apply(encoder.finish());
  same(
    await evaluate(contents),
    ['#text,three,20', 'picture'],
    'a later SetLooseText replaces the characters',
  );
  same(
    await evaluate(`applier.elementOf(20).firstChild === characters`),
    true,
    'and keeps the text node',
  );

  // Its line ends: a break of the engine's is an element, a line feed of the source a character.
  const source = 'one  two\n three \nfour';
  const inkOf = `(() => {
    const text = applier.elementOf(20), box = text.getBoundingClientRect(), range = document.createRange(), found = []
    for (const node of text.childNodes) for (let i = 0; node.nodeType === 3 && i < node.data.length; i += 1) {
      range.setStart(node, i); range.setEnd(node, i + 1)
      const rect = range.getBoundingClientRect()
      if (node.data[i] === '\\n' || node.data[i] === ' ') continue
      const row = Math.floor((rect.top - box.top) / 30)
      found[row] ??= { text: '', right: 0 }
      found[row].text += node.data[i]
      found[row].right = Math.max(found[row].right, rect.right)
    }
    return found.filter(Boolean)
  })()`;
  const loose =
    `[...applier.elementOf(20).childNodes].slice(0, -1).map((node) => node.nodeType === 3 ? node.data : [node.hasAttribute('l-break') ? 'break' : 'hang', node.textContent])`;
  encoder.setLooseText(20, source, [[3, 2, true], [15, 1, false]]);
  await apply(encoder.finish());
  same(await evaluate(loose), ['one', ['break', '  '], 'two\n three', [
    'hang',
    ' ',
  ], '\nfour'], 'the line ends of a loose text');
  same(
    await evaluate(`applier.elementOf(20).textContent`),
    source,
    'add no character',
  );
  same(
    await evaluate(`applier.elementOf(20).firstChild === characters`),
    true,
    'and keep the first text node',
  );
  const drawn = await evaluate<{ text: string; right: number }[]>(inkOf);
  same(
    drawn.map(({ text }) => text),
    ['one', 'two', 'three', 'four'],
    'its lines',
  );
  for (const { text, right: end } of drawn) {
    near(
      end,
      right,
      `${text} ends at the content box, without the held spaces`,
      1 / 32,
    );
  }
  same(
    await evaluate(
      `[...applier.elementOf(20).querySelectorAll('[l-break], [l-hang]')].map((end) => [applier.idOf(end), end.getBoundingClientRect().width, getComputedStyle(end).pointerEvents])`,
    ),
    [[20, 0, 'auto'], [20, 0, 'auto']],
    'a line end is of its text and has no width',
  );
  // An update writes the nodes that are there; only another number of line ends makes or removes one.
  await evaluate(`(() => {
    window.changes = []
    const changed = (r) => r.type === 'characterData' ? 'data ' + r.target.data : 'nodes +' + r.addedNodes.length + ' -' + r.removedNodes.length
    window.watcher = new MutationObserver((records) => changes.push(...records.map(changed)))
    watcher.observe(applier.elementOf(20), { childList: true, characterData: true, subtree: true })
  })()`);
  encoder.setLooseText(20, 'one  two\n thrice \nfour', [[3, 2, true], [
    16,
    1,
    false,
  ]]);
  await apply(encoder.finish());
  same(
    await evaluate(`changes`),
    ['data two\n thrice'],
    'an update of characters writes one text node',
  );
  encoder.setLooseText(20, 'one two four', [[8, 0, true]]);
  await apply(encoder.finish());
  same(
    await evaluate(loose),
    ['one two ', ['break', ''], 'four'],
    'a break that moves',
  );
  encoder.setLooseText(20, 'one two four');
  await apply(encoder.finish());
  same(
    await evaluate(loose),
    ['one two four'],
    'a text without a line end is one text node',
  );
  encoder.setLooseText(20, 'one two four', [[4, 0, true], [8, 0, true]]);
  await apply(encoder.finish());
  same(await evaluate(loose), [
    'one ',
    ['break', ''],
    'two ',
    ['break', ''],
    'four',
  ], 'a text that has them again');
  await evaluate(`watcher.disconnect()`);
  encoder.removeStyle(20, 'font-family').removeStyle(20, 'font-size')
    .removeStyle(20, 'line-height').removeStyle(20, 'text-align');
  encoder.setText(20, [{
    baseline: 30,
    height: 40,
    runs: [{ x: 0, width: 30, text: 'a', style: georgia, contentHeight: 18 }],
  }]);
  await apply(encoder.finish());
  const form =
    `[applier.elementOf(20).hasAttribute('l-loose'), [...applier.elementOf(20).childNodes].map((node) => node.nodeType === 1 && node.hasAttribute('l-text') ? 'layer' : node.nodeName).join(), getComputedStyle(applier.elementOf(20)).whiteSpace]`;
  same(
    await evaluate(form),
    [false, 'layer,IMG', 'normal'],
    'a SetText leaves nothing of the loose text',
  );
  encoder.setLooseText(20, 'b');
  await apply(encoder.finish());
  same(
    await evaluate(form),
    [true, '#text,IMG', 'pre'],
    'a SetLooseText leaves nothing of the runs',
  );
  encoder.setText(20, []);
  await apply(encoder.finish());
  same(
    await evaluate(form),
    [false, 'IMG', 'normal'],
    'and a SetText with no lines leaves no text',
  );

  // Events.
  encoder.enableEvent(10, 'tap').enableEvent(10, 'tap').enableEvent(
    10,
    'touchstart',
  ).disableEvent(10, 'tap');
  await apply(encoder.finish());
  check(
    JSON.stringify(await evaluate(`listens`))
      === JSON.stringify([[10, 'tap', true], [10, 'touchstart', true], [
        10,
        'tap',
        false,
      ]]),
    `onListen calls: ${JSON.stringify(await evaluate(`listens`))}`,
  );
  check(
    (await evaluate<string[]>(`[...applier.eventsOf(10)]`)).join()
      === 'touchstart',
    'events set',
  );
  encoder.enableEvent(900, 'tap');
  await apply(encoder.finish());
  check(
    (await evaluate<string[]>(`[...applier.eventsOf(900)]`)).join() === 'tap',
    'a listener on a number with no element (an inline-text cut away)',
  );
  encoder.disableEvent(900, 'tap');
  await apply(encoder.finish());
  check(
    (await evaluate<number>(`applier.eventsOf(900).size`)) === 0,
    'and its removal',
  );
  encoder.create(31, 'box').enableEvent(31, 'tap').destroy(31);
  await apply(encoder.finish());
  check(
    (await evaluate<string[]>(`[...applier.eventsOf(31)]`)).join() === 'tap',
    'a destroyed node keeps its listened names until the engine ends them',
  );
  encoder.disableEvent(31, 'tap');
  await apply(encoder.finish());
  check(
    (await evaluate<number>(`applier.eventsOf(31).size`)) === 0
      && JSON.stringify((await evaluate<unknown[]>(`listens`)).at(-1))
        === JSON.stringify([31, 'tap', false]),
    'DisableEvent after Destroy ends the name and reports it',
  );

  // The view itself is named by `NONE`.
  encoder.enableEvent(NONE, 'wheel').disableEvent(NONE, 'wheel');
  await apply(encoder.finish());
  same((await evaluate<unknown[]>(`listens`)).slice(-2), [
    [NONE, 'wheel', true],
    [NONE, 'wheel', false],
  ], 'an event of the whole view');

  // A fixed node.
  encoder.setLayout(12, { x: 4, y: 6, width: 10, height: 10 }, LAYOUT_FIXED);
  await apply(encoder.finish());
  check(
    (await evaluate<string>(`applier.elementOf(12).style.position`))
      === 'fixed',
    'SetLayout with the fixed flag positions the node fixed',
  );
  encoder.setLayout(12, { x: 4, y: 6, width: 10, height: 10 });
  await apply(encoder.finish());
  check(
    (await evaluate<string>(`applier.elementOf(12).style.position`)) === '',
    'and without it, back to the sheet position',
  );
  encoder.setLayout(
    12,
    { x: 4, y: 6, width: 10, height: 10 },
    LAYOUT_SCROLL_EXTENT,
    [10, 250],
  );
  await apply(encoder.finish());
  check(
    (await evaluate<string>(
      `(() => { const e = applier.elementOf(12); e.style.overflowY = 'scroll'; return [e.firstElementChild?.hasAttribute('l-extent'), e.scrollHeight].join() })()`,
    )) === 'true,250',
    'a scroll extent becomes the scrollable height',
  );
  encoder.create(90, 'box').insert(12, 90, null);
  await apply(encoder.finish());
  same(
    await evaluate(
      `(() => { const e = applier.elementOf(12), inner = applier.elementOf(90); return [e.firstElementChild.hasAttribute('l-extent'), e.lastElementChild === inner, applier.scrollerAbove(inner) === e, applier.scrollerAbove(e)] })()`,
    ),
    [true, true, true, null],
    'a child added later goes after the extent element, and the scroller is the one above it',
  );
  await evaluate(`void (applier.elementOf(12).style.overflowY = 'hidden')`);
  check(
    await evaluate<boolean>(
      `applier.scrollerAbove(applier.elementOf(90)) === null`,
    ),
    'a box that only clips is no scroller of what is in it',
  );
  encoder.remove(12, 90).destroy(90);
  await apply(encoder.finish());
  encoder.setLayout(12, { x: 4, y: 6, width: 10, height: 10 });
  await apply(encoder.finish());
  check(
    (await evaluate<number>(
      `applier.elementOf(12).querySelectorAll('[l-extent]').length`,
    )) === 0,
    'and goes when the flag does',
  );

  // The layer above the page: as large as the view, after the page root, no
  // pointer target itself, its entries in their order and clipped to it.
  encoder.create(50, 'box').create(51, 'box').insert(NONE, 51).insert(
    NONE,
    50,
    51,
  );
  encoder.setLayout(50, { x: 700, y: 0, width: 200, height: 50 }).setLayout(
    51,
    { x: 0, y: 0, width: 50, height: 50 },
    LAYOUT_FIXED,
  );
  await apply(encoder.finish());
  same(
    await evaluate(`(() => {
      const layer = applier.elementOf(50).parentElement, r = layer.getBoundingClientRect()
      const page = applier.elementOf(0)
      return [
        layer.parentNode === shadow, page.nextElementSibling === layer, [...layer.children].map((e) => applier.idOf(e)),
        [r.left, r.top, r.width, r.height], applier.idOf(layer),
        applier.idOf(shadow.elementFromPoint(740, 10)), getComputedStyle(layer).overflow === 'clip',
        applier.idOf(shadow.elementFromPoint(10, 10)), applier.idOf(shadow.elementFromPoint(400, 10)),
      ]
    })()`),
    [true, true, [50, 51], [0, 0, 800, 600], null, 50, true, 51, 0],
    'the entries of the layer above the page',
  );
  encoder.remove(NONE, 50).destroy(50).destroy(51);
  await apply(encoder.finish());
  same(
    await evaluate(`[applier.idOf(shadow.elementFromPoint(10, 10))]`),
    [0],
    'an empty layer is hit nowhere',
  );

  await runContainment(encoder);

  // The extent covers the paddings and moves nothing.
  encoder.create(40, 'box').insert(0, 40).create(41, 'box').insert(40, 41);
  encoder.setLayout(
    40,
    { x: 0, y: 0, width: 50, height: 40, padding: [3, 4, 5, 6] },
    LAYOUT_SCROLL_EXTENT,
    [50, 208],
  ).setStyle(40, 'overflow-y', 'scroll');
  encoder.setLayout(41, { x: 6, y: 3, width: 40, height: 200 });
  await apply(encoder.finish());
  same(
    await evaluate(`(() => {
      const e = applier.elementOf(40), box = e.getBoundingClientRect(), inner = applier.elementOf(41).getBoundingClientRect()
      return [e.scrollHeight, e.scrollWidth, inner.left - box.left, inner.top - box.top, e.clientWidth]
    })()`),
    [208, 50, 6, 3, 50],
    'a scroller with paddings scrolls as far as the engine says',
  );
  // The engine's width of a border of whole device pixels reaches the element as sent.
  encoder.setLayout(41, {
    x: 0,
    y: 7,
    width: 40,
    height: 50,
    border: [Math.fround(5.0000005), 2, 2, 0],
  });
  await apply(encoder.finish());
  check(
    (await evaluate<string>(
      `getComputedStyle(applier.elementOf(41)).borderWidth`,
    )) === '5px 2px 2px 0px',
    'a border keeps its whole device pixels',
  );
  encoder.destroy(40).destroy(41);
  await apply(encoder.finish());

  // The scroll ops, each where it stands in the flush (`scroll-check.ts` has
  // what `ts/scroll/` does with them): a scroller tracked at an offset, one
  // moved in the tree, a sticky box among its siblings, a second offset.
  const frames =
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`;
  const scrolled = (id: number): Promise<number> =>
    evaluate<number>(`applier.elementOf(${String(id)}).scrollTop`);
  encoder.create(60, 'box').insert(0, 60).create(61, 'box').insert(60, 61)
    .create(62, 'box').insert(61, 62).create(63, 'box').insert(61, 63);
  encoder.setLayout(60, { x: 0, y: 0, width: 60, height: 60 });
  encoder.setLayout(
    61,
    { x: 0, y: 0, width: 50, height: 40 },
    LAYOUT_SCROLL_EXTENT,
    [50, 400],
  ).setStyle(61, 'overflow-y', 'scroll');
  encoder.setLayout(62, { x: 0, y: 0, width: 50, height: 10 }).setLayout(63, {
    x: 0,
    y: 10,
    width: 50,
    height: 10,
  });
  encoder.setScrollContainer(
    61,
    2,
    scrollContainerWords([0, 30], [50, 40], [50, 400], 2 | 4 | 8),
  );
  encoder.raw(ScrollOpcode.SetSticky, [
    63,
    1,
    f32(0),
    0,
    0,
    0,
    ...[0, 10, 50, 10, 0, 0, 50, 400].map(f32),
  ]);
  await apply(encoder.finish());
  await evaluate(frames);
  const places =
    `[62, 63].map((id) => applier.elementOf(id).getBoundingClientRect().top - applier.elementOf(61).getBoundingClientRect().top)`;
  same(
    [await scrolled(61), await evaluate(places)],
    [30, [-30, 0]],
    'a tracked scroller opens at its offset, and the sticky box in it sticks',
  );
  same(
    [
      await evaluate(`reports.length`),
      await evaluate(
        `getComputedStyle(applier.elementOf(62)).touchAction`,
      ),
    ],
    [0, 'pan-x pinch-zoom'],
    'a written offset is not reported, and the browser pans the other axis',
  );
  encoder.create(64, 'box').insert(0, 64).setLayout(64, {
    x: 0,
    y: 0,
    width: 60,
    height: 60,
  });
  encoder.insert(64, 61).remove(61, 62).insert(61, 62, 63);
  await apply(encoder.finish());
  same(
    [
      await scrolled(61),
      await evaluate(places),
      await evaluate(
        `[...applier.elementOf(61).children].map((e) => [e, e.firstElementChild].map((e) => e === null ? null : applier.idOf(e)))`,
      ),
    ],
    [30, [-30, 0], [[61, null], [62, null], [61, 63]]],
    'a scroller that moves in the tree keeps its offset, and a sticky box its place among its siblings',
  );
  // Command 1 puts node 61 at (0, 100).
  encoder.raw(ScrollOpcode.ScrollCommand, [
    61,
    1,
    1,
    f32(0),
    f32(100),
    0,
  ]).raw(
    ScrollOpcode.ClearSticky,
    [63],
  ).setLayout(63, { x: 0, y: 110, width: 50, height: 10 });
  await apply(encoder.finish());
  await evaluate(frames);
  same(
    [
      await scrolled(61),
      await evaluate(places),
      await evaluate(
        `[...applier.elementOf(61).children].map((e) => applier.idOf(e))`,
      ),
    ],
    [100, [-100, 10], [61, 62, 63]],
    'an offset is written, and a released box is where the engine puts it',
  );
  encoder.setLayout(
    61,
    { x: 0, y: 0, width: 50, height: 40 },
    LAYOUT_SCROLL_EXTENT,
    [50, 500],
  ).setScrollContainer(
    61,
    2,
    scrollContainerWords([0, 100], [50, 40], [50, 500], 2 | 4 | 8),
  );
  await apply(encoder.finish());
  await evaluate(frames);
  same(
    await evaluate(`reports`),
    [[1]],
    'the command is confirmed without a report, and a scroller whose content grew reports nothing',
  );
  await evaluate(`void (machineCalls.length = 0)`);
  encoder.setLayout(64, { x: 0, y: 0, width: 70, height: 60 });
  await apply(encoder.finish());
  same(
    await evaluate(`machineCalls`),
    [],
    'a flush with nothing for the scroll machine does not call it',
  );
  encoder.insert(60, 61);
  await apply(encoder.finish());
  same(
    [await scrolled(61), await evaluate(`machineCalls`)],
    [100, ['offset']],
    'a flush that only moves a scroller asks for its offset and writes it back',
  );
  same(
    await evaluate(
      `(() => { machineCalls.length = 0; const driver = new ScrollDriver(shadow, 1, () => {}); driver.afterFlush(); driver.dispose(); return machineCalls })()`,
    ),
    [],
    'a view without a scroll container calls no machine',
  );
  encoder.destroy(60).destroy(64).destroy(61).destroy(62).destroy(63);
  await apply(encoder.finish());

  // Errors.
  const unknown = new Encoder();
  unknown.create(1, 'box').insert(1, 77);
  const error = await evaluate<
    { name: string; opcode: number; id: number } | null
  >(
    `tryFlush(freshApplier(), ${JSON.stringify(base64(unknown.finish()))})`,
  );
  check(
    error?.name === 'UiOpProtocolError' && error.opcode === 2
      && error.id === 77,
    `unknown id error: ${JSON.stringify(error)}`,
  );
  const skipped = new Encoder();
  skipped.sequence = 1;
  const sequenceError = await evaluate<
    { name: string; expected: number; received: number } | null
  >(
    `tryFlush(freshApplier(), ${JSON.stringify(base64(skipped.finish()))})`,
  );
  check(
    sequenceError?.name === 'UiOpSequenceError' && sequenceError.expected === 0
      && sequenceError.received === 1,
    `skipped flush error: ${JSON.stringify(sequenceError)}`,
  );

  // Dispose: the page root leaves, the rest of the container stays.
  await evaluate(`applier.dispose()`);
  check(
    (await evaluate<string>(
      `[...shadow.children].map((e) => e.id || e.tagName).join()`,
    )) === 'sentinel',
    'dispose removes only the page root and the layer above it',
  );

  console.log(geometry.join('\n'));
  console.log(text.join('\n'));
  console.log(`largest text error: ${maxError.toFixed(4)} px`);
}

await runCheckPage({
  name: 'applier check',
  needs: ['applier.js'],
  html: page,
  run,
});
