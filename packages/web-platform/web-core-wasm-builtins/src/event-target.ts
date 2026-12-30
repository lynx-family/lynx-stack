// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The listeners of the contexts a card reaches through `lynx`
// (`lynx.getEngine()`, `lynx.getNative()`, `lynx.getCoreContext()`,
// `lynx.getJSContext()`).
//
// They are the Worker's own `EventTarget`, as web-core's are the browser's, so the
// identity, the options and the order of the listeners are its own. A listener is
// registered as a function around it, which gives it the plain event of Lynx and
// reports what it throws as an error of its card: the Worker's own report does not
// say which card's it is.

export interface ContextEvent {
  type: string;
  data?: unknown;
  origin?: string | undefined;
}

type Listener = (event: ContextEvent) => unknown;

/** What a listener is registered with; a boolean is `capture`. */
export type ListenerOptions = boolean | null | {
  capture?: boolean;
  once?: boolean;
  /** An `AbortSignal` of the Worker. */
  signal?: object;
};

interface Dispatched {
  event: ContextEvent;
  heard: boolean;
}

type Registered = ((dispatched: { detail: Dispatched }) => void) | null;

/** The two constructors of the Worker this is written over. */
export interface EventGlobals {
  EventTarget: new() => {
    addEventListener(
      type: string,
      listener: Registered,
      options?: ListenerOptions,
    ): void;
    removeEventListener(
      type: string,
      listener: Registered,
      options?: ListenerOptions,
    ): void;
    dispatchEvent(event: object): boolean;
  };
  CustomEvent: new(type: string, init: { detail: Dispatched }) => object;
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

/** Makes one context of a card, whose listeners' exceptions go to `report`. */
export function createContext(
  { EventTarget, CustomEvent }: EventGlobals,
  report: (error: unknown) => void,
) {
  const target = new EventTarget();
  const registered = new WeakMap<Listener, Registered>();

  /** What stands for `listener` in `target`: one function for each, so that a registration has the identity of its listener. */
  function around(listener: Listener): Registered {
    if (typeof listener !== 'function') return null;
    const known = registered.get(listener);
    if (known) return known;
    const made: Registered = ({ detail }) => {
      detail.heard = true;
      try {
        listener(detail.event);
      } catch (error) {
        report(error);
      }
    };
    registered.set(listener, made);
    return made;
  }

  return {
    /** What a card registers with. */
    source: {
      addEventListener(
        type: string,
        listener: Listener,
        options?: ListenerOptions,
      ): void {
        target.addEventListener(type, around(listener), options);
      },
      removeEventListener(
        type: string,
        listener: Listener,
        options?: ListenerOptions,
      ): void {
        target.removeEventListener(type, around(listener), options);
      },
    },
    /** Runs the listeners of `event` and answers whether there was one. */
    dispatch(event: ContextEvent): boolean {
      const detail = { event, heard: false };
      target.dispatchEvent(new CustomEvent(event.type, { detail }));
      return detail.heard;
    },
  };
}
