// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  onWorkletCtxUpdate,
  retainWorkletCtx,
  runWorkletCtx,
  updateWorkletRef as update,
} from '@lynx-js/react/worklet-runtime/bindings';
import type { Element, Worklet, WorkletRefImpl } from '@lynx-js/react/worklet-runtime/bindings';

import { isMainThreadHydrating } from '../lifecycle/patch/isMainThreadHydrating.js';
import type { SnapshotInstance } from '../snapshot/snapshot.js';

export type WorkletRefValue = WorkletRefImpl<Element> | Worklet;
export type WorkletRefSlotKey = number | string;

/**
 * Tracks a single mounted or queued `main-thread:ref` binding.
 * `status`: 0 = ended/cancelled, 1 = pending in queue, 2 = mounted.
 */
export interface WorkletRefBinding {
  status: 0 | 1 | 2;
  value: WorkletRefValue;
  element: Element;
  unmount?: (() => void) | undefined;
}

export interface WorkletRefSlot {
  elementIndex: number;
  value: WorkletRefValue;
  binding?: WorkletRefBinding | undefined;
}

export type RefQueue = WorkletRefBinding[];

const defaultRefQueue: RefQueue = [];
let activeRefQueue: RefQueue = defaultRefQueue;
let isHydratingSnapshotRefs = false;
// Before first-screen sync, capture each callback worklet's serialized
// declaration on first enqueue (before `runWorkletCtx` mutates `_c` or
// `_delayIndices` in place) so `preserve` hydration compares declarations.
let recordDeclaredRefs = false;
let declaredRefMap = new WeakMap<object, string>();

export function setRecordDeclaredRefs(enabled: boolean): void {
  recordDeclaredRefs = enabled;
  if (!enabled) {
    declaredRefMap = new WeakMap();
  }
}

function isSameWorkletRef(binding: WorkletRefBinding, next: WorkletRefValue): boolean {
  const prev = binding.value;
  if (prev === next) {
    return true;
  }
  return (declaredRefMap.get(prev) ?? JSON.stringify(prev))
    === (declaredRefMap.get(next) ?? JSON.stringify(next));
}

export function createRefQueue(): RefQueue {
  return [];
}

export function withRefQueue<T>(queue: RefQueue, fn: () => T): T {
  const prev = activeRefQueue;
  activeRefQueue = queue;
  try {
    return fn();
  } finally {
    activeRefQueue = prev;
  }
}

export function cancelRefQueue(queue: RefQueue): void {
  const items = queue.splice(0);
  for (let i = 0; i < items.length; i++) {
    items[i]!.status = 0;
  }
}

export function applyRefQueue(): void {
  const queue = activeRefQueue;
  while (queue.length > 0) {
    const binding = queue.shift()!;
    if (binding.status !== 1) {
      continue;
    }
    const { value, element } = binding;
    binding.status = 0;
    if ('_wvid' in value) {
      update(value as WorkletRefImpl<Element>, element);
    } else {
      binding.unmount = runWorkletCtx(value, [{ elementRefptr: element }]) as (() => void) | undefined;
    }
    binding.status = 2;
  }
}

function enqueueBinding(value: WorkletRefValue, element: Element): WorkletRefBinding {
  if (recordDeclaredRefs && '_wkltId' in value && !declaredRefMap.has(value)) {
    declaredRefMap.set(value, JSON.stringify(value));
  }
  const binding: WorkletRefBinding = {
    status: 1,
    value,
    element,
  };
  activeRefQueue.push(binding);
  return binding;
}

function detachBinding(binding: WorkletRefBinding): void {
  const prev = binding.status;
  binding.status = 0;
  if (prev === 2) {
    const { value, unmount } = binding;
    binding.unmount = undefined;
    if ('_wvid' in value) {
      update(value as WorkletRefImpl<Element>, null);
    } else if (typeof unmount === 'function') {
      unmount();
    } else {
      runWorkletCtx(value, [null]);
    }
  }
}

function attachSlotValue(
  snapshot: SnapshotInstance,
  slotKey: WorkletRefSlotKey,
  slot: WorkletRefSlot,
  oldValue: WorkletRefValue | null | undefined,
): void {
  const { value, elementIndex } = slot;
  if (value._wvid) {
    const element = snapshot.__elements![elementIndex]! as Element;
    slot.binding = enqueueBinding(value, element);
  } else if ((value as Worklet)._wkltId) {
    const element = snapshot.__elements![elementIndex]! as Element;
    onWorkletCtxUpdate(
      value as Worklet,
      oldValue as Worklet | undefined,
      isMainThreadHydrating,
      element,
    );
    slot.binding = enqueueBinding(value, element);
    /* v8 ignore next 4 */
  } else if (value._type === '__LEPUS__' || (value as Worklet)._lepusWorkletHash) {
    // for pre-0.99 compatibility
    // During the initial render, we will not update the WorkletRef because the background thread is not ready yet.
    snapshot.__worklet_refs?.delete(slotKey);
  } else {
    snapshot.__worklet_refs?.delete(slotKey);
    throw new Error('MainThreadRef: main-thread:ref must be of type MainThreadRef or main-thread function.');
  }

  // Add an arbitrary attribute to avoid this element being layout-only
  __SetAttribute(snapshot.__elements![elementIndex]!, 'has-react-ref', true);
}

export function runWhileHydratingRefs(fn: () => void): void {
  const prev = isHydratingSnapshotRefs;
  isHydratingSnapshotRefs = true;
  try {
    fn();
  } finally {
    isHydratingSnapshotRefs = prev;
  }
}

export function updateWorkletRefSlot(
  snapshot: SnapshotInstance,
  slotKey: WorkletRefSlotKey,
  value: WorkletRefValue | null | undefined,
  oldValue: WorkletRefValue | null | undefined,
  elementIndex: number,
  workletType: string,
): void {
  if (workletType === 'main-thread' && value && (value as Worklet)._wkltId) {
    retainWorkletCtx(value as Worklet);
  }

  let slots = snapshot.__worklet_refs;
  let slot = slots?.get(slotKey);
  if (value === null || value === undefined) {
    if (!snapshot.__elements || isHydratingSnapshotRefs) {
      slots?.delete(slotKey);
      return;
    }
    if (slot) {
      slots!.delete(slotKey);
      if (slot.binding) {
        detachBinding(slot.binding);
      }
    }
    // Add an arbitrary attribute to avoid this element being layout-only
    __SetAttribute(snapshot.__elements[elementIndex]!, 'has-react-ref', true);
    return;
  }

  slots ??= snapshot.__worklet_refs = new Map();
  if (slot) {
    slot.elementIndex = elementIndex;
    slot.value = value;
  } else {
    slot = { elementIndex, value };
    slots.set(slotKey, slot);
  }

  if (!snapshot.__elements || isHydratingSnapshotRefs) {
    return;
  }

  // Hydrate against the actually mounted worklet context rather than an
  // equal-valued descriptor replaced during a pre-sync preserve update.
  let previousValue = oldValue;
  if (slot.binding) {
    previousValue = slot.binding.value;
    detachBinding(slot.binding);
    slot.binding = undefined;
  }

  attachSlotValue(snapshot, slotKey, slot, previousValue);
}

export function updateWorkletRef(
  snapshot: SnapshotInstance,
  expIndex: number,
  oldValue: WorkletRefImpl<Element> | Worklet | null | undefined,
  elementIndex: number,
  workletType: string,
): void {
  const value = snapshot.__values![expIndex] as WorkletRefValue | null | undefined;
  updateWorkletRefSlot(snapshot, expIndex, value, oldValue, elementIndex, workletType);
}

export function reconcileHydratedWorkletRefs(
  before: SnapshotInstance,
  after: SnapshotInstance,
  refMode: 'reattach' | 'preserve',
): void {
  const beforeSlots = before.__worklet_refs;
  const afterSlots = after.__worklet_refs;
  if (!beforeSlots && !afterSlots) {
    return;
  }

  // Detach or transfer active bindings while keeping slot declarations on
  // `before`, since recycled list items remain live logical snapshots.
  if (beforeSlots) {
    beforeSlots.forEach((beforeSlot, key) => {
      const { binding } = beforeSlot;
      if (!binding) {
        return;
      }
      beforeSlot.binding = undefined;
      if (refMode === 'preserve' && binding.status !== 0) {
        const afterSlot = afterSlots?.get(key);
        if (afterSlot && isSameWorkletRef(binding, afterSlot.value)) {
          afterSlot.binding = binding;
          return;
        }
      }
      detachBinding(binding);
    });
  }

  if (afterSlots) {
    afterSlots.forEach((afterSlot, key) => {
      if (!afterSlot.binding) {
        attachSlotValue(after, key, afterSlot, undefined);
      }
    });
  }
}

export function detachWorkletRefs(snapshot: SnapshotInstance): void {
  const slots = snapshot.__worklet_refs;
  if (!slots) {
    return;
  }
  // Keep slot declarations intact when clearing bindings: subtrees removed from
  // a recycled list cell can become live again when the logical item re-enters.
  slots.forEach((slot) => {
    const { binding } = slot;
    if (binding) {
      slot.binding = undefined;
      detachBinding(binding);
    }
  });
}

export function takeWorkletRefBindings(from: SnapshotInstance, to: SnapshotInstance): void {
  const slots = from.__worklet_refs;
  if (!slots) {
    return;
  }
  const taken = new Map<WorkletRefSlotKey, WorkletRefSlot>();
  slots.forEach((slot, key) => {
    const { binding } = slot;
    if (binding) {
      slot.binding = undefined;
      taken.set(key, {
        elementIndex: slot.elementIndex,
        value: slot.value,
        binding,
      });
    }
  });
  if (taken.size > 0) {
    to.__worklet_refs = taken;
  }
}
