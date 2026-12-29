// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Scroll-driven animations of a card in a real Chrome: the engine gives them
// to the browser (`src/engine/animation.rs`), which samples them in the frame
// that draws the offset.
//
//   pnpm turbo build --filter @lynx-js/web-core-wasm
//   node scripts/progress-animations-check.ts [--chrome <path>]
//
// The card is `web-core-wasm-progress`, opened twice: as it is, and with
// `ScrollTimeline` and `ViewTimeline` taken from the page, where the engine
// computes every value. The second is what the first is compared with, so the
// expected values are the engine's.
//
// At rest: the values of both at the same offsets, for the items of a
// `coverflow` swiper; of a circular one, over more than a period, whose items
// `ts/scroll/circular.ts` moves by a margin; for an item that snaps, a sticky
// one (`ts/scroll/sticky.ts`) and one on a `scroll()` timeline. A finger that
// stays down keeps a scroller at an offset between its snap positions; the
// values are read once the page has that offset. An element with an animation on
// the clock too has both in the browser, and both in the engine where the
// timelines are missing.
//
// In motion: every frame of a fling is read, and each value is compared with
// the value at rest for the offset of that same frame, for the items in the
// scrollport. The lag of a run is, over its moving frames, how many frames ago
// the scroller stood where the values belong.
//
// A frame is read where it is laid out and no script of it is left to run, in
// the callback of a `ResizeObserver`. In a task after the frame, the page may
// have applied another flush: the offset read there is the next frame's, and
// the browser samples its timelines for that only as it makes the next frame.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  check,
  evaluate,
  lynxViewTag,
  type Point,
  runCheckPage,
  same,
  session,
  swipe,
  touch,
  waitFor,
} from './chrome-check.ts';

const CARD = 'web-core-wasm-progress';
const bundle = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  `../../web-core-wasm-fixtures/dist/${CARD}/${CARD}.web-${CARD}.bundle`,
);
if (!existsSync(bundle)) {
  throw new Error(
    'the card is missing: run `pnpm turbo build --filter @lynx-js/web-core-wasm-fixtures` first',
  );
}

/** Stylo solves a Bezier easing to 1/200 of its input, which turns an item by up to half a degree. */
const NEAR = 0.01;
const NEAR_PX = 0.6;

type Value = [opacity: string, transform: string];

interface Frame {
  offset: number;
  values: Value[];
  /** Which of them stood in the scrollport. */
  seen: boolean[];
}

const pageScript = String.raw`
import '/dist/client/index.js'
const { ScrollTimeline, ViewTimeline } = window
window.errors = []
window.openCard = (capable) => {
  document.querySelector('${lynxViewTag}')?.remove()
  if (capable) Object.assign(window, { ScrollTimeline, ViewTimeline })
  else { delete window.ScrollTimeline; delete window.ViewTimeline }
  const view = document.createElement('${lynxViewTag}')
  view.addEventListener('error', (event) => errors.push(String(event.detail?.error?.stack ?? event.detail?.error)))
  view.url = '/card.web.bundle'
  document.body.append(view)
}
const root = () => document.querySelector('${lynxViewTag}').shadowRoot
window.shown = () => root()?.querySelector('#ticking') != null && itemsOf('circle').length === 5
const scrolls = (element) => ['scroll', 'auto'].some((value) => getComputedStyle(element).overflowX === value || getComputedStyle(element).overflowY === value)
window.scrollerOf = (id) => { const host = root().querySelector('#' + id); return [host, ...host.querySelectorAll('*')].find(scrolls) }
window.itemsOf = (id) => {
  const host = root()?.querySelector('#' + id)
  return host == null ? [] : [...scrollerOf(id).children].filter((element) => !element.hasAttribute('l-extent') && element.style.visibility !== 'hidden')
}
window.elementsOf = (what) => what === 'cover' || what === 'circle' ? itemsOf(what) : [root().querySelector('#' + what)]
// By the style: an item that is turned or moved overflows on the other axis too.
const side = (scroller) => ['scroll', 'auto'].includes(getComputedStyle(scroller).overflowX) ? 'left' : 'top'
const at = (scroller) => side(scroller) === 'left' ? scroller.scrollLeft : scroller.scrollTop
const read = (elements) => elements.map((element) => { const style = getComputedStyle(element); return [style.opacity, style.transform] })
const probe = document.createElement('div')
probe.style.cssText = 'position:absolute;visibility:hidden;width:1px;height:1px'
document.body.append(probe)
let atEnd
new ResizeObserver(() => { atEnd?.(); atEnd = undefined }).observe(probe)
// What \`get\` reads in the next frame, as that frame is drawn.
const inFrame = (get) => new Promise((resolve) => requestAnimationFrame(() => {
  probe.style.width = probe.style.width === '1px' ? '2px' : '1px'
  atEnd = () => resolve(get())
}))
window.offsetOf = (id) => at(scrollerOf(id))
// The values of \`what\` once they are the same for three frames.
window.still = async (what) => {
  let before = '', still = 0
  for (let frames = 0; frames < 120 && still < 2; frames += 1) {
    const now = await inFrame(() => JSON.stringify(read(elementsOf(what))))
    still = now === before ? still + 1 : 0
    before = now
  }
  return JSON.parse(before)
}
// Until the scroller has stood still for 30 frames.
window.settled = async (id) => {
  for (let still = 0, before; still < 30;) {
    const now = await inFrame(() => offsetOf(id))
    still = now === before ? still + 1 : 0
    before = now
  }
}
// Every frame until the scroller has moved and stood still for 60 of them.
window.record = (id, what) => {
  const scroller = scrollerOf(id), elements = elementsOf(what), frames = []
  window.recorded = (async () => {
    for (let still = 0, moved = false; !moved || still < 60;) {
      const frame = await inFrame(() => {
        const offset = at(scroller)
        const seen = elements.map((element) => element.offsetLeft < offset + scroller.clientWidth && element.offsetLeft + element.offsetWidth > offset)
        return { offset, values: read(elements), seen }
      })
      still = frames.at(-1)?.offset === frame.offset ? still + 1 : 0
      moved ||= frames.length > 0 && still === 0
      frames.push(frame)
    }
    return frames
  })()
}
window.middle = (id) => { const { left, top, width, height } = scrollerOf(id).getBoundingClientRect(); return { x: left + width / 2, y: top + height / 2 } }
window.ready = true
`;

const page = `<!doctype html>
<html><head><meta charset="utf-8">
<style>body { margin: 0 } ${lynxViewTag} { position: absolute; left: 1100px; top: 450px; width: 400px; height: 500px }</style>
</head>
<body><script type="module">${pageScript}</script></body></html>`;

function numbers(transform: string): number[] {
  const matrix = /^matrix(3d)?\((.*)\)$/.exec(transform);
  const values = matrix?.[2]!.split(',').map(Number) ?? [1, 0, 0, 1, 0, 0];
  if (matrix?.[1] !== undefined) return values;
  const [a, b, c, d, e, f] = values as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  return [a, b, 0, 0, c, d, 0, 0, 0, 0, 1, 0, e, f, 0, 1];
}

/** How far apart two values are, in units of what is allowed. */
function apart(left: Value, right: Value): number {
  const opacity = Math.abs(Number(left[0]) - Number(right[0])) / NEAR;
  const [a, b] = [numbers(left[1]), numbers(right[1])];
  return Math.max(
    opacity,
    ...a.map((value, index) =>
      Math.abs(value - b[index]!) / (index >= 12 ? NEAR_PX : NEAR)
    ),
  );
}

const equal = (left: Value[], right: Value[], seen?: boolean[]): boolean =>
  left.length === right.length
  && left.every((value, index) =>
    seen?.[index] === false || apart(value, right[index]!) <= 1
  );

async function open(capable: boolean): Promise<void> {
  await evaluate(`openCard(${String(capable)})`);
  await waitFor(
    `shown()`,
    `the card, ${capable ? 'with' : 'without'} progress timelines`,
  );
}

const REST: [id: string, what: string, offsets: number[]][] = [
  ['cover', 'cover', [0, 75, 150, 211, 300, 640, 900, 1200]],
  ['circle', 'circle', [0, 40, 150, 301, 740, 1120, 1340, 1499, 1700]],
  ['list', 'turn', [0, 37, 100, 150, 179, 260]],
  ['list', 'stick', [0, 60, 150, 170, 230, 300, 380, 420]],
  ['list', 'reveal', [0, 90, 200, 420]],
];

const key = (what: string, offset: number): string =>
  `${what} at ${String(offset)}`;

/** How far a finger goes before it drags. */
const SLOP = 8;
/** How long a finger rests before it lifts, in ms: longer than what the speed of a release is read from, so it flings nothing. */
const REST_MS = 250;
/** The offsets of the circular one stay under this. */
const PERIOD = 900;
/** The largest offset of the others. */
const END: Record<string, number> = { cover: 720, list: 620 };

/** Takes the scroller through `offsets` with one finger that stays down, and gives the values of `what` at each. `offsets` go on over the seam of a circular one. */
async function hold(
  id: string,
  what: string,
  offsets: number[],
): Promise<Value[][]> {
  const from = await evaluate<Point>(`middle(${JSON.stringify(id)})`);
  const start = await evaluate<number>(`offsetOf(${JSON.stringify(id)})`);
  const across = id !== 'list';
  const values: Value[][] = [];
  await touch('touchStart', [from]);
  let slop: number | undefined;
  for (const offset of offsets) {
    const by = offset - start;
    if (by === 0 && slop === undefined) {
      values.push(await evaluate(`still(${JSON.stringify(what)})`));
      continue;
    }
    slop ??= Math.sign(by) * SLOP;
    const travel = by + slop;
    await touch('touchMove', [
      across
        ? { x: from.x - travel, y: from.y }
        : { x: from.x, y: from.y - travel },
    ]);
    const there = id === 'circle'
      ? offset % PERIOD
      : Math.min(offset, END[id]!);
    await waitFor(
      `offsetOf(${JSON.stringify(id)}) === ${String(there)}`,
      `${id} at ${String(there)}`,
    );
    values.push(await evaluate(`still(${JSON.stringify(what)})`));
  }
  await new Promise((resolve) => setTimeout(resolve, REST_MS));
  await touch('touchEnd', []);
  await evaluate(`settled(${JSON.stringify(id)})`);
  return values;
}

/** Where each stands at first; the circular one has its first item in the middle, over the seam of its period. */
const HOME: Record<string, number> = { cover: 0, circle: 840, list: 0 };

/** Back to where every case starts. */
async function home(id: string, what: string): Promise<void> {
  const start = HOME[id]!;
  await hold(id, what, [start]);
  same(
    await evaluate(`offsetOf(${JSON.stringify(id)})`),
    start,
    `${id} back at its start`,
  );
}

async function rest(): Promise<Map<string, Value[]>> {
  const values = new Map<string, Value[]>();
  for (const [id, what, offsets] of REST) {
    const held = await hold(id, what, offsets);
    offsets.forEach((offset, i) => values.set(key(what, offset), held[i]!));
    await home(id, what);
  }
  return values;
}

interface Lag {
  moving: number;
  late: number;
  worst: number;
}

/** The lag, in frames, of the values of a fling of `id`. */
async function lag(id: string): Promise<Lag> {
  const name = JSON.stringify(id);
  const from = await evaluate<Point>(`middle(${name})`);
  await evaluate(`void record(${name}, ${name})`);
  await swipe(from.x, from.y, -300, 0, 1500);
  const frames = await evaluate<Frame[]>(`recorded`);
  await home(id, id);
  const offsets = [...new Set(frames.map(({ offset }) => offset))].sort((
    a,
    b,
  ) => a - b);
  const held = await hold(id, id, offsets);
  const belongs = new Map(offsets.map((offset, i) => [offset, held[i]!]));
  await home(id, id);
  let [moving, late, worst] = [0, 0, 0];
  frames.forEach(({ offset, values, seen }, index) => {
    if (index === 0 || offset === frames[index - 1]!.offset) return;
    moving += 1;
    if (equal(values, belongs.get(offset)!, seen)) return;
    late += 1;
    let behind = 1;
    while (
      behind < index
      && !equal(values, belongs.get(frames[index - behind]!.offset)!, seen)
    ) behind += 1;
    worst = Math.max(worst, behind);
  });
  return { moving, late, worst };
}

const animated = (what: string): Promise<number[]> =>
  evaluate(
    `elementsOf(${
      JSON.stringify(what)
    }).map((element) => element.getAnimations().length)`,
  );

await runCheckPage({
  name: 'progress animations check',
  needs: [
    'client/index.js',
    'engine-worker/index.js',
    'background/index.js',
    'engine/web_core_wasm.js',
    'engine/web_core_wasm_bg.wasm',
  ],
  html: page,
  metrics: { width: 2600, height: 1400 },
  serve: (
    url,
  ) => (url.pathname === '/card.web.bundle' ? { file: bundle } : undefined),
  async run() {
    await session.send('Emulation.setTouchEmulationEnabled', {
      enabled: true,
      maxTouchPoints: 1,
    });
    await open(false);
    for (
      const what of ['cover', 'circle', 'turn', 'stick', 'reveal', 'ticking']
    ) {
      check(
        (await animated(what)).every((count) => count === 0),
        `without the timelines ${what} is the engine's`,
      );
    }
    const expected = await rest();
    const before = {
      cover: await lag('cover'),
      circle: await lag('circle'),
    };

    await open(true);
    for (const what of ['cover', 'circle', 'turn', 'stick', 'reveal']) {
      check(
        (await animated(what)).every((count) => count === 1),
        `${what} runs in the browser`,
      );
    }
    same(
      await animated('ticking'),
      [2],
      'an element with an animation on the clock runs both in the browser',
    );
    same(
      await evaluate(
        `(() => { const [turn] = elementsOf('turn'); return [turn.style.transform !== '', getComputedStyle(turn).scrollSnapAlign] })()`,
      ),
      [true, 'none'],
      'the snapping item states a transform, and the browser is told of no snapping',
    );
    check(
      await evaluate(
        `elementsOf('stick')[0].parentElement.hasAttribute('l-sticky')`,
      ),
      'the sticky box is in its wrapper',
    );
    for (const [name, values] of await rest()) {
      check(
        equal(values, expected.get(name)!),
        `${name}: ${JSON.stringify(values)} vs the engine's ${
          JSON.stringify(expected.get(name))
        }`,
      );
    }
    const after = {
      cover: await lag('cover'),
      circle: await lag('circle'),
    };
    for (const id of ['cover', 'circle'] as const) {
      check(
        after[id].moving > 5 && after[id].late === 0,
        `every frame of ${id} has the value of its own offset: ${
          JSON.stringify(after[id])
        }`,
      );
    }
    console.log(
      `frames whose value was late, and by how many frames at most, engine: ${
        JSON.stringify(before)
      }, browser: ${JSON.stringify(after)}`,
    );
    same(await evaluate('errors'), [], 'no view reported an error');
  },
});
