// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { options } from 'preact';

import { bindPage } from '@lynx-js/lynx-runtime/bts';

import { dropDelayedRunOnMainThreadReturnIds, packElementTemplateCommitUpdateEvent } from './commit-event.js';
import { pageElementTemplateRoot } from './instance.js';
import type { BackgroundElementTemplateInstance, BackgroundElementTemplateRoot } from './instance.js';
import { clearElementTemplateRenderScope, resetElementTemplateRenderScope } from './render-scope.js';
import { dispatchWorklets } from '../../core/background-function/run-on-background.js';
import { globalCommitContext, resetGlobalCommitContext } from '../../core/commit-context.js';
import { getCommitRoot } from '../../core/commit-root.js';
import { getReloadVersion } from '../../core/reload-version.js';
import {
  delayedRunOnMainThreadData,
  takeDelayedRunOnMainThreadData,
} from '../../core/thread-function-call/main-thread.js';
import { COMMIT } from '../../shared/render-constants.js';
import { hook, isEmptyObject } from '../../shared/utils.js';
import { profileEnd, profileStart } from '../debug/profile.js';
import { sendMTRefInitValueToMainThread } from '../main-thread-ref-init-value.js';
import { flushPendingRefs, hasPendingRefs } from '../prop-adapters/ref.js';
import type { ElementTemplateUpdateCommandStream } from '../protocol/types.js';
import { createElementTemplateUpdateEvent } from '../protocol/update-event.js';

let installed = false;
let previousCommit: typeof options[typeof COMMIT];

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
  const { cleanupTimers } = removedSubtreesAwaitingTeardown[0]!.ownerDocument;
  const timer = setTimeout(() => {
    cleanupTimers.delete(timer);
    for (const root of removedSubtreesAwaitingTeardown) {
      root.releaseDetachedSubtreeFromManager();
    }
  }, 10000);
  cleanupTimers.add(timer);
}

export function cancelElementTemplateRemovedSubtreeCleanup(
  root: BackgroundElementTemplateRoot = pageElementTemplateRoot,
): void {
  const { cleanupTimers } = root;
  for (const timer of cleanupTimers) {
    clearTimeout(timer);
  }
  cleanupTimers.clear();
}

function dispatchPagePatch(ops: ElementTemplateUpdateCommandStream): void {
  const hasNativeOps = ops.length > 0;
  const hasDelayedRunOnMainThread = delayedRunOnMainThreadData.length > 0;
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

  try {
    dispatchWorklets(() => {
      const event = packElementTemplateCommitUpdateEvent(ops, delayedRunOnMainThreadPayload);
      bindPage().sendMessage(event.type, event.data);
    });
  } catch (error) {
    dropDelayedRunOnMainThreadReturnIds(delayedRunOnMainThreadPayload);
    throw error;
  }
}

export function flushElementTemplateRoot(root: BackgroundElementTemplateRoot, isHydration: boolean): void {
  const page = root === pageElementTemplateRoot;
  if (page) {
    try {
      sendMTRefInitValueToMainThread();
    } catch (error) {
      dropDelayedRunOnMainThreadReturnIds(takeDelayedRunOnMainThreadData());
      root.refs.effects.clear();
      root.takePatch();
      scheduleElementTemplateRemovedSubtreeCleanup(root.takeRemovals());
      resetGlobalCommitContext();
      root.timing!.clearPipeline();
      throw error;
    }
  }

  // Effects can use refs before hydration, but their selector operations must
  // wait until this root's first screen has provided stable native handles.
  if (!root.hydrated) {
    if (hasPendingRefs(root.refs)) flushPendingRefs(root.refs);
    return;
  }

  const shouldDispatch = isHydration || root.patch.length > 0
    || (page && (!isEmptyObject(globalCommitContext.flushOptions) || delayedRunOnMainThreadData.length > 0));
  if (!shouldDispatch) {
    root.timing?.clearPipeline();
    if (!hasPendingRefs(root.refs)) return;
  }

  const ops = root.takePatch();
  const removals = root.takeRemovals();
  try {
    if (shouldDispatch) {
      if (page) dispatchPagePatch(ops);
      else {
        sendMTRefInitValueToMainThread();
        dispatchWorklets(() =>
          root.dispatchPatch!(
            createElementTemplateUpdateEvent({
              ops,
              flushOptions: {},
              reloadVersion: getReloadVersion(),
              isRootHydration: isHydration || undefined,
            }),
          )
        );
      }
    }
  } catch (error) {
    root.refs.effects.clear();
    throw error;
  } finally {
    if (page) resetGlobalCommitContext();
    scheduleElementTemplateRemovedSubtreeCleanup(removals);
  }
  // Dispatch before attaching refs so queries observe the inserted nodes.
  flushPendingRefs(root.refs);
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
      flushElementTemplateRoot(getCommitRoot<BackgroundElementTemplateRoot>(vnode), false);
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
