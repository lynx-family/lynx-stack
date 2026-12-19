// Copyright 2025 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { flushElementTree } from '@lynx-js/lynx-runtime/mts';
import type { ClosureValueType, JsFnHandle, WorkletRootScope } from '@lynx-js/react/worklet-runtime/bindings';
import {
  retainWorkletRoot,
  runRunOnMainThreadTask,
  setEomShouldFlushElementTree,
  withWorkletRoot,
} from '@lynx-js/react/worklet-runtime/bindings';

import type { PatchList, PatchOptions } from './commit.js';
import { setMainThreadHydrating } from './isMainThreadHydrating.js';
import { snapshotPatchApply } from './snapshotPatchApply.js';
import { runOnBackground } from '../../../core/background-function/run-on-background.js';
import { markMainThreadTiming } from '../../../core/performance.js';
import { getReloadVersion } from '../../../core/reload-version.js';
import { prettyFormatSnapshotPatch } from '../../debug/formatPatch.js';
import { LifecycleConstant } from '../../lifecycle/constant.js';
import { __pendingListUpdates } from '../../list/pendingListUpdates.js';
import { applyRefQueue } from '../../snapshot/workletRef.js';
import { isMtsEnabled } from '../../worklet/functionality.js';

function updateMainThread(
  { data, patchOptions }: {
    data: string;
    patchOptions: PatchOptions;
  },
  partialHydration = false,
  surface?: FiberElement,
): JsFnHandle[] | undefined {
  if (!partialHydration && (patchOptions.reloadVersion) < getReloadVersion()) {
    return;
  }

  const flowIds = patchOptions.flowIds;
  if (flowIds) {
    lynx.performance.profileStart('ReactLynx::patch', {
      flowId: flowIds[0],
      flowIds,
    });
  }

  markMainThreadTiming(patchOptions.pipelineOptions, 'mtsRenderStart');
  markMainThreadTiming(patchOptions.pipelineOptions, 'parseChangesStart');
  const parsedData = JSON.parse(data) as PatchList;
  const { patchList, flushOptions = {}, delayedRunOnMainThreadData, afterApplyTasks } = parsedData;

  if (typeof __ALOG__ !== 'undefined' && __ALOG__) {
    console.alog?.(
      '[ReactLynxDebug] BTS -> MTS updateMainThread:\n' + JSON.stringify(
        {
          data: {
            ...parsedData,
            patchList: parsedData.patchList.map(patch => ({
              ...patch,
              snapshotPatch: prettyFormatSnapshotPatch(patch.snapshotPatch),
            })),
          },
          patchOptions,
        },
        null,
        2,
      ),
    );
  }

  markMainThreadTiming(patchOptions.pipelineOptions, 'parseChangesEnd');
  markMainThreadTiming(patchOptions.pipelineOptions, 'patchChangesStart');
  if (patchOptions.isHydration) {
    setMainThreadHydrating(true);
  }
  try {
    for (const { snapshotPatch, id } of patchList) {
      __pendingListUpdates.clearAttachedLists();
      if (snapshotPatch) {
        snapshotPatchApply(snapshotPatch, id, patchOptions.isHydration === true);
      }
      __pendingListUpdates.flush();
      // console.debug('********** Lepus updatePatch:');
      // printSnapshotInstance(snapshotInstanceManager.values.get(-1)!);
    }
  } finally {
    markMainThreadTiming(patchOptions.pipelineOptions, 'patchChangesEnd');
    markMainThreadTiming(patchOptions.pipelineOptions, 'mtsRenderEnd');
    if (patchOptions.isHydration) {
      setMainThreadHydrating(false, partialHydration);
    }
  }
  applyRefQueue();
  if (delayedRunOnMainThreadData && isMtsEnabled()) {
    setEomShouldFlushElementTree(false);
    for (const data of delayedRunOnMainThreadData) {
      try {
        runRunOnMainThreadTask(data.worklet, data.params as ClosureValueType[], data.resolveId);
        /* v8 ignore next 3 */
      } catch (e) {
        lynx.reportError(e as Error);
      }
    }
    setEomShouldFlushElementTree(true);
  }
  if (patchOptions.pipelineOptions) {
    flushOptions.pipelineOptions = patchOptions.pipelineOptions;
  }
  if (surface) __FlushElementTree(surface, flushOptions as FlushOptions);
  else flushElementTree(flushOptions);

  if (flowIds) {
    lynx.performance.profileEnd();
  }
  return afterApplyTasks;
}

/** Applies only the current lifetime's update for an independently hydrated root. */
function updateSnapshotRoot(
  payload: { data: string; patchOptions: PatchOptions },
  reloadVersion: number,
  scope?: WorkletRootScope,
  surface?: FiberElement,
): void {
  if (scope?.disposed || payload.patchOptions.reloadVersion !== reloadVersion) return;
  withWorkletRoot(scope, () => {
    const tasks = updateMainThread(payload, true, surface);
    for (const task of tasks ?? []) {
      retainWorkletRoot(task);
      void runOnBackground(task as unknown as () => void)();
    }
  });
}

function injectUpdateMainThread(): void {
  Object.assign(globalThis, { [LifecycleConstant.patchUpdate]: updateMainThread });
}

/**
 * @internal
 */
export { injectUpdateMainThread, updateSnapshotRoot };
