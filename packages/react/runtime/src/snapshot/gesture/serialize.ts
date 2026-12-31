// Copyright 2025 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { GestureTypeInner } from './types.js';
import type { BaseGesture, ComposedGesture, GestureKind } from './types.js';

function removeUndefinedFields(record: Record<string, unknown>): Record<string, unknown> {
  const filteredEntries = Object.entries(record).filter(([, value]) => value !== undefined);
  return Object.fromEntries(filteredEntries);
}

export function serializeCommittedGesture(gesture: GestureKind): Record<string, unknown> {
  if (gesture.type === GestureTypeInner.COMPOSED) {
    const composed = gesture as ComposedGesture;
    return {
      type: composed.type,
      gestures: composed.gestures.map((subGesture) => serializeCommittedGesture(subGesture)),
      __isSerialized: true,
    };
  }

  const baseGesture = gesture as BaseGesture;
  return removeUndefinedFields({
    config: baseGesture.config,
    id: baseGesture.id,
    type: baseGesture.type,
    simultaneousWith: baseGesture.simultaneousWith?.map(subGesture => ({
      id: subGesture.id,
    })) ?? [],
    waitFor: baseGesture.waitFor?.map(subGesture => ({ id: subGesture.id })) ?? [],
    continueWith: baseGesture.continueWith?.map(subGesture => ({
      id: subGesture.id,
    })) ?? [],
    callbacks: baseGesture.callbacks,
    __isSerialized: true,
  });
}
