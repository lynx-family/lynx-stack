// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The realm-local `EventTarget` the runtime modules build on. A card reaches the
// classes through its events and contexts and can change their prototypes, so
// `createEventTargets` makes them once per card.
//
// Listeners never cross the host boundary. The capture bit participates in
// listener identity even on a standalone target with no ancestor path for it
// to reorder, as EventTarget's `(type, callback, capture)` rules say.
//
// One listener that throws never ends the dispatch (DOM's "inner invoke").
// Where it is reported is realm-specific, and the classes are made before the
// runtime, so each runtime installs its own reporter as it is made.
//
// A target here has no parent, so an event's path is the target alone. No
// realm has a `DOMException` class, so `domError` is the one shape every
// module here throws one as.
//
// `AbortSignal` is `abort.ts`'s, which is made after these classes, so the
// part of a signal that `addEventListener`'s `signal` option reads is declared
// here under `abortState`. A listener's removal is filed with its signal only
// while the listener is registered, so a signal holds a target no longer than
// that.

const eventTargetListeners = Symbol('eventTargetListeners');

/** The key an `AbortSignal` keeps its `AbortState` under. */
export const abortState = Symbol('abortState');

/** What the DOM Standard keeps on an `AbortSignal`, as far as a listener needs it. */
export interface AbortState {
  /** `undefined` until the signal is aborted, which is how the standard defines "aborted". */
  reason: unknown;
  /** The abort algorithms, run once in order when the signal aborts. */
  readonly algorithms: Set<() => void>;
}

/**
 * `AddEventListenerOptions.signal`, converted as WebIDL converts it: absent,
 * or an `AbortSignal`, or a `TypeError`.
 */
export function signalOption(options: unknown): AbortState | undefined {
  const signal = listenerOption(options, 'signal');
  if (signal === undefined) return undefined;
  if (
    signal !== null && typeof signal === 'object'
    && Object.hasOwn(signal, abortState)
  ) {
    return (signal as { [abortState]: AbortState })[abortState];
  }
  throw new TypeError('the \'signal\' listener option must be an AbortSignal');
}

/** What a dispatch writes on an `Event`, under a module-private key. */
interface EventState {
  target: EventTarget | null;
  currentTarget: EventTarget | null;
  eventPhase: number;
  stopped: boolean;
  immediate: boolean;
  canceled: boolean;
  inPassiveListener: boolean;
}

const eventState = Symbol('eventState');

/**
 * The error thrown where the standard throws a `DOMException`: an `Error`
 * whose `name` is the `DOMException` name, such as `"SyntaxError"` or
 * `"InvalidStateError"`. No realm has a `DOMException` class, so a card that
 * tells the failures apart reads `error.name`.
 */
export function domError(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

function readInit(init: unknown, name: string): unknown {
  if (init === undefined || init === null) return undefined;
  if (typeof init !== 'object' && typeof init !== 'function') {
    throw new TypeError('an event init dictionary must be an object');
  }
  return Reflect.get(init, name);
}

interface RuntimeEventListener {
  callback: Function | object;
  capture: boolean;
  once: boolean;
  passive: boolean;
  /** The signal it was registered with, and the removal filed there. */
  signal?: AbortState;
  abort?: () => void;
}

/**
 * Reads one object-shaped listener option without widening the public input.
 */
function listenerOption(options: unknown, name: string): unknown {
  return options && typeof options === 'object'
    ? Reflect.get(options, name)
    : undefined;
}

function captureOf(options: unknown): boolean {
  return typeof options === 'boolean'
    ? options
    : Boolean(listenerOption(options, 'capture'));
}

/** Whether a lifecycle event has a listener before choosing a legacy hook. */
export function hasEventListener(target: EventTarget, name: string): boolean {
  return target[eventTargetListeners].has(name);
}

/**
 * Installs one `on<name>` accessor whose value participates in dispatch as a
 * plain listener, the way an HTML event handler IDL attribute does.
 *
 * What is registered is an internal wrapper, never the assigned function
 * itself. That is what keeps `target.onmessage = f` and
 * `target.addEventListener("message", f)` two separate registrations: they
 * share no identity, so neither dedups against the other and removing one
 * leaves the other — which is what the DOM does, and what registering `f`
 * directly would get wrong in both directions.
 *
 * The wrapper is registered once, on the first assignment, and stays. So the
 * handler keeps its place in the listener order across reassignment, and
 * assigning `null` silences it without moving it — again as the DOM does.
 */
export function installEventHandler(target: object, name: string): undefined {
  const handler: { current: Function | null } = { current: null };
  function invoke(this: object, event: unknown) {
    if (typeof handler.current === 'function') {
      handler.current.call(this, event);
    }
  }
  let registered = false;
  Object.defineProperty(target, `on${name}`, {
    configurable: true,
    enumerable: true,
    get() {
      return handler.current;
    },
    set(value: unknown) {
      handler.current = typeof value === 'function' ? value : null;
      if (!registered) {
        this.addEventListener(name, invoke, false);
        registered = true;
      }
    },
  });
  return undefined;
}

/** The DOM's `Event`, for a target with no parent. */
export interface Event {
  readonly [eventState]: EventState;
  readonly type: string;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly composed: boolean;
  readonly target: EventTarget | null;
  readonly currentTarget: EventTarget | null;
  readonly eventPhase: number;
  readonly defaultPrevented: boolean;
  preventDefault(): undefined;
  stopPropagation(): undefined;
  stopImmediatePropagation(): undefined;
  readonly [Symbol.toStringTag]: string;
}

/** HTML's `MessageEvent`, without `source` windows or transferred ports. */
export interface MessageEvent extends Event {
  readonly data: unknown;
  readonly origin: string;
  readonly lastEventId: string;
  readonly source: null;
  readonly ports: readonly unknown[];
}

/** The WebSockets Standard's `CloseEvent`. */
export interface CloseEvent extends Event {
  readonly wasClean: boolean;
  readonly code: number;
  readonly reason: string;
}

export interface EventTarget {
  readonly [eventTargetListeners]: Map<string, RuntimeEventListener[]>;
  addEventListener(
    eventName: unknown,
    callback: unknown,
    options?: unknown,
  ): undefined;
  removeEventListener(
    eventName: unknown,
    callback: unknown,
    options?: unknown,
  ): undefined;
  dispatchEvent(event: unknown): boolean;
  readonly [Symbol.toStringTag]: string;
}

/** The constructor of an event class of a card. */
interface EventConstructor<E extends Event> {
  readonly NONE: 0;
  readonly CAPTURING_PHASE: 1;
  readonly AT_TARGET: 2;
  readonly BUBBLING_PHASE: 3;
  new(type: unknown, eventInitDict?: unknown): E;
}

export interface EventTargets {
  Event: EventConstructor<Event>;
  MessageEvent: EventConstructor<MessageEvent>;
  CloseEvent: EventConstructor<CloseEvent>;
  EventTarget: new() => EventTarget;
  /** Runs one target's listeners for an event, and answers what `dispatchEvent` answers. */
  dispatchEventListeners(target: EventTarget, event: unknown): boolean;
  installExceptionReporter(report: (error: unknown) => void): undefined;
  reportException(error: unknown): undefined;
}

/**
 * Makes the event classes of one card and its reporter. The classes are the
 * card's own, since its script reaches their prototypes and may write on them.
 */
export function createEventTargets(): EventTargets {
  /** The DOM's `Event`, for a target with no parent. */
  class Event {
    static readonly NONE = 0;
    static readonly CAPTURING_PHASE = 1;
    static readonly AT_TARGET = 2;
    static readonly BUBBLING_PHASE = 3;

    declare [eventState]: EventState;
    readonly type: string;
    readonly bubbles: boolean;
    readonly cancelable: boolean;
    readonly composed: boolean;

    constructor(type: unknown, eventInitDict?: unknown) {
      if (arguments.length === 0) {
        throw new TypeError('Event requires a type');
      }
      this.type = String(type);
      this.bubbles = Boolean(readInit(eventInitDict, 'bubbles'));
      this.cancelable = Boolean(readInit(eventInitDict, 'cancelable'));
      this.composed = Boolean(readInit(eventInitDict, 'composed'));
      this[eventState] = {
        target: null,
        currentTarget: null,
        eventPhase: 0,
        stopped: false,
        immediate: false,
        canceled: false,
        inPassiveListener: false,
      };
    }

    get target(): EventTarget | null {
      return this[eventState].target;
    }

    get currentTarget(): EventTarget | null {
      return this[eventState].currentTarget;
    }

    get eventPhase(): number {
      return this[eventState].eventPhase;
    }

    get defaultPrevented(): boolean {
      return this[eventState].canceled;
    }

    preventDefault(): undefined {
      const state = this[eventState];
      if (this.cancelable && !state.inPassiveListener) state.canceled = true;
      return undefined;
    }

    stopPropagation(): undefined {
      this[eventState].stopped = true;
      return undefined;
    }

    stopImmediatePropagation(): undefined {
      this[eventState].stopped = true;
      this[eventState].immediate = true;
      return undefined;
    }

    get [Symbol.toStringTag]() {
      return 'Event';
    }
  }

  /** HTML's `MessageEvent`, without `source` windows or transferred ports. */
  class MessageEvent extends Event {
    readonly data: unknown;
    readonly origin: string;
    readonly lastEventId: string;
    readonly source: null;
    readonly ports: readonly unknown[];

    constructor(type: unknown, eventInitDict?: unknown) {
      super(type, eventInitDict);
      this.data = eventInitDict === undefined || eventInitDict === null
        ? null
        : Reflect.has(Object(eventInitDict), 'data')
        ? readInit(eventInitDict, 'data')
        : null;
      const origin = readInit(eventInitDict, 'origin');
      this.origin = origin === undefined ? '' : String(origin);
      const lastEventId = readInit(eventInitDict, 'lastEventId');
      this.lastEventId = lastEventId === undefined ? '' : String(lastEventId);
      this.source = null;
      this.ports = Object.freeze([]);
    }

    override get [Symbol.toStringTag]() {
      return 'MessageEvent';
    }
  }

  /** The WebSockets Standard's `CloseEvent`. */
  class CloseEvent extends Event {
    readonly wasClean: boolean;
    readonly code: number;
    readonly reason: string;

    constructor(type: unknown, eventInitDict?: unknown) {
      super(type, eventInitDict);
      this.wasClean = Boolean(readInit(eventInitDict, 'wasClean'));
      const code = readInit(eventInitDict, 'code');
      this.code = code === undefined ? 0 : Number(code) & 0xffff;
      const reason = readInit(eventInitDict, 'reason');
      this.reason = reason === undefined ? '' : String(reason);
    }

    override get [Symbol.toStringTag]() {
      return 'CloseEvent';
    }
  }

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

  /** Takes one registration out of a target's list, by identity. */
  function dropListener(
    target: EventTarget,
    name: string,
    listener: RuntimeEventListener,
  ): undefined {
    const listeners = target[eventTargetListeners].get(name);
    const index = listeners === undefined ? -1 : listeners.indexOf(listener);
    if (listeners === undefined || index === -1) return undefined;
    listeners.splice(index, 1);
    if (listeners.length === 0) {
      target[eventTargetListeners].delete(name);
    }
    if (listener.abort !== undefined) {
      listener.signal?.algorithms.delete(listener.abort);
    }
    return undefined;
  }

  /**
   * Runs one target's listeners for an event, isolated from one another, and
   * answers what `dispatchEvent` answers: whether nothing cancelled the event.
   */
  function dispatchEventListeners(target: EventTarget, event: unknown) {
    if (
      event === null
      || (typeof event !== 'object' && typeof event !== 'function')
    ) {
      throw new TypeError('dispatchEvent requires an event object');
    }

    const name = String(Reflect.get(event, 'type'));
    const state = event instanceof Event ? event[eventState] : undefined;
    if (state !== undefined) {
      if (state.currentTarget !== null) {
        throw domError(
          'InvalidStateError',
          'the event is already being dispatched',
        );
      }
      state.target = target;
      state.currentTarget = target;
      state.eventPhase = Event.AT_TARGET;
    }
    try {
      runListeners(target, name, event, state);
    } finally {
      if (state !== undefined) {
        state.currentTarget = null;
        state.inPassiveListener = false;
        state.eventPhase = Event.NONE;
        state.stopped = false;
        state.immediate = false;
      }
    }
    return Reflect.get(event, 'defaultPrevented') !== true;
  }

  function runListeners(
    target: EventTarget,
    name: string,
    event: object,
    state: EventState | undefined,
  ): undefined {
    const listeners = target[eventTargetListeners].get(name);
    if (listeners === undefined) {
      return undefined;
    }

    // Only explicitly cancelable, realm-local Events need to switch modes.
    // Ordinary messages, lifecycle records and non-cancelable Events skip it.
    const cancelable = state !== undefined && (event as Event).cancelable
      ? state
      : undefined;

    // A snapshot prevents a listener added during this dispatch from running
    // in it. Looking each entry up in the live list also honors removals made
    // by an earlier callback.
    for (const listener of listeners.slice()) {
      const live = target[eventTargetListeners].get(name);
      if (live === undefined || !live.includes(listener)) {
        continue;
      }
      if (listener.once) {
        target.removeEventListener(name, listener.callback, listener.capture);
      }

      if (cancelable !== undefined) {
        cancelable.inPassiveListener = listener.passive;
      }
      // The exception one listener throws is reported, not propagated: the
      // listeners behind it still run, and the caller of dispatchEvent — a host
      // entry, or a script that knows nothing of who listens — sees none of it.
      try {
        if (typeof listener.callback === 'function') {
          Reflect.apply(listener.callback, target, [event]);
        } else {
          const handleEvent = Reflect.get(listener.callback, 'handleEvent');
          if (typeof handleEvent === 'function') {
            Reflect.apply(handleEvent, listener.callback, [event]);
          }
        }
      } catch (error) {
        reportException(error);
      }
      if (state?.immediate) {
        break;
      }
    }
    return undefined;
  }

  class EventTarget {
    declare [eventTargetListeners]: Map<string, RuntimeEventListener[]>;

    constructor() {
      this[eventTargetListeners] = new Map();
    }

    addEventListener(
      eventName: unknown,
      callback: unknown,
      options?: unknown,
    ): undefined {
      if (
        callback !== null && callback !== undefined
        && typeof callback !== 'function' && typeof callback !== 'object'
      ) {
        throw new TypeError('an event listener must be a function or object');
      }
      const capture = captureOf(options);
      const once = Boolean(listenerOption(options, 'once'));
      const passive = listenerOption(options, 'passive');
      const signal = signalOption(options);
      if (
        callback === null || callback === undefined
        || signal?.reason !== undefined
      ) {
        return undefined;
      }

      const name = String(eventName);
      let listeners = this[eventTargetListeners].get(name);
      if (listeners === undefined) {
        listeners = [];
        this[eventTargetListeners].set(name, listeners);
      }
      if (
        listeners.some(
          (listener) =>
            listener.callback === callback && listener.capture === capture,
        )
      ) {
        return undefined;
      }
      const listener: RuntimeEventListener = {
        callback,
        capture,
        once,
        passive: passive === undefined || Boolean(passive),
      };
      listeners.push(listener);
      if (signal !== undefined) {
        listener.signal = signal;
        listener.abort = () => dropListener(this, name, listener);
        signal.algorithms.add(listener.abort);
      }
      return undefined;
    }

    removeEventListener(
      eventName: unknown,
      callback: unknown,
      options?: unknown,
    ): undefined {
      if (callback === null || callback === undefined) {
        return undefined;
      }
      const name = String(eventName);
      const listeners = this[eventTargetListeners].get(name);
      if (listeners === undefined) {
        return undefined;
      }
      const capture = captureOf(options);
      const listener = listeners.find(
        (entry) => entry.callback === callback && entry.capture === capture,
      );
      if (listener !== undefined) dropListener(this, name, listener);
      return undefined;
    }

    dispatchEvent(event: unknown): boolean {
      return dispatchEventListeners(this, event);
    }

    get [Symbol.toStringTag]() {
      return 'EventTarget';
    }
  }

  return {
    CloseEvent,
    Event,
    EventTarget,
    MessageEvent,
    dispatchEventListeners,
    installExceptionReporter,
    reportException,
  };
}
