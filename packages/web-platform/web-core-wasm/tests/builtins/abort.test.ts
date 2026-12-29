// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Behavior tests for `web-core-wasm:abort` over the real
// `web-core-wasm:event-target` and a stand-in `web-core-wasm:timers` whose
// tasks the test runs by hand.

import {
  afterAll,
  afterEach,
  describe,
  expect,
  it,
  rstest,
} from '@rstest/core';
import * as eventTarget from '../../ts/builtins/event-target.ts';

rstest.mockRequire('web-core-wasm:event-target', () => eventTarget);
rstest.mockRequire('web-core-wasm:timers', () => ({
  runAfter: (delay: number, task: () => void): undefined => {
    timers.push({ delay, task });
    return undefined;
  },
}));

// Node has both globals; the module replaces them, and they are put back for
// the test runner after this file.
const nodeGlobals = ['AbortController', 'AbortSignal'].map(
  (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
);
const { AbortController, AbortSignal } = await import(
  '../../ts/builtins/abort.ts'
);
afterAll(() => {
  for (const [name, descriptor] of nodeGlobals) {
    if (descriptor !== undefined) {
      Object.defineProperty(globalThis, name, descriptor);
    }
  }
});

/** The tasks `runAfter` was handed, in order. */
const timers: { delay: number; task: () => void }[] = [];

/** What the realm's installed reporter was handed. */
const reports: unknown[] = [];
eventTarget.installExceptionReporter(error => {
  reports.push(error);
});

afterEach(() => {
  timers.length = 0;
  reports.length = 0;
});

function caught(body: () => unknown): unknown {
  try {
    body();
  } catch (error) {
    return error;
  }
  throw new Error('nothing was thrown');
}

function nameOf(error: unknown): string {
  return (error as Error).name;
}

describe('AbortController', () => {
  it('is installed as a non-enumerable global, and AbortSignal has no constructor', () => {
    for (const name of ['AbortController', 'AbortSignal']) {
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
      expect(descriptor?.enumerable).toBe(false);
      expect(descriptor?.writable).toBe(true);
    }
    expect(Reflect.get(globalThis, 'AbortSignal')).toBe(AbortSignal);
    expect(caught(() => Reflect.construct(AbortSignal, []))).toBeInstanceOf(
      TypeError,
    );
    const controller = new AbortController();
    expect(controller.signal).toBe(controller.signal);
    expect(controller.signal).toBeInstanceOf(eventTarget.EventTarget);
    expect(Object.prototype.toString.call(controller)).toBe(
      '[object AbortController]',
    );
    expect(Object.prototype.toString.call(controller.signal)).toBe(
      '[object AbortSignal]',
    );
  });

  it('aborts once, with an AbortError by default, firing abort in registration order', () => {
    const controller = new AbortController();
    const { signal } = controller;
    const seen: string[] = [];
    signal.addEventListener('abort', (event: eventTarget.Event) => {
      seen.push(
        `listener ${event.type} ${signal.aborted} ${event.target === signal}`,
      );
    });
    signal.onabort = () => seen.push('onabort');
    signal.addEventListener('abort', () => {
      throw new Error('thrown by a listener');
    });
    signal.addEventListener('abort', () => seen.push('after the throw'));
    expect(signal.aborted).toBe(false);
    expect(signal.reason).toBe(undefined);
    expect(signal.throwIfAborted()).toBe(undefined);

    controller.abort();
    controller.abort('again');

    expect(seen).toEqual([
      'listener abort true true',
      'onabort',
      'after the throw',
    ]);
    expect(reports.map(nameOf)).toEqual(['Error']);
    expect(nameOf(signal.reason)).toBe('AbortError');
    expect(caught(() => signal.throwIfAborted())).toBe(signal.reason);
  });

  it('keeps the reason it is given, and treats an undefined one as none', () => {
    const given = new AbortController();
    const reason = { why: 'given' };
    given.abort(reason);
    expect(given.signal.reason).toBe(reason);
    expect(caught(() => given.signal.throwIfAborted())).toBe(reason);

    const none = new AbortController();
    none.abort(undefined);
    expect(nameOf(none.signal.reason)).toBe('AbortError');

    const falsy = new AbortController();
    falsy.abort(0);
    expect(falsy.signal.aborted).toBe(true);
    expect(falsy.signal.reason).toBe(0);
  });

  it('does not abort on a synthetic abort event', () => {
    const { signal } = new AbortController();
    signal.dispatchEvent(new eventTarget.Event('abort'));
    expect(signal.aborted).toBe(false);
  });
});

describe('AbortSignal.abort and AbortSignal.timeout', () => {
  it('abort answers a signal aborted already, with no event to hear', () => {
    expect(nameOf(AbortSignal.abort().reason)).toBe('AbortError');
    expect(AbortSignal.abort('why').reason).toBe('why');
    expect(AbortSignal.abort()).not.toBe(AbortSignal.abort());
  });

  it('timeout aborts with a TimeoutError when its timer runs', () => {
    const signal = AbortSignal.timeout(250.9);
    const seen: string[] = [];
    signal.addEventListener('abort', () => seen.push(nameOf(signal.reason)));
    expect(timers.map(({ delay }) => delay)).toEqual([250]);
    expect(signal.aborted).toBe(false);

    timers[0]!.task();

    expect(seen).toEqual(['TimeoutError']);
  });

  it('timeout waits past the longest delay the host takes, in steps', () => {
    const signal = AbortSignal.timeout(2 ** 31);
    expect(timers.map(({ delay }) => delay)).toEqual([2_147_483_647]);
    timers[0]!.task();
    expect(signal.aborted).toBe(false);
    expect(timers.map(({ delay }) => delay)).toEqual([2_147_483_647, 1]);
    timers[1]!.task();
    expect(signal.aborted).toBe(true);
  });

  it('timeout converts its delay as an [EnforceRange] unsigned long long', () => {
    for (const delay of [-1, NaN, Infinity, 2 ** 53, 1n, 'x']) {
      expect(caught(() => AbortSignal.timeout(delay))).toBeInstanceOf(
        TypeError,
      );
    }
    expect(timers).toEqual([]);
    AbortSignal.timeout('7');
    AbortSignal.timeout(-0.5);
    expect(timers.map(({ delay }) => Math.abs(delay))).toEqual([7, 0]);
  });
});

describe('AbortSignal.any', () => {
  it('answers an aborted signal for an input aborted already', () => {
    const first = new AbortController();
    const second = new AbortController();
    second.abort('second');
    first.abort('first');
    expect(
      AbortSignal.any([
        new AbortController().signal,
        second.signal,
        first.signal,
      ]).reason,
    )
      .toBe('second');
  });

  it('follows its inputs: the source fires first, then the dependents, with its reason', () => {
    const a = new AbortController();
    const b = new AbortController();
    const any = AbortSignal.any([a.signal, b.signal]);
    const nested = AbortSignal.any([any]);
    const seen: string[] = [];
    any.addEventListener(
      'abort',
      () => seen.push(`any ${String(any.reason)} ${nested.aborted}`),
    );
    nested.addEventListener(
      'abort',
      () => seen.push(`nested ${String(nested.reason)}`),
    );
    b.signal.addEventListener('abort', () => seen.push(`b ${any.aborted}`));

    b.abort('b');
    a.abort('a');

    expect(seen).toEqual(['b true', 'any b true', 'nested b']);
  });

  it('takes any iterable of signals and refuses anything else', () => {
    const controller = new AbortController();
    const any = AbortSignal.any(new Set([controller.signal]));
    controller.abort();
    expect(any.aborted).toBe(true);
    expect(AbortSignal.any([]).aborted).toBe(false);
    for (
      const input of [undefined, 'signal', { length: 0 }, [{}], [controller]]
    ) {
      expect(caught(() => AbortSignal.any(input))).toBeInstanceOf(TypeError);
    }
  });
});

describe('the signal listener option', () => {
  it('removes the listener when the signal aborts, and adds none to an aborted signal', () => {
    const target = new eventTarget.EventTarget();
    const controller = new AbortController();
    let runs = 0;
    const listener = () => {
      runs += 1;
    };
    target.addEventListener('ping', listener, { signal: controller.signal });
    target.dispatchEvent(new eventTarget.Event('ping'));
    controller.abort();
    target.dispatchEvent(new eventTarget.Event('ping'));
    target.addEventListener('ping', listener, { signal: controller.signal });
    target.dispatchEvent(new eventTarget.Event('ping'));

    expect(runs).toBe(1);
    expect(eventTarget.hasEventListener(target, 'ping')).toBe(false);
  });

  it('removes only the registration it came with', () => {
    const target = new eventTarget.EventTarget();
    const controller = new AbortController();
    let runs = 0;
    const listener = () => {
      runs += 1;
    };
    target.addEventListener('ping', listener, { signal: controller.signal });
    target.removeEventListener('ping', listener);
    target.addEventListener('ping', listener);
    controller.abort();
    target.dispatchEvent(new eventTarget.Event('ping'));

    expect(runs).toBe(1);
  });

  it('withdraws the removal from the signal when the listener goes another way', () => {
    const target = new eventTarget.EventTarget();
    const { signal } = new AbortController();
    const state = signal[eventTarget.abortState];
    target.addEventListener('ping', () => {}, { signal, once: true });
    const removed = () => {};
    target.addEventListener('ping', removed, { signal });
    expect(state.algorithms.size).toBe(2);

    target.removeEventListener('ping', removed);
    target.dispatchEvent(new eventTarget.Event('ping'));

    expect(state.algorithms.size).toBe(0);
  });

  it('refuses a signal that is not an AbortSignal, before looking at the callback', () => {
    const target = new eventTarget.EventTarget();
    const { signal } = new AbortController();
    for (const value of [null, {}, Object.create(signal)]) {
      expect(
        caught(() => target.addEventListener('ping', null, { signal: value })),
      )
        .toBeInstanceOf(TypeError);
    }
    expect(target.addEventListener('ping', () => {}, { signal: undefined }))
      .toBe(undefined);
  });
});
