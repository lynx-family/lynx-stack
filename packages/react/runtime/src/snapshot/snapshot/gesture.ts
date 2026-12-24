// Copyright 2025 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { takeBinding } from './ssrBindings.js';
import { processGesture, retainGestureWorkletCtx } from '../gesture/processGesture.js';
import type { GestureKind } from '../gesture/types.js';
import { isMainThreadHydrating } from '../lifecycle/patch/isMainThreadHydrating.js';
import type { SnapshotInstance } from '../snapshot/snapshot.js';

export function updateGesture(
  snapshot: SnapshotInstance,
  expIndex: number,
  oldValue: any,
  elementIndex: number,
  workletType: string,
): void {
  const value = snapshot.__values![expIndex] as GestureKind;
  if (workletType === 'main-thread') {
    retainGestureWorkletCtx(value);
  }

  if (!snapshot.__elements) {
    return;
  }

  if (workletType === 'main-thread') {
    const element = snapshot.__elements[elementIndex]!;
    const previous = oldValue as GestureKind | undefined
      ?? (isMainThreadHydrating ? takeBinding<GestureKind>(element, 'main-thread:gesture') : undefined);
    processGesture(element, value, previous, isMainThreadHydrating, {
      domSet: false,
      retainCallbacks: false,
    });
  }
}
