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
 * Send a serializable business event from a producer's background script directly
 * to the mounted host's background listener, without round-tripping through the
 * main thread. No-op when `instanceId` is empty or has no registered listener.
 * @public
 */
export function emitIslandEvent<Event extends IslandEvent = IslandEvent>(
  instanceId: string,
  event: Event,
): void {
  'background only';
  if (!instanceId) return;
  getIslandEventEmitter()?.emit(islandEventName, [instanceId, event]);
}
