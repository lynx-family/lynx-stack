// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { JsFnHandle, Worklet } from '../../worklet-runtime/bindings/types.js';
import { cardLifetime } from '../card-lifetime.js';

const createCounter = () => ({ lastIndex: 0 });

type BackgroundFunctions = Map<number, NonNullable<JsFnHandle['_fn']>>;

/**
 * Every committed worklet needs an identity (including for ref reconciliation).
 * Only its callable background functions need to outlive serialization. Keeping
 * the capture graph here can pin a MainThreadRef that owns the callback on MTS.
 */
export class BackgroundFunctionExecMap extends Map<number, BackgroundFunctions> {
  private readonly counter = cardLifetime('backgroundFunctionCtxId', createCounter);

  add(worklet: Worklet, kind: 'binding' | 'call' = 'binding'): number | undefined {
    let functions: BackgroundFunctions | undefined;

    function collect(value: unknown): unknown {
      if (value === null || typeof value !== 'object' || '_wvid' in value) {
        return value;
      }
      if ('_jsFnId' in value) {
        const handle = value as JsFnHandle;
        if (typeof handle._fn === 'function') {
          (functions ??= new Map()).set(handle._jsFnId!, handle._fn);
        }
        return value;
      }

      if (Array.isArray(value)) {
        const items: unknown[] = value.slice();
        for (let i = 0; i < items.length; i++) {
          if (typeof items[i] === 'object') items[i] = collect(items[i]);
        }
        return items;
      }

      // A compiled method getter can generate a new handle on each read.
      // Materialize it once for the wire, copying only the affected path.
      const source = value as Record<string, unknown>;
      let result = source;
      for (const key of Object.keys(source)) {
        if (result === source && Object.getOwnPropertyDescriptor(source, key)!.get) {
          result = copyCapture(source);
        }
        const child = result[key];
        const prepared = collect(child);
        if (prepared !== child) {
          if (result === source) result = copyCapture(source);
          result[key] = prepared;
        }
      }
      return result;
    }

    const prepared = collect(worklet);
    if (prepared !== worklet) Object.assign(worklet, prepared);
    if (!functions && kind === 'call') return;
    const execId = ++this.counter.lastIndex;
    worklet._execId = execId;
    if (functions) this.set(execId, functions);
    return execId;
  }
}

function copyCapture(value: Record<string, unknown>): Record<string, unknown> {
  return Object.assign(Object.create(null), value) as Record<string, unknown>;
}
