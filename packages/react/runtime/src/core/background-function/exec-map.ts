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

    // Read every capture once. Method getters can mint a new handle on each
    // read, and a custom toJSON can hide fields or supply different callbacks.
    function collect(value: unknown, key: string): unknown {
      if (value === null || typeof value !== 'object' || '_wvid' in value) {
        return value;
      }
      const { toJSON } = value as { toJSON?: (key: string) => unknown };
      if (typeof toJSON === 'function') {
        value = toJSON.call(value, key);
        if (value === null || typeof value !== 'object') return value;
      }
      if ('_jsFnId' in value) {
        const handle = value as JsFnHandle;
        if (typeof handle._fn === 'function') {
          (functions ??= new Map()).set(handle._jsFnId!, handle._fn);
        }
        // Preserve compiler-generated handle identity across hydration.
        if (!('toJSON' in value)) return value;
      }
      if (Array.isArray(value)) {
        // JSON reads array indices directly, regardless of overridden methods.
        const items: unknown[] = [];
        items.length = value.length;
        for (let i = 0; i < items.length; i++) {
          const item: unknown = value[i];
          items[i] = typeof item === 'object' ? collect(item, String(i)) : item;
        }
        return items;
      }

      // Match JSON's numeric/string conversion and internal Boolean unboxing.
      if (value instanceof Number) return Number(value);
      if (value instanceof String) return String(value);
      if (value instanceof Boolean) return Boolean.prototype.valueOf.call(value);

      const result = Object.create(null) as Record<string, unknown>;
      for (const name of Object.keys(value)) {
        const child = (value as Record<string, unknown>)[name];
        // JSON applies toJSON only once per property, even if it returns itself.
        if (name === 'toJSON' && typeof child === 'function') continue;
        result[name] = collect(child, name);
      }
      return result;
    }

    if (needsCaptureSnapshot(worklet)) Object.assign(worklet, collect(worklet, ''));
    if (!functions && kind === 'call') return;
    const execId = ++this.counter.lastIndex;
    worklet._execId = execId;
    if (functions) this.set(execId, functions);
    return execId;
  }
}

// The compiler emits _c as a plain record. Scalars and opaque refs cannot
// contain callbacks. Avoid copying these common bindings during hydration.
function needsCaptureSnapshot(worklet: Worklet): boolean {
  for (const key in worklet) {
    if (key === '_wkltId') continue;
    if (key !== '_c') return true;
    const captures = worklet._c!;
    for (const name in captures) {
      const value = captures[name];
      if (value !== null && typeof value === 'object' && !('_wvid' in value)) return true;
    }
  }
  return false;
}
