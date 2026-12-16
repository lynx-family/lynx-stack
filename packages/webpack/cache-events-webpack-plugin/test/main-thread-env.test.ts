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

it('isolates startup failure cleanup to the preloaded entry', async () => {
  const entry =
    'data:text/javascript,updateGlobalProps("early"); throw failure;';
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
    const failure = new Error('startup failed');
    for (const name of ['plain', 'preload']) {
      const updateGlobalProps = rstest.fn();
      const context = vm.createContext({
        lynx: {},
        updateGlobalProps,
        failure,
      });
      const asset = stats?.compilation.getAsset(`${name}__main-thread.js`);
      expect(() => {
        vm.runInContext(asset!.source.source().toString(), context);
      }).toThrow(failure);
      expect(updateGlobalProps).toHaveBeenCalledTimes(name === 'plain' ? 1 : 0);
      expect(context['updateGlobalProps']).toBe(updateGlobalProps);
    }
  } finally {
    await promisify(compiler.close.bind(compiler))();
  }
});
