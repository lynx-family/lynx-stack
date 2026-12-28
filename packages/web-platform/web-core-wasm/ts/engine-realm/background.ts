// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The card's background thread as the main-thread script reaches it: each call
// is a message, which the page passes on (`ts/runtime/background-thread.ts`).
//
// `updateData` is the one call whose end the script waits for; the page answers
// it with `backgroundTook`.

import type { BackgroundTookMessage } from '../runtime/protocol.ts';
import type { BackgroundCalls } from '../shared/background-calls.ts';

const { post } = cardHost;

const waiting = new Map<
  number,
  { resolve: () => void; reject: (error: Error) => void }
>();
let next = 1;

export const background: BackgroundCalls = {
  start(...args) {
    post({ type: 'background', method: 'start', args });
  },
  publishEvent(...args) {
    post({ type: 'background', method: 'publishEvent', args });
  },
  publicComponentEvent(...args) {
    post({ type: 'background', method: 'publicComponentEvent', args });
  },
  dispatchContextEvent(...args) {
    post({ type: 'background', method: 'dispatchContextEvent', args });
  },
  sendGlobalEvent(...args) {
    post({ type: 'background', method: 'sendGlobalEvent', args });
  },
  updateData(...args) {
    const id = next;
    next += 1;
    return new Promise((resolve, reject) => {
      post({ type: 'background', method: 'updateData', args, id });
      waiting.set(id, { resolve, reject });
    });
  },
  updateGlobalProps(...args) {
    post({ type: 'background', method: 'updateGlobalProps', args });
  },
  dispatchIntersectionObserverEvent(...args) {
    post({
      type: 'background',
      method: 'dispatchIntersectionObserverEvent',
      args,
    });
  },
  dispatchI18nResource(...args) {
    post({ type: 'background', method: 'dispatchI18nResource', args });
  },
};

/** The page's answer to an `updateData`. */
export function backgroundTook({ id, failed }: BackgroundTookMessage): void {
  const call = waiting.get(id);
  waiting.delete(id);
  if (failed) {
    call?.reject(new Error('the background script threw at the new data'));
  } else call?.resolve();
}
