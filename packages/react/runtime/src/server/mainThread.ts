// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { SSR_MTS_ATTRIBUTE, isMainThreadBinding } from '../shared/ssrMainThread.js';
import { serializeCommittedGesture } from '../snapshot/gesture/serialize.js';
import type { GestureKind } from '../snapshot/gesture/types.js';

/** @internal The JS worklet transform emits this call for runOnBackground. */
export function transformToWorklet(_callback: unknown): { _isFirstScreen: true } {
  return { _isFirstScreen: true };
}

// JSON invokes MainThreadRef.toJSON before the replacer, dropping the initial
// value that BTS normally sends separately. Preserve it for first-screen use.
export function collectMainThreadBindings(props: Record<string, unknown>, ids: Map<number, number>): void {
  const bindings: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (key === 'main-thread:gesture' && (value as GestureKind | null)?.__isGesture) {
      bindings[key] = serializeCommittedGesture(value as GestureKind);
    } else if (isMainThreadBinding(key, value)) {
      bindings[key] = value;
    }
  }
  if (!Object.keys(bindings).length) return;

  const data = JSON.stringify(bindings, function(this: Record<string, unknown>, key, value: unknown) {
    if (value && typeof value === 'object' && '_wvid' in value && typeof value._wvid === 'number') {
      const handle = this[key] as { _type?: string; _initValue?: unknown };
      const id = ids.get(value._wvid) ?? -(ids.size + 1);
      ids.set(value._wvid, id);
      return { _wvid: id, _type: handle._type, _initValue: handle._initValue };
    }
    if (
      typeof value === 'function' || typeof value === 'symbol' || (typeof value === 'number' && !Number.isFinite(value))
    ) {
      throw new TypeError('SSR main-thread captures must be JSON serializable.');
    }
    return value;
  });
  props[SSR_MTS_ATTRIBUTE] = '1:' + encodeURIComponent(data);
}
