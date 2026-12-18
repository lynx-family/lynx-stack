// Copyright 2025 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { MotionValueEventCallbacks } from 'motion-dom';

import {
  runOnMainThread,
  useEffect,
  useMainThreadRef,
  useRef,
} from '@lynx-js/react';
import type { MainThreadRef } from '@lynx-js/react';

import { getMotionValueReady } from './useMotionValueRefCore.js';

const MAX_SUBSCRIBE_RETRIES = 10;
const SUBSCRIBE_RETRY_DELAY_MS = 16;

interface Subscription {
  id: number;
  unsubscribe: (() => void) | undefined;
}

interface Listenable<V> {
  on(
    event: 'change',
    callback: (v: V) => void,
  ): () => void;
}

/**
 * @experimental useMotionValueEvent, but only accepts motionValueRef format, highly experimental, subject to change
 */
export function useMotionValueRefEvent<
  V,
  EventName extends keyof MotionValueEventCallbacks<V>,
>(
  valueRef: MainThreadRef<Listenable<V> | null | undefined>,
  event: 'change',
  callback: MotionValueEventCallbacks<V>[EventName],
): void {
  const subscriptionRef = useMainThreadRef<Subscription>();
  const nextSubscriptionId = useRef(0);

  useEffect(() => {
    const id = ++nextSubscriptionId.current;
    let disposed = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const subscribe = runOnMainThread(() => {
      'main thread';
      const value = valueRef?.current;
      if (subscriptionRef == null || value == null) {
        return false;
      }
      const previous = subscriptionRef.current;
      if (previous && previous.id >= id) {
        return true;
      }
      previous?.unsubscribe?.();
      subscriptionRef.current = { id, unsubscribe: value.on(event, callback) };
      return true;
    });

    const waitNextRetry = () =>
      new Promise<void>((resolve) => {
        retryTimer = setTimeout(() => {
          retryTimer = undefined;
          resolve();
        }, SUBSCRIBE_RETRY_DELAY_MS);
      });

    const trySubscribe = async (attemptPromise?: Promise<unknown>) => {
      try {
        return (await (attemptPromise ?? subscribe())) === true;
      } catch {
        return false;
      }
    };

    const ready = getMotionValueReady(valueRef);
    const subscribed = subscribe();

    // Subscribe immediately when possible so other effects can publish the first change.
    // Older runtimes can resolve a failed worklet call with undefined.
    void (async () => {
      if (await trySubscribe(subscribed) || disposed) {
        return;
      }
      if (ready) {
        try {
          await ready;
        } catch {
          // Fall through to bounded retries below.
        }
        if (disposed || await trySubscribe()) {
          return;
        }
      }
      for (
        let attempt = 0;
        attempt < MAX_SUBSCRIBE_RETRIES && !disposed;
        attempt++
      ) {
        await waitNextRetry();
        if (disposed || await trySubscribe()) {
          return;
        }
      }
    })();

    return () => {
      disposed = true;
      if (retryTimer !== undefined) {
        clearTimeout(retryTimer);
        retryTimer = undefined;
      }
      void runOnMainThread(() => {
        'main thread';
        if (subscriptionRef == null) {
          return;
        }
        const previous = subscriptionRef.current;
        if (previous && previous.id > id) {
          return;
        }
        previous?.unsubscribe?.();
        subscriptionRef.current = { id, unsubscribe: undefined };
      })();
    };
  }, [valueRef, event, callback]);
}
