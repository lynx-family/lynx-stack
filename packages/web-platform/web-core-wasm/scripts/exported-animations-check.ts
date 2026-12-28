// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `ts/runtime/exported-animations.ts` in a real Chrome, over descriptions
// the engine wrote (`web-core-engine/tests/fixtures/composite_animations.json`,
// kept current by a test of `web-core-engine/src/style/composite_animations`)
// with the `opacity` and `transform` it computes at later instants and
// scroll offsets.
//
//   pnpm turbo build --filter @lynx-js/web-core-wasm
//   node scripts/exported-animations-check.ts [--chrome <path>]
//
// Each description plays on the boxes the Rust test laid out (a 120x40 box,
// in a 200x200 scroller between two 400px boxes where it scrolls). A clock
// case is read by moving the starts so that the current frame is the
// sampled instant; the value is the browser's computed one, and the expected
// text goes through the browser on a twin box, so both sides are matrices.
// A Bezier easing gets a wider margin: stylo solves the curve to
// 1/(200 * duration) of its input, up to 0.6 px of a 60 px move over 1 s.
//
// Then what only a browser has: the value in the first frame of an animation
// that began in the past; the values before, at and after a replacement and
// after the end; an element that is moved, whose animation starts again and
// whose transition is over; the step at a transition reversed in flight, by a
// Worker that stands for the engine, on an idle page and on one busy for 50 ms
// of every 100; the animations of `Element.animate`
// (`ts/runtime/element-animations.ts`), which stay over a set that comes after
// them; a pause and its end; and the frames presented while the page's main
// thread is blocked, from Chrome's trace, for an exported set and, as the
// control, for the same animation under an `!important` inline value.
//
// The step is what the replacement adds to the motion between two frames 1/60
// s apart: the compositor shows the old curve up to the frame before.

import { readFileSync } from 'node:fs';

import type {
  ExportedAnimations,
  ExportedEffect,
} from '../ts/runtime/exported-animations.ts';
import type { ElementAnimations } from '../ts/runtime/element-animations.ts';
import {
  check,
  evaluate,
  runCheckPage,
  same,
  session,
} from './chrome-check.ts';

interface Sample {
  at?: number;
  offset?: number;
  opacity: string;
  transform: string;
}

interface Case {
  name: string;
  now: number;
  effects: ExportedEffect[];
  samples: Sample[];
}

declare const box: HTMLElement;
declare const twin: HTMLElement;
declare const scroller: HTMLElement;
declare const scrolled: HTMLElement;
declare const Exported: typeof ExportedAnimations;
declare const Scripted: typeof ElementAnimations;
/** `effects` with the start of each running one moved by `by` ms. */
declare const startedBy: (
  effects: ExportedEffect[],
  by: number,
) => ExportedEffect[];

const cases = JSON.parse(
  readFileSync(
    new URL(
      '../../web-core-engine/tests/fixtures/composite_animations.json',
      import.meta.url,
    ),
    'utf8',
  ),
  (
    key,
    value: unknown,
  ) => (key === 'iterations' && value === null ? Infinity : value),
) as Case[];

const page = `<!doctype html>
<html><head><meta charset="utf-8"><style>
body { margin: 0 }
.box { width: 120px; height: 40px; background: teal }
#scroller { width: 200px; height: 200px; overflow: scroll; scrollbar-width: none }
.tail { height: 400px }
#box { position: absolute; left: 300px; top: 100px }
#twin { visibility: hidden }
</style></head>
<body>
<div id="scroller"><div class="tail"></div><div id="scrolled" class="box"></div><div class="tail"></div></div>
<div id="box" class="box"></div>
<div id="twin" class="box"></div>
<script type="module">
import { ExportedAnimations, progressTimelines } from '/dist/runtime/exported-animations.js'
import { ElementAnimations } from '/dist/runtime/element-animations.js'
globalThis.Exported = ExportedAnimations
globalThis.Scripted = ElementAnimations
globalThis.startedBy = (effects, by) => effects.map((effect) =>
  effect.timeline.type === 'running' ? { ...effect, timeline: { ...effect.timeline, startTime: effect.timeline.startTime + by } } : effect)
globalThis.capabilities = progressTimelines()
globalThis.ready = true
</script>
</body></html>`;

function inPage<A extends unknown[], R>(
  body: (...values: A) => R,
  ...values: A
): Promise<Awaited<R>> {
  const literal = JSON.stringify(
    values,
    (_, value: unknown) => (value === Infinity ? '\u0000inf' : value),
  ).replaceAll(
    '"\\u0000inf"',
    'Infinity',
  );
  return evaluate(`(${body.toString()})(...${literal})`);
}

/** How far the played value lies from the engine's: opacity, and the matrix's largest entry. */
async function play(
  effects: ExportedEffect[],
  samples: Sample[],
): Promise<{ opacity: number; transform: number }[]> {
  return inPage(
    async (effects, samples) => {
      const nextFrame = () =>
        new Promise((resolve) => requestAnimationFrame(resolve));
      const deviations: { opacity: number; transform: number }[] = [];
      const scrolls = samples[0]!.offset !== undefined;
      const element = scrolls ? scrolled : box;
      const elementOf = (node: number) => (node === 1 ? scroller : element);
      let animations: ExportedAnimations | undefined;
      for (const { at, offset, opacity, transform } of samples) {
        await nextFrame();
        if (offset !== undefined) scroller.scrollTop = offset;
        if (offset === undefined || animations === undefined) {
          animations?.dispose();
          animations = new Exported(elementOf);
          animations.replace({
            node: 2,
            effects: offset === undefined
              ? startedBy(effects, Number(document.timeline.currentTime) - at!)
              : effects,
          });
        }
        if (offset !== undefined) {
          await nextFrame();
          await nextFrame();
        }
        twin.style.transform = transform;
        const style = getComputedStyle(element);
        const played = new DOMMatrix(style.transform).toFloat64Array();
        const expected = new DOMMatrix(getComputedStyle(twin).transform)
          .toFloat64Array();
        deviations.push({
          opacity: Math.abs(Number(style.opacity) - Number(opacity)),
          transform: Math.max(
            ...played.map((value, index) => Math.abs(value - expected[index]!)),
          ),
        });
      }
      animations?.dispose();
      return deviations;
    },
    effects,
    samples,
  );
}

async function checkValues(): Promise<void> {
  const worst = {
    exact: { opacity: 0, transform: 0 },
    eased: { opacity: 0, transform: 0 },
  };
  for (const { name, effects, samples } of cases) {
    // An unfilled delay shows the element's own value, which the engine wrote.
    const own = name.includes('unfilled') ? samples[0]!.opacity : '';
    await inPage((own) => void (box.style.opacity = own), own);
    const deviations = await play(effects, samples);
    deviations.forEach(({ opacity, transform }, index) => {
      const sample = samples[index]!;
      const where = `${name} at ${String(sample.at ?? sample.offset)}`;
      const eased = /"easing":"(ease|cubic)/.test(JSON.stringify(effects));
      const most = eased ? worst.eased : worst.exact;
      check(
        opacity < (eased ? 0.02 : 1e-3),
        `${where}: opacity off by ${String(opacity)}`,
      );
      check(
        transform < (eased ? 1 : 1e-2),
        `${where}: transform off by ${String(transform)}`,
      );
      most.opacity = Math.max(most.opacity, opacity);
      most.transform = Math.max(most.transform, transform);
    });
    await inPage(() => void (box.style.opacity = ''));
  }
  const text = (
    { opacity, transform }: { opacity: number; transform: number },
  ) =>
    `${opacity.toExponential(1)} of opacity and ${
      transform.toExponential(1)
    } px (or matrix entry)`;
  console.log(
    `  ${String(cases.length)} descriptions, at most off by: linear and steps ${
      text(worst.exact)
    }; `
      + `with a Bezier easing ${text(worst.eased)}`,
  );
}

const linear = (
  from: string,
  to: string,
  startTime: number,
  extra: object = {},
): ExportedEffect => ({
  timeline: { type: 'running', startTime },
  timing: {
    duration: 500,
    delay: 0,
    iterations: 1,
    direction: 'normal',
    fill: 'both',
    easing: 'linear',
    ...extra,
  },
  tracks: [
    {
      property: 'transform',
      keyframes: [
        { offset: 0, easing: 'linear', value: `translateX(${from})` },
        { offset: 1, easing: 'linear', value: `translateX(${to})` },
      ],
    },
  ],
});

async function checkFirstFrame(): Promise<void> {
  const errors = await inPage(async (effect) => {
    const errors: number[] = [];
    for (let turn = 0; turn < 10; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 7 * turn));
      const animations = new Exported(() => box);
      const start = performance.now() - 100;
      animations.replace({
        node: 1,
        effects: [
          { ...effect, timeline: { type: 'running', startTime: start } },
          {
            ...effect,
            timeline: { type: 'running', startTime: start },
            tracks: [
              {
                property: 'opacity',
                keyframes: [
                  { offset: 0, easing: 'linear', value: '0' },
                  { offset: 1, easing: 'linear', value: '1' },
                ],
              },
            ],
          },
        ],
      });
      const now = await new Promise<number>((resolve) =>
        requestAnimationFrame(resolve)
      );
      const style = getComputedStyle(box);
      const progress = (now - start) / 500;
      errors.push(
        Math.abs(new DOMMatrix(style.transform).e - progress * 60),
        60 * Math.abs(Number(style.opacity) - progress),
      );
      animations.dispose();
    }
    return errors;
  }, linear('0px', '60px', 0));
  const worst = Math.max(...errors);
  check(
    worst < 0.05,
    `the first frame of a started animation is off by ${String(worst)} px`,
  );
  console.log(
    `  the first frame after a start 100 ms in the past: at most ${
      worst.toExponential(1)
    } px off`,
  );
}

/** The value in the first frame after `replace`, on a scroller that already stands at the offset. */
async function checkFirstProgressFrame(): Promise<void> {
  for (const type of ['scroll', 'view']) {
    const { name, effects, samples } = cases.find(({ effects }) =>
      effects[0]!.timeline.type === type
    )!;
    const sample = samples[2]!;
    const off = await inPage(
      async (effects, offset, transform) => {
        const nextFrame = () =>
          new Promise((resolve) => requestAnimationFrame(resolve));
        scroller.scrollTop = offset;
        await nextFrame();
        await nextFrame();
        const animations = new Exported((
          node,
        ) => (node === 1 ? scroller : scrolled));
        animations.replace({ node: 2, effects });
        await nextFrame();
        twin.style.transform = transform;
        const [played, expected] = [scrolled, twin].map((element) =>
          new DOMMatrix(getComputedStyle(element).transform).toFloat64Array()
        );
        animations.dispose();
        return Math.max(
          ...played!.map((value, index) => Math.abs(value - expected![index]!)),
        );
      },
      effects,
      sample.offset!,
      sample.transform,
    );
    check(off < 1e-2, `${name}: the first frame is off by ${String(off)}`);
  }
}

async function checkReplacement(): Promise<void> {
  const seen = await inPage(
    async (first, second) => {
      const x = () => new DOMMatrix(getComputedStyle(box).transform).e;
      const nextFrame = () =>
        new Promise<number>((resolve) => requestAnimationFrame(resolve));
      const animations = new Exported(() => box);
      const now = await nextFrame();
      animations.replace({
        node: 1,
        effects: [{
          ...first,
          timeline: { type: 'running', startTime: now - 250 },
        }],
      });
      const before = x();
      // What a flush does: the ops, then the set, in one task.
      box.style.transform = 'translateX(7px)';
      animations.replace({
        node: 1,
        effects: [{ ...second, timeline: { type: 'running', startTime: now } }],
      });
      const after = x();
      box.style.transform = 'translateX(9px)';
      animations.replace({ node: 1, effects: [] });
      const handedBack = x();
      const none = box.getAnimations().length;
      // An unfilled animation that ended: the last value until the next flush.
      animations.replace({
        node: 1,
        effects: [{
          ...first,
          timing: { ...first.timing, fill: 'none' },
          timeline: { type: 'running', startTime: now - 9000 },
        }],
      });
      await nextFrame();
      await nextFrame();
      const ended = x();
      animations.replace({ node: 1, effects: [first] });
      const element = box;
      element.remove();
      animations.afterFlush();
      const gone = element.getAnimations().length;
      document.body.append(element);
      box.style.transform = '';
      animations.dispose();
      return { before, after, handedBack, none, ended, gone };
    },
    linear('0px', '60px', 0),
    linear('30px', '0px', 0),
  );
  same(seen, {
    before: 30,
    after: 30,
    handedBack: 9,
    none: 0,
    ended: 60,
    gone: 0,
  }, 'a replacement in one task');
}

/** The two flushes of a move (`src/engine/tests/animation.rs`): the set ends with the first value, and a frame later one with a new start comes. */
async function checkMove(): Promise<void> {
  const seen = await inPage(async (effect) => {
    const x = () => new DOMMatrix(getComputedStyle(box).transform).e;
    const nextFrame = () =>
      new Promise<number>((resolve) => requestAnimationFrame(resolve));
    const animations = new Exported(() => box);
    const start = (startTime: number) => {
      animations.replace({
        node: 1,
        effects: [{ ...effect, timeline: { type: 'running', startTime } }],
      });
    };
    const move = (value: string) => {
      document.body.insertBefore(box, scroller);
      box.style.transform = value;
      animations.replace({ node: 1, effects: [] });
      return [x(), box.getAnimations().length];
    };
    start((await nextFrame()) - 250);
    const before = x();
    const moved = move('translateX(0px)');
    const now = await nextFrame();
    start(now);
    const again = box.getAnimations().map((
      { currentTime, playState },
    ) => [currentTime, playState]);
    const first = x();
    const later = (await nextFrame()) - now;
    const follows = Math.abs(x() - (later * 60) / 500) < 0.05;
    const cancelled = move('translateX(60px)');
    box.style.transform = '';
    document.body.insertBefore(box, twin);
    animations.dispose();
    return { before, moved, again, first, follows, cancelled };
  }, linear('0px', '60px', 0));
  same(
    seen,
    {
      before: 30,
      moved: [0, 0],
      again: [[0, 'running']],
      first: 0,
      follows: true,
      cancelled: [60, 0],
    },
    'an animation and a transition of an element that is moved',
  );
}

async function checkHeld(): Promise<void> {
  const seen = await inPage(async (effect) => {
    const x = () =>
      Math.round(new DOMMatrix(getComputedStyle(box).transform).e * 100) / 100;
    const sleep = (ms: number) =>
      new Promise((resolve) => setTimeout(resolve, ms));
    const animations = new Exported(() => box);
    animations.replace({
      node: 1,
      effects: [{ ...effect, timeline: { type: 'held', localTime: 125 } }],
    });
    const state = box.getAnimations()[0]!.playState;
    await sleep(50);
    const held = x();
    animations.replace({
      node: 1,
      effects: [{
        ...effect,
        timeline: { type: 'running', startTime: performance.now() - 9000 },
      }],
    });
    const resumed = x();
    animations.dispose();
    return { state, held, resumed };
  }, linear('0px', '60px', 0));
  same(
    seen,
    { state: 'paused', held: 15, resumed: 60 },
    'a held effect, and one that goes on',
  );
}

/** What `Element.animate` started stays over the sets that come after it, in its state and under its id. */
async function checkScripted(): Promise<void> {
  const seen = await inPage(async (effect) => {
    const x = () =>
      Math.round(new DOMMatrix(getComputedStyle(box).transform).e);
    const scripted = new Scripted();
    const animations = new Exported(() => box, (element) => {
      scripted.raise(element);
    });
    const set = () => {
      animations.replace({
        node: 1,
        effects: [{ ...effect, timeline: { type: 'held', localTime: 250 } }],
      });
    };
    const start = (id: number, px: number, timing: object) => {
      const keyframes = [{ transform: `translateX(${String(px)}px)` }, {
        transform: `translateX(${String(px)}px)`,
      }];
      scripted.animate(
        box,
        { type: 'animate', id, target: 1, keyframes, timing } as Parameters<
          ElementAnimations['animate']
        >[1],
      );
    };
    set();
    const own = x();
    start(1, 100, { duration: 100_000 });
    start(2, 200, { duration: 100_000 });
    const pending = [x()];
    set();
    pending.push(x());
    await box.getAnimations().at(-1)!.ready;
    set();
    pending.push(x());
    scripted.control({ type: 'controlAnimation', id: 2, operation: 'pause' });
    set();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const paused = [x(), box.getAnimations().at(-1)!.playState];
    scripted.control({ type: 'controlAnimation', id: 2, operation: 'cancel' });
    const next = x();
    scripted.control({ type: 'controlAnimation', id: 1, operation: 'cancel' });
    start(3, 300, { duration: 100, fill: 'forwards' });
    scripted.control({ type: 'controlAnimation', id: 3, operation: 'finish' });
    scripted.control({ type: 'controlAnimation', id: 3, operation: 'release' });
    set();
    const filled = [x(), box.getAnimations().length];
    for (const animation of box.getAnimations()) animation.cancel();
    animations.dispose();
    return {
      own,
      pending,
      paused,
      next,
      filled,
      left: box.getAnimations().length,
    };
  }, linear('0px', '60px', 0));
  same(
    seen,
    {
      own: 30,
      pending: [200, 200, 200],
      paused: [200, 'paused'],
      next: 100,
      filled: [300, 2],
      left: 0,
    },
    'the animations of a script over the exported ones',
  );
}

interface Step {
  delay: number;
  shown: number;
}

async function checkInterruption(busy: boolean): Promise<void> {
  const steps = await inPage(
    async (busy, forth, back) => {
      // The engine: at a moment of its own clock it reverses the transition.
      const engine = new Worker(
        URL.createObjectURL(
          new Blob([
            `onmessage = ({ data }) => setTimeout(() => {
              const now = performance.now()
              postMessage({ now, origin: performance.timeOrigin })
            }, data)`,
          ]),
        ),
      );
      const work = busy
        ? setInterval(() => {
          const end = performance.now() + 50;
          while (performance.now() < end);
        }, 100)
        : 0;
      const speed = 60 / 500;
      const frame = 1000 / 60;
      const steps: { delay: number; shown: number }[] = [];
      for (let turn = 0; turn < 16; turn += 1) {
        const begun = performance.now();
        const page = new Exported(() => box);
        page.replace({
          node: 1,
          effects: [{
            ...forth,
            timeline: { type: 'running', startTime: begun },
          }],
        });
        const { now, origin } = await new Promise<
          { now: number; origin: number }
        >((resolve) => {
          engine.onmessage = ({ data }) =>
            resolve(data as { now: number; origin: number });
          engine.postMessage(150 + 13 * turn);
        });
        const offset = origin - performance.timeOrigin;
        const from = (now + offset - begun) * speed;
        // The engine sends the reversal as the document describes it.
        const reversal = {
          ...back,
          timeline: { type: 'running' as const, startTime: now + offset },
          timing: { ...back.timing, duration: from / speed },
          tracks: [
            {
              property: 'transform' as const,
              keyframes: [
                {
                  offset: 0,
                  easing: 'linear',
                  value: `translateX(${String(from)}px)`,
                },
                { offset: 1, easing: 'linear', value: 'translateX(0px)' },
              ],
            },
          ],
        };
        const reversed = new Exported(() => box);
        page.dispose();
        reversed.replace({ node: 1, effects: [reversal] });
        const drawn = await new Promise<number>((resolve) =>
          requestAnimationFrame(resolve)
        );
        const x = new DOMMatrix(getComputedStyle(box).transform).e;
        const last = Math.min(60, (drawn - frame - begun) * speed);
        steps.push({
          delay: drawn - (now + offset),
          shown: Math.max(0, Math.abs(x - last) - speed * frame),
        });
        reversed.dispose();
      }
      clearInterval(work);
      engine.terminate();
      return steps;
    },
    busy,
    linear('0px', '60px', 0),
    linear('60px', '0px', 0),
  );
  const sorted = (key: keyof Step) =>
    steps.map((step) => step[key]).sort((a, b) => a - b);
  const [delays, shown] = [sorted('delay'), sorted('shown')];
  const median = (values: number[]) => values[values.length >> 1]!;
  const most = (values: number[]) => values.at(-1)!;
  check(steps.length === 16, 'sixteen interruptions');
  steps.forEach(({ delay, shown }) => {
    check(
      shown <= 2 * (60 / 500) * Math.abs(delay) + 0.1,
      `a step of ${String(shown)} px after ${String(delay)} ms`,
    );
  });
  console.log(
    `  60 px in 500 ms reversed in flight, ${
      busy ? 'busy' : 'idle'
    } page: step median ${median(shown).toFixed(1)} px, `
      + `most ${
        most(shown).toFixed(1)
      } px; the engine's instant to the frame: ${
        median(delays).toFixed(0)
      } ms, `
      + `most ${most(delays).toFixed(0)} ms`,
  );
}

interface TraceEvent {
  name: string;
  ph: string;
  ts: number;
  id2?: unknown;
  id?: unknown;
  args: {
    frame_reporter?: { state: string; has_compositor_animation?: boolean };
    data?: { compositeFailed?: number };
  };
}

const BLOCKED = 600;

/** The frames Chrome presented while the main thread was blocked. */
async function blockedFrames(
  effects: ExportedEffect[],
  important: boolean,
): Promise<{ frames: number; longest: number }> {
  await inPage(
    async (effects, important) => {
      if (important) box.style.setProperty('transform', 'none', 'important');
      const page = globalThis as unknown as { playing: ExportedAnimations };
      page.playing = new Exported((node) => (node === 1 ? scroller : box));
      page.playing.replace({
        node: 2,
        effects: startedBy(effects, Number(document.timeline.currentTime)),
      });
      for (let frame = 0; frame < 10; frame += 1) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    },
    effects,
    important,
  );
  await session.send('Tracing.start', {
    transferMode: 'ReportEvents',
    traceConfig: {
      includedCategories: ['cc', 'benchmark', 'blink.user_timing'],
      excludedCategories: ['*'],
    },
  });
  await inPage((blocked) => {
    performance.mark('blocked');
    const end = performance.now() + blocked;
    while (performance.now() < end);
    performance.mark('free');
  }, BLOCKED);
  const complete = new Promise<void>((resolve) => {
    traceComplete = resolve;
  });
  await session.send('Tracing.end');
  await complete;
  await inPage(() => {
    const page = globalThis as unknown as { playing: ExportedAnimations };
    page.playing.dispose();
    box.style.removeProperty('transform');
  });
  const instant = (name: string) =>
    trace.findLast((event) => event.name === name)?.ts ?? Number.NaN;
  const [from, to] = [instant('blocked'), instant('free')];
  const open = new Map<string, boolean>();
  const presented: number[] = [];
  for (const event of trace.splice(0).sort((a, b) => a.ts - b.ts)) {
    if (event.name !== 'PipelineReporter') continue;
    const id = JSON.stringify(event.id2 ?? event.id);
    if (event.ph === 'b') {
      const reporter = event.args.frame_reporter;
      open.set(
        id,
        reporter?.has_compositor_animation === true
          && reporter.state.startsWith('STATE_PRESENTED'),
      );
    } else if (
      event.ph === 'e' && open.get(id) === true && event.ts > from
      && event.ts < to
    ) {
      if (event.ts - (presented.at(-1) ?? 0) > 4000) presented.push(event.ts);
    }
  }
  const gaps = presented.slice(1).map((at, index) =>
    (at - presented[index]!) / 1000
  );
  return { frames: presented.length, longest: Math.max(0, ...gaps) };
}

const trace: TraceEvent[] = [];
let traceComplete: () => void = () => undefined;

async function checkBlocked(): Promise<void> {
  session.listen(({ method, params }) => {
    if (method === 'Tracing.dataCollected') {
      trace.push(...(params['value'] as TraceEvent[]));
    }
    if (method === 'Tracing.tracingComplete') traceComplete();
  });
  const forever = linear('0px', '60px', 0, {
    iterations: Infinity,
    direction: 'alternate',
  });
  const fade: ExportedEffect = {
    ...forever,
    tracks: [
      {
        property: 'opacity',
        keyframes: [
          { offset: 0, easing: 'linear', value: '0.2' },
          { offset: 1, easing: 'linear', value: '1' },
        ],
      },
    ],
  };
  const played = await blockedFrames([forever, fade], false);
  const control = await blockedFrames([forever], true);
  const due = Math.floor((BLOCKED * 60) / 1000);
  check(
    played.frames > due / 2,
    `${String(played.frames)} frames of ${
      String(due)
    } while the main thread was blocked`,
  );
  check(
    control.frames === 0,
    `${String(control.frames)} animated frames under an !important value`,
  );
  console.log(
    `  main thread blocked for ${String(BLOCKED)} ms: ${
      String(played.frames)
    } animated frames presented of ${String(due)}, `
      + `longest gap ${
        played.longest.toFixed(0)
      } ms; under an !important inline value ${String(control.frames)}`,
  );
}

await runCheckPage({
  name: 'exported animations check',
  needs: ['runtime/exported-animations.js'],
  html: page,
  metrics: { width: 800, height: 600 },
  run: async () => {
    same(
      await evaluate('capabilities'),
      { scroll: true, view: true },
      'the progress timelines of the browser',
    );
    await checkValues();
    await checkFirstFrame();
    await checkFirstProgressFrame();
    await checkReplacement();
    await checkMove();
    await checkHeld();
    await checkScripted();
    await checkInterruption(false);
    await checkInterruption(true);
    await checkBlocked();
  },
});
