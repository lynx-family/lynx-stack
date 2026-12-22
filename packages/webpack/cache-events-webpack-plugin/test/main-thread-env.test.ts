// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { promisify } from 'node:util';
import vm from 'node:vm';

import { rspack } from '@rspack/core';
import { describe, expect, it, rstest } from '@rstest/core';

import { RuntimeGlobals as LynxRuntimeGlobals } from '@lynx-js/webpack-runtime-globals';

import { LynxCacheEventsPlugin } from '../src/LynxCacheEventsPlugin.js';
import { createLynxCacheEventsRuntimeModule } from '../src/LynxCacheEventsRuntimeModule.js';
import { createLynxCacheEventsSetupListRuntimeModule } from '../src/LynxCacheEventsSetupListRuntimeModule.js';

function createContext(
  isMainThread: boolean,
  globals: Record<string, unknown>,
) {
  const Module = createLynxCacheEventsSetupListRuntimeModule(rspack);
  const module = new Module(list => list, isMainThread);
  Object.assign(module, { compilation: { compiler: { webpack: rspack } } });
  const context = vm.createContext({ __webpack_require__: {}, ...globals });
  vm.runInContext(module.generate()!, context);
  return context;
}

function setupStartup(start: () => unknown) {
  const renderPage = rstest.fn();
  const context = createContext(true, { lynx: {}, renderPage });
  const RuntimeModule = createLynxCacheEventsRuntimeModule(rspack);
  const runtimeModule = new RuntimeModule();
  Object.assign(runtimeModule, {
    compilation: { compiler: { webpack: rspack } },
  });
  const runtime = context['__webpack_require__'] as { x: () => unknown };
  runtime.x = start;
  vm.runInContext(runtimeModule.generate()!, context);
  vm.runInContext('renderPage("early")', context);
  expect(renderPage).not.toHaveBeenCalled();
  return { startEntry: runtime.x, renderPage, context };
}

describe('startup return values', () => {
  it('replays immediately and preserves synchronous exports', () => {
    const exports = {};
    const { startEntry, renderPage } = setupStartup(() => exports);
    expect(startEntry()).toBe(exports);
    expect(renderPage).toHaveBeenCalledWith('early');
  });

  it('releases the cache and propagates the original synchronous error even if replay throws', () => {
    const failure = new Error('entry failed');
    const { startEntry, renderPage, context } = setupStartup(() => {
      throw failure;
    });
    renderPage.mockImplementationOnce(() => {
      throw new Error('replay failed');
    });
    expect(startEntry).toThrow(failure);
    expect(renderPage).toHaveBeenCalledWith('early');
    expect(context['renderPage']).toBe(renderPage);
    expect(vm.runInContext('__webpack_require__.lynx_ce', context))
      .toMatchObject({
        loaded: true,
        cachedActions: [],
        setupList: [],
      });
    vm.runInContext('renderPage("live")', context);
    expect(renderPage).toHaveBeenLastCalledWith('live');
  });

  it('retains finally semantics for a rejected startup', async () => {
    const failure = new Error('entry failed');
    const { startEntry, renderPage } = setupStartup(() =>
      Promise.reject(failure)
    );
    await expect(startEntry()).rejects.toBe(failure);
    expect(renderPage).toHaveBeenCalledWith('early');
  });

  it('waits for thenables without a finally method', async () => {
    const { startEntry, renderPage } = setupStartup(() => ({
      then(resolve: (value: number) => void) {
        resolve(42);
      },
    }));
    const result = startEntry();
    expect(renderPage).not.toHaveBeenCalled();
    await expect(result).resolves.toBe(42);
    expect(renderPage).toHaveBeenCalledTimes(1);
  });
});

describe('main-thread environment before async startup', () => {
  it('restores Engine listeners and clears startup caches even if a replayed first screen throws', async () => {
    const engine = new EventTarget();
    const context = createContext(true, {
      lynx: { getEngine: () => engine },
    });
    const RuntimeModule = createLynxCacheEventsRuntimeModule(rspack);
    const runtimeModule = new RuntimeModule();
    Object.assign(runtimeModule, {
      compilation: { compiler: { webpack: rspack } },
    });

    let resolveStartup!: () => void;
    const startupPromise = new Promise<void>(resolve => {
      resolveStartup = resolve;
    });
    const webpackRequire = context['__webpack_require__'] as {
      x?: () => Promise<void>;
      lynx_ce?: { cachedActions: unknown[]; setupList: unknown[] };
    };
    webpackRequire.x = () => startupPromise;
    vm.runInContext(runtimeModule.generate()!, context);

    const failure = new Error('render failed');
    const failRender = rstest.fn(() => {
      throw failure;
    });
    engine.addEventListener('__RenderPage', failRender);
    engine.dispatchEvent(new MessageEvent('__RenderPage', { data: ['init'] }));

    const settled = webpackRequire.x();
    resolveStartup();
    await expect(settled).rejects.toBe(failure);

    expect(failRender).toHaveBeenCalledTimes(1);
    expect(Object.hasOwn(engine, 'addEventListener')).toBe(false);
    expect(webpackRequire.lynx_ce?.cachedActions).toEqual([]);
    expect(webpackRequire.lynx_ce?.setupList).toEqual([]);

    engine.removeEventListener('__RenderPage', failRender);
    engine.dispatchEvent(new MessageEvent('__RenderPage', { data: ['live'] }));
    expect(failRender).toHaveBeenCalledTimes(1);
  });

  it('allows ordinary dependencies to read compatibility globals before ReactLynx loads', () => {
    const systemInfo = { platform: 'Android' };
    const context = createContext(true, { lynx: { SystemInfo: systemInfo } });

    // These free identifiers are read by synchronous dependencies while the
    // async ReactLynx external is still pending.
    expect(vm.runInContext('SystemInfo?.platform', context)).toBe('Android');
    expect(vm.runInContext('NativeModules?.hybridMonitor', context))
      .toBeUndefined();
    expect(context['SystemInfo']).toBe(systemInfo);
    expect(vm.runInContext('"NativeModules" in globalThis', context)).toBe(
      true,
    );
  });

  it('declares NativeModules without installing a main-thread native bridge', () => {
    const context = createContext(true, { lynx: {} });
    expect(vm.runInContext('NativeModules?.hybridMonitor', context))
      .toBeUndefined();
    expect(vm.runInContext('"NativeModules" in globalThis', context)).toBe(
      true,
    );
  });

  it('uses an empty SystemInfo when the host does not provide one', () => {
    const context = createContext(true, { lynx: {} });
    expect(vm.runInContext('SystemInfo?.platform', context)).toBeUndefined();
    expect(context['SystemInfo']).toEqual({});
  });

  it('preserves an existing NativeModules object', () => {
    const nativeModules = { hybridMonitor: {} };
    const context = createContext(true, {
      lynx: {},
      NativeModules: nativeModules,
    });
    expect(context['NativeModules']).toBe(nativeModules);
  });

  it('does not change background globals or its native bridge', () => {
    const systemInfo = { platform: 'background' };
    const nativeModules = { hybridMonitor: {} };
    const context = createContext(false, {
      lynx: { SystemInfo: { platform: 'Android' } },
      SystemInfo: systemInfo,
      NativeModules: nativeModules,
    });
    expect(context['SystemInfo']).toBe(systemInfo);
    expect(context['NativeModules']).toBe(nativeModules);

    const withoutGlobals = createContext(false, { lynx: {} });
    expect(vm.runInContext('"SystemInfo" in globalThis', withoutGlobals)).toBe(
      false,
    );
    expect(vm.runInContext('"NativeModules" in globalThis', withoutGlobals))
      .toBe(false);
  });
});

it('only defers synchronous rendering for the preloaded entry', async () => {
  const entry = 'data:text/javascript,renderPage("early"); mark();';
  const compiler = rspack({
    mode: 'development',
    devtool: false,
    entry: {
      'plain__main-thread': entry,
      'preload__main-thread': entry,
    },
    output: {
      chunkLoading: 'lynx',
      enabledChunkLoadingTypes: [],
      publicPath: '',
    },
    plugins: [new LynxCacheEventsPlugin()],
  });

  // Both entries have startup. Only one can wait for external namespaces.
  compiler.hooks.thisCompilation.tap('Startup', compilation => {
    compilation.hooks.additionalTreeRuntimeRequirements.tap(
      'Startup',
      (_, set) => {
        set.add(rspack.RuntimeGlobals.startup);
      },
    );
    compilation.hooks.runtimeRequirementInTree.for(
      rspack.RuntimeGlobals.startup,
    )
      .tap('Startup', (chunk, set) => {
        if (chunk.name === 'preload__main-thread') {
          set.add(LynxRuntimeGlobals.lynxStartupPreload);
        }
      });
  });
  compiler.hooks.shouldEmit.tap('Startup', () => false);
  try {
    const stats = await promisify(compiler.run.bind(compiler))();
    expect(stats?.hasErrors()).toBe(false);
    for (const name of ['plain', 'preload']) {
      const calls: string[] = [];
      const renderPage = rstest.fn(() => calls.push('render'));
      const context = vm.createContext({
        lynx: {},
        renderPage,
        mark: () => calls.push('entry'),
      });
      const asset = stats?.compilation.getAsset(`${name}__main-thread.js`);
      vm.runInContext(asset!.source.source().toString(), context);
      expect(calls).toEqual(
        name === 'plain' ? ['render', 'entry'] : ['entry', 'render'],
      );
      expect(context['renderPage']).toBe(renderPage);
    }
  } finally {
    await promisify(compiler.close.bind(compiler))();
  }
});
