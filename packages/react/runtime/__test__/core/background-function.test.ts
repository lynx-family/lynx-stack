import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createBackgroundFunctionHandle,
  resetBackgroundFunctionHandleIdForTesting,
} from '../../src/core/background-function/handle.js';
import { BackgroundFunctionExecMap } from '../../src/core/background-function/exec-map.js';
import {
  hasBackgroundCallbacks,
  registerBackgroundFunctionCtx,
  resetBackgroundFunctionRuntime,
  runOnBackground,
  serializeWorklets,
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
    expect(hasBackgroundCallbacks(1)).toBe(false);

    const first = createBackgroundFunctionHandle(fn);
    const second = createBackgroundFunctionHandle(fn);
    const invalid = createBackgroundFunctionHandle(1 as unknown as () => void);

    expect(first._jsFnId).toBe(1);
    expect(first._fn).toBe(fn);
    expect(second._jsFnId).toBe(2);
    expect(JSON.stringify(second)).toBe('{"_jsFnId":2,"_fn":"[BackgroundFunction]"}');
    expect(invalid._error).toBe('Argument of runOnBackground should be a function, but got [number] instead');
  });

  it('publishes only callbacks that reach the wire and rolls back failed sends', () => {
    const map = new BackgroundFunctionExecMap();
    const fn = vi.fn();
    const cb = createBackgroundFunctionHandle(fn);
    const hidden = createBackgroundFunctionHandle(vi.fn());
    const secondProjection = vi.fn(() => hidden);
    const captures = {
      visible: Object.assign(() => {}, { toJSON: () => ({ cb, toJSON: secondProjection }) }),
      hidden: {
        toJSON() {
          JSON.stringify(hidden);
          return 1;
        },
      },
    };
    const ctx = { _wkltId: 'task', _c: captures };
    const id = map.add(ctx);
    const plain = { _wkltId: 'plain', _c: { data: [1, 2, 3] } };
    map.add(plain);
    JSON.stringify(ctx);
    expect(map.size).toBe(0);
    map.dispatch(() => {
      const [sent] = JSON.parse(map.serialize([ctx, plain]));
      expect(sent._c.visible.cb._jsFnId).toBe(cb._jsFnId);
      expect(secondProjection).not.toHaveBeenCalled();
    });
    expect(map.size).toBe(1);
    expect(map.get(id)).toEqual(new Map([[cb._jsFnId, fn]]));
    // A sibling may trigger the nested scan while the attached ref only
    // resends its identity. It must not receive a new execution ID.
    const stableRef = { _wkltId: 'task', _execId: id };
    expect(JSON.parse(map.serialize([stableRef, captures.hidden]))[0]).toEqual(stableRef);
    expect(map.size).toBe(1);
    const other = { _wkltId: 'other', _jsFn: { cb } };
    const otherId = map.add(other);
    expect(() =>
      map.dispatch(() => {
        map.serialize(other);
        expect(map.get(otherId)?.get(cb._jsFnId!)).toBe(fn);
        throw new Error('not delivered');
      })
    ).toThrow('not delivered');
    expect(map.has(otherId)).toBe(false);
    expect(map.get(id)?.get(cb._jsFnId!)).toBe(fn);
  });

  it('registers the handle returned by a method getter once per invocation', () => {
    const map = new BackgroundFunctionExecMap();
    const fn = vi.fn();
    const getter = vi.fn(() => ({ _wkltId: 'inner', _jsFn: { cb: createBackgroundFunctionHandle(fn) } }));
    const source = Object.defineProperty({}, 'method', { enumerable: true, get: getter });
    const calls = [1, 2].map(() => ({ _wkltId: 'outer', _c: { source } }));
    const ids = calls.map(ctx => map.add(ctx));
    expect(getter).not.toHaveBeenCalled();
    const sent = JSON.parse(map.serialize(calls));
    expect(getter).toHaveBeenCalledTimes(2);
    ids.forEach((id, i) => {
      expect(map.get(id)).toEqual(new Map([[sent[i]._c.source.method._jsFn.cb._jsFnId, fn]]));
    });
  });

  it('keeps a delivered binding live when a later dispatch of it fails', () => {
    const map = new BackgroundFunctionExecMap();
    const cb = createBackgroundFunctionHandle(vi.fn());
    const ctx = { _wkltId: 'event', _jsFn: { cb } };
    const id = map.add(ctx);
    map.dispatch(() => map.serialize(ctx));
    expect(() =>
      map.dispatch(() => {
        map.serialize(ctx);
        throw new Error('dispatch failed');
      })
    ).toThrow('dispatch failed');
    expect(map.get(id)?.get(cb._jsFnId!)).toBe(cb._fn);
  });

  it.each([true, false])('isolates refreshed nested handles on resend (top-level callback %s)', (withTop) => {
    const map = new BackgroundFunctionExecMap();
    const top = createBackgroundFunctionHandle(vi.fn());
    const source = { cb: createBackgroundFunctionHandle(vi.fn()) };
    const ctx = { _wkltId: 'binding', _c: { source }, ...withTop ? { _jsFn: { top } } : {} };
    const id = map.add(ctx);
    const first = JSON.parse(map.serialize(ctx));
    expect(first._execId).toBe(id);
    const old = source.cb;
    source.cb = createBackgroundFunctionHandle(vi.fn());
    const next = JSON.parse(map.serialize(ctx));
    expect(next._execId).not.toBe(first._execId);
    expect(map.get(id)?.get(old._jsFnId!)).toBe(old._fn);
    expect(map.get(next._execId)?.get(source.cb._jsFnId!)).toBe(source.cb._fn);
    expect(map.get(next._execId)?.has(old._jsFnId!)).toBe(false);
    if (withTop) expect(map.get(next._execId)?.get(top._jsFnId!)).toBe(top._fn);
    // A release for the original A can be in flight when A replaces B.
    source.cb = old;
    const restored = JSON.parse(map.serialize(ctx));
    map.delete(id);
    expect(map.get(restored._execId)?.get(old._jsFnId!)).toBe(old._fn);
    expect(map.size).toBe(2);
  });

  it('isolates a top-level callback when a resend drops all nested handles', () => {
    const map = new BackgroundFunctionExecMap();
    const top = createBackgroundFunctionHandle(vi.fn());
    const handles = [createBackgroundFunctionHandle(vi.fn())];
    const ctx = { _wkltId: 'gesture', _jsFn: { top }, _c: { handles } };
    const id = map.add(ctx);
    map.serialize(ctx);
    const second = JSON.parse(map.serialize(ctx));
    handles.length = 0;
    const third = JSON.parse(map.serialize(ctx));
    map.delete(id);
    map.delete(second._execId);
    expect(map.get(third._execId)?.get(top._jsFnId!)).toBe(top._fn);
  });

  it('preserves a binding delivered by a nested send even when the outer dispatch fails', () => {
    const map = new BackgroundFunctionExecMap();
    const cb = createBackgroundFunctionHandle(vi.fn());
    const ctx = { _wkltId: 'event', _jsFn: { cb } };
    map.add(ctx);
    let delivered: number;
    expect(() =>
      map.dispatch(() => {
        map.serialize(ctx);
        map.dispatch(() => {
          delivered = JSON.parse(map.serialize(ctx))._execId;
        });
        throw new Error('outer failed');
      })
    ).toThrow('outer failed');
    expect(map.size).toBe(1);
    expect(map.get(delivered!)?.get(cb._jsFnId!)).toBe(cb._fn);
  });

  it('ignores opaque descriptor contents and keeps invalid handle diagnostics on the wire', () => {
    const map = new BackgroundFunctionExecMap();
    const hidden = createBackgroundFunctionHandle(vi.fn());
    const invalid = createBackgroundFunctionHandle(0 as unknown as () => void);
    const ctx = {
      _wkltId: 'task',
      _jsFn: { invalid },
      _c: {
        value: { _wvid: 1, _type: 'custom', _initValue: hidden },
        element: { elementRefptr: 2, hidden },
        ref: { _wvid: 3 },
        cell: { _wvid: 4, _type: 'main-thread' },
      },
    };
    map.add(ctx);
    expect(JSON.parse(map.serialize(ctx))._jsFn.invalid).toEqual(invalid);
    expect(map.size).toBe(0);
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
    expect(hasBackgroundCallbacks(ctx._execId)).toBe(false);
    serializeWorklets(ctx);
    expect(hasBackgroundCallbacks(ctx._execId)).toBe(true);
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
    expect(hasBackgroundCallbacks(ctx._execId)).toBe(false);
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
    serializeWorklets(ctx);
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
