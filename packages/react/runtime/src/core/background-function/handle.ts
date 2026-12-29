// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { JsFnHandle, Worklet } from '../../worklet-runtime/bindings/types.js';

let lastId = 0;

/**
 * Creates the serializable handle used by main-thread code to call a background function.
 */
export function createBackgroundFunctionHandle(
  obj: ((...args: any[]) => any) & { toJSON?: () => string },
): JsFnHandle {
  const id = ++lastId;
  if (typeof obj !== 'function') {
    return {
      _jsFnId: id,
      _error: `Argument of runOnBackground should be a function, but got [${typeof obj}] instead`,
    };
  }
  obj.toJSON ??= () => '[BackgroundFunction]';
  return {
    _jsFnId: id,
    get _fn() {
      collector?.(id, obj);
      return obj;
    },
  };
}

export function resetBackgroundFunctionHandleIdForTesting(): void {
  lastId = 0;
}

type Collector = (id: number, fn: NonNullable<JsFnHandle['_fn']>, owner?: number) => void;
let collector: Collector | undefined;

export function collectHandles(payload: object, current: Collector): string {
  const previous = collector;
  collector = current;
  try {
    return JSON.stringify(payload);
  } finally {
    collector = previous;
  }
}

// The compiler owns the top-level _jsFn record. Keep the original handles
// visible to hydration. Only materialize the transport copy during packing.
export function prepareHandles(ctx: Worklet, owner: number): void {
  const handles = ctx._jsFn as unknown as Record<string, JsFnHandle>;
  Object.defineProperty(ctx, '_jsFn', {
    enumerable: true,
    configurable: true,
    get() {
      const record = collector;
      if (!record) return handles;
      collector = undefined;
      try {
        const copy: Record<string, JsFnHandle> = Object.create(null) as Record<string, JsFnHandle>;
        for (const key of Object.keys(handles)) {
          const h = handles[key]!;
          const fn = h._fn;
          if (fn) {
            record(h._jsFnId!, fn, owner);
            copy[key] = { _jsFnId: h._jsFnId!, _fn: fn };
          } else copy[key] = h;
        }
        return copy;
      } finally {
        collector = record;
      }
    },
  });
}
