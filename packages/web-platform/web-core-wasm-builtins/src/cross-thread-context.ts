// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `lynx.getJSContext()`: the main-thread script's end of the events it and the
// background script send each other. What the card sends before the background
// thread is connected is kept and sent in order when it is.

import type { EventTarget, EventTargets } from './event-target.js';

export type ContextEvent = {
  type: string;
  data?: unknown;
  origin?: string | undefined;
};

export interface CrossThreadContext extends EventTarget {
  /** Sends the event and answers the mediator's integer result, as native's does. */
  dispatchEvent(event: ContextEvent): number;
  postMessage(message: unknown): void;
  /** Gives the context its other side: what was sent before is sent now. */
  connect(send: (event: ContextEvent) => void): void;
  /** Runs the listeners for an event the other side sent. */
  receive(event: ContextEvent): void;
}

/** Makes the context of one card, whose class is made on the card's own `EventTarget`. */
export function createCrossThreadContext(
  { EventTarget }: Pick<EventTargets, 'EventTarget'>,
): CrossThreadContext {
  class Context extends EventTarget {
    #sender: ((event: ContextEvent) => void) | undefined;
    #pending: ContextEvent[] = [];

    override dispatchEvent({ type, data }: ContextEvent): number {
      // Capture the public envelope now; payloads are copied by
      // the structured clone of `postMessage` when posted, including messages queued
      // before connection.
      const message = { type, data, origin: 'CoreContext' };
      if (this.#sender === undefined) this.#pending.push(message);
      else this.#sender(message);
      return 0;
    }

    postMessage(message: unknown): void {
      this.dispatchEvent({ type: 'message', data: message });
    }

    connect(send: (event: ContextEvent) => void): void {
      this.#sender = send;
      const queued = this.#pending;
      this.#pending = [];
      for (const event of queued) send(event);
    }

    receive({ type, data, origin }: ContextEvent): void {
      super.dispatchEvent({ type, data, origin } as ContextEvent);
    }
  }

  return new Context();
}
