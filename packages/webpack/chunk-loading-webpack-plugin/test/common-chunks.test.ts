// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { runInNewContext } from 'node:vm';

import { rspack } from '@rspack/core';
import { expect, it, rstest } from '@rstest/core';

import { JavaScriptRuntimeModule } from '../src/runtime/JavaScriptRuntimeModule.js';

function createLoader(
  mainThread: boolean,
  inline = false,
  defer = false,
  initial?: number[],
) {
  let code = 0;
  const response = () => ({ code, url: 'resolved.bundle' });
  const wait = rstest.fn(response);
  const fetchBundle = rstest.fn(() => ({
    wait,
    then(resolve: (value: ReturnType<typeof response>) => void) {
      resolve(response());
    },
  }));
  const evaluate = rstest.fn(() => ({
    ids: [42],
    modules: { shared: () => 'loaded' },
  }));
  const loadScript = rstest.fn(() => mainThread ? evaluate : evaluate());
  const runtime = {
    p: '/assets/',
    o: Object.hasOwn,
    m: {} as Record<string, () => string>,
    f: {},
    e: undefined as unknown as (id: number) => Promise<unknown>,
    C: undefined as unknown as (chunk: object) => void,
  };
  runInNewContext(
    [
      'var installedChunks = {};',
      JavaScriptRuntimeModule.generateInstallChunkRuntime(
        rspack,
        false,
        mainThread,
      ),
      JavaScriptRuntimeModule.generateChunkLoadingRuntime(
        rspack,
        'true',
        true,
        mainThread,
      ),
    ].join('\n'),
    {
      __webpack_require__: runtime,
      globDynamicComponentEntry: 'host',
      lynx: {
        getCustomSectionSync: () => ({
          chunks: {
            42: inline ? ['shared'] : ['shared', 'shared.bundle', defer],
            43: ['vendor', 'vendor.bundle'],
          },
          dependencies: { page: [42] },
          initial,
        }),
        fetchBundle,
        loadScript,
      },
    },
  );
  return {
    runtime,
    fetchBundle,
    wait,
    loadScript,
    evaluate,
    setCode: (value: number) => {
      code = value;
    },
  };
}

it('installs shared factories synchronously before main-thread lazy preparation', () => {
  const { runtime, fetchBundle, wait, loadScript, evaluate } = createLoader(
    true,
  );
  runtime.C({
    ids: ['page'],
    modules: {},
    runtime: () => expect(runtime.m['shared']!()).toBe('loaded'),
  });
  void runtime.e(42);
  expect(fetchBundle).toHaveBeenCalledExactlyOnceWith(
    '/assets/shared.bundle',
    {},
  );
  expect(wait).toHaveBeenCalledExactlyOnceWith(5);
  expect(loadScript).toHaveBeenCalledExactlyOnceWith('shared', {
    bundleName: 'resolved.bundle',
  });
  expect(evaluate).toHaveBeenCalledExactlyOnceWith('host');
});

it('shares background requests, rejects failures and allows a retry', async () => {
  const { runtime, fetchBundle, wait, loadScript, setCode } = createLoader(
    false,
  );
  setCode(-2);
  await expect(runtime.e(42)).rejects.toThrow('shared.bundle');
  expect(loadScript).not.toHaveBeenCalled();
  setCode(0);
  await Promise.all([runtime.e(42), runtime.e(42)]);
  await runtime.e(42);
  expect(fetchBundle).toHaveBeenCalledTimes(2);
  expect(wait).not.toHaveBeenCalled();
  expect(loadScript).toHaveBeenCalledExactlyOnceWith('shared', {
    bundleName: 'resolved.bundle',
  });
  expect(runtime.m['shared']!()).toBe('loaded');
});

it('starts external startup requests before the first main-thread wait', () => {
  const { runtime, fetchBundle, wait } = createLoader(true, false, false, [
    42,
    43,
  ]);
  expect(fetchBundle.mock.calls).toEqual([
    ['/assets/shared.bundle', {}],
    ['/assets/vendor.bundle', {}],
  ]);
  expect(wait).not.toHaveBeenCalled();
  void runtime.e(42);
  expect(wait).toHaveBeenCalledTimes(1);
  expect(fetchBundle).toHaveBeenCalledTimes(2);
});

it('stops main-thread startup on timeout before reading the section', () => {
  const { runtime, setCode, loadScript } = createLoader(true);
  setCode(-2);
  expect(() => runtime.e(42)).toThrow('shared.bundle');
  expect(loadScript).not.toHaveBeenCalled();
});

it.each([false, true])(
  'loads an inline section without fetching (main thread %s)',
  async mainThread => {
    const { runtime, fetchBundle, loadScript } = createLoader(mainThread, true);
    await runtime.e(42);
    expect(fetchBundle).not.toHaveBeenCalled();
    expect(loadScript).toHaveBeenCalledExactlyOnceWith('shared', {});
    expect(runtime.m['shared']!()).toBe('loaded');
  },
);

it('prefetches shared code without blocking on an async main-thread import', () => {
  const { runtime, wait, fetchBundle, loadScript } = createLoader(
    true,
    false,
    true,
  );
  void runtime.e(42);
  void runtime.e(42);
  expect(wait).not.toHaveBeenCalled();
  expect(loadScript).not.toHaveBeenCalled();
  runtime.C({ ids: ['page'], modules: {} });
  expect(fetchBundle).toHaveBeenCalledTimes(1);
  expect(wait).toHaveBeenCalledExactlyOnceWith(5);
  expect(runtime.m['shared']!()).toBe('loaded');
});
