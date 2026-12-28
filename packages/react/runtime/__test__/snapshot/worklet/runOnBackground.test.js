// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBackgroundFunctionHandle } from '../../../src/core/background-function/handle';
import { onPostWorkletCtx } from '../../../src/snapshot/worklet/ctx';
import { destroyWorklet } from '../../../src/snapshot/worklet/destroy';
import { clearConfigCacheForTesting } from '../../../src/snapshot/worklet/functionality';
import {
  runBackgroundFunction as runJSFunction,
  runOnBackground,
  serializeWorklets,
} from '../../../src/core/background-function/run-on-background';
import { globalEnvManager } from '../utils/envManager';

beforeEach(() => {
  SystemInfo.lynxSdkVersion = '999.999';
  clearConfigCacheForTesting();
  globalEnvManager.switchToBackground();
  globalThis.lynxWorkletImpl = {
    _runOnBackgroundDelayImpl: {
      delayRunOnBackground: vi.fn(),
    },
  };
});

afterEach(() => {
  destroyWorklet();
  vi.clearAllMocks();
});

describe('runOnBackground', () => {
  it('should trigger event', () => {
    globalEnvManager.switchToMainThread();
    const jsFn = {
      _jsFnId: 233,
      _execId: 244,
    };
    runOnBackground(jsFn)(1, ['args']);
    expect(lynx.getJSContext().dispatchEvent.mock.calls).toMatchInlineSnapshot(`
      [
        [
          {
            "data": "{"obj":{"_jsFnId":233,"_execId":244},"params":[1,["args"]],"resolveId":1,"reloadVersion":0}",
            "type": "Lynx.Worklet.runOnBackground",
          },
        ],
      ]
    `);
  });

  it('should delay event trigger at the first screen', () => {
    globalEnvManager.switchToMainThread();
    const jsFn = {
      _jsFnId: 233,
      _execId: 244,
      _isFirstScreen: true,
    };

    runOnBackground(jsFn)(1, ['args']);
    expect(lynx.getJSContext().dispatchEvent).not.toHaveBeenCalled();
    expect(lynxWorkletImpl._runOnBackgroundDelayImpl.delayRunOnBackground).toHaveBeenCalledWith(
      jsFn,
      expect.any(Function),
    );

    // run the delayed task
    lynxWorkletImpl._runOnBackgroundDelayImpl.delayRunOnBackground.mock.calls[0][1](7, 8);
    expect(lynx.getJSContext().dispatchEvent.mock.calls).toMatchInlineSnapshot(`
      [
        [
          {
            "data": "{"obj":{"_jsFnId":7,"_execId":8},"params":[1,["args"]],"resolveId":1,"reloadVersion":0}",
            "type": "Lynx.Worklet.runOnBackground",
          },
        ],
      ]
    `);
  });

  it('should get return value', async () => {
    const fn = vi.fn(() => 'world');
    const handle = createBackgroundFunctionHandle(fn);
    const worklet = onPostWorkletCtx({ _wkltId: 'outer', _c: { nested: { _wkltId: 'inner', _jsFn: { handle } } } });
    const id = worklet._execId;
    serializeWorklets(worklet);
    globalEnvManager.switchToMainThread();
    const ret = await runOnBackground({
      _jsFnId: handle._jsFnId,
      _execId: id,
    })('hello');
    expect(fn).toBeCalledWith('hello');
    expect(ret).toBe('world');
  });

  it('should throw when retained ctx does not contain the requested function handle', () => {
    const handle = createBackgroundFunctionHandle(vi.fn());
    const worklet = onPostWorkletCtx({ _wkltId: 'outer', _jsFn: { handle } });
    const id = worklet._execId;
    serializeWorklets(worklet);

    expect(() => {
      runJSFunction({
        obj: { _jsFnId: handle._jsFnId + 1, _execId: id },
        params: [],
        resolveId: 1,
      });
    }).toThrowError('runOnBackground: JS function not found');
  });

  it('should throw when on the main thread', () => {
    globalEnvManager.switchToBackground();
    const worklet = {
      _wkltId: '835d:450ef:2',
    };
    expect(() => {
      runOnBackground(worklet)(1, ['args']);
    }).toThrowError('runOnBackground can only be used on the main thread.');
  });

  it('should throw when native capabilities not fulfilled', () => {
    clearConfigCacheForTesting();
    globalEnvManager.switchToMainThread();
    SystemInfo.lynxSdkVersion = '2.15';
    const worklet = {
      _wkltId: '835d:450ef:2',
    };
    expect(() => {
      runOnBackground(worklet)(1, ['args']);
    }).toThrowError('runOnBackground requires Lynx sdk version 2.16.');
    clearConfigCacheForTesting();
  });

  it('should throw when _error exists', () => {
    globalEnvManager.switchToMainThread();
    const jsFn = {
      _jsFnId: 233,
      _error: 'error occurred',
    };
    expect(() => {
      runOnBackground(jsFn)(1, ['args']);
    }).toThrowError('error occurred');
  });
});

describe('EventListeners', () => {
  it('should get impl and destroy', () => {
    expect(lynx.getCoreContext().addEventListener).toHaveBeenCalledTimes(0);
    onPostWorkletCtx({});
    expect(lynx.getCoreContext().addEventListener).toHaveBeenCalledTimes(2);
    onPostWorkletCtx({});
    expect(lynx.getCoreContext().addEventListener).toHaveBeenCalledTimes(2);
    expect(lynx.getCoreContext().removeEventListener).toHaveBeenCalledTimes(0);
    destroyWorklet();
    expect(lynx.getCoreContext().removeEventListener).toHaveBeenCalledTimes(2);
    onPostWorkletCtx({});
    expect(lynx.getCoreContext().addEventListener).toHaveBeenCalledTimes(4);
  });

  it('should not listen when not enableRunOnBackground', () => {
    SystemInfo.lynxSdkVersion = '2.15';
    onPostWorkletCtx({});
    expect(lynx.getCoreContext().addEventListener).toHaveBeenCalledTimes(0);
    onPostWorkletCtx({});
    expect(lynx.getCoreContext().addEventListener).toHaveBeenCalledTimes(0);
    destroyWorklet();
    expect(lynx.getCoreContext().removeEventListener).toHaveBeenCalledTimes(0);
  });

  it('should not listen when not enableRunOnBackground 2', () => {
    SystemInfo.lynxSdkVersion = undefined;
    onPostWorkletCtx({});
    expect(lynx.getCoreContext().addEventListener).toHaveBeenCalledTimes(0);
    onPostWorkletCtx({});
    expect(lynx.getCoreContext().addEventListener).toHaveBeenCalledTimes(0);
    destroyWorklet();
    expect(lynx.getCoreContext().removeEventListener).toHaveBeenCalledTimes(0);
  });
});

describe('runJSFunction', () => {
  it('should run JS Function', () => {
    const fn = vi.fn();
    const handle = createBackgroundFunctionHandle(fn);
    const worklet = onPostWorkletCtx({ _wkltId: 'outer', _c: { nested: { _wkltId: 'inner', _jsFn: { handle } } } });
    const id = worklet._execId;
    serializeWorklets(worklet);

    globalEnvManager.switchToMainThread();
    const trigger = () => {
      lynx.getJSContext().dispatchEvent({
        type: 'Lynx.Worklet.runOnBackground',
        data: JSON.stringify({
          obj: {
            _jsFnId: handle._jsFnId,
            _execId: id,
          },
          params: ['hello'],
        }),
      });
    };

    trigger();
    expect(fn).toBeCalledWith('hello');

    lynx.getJSContext().dispatchEvent({
      type: 'Lynx.Worklet.releaseBackgroundWorkletCtx',
      data: [id],
    });

    expect(trigger).toThrow(`runOnBackground: JS function not found: {"_jsFnId":${handle._jsFnId},"_execId":${id}}`);
  });

  it('skips sending FunctionCallRet when the background callback destroys the runtime', () => {
    const fn = vi.fn(() => {
      destroyWorklet();
      return 'done';
    });
    const handle = createBackgroundFunctionHandle(fn);
    const worklet = onPostWorkletCtx({ _wkltId: 'outer', _jsFn: { handle } });
    const id = worklet._execId;
    serializeWorklets(worklet);

    const dispatchSpy = lynx.getCoreContext().dispatchEvent;
    dispatchSpy.mockClear();

    expect(() => {
      runJSFunction({
        obj: { _jsFnId: handle._jsFnId, _execId: id },
        params: [],
        resolveId: 9,
      });
    }).not.toThrow();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(dispatchSpy).not.toHaveBeenCalled();
  });
});
