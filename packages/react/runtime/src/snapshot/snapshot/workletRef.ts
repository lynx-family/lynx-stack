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

import { takeBinding } from './ssrBindings.js';
import { isMainThreadHydrating } from '../lifecycle/patch/isMainThreadHydrating.js';
import type { SnapshotInstance } from '../snapshot/snapshot.js';

let mtRefQueue: (WorkletRefImpl<Element> | Worklet | Element)[] = [];

export function applyRefQueue(): void {
  const queue = mtRefQueue;
  mtRefQueue = [];
  for (let i = 0; i < queue.length; i += 2) {
    const worklet = queue[i] as Worklet | WorkletRefImpl<Element>;
    const element = queue[i + 1] as Element;
    if ('_wvid' in worklet) {
      update(worklet as WorkletRefImpl<Element>, element);
    } else if ('_wkltId' in worklet) {
      worklet._unmount = runWorkletCtx(worklet, [{ elementRefptr: element }]) as () => void;
    }
  }
}

function addToRefQueue(worklet: Worklet | WorkletRefImpl<Element>, element: Element): void {
  mtRefQueue.push(worklet, element);
}

export function workletUnRef(value: Worklet | WorkletRefImpl<Element>): void {
  if ('_wvid' in value) {
    update(value as WorkletRefImpl<Element>, null);
  } else if ('_wkltId' in value) {
    if (typeof value._unmount == 'function') {
      (value._unmount as () => void)();
    } else {
      runWorkletCtx(value, [null]);
    }
  }
}

export function updateWorkletRef(
  snapshot: SnapshotInstance,
  expIndex: number,
  oldValue: WorkletRefImpl<Element> | Worklet | null | undefined,
  elementIndex: number,
  workletType: string,
): void {
  const value = snapshot.__values![expIndex] as (WorkletRefImpl<Element> | Worklet | undefined);
  if (workletType === 'main-thread' && value && (value as Worklet)._wkltId) {
    retainWorkletCtx(value as Worklet);
  }

  if (!snapshot.__elements) {
    return;
  }

  if (isMainThreadHydrating && workletType === 'main-thread' && !oldValue) {
    const element = snapshot.__elements[elementIndex]!;
    const previous = takeBinding<WorkletRefImpl<Element> | Worklet>(element, 'main-thread:ref');
    if (previous && '_wkltId' in previous) {
      if (value && '_wkltId' in value && previous._wkltId === value._wkltId) {
        // A callback ref has already mounted. Migrate captured state and
        // transfer its cleanup without invoking the callback a second time.
        onWorkletCtxUpdate(value, previous, true, element);
        if (previous._unmount) value._unmount = previous._unmount;
        (snapshot.__worklet_ref_set ??= new Set()).add(value);
        return;
      }
      workletUnRef(previous);
    }
  }

  if (oldValue && snapshot.__worklet_ref_set?.has(oldValue)) {
    workletUnRef(oldValue);
    snapshot.__worklet_ref_set?.delete(oldValue);
  }

  if (value === null || value === undefined) {
    // do nothing
  } else if (value._wvid) {
    const element = snapshot.__elements[elementIndex]! as Element;
    addToRefQueue(value as Worklet, element);
  } else if ((value as Worklet)._wkltId) {
    const element = snapshot.__elements[elementIndex]! as Element;
    onWorkletCtxUpdate(
      value as Worklet,
      oldValue as Worklet | undefined,
      isMainThreadHydrating,
      element,
    );
    addToRefQueue(value as Worklet, element);
    /* v8 ignore next 3 */
  } else if (value._type === '__LEPUS__' || (value as Worklet)._lepusWorkletHash) {
    // for pre-0.99 compatibility
    // During the initial render, we will not update the WorkletRef because the background thread is not ready yet.
  } else {
    throw new Error('MainThreadRef: main-thread:ref must be of type MainThreadRef or main-thread function.');
  }

  if (value) {
    snapshot.__worklet_ref_set ??= new Set();
    snapshot.__worklet_ref_set.add(value);
  }
  // Add an arbitrary attribute to avoid this element being layout-only
  __SetAttribute(snapshot.__elements[elementIndex]!, 'has-react-ref', true);
}
