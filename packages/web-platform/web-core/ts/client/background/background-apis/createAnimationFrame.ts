// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { Rpc } from '@lynx-js/web-worker-rpc';
import { requestAnimationFrameEndpoint } from '../../endpoints.js';

interface AnimationFrameApis {
  requestAnimationFrame(callback: FrameRequestCallback): number;
  cancelAnimationFrame(handle: number): void;
}

export function createAnimationFrame(mainThreadRpc: Rpc): AnimationFrameApis {
  if (typeof globalThis.requestAnimationFrame === 'function') {
    return {
      requestAnimationFrame: (callback) => requestAnimationFrame(callback),
      cancelAnimationFrame: (handle) => cancelAnimationFrame(handle),
    };
  }

  // Shared workers have no animation frames, so use those of the card's page.
  const requestFrame = mainThreadRpc.createCall(requestAnimationFrameEndpoint);
  const callbacks = new Map<number, FrameRequestCallback>();
  let lastHandle = 0;
  return {
    requestAnimationFrame(callback) {
      const handle = ++lastHandle;
      callbacks.set(handle, callback);
      void requestFrame().then((time) => {
        const current = callbacks.get(handle);
        callbacks.delete(handle);
        // `performance.now()` in this worker has its own time origin.
        current?.(time - performance.timeOrigin);
      });
      return handle;
    },
    cancelAnimationFrame(handle) {
      callbacks.delete(handle);
    },
  };
}
