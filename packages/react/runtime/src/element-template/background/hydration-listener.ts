// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { bindPage } from '@lynx-js/lynx-runtime/bts';
import type { Unsubscribe } from '@lynx-js/lynx-runtime/bts';

import { dropDelayedRunOnMainThreadReturnIds, packElementTemplateCommitUpdateEvent } from './commit-event.js';
import { resetElementTemplateCommitState, scheduleElementTemplateRemovedSubtreeCleanup } from './commit-hook.js';
import type { BackgroundPageRootInstance } from './instance.js';
import { resetElementTemplateMainThreadFunctionRuntime } from './main-thread-function.js';
import { hydratePageRootIntoContext } from './page-root-hydrate.js';
import { dispatchWorklets } from '../../core/background-function/run-on-background.js';
import { globalCommitContext, resetGlobalCommitContext } from '../../core/commit-context.js';
import { takeMainThreadRefInitValuePatch } from '../../core/main-thread-ref-init-value.js';
import { PerformanceTimingFlags, PipelineOrigins } from '../../core/performance.js';
import { getReloadVersion } from '../../core/reload-version.js';
import {
  delayedRunOnMainThreadData,
  takeDelayedRunOnMainThreadData,
} from '../../core/thread-function-call/main-thread.js';
import { CHILDREN } from '../../shared/render-constants.js';
import { printElementTemplateTreeToString } from '../debug/alog.js';
import { profileEnd, profileStart } from '../debug/profile.js';
import { sendMTRefInitValueToMainThread } from '../main-thread-ref-init-value.js';
import { clearPendingEvents, flushPendingEvents } from '../prop-adapters/event.js';
import { clearDelayedRefUiOps, clearPendingRefs, flushDelayedRefUiOps } from '../prop-adapters/ref.js';
import { ElementTemplateLifecycleConstant } from '../protocol/lifecycle-constant.js';
import type { ElementTemplateHydrateCommitContext } from '../protocol/types.js';
import type { ElementTemplateUpdateEvent } from '../protocol/update-event.js';
import { __root } from '../runtime/page/root-instance.js';

let unsubscribe: Unsubscribe | undefined;
let unsubscribeGlobalEvent: Unsubscribe | undefined;
let delayedGlobalEvents: [string, unknown][] | undefined;
let globalEventResetGeneration = 0;

function dispatchGlobalEventFromLepus([eventName, params]: [string, unknown]): void {
  try {
    lynx.getJSModule('GlobalEventEmitter').trigger(eventName, params as Record<string, any>);
  } catch (error) {
    lynx.reportError(error as Error);
  }
}

function onGlobalEventFromLepus(payload: [string, unknown]): void {
  if (!(CHILDREN in __root)) {
    (delayedGlobalEvents ??= []).push(payload);
    return;
  }
  dispatchGlobalEventFromLepus(payload);
}

export function flushDelayedElementTemplateGlobalEvents(): void {
  if (!delayedGlobalEvents) {
    return;
  }
  const events = delayedGlobalEvents;
  delayedGlobalEvents = undefined;
  const generation = globalEventResetGeneration;
  for (let index = 0; index < events.length; index += 1) {
    if (generation !== globalEventResetGeneration) {
      return;
    }
    dispatchGlobalEventFromLepus(events[index]!);
  }
}

export function installElementTemplateHydrationListener(): void {
  resetElementTemplateHydrationListener();
  resetElementTemplateCommitState();

  const page = bindPage();
  unsubscribe = page.onMessage(ElementTemplateLifecycleConstant.hydrate, onHydrate);
  unsubscribeGlobalEvent = page.onMessage<[string, unknown]>(
    ElementTemplateLifecycleConstant.globalEventFromLepus,
    onGlobalEventFromLepus,
  );
}

function onHydrate({ page, reloadVersion }: ElementTemplateHydrateCommitContext): void {
  if (reloadVersion < getReloadVersion()) {
    return;
  }

  const root = __root as BackgroundPageRootInstance;

  if (__PROFILE__) {
    profileStart('ReactLynx::hydrate');
  }
  const pageTiming = root.ownerDocument.timing!;
  pageTiming.beginPipeline(true, PipelineOrigins.reactLynxHydrate, PerformanceTimingFlags.reactLynxHydrate);
  try {
    pageTiming.markTiming('hydrateParseSnapshotStart');
    pageTiming.markTiming('hydrateParseSnapshotEnd');
    pageTiming.markTiming('diffVdomStart');

    root.ownerDocument.takePatch();
    root.ownerDocument.removals.clear();
    resetGlobalCommitContext();
    if (typeof __ALOG__ !== 'undefined' && __ALOG__) {
      console.alog?.(
        '[ReactLynxDebug] ElementTemplate MTS -> BTS hydrate:\n'
          + JSON.stringify({ data: page }, null, 2),
      );
      console.alog?.(
        '[ReactLynxDebug] BackgroundElementTemplate tree before hydration:\n'
          + printElementTemplateTreeToString(root),
      );
    }

    const didHydrateMatchedInstances = hydratePageRootIntoContext(page, root);
    if (typeof __ALOG__ !== 'undefined' && __ALOG__) {
      console.alog?.(
        '[ReactLynxDebug] BackgroundElementTemplate tree after hydration:\n'
          + printElementTemplateTreeToString(root),
      );
    }

    if (__PROFILE__) {
      profileEnd();
    }
    pageTiming.markTiming('diffVdomEnd');

    if (didHydrateMatchedInstances) {
      root.ownerDocument.hydrated = true;
    } else {
      // Hydrate is not transactional; a later failure can happen after earlier
      // nodes were rebound. Treat the pass as failed for externally observable
      // work, so delayed refs/events are not released from an incomplete tree.
      clearPendingEvents();
      clearPendingRefs();
      clearDelayedRefUiOps();
      resetElementTemplateMainThreadFunctionRuntime();
      takeMainThreadRefInitValuePatch();
      root.ownerDocument.takePatch();
      root.ownerDocument.removals.clear();
      resetGlobalCommitContext();
    }

    if (didHydrateMatchedInstances) {
      const hasDelayedRunOnMainThread = delayedRunOnMainThreadData.length > 0;
      const delayedRunOnMainThreadPayload = hasDelayedRunOnMainThread
        ? takeDelayedRunOnMainThreadData()
        : undefined;
      const pipelineOptions = pageTiming.pipeline;
      if (pipelineOptions) {
        globalCommitContext.flushOptions.pipelineOptions = pipelineOptions;
      }
      const removedSubtreesAwaitingTeardown = root.ownerDocument.patch.length > 0
        ? root.ownerDocument.takeRemovals()
        : [];
      if (__PROFILE__) {
        profileStart('ReactLynx::commitChanges');
      }
      pageTiming.markTiming('packChangesStart');
      try {
        dispatchWorklets(() => {
          let event: ElementTemplateUpdateEvent;
          try {
            sendMTRefInitValueToMainThread();
            event = packElementTemplateCommitUpdateEvent(
              root.ownerDocument.patch,
              delayedRunOnMainThreadPayload,
              true,
            );
          } finally {
            pageTiming.markTiming('packChangesEnd');
            pageTiming.clearPipeline();
            if (__PROFILE__) {
              profileEnd();
            }
            root.ownerDocument.takePatch();
            root.ownerDocument.removals.clear();
            resetGlobalCommitContext();
            scheduleElementTemplateRemovedSubtreeCleanup(removedSubtreesAwaitingTeardown);
          }
          bindPage().sendMessage(event.type, event.data);
        });
      } catch (error) {
        dropDelayedRunOnMainThreadReturnIds(delayedRunOnMainThreadPayload);
        // Do not expose refs or replay delayed selector ops if the hydrate
        // patch did not reach MTS. Selectors may still point at stale ids.
        clearPendingEvents();
        clearPendingRefs();
        clearDelayedRefUiOps();
        lynx.reportError(error as Error);
        return;
      }
      flushPendingEvents();
      // Ordinary refs attach on Preact commit boundaries; hydration only releases
      // delayed selector ops after ids have been rebound to stable native handles.
      flushDelayedRefUiOps();
    }
  } finally {
    pageTiming.clearPipeline();
  }
}

export function resetElementTemplateHydrationListener(): void {
  globalEventResetGeneration += 1;
  unsubscribe?.();
  unsubscribe = undefined;
  unsubscribeGlobalEvent?.();
  unsubscribeGlobalEvent = undefined;
  delayedGlobalEvents = undefined;
}
