// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Element } from './api/element.js';
import type { WorkletRootScope } from './bindings/rootScope.js';
import type { Worklet } from './bindings/types.js';
import { isRealizedMainThreadObject } from './mainThreadObject.js';

// An unscoped call may already have replaced nested descriptors with functions.
// Keep the context owned by that function, never the original descriptor cache key.
export const unscopedNestedWorkletContexts: WeakMap<object, Worklet> = /*#__PURE__*/ new WeakMap<object, Worklet>();

/** Keeps mutable hydration metadata private when a descriptor is reused by roots. */
export function scopeWorkletCtx(worklet: Worklet, root: WorkletRootScope): Worklet {
  if (root.scopedContexts.has(worklet) || root.scopedCaptures.has(worklet)) return worklet;
  const existing = root.contexts.get(worklet);
  if (existing) return existing;
  const scoped = copyWorkletCapture(worklet, root) as Worklet;
  // Do not put a copy back into the WeakMap as its own value: PrimJS would
  // retain that key through its strongly traced value for the whole root lifetime.
  root.contexts.set(worklet, scoped);
  root.scopedContexts.add(scoped);
  return scoped;
}

/** Copies mutable captures, including values read lazily during transformation. */
export function copyWorkletCapture(value: unknown, root: WorkletRootScope, depth = 0): unknown {
  const pending = new Map<object, object>();
  function copy(value: unknown, depth = 0): unknown {
    if (++depth >= 1000) throw new Error('Depth of value exceeds limit of 1000.');
    if (typeof value === 'function') {
      const context = unscopedNestedWorkletContexts.get(value);
      return context ? copy(context, depth) : value;
    }
    if (!value || typeof value !== 'object') return value;
    if (root.scopedCaptures.has(value)) return value;
    if (isRealizedMainThreadObject(value) || value instanceof Element) return value;
    if ('elementRefptr' in value) return value;
    if (typeof Object.getOwnPropertyDescriptor(value, '_wvid')?.value === 'number') return value;
    const cached = root.captureCopies.get(value) ?? pending.get(value);
    if (cached) return cached;
    const prototype = Object.getPrototypeOf(value) as object | null;
    if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return value;
    const result = Array.isArray(value) ? [] : Object.create(prototype) as object;
    pending.set(value, result);
    const descriptors = Object.getOwnPropertyDescriptors(value);
    for (const key of Reflect.ownKeys(descriptors)) {
      const descriptor = descriptors[key as string]!;
      if ('value' in descriptor) descriptor.value = copy(descriptor.value, depth);
      Object.defineProperty(result, key, descriptor);
    }
    return result;
  }
  const result = copy(value, depth);
  // A failed deep copy must not publish partial captures for a later retry.
  for (const [source, copied] of pending) {
    root.captureCopies.set(source, copied);
    root.scopedCaptures.add(copied);
  }
  return result;
}

/** Detects runtime capture fields without evaluating user accessors. */
export function hasTransformableCapture(value: unknown, depth: number): boolean {
  const visited = new WeakSet<object>();
  function visit(value: unknown, depth: number): boolean {
    if (++depth >= 1000) throw new Error('Depth of value exceeds limit of 1000.');
    if (typeof value === 'function') return unscopedNestedWorkletContexts.has(value);
    if (!value || typeof value !== 'object') return false;
    if (isRealizedMainThreadObject(value) || value instanceof Element) return false;
    if (
      '_wkltId' in value || '_wvid' in value || 'elementRefptr' in value
      || '_isFirstScreen' in value || '_jsFnId' in value
    ) return true;
    if (visited.has(value)) return false;
    visited.add(value);
    for (const key in value) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      // Inherited enumerable fields and accessors follow the ordinary transformer.
      if (!descriptor || descriptor.get || visit(descriptor.value, depth)) return true;
    }
    return false;
  }
  return visit(value, depth);
}
