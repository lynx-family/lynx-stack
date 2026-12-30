// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { describe, expect, it } from '@rstest/core';
import {
  type ContextEvent,
  createCrossThreadContext,
} from '../src/cross-thread-context.ts';
import { createEventTargets, hasEventListener } from '../src/event-target.ts';

const eventTargets = createEventTargets();

describe('listener isolation', () => {
  it('keeps listener order and runs the listeners behind one that throws', () => {
    const reports: unknown[] = [];
    eventTargets.installExceptionReporter(error => {
      reports.push(error);
    });
    const target = new eventTargets.EventTarget();
    const order: string[] = [];
    const failure = Error('plain listener failed');
    const first = () => {
      order.push('first');
      throw failure;
    };
    const last = () => {
      order.push('last');
    };
    target.addEventListener('x', first);
    target.addEventListener('x', last);
    target.addEventListener('x', first);
    target.dispatchEvent({ type: 'x' });
    expect(order).toEqual(['first', 'last']);
    expect(reports).toEqual([failure]);
    target.removeEventListener('x', first);
    target.dispatchEvent({ type: 'x' });
    expect(order).toEqual(['first', 'last', 'last']);
    expect(hasEventListener(target, 'x')).toBe(true);
    target.removeEventListener('x', last);
    expect(hasEventListener(target, 'x')).toBe(false);
  });
});

describe('listener options, as those of web-core', () => {
  it('has capture in the identity of a listener and calls the capturing ones first', () => {
    const target = new eventTargets.EventTarget();
    const order: string[] = [];
    const both = () => {
      order.push('both');
    };
    target.addEventListener('x', () => order.push('bubble'), null);
    target.addEventListener('x', both, true);
    target.addEventListener('x', both, { capture: true, once: true });
    target.addEventListener('x', both, false);
    target.dispatchEvent({ type: 'x' });
    expect(order).toEqual(['both', 'bubble', 'both']);
    order.length = 0;
    target.removeEventListener('x', both, { capture: true });
    target.dispatchEvent({ type: 'x' });
    expect(order).toEqual(['bubble', 'both']);
  });

  it('removes a once listener before it runs, so it can add itself again', () => {
    const target = new eventTargets.EventTarget();
    let runs = 0;
    const again = () => {
      expect(hasEventListener(target, 'x')).toBe(false);
      runs += 1;
      if (runs === 1) target.addEventListener('x', again, { once: true });
    };
    target.addEventListener('x', again, { once: true });
    target.dispatchEvent({ type: 'x' });
    expect(runs).toBe(1);
    target.dispatchEvent({ type: 'x' });
    target.dispatchEvent({ type: 'x' });
    expect(runs).toBe(2);
    expect(hasEventListener(target, 'x')).toBe(false);
  });

  it('removes a listener when its signal aborts, and adds none for an aborted one', () => {
    const target = new eventTargets.EventTarget();
    const controller = new AbortController();
    const { signal } = controller;
    let runs = 0;
    target.addEventListener('x', () => runs += 1, { signal });
    target.dispatchEvent({ type: 'x' });
    controller.abort();
    target.addEventListener('x', () => runs += 1, { signal });
    target.dispatchEvent({ type: 'x' });
    expect(runs).toBe(1);
    expect(hasEventListener(target, 'x')).toBe(false);
  });

  it('ignores a listener that is no function', () => {
    const target = new eventTargets.EventTarget();
    Reflect.apply(target.addEventListener, target, ['x', null]);
    expect(hasEventListener(target, 'x')).toBe(false);
  });
});

describe('native Lynx Context contract', () => {
  it('preserves FIFO and queued payload references until the structured clone copies the send', () => {
    const context = createCrossThreadContext(eventTargets);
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

  it('honors removal in the current walk and defers new listeners', () => {
    const context = createCrossThreadContext(eventTargets);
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
    const context = createCrossThreadContext(eventTargets);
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
