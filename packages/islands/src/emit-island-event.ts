// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { GlobalEventEmitter } from '@lynx-js/types';

import type { IslandEvent } from './background.js';

export const islandEventName = '@lynx-js/islands:event';

export function getIslandEventEmitter(): GlobalEventEmitter | undefined {
  if (typeof lynx !== 'undefined' && typeof lynx.getJSModule === 'function') {
    return lynx.getJSModule('GlobalEventEmitter');
  }
  return undefined;
}

/**
 * Background-thread callback invoked when the host replies to an Island event.
 * Hosts may omit the argument for a bare acknowledgment or pass a JSON-serializable value.
 * @public
 */
export type IslandEventCallback<Result = unknown> = (
  this: void,
  result?: Result,
) => void;

/**
 * Send a serializable business event from a producer's background script directly
 * to the mounted host's background listener, without round-tripping through the
 * main thread. Pass an optional `callback` to receive a single background-thread
 * reply from the host. No-op when `instanceId` is empty or has no registered listener.
 * @public
 */
export function emitIslandEvent<
  Event extends IslandEvent = IslandEvent,
  Result = unknown,
>(
  instanceId: string,
  event: Event,
  callback?: IslandEventCallback<Result>,
): void {
  'background only';
  if (!instanceId) return;
  const emitter = getIslandEventEmitter();
  if (!emitter) return;
  if (typeof callback === 'function') {
    let pending: IslandEventCallback<Result> | undefined = callback;
    const reply: IslandEventCallback = (...args: [result?: unknown]): void => {
      const fn = pending;
      if (!fn) return;
      pending = undefined;
      if (args.length === 0) {
        fn();
      } else {
        fn(args[0] as Result);
      }
    };
    emitter.emit(islandEventName, [instanceId, event, reply]);
  } else {
    emitter.emit(islandEventName, [instanceId, event]);
  }
}
