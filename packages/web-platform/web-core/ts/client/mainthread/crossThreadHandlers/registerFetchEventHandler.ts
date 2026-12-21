// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { Rpc } from '@lynx-js/web-worker-rpc';
import { dispatchFetchEventEndpoint } from '../../endpoints.js';
import { dispatchFetchEvent } from '../LynxFetchEvent.js';
import type { LynxViewInstance } from '../LynxViewInstance.js';

/**
 * Answers the background thread's fetches with the view's `fetch` event. A
 * response body is transferred to the background thread unread.
 */
export function registerFetchEventHandler(
  rpc: Rpc,
  lynxViewInstance: Pick<LynxViewInstance, 'parentDom'>,
): void {
  rpc.registerHandler(
    dispatchFetchEventEndpoint,
    async (url: string) => {
      try {
        const respondedResponse = dispatchFetchEvent(
          lynxViewInstance.parentDom,
          new Request(url),
        );
        if (!respondedResponse) {
          return { data: undefined };
        }
        const { response, transfer } = await respondedResponse;
        return { data: { response }, transfer };
      } catch (error) {
        return { data: { error: (error as Error).message } };
      }
    },
  );
}
