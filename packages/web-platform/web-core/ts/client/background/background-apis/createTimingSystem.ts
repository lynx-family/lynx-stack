// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  dispatchLynxViewEventEndpoint,
  markTimingEndpoint,
  postTimingFlagsEndpoint,
} from '../../endpoints.js';
import { DECODE_FAILED_TIMING_KEY } from '../../../constants.js';
import type {
  EventEmitter,
  TimingEntry,
  TimingInfo,
} from '../../../types/index.js';
import type { Rpc } from '@lynx-js/web-worker-rpc';

export type TimingSystem = {
  registerGlobalEmitter: (globalEventEmitter: EventEmitter) => void;
  markTimingInternal: (timingKey: string, pipelineId?: string) => void;
  pipelineIdToTimingFlags: Map<string, string[]>;
};

const ListenerKeys = {
  onSetup: 'lynx.performance.timing.onSetup',
  onUpdate: 'lynx.performance.timing.onUpdate',
} as const;

export function createTimingSystem(
  mainThreadRpc: Rpc,
  uiThreadRpc: Rpc,
): TimingSystem {
  let isFp = true;
  let decodeFailed = false;
  const setupTiming: Record<string, number> = {};
  const pipelineIdToTiming: Map<string, Record<string, number>> = new Map();
  const pipelineIdToTimingFlags: Map<string, string[]> = new Map();
  const dispatchLynxViewEvent = uiThreadRpc.createCall(
    dispatchLynxViewEventEndpoint,
  );
  const pendingReports: Array<{
    timing: Record<string, number>;
    awaitDecode: boolean;
    emit: () => void;
  }> = [];
  let flushingReports = false;
  const flushReports = () => {
    if (flushingReports) return;
    const setupReport = pendingReports[0];
    if (setupReport?.awaitDecode) {
      if (setupTiming['decode_end'] !== undefined) {
        setupReport.timing['decode_end'] = setupTiming['decode_end'];
      } else if (!decodeFailed) {
        return;
      }
    }
    flushingReports = true;
    let didThrow = false;
    let firstError: unknown;
    try {
      while (pendingReports.length > 0) {
        for (const report of pendingReports.splice(0)) {
          try {
            report.emit();
          } catch (error) {
            if (!didThrow) {
              didThrow = true;
              firstError = error;
            }
          }
        }
      }
    } finally {
      flushingReports = false;
    }
    if (didThrow) throw firstError;
  };
  let commonTimingFlags: string[] = [];
  function markTimingInternal(
    markTimingRecords: Array<
      Omit<TimingEntry, 'timeStamp'> & { timeStamp?: number }
    >,
  ) {
    for (let { timingKey, pipelineId, timeStamp } of markTimingRecords) {
      if (timingKey === DECODE_FAILED_TIMING_KEY) {
        decodeFailed = true;
        continue;
      }
      if (!timeStamp) timeStamp = performance.now() + performance.timeOrigin;
      if (!pipelineId) {
        setupTiming[timingKey] = timeStamp;
        continue;
      }
      if (!pipelineIdToTiming.has(pipelineId)) {
        pipelineIdToTiming.set(pipelineId, {});
      }
      const timingInfo = pipelineIdToTiming.get(pipelineId)!;
      timingInfo[timingKey] = timeStamp;
    }
    flushReports();
  }
  const registerGlobalEmitter = (globalEventEmitter: EventEmitter) => {
    mainThreadRpc.registerHandler(
      postTimingFlagsEndpoint,
      (
        timingFlags: string[],
        pipelineId: string | undefined,
      ) => {
        if (!pipelineId) {
          commonTimingFlags = commonTimingFlags.concat(timingFlags);
        } else timingFlags = timingFlags.concat(commonTimingFlags);
        if (isFp) {
          const pipelineTiming = pipelineId
            ? pipelineIdToTiming.get(pipelineId)
            : undefined;
          if (pipelineTiming) {
            Object.assign(setupTiming, pipelineTiming);
          }
          // Streaming can paint before EOF. Snapshot the first paint now, but
          // publish it only once decode_end arrives so both public consumers
          // receive a complete setup report with the original paint times.
          const timing = { ...setupTiming };
          const timingInfo: TimingInfo = {
            extra_timing: {},
            setup_timing: timing,
            update_timings: {},
            metrics: {},
            has_reload: false,
            thread_strategy: 0,
            url: '',
          };
          pendingReports.push({
            timing,
            awaitDecode: timing['decode_start'] !== undefined
              && timing['decode_end'] === undefined,
            emit: () => {
              globalEventEmitter.emit(ListenerKeys.onSetup, [timingInfo]);
              dispatchLynxViewEvent('timing', timing);
            },
          });
        } else {
          const timings =
            (pipelineId ? pipelineIdToTiming.get(pipelineId) : undefined) ?? {};
          const flags = [
            ...timingFlags,
            ...(pipelineIdToTimingFlags.get(pipelineId!) ?? []),
          ];
          const timingInfo: TimingInfo = {
            extra_timing: {},
            setup_timing: {},
            update_timings: Object.fromEntries(
              [...flags].map(flag => [flag, timings]),
            ),
            metrics: {},
            has_reload: false,
            thread_strategy: 0,
            url: '',
          };
          pendingReports.push({
            timing: timings,
            awaitDecode: false,
            emit: () => {
              globalEventEmitter.emit(ListenerKeys.onUpdate, [timingInfo]);
              dispatchLynxViewEvent('timing', timings);
            },
          });
        }
        if (pipelineId) {
          pipelineIdToTimingFlags.delete(pipelineId);
          pipelineIdToTiming.delete(pipelineId);
        }
        if (isFp) {
          isFp = false;
        }
        flushReports();
      },
    );
  };
  mainThreadRpc.registerHandler(
    markTimingEndpoint,
    markTimingInternal,
  );
  uiThreadRpc.registerHandler(
    markTimingEndpoint,
    markTimingInternal,
  );
  return {
    markTimingInternal: (
      timingKey: string,
      pipelineId?: string,
      timeStamp?: number,
    ) => markTimingInternal([{ timingKey, pipelineId, timeStamp }]),
    registerGlobalEmitter,
    pipelineIdToTimingFlags,
  };
}
