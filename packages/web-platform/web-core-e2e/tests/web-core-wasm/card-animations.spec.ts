// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Animations of a card on the page. The browser runs one of `opacity` or
// `transform` from a single description, on the clock the engine gives it, whether
// it is a CSS animation, a transition or a call of `Element.animate`. What needs
// the layout, as `width`, comes from the engine in every frame.
//
// The engine and the page speak in messages, so a change shows on the page some
// time after the card made it. Most tests here wait for a state and hold on a
// machine of any speed. Where a value in motion is compared, the comment beside
// its limit says how late a message may be.

import { expect } from '../../fixtures.js';
import { type CardView, test as base } from './support/card-view.js';
import { desktop } from './support/input.js';

/** The two boxes of `web-core-wasm-animation`. */
class Boxes {
  readonly #card: CardView;

  constructor(card: CardView) {
    this.#card = card;
  }

  /**
   * Sets inline styles of the box `id`, in a frame of the engine's Worker. Answers
   * the time of that frame, in ms since the epoch: what the engine starts for the
   * styles starts then or later.
   */
  async style(id: string, styles: Record<string, string>): Promise<number> {
    const { engine, view } = this.#card;
    return engine.worker.evaluate(
      ([card, id, styles]) =>
        new Promise<number>((resolve) => {
          requestAnimationFrame((now) => {
            tap.run(
              card,
              `(() => {
                const box = __QuerySelector(__GetPageElement(), '#${id}', {})
                for (const [name, value] of Object.entries(${
                JSON.stringify(styles)
              })) __AddInlineStyle(box, name, value)
                __FlushElementTree()
              })()`,
            );
            resolve(performance.timeOrigin + now);
          });
        }),
      [await engine.cardOf(view), id, styles] as const,
    );
  }

  /** The `translateX` and the opacity of the box, in the frame that is next. */
  now(id: string): Promise<{ time: number; x: number; opacity: number }> {
    return this.#card.element(`#${id}`).evaluate((element) =>
      new Promise((resolve) => {
        requestAnimationFrame((now) => {
          const { transform, opacity } = getComputedStyle(element);
          resolve({
            time: performance.timeOrigin + now,
            x: new DOMMatrix(transform).e,
            opacity: Number(opacity),
          });
        });
      })
    );
  }

  /** That the browser has `count` animations of the box. */
  async expectRunning(id: string, count: number): Promise<void> {
    await expect.poll(() =>
      this.#card.element(`#${id}`).evaluate((element) =>
        element.getAnimations().length
      )
    ).toBe(count);
  }

  async expectState(id: string, state: AnimationPlayState): Promise<void> {
    await expect.poll(() =>
      this.#card.element(`#${id}`).evaluate((element) =>
        element.getAnimations().map(({ playState }) => playState)
      )
    ).toEqual([state]);
  }

  /** That the box has moved more than `x` to the right. */
  async expectPast(id: string, x: number): Promise<void> {
    await expect.poll(async () => (await this.now(id)).x).toBeGreaterThan(x);
  }

  /** Waits for the next `type` event of the card. */
  event(type: string): Promise<void> {
    return this.#card.run(`new Promise((resolve) => {
      __AddEventListener(__GetPageElement(), '${type}', () => resolve(), {})
    })`);
  }

  /** Counts the ticks of the engine and the flushes it sends from now on. */
  async count(): Promise<() => Promise<{ ticks: number; flushes: number }>> {
    const { engine, view } = this.#card;
    const card = await engine.cardOf(view);
    await engine.worker.evaluate((card) => {
      const { exports } = tap.engineOf(card)!;
      const own = globalThis as unknown as { ticks?: number };
      if (own.ticks === undefined) {
        const tick = exports['engine_tick']!;
        exports['engine_tick'] = (...values) => {
          own.ticks! += 1;
          return tick(...values);
        };
      }
      own.ticks = 0;
    }, card);
    const flushes = () =>
      view.evaluate((element) =>
        engineCards.findLast(({ view }) => view === element)!.received
          .filter(({ type }) => type === 'flush').length
      );
    const before = await flushes();
    return async () => ({
      ticks: await engine.worker.evaluate(() =>
        (globalThis as unknown as { ticks: number }).ticks
      ),
      flushes: await flushes() - before,
    });
  }

  /** Waits for `frames` frames of the engine's Worker. */
  async frames(frames: number): Promise<void> {
    await this.#card.engine.worker.evaluate(
      (frames) =>
        new Promise<void>((resolve) => {
          const frame = () => {
            frames -= 1;
            if (frames < 0) resolve();
            else requestAnimationFrame(frame);
          };
          frame();
        }),
      frames,
    );
  }
}

const test = base.extend<{ boxes: Boxes }>({
  boxes: async ({ card }, use) => {
    await card.show('web-core-wasm-animation');
    await use(new Boxes(card));
  },
});

test.use(desktop);

test('an animation starts on the clock of the page and then needs nothing of the engine', async ({ card, boxes }) => {
  const asked = await boxes.style('one', {
    animation: 'sweep 100s linear infinite, fade 100s linear infinite',
  });
  await boxes.expectRunning('one', 2);
  const { starts, seen } = await card.element('#one').evaluate((element) => ({
    starts: element.getAnimations().map(({ startTime }) =>
      performance.timeOrigin + Number(startTime)
    ),
    seen: performance.timeOrigin + performance.now(),
  }));
  for (const start of starts) {
    // The clocks of two threads are given in steps of a part of a ms.
    expect(start).toBeGreaterThan(asked - 1);
    expect(start).toBeLessThan(seen + 1);
  }
  // The engine comes to be left alone for 30 frames.
  await expect.poll(async () => {
    const counted = await boxes.count();
    await boxes.frames(30);
    return counted();
  }).toEqual({ ticks: 0, flushes: 0 });
});

test('the width beside a transform comes from the engine and goes with it', async ({ card, boxes }) => {
  // 100 px in 10 s, both the transform and the width.
  await boxes.style('two', { animation: 'mixed 10s linear infinite' });
  await boxes.expectRunning('two', 1);
  const counted = await boxes.count();
  await expect.poll(async () => {
    const { ticks, flushes } = await counted();
    return ticks > 10 && flushes > 10;
  }).toBe(true);
  await boxes.expectPast('two', 5);
  // Both stand still to be compared, because the width of a frame is as old as its
  // message.
  await boxes.style('two', { 'animation-play-state': 'paused' });
  await boxes.expectState('two', 'paused');
  await expect.poll(() =>
    card.element('#two').evaluate((element) => {
      const { transform, width } = getComputedStyle(element);
      return Math.abs(
        new DOMMatrix(transform).e - (Number.parseFloat(width) - 40),
      );
    })
  ).toBeLessThan(0.1);
});

test('a paused animation holds its value and goes on from it', async ({ boxes }) => {
  /** Of `sweep` over 10 s, in px a ms. */
  const SPEED = 0.01;
  await boxes.style('one', { animation: 'sweep 10s linear' });
  await boxes.expectPast('one', 1);
  await boxes.style('one', { 'animation-play-state': 'paused' });
  await boxes.expectState('one', 'paused');
  const held = (await boxes.now('one')).x;
  // The pause is long against the limits below: 60 frames are 5 px or more of the
  // animation at 120 frames a second and less.
  await boxes.frames(60);
  expect((await boxes.now('one')).x).toBe(held);

  const asked = await boxes.style('one', {
    'animation-play-state': 'running',
  });
  await boxes.expectState('one', 'running');
  const seen = (await boxes.now('one')).time;
  const { time, x } = await boxes.now('one');
  // It went on at some time between the two.
  expect(x - held).toBeLessThan((time - asked) * SPEED + 0.05);
  expect(x - held).toBeGreaterThan((time - seen) * SPEED - 0.05);
});

test('the value of the card shows in the delay of an animation and after its end', async ({ boxes }) => {
  await boxes.style('one', {
    animation: 'fade 100s linear 100s',
    opacity: '0.5',
  });
  await boxes.expectRunning('one', 1);
  expect((await boxes.now('one')).opacity).toBe(0.5);

  await boxes.style('one', { animation: 'none' });
  await boxes.expectRunning('one', 0);
  await boxes.style('one', { animation: 'fade 100s linear 200ms' });
  await expect.poll(async () => (await boxes.now('one')).opacity)
    .toBeLessThan(0.4);

  await boxes.style('one', { animation: 'none' });
  await boxes.expectRunning('one', 0);
  const ended = boxes.event('animationend');
  await boxes.style('one', { animation: 'fade 200ms linear, sweep 200ms' });
  await ended;
  await boxes.expectRunning('one', 0);
  expect(await boxes.now('one')).toMatchObject({ opacity: 0.5, x: 0 });
});

test('a transition that is turned goes back from where it is', async ({ card, boxes }) => {
  /** Of the transition, 100 px in 10 s, in px a ms. */
  const SPEED = 0.01;
  await boxes.style('two', {
    transition: 'transform 10s linear',
    transform: 'translateX(0px)',
  });
  await boxes.style('two', { transform: 'translateX(100px)' });
  await boxes.expectPast('two', 30);
  // Every frame from here to one 3 px before the farthest.
  const path = card.element('#two').evaluate((element) =>
    new Promise<[time: number, x: number][]>((resolve) => {
      const seen: [number, number][] = [];
      let farthest = 0;
      const frame = (now: number) => {
        const { e: x } = new DOMMatrix(getComputedStyle(element).transform);
        seen.push([now, x]);
        farthest = Math.max(farthest, x);
        if (x < farthest - 3) resolve(seen);
        else requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    })
  );
  await boxes.style('two', { transform: 'translateX(0px)' });
  const seen = await path;
  const jumps = seen.slice(1).map(([time, x], at) =>
    Math.abs(x - seen[at]![1]) - (time - seen[at]![0]) * SPEED
  );
  // The engine turns it in its own time, and the page goes on until the message is
  // there: a message 100 ms late is a step of 2 px. One from another place than
  // where the box is would be a step of 30 px or more.
  expect(Math.max(...jumps)).toBeLessThan(15);
  await expect.poll(async () => {
    const { x } = await boxes.now('two');
    return { x };
  }, { timeout: 15_000 }).toEqual({ x: 0 });
  await boxes.expectRunning('two', 0);
});

test('a transition a card hears of has the params of web-core and leaves nothing', async ({ card }) => {
  await card.show('api-animation-event');
  expect(
    await card.run(`new Promise((resolve) => {
      const page = __GetPageElement()
      const target = __QuerySelector(page, '#tap1', {})
      __AddEventListener(page, 'transitionend', ({ type, params, detail, target }) => resolve({ type, params, detail, id: target.id }), {})
      __AddInlineStyle(target, 'transition', 'opacity 50ms linear')
      __FlushElementTree()
      __AddInlineStyle(target, 'opacity', '0.5')
      __FlushElementTree()
    })`),
  ).toEqual({
    type: 'transitionend',
    params: {
      animation_type: 'keyframe-animation',
      animation_name: 'opacity',
      new_animator: true,
    },
    detail: {},
    id: 'tap1',
  });
  await expect.poll(() =>
    card.view.evaluate(({ shadowRoot }) => shadowRoot!.getAnimations().length)
  ).toBe(0);
});

test.describe('Element.animate', () => {
  /** The operations of `__ElementAnimate`. */
  const START = 0;
  const PLAY = 1;
  const PAUSE = 2;
  const CANCEL = 3;
  const FINISH = 4;

  const operate = (card: CardView, operation: number, ...rest: unknown[]) =>
    card.run(
      `void __ElementAnimate(__QuerySelector(__GetPageElement(), '#target', {}), ${
        JSON.stringify([operation, 'a', ...rest])
      })`,
    );

  const animations = (card: CardView) =>
    card.element('#target').evaluate((target) =>
      target.getAnimations().map(({ playState, effect }) => {
        const { duration, delay, iterations, direction, fill, easing } = effect!
          .getTiming();
        return {
          state: playState,
          timing: {
            duration,
            delay,
            iterations: String(iterations),
            direction,
            fill,
            easing,
          },
          keyframes: (effect as KeyframeEffect).getKeyframes().map((
            { offset, easing, opacity },
          ) => ({ offset, easing, opacity })),
        };
      })
    );

  const states = async (card: CardView) =>
    (await animations(card)).map(({ state }) => state);

  test('makes an animation of the browser, which its name controls', async ({ card }) => {
    await card.show('api-animate');
    await operate(
      card,
      START,
      [
        { opacity: 1, easing: 'ease-in' },
        { opacity: 0.25, offset: 0.5 },
        { opacity: 0 },
      ],
      {
        duration: 100_000,
        delay: 10,
        iterationCount: 3,
        direction: 'alternate',
        fillMode: 'both',
        timingFunction: 'ease-out',
      },
    );
    await expect.poll(() => animations(card)).toEqual([{
      state: 'running',
      timing: {
        duration: 100_000,
        delay: 10,
        iterations: '3',
        direction: 'alternate',
        fill: 'both',
        easing: 'ease-out',
      },
      keyframes: [
        { offset: null, easing: 'ease-in', opacity: '1' },
        { offset: 0.5, easing: 'linear', opacity: '0.25' },
        { offset: null, easing: 'linear', opacity: '0' },
      ],
    }]);
    await operate(card, PAUSE);
    await expect.poll(() => states(card)).toEqual(['paused']);
    await operate(card, PLAY);
    await expect.poll(() => states(card)).toEqual(['running']);
    await operate(card, CANCEL);
    await expect.poll(() => states(card)).toEqual([]);
  });

  test('called by the background script runs for its time and holds the fill', async ({ card }) => {
    await card.show('api-animate');
    const target = card.element('#target');
    await target.click();
    await expect.poll(async () =>
      (await animations(card)).map(({ timing }) => timing.duration)
    ).toEqual([1000]);
    await expect(target).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 100, 0)');
    await expect.poll(() => states(card)).toEqual(['finished']);
  });

  test('lets go of the name once it is finished, and holds the fill', async ({ card }) => {
    await card.show('api-animate');
    await operate(card, START, [{ opacity: 0 }], {
      duration: 100_000,
      fillMode: 'forwards',
    });
    await expect.poll(() => states(card)).toEqual(['running']);
    await operate(card, FINISH);
    await expect.poll(() => states(card)).toEqual(['finished']);
    await expect(card.element('#target')).toHaveCSS('opacity', '0');
    // A message after that of the pause says when the page has had both.
    await operate(card, PAUSE);
    await card.run(
      `(() => {
        __AddInlineStyle(__QuerySelector(__GetPageElement(), '#target', {}), 'width', '123px')
        __FlushElementTree()
      })()`,
    );
    await expect(card.element('#target')).toHaveCSS('width', '123px');
    expect(await states(card)).toEqual(['finished']);
  });

  test('throws in the call what the standard refuses', async ({ card }) => {
    await card.show('api-animate');
    const thrown = await card.run<string[]>(`(() => {
      const target = __QuerySelector(__GetPageElement(), '#target', {})
      const refused = (args) => {
        try { __ElementAnimate(target, args) } catch (error) { return error.name }
      }
      const start = (keyframe, timing) => refused([${START}, 'bad', [keyframe], { duration: 1, ...timing }])
      __ElementAnimate(target, [${START}, 'endless', [{ opacity: 0 }], { duration: 100000, iterationCount: 'infinite' }])
      return [
        start({ offset: 2, opacity: 0 }, {}),
        start({ opacity: 0 }, { timingFunction: 'no-such-easing' }),
        start({ opacity: 0 }, { direction: 'sideways' }),
        refused([${FINISH}, 'endless']),
      ]
    })()`);
    expect(thrown)
      .toEqual(['TypeError', 'TypeError', 'TypeError', 'InvalidStateError']);
    await expect.poll(async () =>
      (await animations(card)).at(-1)?.timing.iterations
    ).toBe('Infinity');
  });

  test('ends with its element', async ({ card }) => {
    await card.show('api-animate');
    await operate(card, START, [{ opacity: 0 }], {
      duration: 100_000,
      iterationCount: 'infinite',
    });
    await expect.poll(() => states(card)).toEqual(['running']);
    const held = await card.element('#target').evaluateHandle((target) =>
      target.getAnimations()
    );
    await card.run(
      `(() => {
        __AddInlineStyle(__QuerySelector(__GetPageElement(), '#target', {}), 'display', 'none')
        __FlushElementTree()
      })()`,
    );
    await expect.poll(() =>
      held.evaluate((animations) =>
        animations.map(({ playState }) => playState)
      )
    ).toEqual(['idle']);
  });
});
