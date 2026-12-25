// Copyright 2025 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { runOnMainThread, useMainThreadRef, useMemo } from '@lynx-js/react';
import type { MainThreadRef } from '@lynx-js/react';
import { runWorkletCtx } from '@lynx-js/react/worklet-runtime/bindings';
import type {
  ClosureValueType,
  Worklet,
} from '@lynx-js/react/worklet-runtime/bindings';

export function useMotionValueRefCore<T, MV>(
  value: T,
  make: (v: T) => MV,
): MainThreadRef<MV> {
  const motionValueRef = useMainThreadRef<MV>();

  useMemo(() => {
    // ReactLynx can retain the initializer after it runs (#4677). Pass the
    // per-instance ref as an argument so the closure only captures the factory.
    function setMotionValue(value: T, target: MainThreadRef<MV | undefined>) {
      'main thread';
      if (target == null) {
        return;
      }
      target.current ??= make(value);
    }
    if (__BACKGROUND__) {
      void runOnMainThread(setMotionValue)(value, motionValueRef);
    } else {
      // Type assertion needed to bridge between worklet runtime and motion value types
      runWorkletCtx(setMotionValue as unknown as Worklet, [
        value as ClosureValueType,
        motionValueRef,
      ]);
    }
  }, []);

  return motionValueRef as MainThreadRef<MV>;
}
