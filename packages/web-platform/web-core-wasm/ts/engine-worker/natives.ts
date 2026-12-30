// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The timers, frames and queued tasks of one card.
//
// All cards run on the Worker's own timers. Closing a card must end what it
// waits for, as removing a frame from a document ends the timers of its window,
// so each card's are kept here and `end` cancels them. What a callback throws is
// the card's and is handed to it; it must not reach the callbacks of another
// card that run in the same frame.
//
// `queueTask` posts on one `MessageChannel` of the Worker. HTML clamps a
// timer to 4 ms once its nesting level passes 5, which every entry inside a
// card's `setInterval` reaches, and a task posted on a port has no clamp.

import type { Natives } from '../engine-realm/card-host.js';
import type { FrameClock } from './frame-clock.js';

const scope = self as unknown as DedicatedWorkerGlobalScope;

const channel = new MessageChannel();
const tasks: (() => void)[] = [];
channel.port1.onmessage = () => {
  tasks.shift()?.();
};

export class CardNatives implements Natives {
  readonly console: Console = console;
  readonly #frames: FrameClock;
  readonly #failed: (error: unknown) => void;
  readonly #timers = new Set<number>();
  readonly #requests = new Set<number>();
  #ended = false;

  constructor(frames: FrameClock, failed: (error: unknown) => void) {
    this.#frames = frames;
    this.#failed = failed;
  }

  setTimeout(handler: () => void, delay?: number): number {
    if (this.#ended) return 0;
    const id = scope.setTimeout(() => {
      this.#timers.delete(id);
      this.#run(handler);
    }, delay);
    this.#timers.add(id);
    return id;
  }

  setInterval(handler: () => void, delay?: number): number {
    if (this.#ended) return 0;
    const id = scope.setInterval(() => {
      this.#run(handler);
    }, delay);
    this.#timers.add(id);
    return id;
  }

  clearTimeout(id: number): void {
    if (this.#timers.delete(id)) scope.clearTimeout(id);
  }

  requestAnimationFrame(callback: (time: number) => void): number {
    if (this.#ended) return 0;
    const id = this.#frames.request((time) => {
      this.#requests.delete(id);
      this.#run(() => {
        callback(time);
      });
    });
    this.#requests.add(id);
    return id;
  }

  cancelAnimationFrame(id: number): void {
    if (this.#requests.delete(id)) this.#frames.cancel(id);
  }

  queueTask(task: () => void): void {
    tasks.push(() => {
      if (!this.#ended) this.#run(task);
    });
    channel.port2.postMessage(undefined);
  }

  /** Cancels all that waits; nothing is scheduled after it. */
  end(): void {
    this.#ended = true;
    for (const id of this.#timers) scope.clearTimeout(id);
    for (const id of this.#requests) this.#frames.cancel(id);
    this.#timers.clear();
    this.#requests.clear();
  }

  #run(callback: () => void): void {
    try {
      callback();
    } catch (error) {
      this.#failed(error);
    }
  }
}
