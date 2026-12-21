// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { PerformanceObserver, PipelineEntry } from '@lynx-js/types';

import type { IslandEntry } from './entry.js';

/**
 * Performance metrics emitted once per mount to `Island`'s `onMetrics` callback
 * on the background thread.
 * Reuses Lynx's native `PipelineEntry` (via `__lynx_timing_flag` and `lynx.performance.createObserver`)
 * for main-thread render, layout, and paint timings, paired with background bundle load duration.
 * @public
 */
export interface IslandMetrics {
  /** Entry configuration for this mount. */
  readonly entry: IslandEntry;
  /** Whether the bundle was already available in cache or inline. */
  readonly cacheHit: boolean;
  /** Background bundle fetch and initialization duration (ms), when loading settled. */
  readonly loadDuration?: number | undefined;
  /** Native Lynx pipeline timing entry (`mtsRender`, `resolve`, `layout`, `paintEnd`, `hostPlatformTiming`) when painted and `lynx.performance.createObserver` is available. */
  readonly pipeline?: PipelineEntry | undefined;
  /** Error message when loading or mounting failed. */
  readonly error?: string | undefined;
}

type PipelineListener = (entry: PipelineEntry) => void;
type SubscribePipeline = (
  timingFlag: string,
  listener: PipelineListener,
) => () => void;

interface LynxPerformanceHost {
  createObserver?: (
    callback: (entry: { entryType?: string; identifier?: unknown }) => void,
  ) => PerformanceObserver;
}

let pipelineRouters: WeakMap<object, SubscribePipeline> | undefined;

function createPipelineRouter(
  perf: LynxPerformanceHost,
): SubscribePipeline | undefined {
  if (typeof perf.createObserver !== 'function') return undefined;
  const listenersByFlag = new Map<string, Set<PipelineListener>>();
  let observer: PerformanceObserver;
  try {
    observer = perf.createObserver(entry => {
      if (entry?.entryType !== 'pipeline') return;
      const flag = entry.identifier;
      if (typeof flag !== 'string') return;
      const listeners = listenersByFlag.get(flag);
      if (!listeners) return;
      for (const listener of [...listeners]) {
        if (listeners.has(listener)) {
          listener(entry as unknown as PipelineEntry);
        }
      }
    });
    observer.observe(['pipeline']);
  } catch {
    return undefined;
  }
  let detachPending = false;
  return (timingFlag, listener) => {
    let listeners = listenersByFlag.get(timingFlag);
    if (!listeners) {
      listeners = new Set();
      listenersByFlag.set(timingFlag, listeners);
    }
    listeners.add(listener);
    return () => {
      if (!listeners.delete(listener) || listeners.size > 0) return;
      listenersByFlag.delete(timingFlag);
      if (listenersByFlag.size > 0 || detachPending) return;
      detachPending = true;
      void Promise.resolve().then(() => {
        detachPending = false;
        if (listenersByFlag.size > 0) return;
        try {
          observer.disconnect();
        } catch {
          // Ignore host teardown errors when disconnecting the shared observer.
        }
        pipelineRouters?.delete(perf);
      });
    };
  };
}

export function registerIslandPipelineObserver(
  timingFlag: string,
  listener: PipelineListener,
): (() => void) | undefined {
  'background only';
  if (!timingFlag || typeof lynx === 'undefined') return undefined;
  const perf = (lynx as typeof lynx & {
    performance?: LynxPerformanceHost;
  }).performance;
  if (!perf || typeof perf.createObserver !== 'function') {
    return undefined;
  }
  pipelineRouters ??= new WeakMap();
  let subscribe = pipelineRouters.get(perf);
  if (!subscribe) {
    subscribe = createPipelineRouter(perf);
    if (!subscribe) return undefined;
    pipelineRouters.set(perf, subscribe);
  }
  return subscribe(timingFlag, listener);
}
