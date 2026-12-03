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

interface RuntimeSandbox {
  __webpack_require__: {
    lynx_ce?: RuntimeCache;
  };
  lynx: { getApp: () => TtMethods; getEngine?: () => EventTarget };
  __FlushElementTree?: () => void;
  loadDynamicComponent?: (...args: unknown[]) => unknown;
  renderPage?: (...args: unknown[]) => unknown;
  processData?: (data: unknown) => unknown;
}

function createRuntimeSandbox(options: {
  tt?: TtMethods;
  loadDynamicComponent?: (...args: unknown[]) => unknown;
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
  const sandbox: RuntimeSandbox = {
    __webpack_require__: {},
    lynx: { getApp: () => app },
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

  it('restores inherited and locked App properties without changing their descriptors', () => {
    const inherited = rstest.fn();
    const locked = rstest.fn();
    const tt = Object.create({ publishEvent: inherited }) as {
      publishEvent: () => void;
      updateCardData: () => void;
      onAppReload: () => void;
    };
    Object.defineProperty(tt, 'updateCardData', {
      value: locked,
      writable: true,
    });
    Object.defineProperty(tt, 'onAppReload', { value: locked });
    const { runtimeCache } = createRuntimeSandbox({ tt });
    runtimeCache.cachedActions = [];
    const cleanup = getSetupItem(runtimeCache, 'ttMethod').setup();
    tt.publishEvent();
    tt.updateCardData();
    expect(locked).not.toHaveBeenCalled();
    expect(tt.onAppReload).toBe(locked);
    runtimeCache.loaded = true;
    cleanup();
    expect(inherited).toHaveBeenCalledTimes(1);
    expect(locked).toHaveBeenCalledTimes(1);
    expect(Object.hasOwn(tt, 'publishEvent')).toBe(false);
    expect(Object.getOwnPropertyDescriptor(tt, 'updateCardData')).toEqual({
      value: locked,
      writable: true,
      configurable: false,
      enumerable: false,
    });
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

    engine.addEventListener('__RenderPage', other);
    engine.dispatchEvent(new MessageEvent('__RenderPage', { data: 'removed' }));
    engine.removeEventListener('__RenderPage', other);
    engine.addEventListener('__RenderPage', render);
    engine.addEventListener('__RenderPage', other);
    engine.dispatchEvent(new MessageEvent('__RenderPage', { data: 'first' }));
    engine.removeEventListener('__RenderPage', other);
    engine.addEventListener('__RenderPage', other);
    engine.addEventListener('__RenderPage', other);
    engine.dispatchEvent(new MessageEvent('__RenderPage', { data: 'second' }));
    expect(calls).toEqual([]);

    runtimeCache.loaded = true;
    cleanup();
    expect(calls).toEqual([
      'global:early',
      'flush',
      'engine:first',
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
    expect(calls).toHaveLength(8);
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

  it('passes non-function Engine __RenderPage listeners through without caching', () => {
    const { runtimeCache, sandbox } = createRuntimeSandbox({
      isMainThread: true,
    });
    const hostAdd = rstest.fn();
    const hostRemove = rstest.fn();
    const engine = {
      addEventListener: hostAdd,
      removeEventListener: hostRemove,
    };
    sandbox.lynx.getEngine = () => engine as unknown as EventTarget;
    runtimeCache.cachedActions = [];

    const cleanup = getSetupItem(runtimeCache, 'renderPage').setup();
    engine.addEventListener('__RenderPage', null);
    engine.removeEventListener('__RenderPage', undefined);

    expect(hostAdd).toHaveBeenCalledTimes(1);
    expect(hostAdd).toHaveBeenCalledWith('__RenderPage', null);
    expect(hostRemove).toHaveBeenCalledTimes(1);
    expect(hostRemove).toHaveBeenCalledWith('__RenderPage', undefined);

    runtimeCache.loaded = true;
    expect(cleanup).not.toThrow();
    expect(engine.addEventListener).toBe(hostAdd);
    expect(engine.removeEventListener).toBe(hostRemove);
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
