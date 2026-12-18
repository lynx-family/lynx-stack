// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { render } from 'preact';
import type { ContainerNode } from 'preact';

import { dispatchRootPatch, enqueueRemovalTask, scheduleRemovalCleanup } from './patch/commit.js';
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
  if (root.status === 'disposed' || root.patch !== undefined) {
    return undefined;
  }

  // A failed pre-hydration render may skip the commit hook entirely.
  root.commit.reset();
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
  } catch (error) {
    if (root !== pageSnapshotRoot) {
      // A throwing unmount can skip later siblings, including portals outside
      // the container tree. Scan the manager only on this exceptional path.
      container.tearDown();
      for (const node of backgroundSnapshotInstanceManager.values.values()) {
        if (node.ownerDocument !== root) continue;
        node.parentNode?.removeChild(node);
        node.tearDown();
      }
      const patch = root.takePatch();
      if (patch?.length) {
        try {
          dispatchRootPatch(root, patch, false, enqueueRemovalTask(root));
        } catch (dispatchError) {
          // Preserve the component's original unmount error.
          lynx.reportError(dispatchError as Error);
        }
      }
    }
    throw error;
  } finally {
    root.commitTasks.forEach(task => task());
    if (root.removals.length) scheduleRemovalCleanup(root.takeRemovals());
    root.reset();
    if (root !== pageSnapshotRoot) backgroundSnapshotInstanceManager.values.delete(container.__id);
  }
}

/**
 * @internal
 */
export { createBackgroundSnapshotRoot, destroyBackgroundSnapshotRoot, hydrateBackgroundSnapshotRoot, pageSnapshotRoot };
