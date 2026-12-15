// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { options } from 'preact';

import { bindPage } from '@lynx-js/lynx-runtime/bts';

import { dropDelayedRunOnMainThreadReturnIds, packElementTemplateCommitUpdateEvent } from './commit-event.js';
import { pageElementTemplateRoot } from './instance.js';
import type { BackgroundElementTemplateInstance } from './instance.js';
import { clearElementTemplateRenderScope, resetElementTemplateRenderScope } from './render-scope.js';
import { globalCommitContext, resetGlobalCommitContext } from '../../core/commit-context.js';
import {
  delayedRunOnMainThreadData,
  takeDelayedRunOnMainThreadData,
} from '../../core/thread-function-call/main-thread.js';
import { COMMIT } from '../../shared/render-constants.js';
import { hook, isEmptyObject } from '../../shared/utils.js';
import { profileEnd, profileStart } from '../debug/profile.js';
import { sendMTRefInitValueToMainThread } from '../main-thread-ref-init-value.js';
import { clearPendingRefs, flushPendingRefs, hasPendingRefs } from '../prop-adapters/ref.js';

let installed = false;
let previousCommit: typeof options[typeof COMMIT];
const scheduledRemovedSubtreeCleanupTimers = /*#__PURE__*/ new Set<ReturnType<typeof setTimeout>>();

export function resetElementTemplateCommitState(): void {
  pageElementTemplateRoot.reset();
  resetElementTemplateRenderScope();
  resetGlobalCommitContext();
}

export function scheduleElementTemplateRemovedSubtreeCleanup(
  removedSubtreesAwaitingTeardown: BackgroundElementTemplateInstance[],
): void {
  if (removedSubtreesAwaitingTeardown.length === 0) {
    return;
  }
  const timer = setTimeout(() => {
    scheduledRemovedSubtreeCleanupTimers.delete(timer);
    for (const root of removedSubtreesAwaitingTeardown) {
      root.releaseDetachedSubtreeFromManager();
    }
  }, 10000);
  scheduledRemovedSubtreeCleanupTimers.add(timer);
}

export function cancelElementTemplateRemovedSubtreeCleanup(): void {
  for (const timer of scheduledRemovedSubtreeCleanupTimers) {
    clearTimeout(timer);
  }
  scheduledRemovedSubtreeCleanupTimers.clear();
}

function cleanupFailedElementTemplateCommit(
  removedSubtreesAwaitingTeardown: BackgroundElementTemplateInstance[],
  delayedRunOnMainThreadPayload: readonly { resolveId: number }[] | undefined,
): void {
  dropDelayedRunOnMainThreadReturnIds(delayedRunOnMainThreadPayload);
  clearPendingRefs();
  pageElementTemplateRoot.takePatch();
  pageElementTemplateRoot.removals.clear();
  resetGlobalCommitContext();
  pageElementTemplateRoot.timing!.clearPipeline();
  scheduleElementTemplateRemovedSubtreeCleanup(removedSubtreesAwaitingTeardown);
}

function flushElementTemplateCommitChanges(): void {
  const hasNativeOps = pageElementTemplateRoot.patch.length > 0;
  const hasDelayedRunOnMainThread = delayedRunOnMainThreadData.length > 0;
  const hasUpdatePayload = hasNativeOps
    || !isEmptyObject(globalCommitContext.flushOptions)
    || hasDelayedRunOnMainThread;
  const removedSubtreesAwaitingTeardown = hasNativeOps ? pageElementTemplateRoot.takeRemovals() : [];
  if (hasUpdatePayload) {
    const pageTiming = pageElementTemplateRoot.timing!;
    pageTiming.markDiffVdomEnd();

    if (__PROFILE__) {
      profileStart('ReactLynx::commitChanges');
    }
    pageTiming.markTiming('packChangesStart');
    if (pageTiming.pipeline) {
      globalCommitContext.flushOptions.pipelineOptions = pageTiming.pipeline;
    }
    pageTiming.markTiming('packChangesEnd');
    pageTiming.clearPipeline();
    if (__PROFILE__) {
      profileEnd();
    }

    if (!hasNativeOps && !hasDelayedRunOnMainThread) {
      globalCommitContext.flushOptions.emptyPatch = true;
    }

    const delayedRunOnMainThreadPayload = hasDelayedRunOnMainThread
      ? takeDelayedRunOnMainThreadData()
      : undefined;

    let updateEvent: ReturnType<typeof packElementTemplateCommitUpdateEvent>;
    try {
      updateEvent = packElementTemplateCommitUpdateEvent(
        pageElementTemplateRoot.patch,
        delayedRunOnMainThreadPayload,
      );
    } catch (error) {
      cleanupFailedElementTemplateCommit(removedSubtreesAwaitingTeardown, delayedRunOnMainThreadPayload);
      throw error;
    }

    bindPage().sendMessage(updateEvent.type, updateEvent.data);
  } else {
    pageElementTemplateRoot.timing!.clearPipeline();
  }
  // When native ops exist, patch first so a newly attached ref observes the
  // committed native state. Ref-only commits still flush through this path.
  flushPendingRefs();
  pageElementTemplateRoot.takePatch();
  pageElementTemplateRoot.removals.clear();
  resetGlobalCommitContext();
  // Match Snapshot's cleanup boundary: start the delayed teardown only
  // after the bridge dispatch, so background JS objects are not torn down
  // before main-thread detach observes the same commit.
  scheduleElementTemplateRemovedSubtreeCleanup(removedSubtreesAwaitingTeardown);
}

export function installElementTemplateCommitHook(): void {
  if (installed) {
    return;
  }
  installed = true;
  // eslint-disable-next-line @typescript-eslint/unbound-method
  previousCommit = options[COMMIT];

  hook(options, COMMIT, (originalCommit, vnode, commitQueue) => {
    if (__BACKGROUND__) {
      clearElementTemplateRenderScope();
      try {
        sendMTRefInitValueToMainThread();
      } catch (error) {
        cleanupFailedElementTemplateCommit(
          pageElementTemplateRoot.takeRemovals(),
          takeDelayedRunOnMainThreadData(),
        );
        throw error;
      }
    }

    if (__BACKGROUND__ && !pageElementTemplateRoot.hydrated && hasPendingRefs()) {
      // User effects can run before ET hydrate arrives, so ordinary refs must be
      // attached on the background commit even though native UI ops are delayed.
      flushPendingRefs();
    } else if (
      __BACKGROUND__ && pageElementTemplateRoot.hydrated
      && (
        pageElementTemplateRoot.patch.length > 0
        || !isEmptyObject(globalCommitContext.flushOptions)
        || hasPendingRefs()
        || delayedRunOnMainThreadData.length > 0
      )
    ) {
      flushElementTemplateCommitChanges();
    } else if (__BACKGROUND__ && pageElementTemplateRoot.hydrated) {
      pageElementTemplateRoot.timing!.clearPipeline();
    }

    originalCommit?.(vnode, commitQueue);
  });
}

/**
 * Restores the commit option replaced by
 * {@link installElementTemplateCommitHook} so tests can clean up the global
 * Preact `options` object. Assumes the matching install was the most recent
 * commit-option replacement; the snapshot and ElementTemplate runtimes are
 * separate entrypoints and never install their commit hooks in the same
 * context.
 */
export function uninstallElementTemplateCommitHookForTesting(): void {
  if (!installed) {
    return;
  }
  installed = false;
  if (previousCommit) {
    options[COMMIT] = previousCommit;
    previousCommit = undefined;
  } else {
    delete options[COMMIT];
  }
}
