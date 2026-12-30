// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The contexts of `lynx` whose events stay in the main-thread script's realm.
//
// `lynx.getCoreContext()` is web-core's `LynxLocalContext`: what the card
// dispatches on it, the card's own listeners receive.
//
// `lynx.getEngine()` and `lynx.getNative()` are web-core's
// `LynxEngineContextImpl` with two origins: the runtime alone dispatches, and the
// card has the `source`, which registers listeners and has no other member.
// web-core disposes of them after the last event it dispatches there; here nothing
// dispatches after that event either, so no state says that they are disposed of.

import {
  type EventTarget,
  type EventTargets,
  hasEventListener,
} from './event-target.js';
import type { ContextEvent } from './cross-thread-context.js';

export interface CoreContext extends EventTarget {
  postMessage(data: unknown): void;
  /** No listener is run any more. */
  dispose(): void;
}

/** Makes the core context of one card, whose class is made on the card's own `EventTarget`. */
export function createCoreContext(
  { EventTarget }: Pick<EventTargets, 'EventTarget'>,
): CoreContext {
  class Context extends EventTarget {
    #disposed = false;

    override dispatchEvent({ type, data }: ContextEvent): number {
      if (!this.#disposed) {
        super.dispatchEvent(
          { type, data, origin: 'CoreContext' } as ContextEvent,
        );
      }
      return 0;
    }

    postMessage(data: unknown): void {
      this.dispatchEvent({ type: 'message', data });
    }

    dispose(): void {
      this.#disposed = true;
    }
  }

  return new Context();
}

export interface HostContext {
  /** What the card gets. */
  readonly source: Pick<
    EventTarget,
    'addEventListener' | 'removeEventListener'
  >;
  hasEventListener(type: string): boolean;
  dispatchEvent(type: string, data?: unknown[]): void;
}

/** Makes the engine context or the native context of one card. */
export function createHostContext(
  { EventTarget }: Pick<EventTargets, 'EventTarget'>,
  origin: 'ENGINECONTEXT' | 'NATIVECONTEXT',
): HostContext {
  const target = new EventTarget();
  return {
    source: {
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
    },
    hasEventListener: (type) => hasEventListener(target, type),
    dispatchEvent(type, data) {
      target.dispatchEvent({ type, data, origin } as ContextEvent);
    },
  };
}
