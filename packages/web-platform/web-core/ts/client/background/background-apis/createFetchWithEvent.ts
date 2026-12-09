// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { Rpc } from '@lynx-js/web-worker-rpc';
import { dispatchFetchEventEndpoint } from '../../endpoints.js';
import { reviveResponse, toInterceptedUrl } from '../../transferredResponse.js';

/**
 * Creates the `fetch` of the background thread: an http(s) request first fires
 * the `fetch` event of the view on the main thread. A response given to
 * `respondWith()` arrives with its body transferred, so it is read here as if
 * this thread had fetched it.
 */
export function createFetchWithEvent(
  mainThreadRpc: Rpc,
): (url: string) => Promise<Response> {
  const dispatchFetchEvent = mainThreadRpc.createCall(
    dispatchFetchEventEndpoint,
  );
  return async (url) => {
    const interceptedUrl = toInterceptedUrl(url);
    if (interceptedUrl === undefined) {
      return fetch(url);
    }
    const result = await dispatchFetchEvent(interceptedUrl);
    if (result === undefined) {
      return fetch(interceptedUrl);
    }
    if ('error' in result) {
      throw new TypeError(result.error);
    }
    return reviveResponse(result.response);
  };
}
