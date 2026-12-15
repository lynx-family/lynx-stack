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
    vi.stubGlobal('__JS__', true);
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

  it('creates an unbound first-screen handle on the main thread', () => {
    const fn = vi.fn();
    expect(createBackgroundFunctionHandle(fn)).toEqual({ _isFirstScreen: true });
    expect(fn).not.toHaveProperty('toJSON');
    vi.stubGlobal('__JS__', true);
    expect(createBackgroundFunctionHandle(fn)._jsFnId).toBe(1);
  });

  it('keeps background function ctx by exec id and finds nested handles', () => {
    const map = new BackgroundFunctionExecMap();
    const handle = {
      _jsFnId: 233,
    };
    const ctx = {
      _wkltId: 'ctx',
      nested: {
        handle,
      },
    };

    const execId = map.add(ctx);

    expect(ctx._execId).toBe(execId);
    expect(map.findJsFnHandle(execId, 233)).toBe(handle);
    expect(map.findJsFnHandle(execId, 234)).toBeUndefined();

    map.remove(execId);
    expect(map.findJsFnHandle(execId, 233)).toBeUndefined();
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
