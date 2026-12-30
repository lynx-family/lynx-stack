// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The listeners of the contexts a card reaches through `lynx`
// (`lynx.getEngine()`, `lynx.getNative()`, `lynx.getCoreContext()`,
// `lynx.getJSContext()`).
//
// This is Lynx's `ContextProxy`: an event is a plain object with a `type`, a
// listener is a function called with no receiver, and nothing propagates. The
// Worker's own `EventTarget` takes only its own `Event`, so it cannot carry one.
// A registration has the identity and the options it has in web-core, whose
// contexts are the browser's `EventTarget`: the type, the function and `capture`,
// with `once` and `signal`. A capturing listener is called before the others.
//
// A card can change the prototype of the class, so `createEventTargets` makes
// it once per card.
//
// One listener that throws never ends the dispatch. Where it is reported is
// the card's, and the class is made before the runtime, so the runtime
// installs its reporter as it is made.

const eventTargetListeners = Symbol('eventTargetListeners');

type Listener = (event: unknown) => unknown;

interface Registration {
  listener: Listener;
  capture: boolean;
  once: boolean;
}

/** What a listener is registered with; a boolean is `capture`. */
export type ListenerOptions = boolean | null | {
  capture?: boolean;
  once?: boolean;
  /** An `AbortSignal` of the Worker. */
  signal?: {
    readonly aborted: boolean;
    addEventListener(type: 'abort', listener: () => void): void;
  };
};

function captureOf(options: ListenerOptions | undefined): boolean {
  return Boolean(typeof options === 'object' ? options?.capture : options);
}

/**
 * The error thrown where the standard throws a `DOMException`: an `Error`
 * whose `name` is the `DOMException` name, such as `"InvalidStateError"`.
 */
export function domError(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

/** Whether a lifecycle event has a listener before choosing a legacy hook. */
export function hasEventListener(target: EventTarget, name: string): boolean {
  return target[eventTargetListeners].has(name);
}

export interface EventTarget {
  readonly [eventTargetListeners]: Map<string, Registration[]>;
  addEventListener(
    type: string,
    listener: Listener,
    options?: ListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: Listener,
    options?: ListenerOptions,
  ): void;
  /** Answers native's `NotCanceled`. */
  dispatchEvent(event: { type: string; data?: unknown }): number;
}

export interface EventTargets {
  EventTarget: new() => EventTarget;
  installExceptionReporter(report: (error: unknown) => void): undefined;
  reportException(error: unknown): undefined;
}

/** Makes the event target class of one card and its reporter. */
export function createEventTargets(): EventTargets {
  /**
   * The realm's reporter for an exception it catches and does not propagate.
   *
   * Until a realm installs its own, rethrowing is all this can do: reporting is
   * the realm's, and a swallowed exception with nowhere to go is worse than the
   * pre-isolation behavior. The realm's runtime installs one as it is made.
   */
  let installedReporter: (error: unknown) => void = (error) => {
    throw error;
  };

  function installExceptionReporter(
    report: (error: unknown) => void,
  ): undefined {
    installedReporter = report;
    return undefined;
  }

  /**
   * Reports an exception the way the realm reports an uncaught one, through
   * the reporter its runtime installed, `_ReportError`.
   *
   * For the other built-ins that run callbacks on the realm's behalf and
   * isolate them the way a listener is isolated, such as
   * `animation-frame.ts`. The reporter is read at the call, so each reports
   * through whichever one is installed then.
   */
  function reportException(error: unknown): undefined {
    installedReporter(error);
    return undefined;
  }

  class EventTarget {
    readonly [eventTargetListeners] = new Map<string, Registration[]>();

    addEventListener(
      type: string,
      listener: Listener,
      options?: ListenerOptions,
    ): void {
      const { once = false, signal } = Object(options) as Exclude<
        ListenerOptions,
        boolean | null
      >;
      if (typeof listener !== 'function' || signal?.aborted) return;
      const capture = captureOf(options);
      const list = this[eventTargetListeners].get(type) ?? [];
      if (
        list.some((entry) =>
          entry.listener === listener && entry.capture === capture
        )
      ) {
        return;
      }
      list.push({ listener, capture, once });
      this[eventTargetListeners].set(type, list);
      signal?.addEventListener('abort', () => {
        this.removeEventListener(type, listener, capture);
      });
    }

    removeEventListener(
      type: string,
      listener: Listener,
      options?: ListenerOptions,
    ): void {
      const capture = captureOf(options);
      const list = this[eventTargetListeners].get(type)?.filter((entry) =>
        entry.listener !== listener || entry.capture !== capture
      );
      if (list?.length) this[eventTargetListeners].set(type, list);
      else this[eventTargetListeners].delete(type);
    }

    dispatchEvent(event: { type: string; data?: unknown }): number {
      const { type } = event;
      const list = this[eventTargetListeners].get(type) ?? [];
      // A copy, so a listener added during this dispatch does not run in it; one
      // removed by an earlier listener is no longer in the live list.
      for (
        const entry of [
          ...list.filter(({ capture }) => capture),
          ...list.filter(({ capture }) => !capture),
        ]
      ) {
        const { listener, capture, once } = entry;
        if (!this[eventTargetListeners].get(type)?.includes(entry)) continue;
        if (once) this.removeEventListener(type, listener, capture);
        try {
          listener(event);
        } catch (error) {
          reportException(error);
        }
      }
      return 0;
    }
  }

  return { EventTarget, installExceptionReporter, reportException };
}
