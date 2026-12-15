// Copyright 2025 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { registerDestroyTask } from '../../../core/runtime-destroy.js';
import type { SerializedSnapshotInstance } from '../../snapshot/types.js';

let delayedEvents: [handlerName: string, data: EventDataType][] | undefined;
const acceptedFrameIds = new Set<number>();
let unregisterCleanup: (() => void) | undefined;

function delayedPublishEvent(handlerName: string, data: EventDataType): void {
  delayedEvents ??= [];
  delayedEvents.push([handlerName, data]);
}

/** Claims only this frame's events, leaving not-yet-delivered sibling frames alone. */
function takeFrameEvents(
  frame: SerializedSnapshotInstance,
  swap: Record<number, number> = {},
): [handlerName: string, data: EventDataType][] {
  unregisterCleanup ??= registerDestroyTask(() => resetSnapshotEvents());
  const ids = new Set(Object.keys(swap).map(Number));
  function collect(node: SerializedSnapshotInstance): void {
    ids.add(node.id);
    node.children?.forEach(child => collect(child));
  }
  collect(frame);
  for (const id of ids) acceptedFrameIds.add(id);
  const claimed: [string, EventDataType][] = [];
  if (delayedEvents) {
    let kept = 0;
    for (const event of delayedEvents) {
      if (ids.has(Number(event[0].split(':', 1)[0]))) claimed.push(event);
      else delayedEvents[kept++] = event;
    }
    delayedEvents.length = kept;
  }
  return claimed;
}

function isAcceptedFrameId(id: number): boolean {
  return acceptedFrameIds.has(id);
}

function resetSnapshotEvents(forgetFrames = true): void {
  if (forgetFrames) {
    acceptedFrameIds.clear();
    unregisterCleanup?.();
    unregisterCleanup = undefined;
  }
  if (delayedEvents) delayedEvents.length = 0;
}

export { delayedPublishEvent, delayedEvents, takeFrameEvents, isAcceptedFrameId, resetSnapshotEvents };
