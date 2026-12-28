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

  add(ctx: Worklet): number {
    const id = ++this.counter.lastIndex;
    ctx._execId = id;
    if (ctx._jsFn) prepareHandles(ctx, id);
    return id;
  }

  serialize(payload: object, batch?: number[]): string {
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
      const all: Callbacks = nested ?? new Map<number, Fn>();
      if (groups) {
        for (const group of groups.values()) {
          for (const [id, fn] of group) all.set(id, fn);
        }
      }
      const wire: unknown = JSON.parse(json);
      const wireGroups = new Map<number, Callbacks>();
      let changed = false;
      const visit = (value: unknown, local?: Callbacks): void => {
        if (!value || typeof value !== 'object') return;
        const obj = value as Record<string, unknown>;
        if (local) {
          // transformWorkletInner treats these descriptors as opaque inside a worklet.
          if (
            'elementRefptr' in obj || (typeof obj['_wvid'] === 'number'
              && typeof obj['_type'] === 'string' && obj['_type'] !== 'main-thread')
          ) return;
          const id = obj['_jsFnId'];
          // Align with MTS bindCapturedJsFnHandle (handle._execId ?? rootCtx._execId):
          // prebound handles keep their original execution owner.
          if (typeof id === 'number' && obj['_execId'] == null) {
            const fn = all.get(id);
            if (fn) local.set(id, fn);
          }
        }
        const owner = obj['_execId'];
        const isRoot = !local && typeof obj['_wkltId'] === 'string' && typeof owner === 'number';
        const childLocal = isRoot ? new Map<number, Fn>() : local;
        if (Array.isArray(value)) {
          for (let i = 0; i < value.length; i++) visit(value[i], childLocal);
        } else {
          for (const key of Object.keys(obj)) visit(obj[key], childLocal);
        }
        if (isRoot && childLocal!.size > 0) {
          const id = owner as number;
          if (this.has(id)) {
            const fresh = ++this.counter.lastIndex;
            obj['_execId'] = fresh;
            wireGroups.set(fresh, childLocal!);
            changed = true;
          } else {
            const existing = wireGroups.get(id);
            if (existing) {
              for (const [fnId, fn] of childLocal!) existing.set(fnId, fn);
            } else wireGroups.set(id, childLocal!);
          }
        }
      };
      visit(wire);
      groups = wireGroups;
      if (changed) json = JSON.stringify(wire);
    }
    if (groups) {
      for (const [id, group] of groups) {
        this.set(id, group);
        batch?.push(id);
      }
    }
    return json;
  }
}
