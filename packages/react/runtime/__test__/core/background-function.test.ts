import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createBackgroundFunctionHandle,
  resetBackgroundFunctionHandleIdForTesting,
} from '../../src/core/background-function/handle.js';
import { BackgroundFunctionExecMap } from '../../src/core/background-function/exec-map.js';
import {
  registerBackgroundFunctionCtx,
  resetBackgroundFunctionRuntime,
  runOnBackground,
} from '../../src/core/background-function/run-on-background.js';
import { resetFunctionCallReturnListener } from '../../src/core/thread-function-call/return-value.js';

function createCrossThreadLynxMock() {
  const coreListeners = new Map<string, (event: RuntimeProxy.Event) => void>();
  const jsListeners = new Map<string, (event: RuntimeProxy.Event) => void>();

  const coreContext = {
    addEventListener: vi.fn((type: string, listener: (event: RuntimeProxy.Event) => void) => {
      coreListeners.set(type, listener);
    }),
    removeEventListener: vi.fn((type: string) => {
      coreListeners.delete(type);
    }),
    dispatchEvent: vi.fn((event: RuntimeProxy.Event) => {
      jsListeners.get(event.type)?.(event);
    }),
  };

  const jsContext = {
    addEventListener: vi.fn((type: string, listener: (event: RuntimeProxy.Event) => void) => {
      jsListeners.set(type, listener);
    }),
    removeEventListener: vi.fn((type: string) => {
      jsListeners.delete(type);
    }),
    dispatchEvent: vi.fn((event: RuntimeProxy.Event) => {
      coreListeners.get(event.type)?.(event);
    }),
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

describe('background-function core primitives', () => {
  beforeEach(() => {
    vi.stubGlobal('__JS__', false);
    vi.stubGlobal('SystemInfo', { lynxSdkVersion: '999.999' });
    resetBackgroundFunctionHandleIdForTesting();
  });

  afterEach(() => {
    resetBackgroundFunctionRuntime();
    resetFunctionCallReturnListener();
    vi.unstubAllGlobals();
  });

  it('creates background function handles with stable JSON behavior', () => {
    const fn = vi.fn();

    const first = createBackgroundFunctionHandle(fn);
    const second = createBackgroundFunctionHandle(fn);
    const invalid = createBackgroundFunctionHandle(1 as unknown as () => void);

    expect(first._jsFnId).toBe(1);
    expect(first._fn).toBe(fn);
    expect(second._jsFnId).toBe(2);
    expect(JSON.stringify(second)).toBe('{"_jsFnId":2,"_fn":"[BackgroundFunction]"}');
    expect(invalid._error).toBe('Argument of runOnBackground should be a function, but got [number] instead');
  });

  it('allocates execution identities without retaining callback-free captures', () => {
    const map = new BackgroundFunctionExecMap();
    const call = { _wkltId: 'plain', _c: { data: [1, 2, 3] } };
    expect(map.add(call, 'call')).toBeUndefined();
    expect(call).not.toHaveProperty('_execId');
    expect(map.size).toBe(0);

    const first = map.add({ _wkltId: 'plain', _c: { data: [1, 2, 3] } });
    const captures = { label: 'item', optional: null, ref: { _wvid: 1 } };
    const binding = { _wkltId: 'plain', _c: captures };
    const second = map.add(binding);
    expect(binding._c).toBe(captures);

    expect(second).toBeGreaterThan(first);
    expect(map.size).toBe(0);
  });

  it('retains only the functions of an execution, including nested handles', () => {
    const map = new BackgroundFunctionExecMap();
    const first = createBackgroundFunctionHandle(vi.fn());
    const second = createBackgroundFunctionHandle(vi.fn());
    const ctx = {
      _wkltId: 'ctx',
      _c: {
        ref: { _wvid: 1, _initValue: { _jsFnId: 3, _fn: vi.fn() } },
        nested: [null, { _wkltId: 'nested', _jsFn: { second } }],
        first,
      },
    };

    const execId = map.add(ctx);
    expect(ctx._execId).toBe(execId);
    expect(map.get(execId!)).toEqual(new Map([[first._jsFnId, first._fn], [second._jsFnId, second._fn]]));
    map.delete(execId!);
    expect(map.size).toBe(0);
  });

  it('sends the same handle that a captured method getter produced at registration', () => {
    const map = new BackgroundFunctionExecMap();
    const fn = vi.fn();
    const getter = vi.fn(() => ({ _wkltId: 'method', _jsFn: { cb: createBackgroundFunctionHandle(fn) } }));
    const source = Object.defineProperty({}, 'method', { enumerable: true, get: getter });

    for (let i = 0; i < 2; i++) {
      const ctx = { _wkltId: 'ctx', _c: { source } };
      const id = map.add(ctx);
      const sent = JSON.parse(JSON.stringify(ctx));
      expect(map.get(id!)?.get(sent._c.source.method._jsFn.cb._jsFnId)).toBe(fn);
    }
    expect(getter).toHaveBeenCalledTimes(2);
    expect(Object.getOwnPropertyDescriptor(source, 'method')?.get).toBe(getter);
  });

  it('registers only callbacks exposed by the JSON representation of a capture', () => {
    const map = new BackgroundFunctionExecMap();
    const hidden = createBackgroundFunctionHandle(vi.fn());
    const visible = createBackgroundFunctionHandle(vi.fn());
    class Capture {
      private data = [1];
      internal = hidden;
      toJSON(key: string) {
        return { key, data: this.data, callback: visible, date: new Date(0) };
      }
    }
    const value = new Capture();
    const ctx = { _wkltId: 'ctx', _c: { value } };
    const id = map.add(ctx);
    expect(JSON.parse(JSON.stringify(ctx))._c).toEqual(JSON.parse(JSON.stringify({ value })));
    expect(map.get(id!)).toEqual(new Map([[visible._jsFnId, visible._fn]]));
  });

  it('keeps boxed primitives and array elements consistent with JSON transport', () => {
    const values = [Object(7), Object.assign(Object(false), { valueOf: null }), Object('s')];
    const ctx = { _wkltId: 'ctx', _c: { values } };
    new BackgroundFunctionExecMap().add(ctx, 'call');
    expect(JSON.parse(JSON.stringify(ctx))._c.values).toEqual([7, false, 's']);
  });

  it('does not reapply toJSON to its result or register callbacks from a second projection', () => {
    const map = new BackgroundFunctionExecMap();
    const visible = createBackgroundFunctionHandle(vi.fn());
    const unexpected = createBackgroundFunctionHandle(vi.fn());
    const second = vi.fn(() => ({ callback: unexpected }));
    const value = { toJSON: () => ({ callback: visible, toJSON: second }) };
    const direct = { toJSON: () => ({ ...visible, toJSON: second }) };
    const ctx = { _wkltId: 'ctx', _c: { value, direct } };
    const id = map.add(ctx, 'call');
    const sent = JSON.parse(JSON.stringify(ctx));
    expect(second).not.toHaveBeenCalled();
    expect(sent._c.direct._jsFnId).toBe(visible._jsFnId);
    expect(map.get(id!)?.get(sent._c.value.callback._jsFnId)).toBe(visible._fn);
  });

  it('dispatches a background function call and resolves the returned value', async () => {
    const { coreContext, jsContext } = createCrossThreadLynxMock();
    const fn = vi.fn((value: string) => `${value}-from-background`);
    const ctx = {
      _wkltId: 'ctx',
      _jsFn: {
        fn: {
          _jsFnId: 1,
          _fn: fn,
        },
      },
    };

    registerBackgroundFunctionCtx(ctx);
    const ret = runOnBackground(
      {
        _jsFnId: 1,
        _execId: ctx._execId,
      } as unknown as () => string,
    )('hello');

    await expect(ret).resolves.toBe('hello-from-background');
    expect(fn).toHaveBeenCalledWith('hello');
    expect(coreContext.addEventListener).toHaveBeenCalledTimes(2);
    expect(jsContext.addEventListener).toHaveBeenCalledTimes(1);

    resetBackgroundFunctionRuntime();
    resetFunctionCallReturnListener();
    expect(coreContext.removeEventListener).toHaveBeenCalledTimes(2);
    expect(jsContext.removeEventListener).toHaveBeenCalledTimes(1);
  });

  it('defers return-listener registration until a delayed first-screen call dispatches', async () => {
    const { coreContext, jsContext } = createCrossThreadLynxMock();
    const fn = vi.fn((value: string) => `${value}-hydrated`);
    const ctx = {
      _wkltId: 'ctx',
      _jsFn: {
        fn: {
          _jsFnId: 1,
          _fn: fn,
        },
      },
    };
    registerBackgroundFunctionCtx(ctx);
    expect(jsContext.addEventListener).toHaveBeenCalledTimes(0);

    let delayedTask: ((fnId: number, execId: number) => void) | undefined;
    globalThis.lynxWorkletImpl = {
      _runOnBackgroundDelayImpl: {
        delayRunOnBackground: vi.fn((_obj, task: (fnId: number, execId: number) => void) => {
          delayedTask = task;
        }),
      },
    } as unknown as typeof globalThis.lynxWorkletImpl;

    try {
      const pending = runOnBackground({ _isFirstScreen: true } as unknown as (v: string) => string)('first');
      // Unhydrated delayed tasks must not allocate entries in resolveMap or attach FunctionCallRet yet.
      expect(jsContext.addEventListener).toHaveBeenCalledTimes(0);

      delayedTask!(1, ctx._execId!);
      expect(jsContext.addEventListener).toHaveBeenCalledTimes(1);
      await expect(pending).resolves.toBe('first-hydrated');
    } finally {
      delete (globalThis as { lynxWorkletImpl?: unknown }).lynxWorkletImpl;
    }
  });

  it('drops runOnBackground calls once MTS host destruction is observed', async () => {
    const { onDestroy } = await import('@lynx-js/lynx-runtime/mts');
    const nativeListeners = new Map<string, () => void>();
    const native = {
      addEventListener: vi.fn((type: string, cb: () => void) => nativeListeners.set(type, cb)),
      removeEventListener: vi.fn((type: string) => nativeListeners.delete(type)),
    };
    const { jsContext } = createCrossThreadLynxMock();
    Object.assign(lynx, { getNative: () => native });

    onDestroy(() => {});
    nativeListeners.get('__DestroyLifetime')?.();
    void runOnBackground({ _jsFnId: 1, _execId: 1 } as unknown as () => void)();
    expect(jsContext.addEventListener).not.toHaveBeenCalled();
    expect(jsContext.dispatchEvent).not.toHaveBeenCalled();
  });

  it('skips dispatching a delayed runOnBackground call if MTS is destroyed before flush', async () => {
    const { onDestroy } = await import('@lynx-js/lynx-runtime/mts');
    const nativeListeners = new Map<string, () => void>();
    const native = {
      addEventListener: vi.fn((type: string, cb: () => void) => nativeListeners.set(type, cb)),
      removeEventListener: vi.fn((type: string) => nativeListeners.delete(type)),
    };
    const { jsContext } = createCrossThreadLynxMock();
    Object.assign(lynx, { getNative: () => native });
    onDestroy(() => {});

    let delayedTask: ((fnId: number, execId: number) => void) | undefined;
    globalThis.lynxWorkletImpl = {
      _runOnBackgroundDelayImpl: {
        delayRunOnBackground: vi.fn((_obj, task: (fnId: number, execId: number) => void) => {
          delayedTask = task;
        }),
      },
    } as unknown as typeof globalThis.lynxWorkletImpl;

    try {
      void runOnBackground({ _isFirstScreen: true } as unknown as (v: string) => string)('first');
      nativeListeners.get('__DestroyLifetime')?.();
      expect(() => delayedTask!(1, 1)).not.toThrow();
      expect(jsContext.addEventListener).not.toHaveBeenCalled();
      expect(jsContext.dispatchEvent).not.toHaveBeenCalled();
    } finally {
      delete (globalThis as { lynxWorkletImpl?: unknown }).lynxWorkletImpl;
    }
  });
});
