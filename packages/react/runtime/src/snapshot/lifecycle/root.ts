// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { render } from 'preact';
import type { ComponentChild, ContainerNode } from 'preact';

import { takeFrameEvents } from './event/delayEvents.js';
import { dispatchSnapshotRootEvent, flushSnapshotRootEvents } from './event/rootEvents.js';
import { dispatchRootPatch, enqueueRemovalTask } from './patch/commit.js';
import type { SnapshotPatch } from './patch/snapshotPatch.js';
import { installSnapshotRootScope } from './rootScope.js';
import { releaseBackgroundFunctionContexts } from '../../core/background-function/run-on-background.js';
import { withSyncEffectFlush } from '../../core/sync-effect-flush.js';
import { dropFunctionCallReturnIds } from '../../core/thread-function-call/return-value.js';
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
import { hydrationMap } from '../snapshot/snapshotInstanceHydrationMap.js';
import type { SerializedSnapshotInstance } from '../snapshot/types.js';

export interface CreateBackgroundSnapshotRootOptions extends BackgroundSnapshotRootOptions {
  dispatchPatch: (payload: RootPatchPayload, onApplied: () => void) => void;
}

/** Creates an internal Snapshot container with its own first screen and commit target. */
function createBackgroundSnapshotRoot(
  options: CreateBackgroundSnapshotRootOptions,
): BackgroundSnapshotInstance {
  installSnapshotRootScope();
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
    reloadVersion?: number;
    afterHydrate?: (snapshotPatch: SnapshotPatch) => void;
    beforeDispatch?: (snapshotPatch: SnapshotPatch) => void;
  },
): SnapshotPatch | undefined {
  const root = container.ownerDocument;
  if (
    root.disposed || (hooks?.reloadVersion !== undefined && hooks.reloadVersion !== root.reloadVersion)
    || root.patch !== undefined
  ) {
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
  flushSnapshotRootEvents(container);
  if (root.dispatchPatch) {
    for (const [handlerName, data] of takeFrameEvents(frame)) {
      dispatchSnapshotRootEvent(container, { handlerName, data, reloadVersion: root.reloadVersion });
    }
  }
  return snapshotPatch;
}

/** Unmounts a background Snapshot root and releases its pending buffers and commit tasks. */
function destroyBackgroundSnapshotRoot(container: BackgroundSnapshotInstance): void {
  const root = container.ownerDocument;
  if (root.disposed) return;
  if (root !== pageSnapshotRoot) root.disposed = true;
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
    if (root !== pageSnapshotRoot) {
      root.events.length = 0;
      root.mainThreadCalls.length = 0;
      root.afterApplyTasks.length = 0;
      root.requestCommit = undefined;
      dropFunctionCallReturnIds([...root.functionReturnIds], false);
      root.functionReturnIds.clear();
      releaseBackgroundFunctionContexts(root.backgroundContextIds);
      root.backgroundContextIds.clear();
      for (const node of root.nodes) node.tearDown();
      for (const id of root.hydrationIds) hydrationMap.delete(id);
    }
    root.reset();
  }
}

export function reloadBackgroundSnapshotRoot(
  container: BackgroundSnapshotInstance,
  jsx: ComponentChild,
): BackgroundSnapshotInstance {
  const root = container.ownerDocument;
  destroyBackgroundSnapshotRoot(container);
  const replacement = createBackgroundSnapshotRoot({ dispatchPatch: root.dispatchPatch!, commitMode: root.commitMode });
  replacement.ownerDocument.reloadVersion = root.reloadVersion + 1;
  render(jsx, replacement as unknown as ContainerNode);
  return replacement;
}

/**
 * @internal
 */
export { createBackgroundSnapshotRoot, destroyBackgroundSnapshotRoot, hydrateBackgroundSnapshotRoot, pageSnapshotRoot };
