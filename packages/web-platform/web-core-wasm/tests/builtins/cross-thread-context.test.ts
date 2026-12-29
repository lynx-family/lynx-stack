// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { beforeAll, describe, expect, it, rstest } from '@rstest/core';
import * as eventTarget from '../../ts/builtins/event-target.ts';
rstest.mockRequire('web-core-wasm:event-target', () => eventTarget);
import type { ContextEvent } from '../../ts/builtins/cross-thread-context.ts';
import type * as contextModule from '../../ts/builtins/cross-thread-context.ts';
let createCrossThreadContext: typeof contextModule.createCrossThreadContext;
beforeAll(async () => {
  ({ createCrossThreadContext } = await import(
    '../../ts/builtins/cross-thread-context.ts'
  ));
});

describe('EventTarget listener isolation', () => {
  it('defaults every event type to passive while preserving explicit opt-out and identity', () => {
    const target = new eventTarget.EventTarget();
    const cancel = (event: eventTarget.Event) => event.preventDefault();
    for (
      const options of [undefined, false, true, {}, { passive: true }, {
        passive: undefined,
      }]
    ) {
      const event = new eventTarget.Event('change', { cancelable: true });
      target.addEventListener('change', cancel, options);
      target.addEventListener('change', cancel, {
        capture: options === true,
        passive: false,
      });
      expect(target.dispatchEvent(event)).toBe(true);
      expect(event.defaultPrevented).toBe(false);
      target.removeEventListener('change', cancel, options);
      event.preventDefault();
      expect(event.defaultPrevented).toBe(true);
    }
    target.addEventListener('change', { handleEvent: cancel }, {
      passive: false,
    });
    expect(target.dispatchEvent(new eventTarget.Event('change'))).toBe(true);
    expect(
      target.dispatchEvent(
        new eventTarget.Event('change', { cancelable: true }),
      ),
    ).toBe(false);
  });

  it('isolates passive state across throwing, nested and once listeners', () => {
    const reports: unknown[] = [];
    eventTarget.installExceptionReporter(error => {
      reports.push(error);
    });
    const target = new eventTarget.EventTarget();
    const seen: boolean[] = [];
    target.addEventListener(
      'inner',
      (e: eventTarget.Event) => e.preventDefault(),
      { passive: false },
    );
    target.addEventListener('outer', (e: eventTarget.Event) => {
      seen.push(
        target.dispatchEvent(
          new eventTarget.Event('inner', { cancelable: true }),
        ),
      );
      e.preventDefault();
      seen.push(e.defaultPrevented);
      target.dispatchEvent(e);
    }, { once: true });
    target.addEventListener(
      'outer',
      (e: eventTarget.Event) => e.preventDefault(),
      { passive: false, once: true },
    );
    target.addEventListener(
      'outer',
      (e: eventTarget.Event) => e.preventDefault(),
    );
    expect(
      target.dispatchEvent(
        new eventTarget.Event('outer', { cancelable: true }),
      ),
    ).toBe(false);
    expect(seen).toEqual([false, false]);
    expect(reports).toHaveLength(1);
    expect((reports[0] as Error).name).toBe('InvalidStateError');
    expect(
      target.dispatchEvent(
        new eventTarget.Event('outer', { cancelable: true }),
      ),
    ).toBe(true);
  });

  it('keeps listener order, once removal and the dispatch result when one throws', () => {
    // The reporter is one binding per realm; this suite's realm installs the
    // recorder below and nothing else here dispatches through it.
    const reports: unknown[] = [];
    eventTarget.installExceptionReporter(error => {
      reports.push(error);
    });
    const target = new eventTarget.EventTarget();
    const order: string[] = [];
    const failure = Error('plain listener failed');
    const first = () => {
      order.push('first');
      throw failure;
    };
    const once = () => {
      order.push('once');
    };
    const last = () => {
      order.push('last');
    };
    target.addEventListener('x', first);
    target.addEventListener('x', once, { once: true });
    target.addEventListener('x', last);
    expect(target.dispatchEvent({ type: 'x' })).toBe(true);
    expect(order).toEqual(['first', 'once', 'last']);
    expect(reports).toEqual([failure]);
    // The `once` listener is gone, the throwing one is not, and the result
    // still says only whether the event was cancelled.
    expect(target.dispatchEvent({ type: 'x', defaultPrevented: true })).toBe(
      false,
    );
    expect(order).toEqual(['first', 'once', 'last', 'first', 'last']);
    expect(reports).toEqual([failure, failure]);
  });
});

describe('native Lynx Context contract', () => {
  it('preserves FIFO and queued payload references until the structured clone copies the send', () => {
    const context = createCrossThreadContext('CoreContext');
    const sent: ContextEvent[] = [];
    const heard: unknown[] = [];
    context.addEventListener('change', (e: unknown) => heard.push(e));
    const first = { type: 'change', data: { value: 1 } };
    expect(context.dispatchEvent(first)).toBe(0);
    first.data.value = 2;
    context.dispatchEvent({ type: 'change', data: null });
    // `structuredClone` stands in for the Worker transport's own copy.
    context.connect(event => sent.push(structuredClone(event)));
    first.data.value = 3;
    context.postMessage(undefined);
    expect(sent).toEqual([
      { type: 'change', data: { value: 2 }, origin: 'CoreContext' },
      { type: 'change', data: null, origin: 'CoreContext' },
      { type: 'message', origin: 'CoreContext' },
    ]);
    expect(heard).toEqual([]);
    context.receive(sent[1]!);
    expect(heard).toEqual([sent[1]]);
  });

  it('validates native arguments and ignores DOM listener options', () => {
    const context = createCrossThreadContext();
    for (const invalid of [null, {}, { type: 1, data: 0 }, { type: 'x' }]) {
      expect(() => context.dispatchEvent(invalid as ContextEvent)).toThrow();
    }
    expect(() => context.postMessage()).toThrow();
    expect(() => context.addEventListener(1, () => {})).toThrow();
    expect(() => context.addEventListener('x', { handleEvent() {} })).toThrow();
    expect(() => context.removeEventListener('x', null)).toThrow();
    const receivers: unknown[] = [];
    function listener(this: unknown) {
      receivers.push(this);
    }
    context.addEventListener('x', listener, { once: true, capture: true });
    context.addEventListener('x', listener, false);
    context.receive({ type: 'x', data: undefined, origin: 'CoreContext' });
    context.receive({ type: 'x', data: null, origin: 'CoreContext' });
    expect(receivers).toEqual([undefined, undefined]);
    context.removeEventListener('x', listener, false);
    context.receive({ type: 'x', data: 0 });
    expect(receivers).toHaveLength(2);
  });

  it('honors removal in the current walk and defers new listeners', () => {
    const context = createCrossThreadContext();
    const calls: string[] = [];
    const removed = () => calls.push('removed');
    const added = () => calls.push('added');
    context.addEventListener('x', () => {
      calls.push('first');
      context.removeEventListener('x', removed);
      context.addEventListener('x', added);
    });
    context.addEventListener('x', removed);
    context.receive({ type: 'x', data: 0 });
    context.receive({ type: 'x', data: 0 });
    expect(calls).toEqual(['first', 'first', 'added']);
  });

  it('uses structured-clone values across the Worker boundary', () => {
    const context = createCrossThreadContext();
    const received: { data?: unknown }[] = [];
    context.addEventListener(
      'message',
      (event: unknown) => received.push(event as { data?: unknown }),
    );
    context.connect(event => context.receive(structuredClone(event)));
    context.postMessage({
      missing: undefined,
      zero: -0,
      nan: NaN,
      list: [undefined, null],
    });
    context.postMessage(undefined);
    context.postMessage(null);
    context.postMessage(1n);
    const cycle: { self?: unknown } = {};
    cycle.self = cycle;
    context.postMessage(cycle);
    expect(received).toHaveLength(5);
    // What JSON dropped or flattened all survives.
    const values = received[0]!.data as Record<string, unknown>;
    expect(Object.hasOwn(values, 'missing')).toBe(true);
    expect(values['missing']).toBeUndefined();
    expect(Object.is(values['zero'], -0)).toBe(true);
    expect(Number.isNaN(values['nan'])).toBe(true);
    expect(values['list']).toEqual([undefined, null]);
    expect(received[1]!.data).toBeUndefined();
    expect(received[2]!.data).toBeNull();
    expect(received[3]!.data).toBe(1n);
    expect((received[4]!.data as { self?: unknown }).self).toBe(
      received[4]!.data,
    );
    // A function is refused, and `toJSON` is never consulted: structured
    // clone has no such hook, so an object carrying one is refused for the
    // method it holds rather than replaced by its result.
    expect(() => context.postMessage(() => 1)).toThrow();
    expect(() => context.postMessage({ toJSON: () => 'custom JSON' }))
      .toThrow();
  });
});
