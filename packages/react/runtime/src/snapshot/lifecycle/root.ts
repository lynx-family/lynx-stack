// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { render } from 'preact';
import type { ContainerNode } from 'preact';

import { dispatchRootPatch, enqueueRemovalTask } from './patch/commit.js';
import type { SnapshotPatch } from './patch/snapshotPatch.js';
import { withSyncEffectFlush } from '../../core/sync-effect-flush.js';
import {
  BackgroundSnapshotRoot,
  backgroundSnapshotInstanceManager,
  hydrate,
  pageSnapshotRoot,
} from '../snapshot/backgroundSnapshot.js';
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
  if (root.patch !== undefined) {
    return undefined;
  }

  // A failed pre-hydration render may skip the commit hook entirely.
  root.commit.reset();
  const snapshotPatch = hydrate(frame, container);
  hooks?.afterHydrate?.(snapshotPatch);

  const removals = root.takeRemovals();

  hooks?.beforeDispatch?.(snapshotPatch);

  const commitTaskId = enqueueRemovalTask(root, removals);
  dispatchRootPatch(root, snapshotPatch, true, commitTaskId);
  return snapshotPatch;
}

/** Unmounts a background Snapshot root and releases its pending buffers and commit tasks. */
function destroyBackgroundSnapshotRoot(container: BackgroundSnapshotInstance): void {
  const root = container.ownerDocument;
  root.patch = undefined;

  try {
    withSyncEffectFlush(() => {
      render(null, container as unknown as ContainerNode);
    });

    root.commitTasks.forEach(task => {
      task();
    });
  } finally {
    if (root.removals.length) {
      const pendingRemovals = root.takeRemovals();
      setTimeout(() => {
        pendingRemovals.forEach(id => {
          backgroundSnapshotInstanceManager.values.get(id)?.tearDown();
        });
      }, 10000);
    }
    root.reset();
    if (root !== pageSnapshotRoot) {
      backgroundSnapshotInstanceManager.values.delete(container.__id);
    }
  }
}

/**
 * @internal
 */
export { createBackgroundSnapshotRoot, destroyBackgroundSnapshotRoot, hydrateBackgroundSnapshotRoot, pageSnapshotRoot };
