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

import type { MTSFlushOptions, PipelineOptions } from '@lynx-js/lynx-runtime';
import { bindPage } from '@lynx-js/lynx-runtime/bts';
import type { JsFnHandle, RunWorkletCtxData } from '@lynx-js/react/worklet-runtime/bindings';

import type { SnapshotPatch } from './snapshotPatch.js';
import { captureCommitRoot, finishRender, getCommitRoot } from '../../../core/commit-root.js';
import { getReloadVersion } from '../../../core/reload-version.js';
import {
  delayedRunOnMainThreadData,
  takeDelayedRunOnMainThreadData,
} from '../../../core/thread-function-call/main-thread.js';
import { profileEnd, profileStart } from '../../../shared/profile.js';
import { COMMIT } from '../../../shared/render-constants.js';
import { isEmptyObject } from '../../../shared/utils.js';
import { LifecycleConstant } from '../../lifecycle/constant.js';
import { pageTiming } from '../../lynx/performance.js';
import { backgroundSnapshotInstanceManager } from '../../snapshot/backgroundSnapshot.js';
import type { BackgroundSnapshotRoot, RootPatchPayload } from '../../snapshot/backgroundSnapshot.js';
import { applyQueuedRefs } from '../../snapshot/ref.js';
import { sendMTRefInitValueToMainThread } from '../../worklet/ref/updateInitValue.js';
import { isRendering } from '../isRendering.js';
import { runDelayedUiOps } from '../ref/delay.js';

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
  flushOptions?: MTSFlushOptions;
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

function enqueueRemovalTask(root: BackgroundSnapshotRoot, removals: number[]): number {
  const commitTaskId = genCommitTaskId();
  if (removals.length || root.dispatchPatch) {
    const removed = removals.map(id => backgroundSnapshotInstanceManager.values.get(id));
    root.commitTasks.set(commitTaskId, () => {
      if (!removed.length) return;
      setTimeout(() => {
        for (const node of removed) {
          if (node && !node.parentNode && backgroundSnapshotInstanceManager.values.get(node.__id) === node) {
            node.tearDown();
          }
        }
      }, 10000);
    });
  }
  return commitTaskId;
}

function dispatchPagePatch(
  { snapshotPatch, isHydration, patchList, patchOptions }: RootPatchPayload,
  onApplied: () => void,
): void {
  if (isHydration) {
    if (delayedRunOnMainThreadData.length) {
      patchList.delayedRunOnMainThreadData = takeDelayedRunOnMainThreadData();
    }
    const obj = commitPatchUpdate(patchList, patchOptions);
    sendMTRefInitValueToMainThread();
    lynx.getNativeApp().callLepusMethod(LifecycleConstant.patchUpdate, obj, onApplied);
    return;
  }

  const flushOptions = patchList.flushOptions ?? {};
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
}

function dispatchRootPatch(
  root: BackgroundSnapshotRoot,
  snapshotPatch: SnapshotPatch,
  isHydration: boolean,
  commitTaskId: number,
): void {
  let patch: Patch;
  if (isHydration) {
    patch = { snapshotPatch, id: commitTaskId };
  } else if (snapshotPatch.length) {
    patch = { id: commitTaskId, snapshotPatch };
  } else {
    patch = { id: commitTaskId };
  }
  const patchList: PatchList = { patchList: [patch] };
  const { flushOptions, flowIds } = root.commit.take();
  if (!isEmptyObject(flushOptions)) patchList.flushOptions = flushOptions;
  const patchOptions = {} as PatchOptions;
  if (flowIds) patchOptions.flowIds = flowIds;
  if (isHydration) {
    patchOptions.isHydration = true;
  }
  patchOptions.reloadVersion = root.dispatchPatch ? root.reloadVersion : getReloadVersion();

  if (root.dispatchPatch) {
    if (isHydration) sendMTRefInitValueToMainThread();
    if (root.commitMode === 'ordered') {
      root.requestCommit ??= () => submitRootPatch(root, root.takePatch()!);
      if (root.afterApplyTasks.length) patchList.afterApplyTasks = root.afterApplyTasks.splice(0);
    }
    if (root.mainThreadCalls.length) patchList.delayedRunOnMainThreadData = root.mainThreadCalls.splice(0);
  }
  const dispatch = root.dispatchPatch ?? dispatchPagePatch;
  const finish = () => {
    if (root.disposed) return;
    if (isHydration) {
      root.commitTasks.forEach((task, id) => {
        if (id > commitTaskId) {
          return;
        }
        task();
        root.commitTasks.delete(id);
      });
    } else {
      const task = root.commitTasks.get(commitTaskId);
      if (task) {
        task();
        root.commitTasks.delete(commitTaskId);
      }
    }
    if (root.dispatchPatch && root.commitMode === 'native' && !root.commitTasks.size) runDelayedUiOps(root);
  };
  dispatch({ id: commitTaskId, snapshotPatch, isHydration, patchList, patchOptions }, finish);
  // Ordered hosts send ref operations with the patch. Local cleanup does not need an acknowledgement.
  if (root.commitMode === 'ordered') finish();
}

export function submitRootPatch(root: BackgroundSnapshotRoot, patch: SnapshotPatch): void {
  const id = enqueueRemovalTask(root, root.takeRemovals());
  dispatchRootPatch(root, patch, false, id);
}

function flushSnapshotRoot(root: BackgroundSnapshotRoot): void {
  root.timing?.markDiffVdomEnd();

  const removals = root.takeRemovals();
  const commitTaskId = enqueueRemovalTask(root, removals);

  // Unmount still collects removals and runs refs/effects without MTS work.
  if (!bindPage().isDestroyed()) {
    sendMTRefInitValueToMainThread();
  }

  const snapshotPatch = root.takePatch();
  if (!snapshotPatch) {
    root.commit.reset();
    applyQueuedRefs(root);
    return;
  }

  dispatchRootPatch(root, snapshotPatch, false, commitTaskId);
  applyQueuedRefs(root);
}

let commitHookInstalled = false;
let previousCommit: typeof options[typeof COMMIT];
let restoreRenderComponent: () => void;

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
  restoreRenderComponent = captureCommitRoot();

  options[COMMIT] = (vnode, commitQueue) => {
    // Skip commit phase for MT runtime
    if (typeof __MAIN_THREAD__ !== 'undefined' && __MAIN_THREAD__) {
      // for testing only
      commitQueue.length = 0;
      return;
    }

    finishRender();
    isRendering.value = false;

    flushSnapshotRoot(getCommitRoot<BackgroundSnapshotRoot>(vnode));
    previousCommit?.(vnode, commitQueue);
  };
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
  restoreRenderComponent();
}

/**
 * Prepares the patch update for transmission to the native layer
 */
function commitPatchUpdate(patchList: PatchList, patchOptions: PatchOptions): {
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
  pageTiming.markTiming('packChangesStart');
  const obj: {
    data: string;
    patchOptions: PatchOptions;
  } = {
    data: JSON.stringify(patchList),
    patchOptions,
  };
  pageTiming.markTiming('packChangesEnd');
  if (pageTiming.pipeline) {
    obj.patchOptions.pipelineOptions = pageTiming.pipeline;
    pageTiming.setPipeline(undefined);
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
  dispatchRootPatch,
  enqueueRemovalTask,
  genCommitTaskId,
  removeCommitHookForTesting,
  replaceCommitHook,
  type PatchList,
  type PatchOptions,
};
