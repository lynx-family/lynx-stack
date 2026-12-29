// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The Worker's animation frames, one callback of the browser for all cards.
//
// Every card's tick and frame callbacks run in one browser frame. The clock is
// the Worker's `requestAnimationFrame` where there is one. A browser draws no
// frame for a hidden page and calls nothing then, and a card's load, its timers
// and its events must still reach the page, so a timer waits beside each
// request and runs the callbacks when no frame came. Without
// `requestAnimationFrame` the timer is the clock.

const scope = self as unknown as DedicatedWorkerGlobalScope;
const drawn = typeof scope.requestAnimationFrame === 'function';

/** The wait for a frame before the timer takes over; without frames, the time between two. */
const TIMER_MS = drawn ? 100 : 16;

export class FrameClock {
  readonly #callbacks = new Map<number, (time: number) => void>();
  #next = 1;
  #frame: number | undefined;
  #timer: number | undefined;

  /** Calls `callback` in the next frame with its time, on the base of `performance.now()`. */
  request(callback: (time: number) => void): number {
    const id = this.#next;
    this.#next += 1;
    this.#callbacks.set(id, callback);
    if (this.#timer === undefined) {
      if (drawn) this.#frame = scope.requestAnimationFrame(this.#run);
      this.#timer = scope.setTimeout(() => {
        this.#run(performance.now());
      }, TIMER_MS);
    }
    return id;
  }

  cancel(id: number): void {
    if (this.#callbacks.delete(id) && this.#callbacks.size === 0) this.#stop();
  }

  #stop(): void {
    if (this.#frame !== undefined) scope.cancelAnimationFrame(this.#frame);
    scope.clearTimeout(this.#timer);
    this.#frame = undefined;
    this.#timer = undefined;
  }

  readonly #run = (time: number): void => {
    this.#stop();
    // One a callback asks for waits for the next frame, and one it cancels does not run.
    for (const id of [...this.#callbacks.keys()]) {
      const callback = this.#callbacks.get(id);
      this.#callbacks.delete(id);
      callback?.(time);
    }
  };
}
