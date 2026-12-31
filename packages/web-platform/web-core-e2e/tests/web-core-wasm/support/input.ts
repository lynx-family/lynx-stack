// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Real input that Playwright and `@lynx-js/playwright-fixtures` have no call
// for: single events of several fingers, and a finger that moves at a stated
// speed. `page.mouse`, `page.touchscreen` and `dragAndHold` do the rest.

import type { CDPSession } from '@playwright/test';

export interface Point {
  x: number;
  y: number;
}

/** A page with no mobile emulation, for `test.use`; a spec adds `hasTouch`. */
export const desktop = {
  viewport: { width: 800, height: 600 },
  userAgent: undefined,
  deviceScaleFactor: 1,
  isMobile: false,
};

/** One event of the fingers, at `points` after it. */
export const touch = (
  session: CDPSession,
  type: 'touchStart' | 'touchMove' | 'touchEnd',
  points: Point[],
) =>
  session.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: points.map((point, id) => ({ ...point, id })),
  });

/** The time between two moves of `timedSwipe`, in ms. */
const MOVE_MS = 8;

/**
 * How long a finger has to rest before it lifts so that nothing is flung, in ms.
 * The runtime takes the velocity of the last 100 ms.
 */
export const REST_MS = 250;

/**
 * Moves one finger from `from` by `(x, y)` at `speed` px per second. It lifts at
 * once, which flings, or rests first, which does not.
 *
 * `swipe` of `@lynx-js/playwright-fixtures` waits for the browser's answer to
 * each move, so its speed is that of the machine. Here each event carries the
 * time it was due, which is the time the page reads, however late it is sent.
 */
export async function timedSwipe(
  session: CDPSession,
  from: Point,
  { x, y }: Point,
  speed: number,
  release: 'fling' | 'rest',
): Promise<void> {
  const start = Date.now();
  const answers: Promise<unknown>[] = [];
  const send = async (
    type: 'touchStart' | 'touchMove' | 'touchEnd',
    at: number,
    touchPoints: Point[],
  ): Promise<void> => {
    const early = start + at - Date.now();
    if (early > 0) await new Promise((resolve) => setTimeout(resolve, early));
    answers.push(session.send('Input.dispatchTouchEvent', {
      type,
      touchPoints,
      timestamp: (start + at) / 1000,
    }));
  };
  const duration = (Math.hypot(x, y) * 1000) / speed;
  const moves = Math.max(1, Math.round(duration / MOVE_MS));
  await send('touchStart', 0, [from]);
  for (let move = 1; move <= moves; move += 1) {
    const part = move / moves;
    await send('touchMove', duration * part, [{
      x: from.x + x * part,
      y: from.y + y * part,
    }]);
  }
  // The rest is counted from the browser's answer to the last move.
  if (release === 'rest') await Promise.all(answers);
  await send(
    'touchEnd',
    release === 'rest' ? Date.now() - start + REST_MS : duration,
    [],
  );
  await Promise.all(answers);
}
