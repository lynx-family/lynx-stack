// Copyright 2025 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { runOnMainThread, useMainThreadRef, useMemo } from '@lynx-js/react';
import type { MainThreadRef } from '@lynx-js/react';
import { runWorkletCtx } from '@lynx-js/react/worklet-runtime/bindings';
import type {
  Worklet,
  WorkletRef,
} from '@lynx-js/react/worklet-runtime/bindings';

// Keep initialization on the background side, so the ref still serializes normally.
const motionValueReady = new WeakMap<object, Promise<unknown>>();

export function getMotionValueReady(ref: object): Promise<unknown> | undefined {
  return motionValueReady.get(ref);
}

export function useMotionValueRefCore<T, MV>(
  value: T,
  make: (v: T) => MV,
): MainThreadRef<MV> {
  const motionValueRef = useMainThreadRef<MV>();

  useMemo(() => {
    function setMotionValue(value: T) {
      'main thread';
      if (motionValueRef == null) {
        return false;
      }
      motionValueRef.current ??= make(value);
      return true;
    }
    if (__BACKGROUND__) {
      motionValueReady.set(
        motionValueRef,
        runOnMainThread(setMotionValue)(value),
      );
    } else {
      // Type assertion needed to bridge between worklet runtime and motion value types
      runWorkletCtx(setMotionValue as unknown as Worklet, [
        value as WorkletRef<unknown>,
      ]);
    }
  }, []);

  return motionValueRef as MainThreadRef<MV>;
}
