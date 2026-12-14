// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { options } from 'preact';
import type { Component, ContainerNode } from 'preact';

import type { BTSPageRuntime, PipelineOptions } from '@lynx-js/lynx-runtime';
import { bindPage } from '@lynx-js/lynx-runtime/bts';
import { markTiming as markMtsTiming } from '@lynx-js/lynx-runtime/mts';

import { installMountTiming } from './mount-timing.js';
import { PARENT_DOM, RENDER_COMPONENT, ROOT } from '../shared/render-constants.js';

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

// Only a page document creates this state. Main-thread consumers receive
// the pipeline from the individual update instead of reading background state.
export function createPageTiming(): PageTiming {
  let timingFlag: string | undefined;
  let shouldMarkDiffVdomStart = false;
  let shouldMarkDiffVdomEnd = false;

  let pipeline: PipelineOptions | undefined;
  let pipelinePage: BTSPageRuntime | undefined;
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
      pipelinePage = page;
      pipeline = page.createPipeline({
        needTimestamps,
        pipelineOrigin,
        dsl: 'reactLynx',
        stage,
        timingFlag,
      });
    }
  }

  function setPipeline(value: PipelineOptions | undefined): void {
    pipeline = value;
    if (value === undefined) {
      pipelinePage = undefined;
    }
  }

  function resetTimingState(): void {
    timingFlag = undefined;
    shouldMarkDiffVdomStart = false;
    shouldMarkDiffVdomEnd = false;
    pipeline = undefined;
    pipelinePage = undefined;
  }

  function markTiming(timestampKey: PerformanceTimingKey, force?: boolean): void {
    if (pipeline?.pipelineID !== undefined && (force || pipeline.needTimestamps)) {
      (/* v8 ignore next */ pipelinePage ?? bindPage()).markTiming(pipeline, timestampKey);
    }
  }

  return {
    get pipeline() {
      return pipeline;
    },
    beginPipeline,
    markTiming,
    markTimingLegacy,
    setPipeline,
    resetTimingState,
    markDiffVdomEnd() {
      markTimingLegacy('updateDiffVdomEnd');
      markTiming('diffVdomEnd');
    },
    enableTimestamps() {
      if (!pipeline) return false;
      pipeline.needTimestamps = true;
      return true;
    },
  };
}

export interface PageTiming {
  readonly pipeline: PipelineOptions | undefined;
  beginPipeline(needTimestamps: boolean, origin: PipelineOrigin, timingFlag?: string): void;
  markTiming(key: PerformanceTimingKey, force?: boolean): void;
  markTimingLegacy(key: PerformanceTimingKey, flag?: string): void;
  setPipeline(value: PipelineOptions | undefined): void;
  resetTimingState(): void;
  markDiffVdomEnd(): void;
  enableTimestamps(): boolean;
}

export function markMainThreadTiming(pipeline: PipelineOptions | undefined, key: PerformanceTimingKey): void {
  if (pipeline?.pipelineID !== undefined && pipeline.needTimestamps) markMtsTiming(pipeline, key);
}

interface TimingAPIOptions {
  timing: PageTiming;
  shouldStartUpdatePipeline: (ownerDocument?: unknown) => boolean;
}

let activeTimingAPIOptions: TimingAPIOptions | undefined;

function initTimingAPI(timingAPIOptions: TimingAPIOptions): void {
  timingAPIOptions.timing.resetTimingState();
  const installed = activeTimingAPIOptions !== undefined;
  activeTimingAPIOptions = timingAPIOptions;
  if (installed) return;

  const helper = (ownerDocument?: unknown) => {
    const { timing, shouldStartUpdatePipeline } = activeTimingAPIOptions!;
    if (__JS__ && shouldStartUpdatePipeline(ownerDocument)) {
      if (!timing.pipeline) {
        timing.beginPipeline(false, PipelineOrigins.updateTriggeredByBts);
        timing.markTiming('diffVdomStart', true);
      }
      timing.markTimingLegacy('updateDiffVdomStart');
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

  // Page-only applications never need the class mount hook.
  let mountHookInstalled = false;
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const oldRoot = options[ROOT];
  options[ROOT] = (vnode, parentDom) => {
    const document = (parentDom as (ContainerNode & { ownerDocument?: unknown }) | null | undefined)?.ownerDocument;
    if (!mountHookInstalled && document && !(document as { timing?: PageTiming }).timing) {
      installMountTiming(owner => Boolean((owner as { timing?: PageTiming }).timing));
      mountHookInstalled = true;
    }
    helper(document);
    /* v8 ignore start */
    oldRoot?.(vnode, parentDom);
    /* v8 ignore stop */
  };
}

export { PerformanceTimingFlags, PipelineOrigins, PerfSpecificKey, initTimingAPI };
export type { PerformanceTimingKey, PipelineOrigin };
