import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkletEvents, type RunWorkletCtxData } from '../../src/worklet-runtime/bindings/events.js';
import {
  createRunOnMainThread,
  delayedRunOnMainThreadData,
  enqueueDelayedRunOnMainThreadData,
  takeDelayedRunOnMainThreadData,
} from '../../src/core/thread-function-call/main-thread.js';
import {
  dropFunctionCallReturnIds,
  onFunctionCall,
  resetFunctionCallReturnListener,
} from '../../src/core/thread-function-call/return-value.js';
import {
  dispatchWorklets,
  resetBackgroundFunctionRuntime,
  runBackgroundFunction,
  serializeWorklets,
} from '../../src/core/background-function/run-on-background.js';
import { createBackgroundFunctionHandle } from '../../src/core/background-function/handle.js';
import { clearMtsConfigCacheForTesting } from '../../src/core/mts-capability.js';

function createLynxMock() {
  const coreContext = {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  };
  const jsContext = {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  };

  const app = {};
  vi.stubGlobal('tt', app);
  vi.stubGlobal('lynx', {
    getApp: () => app,
    getCoreContext: vi.fn(() => coreContext),
    getJSContext: vi.fn(() => jsContext),
  });

  return { coreContext, jsContext };
}

describe('thread-function-call main-thread primitives', () => {
  beforeEach(() => {
    vi.stubGlobal('__JS__', true);
    vi.stubGlobal('__LEPUS__', false);
    vi.stubGlobal('SystemInfo', { lynxSdkVersion: '999.999' });
    clearMtsConfigCacheForTesting();
  });

  afterEach(() => {
    takeDelayedRunOnMainThreadData();
    resetFunctionCallReturnListener();
    resetBackgroundFunctionRuntime();
    clearMtsConfigCacheForTesting();
    vi.unstubAllGlobals();
  });

  it('keeps delayed main-thread data in a live shared queue', () => {
    const pending = delayedRunOnMainThreadData;
    const data = {
      worklet: { _wkltId: 'main-thread-function' },
      params: ['hello'],
      resolveId: 1,
    } satisfies RunWorkletCtxData;

    enqueueDelayedRunOnMainThreadData(data);

    expect(delayedRunOnMainThreadData).toHaveLength(1);
    expect(delayedRunOnMainThreadData).toBe(pending);
    expect(takeDelayedRunOnMainThreadData()).toEqual([data]);
    expect(delayedRunOnMainThreadData).toHaveLength(0);
    expect(delayedRunOnMainThreadData).not.toBe(pending);

    enqueueDelayedRunOnMainThreadData(data);
    expect(takeDelayedRunOnMainThreadData()).toEqual([data]);
    expect(takeDelayedRunOnMainThreadData()).toEqual([]);
  });

  it('drops the pending return when a direct send fails before callback support is available', async () => {
    const { coreContext } = createLynxMock();
    SystemInfo.lynxSdkVersion = '2.15';
    const run = createRunOnMainThread({ shouldDispatchRunOnMainThreadDirectly: () => true });
    coreContext.dispatchEvent.mockImplementationOnce(() => {
      throw new Error('send failure');
    });
    await expect(run({ _wkltId: 'plain' } as unknown as () => void)()).rejects.toThrow('send failure');
    expect(coreContext.removeEventListener).toHaveBeenCalledWith(WorkletEvents.FunctionCallRet, expect.any(Function));
  });

  it.each([false, true])('uses synchronous patch acknowledgement to decide return cleanup (applied=%s)', applied => {
    const { coreContext } = createLynxMock();
    const resolveId = onFunctionCall(vi.fn());
    expect(() =>
      dispatchWorklets(
        () => {
          throw new Error('host error');
        },
        [{ resolveId }],
        () => applied,
      )
    ).toThrow('host error');
    expect(coreContext.removeEventListener).toHaveBeenCalledTimes(applied ? 0 : 1);
  });

  it('dispatches direct main-thread calls with the shared payload shape', () => {
    const { coreContext } = createLynxMock();
    const worklet = { _wkltId: 'direct-main-thread-function' };
    const runOnMainThread = createRunOnMainThread({
      shouldDispatchRunOnMainThreadDirectly: () => true,
    });

    void runOnMainThread(worklet as unknown as (value: string) => void)('hello');

    expect(delayedRunOnMainThreadData).toHaveLength(0);
    const sent = coreContext.dispatchEvent.mock.calls.find(([event]) => event.type === WorkletEvents.runWorkletCtx)![0];
    expect(JSON.parse(sent.data)).toEqual({
      worklet: { ...worklet, _execId: expect.any(Number) },
      params: ['hello'],
      resolveId: 1,
      reloadVersion: 0,
    });
    expect(worklet).not.toHaveProperty('_execId');
  });

  it('keeps a separate execution id for each queued call of the same function', () => {
    createLynxMock();
    const worklet = {
      _wkltId: 'main-thread-function-with-background-function',
      _jsFn: {
        onDone: {
          _fn: vi.fn(),
          _jsFnId: 7,
        },
      },
    };
    const runOnMainThread = createRunOnMainThread({
      shouldDispatchRunOnMainThreadDirectly: () => false,
    });

    const invoke = runOnMainThread(worklet as unknown as () => void);
    void invoke();
    void invoke();

    const [first, second] = takeDelayedRunOnMainThreadData();
    expect(first!.worklet._execId).toEqual(expect.any(Number));
    expect(second!.worklet._execId).toBeGreaterThan(first!.worklet._execId!);
    expect(worklet).not.toHaveProperty('_execId');
  });

  it('uses the nested callback sent at flush when a queued capture changes', () => {
    createLynxMock();
    const runOnMainThread = createRunOnMainThread({ shouldDispatchRunOnMainThreadDirectly: () => false });
    const oldFn = vi.fn();
    const newFn = vi.fn();
    const container = { method: { _wkltId: 'inner', _jsFn: { cb: createBackgroundFunctionHandle(oldFn) } } };
    const outer = { _wkltId: 'outer', _c: { container } };
    void runOnMainThread(outer as unknown as () => void)();
    container.method = { _wkltId: 'inner', _jsFn: { cb: createBackgroundFunctionHandle(newFn) } };

    const [{ worklet }] = JSON.parse(serializeWorklets(takeDelayedRunOnMainThreadData()));
    const handle = worklet._c.container.method._jsFn.cb;
    runBackgroundFunction({ obj: { ...handle, _execId: worklet._execId }, params: [], resolveId: 1 });
    expect(newFn).toHaveBeenCalledOnce();
    expect(oldFn).not.toHaveBeenCalled();
  });

  it('serializes a queued batch without calling user-defined array methods', () => {
    createLynxMock();
    const runOnMainThread = createRunOnMainThread({ shouldDispatchRunOnMainThreadDirectly: () => false });
    const values = Object.assign([1, 2], { slice: null });
    for (const data of [values, [Object(3), Object(false), Object('s')]]) {
      const worklet = { _wkltId: 'array', _c: { data } };
      void runOnMainThread(worklet as unknown as () => void)();
    }
    const batch = JSON.parse(serializeWorklets(takeDelayedRunOnMainThreadData()));
    expect(batch[0].worklet._c.data).toEqual([1, 2]);
    expect(batch[1].worklet._c.data).toEqual([3, false, 's']);
  });

  it('queues delayed main-thread calls with the shared payload shape', () => {
    createLynxMock();
    const worklet = { _wkltId: 'delayed-main-thread-function' };
    const runOnMainThread = createRunOnMainThread({
      shouldDispatchRunOnMainThreadDirectly: () => false,
    });

    void runOnMainThread(worklet as unknown as (value: string) => void)('queued');

    expect(takeDelayedRunOnMainThreadData()).toEqual([
      {
        worklet: { ...worklet, _execId: expect.any(Number) },
        params: ['queued'],
        resolveId: 1,
      },
    ]);
  });

  it('drops only selected function return ids', async () => {
    const { coreContext } = createLynxMock();
    const droppedResolve = vi.fn();
    const droppedId = onFunctionCall(droppedResolve);
    let keptId = 0;
    const keptPromise = new Promise(resolve => {
      keptId = onFunctionCall(resolve);
    });
    const functionCallRetListener = coreContext.addEventListener.mock.calls.find(
      ([type]) => type === WorkletEvents.FunctionCallRet,
    )?.[1] as ((event: RuntimeProxy.Event) => void) | undefined;

    dropFunctionCallReturnIds([droppedId]);
    expect(() =>
      functionCallRetListener?.({
        type: WorkletEvents.FunctionCallRet,
        data: JSON.stringify({ resolveId: droppedId, returnValue: 'dropped' }),
      })
    ).not.toThrow();
    functionCallRetListener?.({
      type: WorkletEvents.FunctionCallRet,
      data: JSON.stringify({ resolveId: keptId, returnValue: 'kept' }),
    });

    expect(droppedResolve).not.toHaveBeenCalled();
    await expect(keptPromise).resolves.toBe('kept');

    const finalId = onFunctionCall(vi.fn());
    dropFunctionCallReturnIds([finalId]);
    expect(coreContext.removeEventListener).toHaveBeenCalledWith(WorkletEvents.FunctionCallRet, expect.any(Function));
  });

  it('ignores dropped function return ids before listener initialization', () => {
    expect(() => dropFunctionCallReturnIds([1])).not.toThrow();
  });

  it('rejects main-thread invocations inside createRunOnMainThread', () => {
    vi.stubGlobal('__JS__', false);
    vi.stubGlobal('__LEPUS__', true);
    const runOnMainThread = createRunOnMainThread({
      shouldDispatchRunOnMainThreadDirectly: () => true,
    });

    expect(() => runOnMainThread({ _wkltId: 'lepus-call' } as unknown as () => void)).toThrowError(
      'runOnMainThread can only be used on the background thread.',
    );
  });

  it('uses the shared SDK support gate', () => {
    createLynxMock();
    globalThis.SystemInfo = {
      lynxSdkVersion: '2.13',
    } as SystemInfo;
    const runOnMainThread = createRunOnMainThread({
      shouldDispatchRunOnMainThreadDirectly: () => true,
    });

    expect(() => runOnMainThread({ _wkltId: 'unsupported' } as unknown as () => void)).toThrowError(
      'runOnMainThread requires Lynx sdk version 2.14.',
    );
  });

  it('drops main-thread calls once the BTS page is destroyed', async () => {
    const { bindPage } = await import('@lynx-js/lynx-runtime/bts');
    const { coreContext } = createLynxMock();
    bindPage();
    (lynx.getApp() as { callDestroyLifetimeFun?: () => void }).callDestroyLifetimeFun?.();
    const runOnMainThread = createRunOnMainThread({
      shouldDispatchRunOnMainThreadDirectly: () => true,
    });

    void runOnMainThread({ _wkltId: 'after-destroy' } as unknown as () => void)();

    expect(coreContext.addEventListener).not.toHaveBeenCalled();
    expect(coreContext.dispatchEvent).not.toHaveBeenCalled();
  });
});
