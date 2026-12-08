// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Per-root replay queue for pre-hydrate `Portal` insertions.
 *
 * Kept in a separate module from `portals.ts` so `backgroundSnapshot.ts`
 * (`hydrate()`) can replay queued insertions without pulling in `preact`'s
 * `render`/`createElement` (which `portals.ts` uses) or forming an import
 * cycle.
 */

import type { NodesRef } from '@lynx-js/types';

import { serializeNodesRef } from './nodesRef.js';
import { SnapshotOperation } from '../lifecycle/patch/snapshotPatch.js';
import type { BackgroundSnapshotRoot } from '../snapshot/backgroundRoot.js';
import type { BackgroundSnapshotInstance } from '../snapshot/backgroundSnapshot.js';
import { reconstructInstanceTree } from '../snapshot/reconstructInstanceTree.js';

/**
 * Replays tuples of `(container, child, before)` queued by `Portal`'s pre-hydrate
 * `fakeRoot.insertBefore` for `root` once `root.patch` is initialized.
 * Consumes each successfully replayed tuple even if a later entry throws.
 */
export const clearPendingPortalInsertBefore = (root: BackgroundSnapshotRoot): void => {
  const pendingInsertBefore = root.portalInserts;
  let consumed = 0;
  try {
    while (consumed < pendingInsertBefore.length) {
      const container = pendingInsertBefore[consumed] as NodesRef;
      const child = pendingInsertBefore[consumed + 1] as BackgroundSnapshotInstance;
      const before = pendingInsertBefore[consumed + 2] as
        | BackgroundSnapshotInstance
        | undefined;
      const identifier = serializeNodesRef(container);

      // Replay the BSI subtree's `CreateElement` / `SetAttributes` / internal
      // `InsertBefore` ops — they were dropped pre-hydrate because
      // `root.patch` was `undefined`. Pass `parentId=undefined` so the topmost
      // node is left orphan; we link it to the host element via the following
      // `nodesRefInsertBefore` instead.
      reconstructInstanceTree([child]);

      // Pre-hydrate `before` is effectively always undefined: preact's
      // initial diff appends each child sequentially, so the queued tuple's
      // third slot is undefined in normal flows. The `before?.__id` truthy
      // branch is exercised post-hydrate in the prepend-keyed-children test.
      /* v8 ignore start */
      root.patch!.push(
        SnapshotOperation.nodesRefInsertBefore,
        identifier,
        child.__id,
        before?.__id,
      );
      /* v8 ignore stop */
      consumed += 3;
    }
  } finally {
    pendingInsertBefore.splice(0, consumed);
  }
};
