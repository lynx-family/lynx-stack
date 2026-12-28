// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { collectHandles, prepareHandles } from './handle.js';
import type { JsFnHandle, Worklet } from '../../worklet-runtime/bindings/types.js';
import { cardLifetime } from '../card-lifetime.js';

type Fn = NonNullable<JsFnHandle['_fn']>;
type Callbacks = Map<number, Fn>;
const createCounter = () => ({ lastIndex: 0 });

/** A prepared binding may be superseded without ever reaching MTS. Only
 * publish functions when packing the actual message for the host. */
export class BackgroundFunctionExecMap extends Map<number, Callbacks> {
  private readonly counter = cardLifetime('backgroundFunctionCtxId', createCounter);
  private batch?: number[] | undefined;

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

    // A release can still be in flight when a gesture switches from A to
    // B and back to A. Each delivery of a live binding needs a separate ID,
    // even if it now contains only the original top-level callback.
    let reused = false;
    if (groups) {
      for (const id of groups.keys()) {
        if (this.has(id)) {
          reused = true;
          break;
        }
      }
    }
    // Inspect the actual JSON only for resends or handles with no known
    // owner. Never re-read a user getter or call its serializer twice.
    if (nested || reused) {
      const wire: unknown = JSON.parse(json);
      let changed = false;
      const visit = (value: unknown, root?: number): void => {
        if (!value || typeof value !== 'object') return;
        const obj = value as Record<string, unknown>;
        // transformWorkletInner treats these descriptors as opaque.
        if (
          'elementRefptr' in obj || (typeof obj['_wvid'] === 'number'
            && typeof obj['_type'] === 'string' && obj['_type'] !== 'main-thread')
        ) return;
        const owner = obj['_execId'];
        const isRoot = root === undefined && obj['_wkltId'] && typeof owner === 'number';
        if (isRoot) root = owner as number;
        const id = obj['_jsFnId'];
        if (root !== undefined && typeof id === 'number') {
          const fn = nested?.get(id);
          if (fn) record(root, id, fn);
        }
        if (Array.isArray(value)) {
          for (let i = 0; i < value.length; i++) visit(value[i], root);
        } else {
          for (const key of Object.keys(obj)) visit(obj[key], root);
        }
        if (isRoot && this.has(root!)) {
          const group = groups?.get(root!);
          if (group) {
            const fresh = ++this.counter.lastIndex;
            obj['_execId'] = fresh;
            groups!.set(fresh, group);
            changed = true;
          }
        }
      };
      visit(wire);
      if (changed) json = JSON.stringify(wire);
    }
    if (groups) {
      for (const [id, group] of groups) {
        if (this.has(id)) continue;
        this.set(id, group);
        this.batch?.push(id);
      }
    }
    return json;
  }

  // Publish before dispatch so synchronous replies work. Each send owns
  // only its new IDs, even when it reuses a binding from an outer send.
  dispatch(send: () => void, wasApplied?: () => boolean): void {
    const previous = this.batch;
    const ids: number[] = [];
    this.batch = ids;
    let sent = false;
    try {
      send();
      sent = true;
    } finally {
      this.batch = previous;
      if (!sent && !wasApplied?.()) {
        for (const id of ids) this.delete(id);
      }
    }
  }
}
