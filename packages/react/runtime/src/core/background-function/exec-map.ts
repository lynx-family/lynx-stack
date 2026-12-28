// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { collectHandles, prepareHandles } from './handle.js';
import type { JsFnHandle, Worklet } from '../../worklet-runtime/bindings/types.js';
import { cardLifetime } from '../card-lifetime.js';
import { dropFunctionCallReturnIds } from '../thread-function-call/return-value.js';

type Fn = NonNullable<JsFnHandle['_fn']>;
type Callbacks = Map<number, Fn>;
const createCounter = () => ({ lastIndex: 0 });

/** A prepared binding may be superseded without ever reaching MTS. Only
 * publish functions when packing the actual message for the host. */
export class BackgroundFunctionExecMap extends Map<number, Callbacks> {
  private readonly counter = cardLifetime('backgroundFunctionCtxId', createCounter);
  private readonly batches: Map<number, boolean>[] = [];

  add(ctx: Worklet): number {
    const id = ++this.counter.lastIndex;
    ctx._execId = id;
    if (ctx._jsFn) prepareHandles(ctx, id);
    return id;
  }

  serialize(payload: object): string {
    let nested: Callbacks | undefined;
    let groups: Map<number, Callbacks> | undefined;
    function record(exec: number, id: number, fn: Fn) {
      groups ??= new Map();
      let group = groups.get(exec);
      if (!group) groups.set(exec, group = new Map<number, Fn>());
      group.set(id, fn);
    }
    let json = collectHandles(payload, (id, fn, exec) => {
      if (exec === undefined) (nested ??= new Map()).set(id, fn);
      else record(exec, id, fn);
    });

    // A nested getter can create a new handle per read. Inspect the wire
    // representation only when a handle has no known owner. A reentrant
    // JSON.stringify inside a user serializer can expose unsent candidates.
    if (nested) {
      const wire: unknown = JSON.parse(json);
      let changed = false;
      const visit = (value: unknown, root?: Worklet): void => {
        if (!value || typeof value !== 'object') return;
        const obj = value as Record<string, unknown>;
        // transformWorkletInner treats these descriptors as opaque.
        if (
          'elementRefptr' in obj || (typeof obj['_wvid'] === 'number'
            && typeof obj['_type'] === 'string' && obj['_type'] !== 'main-thread')
        ) return;
        if (!root && obj['_wkltId'] && typeof obj['_execId'] === 'number') root = value as Worklet;
        const id = obj['_jsFnId'];
        if (root !== undefined && typeof id === 'number') {
          const fn = nested!.get(id);
          if (fn) {
            const owner = root._execId!;
            const previous = this.get(owner);
            // A gesture or spread can resend a prepared binding. A getter may
            // now emit a new handle while MTS still holds the old callback.
            if (previous && !previous.has(id)) {
              root._execId = ++this.counter.lastIndex;
              if (groups) groups.set(root._execId, new Map(groups.get(owner)));
              changed = true;
            }
            record(root._execId!, id, fn);
          }
        }
        for (const key of Object.keys(obj)) visit(obj[key], root);
      };
      visit(wire);
      if (changed) json = JSON.stringify(wire);
    }
    if (groups) {
      const batch = this.batches[this.batches.length - 1];
      for (const [id, group] of groups) {
        const isNew = !this.has(id);
        if (batch && !batch.has(id)) batch.set(id, isNew);
        if (isNew) this.set(id, group);
      }
    }
    return json;
  }

  // Publish before dispatch so synchronous replies work. Nested sends have
  // their own cleanup scope, even if an outer commit later fails.
  dispatch(send: () => void, calls?: readonly { resolveId: number }[]): void {
    const batch = new Map<number, boolean>();
    this.batches.push(batch);
    try {
      send();
    } catch (error) {
      for (const [id, isNew] of batch) if (isNew) this.delete(id);
      if (calls) dropFunctionCallReturnIds(calls.map(c => c.resolveId));
      throw error;
    } finally {
      this.batches.pop();
    }
    // A successful nested delivery takes ownership even if an outer send fails.
    for (const outer of this.batches) {
      for (const id of batch.keys()) outer.delete(id);
    }
  }
}
