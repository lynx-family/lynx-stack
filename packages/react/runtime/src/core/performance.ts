// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { options } from 'preact';
import type { Component, ContainerNode } from 'preact';

import type { BTSPageRuntime, PipelineOptions } from '@lynx-js/lynx-runtime';
import { bindPage } from '@lynx-js/lynx-runtime/bts';
import { markTiming as markMtsTiming } from '@lynx-js/lynx-runtime/mts';

import { CATCH_ERROR, COMMIT, PARENT_DOM, RENDER_COMPONENT, ROOT } from '../shared/render-constants.js';

const PerformanceTimingKeys = [
  'updateSetStateTrigger',
  'updateDiffVdomStart',
  'updateDiffVdomEnd',
  // updateSetStateTrigger, updateDiffVdomStart and updateDiffVdomEnd is deprecated
  'diffVdomStart',
  'diffVdomEnd',
  'packChangesStart',
  'packChangesEnd',
  'parseChangesStart',
  'parseChangesEnd',
  'patchChangesStart',
  'patchChangesEnd',
  'hydrateParseSnapshotStart',
  'hydrateParseSnapshotEnd',
  'mtsRenderStart',
  'mtsRenderEnd',
] as const;

const PerformanceTimingFlags = {
  reactLynxHydrate: 'react_lynx_hydrate',
} as const;

const PipelineOrigins = {
  reactLynxHydrate: 'reactLynxHydrate',
  updateTriggeredByBts: 'updateTriggeredByBts',
} as const;

type PerformanceTimingKey = typeof PerformanceTimingKeys[number];
type PipelineOrigin = typeof PipelineOrigins[keyof typeof PipelineOrigins];

/**
 * @deprecated used by old timing api(setState timing flag)
 */
const PerfSpecificKey = '__lynx_timing_flag';

let timingFlag: string | undefined;
let shouldMarkDiffVdomStart = false;
let shouldMarkDiffVdomEnd = false;

let globalPipelineOptions: PipelineOptions | undefined;
let globalPipelinePage: BTSPageRuntime | undefined;
let activeTimingAPIOptions: TimingAPIOptions | undefined;
let didInstallTimingAPIHooks = false;
// Constructors and componentWillMount can call setState before Preact sets
// _parentDom. Retain only the timing decision across nested render() calls.
const renderTiming: boolean[] = [];

interface TimingAPIOptions {
  shouldStartUpdatePipeline: (ownerDocument?: unknown) => boolean;
  shouldTrackLegacyTiming: (ownerDocument?: unknown) => boolean;
  beginPipeline?: typeof beginPipeline;
}

/**
 * @deprecated used by old timing api(setState timing flag)
 */
function markTimingLegacy(key: PerformanceTimingKey, timingFlag_?: string): void {
  switch (key) {
    case 'updateSetStateTrigger': {
      shouldMarkDiffVdomStart = true;
      shouldMarkDiffVdomEnd = true;
      timingFlag = timingFlag_;
      break;
    }
    case 'updateDiffVdomStart': {
      if (!shouldMarkDiffVdomStart) {
        return;
      }
      shouldMarkDiffVdomStart = false;
      break;
    }
    case 'updateDiffVdomEnd': {
      if (!shouldMarkDiffVdomEnd) {
        return;
      }
      shouldMarkDiffVdomEnd = false;
      break;
    }
  }
  lynx.getNativeApp().markTiming?.(timingFlag!, key);
}

function beginPipeline(
  needTimestamps: boolean,
  pipelineOrigin: PipelineOrigin,
  timingFlag?: string,
): void {
  /* v8 ignore next */
  if (__JS__) {
    let stage: string | undefined;
    switch (pipelineOrigin) {
      case PipelineOrigins.reactLynxHydrate:
        stage = 'hydrate';
        break;
      case PipelineOrigins.updateTriggeredByBts:
        stage = 'update';
        break;
    }
    const page = bindPage();
    globalPipelinePage = page;
    globalPipelineOptions = page.createPipeline({
      needTimestamps,
      pipelineOrigin,
      dsl: 'reactLynx',
      stage,
      timingFlag,
    });
  }
}

function setPipeline(pipeline: PipelineOptions | undefined): void {
  globalPipelineOptions = pipeline;
  if (pipeline === undefined) {
    globalPipelinePage = undefined;
  }
}

function shouldTrackLegacyTiming(ownerDocument?: unknown): boolean {
  if (ownerDocument === undefined && renderTiming.length) {
    return renderTiming[renderTiming.length - 1]!;
  }
  return activeTimingAPIOptions?.shouldTrackLegacyTiming(ownerDocument) ?? true;
}

function resetTimingState(): void {
  renderTiming.length = 0;
  timingFlag = undefined;
  shouldMarkDiffVdomStart = false;
  shouldMarkDiffVdomEnd = false;
  globalPipelineOptions = undefined;
  globalPipelinePage = undefined;
}

function markTiming(timestampKey: PerformanceTimingKey, force?: boolean): void {
  if (globalPipelineOptions?.pipelineID !== undefined && (force || globalPipelineOptions.needTimestamps)) {
    if (__LEPUS__) {
      markMtsTiming(globalPipelineOptions, timestampKey);
    } else {
      (/* v8 ignore next */ globalPipelinePage ?? bindPage()).markTiming(globalPipelineOptions, timestampKey);
    }
  }
}

function initTimingAPI(timingAPIOptions: TimingAPIOptions): void {
  activeTimingAPIOptions = timingAPIOptions;
  resetTimingState();

  if (didInstallTimingAPIHooks) {
    return;
  }
  didInstallTimingAPIHooks = true;

  const helper = (ownerDocument?: unknown) => {
    const timingAPIOptions = activeTimingAPIOptions;
    /* v8 ignore start */
    if (!timingAPIOptions) {
      return;
    }
    /* v8 ignore stop */

    const startPipeline = timingAPIOptions.beginPipeline ?? beginPipeline;
    renderTiming.push(timingAPIOptions.shouldTrackLegacyTiming(ownerDocument));
    if (__JS__ && timingAPIOptions.shouldStartUpdatePipeline(ownerDocument)) {
      if (!globalPipelineOptions) {
        startPipeline(false, PipelineOrigins.updateTriggeredByBts);
        markTiming('diffVdomStart', true);
      }
      if (shouldMarkDiffVdomStart) {
        markTimingLegacy('updateDiffVdomStart');
      }
    }
  };

  // eslint-disable-next-line @typescript-eslint/unbound-method
  const oldCommit = options[COMMIT];
  options[COMMIT] = (vnode, queue) => {
    renderTiming.pop();
    oldCommit?.(vnode, queue);
  };

  // An uncaught render error skips COMMIT. A handled boundary still commits.
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const oldCatchError = options[CATCH_ERROR];
  options[CATCH_ERROR] = (error, vnode, oldVNode, info) => {
    try {
      oldCatchError(error, vnode, oldVNode, info);
    } catch (unhandled) {
      renderTiming.length = 0;
      throw unhandled;
    }
  };

  // eslint-disable-next-line @typescript-eslint/unbound-method
  const oldRenderComponent = options[RENDER_COMPONENT];
  options[RENDER_COMPONENT] = (vnode, component: Component | null | undefined) => {
    helper(
      (component?.[PARENT_DOM] as (ContainerNode & { ownerDocument?: unknown }) | null | undefined)?.ownerDocument,
    );
    /* v8 ignore start */
    oldRenderComponent?.(vnode, component);
    /* v8 ignore stop */
  };

  // eslint-disable-next-line @typescript-eslint/unbound-method
  const oldRoot = options[ROOT];
  options[ROOT] = (vnode, parentDom) => {
    helper((parentDom as (ContainerNode & { ownerDocument?: unknown }) | null | undefined)?.ownerDocument);
    /* v8 ignore start */
    oldRoot?.(vnode, parentDom);
    /* v8 ignore stop */
  };
}

export {
  PerformanceTimingFlags,
  PipelineOrigins,
  PerfSpecificKey,
  markTimingLegacy,
  initTimingAPI,
  beginPipeline,
  markTiming,
  setPipeline,
  shouldTrackLegacyTiming,
  resetTimingState,
  globalPipelineOptions,
};
export type { PerformanceTimingKey, PipelineOrigin };
