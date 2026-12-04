// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Portal-side queue + drain — extracted into its own module to avoid an
 * import cycle:
 *   - `portals.ts` (Portal component) writes into `pendingInsertBefore`
 *   - `backgroundSnapshot.ts` (hydrate) calls `clearPendingPortalInsertBefore`
 *
 * Splitting the queue out keeps `backgroundSnapshot.ts` from having to
 * import `portals.ts`.
 */

import type { NodesRef } from '@lynx-js/types';

import { serializeNodesRef } from './nodesRef.js';
import { SnapshotOperation } from '../lifecycle/patch/snapshotPatch.js';
import type { BackgroundSnapshotDocument } from '../snapshot/backgroundDocument.js';
import type { BackgroundSnapshotInstance } from '../snapshot/backgroundSnapshot.js';
import { reconstructInstanceTree } from '../snapshot/reconstructInstanceTree.js';

/**
 * Tuples of `(container, child, before)` queued by `Portal`'s pre-hydrate
 * `fakeRoot.insertBefore` — the owning document's patch buffer is `undefined` before
 * hydrate, so the BSI constructor's `CreateElement` push and our
 * `nodesRefInsertBefore` push would both be silently dropped. We hold them
 * here and replay during `clearPendingPortalInsertBefore` (called from
 * `hydrate()` once that document's buffer is initialized).
 */
export const clearPendingPortalInsertBefore = (document: BackgroundSnapshotDocument): void => {
  const pendingInsertBefore = document.portalInserts;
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
      // `backgroundSnapshotDocument.pending.patch` was `undefined`. Pass `parentId=undefined` so
      // the topmost node is left orphan; we link it to the host element via
      // the following `nodesRefInsertBefore` instead.
      reconstructInstanceTree([child]);

      // Pre-hydrate `before` is effectively always undefined: preact's
      // initial diff appends each child sequentially, so the queued tuple's
      // third slot is undefined in normal flows. The `before?.__id` truthy
      // branch is exercised post-hydrate in the prepend-keyed-children test.
      /* v8 ignore start */
      child.ownerDocument.pending.patch!.push(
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
