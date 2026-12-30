// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The DOM Standard's `AbortController` and `AbortSignal` (§3.1–3.2).
// `createAbort` puts both on the card's scope, as `timers.ts` puts the timers.
// A card can change the prototypes of both, so each card has classes of its own.
//
// Native Lynx installs lynx-core's polyfill on the
// background thread only (`js_libraries/lynx-core/src/modules/fetch/AbortController.ts`, an
// `EventEmitter` with no `throwIfAborted`, no static methods, and an `abort`
// that fires again on every call). web-core passes the browser's classes
// through on both threads: the BTS is a Worker and the MTS an iframe window.
// This module is the standard's, for the main-thread script; the background
// script has the browser's.
//
// Nothing in the engine takes a signal except `addEventListener`'s `signal`
// option (`event-target.ts`, and the element handles of
// `element-papi.ts`): there is no `fetch`, and the WebSocket and
// EventSource standards take none.
//
// A dependent signal (`AbortSignal.any`) is held strongly by its sources until
// they abort, where the standard holds it weakly and keeps it only while it
// has listeners or algorithms. With no `fetch` there is no per-request
// `any([lifetime, timeout])` to collect, so the weak set and its liveness
// rule are not built.
//
// `AbortSignal.timeout` waits on the realm's timer schedule through
// `timers.ts`, not through the `setTimeout` global, so a pending one
// keeps a closed `ShadowRealm` child as a pending `setTimeout` does. Its
// reasons are `Error`s named after the `DOMException`, as everywhere in the
// engine.

import {
  abortState,
  type AbortState,
  domError,
  type Event,
  type EventTarget,
  type EventTargets,
  installEventHandler,
} from './event-target.js';
import type { RealmTimers } from './timers.js';

export interface AbortSignal extends EventTarget {
  readonly [abortState]: SignalState;
  onabort: ((event: Event) => void) | null;
  readonly aborted: boolean;
  readonly reason: unknown;
  throwIfAborted(): undefined;
}

export interface AbortSignalConstructor {
  /** Refuses a script, which has no key. */
  new(key?: typeof constructing): AbortSignal;
  abort(reason?: unknown): AbortSignal;
  timeout(milliseconds: unknown): AbortSignal;
  any(signals: unknown): AbortSignal;
}

export interface AbortController {
  readonly signal: AbortSignal;
  abort(reason?: unknown): undefined;
}

export interface Abort {
  AbortController: new() => AbortController;
  AbortSignal: AbortSignalConstructor;
}

/** What the standard keeps on a signal beyond what a listener reads. */
interface SignalState extends AbortState {
  readonly signal: AbortSignal;
  /** Set on a signal `any` made: the non-dependent signals it follows. */
  sources: Set<SignalState> | undefined;
  readonly dependents: Set<SignalState>;
}

/** The longest delay the host's timer schedule takes in one wait. */
const MAX_DELAY = 2_147_483_647;

const constructing = Symbol('constructing');

/** WebIDL's `[EnforceRange] unsigned long long`. */
function enforceRange(value: unknown): number {
  const number = Math.trunc(+(value as number));
  if (
    !Number.isFinite(number) || number < 0 || number > Number.MAX_SAFE_INTEGER
  ) {
    throw new TypeError('AbortSignal.timeout: the delay is out of range');
  }
  return number;
}

/** Makes the two classes of one card and puts them on its `scope`. */
export function createAbort(
  scope: object,
  { dispatchEventListeners, Event, EventTarget }: Pick<
    EventTargets,
    'dispatchEventListeners' | 'Event' | 'EventTarget'
  >,
  { runAfter }: Pick<RealmTimers, 'runAfter'>,
): Abort {
  function stateOf(signal: unknown): SignalState {
    if (
      signal !== null && typeof signal === 'object'
      && Object.hasOwn(signal, abortState)
    ) {
      return (signal as AbortSignal)[abortState];
    }
    throw new TypeError('not an AbortSignal');
  }

  /** The standard's "run the abort steps". */
  function runAbortSteps(state: SignalState): undefined {
    const algorithms = [...state.algorithms];
    state.algorithms.clear();
    for (const algorithm of algorithms) algorithm();
    dispatchEventListeners(state.signal, new Event('abort'));
    return undefined;
  }

  /** The standard's "signal abort". */
  function signalAbort(state: SignalState, reason: unknown): undefined {
    if (state.reason !== undefined) return undefined;
    state.reason = reason === undefined
      ? domError('AbortError', 'signal is aborted without reason')
      : reason;
    const dependents: SignalState[] = [];
    for (const dependent of state.dependents) {
      if (dependent.reason === undefined) {
        dependent.reason = state.reason;
        dependents.push(dependent);
      }
    }
    state.dependents.clear();
    runAbortSteps(state);
    for (const dependent of dependents) {
      dependent.sources = undefined;
      runAbortSteps(dependent);
    }
    return undefined;
  }

  function after(milliseconds: number, task: () => void): undefined {
    const wait = Math.min(milliseconds, MAX_DELAY);
    return runAfter(
      wait,
      milliseconds > wait ? () => after(milliseconds - wait, task) : task,
    );
  }

  class AbortSignal extends EventTarget {
    declare [abortState]: SignalState;
    declare onabort: ((event: Event) => void) | null;

    constructor(key?: typeof constructing) {
      if (key !== constructing) throw new TypeError('Illegal constructor');
      super();
      this[abortState] = {
        reason: undefined,
        algorithms: new Set(),
        signal: this,
        sources: undefined,
        dependents: new Set(),
      };
      installEventHandler(this, 'abort');
    }

    static abort(reason?: unknown): AbortSignal {
      const signal = new AbortSignal(constructing);
      signal[abortState].reason = reason === undefined
        ? domError('AbortError', 'signal is aborted without reason')
        : reason;
      return signal;
    }

    static timeout(milliseconds: unknown): AbortSignal {
      const delay = enforceRange(milliseconds);
      const signal = new AbortSignal(constructing);
      after(delay, () => {
        signalAbort(
          signal[abortState],
          domError('TimeoutError', 'signal timed out'),
        );
      });
      return signal;
    }

    /** The standard's "create a dependent abort signal". */
    static any(signals: unknown): AbortSignal {
      if (
        signals === null
        || (typeof signals !== 'object' && typeof signals !== 'function')
      ) {
        throw new TypeError(
          'AbortSignal.any requires a sequence of AbortSignals',
        );
      }
      const states = [...(signals as Iterable<unknown>)].map(stateOf);
      const result = new AbortSignal(constructing);
      const resultState = result[abortState];
      const aborted = states.find((state) => state.reason !== undefined);
      if (aborted !== undefined) {
        resultState.reason = aborted.reason;
        return result;
      }
      const sources = new Set<SignalState>();
      for (const state of states) {
        for (const source of state.sources ?? [state]) {
          sources.add(source);
          source.dependents.add(resultState);
        }
      }
      resultState.sources = sources;
      return result;
    }

    get aborted(): boolean {
      return this[abortState].reason !== undefined;
    }

    get reason(): unknown {
      return this[abortState].reason;
    }

    throwIfAborted(): undefined {
      const { reason } = this[abortState];
      if (reason !== undefined) throw reason;
      return undefined;
    }

    override get [Symbol.toStringTag]() {
      return 'AbortSignal';
    }
  }

  class AbortController {
    readonly #signal = new AbortSignal(constructing);

    get signal(): AbortSignal {
      return this.#signal;
    }

    abort(reason?: unknown): undefined {
      return signalAbort(this.#signal[abortState], reason);
    }

    get [Symbol.toStringTag]() {
      return 'AbortController';
    }
  }

  // An assignment is enough: the scope a card is given already has both names,
  // not enumerable, as the platform's global has them, and an assignment to an
  // existing property keeps its attributes.
  const globals = scope as {
    AbortController: unknown;
    AbortSignal: unknown;
  };
  globals.AbortController = AbortController;
  globals.AbortSignal = AbortSignal;

  return {
    AbortController,
    AbortSignal,
  };
}
