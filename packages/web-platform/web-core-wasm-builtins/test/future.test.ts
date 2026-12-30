// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Behavior tests for `future.ts` over a recording host mock.
//
// These pin the semantics that live in future.ts: what a `wait` answers, what a timeout leaves behind, the one-way conversion to a Promise
// and the refusal that follows it, and what `__WebCoreWasmSettleFuture` does
// with a delivery. The table underneath is the host's and is stood in for here
// — there, a wait parks the job it runs in and a settle is a task of the
// realm's owner, neither of which a Node test can have.

import { beforeEach, describe, expect, it } from '@rstest/core';

import { createRealmFutures, TimeoutError } from '../src/future.ts';

const { Future, __WebCoreWasmSettleFuture } = createRealmFutures({
  waitFuture: (id: number): boolean => host.wait(id),
  takeFuture: (id: number): unknown => host.take(id),
  settleFuture: (id: number): undefined => host.settle(id),
});

/** One registered operation, as the mock host holds it. */
interface Entry {
  /** The reason it fails with; none for one that succeeds. */
  reason?: string;
  /** Whether a wait on it answers at once or runs out its deadline. */
  slow: boolean;
  settled: boolean;
}

const host = {
  entries: new Map<number, Entry>(),
  /** Every id, in the order each member was asked for it. */
  waits: [] as number[],
  settles: [] as number[],
  next: 1,

  /** Files one operation that has succeeded, or with `slow` one still running. */
  resolves(slow = false): number {
    const id = this.next++;
    this.entries.set(id, { slow, settled: false });
    return id;
  },
  rejects(reason: string): number {
    const id = this.next++;
    this.entries.set(id, { reason, slow: false, settled: false });
    return id;
  },
  wait(id: number): boolean {
    this.waits.push(id);
    const entry = this.entries.get(id);
    if (entry === undefined) throw new Error(`future ${id} is not pending`);
    if (entry.slow) {
      // The operation is untouched: it stays pending, exactly as the host
      // puts it back.
      return false;
    }
    entry.settled = true;
    return true;
  },
  take(id: number): unknown {
    const entry = this.entries.get(id);
    if (entry === undefined || !entry.settled) {
      throw new Error(`future ${id} has not settled`);
    }
    this.entries.delete(id);
    if (entry.reason !== undefined) throw new Error(entry.reason);
    return undefined;
  },
  settle(id: number): undefined {
    if (!this.entries.has(id)) throw new Error(`future ${id} is not pending`);
    this.settles.push(id);
    return undefined;
  },
  /** What the owner's epilogue does once a requested settle has settled. */
  deliver(id: number): undefined {
    const entry = this.entries.get(id);
    if (entry === undefined) throw new Error(`future ${id} is not pending`);
    this.entries.delete(id);
    return __WebCoreWasmSettleFuture(
      id,
      entry.reason !== undefined,
      entry.reason,
    );
  },
  reset(): void {
    this.entries.clear();
    this.waits.length = 0;
    this.settles.length = 0;
    this.next = 1;
  },
};

function fail(): void {
  throw new Error('settled the other way');
}

describe('one host-backed operation, waited on or awaited', () => {
  beforeEach(() => {
    host.reset();
  });

  it('returns from a wait on an operation that succeeded', () => {
    const future = new Future(host.resolves());

    expect(future.wait(50)).toBeUndefined();
    expect(host.waits).toEqual([1]);
  });

  it('throws the reason of an operation that failed', () => {
    const future = new Future(
      host.rejects('the fetcher returned a stylesheet'),
    );

    expect(() => future.wait(50)).toThrow('the fetcher returned a stylesheet');
  });

  it('times out without cancelling, and converts to a Promise after it', async () => {
    const future = new Future(host.resolves(true));

    expect(() => future.wait(50)).toThrow(TimeoutError);
    expect(() => future.wait(50)).toThrow(
      'the Future did not settle within 50 ms',
    );
    const answer = future.then(() => undefined, fail);
    expect(host.settles).toEqual([1]);
    host.deliver(1);
    await answer;
  });

  it('asks for one settle however many times it is then\'d', async () => {
    const future = new Future(host.resolves());
    const order: string[] = [];

    void future.then(() => {
      order.push('first');
    }, fail);
    const second = future.then(() => {
      order.push('second');
    }, fail);
    expect(host.settles).toEqual([1]);
    host.deliver(1);

    await second;
    expect(order).toEqual(['first', 'second']);
  });

  it('rejects the Promise with an Error carrying the reason', async () => {
    const future = new Future(host.rejects('no such file: app:///a.cjs'));
    let caught: unknown;
    const answer = future.then(fail, error => {
      caught = error;
    });
    host.deliver(1);

    await answer;
    expect(caught).toEqual(new Error('no such file: app:///a.cjs'));
  });

  it('refuses a wait once it is a Promise', async () => {
    const future = new Future(host.resolves());
    const answer = future.then(() => undefined, fail);

    expect(() => future.wait(50)).toThrow(TypeError);
    expect(() => future.wait(50)).toThrow('this Future is already a Promise');
    // Nothing was asked of the host but the settle it already requested.
    expect(host.waits).toEqual([]);
    host.deliver(1);
    await answer;
  });
});
