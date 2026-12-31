// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The animations the engine gives to the browser
// (`ts/runtime/exported-animations.ts` of `web-core-wasm`), over descriptions the
// engine wrote (`web-core-engine/tests/fixtures/composite_animations.json`, kept
// current by a test of `web-core-engine/src/style/composite_animations`) with the
// `opacity` and `transform` it computes at later instants and scroll offsets.
//
// Each description plays on the boxes the Rust test laid out: a box of 120 by 40,
// in a scroller of 200 by 200 between two boxes of 400 px where it scrolls. A case
// on the clock is read by moving its starts so that the current frame is the
// sampled instant, whenever that frame comes. The value is the browser's computed
// one, and the expected text goes through the browser on a twin of the box, so both
// sides are matrices.
//
// The rest is what only a browser has: the first frame of an animation that began
// in the past, the values around a replacement and after the end, an element that
// is moved, a transition reversed in flight, the animations of `Element.animate`
// (`ts/runtime/element-animations.ts`), which stay over a set that comes after
// them, a pause and its end, and the frames presented while the page's main thread
// is blocked, from the browser's trace.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import type * as Scripted from '../../../web-core-wasm/ts/runtime/element-animations.ts';
import type * as Exported from '../../../web-core-wasm/ts/runtime/exported-animations.ts';
import { expect, test as base } from '../../fixtures.js';
import { DIST } from './support/applier-page.js';
import { desktop } from './support/input.js';
import { openModulePage } from './support/module-page.js';

type Effect = Exported.ExportedEffect;

/** `opacity` and `transform` at an instant of the clock or at a scroll offset. */
interface Sample {
  at?: number;
  offset?: number;
  opacity: string;
  transform: string;
}

interface Description {
  name: string;
  effects: Effect[];
  samples: Sample[];
}

declare global {
  /* eslint-disable no-var */
  /** The elements of the document, by their `id`. */
  var animated: HTMLElement;
  var twin: HTMLElement;
  var scroller: HTMLElement;
  var scrolled: HTMLElement;
  var exportedModule: typeof Exported;
  var scriptedModule: typeof Scripted;
  var nextFrame: () => Promise<number>;
  /** The numbers of the computed `transform` of an element. */
  var matrixOf: (element: Element) => number[];
  /** Its horizontal translation. */
  var shiftOf: (element: Element) => number;
  /** `effects` with the start of each running one moved by `by` ms. */
  var startedBy: (effects: Effect[], by: number) => Effect[];
  /** The set that plays while the main thread is blocked. */
  var playing: Exported.ExportedAnimations;
  /* eslint-enable no-var */
}

const descriptions = JSON.parse(
  readFileSync(
    path.join(
      import.meta.dirname,
      '../../../web-core-engine/tests/fixtures/composite_animations.json',
    ),
    'utf8',
  ),
  (key, value: unknown) =>
    key === 'iterations' && value === null ? Infinity : value,
) as Description[];

const PAGE = {
  css: `.box { width: 120px; height: 40px; background: teal }
#scroller { width: 200px; height: 200px; overflow: scroll; scrollbar-width: none }
.tail { height: 400px }
#animated { position: absolute; left: 300px; top: 100px }
#twin { visibility: hidden }`,
  body:
    `<div id="scroller"><div class="tail"></div><div id="scrolled" class="box"></div><div class="tail"></div></div>
<div id="animated" class="box"></div><div id="twin" class="box"></div>`,
};

const test = base.extend<{ animationPage: void }>({
  animationPage: [async ({ page }, use) => {
    await openModulePage(page, PAGE);
    await page.evaluate(async (dist) => {
      globalThis.exportedModule = await import(
        `${dist}/runtime/exported-animations.js`
      );
      globalThis.scriptedModule = await import(
        `${dist}/runtime/element-animations.js`
      );
      globalThis.nextFrame = () =>
        new Promise((resolve) => requestAnimationFrame(resolve));
      globalThis.matrixOf = (element) => [
        ...new DOMMatrix(getComputedStyle(element).transform).toFloat64Array(),
      ];
      globalThis.shiftOf = (element) =>
        new DOMMatrix(getComputedStyle(element).transform).e;
      globalThis.startedBy = (effects, by) =>
        effects.map((effect) => {
          const { timeline } = effect;
          return timeline.type === 'running'
            ? {
              ...effect,
              timeline: { ...timeline, startTime: timeline.startTime + by },
            }
            : effect;
        });
    }, DIST);
    await use();
  }, { auto: true }],
});

test.use(desktop);

test('the browser has both progress timelines', async ({ page }) => {
  expect(await page.evaluate(() => exportedModule.progressTimelines()))
    .toEqual({ scroll: true, view: true });
});

test.describe('as the engine computes it:', () => {
  for (const { name, effects, samples } of descriptions) {
    test(name, async ({ page }) => {
      const played = await page.evaluate(async ({ effects, samples, own }) => {
        const scrolls = samples[0]!.offset !== undefined;
        const element = scrolls ? scrolled : animated;
        animated.style.opacity = own;
        const animations = new exportedModule.ExportedAnimations((
          node,
        ) => (node === 1 ? scroller : element));
        const played: { opacity: number; transform: number }[] = [];
        for (const [index, sample] of samples.entries()) {
          await nextFrame();
          if (scrolls) scroller.scrollTop = sample.offset!;
          if (!scrolls || index === 0) {
            animations.replace({
              node: 2,
              effects: scrolls ? effects : startedBy(
                effects,
                Number(document.timeline.currentTime) - sample.at!,
              ),
            });
          }
          if (scrolls) {
            await nextFrame();
            await nextFrame();
          }
          twin.style.transform = sample.transform;
          const expected = matrixOf(twin);
          played.push({
            opacity: Math.abs(
              Number(getComputedStyle(element).opacity)
                - Number(sample.opacity),
            ),
            transform: Math.max(
              ...matrixOf(element).map((value, entry) =>
                Math.abs(value - expected[entry]!)
              ),
            ),
          });
        }
        return played;
      }, {
        effects,
        samples,
        // An unfilled delay shows the element's own value, which the engine wrote.
        own: name.includes('unfilled') ? samples[0]!.opacity : '',
      });
      // Stylo solves a Bezier curve to 1/(200 * duration) of its input, up to
      // 0.6 px of a move of 60 px over 1 s.
      const eased = /"easing":"(ease|cubic)/.test(JSON.stringify(effects));
      expect(played).toHaveLength(samples.length);
      played.forEach(({ opacity, transform }, index) => {
        const { at, offset } = samples[index]!;
        const where = `at ${String(at ?? offset)}`;
        expect.soft(opacity, `opacity ${where}`)
          .toBeLessThan(eased ? 0.02 : 1e-3);
        expect.soft(transform, `transform ${where}`)
          .toBeLessThan(eased ? 1 : 1e-2);
      });
    });
  }
});

/** A move from `from` to `to` in 500 ms that starts at 0. */
const move = (
  from: string,
  to: string,
  timing: Partial<Effect['timing']> = {},
): Effect => ({
  timeline: { type: 'running', startTime: 0 },
  timing: {
    duration: 500,
    delay: 0,
    iterations: 1,
    direction: 'normal',
    fill: 'both',
    easing: 'linear',
    ...timing,
  },
  tracks: [{
    property: 'transform',
    keyframes: [
      { offset: 0, easing: 'linear', value: `translateX(${from})` },
      { offset: 1, easing: 'linear', value: `translateX(${to})` },
    ],
  }],
});

/** `move`, with a fade in place of the translation. */
const fade = (from: number, to: number, move: Effect): Effect => ({
  ...move,
  tracks: [{
    property: 'opacity',
    keyframes: [
      { offset: 0, easing: 'linear', value: String(from) },
      { offset: 1, easing: 'linear', value: String(to) },
    ],
  }],
});

const FORTH = move('0px', '60px');

test('the first frame of an animation that began in the past shows where it is by then', async ({ page }) => {
  const off = await page.evaluate(async (effects) => {
    const off: number[] = [];
    for (let turn = 0; turn < 10; turn += 1) {
      // Another part of a frame each time.
      await new Promise((resolve) => setTimeout(resolve, 7 * turn));
      const animations = new exportedModule.ExportedAnimations(() => animated);
      const start = performance.now() - 100;
      animations.replace({ node: 1, effects: startedBy(effects, start) });
      // It ends after 500 ms, when a loaded machine draws no frame before.
      const progress = Math.min(1, (await nextFrame() - start) / 500);
      off.push(
        Math.abs(shiftOf(animated) - progress * 60),
        60 * Math.abs(Number(getComputedStyle(animated).opacity) - progress),
      );
      animations.dispose();
    }
    return off;
  }, [FORTH, fade(0, 1, FORTH)]);
  expect(Math.max(...off)).toBeLessThan(0.05);
});

for (const type of ['scroll', 'view'] as const) {
  test(`the first frame on a ${type} timeline shows the offset the scroller stands at`, async ({ page }) => {
    const { effects, samples } = descriptions.find(({ effects }) =>
      effects[0]!.timeline.type === type
    )!;
    const off = await page.evaluate(async ({ effects, sample }) => {
      scroller.scrollTop = sample.offset!;
      await nextFrame();
      await nextFrame();
      new exportedModule.ExportedAnimations((
        node,
      ) => (node === 1 ? scroller : scrolled)).replace({ node: 2, effects });
      await nextFrame();
      twin.style.transform = sample.transform;
      const expected = matrixOf(twin);
      return Math.max(
        ...matrixOf(scrolled).map((value, entry) =>
          Math.abs(value - expected[entry]!)
        ),
      );
    }, { effects, sample: samples[2]! });
    expect(off).toBeLessThan(1e-2);
  });
}

test('a replacement in one task shows the new set, and an empty one the element\'s own value', async ({ page }) => {
  const seen = await page.evaluate(async ([first, second]) => {
    const animations = new exportedModule.ExportedAnimations(() => animated);
    const replace = (...effects: Effect[]) => {
      animations.replace({ node: 1, effects });
    };
    const now = await nextFrame();
    replace(...startedBy([first], now - 250));
    const before = shiftOf(animated);
    // What a flush does: the ops, then the set, in one task.
    animated.style.transform = 'translateX(7px)';
    replace(...startedBy([second], now));
    const after = shiftOf(animated);
    animated.style.transform = 'translateX(9px)';
    replace();
    const handedBack = [shiftOf(animated), animated.getAnimations().length];
    // One without a fill that ended: the last value until the next flush.
    replace(
      ...startedBy(
        [{ ...first, timing: { ...first.timing, fill: 'none' } }],
        now - 9000,
      ),
    );
    await nextFrame();
    await nextFrame();
    const ended = shiftOf(animated);
    replace(first);
    const element = animated;
    element.remove();
    animations.afterFlush();
    return {
      before,
      after,
      handedBack,
      ended,
      gone: element.getAnimations().length,
    };
  }, [FORTH, move('30px', '0px')] as const);
  expect(seen).toEqual({
    before: 30,
    after: 30,
    handedBack: [9, 0],
    ended: 60,
    gone: 0,
  });
});

// The two flushes of a move (`src/engine/tests/animation.rs`): the set ends with
// the first value, and one with a new start comes a frame later.
test('an animation of an element that is moved starts again, and a transition is over', async ({ page }) => {
  const seen = await page.evaluate(async (effect) => {
    const animations = new exportedModule.ExportedAnimations(() => animated);
    const start = (at: number) => {
      animations.replace({ node: 1, effects: startedBy([effect], at) });
    };
    const moveTo = (value: string) => {
      document.body.insertBefore(animated, scroller);
      animated.style.transform = value;
      animations.replace({ node: 1, effects: [] });
      return [shiftOf(animated), animated.getAnimations().length];
    };
    start((await nextFrame()) - 250);
    const before = shiftOf(animated);
    const moved = moveTo('translateX(0px)');
    const now = await nextFrame();
    start(now);
    const again = animated.getAnimations().map(({ currentTime, playState }) => [
      currentTime,
      playState,
    ]);
    const first = shiftOf(animated);
    // It lasts 500 ms, and a loaded machine can draw the next frame after that.
    const later = Math.min(500, (await nextFrame()) - now);
    const follows = Math.abs(shiftOf(animated) - (later * 60) / 500) < 0.05;
    return {
      before,
      moved,
      again,
      first,
      follows,
      cancelled: moveTo('translateX(60px)'),
    };
  }, FORTH);
  expect(seen).toEqual({
    before: 30,
    moved: [0, 0],
    again: [[0, 'running']],
    first: 0,
    follows: true,
    cancelled: [60, 0],
  });
});

test('a held effect stands still, and goes on', async ({ page }) => {
  const seen = await page.evaluate(async (effect) => {
    const animations = new exportedModule.ExportedAnimations(() => animated);
    const replace = (timeline: Effect['timeline']) => {
      animations.replace({ node: 1, effects: [{ ...effect, timeline }] });
    };
    replace({ type: 'held', localTime: 125 });
    const state = animated.getAnimations()[0]!.playState;
    const drawn = await nextFrame();
    while (await nextFrame() < drawn + 50);
    const held = shiftOf(animated);
    replace({ type: 'running', startTime: performance.now() - 9000 });
    return { state, held, resumed: shiftOf(animated) };
  }, FORTH);
  expect(seen.state).toBe('paused');
  expect(seen.held).toBeCloseTo(15, 2);
  expect(seen.resumed).toBeCloseTo(60, 2);
});

test('what Element.animate started stays over the sets after it, in its state and under its id', async ({ page }) => {
  const seen = await page.evaluate(async (effect) => {
    const x = () => Math.round(shiftOf(animated));
    const scripted = new scriptedModule.ElementAnimations();
    const animations = new exportedModule.ExportedAnimations(
      () => animated,
      (element) => scripted.raise(element),
    );
    const set = () => {
      animations.replace({
        node: 1,
        effects: [{ ...effect, timeline: { type: 'held', localTime: 250 } }],
      });
    };
    type Message = Parameters<Scripted.ElementAnimations['animate']>[1];
    type Control = Parameters<Scripted.ElementAnimations['control']>[0];
    const start = (id: number, px: number, timing: object) => {
      const keyframe = { transform: `translateX(${String(px)}px)` };
      scripted.animate(animated, {
        type: 'animate',
        id,
        target: 1,
        keyframes: [keyframe, keyframe],
        timing,
      } as Message);
    };
    const control = (id: number, operation: Control['operation']) => {
      scripted.control({ type: 'controlAnimation', id, operation });
    };
    const last = () => animated.getAnimations().at(-1)!;
    set();
    const own = x();
    start(1, 100, { duration: 1_000_000 });
    start(2, 200, { duration: 1_000_000 });
    const pending = [x()];
    set();
    pending.push(x());
    await last().ready;
    set();
    pending.push(x());
    control(2, 'pause');
    set();
    await last().ready;
    const paused = [x(), last().playState];
    control(2, 'cancel');
    const next = x();
    control(1, 'cancel');
    start(3, 300, { duration: 100, fill: 'forwards' });
    control(3, 'finish');
    control(3, 'release');
    set();
    const filled = [x(), animated.getAnimations().length];
    for (const animation of animated.getAnimations()) animation.cancel();
    return {
      own,
      pending,
      paused,
      next,
      filled,
      left: animated.getAnimations().length,
    };
  }, FORTH);
  expect(seen).toEqual({
    own: 30,
    pending: [200, 200, 200],
    paused: [200, 'paused'],
    next: 100,
    filled: [300, 2],
    left: 0,
  });
});

/** The speed of `FORTH`, in px per ms. */
const SPEED = 60 / 500;
const TURNS = 16;

// A Worker stands for the engine: at a moment of its own clock it reverses the
// transition. The step is what the replacement adds to the motion between two
// frames 1/60 s apart: the compositor shows the old curve up to the frame before.
for (const busy of [false, true]) {
  test(`a transition reversed in flight steps by no more than the message was late, on ${busy ? 'a busy' : 'an idle'} page`, async ({ page }) => {
    const steps = await page.evaluate(
      async ({ busy, forth, back, speed, turns }) => {
        const engine = new Worker(
          URL.createObjectURL(
            new Blob([
              `onmessage = ({ data }) => setTimeout(() => postMessage(performance.timeOrigin + performance.now()), data)`,
            ]),
          ),
        );
        // The main thread works for 50 ms of every 100.
        const work = busy
          ? setInterval(() => {
            const end = performance.now() + 50;
            while (performance.now() < end);
          }, 100)
          : undefined;
        const frame = 1000 / 60;
        const steps: { delay: number; step: number }[] = [];
        for (let turn = 0; turn < turns; turn += 1) {
          const begun = performance.now();
          const first = new exportedModule.ExportedAnimations(() => animated);
          first.replace({ node: 1, effects: startedBy([forth], begun) });
          const reversedAt = await new Promise<number>((resolve) => {
            engine.onmessage = ({ data }) =>
              resolve(data as number - performance.timeOrigin);
            engine.postMessage(150 + 13 * turn);
          });
          // The move is at its end when a loaded machine runs the timer that late.
          const from = Math.min(60, (reversedAt - begun) * speed);
          // The engine sends the reversal as the document describes it.
          const [{ timing, tracks }] = [back];
          const [{ property, keyframes }] = tracks as [Exported.ExportedTrack];
          const reversed = new exportedModule.ExportedAnimations(() =>
            animated
          );
          first.dispose();
          reversed.replace({
            node: 1,
            effects: [{
              timeline: { type: 'running', startTime: reversedAt },
              timing: { ...timing, duration: from / speed },
              tracks: [{
                property,
                keyframes: [
                  { ...keyframes[0]!, value: `translateX(${String(from)}px)` },
                  keyframes[1]!,
                ],
              }],
            }],
          });
          const drawn = await nextFrame();
          const last = Math.min(60, (drawn - frame - begun) * speed);
          steps.push({
            delay: drawn - reversedAt,
            step: Math.max(
              0,
              Math.abs(shiftOf(animated) - last) - speed * frame,
            ),
          });
          reversed.dispose();
        }
        clearInterval(work);
        engine.terminate();
        return steps;
      },
      {
        busy,
        forth: FORTH,
        back: move('60px', '0px'),
        speed: SPEED,
        turns: TURNS,
      },
    );
    expect(steps).toHaveLength(TURNS);
    // Twice the speed times the delay, which is measured, and 0.1 px.
    for (const { delay, step } of steps) {
      expect.soft(step, `after ${String(delay)} ms`)
        .toBeLessThanOrEqual(2 * SPEED * Math.abs(delay) + 0.1);
    }
  });
}

interface TraceEvent {
  name: string;
  ph: string;
  /** In microseconds. */
  ts: number;
  id2?: unknown;
  id?: unknown;
  args: {
    frame_reporter?: { state: string; has_compositor_animation?: boolean };
  };
}

/** The frames with a compositor animation that were presented while the main thread was blocked. */
function blockedFrames(events: TraceEvent[]): number {
  const mark = (name: string) =>
    events.findLast((event) => event.name === name)!.ts;
  const [from, to] = [mark('blocked'), mark('free')];
  const drawn = new Set<string>();
  let last = 0;
  let frames = 0;
  for (const { name, ph, ts, id2, id, args } of events) {
    if (name !== 'PipelineReporter') continue;
    const key = JSON.stringify(id2 ?? id);
    if (ph === 'b') {
      const reporter = args.frame_reporter;
      if (
        reporter?.has_compositor_animation === true
        && reporter.state.startsWith('STATE_PRESENTED')
      ) drawn.add(key);
      else drawn.delete(key);
    } else if (ph === 'e' && drawn.delete(key) && ts > from && ts < to) {
      // Two reports of one frame are closer than this.
      if (ts - last <= 4000) continue;
      frames += 1;
      last = ts;
    }
  }
  return frames;
}

// The compositor draws the animation. Under an `!important` inline value it does
// not, which is the control. 60 frames a second are due, 120 in all.
test('an animation goes on while the main thread is blocked', async ({ page, browser }) => {
  const BLOCKED = 2000;
  const FRAMES = 18;
  const presented = async (
    effects: Effect[],
    important: boolean,
  ): Promise<number> => {
    await page.evaluate(async ({ effects, important }) => {
      if (important) {
        animated.style.setProperty('transform', 'none', 'important');
      }
      globalThis.playing = new exportedModule.ExportedAnimations(() =>
        animated
      );
      playing.replace({
        node: 1,
        effects: startedBy(effects, Number(document.timeline.currentTime)),
      });
      for (let frame = 0; frame < 10; frame += 1) await nextFrame();
    }, { effects, important });
    await browser.startTracing(page, {
      categories: ['cc', 'benchmark', 'blink.user_timing'],
    });
    await page.evaluate((blocked) => {
      performance.mark('blocked');
      const end = performance.now() + blocked;
      while (performance.now() < end);
      performance.mark('free');
    }, BLOCKED);
    const trace = JSON.parse((await browser.stopTracing()).toString()) as {
      traceEvents: TraceEvent[];
    };
    await page.evaluate(() => {
      playing.dispose();
      animated.style.removeProperty('transform');
    });
    return blockedFrames(trace.traceEvents.toSorted((a, b) => a.ts - b.ts));
  };
  const forever = move('0px', '60px', {
    iterations: Infinity,
    direction: 'alternate',
  });
  expect(await presented([forever, fade(0.2, 1, forever)], false))
    .toBeGreaterThan(FRAMES);
  expect(await presented([forever], true)).toBe(0);
});
