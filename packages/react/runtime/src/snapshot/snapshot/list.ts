// Copyright 2025 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { Unsubscribe } from '@lynx-js/lynx-runtime';
import { onDestroy } from '@lynx-js/lynx-runtime/mts';

import { cardLifetime } from '../../core/card-lifetime.js';
import { componentAtIndexFactory, enqueueComponentFactory, gRecycleMap, gSignMap } from '../list/list.js';
import { hydrate } from '../renderToOpcodes/hydrate.js';
import type { SnapshotInstance } from '../snapshot/snapshot.js';

const destroyLifetimeHandlerMap = /*#__PURE__*/ cardLifetime(
  'listDestroyLifetimeHandlerMap',
  () => new Map<number, Unsubscribe>(),
);

export function snapshotCreateList(
  pageId: number,
  _ctx: SnapshotInstance,
  _expIndex: number,
): FiberElement {
  const signMap = new Map<number, SnapshotInstance>();
  const recycleMap = new Map<string, Map<number, SnapshotInstance>>();
  const [componentAtIndex, componentAtIndexes] = componentAtIndexFactory([], hydrate);
  const list = __CreateList(
    pageId,
    componentAtIndex,
    enqueueComponentFactory(),
    {},
    componentAtIndexes,
  );
  const listID = __GetElementUniqueID(list);

  /* v8 ignore next */
  if (__LEPUS__) {
    const unsubscribe = onDestroy(() => {
      __UpdateListCallbacks(list, null, null, null);
      destroyLifetimeHandlerMap.delete(listID);
    });
    destroyLifetimeHandlerMap.set(listID, unsubscribe);
  }

  gSignMap[listID] = signMap;
  gRecycleMap[listID] = recycleMap;
  return list;
}

export function snapshotDestroyList(si: SnapshotInstance): void {
  const [, elementIndex] = si.__snapshot_def.slot[0]!;
  const list = si.__elements?.[elementIndex];
  // `takeElements` and hydration transfer the rendered elements to a new
  // SnapshotInstance while leaving the old instance tree available for
  // teardown. Only the instance that still owns the list element may clean up
  // its callbacks and recycling state.
  if (list === undefined) {
    return;
  }
  const listID = __GetElementUniqueID(list);

  __UpdateListCallbacks(list, () => -1, () => {}, () => {});

  destroyLifetimeHandlerMap.get(listID)?.();
  destroyLifetimeHandlerMap.delete(listID);

  delete gSignMap[listID];
  delete gRecycleMap[listID];
}
