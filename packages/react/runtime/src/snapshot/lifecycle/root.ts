// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { render } from 'preact';
import type { ContainerNode } from 'preact';

import { LifecycleConstant } from './constant.js';
import { commitPatchUpdate, dispatchRootPatch, enqueueRemovalTask } from './patch/commit.js';
import { SnapshotOperation } from './patch/snapshotPatch.js';
import type { SnapshotPatch } from './patch/snapshotPatch.js';
import { takeGlobalFlushOptions } from '../../core/commit-context.js';
import { globalPipelineOptions, markTiming, markTimingLegacy } from '../../core/performance.js';
import { withSyncEffectFlush } from '../../core/sync-effect-flush.js';
import {
  delayedRunOnMainThreadData,
  takeDelayedRunOnMainThreadData,
} from '../../core/thread-function-call/main-thread.js';
import { isEmptyObject } from '../../shared/utils.js';
import { BackgroundSnapshotRoot } from '../snapshot/backgroundRoot.js';
import type { BackgroundSnapshotRootOptions, RootPatchPayload } from '../snapshot/backgroundRoot.js';
import { BackgroundSnapshotInstance, hydrate } from '../snapshot/backgroundSnapshot.js';
import { DEFAULT_ENTRY_NAME } from '../snapshot/constants.js';
import { setOnDevSnapshotCreated, setSnapshotCreatorMap, snapshotCreatorMap } from '../snapshot/snapshotCreatorMap.js';
import type { SnapshotCreator } from '../snapshot/snapshotCreatorMap.js';
import type { SerializedSnapshotInstance } from '../snapshot/types.js';
import { sendMTRefInitValueToMainThread } from '../worklet/ref/updateInitValue.js';

function createPageRootOptions(): BackgroundSnapshotRootOptions {
  return {
    timing: {
      markDiffVdomEnd() {
        markTimingLegacy('updateDiffVdomEnd');
        markTiming('diffVdomEnd');
      },
      enableTimestamps() {
        if (!globalPipelineOptions) {
          return false;
        }
        globalPipelineOptions.needTimestamps = true;
        return true;
      },
    },
    onPreHydrationCommit() {
      takeGlobalFlushOptions();
    },
    dispatchPatch({ snapshotPatch, isHydration, patchList, patchOptions }: RootPatchPayload, onApplied: () => void) {
      if (isHydration) {
        if (delayedRunOnMainThreadData.length) {
          patchList.delayedRunOnMainThreadData = takeDelayedRunOnMainThreadData();
        }
        const obj = commitPatchUpdate(patchList, { isHydration: true });
        sendMTRefInitValueToMainThread();
        lynx.getNativeApp().callLepusMethod(LifecycleConstant.patchUpdate, obj, onApplied);
        return;
      }

      const flushOptions = takeGlobalFlushOptions();
      if (!snapshotPatch.length && !delayedRunOnMainThreadData.length) {
        flushOptions.emptyPatch = true;
      }
      if (!isEmptyObject(flushOptions)) {
        patchList.flushOptions = flushOptions;
      }
      if (delayedRunOnMainThreadData.length) {
        patchList.delayedRunOnMainThreadData = takeDelayedRunOnMainThreadData();
      }
      const obj = commitPatchUpdate(patchList, patchOptions);
      lynx.getNativeApp().callLepusMethod(LifecycleConstant.patchUpdate, obj, onApplied);
    },
  };
}

/**
 * The default page's Snapshot root, wired with the native page commit options.
 * All roots share the same commit and hydration pipeline via {@link BackgroundSnapshotRootOptions}.
 */
const pageSnapshotRoot: BackgroundSnapshotRoot = /* @__PURE__ */ new BackgroundSnapshotRoot(
  BackgroundSnapshotInstance,
  /* @__PURE__ */ createPageRootOptions(),
);

if (__DEV__ && __JS__) {
  const devOnlySentSnapshots = new Set<string>();
  setSnapshotCreatorMap(
    new Proxy(snapshotCreatorMap, {
      set(target, prop: string, value: SnapshotCreator) {
        // The page's HMR registration only emits after its first screen.
        // Standalone bundle creators (URL-prefixed keys) are available on both threads.
        if (pageSnapshotRoot.patch && !prop.includes(':')) {
          pageSnapshotRoot.patch.push(
            SnapshotOperation.DEV_ONLY_AddSnapshot,
            prop,
            value.toString(),
          );
          devOnlySentSnapshots.add(prop);
        } else {
          devOnlySentSnapshots.delete(prop);
        }
        target[prop] = value;
        return true;
      },
    }),
  );
  setOnDevSnapshotCreated((uniqID, entryName) => {
    // For Lazy Bundle, their entryName is not DEFAULT_ENTRY_NAME.
    // We need to set the entryName correctly for HMR.
    if (
      pageSnapshotRoot.patch
      && entryName !== DEFAULT_ENTRY_NAME
      // `uniqID` will be `https://example.com/main.lynx.bundle:__snapshot_835da_eff1e_1` when loading a standalone lazy bundle after hydration.
      && !uniqID.includes(':')
      && devOnlySentSnapshots.has(uniqID)
    ) {
      pageSnapshotRoot.patch.push(
        SnapshotOperation.DEV_ONLY_SetSnapshotEntryName,
        uniqID,
        entryName,
      );
      devOnlySentSnapshots.delete(uniqID);
    }
  });
}

/** Creates an internal Snapshot container with its own first screen and commit target. */
function createBackgroundSnapshotRoot(
  options: BackgroundSnapshotRootOptions,
): BackgroundSnapshotInstance {
  return new BackgroundSnapshotRoot(BackgroundSnapshotInstance, options).createElement('root');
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

  const snapshotPatch = hydrate(frame, container);
  hooks?.afterHydrate?.(snapshotPatch);

  const removals = root.removals;
  root.removals = [];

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
    root.reset();
  }
}

/**
 * @internal
 */
export { createBackgroundSnapshotRoot, destroyBackgroundSnapshotRoot, hydrateBackgroundSnapshotRoot, pageSnapshotRoot };
