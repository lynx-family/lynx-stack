// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import './jsdom.js';
import { describe, expect, rstest, test } from '@rstest/core';
import type { Rpc } from '@lynx-js/web-worker-rpc';
import { createTimingSystem } from '../ts/client/background/background-apis/createTimingSystem.js';
import {
  dispatchLynxViewEventEndpoint,
  markTimingEndpoint,
  postTimingFlagsEndpoint,
} from '../ts/client/endpoints.js';
import { createElementAPI } from '../ts/client/mainthread/elementAPIs/createElementAPI.js';
import { WASMJSBinding } from '../ts/client/mainthread/elementAPIs/WASMJSBinding.js';
import {
  LYNX_TIMING_FLAG_ATTRIBUTE,
  lynxDisposedAttribute,
} from '../ts/constants.js';
import type { EventEmitter, TimingEntry } from '../ts/types/index.js';
import { createTestLynxViewInstance } from './createTestLynxViewInstance.js';

type RpcHandler = (...args: unknown[]) => unknown;

function createTimingTestHarness() {
  const mainThreadHandlers = new Map<string, RpcHandler>();
  const uiThreadHandlers = new Map<string, RpcHandler>();
  const dispatchLynxViewEvent = rstest.fn();
  const emit = rstest.fn();

  const mainThreadRpc = {
    registerHandler: rstest.fn(
      (endpoint: { name: string }, handler: RpcHandler) => {
        mainThreadHandlers.set(endpoint.name, handler);
      },
    ),
  } as unknown as Rpc;

  const uiThreadRpc = {
    createCall: rstest.fn((endpoint: { name: string }) => {
      if (endpoint.name === dispatchLynxViewEventEndpoint.name) {
        return dispatchLynxViewEvent;
      }
      return rstest.fn();
    }),
    registerHandler: rstest.fn(
      (endpoint: { name: string }, handler: RpcHandler) => {
        uiThreadHandlers.set(endpoint.name, handler);
      },
    ),
  } as unknown as Rpc;

  const globalEventEmitter = {
    emit,
    addListener: rstest.fn(),
    removeListener: rstest.fn(),
    removeAllListeners: rstest.fn(),
    toggle: rstest.fn(),
  } as unknown as EventEmitter;

  const timingSystem = createTimingSystem(mainThreadRpc, uiThreadRpc);
  timingSystem.registerGlobalEmitter(globalEventEmitter);

  const markTiming = (entries: TimingEntry[]) => {
    const handler = mainThreadHandlers.get(markTimingEndpoint.name);
    expect(handler).toBeDefined();
    handler!(entries);
  };

  const postTimingFlags = (
    timingFlags: string[],
    pipelineId?: string,
  ) => {
    const handler = mainThreadHandlers.get(postTimingFlagsEndpoint.name);
    expect(handler).toBeDefined();
    handler!(timingFlags, pipelineId);
  };

  return {
    timingSystem,
    markTiming,
    postTimingFlags,
    dispatchLynxViewEvent,
    emit,
  };
}

function createElementFlushHarness() {
  const harness = createTimingTestHarness();
  const lynxViewDom = document.createElement('div') as unknown as HTMLElement;
  const rootDom = lynxViewDom.attachShadow({ mode: 'open' });
  const lynxViewInstance = createTestLynxViewInstance(rootDom);
  const pendingTimingEntries: TimingEntry[] = [];

  lynxViewInstance.backgroundThread.markTiming = rstest.fn(
    (timingKey: string, pipelineId?: string, timeStamp?: number) => {
      pendingTimingEntries.push({
        timingKey,
        pipelineId,
        timeStamp: timeStamp ?? Date.now(),
      });
    },
  );
  lynxViewInstance.backgroundThread.flushTimingInfo = rstest.fn(() => {
    if (pendingTimingEntries.length > 0) {
      harness.markTiming(pendingTimingEntries.splice(0));
    }
  });
  lynxViewInstance.backgroundThread.postTimingFlags = rstest.fn(
    (timingFlags: string[], pipelineId?: string) => {
      harness.postTimingFlags(timingFlags, pipelineId);
    },
  );

  const mtsBinding = new WASMJSBinding(lynxViewInstance);
  const elementAPI = createElementAPI(
    rootDom,
    mtsBinding,
    true,
    true,
    true,
    false,
    false,
    false,
    false,
  );

  return {
    ...harness,
    rootDom,
    lynxViewInstance,
    mtsBinding,
    elementAPI,
  };
}

async function waitForIdleFlush() {
  await new Promise(resolve => setTimeout(resolve, 40));
}

describe('createElementAPI + createTimingSystem first paint', () => {
  test('skips postTimingFlags before page mounts and preserves queued flags until first real mount', async () => {
    const {
      elementAPI,
      lynxViewInstance,
      mtsBinding,
      dispatchLynxViewEvent,
      emit,
    } = createElementFlushHarness();

    try {
      lynxViewInstance.backgroundThread.markTiming(
        'create_lynx_start',
        undefined,
        100,
      );
      lynxViewInstance.backgroundThread.markTiming(
        'lepus_execute_end',
        undefined,
        120,
      );

      // A timing flag set before __CreatePage / mount must not be lost.
      const detachedView = elementAPI.__CreateView(0);
      elementAPI.__SetAttribute(
        detachedView,
        LYNX_TIMING_FLAG_ATTRIBUTE,
        '__lynx_timing_actual_fmp',
      );

      // Startup flush before async external bundle creates page.
      elementAPI.__FlushElementTree();
      await waitForIdleFlush();

      expect(
        lynxViewInstance.backgroundThread.postTimingFlags,
      ).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
      expect(dispatchLynxViewEvent).not.toHaveBeenCalled();

      // Async replay creates and mounts page, then flushes.
      const page = elementAPI.__CreatePage('0', 0);
      elementAPI.__AppendElement(page, detachedView);
      elementAPI.__FlushElementTree();
      await waitForIdleFlush();

      expect(
        lynxViewInstance.backgroundThread.flushTimingInfo,
      ).toHaveBeenCalledTimes(1);
      expect(
        lynxViewInstance.backgroundThread.postTimingFlags,
      ).toHaveBeenCalledTimes(1);
      expect(
        lynxViewInstance.backgroundThread.postTimingFlags,
      ).toHaveBeenCalledWith(['__lynx_timing_actual_fmp'], undefined);

      expect(emit).toHaveBeenCalledTimes(1);
      expect(emit).toHaveBeenCalledWith('lynx.performance.timing.onSetup', [
        expect.objectContaining({
          setup_timing: expect.objectContaining({
            create_lynx_start: 100,
            lepus_execute_end: 120,
            layout_start: expect.any(Number),
            layout_end: expect.any(Number),
          }),
          update_timings: {},
        }),
      ]);
      expect(dispatchLynxViewEvent).toHaveBeenCalledTimes(1);
      expect(dispatchLynxViewEvent).toHaveBeenCalledWith(
        'timing',
        expect.objectContaining({
          create_lynx_start: 100,
          lepus_execute_end: 120,
          layout_start: expect.any(Number),
          layout_end: expect.any(Number),
        }),
      );
    } finally {
      mtsBinding.dispose();
    }
  });

  test('does not post timing flags when page is marked disposed before mount', async () => {
    const {
      elementAPI,
      lynxViewInstance,
      mtsBinding,
      dispatchLynxViewEvent,
      emit,
    } = createElementFlushHarness();

    try {
      const page = elementAPI.__CreatePage('0', 0);
      page.setAttribute(lynxDisposedAttribute, '');
      elementAPI.__FlushElementTree();
      await waitForIdleFlush();

      expect(
        lynxViewInstance.backgroundThread.postTimingFlags,
      ).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
      expect(dispatchLynxViewEvent).not.toHaveBeenCalled();
    } finally {
      mtsBinding.dispose();
    }
  });

  test('merges pipeline layout timings into setupTiming when first mount carries a pipelineId', async () => {
    const {
      elementAPI,
      lynxViewInstance,
      mtsBinding,
      dispatchLynxViewEvent,
      emit,
    } = createElementFlushHarness();

    try {
      lynxViewInstance.backgroundThread.markTiming(
        'create_lynx_start',
        undefined,
        100,
      );
      elementAPI.__FlushElementTree();
      await waitForIdleFlush();

      expect(
        lynxViewInstance.backgroundThread.postTimingFlags,
      ).not.toHaveBeenCalled();

      elementAPI.__CreatePage('0', 0);
      elementAPI.__FlushElementTree(undefined, {
        pipelineOptions: {
          pipelineID: 'pipeline-first-mount',
          needTimestamps: true,
        },
      });
      await waitForIdleFlush();

      expect(
        lynxViewInstance.backgroundThread.postTimingFlags,
      ).toHaveBeenCalledTimes(1);
      expect(emit).toHaveBeenCalledTimes(1);
      expect(emit).toHaveBeenCalledWith('lynx.performance.timing.onSetup', [
        expect.objectContaining({
          setup_timing: expect.objectContaining({
            create_lynx_start: 100,
            dispatch_start: expect.any(Number),
            layout_start: expect.any(Number),
            layout_end: expect.any(Number),
            dispatch_end: expect.any(Number),
          }),
          update_timings: {},
        }),
      ]);
      expect(dispatchLynxViewEvent).toHaveBeenCalledTimes(1);
    } finally {
      mtsBinding.dispose();
    }
  });
});

describe('createTimingSystem', () => {
  test('emits onSetup and timing immediately for synchronous first paint', () => {
    const { markTiming, postTimingFlags, dispatchLynxViewEvent, emit } =
      createTimingTestHarness();

    markTiming([
      { timingKey: 'create_lynx_start', timeStamp: 100 },
      { timingKey: 'lepus_execute_start', timeStamp: 120 },
      { timingKey: 'layout_start', timeStamp: 150 },
      { timingKey: 'layout_end', timeStamp: 170 },
    ]);

    postTimingFlags(['__lynx_timing_actual_fmp'], undefined);

    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith('lynx.performance.timing.onSetup', [
      expect.objectContaining({
        setup_timing: {
          create_lynx_start: 100,
          lepus_execute_start: 120,
          layout_start: 150,
          layout_end: 170,
        },
        update_timings: {},
      }),
    ]);
    expect(dispatchLynxViewEvent).toHaveBeenCalledTimes(1);
    expect(dispatchLynxViewEvent).toHaveBeenCalledWith('timing', {
      create_lynx_start: 100,
      lepus_execute_start: 120,
      layout_start: 150,
      layout_end: 170,
    });
  });

  test('merges pipeline timing into setupTiming on first paint and cleans up pipeline maps', () => {
    const {
      timingSystem,
      markTiming,
      postTimingFlags,
      dispatchLynxViewEvent,
      emit,
    } = createTimingTestHarness();

    markTiming([
      { timingKey: 'create_lynx_start', timeStamp: 100 },
      { timingKey: 'decode_start', timeStamp: 115 },
      { timingKey: 'lepus_execute_start', timeStamp: 130 },
      {
        timingKey: 'dispatch_start',
        pipelineId: 'pipeline-fp',
        timeStamp: 200,
      },
      {
        timingKey: 'layout_start',
        pipelineId: 'pipeline-fp',
        timeStamp: 210,
      },
      {
        timingKey: 'layout_end',
        pipelineId: 'pipeline-fp',
        timeStamp: 230,
      },
      {
        timingKey: 'dispatch_end',
        pipelineId: 'pipeline-fp',
        timeStamp: 240,
      },
    ]);
    timingSystem.pipelineIdToTimingFlags.set('pipeline-fp', ['fp-flag']);

    postTimingFlags(['pipeline-flag'], 'pipeline-fp');

    const expectedSetupTiming = {
      create_lynx_start: 100,
      decode_start: 115,
      lepus_execute_start: 130,
      dispatch_start: 200,
      layout_start: 210,
      layout_end: 230,
      dispatch_end: 240,
    };

    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith('lynx.performance.timing.onSetup', [
      expect.objectContaining({
        setup_timing: expectedSetupTiming,
        update_timings: {},
      }),
    ]);
    expect(dispatchLynxViewEvent).toHaveBeenCalledTimes(1);
    expect(dispatchLynxViewEvent).toHaveBeenCalledWith(
      'timing',
      expectedSetupTiming,
    );
    expect(timingSystem.pipelineIdToTimingFlags.has('pipeline-fp')).toBe(false);

    // Reusing the same pipelineId later must not read stale timing data.
    postTimingFlags([], 'pipeline-fp');
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit).toHaveBeenNthCalledWith(
      2,
      'lynx.performance.timing.onUpdate',
      [
        expect.objectContaining({
          setup_timing: {},
          update_timings: {},
        }),
      ],
    );
    expect(dispatchLynxViewEvent).toHaveBeenNthCalledWith(2, 'timing', {});
  });

  test('emits onSetup only once per mount and routes all subsequent flushes to onUpdate', () => {
    const {
      timingSystem,
      markTiming,
      postTimingFlags,
      dispatchLynxViewEvent,
      emit,
    } = createTimingTestHarness();

    markTiming([
      { timingKey: 'create_lynx_start', timeStamp: 100 },
      { timingKey: 'layout_start', timeStamp: 150 },
      { timingKey: 'layout_end', timeStamp: 180 },
    ]);
    postTimingFlags(['common-flag'], undefined);

    // Subsequent flush without pipelineId -> onUpdate with empty timings
    postTimingFlags(['extra-common'], undefined);

    // Subsequent flush with pipelineId -> onUpdate with pipeline timings
    markTiming([
      {
        timingKey: 'update_triggered_by_bts',
        pipelineId: 'pipeline-2',
        timeStamp: 300,
      },
      {
        timingKey: 'paint_end',
        pipelineId: 'pipeline-2',
        timeStamp: 320,
      },
    ]);
    timingSystem.pipelineIdToTimingFlags.set('pipeline-2', ['p2-flag']);
    postTimingFlags(['update-flag'], 'pipeline-2');

    expect(emit).toHaveBeenCalledTimes(3);
    expect(emit).toHaveBeenNthCalledWith(
      1,
      'lynx.performance.timing.onSetup',
      expect.any(Array),
    );
    expect(emit).toHaveBeenNthCalledWith(
      2,
      'lynx.performance.timing.onUpdate',
      [
        expect.objectContaining({
          setup_timing: {},
          update_timings: {
            'extra-common': {},
          },
        }),
      ],
    );
    expect(emit).toHaveBeenNthCalledWith(
      3,
      'lynx.performance.timing.onUpdate',
      [
        expect.objectContaining({
          setup_timing: {},
          update_timings: {
            'update-flag': {
              update_triggered_by_bts: 300,
              paint_end: 320,
            },
            'common-flag': {
              update_triggered_by_bts: 300,
              paint_end: 320,
            },
            'extra-common': {
              update_triggered_by_bts: 300,
              paint_end: 320,
            },
            'p2-flag': {
              update_triggered_by_bts: 300,
              paint_end: 320,
            },
          },
        }),
      ],
    );
    expect(dispatchLynxViewEvent).toHaveBeenNthCalledWith(2, 'timing', {});
    expect(dispatchLynxViewEvent).toHaveBeenNthCalledWith(3, 'timing', {
      update_triggered_by_bts: 300,
      paint_end: 320,
    });
  });
});
