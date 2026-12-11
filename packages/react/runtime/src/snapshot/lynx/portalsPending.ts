// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Portal-side replay helper — extracted into its own module to avoid an
 * import cycle:
 *   - `portals.ts` (Portal component) writes into `ownerDocument.portalInserts`
 *   - `backgroundSnapshot.ts` (hydrate) calls `clearPendingPortalInsertBefore`
 *
 * Splitting the helper out keeps `backgroundSnapshot.ts` from having to
 * import `portals.ts`.
 */

import type { NodesRef } from '@lynx-js/types';

import { serializeNodesRef } from './nodesRef.js';
import { SnapshotOperation } from '../lifecycle/patch/snapshotPatch.js';
import type { BackgroundSnapshotInstance, BackgroundSnapshotRoot } from '../snapshot/backgroundSnapshot.js';
import { reconstructInstanceTree } from '../snapshot/reconstructInstanceTree.js';

/**
 * Replays tuples of `(container, child, before)` queued by `Portal`'s
 * pre-hydrate `fakeRoot.insertBefore` onto `root.portalInserts` — the root
 * patch buffer is `undefined` before hydrate, so the BSI constructor's
 * `CreateElement` push and our `nodesRefInsertBefore` push would both be
 * silently dropped. We hold them on `root.portalInserts` and replay during
 * `clearPendingPortalInsertBefore` (called from `hydrate()` once the root
 * buffer is initialized).
 */
export const clearPendingPortalInsertBefore = (root: BackgroundSnapshotRoot): void => {
  const portalInserts = root.portalInserts;
  let i = 0;
  while (i < portalInserts.length) {
    const container = portalInserts[i++] as NodesRef;
    const child = portalInserts[i++] as BackgroundSnapshotInstance;
    const before = portalInserts[i++] as
      | BackgroundSnapshotInstance
      | undefined;

    // Replay the BSI subtree's `CreateElement` / `SetAttributes` / internal
    // `InsertBefore` ops — they were dropped pre-hydrate because
    // `child.ownerDocument.patch` was `undefined`. Pass `parentId=undefined` so
    // the topmost node is left orphan; we link it to the host element via
    // the following `nodesRefInsertBefore` instead.
    reconstructInstanceTree([child]);

    // Pre-hydrate `before` is effectively always undefined: preact's
    // initial diff appends each child sequentially, so the queued tuple's
    // third slot is undefined in normal flows. The `before?.__id` truthy
    // branch is exercised post-hydrate in the prepend-keyed-children test.
    /* v8 ignore start */
    child.ownerDocument.patch!.push(
      SnapshotOperation.nodesRefInsertBefore,
      serializeNodesRef(container),
      child.__id,
      before?.__id,
    );
    /* v8 ignore stop */
  }
  portalInserts.length = 0;
};
