// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { SSR_MTS_ATTRIBUTE, isMainThreadBinding } from '../../../shared/ssrMainThread.js';
import type { SnapshotInstance } from '../../snapshot/snapshot.js';
import { updateSpread } from '../../snapshot/spread.js';
import { pendingBindings } from '../../snapshot/ssrBindings.js';
import { applyRefQueue } from '../../snapshot/workletRef.js';

function readBindings(data: string): Record<string, unknown> | undefined {
  if (!data.startsWith('1:')) return;
  try {
    const props = JSON.parse(decodeURIComponent(data.slice(2)), (_key, value: unknown) => {
      if (value && typeof value === 'object' && '_wkltId' in value) {
        const id = value._wkltId;
        if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(lynxWorkletImpl._workletMap, id)) {
          throw new Error('Unknown SSR worklet');
        }
      }
      return value;
    }) as Record<string, unknown>;
    if (props && typeof props === 'object' && Object.keys(props).every(key => isMainThreadBinding(key, props[key]))) {
      return props;
    }
  } catch {
    // A stale or malformed descriptor must not block the normal BTS patch.
  }
  return;
}

function bindElement(element: FiberElement): void {
  const data: unknown = __GetAttributeByName(element, SSR_MTS_ATTRIBUTE);
  if (typeof data !== 'string') return;
  const props = readBindings(data);
  if (!props) return;

  // Reuse the ordinary spread updaters without allocating a SnapshotInstance
  // or adding anything to the first-screen tree sent to BTS.
  const owner = { __elements: [element], __values: [props] } as SnapshotInstance;
  pendingBindings.set(__GetElementUniqueID(element), { props, owner });
  updateSpread(owner, 0, undefined, 0);
}

export function bindServerMainThread(page: FiberElement): void {
  if (!globalThis.lynxWorkletImpl?._workletMap) return;
  bindElement(page);
  if (typeof __QuerySelectorAll === 'function') {
    for (const el of __QuerySelectorAll(page, '[' + SSR_MTS_ATTRIBUTE + ']', {})) bindElement(el);
  } else {
    visitChildren(page);
  }
  applyRefQueue();
}

function visitChildren(parent: FiberElement): void {
  for (let child = __FirstElement(parent); child; child = __NextElement(child)) {
    bindElement(child);
    visitChildren(child);
  }
}

// The normal updaters consume matching bindings during adoption. Release only
// leftovers, including refs on replaced subtrees and props omitted by BTS.
export function clearServerMainThread(): void {
  for (const { owner, props } of pendingBindings.values()) {
    owner.__values = [{}];
    updateSpread(owner, 0, props, 0);
  }
  pendingBindings.clear();
}
