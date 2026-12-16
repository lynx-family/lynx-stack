// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import vm from 'node:vm';

import { rspack } from '@rspack/core';
import { describe, expect, it, rstest } from '@rstest/core';

import { createLynxCacheEventsSetupListRuntimeModule } from '../src/LynxCacheEventsSetupListRuntimeModule.js';

interface CachedAction {
  type: string;
  data: {
    type: string;
    args: unknown[];
  };
}

interface SetupItem {
  name: string;
  setup: () => () => void;
}

interface RuntimeCache {
  loaded: boolean;
  cachedActions: CachedAction[];
  setupList: SetupItem[];
}

interface TtMethods {
  publishEvent?: (...args: unknown[]) => unknown;
  GlobalEventEmitter?: {
    addListener: (
      eventName: string,
      listener: (...args: unknown[]) => void,
    ) => void;
    removeListener: (
      eventName: string,
      listener: (...args: unknown[]) => void,
    ) => void;
    emit: (eventName: string, args: unknown[]) => void;
  };
}

interface QueryComponentHost {
  QueryComponent?: (
    source: string,
    callback: (result: unknown) => void,
  ) => void;
}

interface RuntimeSandbox {
  __webpack_require__: {
    lynx_ce?: RuntimeCache;
  };
  lynx: QueryComponentHost & {
    getApp: () => TtMethods;
    getEngine?: () => EventTarget;
    getNativeLynx?: () => QueryComponentHost;
  };
  __FlushElementTree?: () => void;
  loadDynamicComponent?: (...args: unknown[]) => unknown;
  updateGlobalProps?: (...args: unknown[]) => unknown;
  renderPage?: (...args: unknown[]) => unknown;
  processData?: (data: unknown) => unknown;
}

function createRuntimeSandbox(options: {
  tt?: TtMethods;
  loadDynamicComponent?: (...args: unknown[]) => unknown;
  queryComponent?: (
    source: string,
    callback: (result: unknown) => void,
  ) => void;
  nativeQueryComponent?: (
    source: string,
    callback: (result: unknown) => void,
  ) => void;
  isMainThread?: boolean;
} = {}): {
  runtimeCache: RuntimeCache;
  sandbox: RuntimeSandbox;
} {
  const SetupListRuntimeModule = createLynxCacheEventsSetupListRuntimeModule(
    rspack,
  );
  const module = new SetupListRuntimeModule(
    (setupList) => setupList,
    options.isMainThread,
  );

  Object.assign(module, { compilation: { compiler: { webpack: rspack } } });

  const generatedCode = module.generate();
  if (generatedCode === null) {
    throw new Error('Expected generated runtime code');
  }

  const app = options.tt ?? {};
  const nativeLynx: QueryComponentHost | undefined =
    options.nativeQueryComponent
      ? { QueryComponent: options.nativeQueryComponent }
      : undefined;
  const sandbox: RuntimeSandbox = {
    __webpack_require__: {},
    lynx: {
      getApp: () => app,
      ...(options.queryComponent
        ? { QueryComponent: options.queryComponent }
        : {}),
      ...(nativeLynx ? { getNativeLynx: () => nativeLynx } : {}),
    },
  };
  if (options.loadDynamicComponent) {
    sandbox.loadDynamicComponent = options.loadDynamicComponent;
  }

  const context = vm.createContext(sandbox);
  new vm.Script(generatedCode).runInContext(context);

  const runtimeCache = sandbox.__webpack_require__.lynx_ce;
  if (!runtimeCache) {
    throw new Error('Expected lynx cache events runtime to be initialized');
  }

  return {
    runtimeCache,
    sandbox,
  };
}

function getSetupItem(runtimeCache: RuntimeCache, name: string): SetupItem {
  const setupItem = runtimeCache.setupList.find(item => item.name === name);
  if (!setupItem) {
    throw new Error(`Expected setup item "${name}"`);
  }
  return setupItem;
}

describe('LynxCacheEventsSetupListRuntimeModule', () => {
  it('caches and replays tt method calls', () => {
    const originalPublishEvent = rstest.fn();
    const { runtimeCache, sandbox } = createRuntimeSandbox({
      tt: {
        publishEvent: originalPublishEvent,
      },
    });

    expect(runtimeCache.setupList.map(item => item.name)).toEqual([
      'ttMethod',
      'performanceEvent',
      'globalThis',
    ]);

    runtimeCache.loaded = false;
    runtimeCache.cachedActions = [];

    const cleanup = getSetupItem(runtimeCache, 'ttMethod').setup();
    sandbox.lynx.getApp().publishEvent?.('event-name', { foo: 'bar' });

    expect(originalPublishEvent).not.toHaveBeenCalled();
    expect(runtimeCache.cachedActions).toEqual([
      {
        type: 'ttMethod',
        data: {
          type: 'publishEvent',
          args: ['event-name', { foo: 'bar' }],
        },
      },
    ]);

    runtimeCache.loaded = true;
    cleanup();

    expect(originalPublishEvent).toHaveBeenCalledTimes(1);
    expect(originalPublishEvent).toHaveBeenCalledWith('event-name', {
      foo: 'bar',
    });

    sandbox.lynx.getApp().publishEvent?.('event-name-2');

    expect(originalPublishEvent).toHaveBeenCalledTimes(2);
    expect(originalPublishEvent).toHaveBeenLastCalledWith('event-name-2');
  });

  it('replays App callbacks once in arrival order across chained and replaced methods', () => {
    const calls: string[] = [];
    const prototype = {
      updateCardData(this: unknown, label: string) {
        expect(this).toBe(tt);
        calls.push('host:' + label);
      },
      OnLifecycleEvent: () => calls.push('host lifecycle'),
    };
    const tt = Object.assign(Object.create(prototype), {
      publishEvent: rstest.fn(),
      callDestroyLifetimeFun: () => calls.push('host destroy'),
    }) as typeof prototype & {
      publishEvent: () => void;
      publicComponentEvent: () => void;
      callDestroyLifetimeFun: () => void;
      processCardConfig?: () => void;
    };
    const { runtimeCache } = createRuntimeSandbox({ tt });
    runtimeCache.cachedActions = [];
    const cleanup = getSetupItem(runtimeCache, 'ttMethod').setup();
    tt.updateCardData('early');
    tt.processCardConfig?.();

    // As in bindPage(), capture the old slot before assigning its wrapper.
    // eslint-disable-next-line @typescript-eslint/unbound-method -- the wrapper forwards its App receiver
    const previousUpdate = tt.updateCardData;
    const update = function(this: unknown, label: string) {
      previousUpdate.call(this, label);
      calls.push('update:' + label);
    };
    tt.updateCardData = update;
    const previousDestroy = tt.callDestroyLifetimeFun;
    tt.callDestroyLifetimeFun = function() {
      previousDestroy.call(this);
      calls.push('destroy');
    };
    tt.OnLifecycleEvent = () => calls.push('lifecycle');
    tt.publishEvent = () => calls.push('publish');
    tt.publicComponentEvent = () => calls.push('component');
    tt.updateCardData('pending');
    tt.publishEvent();
    tt.OnLifecycleEvent();
    tt.publicComponentEvent();
    tt.callDestroyLifetimeFun();
    expect(calls).toEqual([]);

    runtimeCache.loaded = true;
    cleanup();
    expect(calls).toEqual([
      'host:early',
      'update:early',
      'host:pending',
      'update:pending',
      'publish',
      'lifecycle',
      'component',
      'host destroy',
      'destroy',
    ]);
    expect(Object.getOwnPropertyDescriptor(tt, 'updateCardData')?.value).toBe(
      update,
    );
    expect(Object.hasOwn(tt, 'processCardConfig')).toBe(false);
    tt.updateCardData('live');
    expect(calls.slice(-2)).toEqual(['host:live', 'update:live']);
    Reflect.apply(previousUpdate, undefined, ['retained']);
    expect(calls.at(-1)).toBe('host:retained');
  });

  it('restores inherited App properties without leaving own descriptors', () => {
    const inherited = rstest.fn();
    const tt = Object.create({ publishEvent: inherited }) as {
      publishEvent: () => void;
    };
    const { runtimeCache } = createRuntimeSandbox({ tt });
    runtimeCache.cachedActions = [];
    const cleanup = getSetupItem(runtimeCache, 'ttMethod').setup();
    tt.publishEvent();
    expect(inherited).not.toHaveBeenCalled();
    runtimeCache.loaded = true;
    cleanup();
    expect(inherited).toHaveBeenCalledTimes(1);
    expect(Object.hasOwn(tt, 'publishEvent')).toBe(false);
  });

  it('caches and replays performance events', () => {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const addListener = rstest.fn(
      (eventName: string, listener: (...args: unknown[]) => void) => {
        listeners.set(eventName, listener);
      },
    );
    const removeListener = rstest.fn(
      (eventName: string, listener: (...args: unknown[]) => void) => {
        if (listeners.get(eventName) === listener) {
          listeners.delete(eventName);
        }
      },
    );
    const emit = rstest.fn((eventName: string, args: unknown[]) => {
      void eventName;
      void args;
    });

    const { runtimeCache } = createRuntimeSandbox({
      tt: {
        GlobalEventEmitter: {
          addListener,
          removeListener,
          emit,
        },
      },
    });

    runtimeCache.loaded = false;
    runtimeCache.cachedActions = [];

    const cleanup = getSetupItem(runtimeCache, 'performanceEvent').setup();
    const performanceListener = listeners.get(
      'lynx.performance.onPerformanceEvent',
    );
    if (!performanceListener) {
      throw new Error('Expected performance listener to be registered');
    }

    performanceListener('metric-name', 100);

    expect(runtimeCache.cachedActions).toEqual([
      {
        type: 'performanceEvent',
        data: {
          type: 'onPerformance',
          args: ['metric-name', 100],
        },
      },
    ]);

    runtimeCache.loaded = true;
    cleanup();

    expect(removeListener).toHaveBeenCalledTimes(3);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(
      'lynx.performance.onPerformanceEvent',
      ['metric-name', 100],
    );
    expect(listeners.size).toBe(0);
  });

  it('caches and replays globalThis.loadDynamicComponent calls', () => {
    const originalLoadDynamicComponent = rstest.fn();
    const { runtimeCache, sandbox } = createRuntimeSandbox({
      loadDynamicComponent: originalLoadDynamicComponent,
    });

    runtimeCache.loaded = false;
    runtimeCache.cachedActions = [];

    const cleanup = getSetupItem(runtimeCache, 'globalThis').setup();
    sandbox.loadDynamicComponent?.('card-a', { foo: 'bar' });

    expect(originalLoadDynamicComponent).not.toHaveBeenCalled();
    expect(runtimeCache.cachedActions).toEqual([
      {
        type: 'globalThisMethod',
        data: {
          type: 'loadDynamicComponent',
          args: ['card-a', { foo: 'bar' }],
        },
      },
    ]);

    runtimeCache.loaded = true;
    cleanup();

    expect(originalLoadDynamicComponent).toHaveBeenCalledTimes(1);
    expect(originalLoadDynamicComponent).toHaveBeenCalledWith('card-a', {
      foo: 'bar',
    });

    sandbox.loadDynamicComponent?.('card-b');

    expect(originalLoadDynamicComponent).toHaveBeenCalledTimes(2);
    expect(originalLoadDynamicComponent).toHaveBeenLastCalledWith('card-b');
  });

  it('flushes matching buffered loadDynamicComponent before QueryComponent callback while keeping unrelated calls buffered', () => {
    const exportsMap = new Map<string, { default: string }>();
    const order: string[] = [];
    const pendingNativeCallbacks: Array<(result: unknown) => void> = [];

    const originalLoadDynamicComponent = rstest.fn(
      (_app: unknown, url: unknown) => {
        const key = String(url);
        order.push(`loadDynamicComponent:${key}`);
        exportsMap.set(key, { default: `Comp:${key}` });
      },
    );
    const originalQueryComponent = rstest.fn(
      (source: string, cb: (result: unknown) => void) => {
        order.push(`QueryComponent:${source}`);
        pendingNativeCallbacks.push(cb);
      },
    );

    const { runtimeCache, sandbox } = createRuntimeSandbox({
      loadDynamicComponent: originalLoadDynamicComponent,
      queryComponent: originalQueryComponent,
    });

    runtimeCache.loaded = false;
    runtimeCache.cachedActions = [];

    const cleanup = getSetupItem(runtimeCache, 'globalThis').setup();

    // Unrelated dynamic component triggered early by MTS stays buffered until onLoaded
    sandbox.loadDynamicComponent?.(sandbox.lynx.getApp(), 'other.template.js');
    expect(originalLoadDynamicComponent).not.toHaveBeenCalled();

    let resolvedExports: { default: string } | undefined;
    const userCallback = rstest.fn((result: unknown) => {
      const { code, detail } = result as {
        code: number;
        detail: { schema: string };
      };
      order.push(`callback:${detail.schema}`);
      if (code === 0) {
        resolvedExports = exportsMap.get(detail.schema);
      }
    });

    // QueryComponent forwards immediately so native can start loading/decoding
    sandbox.lynx.QueryComponent?.('lazy.template.js', userCallback);
    expect(originalQueryComponent).toHaveBeenCalledTimes(1);

    // Native finishes before startup settles: __OnDynamicJSSourcePrepared buffers
    // loadDynamicComponent, then QueryComponent's callback fires and flushes only
    // the matching component before running userCallback.
    sandbox.loadDynamicComponent?.(sandbox.lynx.getApp(), 'lazy.template.js');
    expect(originalLoadDynamicComponent).not.toHaveBeenCalled();

    pendingNativeCallbacks[0]?.({
      code: 0,
      detail: { schema: 'lazy.template.js' },
    });

    expect(userCallback).toHaveBeenCalledTimes(1);
    expect(resolvedExports).toEqual({ default: 'Comp:lazy.template.js' });
    expect(order).toEqual([
      'QueryComponent:lazy.template.js',
      'loadDynamicComponent:lazy.template.js',
      'callback:lazy.template.js',
    ]);

    // Startup settles: unrelated buffered component replays once, and the
    // already-flushed component is not replayed a second time.
    runtimeCache.loaded = true;
    cleanup();

    expect(sandbox.lynx.QueryComponent).toBe(originalQueryComponent);
    expect(order).toEqual([
      'QueryComponent:lazy.template.js',
      'loadDynamicComponent:lazy.template.js',
      'callback:lazy.template.js',
      'loadDynamicComponent:other.template.js',
    ]);
  });

  it('preserves synchronous __hasReady QueryComponent fast path while flushing buffered loadDynamicComponent', () => {
    const exportsMap = new Map<string, string>();
    const order: string[] = [];

    const originalLoadDynamicComponent = rstest.fn(
      (_app: unknown, url: unknown) => {
        const key = String(url);
        order.push(`loadDynamicComponent:${key}`);
        exportsMap.set(key, 'ReadyComp');
      },
    );

    // Mirrors lynx-core's QueryComponent fast-path when result.__hasReady === true:
    // synchronously calls globalThis.loadDynamicComponent then invokes callback.
    const sandboxRef: { current?: RuntimeSandbox } = {};
    const originalQueryComponent = rstest.fn(
      (source: string, cb: (result: unknown) => void) => {
        sandboxRef.current?.loadDynamicComponent?.(
          sandboxRef.current.lynx.getApp(),
          source,
        );
        cb({ code: 0, detail: { schema: source } });
      },
    );

    const { runtimeCache, sandbox } = createRuntimeSandbox({
      loadDynamicComponent: originalLoadDynamicComponent,
      queryComponent: originalQueryComponent,
    });
    sandboxRef.current = sandbox;

    runtimeCache.loaded = false;
    runtimeCache.cachedActions = [];

    const cleanup = getSetupItem(runtimeCache, 'globalThis').setup();

    let resolved: string | undefined;
    sandbox.lynx.QueryComponent?.('ready.template.js', (res) => {
      const { detail } = res as { detail: { schema: string } };
      order.push(`callback:${detail.schema}`);
      resolved = exportsMap.get(detail.schema);
    });

    // Resolved synchronously during QueryComponent (no wait for onLoaded)
    expect(resolved).toBe('ReadyComp');
    expect(order).toEqual([
      'loadDynamicComponent:ready.template.js',
      'callback:ready.template.js',
    ]);

    runtimeCache.loaded = true;
    cleanup();

    // Not replayed a second time during cleanup
    expect(originalLoadDynamicComponent).toHaveBeenCalledTimes(1);
  });

  it('does not deadlock top-level awaited QueryComponent imports on success or failure', async () => {
    const exportsMap = new Map<string, string>();
    const pendingNativeCallbacks: Array<{
      source: string;
      cb: (result: unknown) => void;
    }> = [];

    const originalLoadDynamicComponent = rstest.fn(
      (_app: unknown, url: unknown) => {
        exportsMap.set(String(url), 'AwaitedComp');
      },
    );
    const originalQueryComponent = rstest.fn(
      (source: string, cb: (result: unknown) => void) => {
        pendingNativeCallbacks.push({ source, cb });
      },
    );

    const { runtimeCache, sandbox } = createRuntimeSandbox({
      loadDynamicComponent: originalLoadDynamicComponent,
      queryComponent: originalQueryComponent,
    });

    runtimeCache.loaded = false;
    runtimeCache.cachedActions = [];

    const cleanup = getSetupItem(runtimeCache, 'globalThis').setup();

    // Simulates an async entry with top-level await on two component imports
    // (one succeeding, one failing) where onLoaded() only runs in .finally().
    const queryAsPromise = (url: string) =>
      new Promise<string>((resolve, reject) => {
        sandbox.lynx.QueryComponent?.(url, (res) => {
          const { code, detail } = res as {
            code: number;
            detail: { schema: string };
          };
          if (code === 0) {
            const mod = exportsMap.get(detail.schema);
            if (mod) {
              resolve(mod);
              return;
            }
          }
          reject(new Error(`failed:${detail.schema}:${code}`));
        });
      });

    const startup = (async () => {
      const ok = await queryAsPromise('ok.template.js');
      const errMsg = await queryAsPromise('fail.template.js').catch(
        (e: Error) => e.message,
      );
      return { ok, errMsg };
    })().finally(() => {
      runtimeCache.loaded = true;
      cleanup();
    });

    // Deliver first (success) while startup is still pending and loaded === false
    expect(runtimeCache.loaded).toBe(false);
    sandbox.loadDynamicComponent?.(sandbox.lynx.getApp(), 'ok.template.js');
    pendingNativeCallbacks[0]?.cb({
      code: 0,
      detail: { schema: 'ok.template.js' },
    });

    await Promise.resolve();
    await Promise.resolve();

    // Deliver second (failure) while startup is still pending and loaded === false
    expect(runtimeCache.loaded).toBe(false);
    pendingNativeCallbacks[1]?.cb({
      code: -1,
      detail: { schema: 'fail.template.js' },
    });

    await expect(startup).resolves.toEqual({
      ok: 'AwaitedComp',
      errMsg: 'failed:fail.template.js:-1',
    });
    expect(runtimeCache.loaded).toBe(true);
    expect(sandbox.lynx.QueryComponent).toBe(originalQueryComponent);
  });

  it('passes through QueryComponent callbacks that arrive after startup settles', () => {
    let pendingCb: ((result: unknown) => void) | undefined;
    const originalQueryComponent = rstest.fn(
      (_source: string, cb: (result: unknown) => void) => {
        pendingCb = cb;
      },
    );

    const { runtimeCache, sandbox } = createRuntimeSandbox({
      loadDynamicComponent: rstest.fn(),
      queryComponent: originalQueryComponent,
    });

    runtimeCache.loaded = false;
    runtimeCache.cachedActions = [];

    const cleanup = getSetupItem(runtimeCache, 'globalThis').setup();

    const userCallback = rstest.fn();
    sandbox.lynx.QueryComponent?.('slow.template.js', userCallback);

    runtimeCache.loaded = true;
    cleanup();
    runtimeCache.cachedActions = [];

    // Response arrives after onLoaded() — passes straight through without buffering
    pendingCb?.({ code: 0, detail: { schema: 'slow.template.js' } });

    expect(userCallback).toHaveBeenCalledTimes(1);
    expect(userCallback).toHaveBeenCalledWith({
      code: 0,
      detail: { schema: 'slow.template.js' },
    });
    expect(runtimeCache.cachedActions).toEqual([]);
  });

  it('falls back to lynx.getNativeLynx().QueryComponent when lynx.QueryComponent is absent', () => {
    let pendingCb: ((result: unknown) => void) | undefined;
    const nativeQueryComponent = rstest.fn(
      (_source: string, cb: (result: unknown) => void) => {
        pendingCb = cb;
      },
    );
    const order: string[] = [];
    const originalLoadDynamicComponent = rstest.fn(() => {
      order.push('loadDynamicComponent');
    });

    const { runtimeCache, sandbox } = createRuntimeSandbox({
      loadDynamicComponent: originalLoadDynamicComponent,
      nativeQueryComponent,
    });

    runtimeCache.loaded = false;
    runtimeCache.cachedActions = [];

    const cleanup = getSetupItem(runtimeCache, 'globalThis').setup();
    const nativeLynx = sandbox.lynx.getNativeLynx?.();
    const userCallback = rstest.fn(() => {
      order.push('callback');
    });

    nativeLynx?.QueryComponent?.('native.template.js', userCallback);
    sandbox.loadDynamicComponent?.(sandbox.lynx.getApp(), 'native.template.js');
    pendingCb?.({ code: 0, detail: { schema: 'native.template.js' } });

    expect(order).toEqual(['loadDynamicComponent', 'callback']);

    runtimeCache.loaded = true;
    cleanup();

    expect(nativeLynx?.QueryComponent).toBe(nativeQueryComponent);
    expect(originalLoadDynamicComponent).toHaveBeenCalledTimes(1);
  });

  it('still invokes QueryComponent callback if flushed loadDynamicComponent throws', () => {
    let pendingCb: ((result: unknown) => void) | undefined;
    const originalQueryComponent = rstest.fn(
      (_source: string, cb: (result: unknown) => void) => {
        pendingCb = cb;
      },
    );
    const loadError = new Error('load failed');
    const originalLoadDynamicComponent = rstest.fn(() => {
      throw loadError;
    });

    const { runtimeCache, sandbox } = createRuntimeSandbox({
      loadDynamicComponent: originalLoadDynamicComponent,
      queryComponent: originalQueryComponent,
    });

    runtimeCache.loaded = false;
    runtimeCache.cachedActions = [];

    const cleanup = getSetupItem(runtimeCache, 'globalThis').setup();
    const userCallback = rstest.fn();

    sandbox.lynx.QueryComponent?.('broken.template.js', userCallback);
    sandbox.loadDynamicComponent?.(sandbox.lynx.getApp(), 'broken.template.js');
    expect(() =>
      pendingCb?.({ code: 0, detail: { schema: 'broken.template.js' } })
    ).toThrow(loadError);

    expect(userCallback).toHaveBeenCalledTimes(1);

    runtimeCache.loaded = true;
    cleanup();

    expect(sandbox.lynx.QueryComponent).toBe(originalQueryComponent);
    expect(originalLoadDynamicComponent).toHaveBeenCalledTimes(1);
  });

  it('caches renderPage and replays it against the real one on the main thread', () => {
    const { runtimeCache, sandbox } = createRuntimeSandbox({
      isMainThread: true,
    });

    expect(runtimeCache.setupList.map(item => item.name)).toEqual([
      'renderPage',
      'processData',
    ]);

    runtimeCache.loaded = false;
    runtimeCache.cachedActions = [];

    // Native's first-screen call arrives before ReactLynx installs the real
    // `renderPage`, so it is cached rather than lost.
    const cleanup = getSetupItem(runtimeCache, 'renderPage').setup();
    sandbox.renderPage?.({ initData: 1 });

    expect(runtimeCache.cachedActions).toEqual([
      {
        type: 'renderPage',
        data: {
          args: [{ initData: 1 }],
        },
      },
    ]);

    // ReactLynx has since installed the real `renderPage`; the cached call is
    // replayed against it once startup settles.
    const realRenderPage = rstest.fn();
    sandbox.renderPage = realRenderPage;
    // Registration must not let a later native call bypass the startup cache.
    sandbox.renderPage?.({ initData: 2 });
    expect(realRenderPage).not.toHaveBeenCalled();
    expect(runtimeCache.cachedActions).toHaveLength(2);
    runtimeCache.loaded = true;
    cleanup();

    expect(realRenderPage).toHaveBeenCalledTimes(2);
    expect(realRenderPage).toHaveBeenNthCalledWith(1, { initData: 1 });
    expect(realRenderPage).toHaveBeenNthCalledWith(2, { initData: 2 });
    expect(sandbox.renderPage).toBe(realRenderPage);
  });

  it('replays global props around the first render in arrival order', () => {
    const { runtimeCache, sandbox } = createRuntimeSandbox({
      isMainThread: true,
    });
    const calls: unknown[] = [];
    sandbox.__FlushElementTree = () => calls.push('flush');
    runtimeCache.cachedActions = [];
    const cleanup = getSetupItem(runtimeCache, 'renderPage').setup();
    sandbox.updateGlobalProps?.({ theme: 'light' }, { id: 1 });
    sandbox.renderPage?.('page');
    const update = (...args: unknown[]) => calls.push(args);
    const rebind = rstest.fn();
    sandbox.updateGlobalProps = Object.assign(update, {
      __lynxRebindHost: rebind,
    });
    sandbox.renderPage = value => calls.push(value);
    sandbox.updateGlobalProps?.({ theme: 'dark' });
    expect(rebind).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([]);
    runtimeCache.loaded = true;
    cleanup();
    expect(calls).toEqual([[{ theme: 'light' }, { id: 1 }], 'page', 'flush', [{
      theme: 'dark',
    }]]);
    expect(sandbox.updateGlobalProps).toBe(update);
  });

  it('hands off early global props to Engine listeners and restores live delivery', () => {
    const { runtimeCache, sandbox } = createRuntimeSandbox({
      isMainThread: true,
    });
    const engine = new EventTarget();
    sandbox.lynx.getEngine = () => engine;
    runtimeCache.cachedActions = [];
    const cleanup = getSetupItem(runtimeCache, 'renderPage').setup();
    sandbox.updateGlobalProps?.('early');
    const calls: unknown[] = [];
    const listener = (event: Event) =>
      calls.push((event as MessageEvent<unknown>).data);
    engine.addEventListener('__UpdateGlobalProps', listener);
    engine.addEventListener('__RenderPage', listener);
    engine.dispatchEvent(new MessageEvent('__RenderPage', { data: ['page'] }));
    engine.dispatchEvent(
      new MessageEvent('__UpdateGlobalProps', { data: ['next'] }),
    );
    expect(calls).toEqual([]);
    runtimeCache.loaded = true;
    cleanup();
    engine.dispatchEvent(
      new MessageEvent('__UpdateGlobalProps', { data: ['live'] }),
    );
    expect(calls).toEqual([['early'], ['page'], ['next'], ['live']]);
  });

  it('gates Engine renders and flushes once per input across both host entrypoints', () => {
    const { runtimeCache, sandbox } = createRuntimeSandbox({
      isMainThread: true,
    });
    const engine = new EventTarget();
    sandbox.lynx.getEngine = () => engine;
    const calls: string[] = [];
    sandbox.__FlushElementTree = () => calls.push('flush');
    runtimeCache.cachedActions = [];
    const cleanup = getSetupItem(runtimeCache, 'renderPage').setup();
    sandbox.renderPage?.('early');
    sandbox.renderPage = data => calls.push('global:' + String(data));

    const render = (event: Event) =>
      calls.push('engine:' + (event as MessageEvent<string>).data);
    const other = (event: Event) =>
      calls.push('other:' + (event as MessageEvent<string>).data);
    const update = rstest.fn();
    engine.addEventListener('__UpdatePage', update);
    engine.dispatchEvent(new Event('__UpdatePage'));
    expect(update).toHaveBeenCalledTimes(1);

    const removed = (event: Event) =>
      calls.push('removed:' + (event as MessageEvent<string>).data);
    engine.addEventListener('__RenderPage', render);
    engine.addEventListener('__RenderPage', removed);
    engine.addEventListener('__RenderPage', other);
    engine.addEventListener('__RenderPage', other);
    engine.dispatchEvent(new MessageEvent('__RenderPage', { data: 'first' }));
    engine.removeEventListener('__RenderPage', removed);
    engine.dispatchEvent(new MessageEvent('__RenderPage', { data: 'second' }));
    expect(calls).toEqual([]);

    runtimeCache.loaded = true;
    cleanup();
    expect(calls).toEqual([
      'global:early',
      'flush',
      'engine:first',
      'other:first',
      'flush',
      'engine:second',
      'other:second',
      'flush',
    ]);
    expect(Object.hasOwn(engine, 'addEventListener')).toBe(false);
    expect(Object.hasOwn(engine, 'removeEventListener')).toBe(false);
    engine.removeEventListener('__RenderPage', render);
    engine.dispatchEvent(new MessageEvent('__RenderPage', { data: 'live' }));
    expect(calls.at(-1)).toBe('other:live');
    expect(calls).toHaveLength(9);
  });

  it('replays early global renderPage to Engine listeners when no global renderPage is installed, and skips cleanly when unhandled', () => {
    const { runtimeCache, sandbox } = createRuntimeSandbox({
      isMainThread: true,
    });
    const engine = new EventTarget();
    sandbox.lynx.getEngine = () => engine;
    const flush = rstest.fn();
    sandbox.__FlushElementTree = flush;
    runtimeCache.cachedActions = [];

    const cleanup = getSetupItem(runtimeCache, 'renderPage').setup();
    sandbox.renderPage?.({ count: 1 }, { isHydrate: false });

    const received: unknown[] = [];
    const listener = (event: Event) => {
      received.push(event);
    };
    engine.addEventListener('__RenderPage', listener);

    runtimeCache.loaded = true;
    cleanup();

    expect(received).toEqual([
      {
        type: '__RenderPage',
        data: [{ count: 1 }, { isHydrate: false }],
        origin: 'Engine',
      },
    ]);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(sandbox.renderPage).toBeUndefined();

    // When neither globalThis.renderPage nor any Engine listener is installed,
    // replaying an early renderPage call skips without throwing or flushing.
    const unhandled = createRuntimeSandbox({ isMainThread: true });
    const unhandledFlush = rstest.fn();
    unhandled.sandbox.__FlushElementTree = unhandledFlush;
    unhandled.runtimeCache.cachedActions = [];
    const cleanupUnhandled = getSetupItem(
      unhandled.runtimeCache,
      'renderPage',
    ).setup();
    unhandled.sandbox.renderPage?.({ count: 2 });
    unhandled.runtimeCache.loaded = true;
    expect(cleanupUnhandled).not.toThrow();
    expect(unhandledFlush).not.toHaveBeenCalled();
  });

  it('passes processData through synchronously on the main thread', () => {
    const { runtimeCache, sandbox } = createRuntimeSandbox({
      isMainThread: true,
    });

    const cleanup = getSetupItem(runtimeCache, 'processData').setup();

    // Unlike `renderPage`, `processData` must return synchronously, so it is a
    // passthrough while the async ReactLynx runtime is still loading.
    expect(sandbox.processData?.({ x: 2 })).toEqual({ x: 2 });

    cleanup();
  });
});
