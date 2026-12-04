// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Implements the commit phase of the rendering lifecycle.
 * This module patches Preact's commit phase to integrate with the snapshot system,
 * handling the collection and transmission of patches between threads.
 *
 * The commit phase is responsible for:
 * - Collecting patches from the snapshot system
 * - Managing commit tasks and their execution
 * - Coordinating with the native layer for updates
 * - Handling performance timing and pipeline options
 */

/**
 * This module patches Preact's commit phase by hacking into the internal of
 * its [options](https://preactjs.com/guide/v10/options/) API
 */

import { options } from 'preact';

import type { JsFnHandle, RunWorkletCtxData } from '@lynx-js/react/worklet-runtime/bindings';

import type { SnapshotPatch } from './snapshotPatch.js';
import { takeGlobalFlushOptions } from '../../../core/commit-context.js';
import { globalPipelineOptions, markTiming, markTimingLegacy, setPipeline } from '../../../core/performance.js';
import { getReloadVersion } from '../../../core/reload-version.js';
import {
  delayedRunOnMainThreadData,
  takeDelayedRunOnMainThreadData,
} from '../../../core/thread-function-call/main-thread.js';
import { profileEnd, profileStart } from '../../../shared/profile.js';
import { COMMIT, COMPONENT, PARENT_DOM } from '../../../shared/render-constants.js';
import { hook, isEmptyObject } from '../../../shared/utils.js';
import { LifecycleConstant } from '../../lifecycle/constant.js';
import type { BackgroundSnapshotDocument } from '../../snapshot/backgroundDocument.js';
import { backgroundSnapshotInstanceManager, hydrate } from '../../snapshot/backgroundSnapshot.js';
import type { BackgroundSnapshotInstance } from '../../snapshot/backgroundSnapshot.js';
import { applyQueuedRefs } from '../../snapshot/ref.js';
import type { SerializedSnapshotInstance } from '../../snapshot/types.js';
import { sendMTRefInitValueToMainThread } from '../../worklet/ref/updateInitValue.js';
import { takeFrameEvents } from '../event/delayEvents.js';
import { dispatchSnapshotRootEvent, flushSnapshotRootEvents } from '../event/rootEvents.js';
import { isRendering } from '../isRendering.js';
import { runDelayedUiOps } from '../ref/delay.js';

const globalCommitTaskMap: Map<number, () => void> = /*@__PURE__*/ new Map<number, () => void>();
let nextCommitTaskId = 1;

/**
 * A single patch operation.
 */
interface Patch {
  // TODO: ref: do we need `id`?
  id: number;
  snapshotPatch?: SnapshotPatch;
}

/**
 * List of patches to be applied in a single update cycle with flush options.
 */
interface PatchList {
  patchList: Patch[];
  delayedRunOnMainThreadData?: RunWorkletCtxData[];
  afterApplyTasks?: JsFnHandle[];
  flushOptions?: FlushOptions;
}

/**
 * Configuration options for patch operations
 */
interface PatchOptions {
  pipelineOptions?: PipelineOptions;
  reloadVersion: number;
  isHydration?: boolean;
  flowIds?: number[];
}

/**
 * Allow to pass options to the patch operation
 */
export type GlobalPatchOptions = Omit<PatchOptions, 'reloadVersion'>;
export let globalPatchOptions: GlobalPatchOptions = {};

function takeGlobalPatchOptions(): GlobalPatchOptions {
  const res = globalPatchOptions;
  globalPatchOptions = {};
  return res;
}

function submitRootPatch(
  document: BackgroundSnapshotDocument,
  snapshotPatch: SnapshotPatch | undefined,
  isHydration = false,
): void {
  if (!snapshotPatch || document.disposed) return;
  if (document.commitMode === 'ordered') {
    document.requestCommit ??= () => submitRootPatch(document, document.takePatch());
  }
  sendMTRefInitValueToMainThread();
  const id = genCommitTaskId();
  const removals = document.pending.removals.map(id => backgroundSnapshotInstanceManager.values.get(id));
  document.pending.removals = [];
  const releaseRemovals = () => {
    if (removals.length) {
      setTimeout(() => {
        for (const node of removals) {
          if (node && !node.parentNode && backgroundSnapshotInstanceManager.values.get(node.__id) === node) {
            node.tearDown();
          }
        }
      }, 10000);
    }
  };
  if (document.commitMode === 'native') document.commitTasks.set(id, releaseRemovals);
  document.onCommit!(
    {
      patchList: [{ id, snapshotPatch }],
      ...(document.mainThreadCalls.length ? { delayedRunOnMainThreadData: document.mainThreadCalls.splice(0) } : {}),
      ...(document.afterApplyTasks.length ? { afterApplyTasks: document.afterApplyTasks.splice(0) } : {}),
    },
    { reloadVersion: document.reloadVersion, ...(isHydration ? { isHydration: true } : {}) },
    () => {
      if (document.disposed) return;
      document.commitTasks.get(id)?.();
      document.commitTasks.delete(id);
      if (!document.commitTasks.size) runDelayedUiOps(document);
    },
  );
  // Logical background removal does not wait for an acknowledgement. Ref operations
  // have their own ordered task and never use this cleanup to infer native readiness.
  if (document.commitMode === 'ordered') releaseRemovals();
}

/** Hydrates an internal host root without releasing the page or another root. */
function hydrateBackgroundSnapshotRoot(
  root: BackgroundSnapshotInstance,
  frame: SerializedSnapshotInstance,
  reloadVersion: number = root.ownerDocument.reloadVersion,
): void {
  const document = root.ownerDocument;
  if (document.disposed || reloadVersion !== document.reloadVersion || document.pending.patch !== undefined) return;
  submitRootPatch(document, hydrate(frame, root), true);
  flushSnapshotRootEvents(root);
  for (const [handlerName, data] of takeFrameEvents(frame)) {
    dispatchSnapshotRootEvent(root, { handlerName, data, reloadVersion });
  }
}

let commitHookInstalled = false;
let previousCommit: typeof options[typeof COMMIT];

/**
 * Replaces Preact's default commit hook with our custom implementation.
 * Calling it again is a no-op until {@link removeCommitHookForTesting} is called.
 */
function replaceCommitHook(): void {
  if (commitHookInstalled) {
    return;
  }
  commitHookInstalled = true;
  // eslint-disable-next-line @typescript-eslint/unbound-method
  previousCommit = options[COMMIT];

  hook(
    options,
    COMMIT,
    (
      originalPreactCommit, // This is actually not used since Preact use `hooks._commit` for callbacks of `useLayoutEffect`.
      vnode,
      commitQueue,
    ) => {
      // Skip commit phase for MT runtime
      if (typeof __MAIN_THREAD__ !== 'undefined' && __MAIN_THREAD__) {
        // for testing only
        commitQueue.length = 0;
        return;
      }

      isRendering.value = false;

      const container = vnode[COMPONENT]![PARENT_DOM]! as unknown as BackgroundSnapshotInstance;
      const document = container.ownerDocument;
      if (document.onCommit) {
        submitRootPatch(document, document.takePatch());
        applyQueuedRefs(document);
        originalPreactCommit?.(vnode, commitQueue);
        return;
      }

      // Mark the end of virtual DOM diffing phase for performance tracking
      markTimingLegacy('updateDiffVdomEnd');
      markTiming('diffVdomEnd');

      const backgroundSnapshotInstancesToRemove = document.pending.removals;
      document.pending.removals = [];

      const commitTaskId = genCommitTaskId();

      // Register the commit task
      globalCommitTaskMap.set(commitTaskId, () => {
        if (backgroundSnapshotInstancesToRemove.length) {
          setTimeout(() => {
            backgroundSnapshotInstancesToRemove.forEach(id => {
              const node = backgroundSnapshotInstanceManager.values.get(id);
              if (node && !node.parentNode) node.tearDown();
            });
          }, 10000);
        }
      });

      sendMTRefInitValueToMainThread();

      // Collect patches for this update
      const snapshotPatch = document.takePatch();
      const flushOptions = takeGlobalFlushOptions();
      const patchOptions = takeGlobalPatchOptions();
      if (!snapshotPatch) {
        // before hydration, skip patch
        applyQueuedRefs(document);
        originalPreactCommit?.(vnode, commitQueue);
        return;
      }

      const patch: Patch = {
        id: commitTaskId,
      };
      // TODO: check all fields in `flushOptions` from runtime3
      if (snapshotPatch.length) {
        patch.snapshotPatch = snapshotPatch;
      }
      const patchList: PatchList = {
        patchList: [patch],
      };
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

      // Send the update to the native layer
      lynx.getNativeApp().callLepusMethod(LifecycleConstant.patchUpdate, obj, () => {
        const commitTask = globalCommitTaskMap.get(commitTaskId);
        if (commitTask) {
          commitTask();
          globalCommitTaskMap.delete(commitTaskId);
        }
      });

      applyQueuedRefs(document);
      originalPreactCommit?.(vnode, commitQueue);
    },
  );
}

/**
 * Restores the commit option replaced by {@link replaceCommitHook} so tests
 * can clean up the global Preact `options` object. Assumes the matching
 * install was the most recent commit-option replacement; the snapshot and
 * ElementTemplate runtimes are separate entrypoints and never install their
 * commit hooks in the same context.
 */
function removeCommitHookForTesting(): void {
  if (!commitHookInstalled) {
    return;
  }
  commitHookInstalled = false;
  if (previousCommit) {
    options[COMMIT] = previousCommit;
    previousCommit = undefined;
  } else {
    delete options[COMMIT];
  }
}

/**
 * Prepares the patch update for transmission to the native layer
 */
function commitPatchUpdate(patchList: PatchList, patchOptions: GlobalPatchOptions): {
  data: string;
  patchOptions: PatchOptions;
} {
  // console.debug('********** JS update:');
  // printSnapshotInstance(
  //   (backgroundSnapshotInstanceManager.values.get(1) ?? backgroundSnapshotInstanceManager.values.get(-1))!,
  // );
  // console.debug('commitPatchUpdate:', prettyFormatSnapshotPatch(patchList.patchList[0]?.snapshotPatch));

  if (typeof __PROFILE__ !== 'undefined' && __PROFILE__) {
    profileStart('ReactLynx::commitChanges');
  }
  markTiming('packChangesStart');
  const obj: {
    data: string;
    patchOptions: PatchOptions;
  } = {
    data: JSON.stringify(patchList),
    patchOptions: {
      ...patchOptions,
      reloadVersion: getReloadVersion(),
    },
  };
  markTiming('packChangesEnd');
  if (globalPipelineOptions) {
    obj.patchOptions.pipelineOptions = globalPipelineOptions;
    setPipeline(undefined);
  }
  if (typeof __PROFILE__ !== 'undefined' && __PROFILE__) {
    profileEnd();
  }

  return obj;
}

/**
 * Generates a unique ID for commit tasks
 */
function genCommitTaskId(): number {
  return nextCommitTaskId++;
}

/**
 * Resets the commit task ID counter
 */
function clearCommitTaskId(): void {
  nextCommitTaskId = 1;
}

/**
 * @internal
 */
export {
  clearCommitTaskId,
  commitPatchUpdate,
  genCommitTaskId,
  globalCommitTaskMap,
  hydrateBackgroundSnapshotRoot,
  submitRootPatch,
  removeCommitHookForTesting,
  replaceCommitHook,
  type PatchList,
  type PatchOptions,
};
