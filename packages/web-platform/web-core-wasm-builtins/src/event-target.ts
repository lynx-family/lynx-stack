// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The listeners of the contexts a card reaches through `lynx`
// (`lynx.getEngine()`, `lynx.getJSContext()`).
//
// This is Lynx's `ContextProxy` and not the DOM's `EventTarget`: an event is a
// plain object with a `type`, a listener is a function called with no
// receiver, and there are no options, no propagation and no cancellation. The
// Worker's own `EventTarget` takes only its own `Event`, so it cannot carry
// one.
//
// A card can change the prototype of the class, so `createEventTargets` makes
// it once per card.
//
// One listener that throws never ends the dispatch. Where it is reported is
// the card's, and the class is made before the runtime, so the runtime
// installs its reporter as it is made.

const eventTargetListeners = Symbol('eventTargetListeners');

type Listener = (event: unknown) => unknown;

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
  readonly [eventTargetListeners]: Map<string, Listener[]>;
  addEventListener(type: string, listener: Listener): void;
  removeEventListener(type: string, listener: Listener): void;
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
    readonly [eventTargetListeners] = new Map<string, Listener[]>();

    addEventListener(type: string, listener: Listener): void {
      const listeners = this[eventTargetListeners].get(type);
      if (listeners === undefined) {
        this[eventTargetListeners].set(type, [listener]);
      } else if (!listeners.includes(listener)) {
        listeners.push(listener);
      }
    }

    removeEventListener(type: string, listener: Listener): void {
      const listeners = this[eventTargetListeners].get(type);
      const index = listeners?.indexOf(listener) ?? -1;
      if (listeners === undefined || index === -1) return;
      listeners.splice(index, 1);
      if (listeners.length === 0) this[eventTargetListeners].delete(type);
    }

    dispatchEvent(event: { type: string; data?: unknown }): number {
      const { type } = event;
      // A snapshot prevents a listener added during this dispatch from running
      // in it. Looking each entry up in the live list also honors removals made
      // by an earlier callback.
      for (const listener of [...this[eventTargetListeners].get(type) ?? []]) {
        if (!this[eventTargetListeners].get(type)?.includes(listener)) continue;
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
