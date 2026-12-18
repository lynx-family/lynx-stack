// Copyright 2025 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import {
  runOnMainThread,
  useEffect,
  useMainThreadRef,
  useMemo,
  useRef,
} from '@lynx-js/react';
import type { MainThreadRef } from '@lynx-js/react';
import { runWorkletCtx } from '@lynx-js/react/worklet-runtime/bindings';
import type {
  Worklet,
  WorkletRef,
} from '@lynx-js/react/worklet-runtime/bindings';

const MAX_INIT_RETRIES = 10;
const INIT_RETRY_DELAY_MS = 16;

// Keep initialization on the background side, so the ref still serializes normally.
const motionValueReady = new WeakMap<object, Promise<unknown>>();

export function getMotionValueReady(
  ref: object | null | undefined,
): Promise<unknown> | undefined {
  return ref == null ? undefined : motionValueReady.get(ref);
}

export function useMotionValueRefCore<T, MV>(
  value: T,
  make: (v: T) => MV,
): MainThreadRef<MV> {
  const motionValueRef = useMainThreadRef<MV>();
  const unmountedRef = useRef(false);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (retryTimerRef.current !== undefined) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = undefined;
      }
    };
  }, []);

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
      const initMotionValue = runOnMainThread(setMotionValue);
      const tryInit = async () => {
        try {
          return (await initMotionValue(value)) === true;
        } catch {
          return false;
        }
      };
      const initPromise = (async () => {
        if (await tryInit()) {
          return true;
        }
        for (
          let attempt = 0;
          attempt < MAX_INIT_RETRIES && !unmountedRef.current;
          attempt++
        ) {
          await new Promise<void>((resolve) => {
            retryTimerRef.current = setTimeout(() => {
              retryTimerRef.current = undefined;
              resolve();
            }, INIT_RETRY_DELAY_MS);
          });
          if (unmountedRef.current) {
            return false;
          }
          if (await tryInit()) {
            return true;
          }
        }
        return false;
      })();
      motionValueReady.set(motionValueRef, initPromise);
    } else {
      // Type assertion needed to bridge between worklet runtime and motion value types
      runWorkletCtx(setMotionValue as unknown as Worklet, [
        value as WorkletRef<unknown>,
      ]);
    }
  }, []);

  return motionValueRef as MainThreadRef<MV>;
}
