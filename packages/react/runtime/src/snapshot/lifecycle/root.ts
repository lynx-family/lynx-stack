// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { render } from 'preact';
import type { ContainerNode } from 'preact';

import { dispatchRootPatch, enqueueRemovalTask, scheduleRemovalCleanup } from './patch/commit.js';
import type { SnapshotPatch } from './patch/snapshotPatch.js';
import { withSyncEffectFlush } from '../../core/sync-effect-flush.js';
import { BackgroundSnapshotRoot, hydrate, pageSnapshotRoot } from '../snapshot/backgroundSnapshot.js';
import type {
  BackgroundSnapshotInstance,
  BackgroundSnapshotRootOptions,
  RootPatchPayload,
} from '../snapshot/backgroundSnapshot.js';
import type { SerializedSnapshotInstance } from '../snapshot/types.js';

export interface CreateBackgroundSnapshotRootOptions extends BackgroundSnapshotRootOptions {
  dispatchPatch: (payload: RootPatchPayload, onApplied: () => void) => void;
}

/** Creates an internal Snapshot container with its own first screen and commit target. */
function createBackgroundSnapshotRoot(
  options: CreateBackgroundSnapshotRootOptions,
): BackgroundSnapshotInstance {
  return new BackgroundSnapshotRoot(options).createElement('root');
}

/**
 * Hydrates a Snapshot root container and dispatches its initial hydration patch
 * through the owning root's `dispatchPatch` callback.
 */
function hydrateBackgroundSnapshotRoot(
  container: BackgroundSnapshotInstance,
  frame: SerializedSnapshotInstance,
  hooks?: {
    afterHydrate?: (snapshotPatch: SnapshotPatch) => void;
    beforeDispatch?: (snapshotPatch: SnapshotPatch) => void;
  },
): SnapshotPatch | undefined {
  const root = container.ownerDocument;
  if (root.status === 'disposed' || root.patch !== undefined) {
    return undefined;
  }

  try {
    const snapshotPatch = hydrate(frame, container);
    hooks?.afterHydrate?.(snapshotPatch);
    hooks?.beforeDispatch?.(snapshotPatch);
    if (!root.patch) return undefined;

    const commitTaskId = enqueueRemovalTask(root);
    root.status = 'hydrated';
    dispatchRootPatch(root, snapshotPatch, true, commitTaskId);
    return snapshotPatch;
  } catch (error) {
    // Hydration remaps ids in place. Never send deltas for a failed first frame.
    root.patch = undefined;
    if (root !== pageSnapshotRoot) destroyBackgroundSnapshotRoot(container);
    throw error;
  }
}

/** Unmounts a background Snapshot root and releases its pending buffers and commit tasks. */
function destroyBackgroundSnapshotRoot(container: BackgroundSnapshotInstance): void {
  const root = container.ownerDocument;
  if (root.status === 'disposed') return;
  // Only a hydrated, independent root needs to remove nodes from a surviving host.
  if (root === pageSnapshotRoot || root.status !== 'hydrated') root.patch = undefined;
  if (root !== pageSnapshotRoot) root.status = 'disposed';

  try {
    withSyncEffectFlush(() => {
      render(null, container as unknown as ContainerNode);
    });
  } finally {
    root.commitTasks.forEach(task => task());
    if (root.removals.length) scheduleRemovalCleanup(root.takeRemovals());
    root.reset();
    // A throwing componentWillUnmount can leave later siblings attached.
    if (root !== pageSnapshotRoot) container.tearDown();
  }
}

/**
 * @internal
 */
export { createBackgroundSnapshotRoot, destroyBackgroundSnapshotRoot, hydrateBackgroundSnapshotRoot, pageSnapshotRoot };
