/*
 * Copyright 2026 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */

import { MessageChannel } from 'node:worker_threads';

import './jsdom.js';
import { describe, expect, rstest, test } from '@rstest/core';
import { Rpc } from '@lynx-js/web-worker-rpc';

import { createBackgroundLynx } from '../ts/client/background/background-apis/createBackgroundLynx.js';
import { createChunkLoading } from '../ts/client/background/background-apis/createChunkLoading.js';
import { createQueryComponent } from '../ts/client/background/background-apis/createQueryComponent.js';
import { getExecutionSourceURL } from '../ts/client/executionSourceURL.js';
import {
  callLepusMethodEndpoint,
  fetchExternalBundleEndpoint,
} from '../ts/client/endpoints.js';
import type { BundleInitReturnObj, NativeTTObject } from '../ts/types/index.js';
import type { NativeApp } from '../ts/types/NativeApp.js';

test('execution source URLs keep nested section names in one path segment', () => {
  expect(
    getExecutionSourceURL(
      'https://cdn.example.com/remotes/catalog.web.bundle',
      'nested/catalog',
    ),
  ).toBe(
    'https://cdn.example.com/remotes/catalog.web.bundle/nested%2Fcatalog',
  );
});

test('QueryComponent shares an in-flight request', async () => {
  type Result = Parameters<Parameters<NativeApp['queryComponent']>[1]>[0];
  let resolveQuery!: (result: Result) => void;
  const query = rstest.fn(
    () =>
      new Promise<Result>(resolve => {
        resolveQuery = resolve;
      }),
  );
  const queryComponent = createQueryComponent(query);
  const first = rstest.fn();
  const second = rstest.fn();

  queryComponent('shared.bundle', first);
  queryComponent('shared.bundle', second);
  resolveQuery({ code: 0, detail: { schema: 'shared.bundle' } });
  await new Promise(resolve => setTimeout(resolve, 0));

  expect(query).toHaveBeenCalledTimes(1);
  expect(first).toHaveBeenCalledWith({
    code: 0,
    detail: { schema: 'shared.bundle' },
  });
  expect(second).toHaveBeenCalledWith({
    code: 0,
    detail: { schema: 'shared.bundle' },
  });
});

test('background lynx shares an in-flight FetchBundle load', async () => {
  const exports = { ids: ['shared'], modules: {} };
  const fetchBundle = rstest.fn(async (source: string) => ({
    code: 0,
    errorMsg: '',
    url: source,
  }));
  const loadScript = rstest.fn(() => exports);
  const nativeApp = {
    callLepusMethod: (
      _name: string,
      _data: unknown,
      callback: (result: unknown) => void,
    ) => callback(undefined),
    i18nResource: { data: undefined },
    tt: { lynx: { loadScript } },
  } as unknown as NativeApp;
  const rpc = {
    createCall: () => fetchBundle,
  } as unknown as Rpc;
  const { nativeLynx: lynx } = createBackgroundLynx({}, {}, nativeApp, rpc);

  const first = lynx.loadLazyBundle('shared.bundle');
  const second = lynx.loadLazyBundle('shared.bundle');

  await expect(Promise.all([first, second])).resolves.toEqual([
    exports,
    exports,
  ]);
  expect(fetchBundle).toHaveBeenCalledTimes(1);
  expect(loadScript).toHaveBeenCalledTimes(1);
});

test('background lynx loads FetchBundle sections before the app entry', async () => {
  const exports = { ids: ['shared'], modules: {} };
  const fetchBundle = rstest.fn(async (source: string) => ({
    code: 0,
    errorMsg: '',
    url: source,
  }));
  const loadScript = rstest.fn(() => exports);
  const callLepusMethod = rstest.fn(
    (
      _name: string,
      _data: unknown,
      callback: (result: unknown) => void,
    ) => callback(undefined),
  );
  const queryComponent = rstest.fn();
  const nativeApp = {
    callLepusMethod,
    i18nResource: { data: undefined },
    queryComponent,
    tt: { lynx: { loadScript } },
  } as unknown as NativeApp;
  const rpc = {
    createCall: () => fetchBundle,
  } as unknown as Rpc;
  const { nativeLynx: lynx } = createBackgroundLynx({}, {}, nativeApp, rpc);

  await expect(
    (lynx.loadLazyBundle as (
      source: string,
      mode?: string,
      host?: string,
    ) => Promise<unknown>)('shared.bundle', undefined, 'remote-host'),
  ).resolves.toBe(exports);
  expect(fetchBundle).toHaveBeenCalledWith('shared.bundle', {
    isLazyBundle: true,
  });
  expect(loadScript).toHaveBeenCalledWith('background', {
    bundleName: 'shared.bundle',
  });
  expect(callLepusMethod).toHaveBeenCalledWith(
    'rLynxPrepareLazyBundleMTS',
    { url: 'shared.bundle', host: 'remote-host' },
    expect.any(Function),
  );
  expect(queryComponent).not.toHaveBeenCalled();
});

test('background lynx retries a lazy bundle after section execution throws', async () => {
  const exports = { ids: ['shared'], modules: {} };
  const fetchBundle = rstest.fn(async (source: string) => ({
    code: 0,
    errorMsg: '',
    url: source,
  }));
  const loadScript = rstest.fn()
    .mockImplementationOnce(() => {
      throw new Error('load failed');
    })
    .mockReturnValue(exports);
  const nativeApp = {
    callLepusMethod: (
      _name: string,
      _data: unknown,
      callback: (result: unknown) => void,
    ) => callback(undefined),
    i18nResource: { data: undefined },
    tt: { lynx: { loadScript } },
  } as unknown as NativeApp;
  const rpc = {
    createCall: () => fetchBundle,
  } as unknown as Rpc;
  const { nativeLynx: lynx } = createBackgroundLynx({}, {}, nativeApp, rpc);

  await expect(lynx.loadLazyBundle('shared.bundle')).rejects.toThrow(
    'load failed',
  );
  await expect(lynx.loadLazyBundle('shared.bundle')).resolves.toBe(exports);
  expect(fetchBundle).toHaveBeenCalledTimes(2);
  expect(loadScript).toHaveBeenCalledTimes(2);
});

test.each([{ ids: ['shared'], modules: {} }, undefined])(
  'background lynx installs shared exports %j separately into each host',
  async exports => {
    const fetchBundle = rstest.fn(async () => ({
      code: 0,
      errorMsg: '',
      url: 'opaque-bundle-key',
    }));
    const loadScript = rstest.fn(() => exports);
    const callLepusMethod = rstest.fn(
      (_name: string, _payload: unknown, callback: (result: unknown) => void) =>
        callback(undefined),
    );
    const nativeApp = {
      callLepusMethod,
      i18nResource: { data: undefined },
      tt: { lynx: { loadScript } },
    } as unknown as NativeApp;
    const rpc = { createCall: () => fetchBundle } as unknown as Rpc;
    const { nativeLynx: lynx } = createBackgroundLynx({}, {}, nativeApp, rpc);

    const results = await Promise.all(
      ['A', 'B', undefined, 'A', 'B'].map(host =>
        lynx.loadLazyBundle('shared.bundle', undefined, host)
      ),
    );
    for (const result of results) expect(result).toBe(exports);
    expect(await lynx.loadLazyBundle('shared.bundle', undefined, 'B')).toBe(
      exports,
    );
    expect(fetchBundle).toHaveBeenCalledTimes(1);
    expect(loadScript).toHaveBeenCalledExactlyOnceWith('background', {
      bundleName: 'opaque-bundle-key',
    });
    expect(callLepusMethod.mock.calls.map(([, payload]) => payload)).toEqual([
      { url: 'shared.bundle', host: 'A' },
      { url: 'shared.bundle', host: 'B' },
      { url: 'shared.bundle' },
    ]);
  },
);

test('background lynx keeps concurrent host preparation independent', async () => {
  const exports = { ids: ['shared'], modules: {} };
  const fetchBundle = rstest.fn(async () => ({
    code: 0,
    errorMsg: '',
    url: 'u',
  }));
  const loadScript = rstest.fn(() => exports);
  const callbacks = new Map<string | undefined, (result: unknown) => void>();
  let prepared!: () => void;
  const preparationsStarted = new Promise<void>(resolve => {
    prepared = resolve;
  });
  const callLepusMethod = rstest.fn(
    (
      _name: string,
      payload: { host?: string },
      callback: (result: unknown) => void,
    ) => {
      callbacks.set(payload.host, callback);
      if (callbacks.size === 2) prepared();
    },
  );
  const nativeApp = {
    callLepusMethod,
    i18nResource: { data: undefined },
    tt: { lynx: { loadScript } },
  } as unknown as NativeApp;
  const rpc = { createCall: () => fetchBundle } as unknown as Rpc;
  const { nativeLynx: lynx } = createBackgroundLynx({}, {}, nativeApp, rpc);
  const first = lynx.loadLazyBundle('shared.bundle', undefined, 'A');
  const duplicate = lynx.loadLazyBundle('shared.bundle', undefined, 'A');
  const second = lynx.loadLazyBundle('shared.bundle', undefined, 'B');
  const completed = rstest.fn();
  first.then(completed);

  await preparationsStarted;
  callbacks.get('B')!(undefined);
  expect(await second).toBe(exports);
  expect(completed).not.toHaveBeenCalled();
  callbacks.get('A')!(undefined);
  expect(await first).toBe(exports);
  expect(await duplicate).toBe(exports);
  expect(fetchBundle).toHaveBeenCalledTimes(1);
  expect(loadScript).toHaveBeenCalledTimes(1);
  expect(callLepusMethod).toHaveBeenCalledTimes(2);
});

test('background lynx retries only a failed host preparation', async () => {
  const exports = { ids: ['shared'], modules: {} };
  const fetchBundle = rstest.fn(async () => ({
    code: 0,
    errorMsg: '',
    url: 'u',
  }));
  const loadScript = rstest.fn(() => exports);
  const callLepusMethod = rstest.fn(
    (_name: string, _payload: unknown, callback: (result: unknown) => void) =>
      callback(undefined),
  );
  const nativeApp = {
    callLepusMethod,
    i18nResource: { data: undefined },
    tt: { lynx: { loadScript } },
  } as unknown as NativeApp;
  const rpc = { createCall: () => fetchBundle } as unknown as Rpc;
  const { nativeLynx: lynx } = createBackgroundLynx({}, {}, nativeApp, rpc);

  expect(await lynx.loadLazyBundle('shared.bundle', undefined, 'A')).toBe(
    exports,
  );
  callLepusMethod.mockImplementationOnce(() => {
    throw new Error('host B failed');
  });
  await expect(lynx.loadLazyBundle('shared.bundle', undefined, 'B')).rejects
    .toThrow('host B failed');
  expect(await lynx.loadLazyBundle('shared.bundle', undefined, 'B')).toBe(
    exports,
  );
  expect(await lynx.loadLazyBundle('shared.bundle', undefined, 'A')).toBe(
    exports,
  );

  expect(fetchBundle).toHaveBeenCalledTimes(1);
  expect(loadScript).toHaveBeenCalledTimes(1);
  expect(callLepusMethod.mock.calls.map(([, payload]) => payload)).toEqual([
    { url: 'shared.bundle', host: 'A' },
    { url: 'shared.bundle', host: 'B' },
    { url: 'shared.bundle', host: 'B' },
  ]);
});

test.each(['MTS failed', undefined])(
  'background lynx waits for a real RPC preparation acknowledgement and rejects %s',
  async errorMsg => {
    const channel = new MessageChannel();
    const mainThreadRpc = new Rpc(channel.port1, 'main');
    const backgroundRpc = new Rpc(channel.port2, 'background');
    const exports = { ids: ['shared'], modules: {} };
    const fetchBundle = rstest.fn(async () => ({
      code: 0,
      errorMsg: '',
      url: 'u',
    }));
    const loadScript = rstest.fn(() => exports);
    const started = Promise.withResolvers<void>();
    const acknowledgement = Promise.withResolvers<
      { code: number; errorMsg?: string }
    >();
    const prepare = rstest.fn(() => {
      started.resolve();
      return acknowledgement.promise;
    });
    mainThreadRpc.registerHandler(fetchExternalBundleEndpoint, fetchBundle);
    mainThreadRpc.registerHandler(callLepusMethodEndpoint, prepare);
    const nativeApp = {
      callLepusMethod: backgroundRpc.createCallbackify(
        callLepusMethodEndpoint,
        2,
      ),
      i18nResource: { data: undefined },
      tt: { lynx: { loadScript } },
    } as unknown as NativeApp;
    const { nativeLynx: lynx, dispose } = createBackgroundLynx(
      {},
      {},
      nativeApp,
      backgroundRpc,
    );

    try {
      const pending = lynx.loadLazyBundle('shared.bundle', undefined, 'A');
      const completed = rstest.fn();
      void pending.then(completed, completed);
      await started.promise;
      expect(completed).not.toHaveBeenCalled();
      acknowledgement.resolve({ code: -1, errorMsg });
      await expect(pending).rejects.toThrow(
        errorMsg || 'Lazy bundle preparation failed',
      );

      prepare.mockResolvedValue({ code: 0 });
      expect(await lynx.loadLazyBundle('shared.bundle', undefined, 'A')).toBe(
        exports,
      );
      expect(fetchBundle).toHaveBeenCalledTimes(1);
      expect(loadScript).toHaveBeenCalledTimes(1);
      expect(prepare).toHaveBeenCalledTimes(2);
      expect(prepare).toHaveBeenCalledWith('rLynxPrepareLazyBundleMTS', {
        url: 'shared.bundle',
        host: 'A',
      });
    } finally {
      dispose();
      channel.port1.close();
      channel.port2.close();
    }
  },
);

test('bundle execution selects its source URL by bundle kind', () => {
  const originalXMLHttpRequest = globalThis.XMLHttpRequest;
  class FakeXMLHttpRequest {
    status = 200;
    responseText =
      'module.exports = [__lynxExecutionURL, globalThis.self === globalThis];';
    open() {}
    send() {}
  }
  globalThis.XMLHttpRequest =
    FakeXMLHttpRequest as unknown as typeof XMLHttpRequest;

  try {
    const componentURL = 'https://cdn.example.com/components/card.web.bundle';
    const externalURL = 'https://cdn.example.com/remotes/catalog.web.bundle';
    const { loadScript, registerBundle } = createChunkLoading(
      'app.web.bundle',
      'react',
    );
    registerBundle(componentURL, { '/root': 'blob:card' });
    registerBundle(externalURL, { '/catalog': 'blob:catalog' }, true);
    const componentScript = loadScript('root', componentURL);
    const externalScript = loadScript('catalog', externalURL);

    expect(
      componentScript.init(
        { tt: {} } as Parameters<typeof componentScript.init>[0],
      ),
    ).toEqual([`${componentURL}/root`, true]);
    expect(
      externalScript.init(
        { tt: {} } as Parameters<typeof externalScript.init>[0],
      ),
    ).toEqual([externalURL, true]);
  } finally {
    globalThis.XMLHttpRequest = originalXMLHttpRequest;
  }
});

test.each(['sync', 'async'] as const)(
  'separate %s bundles preserve shared callback identity and removal',
  async mode => {
    const key = '__lynxSharedCallback';
    const realm = globalThis as typeof globalThis & { [key]?: () => void };
    const callback = rstest.fn();
    realm[key] = callback;
    const run = async () => {
      const source = 'module.exports = globalThis.__lynxSharedCallback;';
      const bundle = mode === 'sync'
        ? loadSyncBundle(source)
        : await loadAsyncBundle(source);
      return bundle.init({ tt: createTT({}) }) as () => void;
    };
    try {
      const first = await run();
      const second = await run();
      expect(first).toBe(callback);
      expect(second).toBe(callback);
      const target = new EventTarget();
      target.addEventListener('probe', first);
      target.removeEventListener('probe', second);
      target.dispatchEvent(new Event('probe'));
      expect(callback).not.toHaveBeenCalled();
      target.addEventListener('probe', callback);
      target.removeEventListener('probe', first);
      target.dispatchEvent(new Event('probe'));
      expect(callback).not.toHaveBeenCalled();
    } finally {
      delete realm[key];
    }
  },
);

test('external bundle execution preserves global method receivers', () => {
  const originalXMLHttpRequest = globalThis.XMLHttpRequest;
  const methodName = '__lynxReceiverSensitiveMethod__';
  const originalMethod = Object.getOwnPropertyDescriptor(
    globalThis,
    methodName,
  );
  Object.defineProperty(globalThis, methodName, {
    configurable: true,
    value: function(this: typeof globalThis) {
      if (this !== globalThis) {
        throw new TypeError('Illegal invocation');
      }
      return 'receiver-ok';
    },
  });
  class FakeXMLHttpRequest {
    status = 200;
    responseText = `module.exports = [
      globalThis.${methodName}(),
      globalThis.self.${methodName}(),
      globalThis.${methodName} === globalThis.${methodName},
    ];`;
    open() {}
    send() {}
  }
  globalThis.XMLHttpRequest =
    FakeXMLHttpRequest as unknown as typeof XMLHttpRequest;

  try {
    const bundleURL = 'https://cdn.example.com/remotes/catalog.web.bundle';
    const { loadScript, registerBundle } = createChunkLoading(
      'app.web.bundle',
      'react',
    );
    registerBundle(bundleURL, { '/catalog': 'blob:catalog' }, true);
    const script = loadScript('catalog', bundleURL);

    expect(
      script.init({ tt: {} } as Parameters<typeof script.init>[0]),
    ).toEqual(['receiver-ok', 'receiver-ok', true]);
  } finally {
    globalThis.XMLHttpRequest = originalXMLHttpRequest;
    if (originalMethod === undefined) {
      Reflect.deleteProperty(globalThis, methodName);
    } else {
      Object.defineProperty(globalThis, methodName, originalMethod);
    }
  }
});

const bundleSource = `
  module.exports = {
    lexicalConsole: console,
    workerConsole: globalThis.console,
  };
`;

function createTT(
  NativeModules: Record<string, unknown>,
  sharedConsole?: unknown,
): NativeTTObject {
  return {
    NativeModules,
    sharedConsole,
  } as unknown as NativeTTObject;
}

function loadSyncBundle(source: string): BundleInitReturnObj {
  const descriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'XMLHttpRequest',
  );

  Object.defineProperty(globalThis, 'XMLHttpRequest', {
    configurable: true,
    value: class {
      responseText = source;
      status = 200;

      open() {}
      send() {}
    },
  });

  try {
    return createChunkLoading('/main.web.bundle', 'react').loadScript(
      'app-service.js',
    );
  } finally {
    if (descriptor) {
      Object.defineProperty(globalThis, 'XMLHttpRequest', descriptor);
    } else {
      delete (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest;
    }
  }
}

async function loadAsyncBundle(source: string): Promise<BundleInitReturnObj> {
  const fetch = globalThis.fetch;
  globalThis.fetch = rstest.fn(() =>
    Promise.resolve({
      ok: true,
      text: () => Promise.resolve(source),
    } as Response)
  );

  try {
    return await new Promise((resolve, reject) => {
      createChunkLoading('/main.web.bundle', 'react').loadScriptAsync(
        'async-chunk.js',
        (message, bundle) => {
          if (message || !bundle) {
            reject(new Error(message ?? 'Bundle was not loaded'));
          } else {
            resolve(bundle);
          }
        },
      );
    });
  } finally {
    globalThis.fetch = fetch;
  }
}

type BundleExports = {
  lexicalConsole: unknown;
  workerConsole: unknown;
};

describe('createChunkLoading', () => {
  test('preserves immutable global functions during bundle execution', () => {
    const workerGlobal = globalThis;
    const isolatedGlobal = Object.create(workerGlobal) as typeof globalThis;
    const fixedFunction = () => 'fixed';
    Object.defineProperty(isolatedGlobal, '__lynxReadonlyFunction', {
      value: fixedFunction,
    });
    const bundle = loadSyncBundle(
      'module.exports = globalThis.__lynxReadonlyFunction;',
    );

    // Keep the non-configurable fixture off the actual shared Worker global.
    Object.defineProperty(workerGlobal, 'globalThis', {
      value: isolatedGlobal,
    });
    try {
      expect(bundle.init({ tt: createTT({}) })).toBe(fixedFunction);
    } finally {
      Object.defineProperty(workerGlobal, 'globalThis', {
        value: workerGlobal,
      });
    }
  });

  test.each(['network', 'http', 'body', 'syntax'] as const)(
    'reports an asynchronous %s failure once and allows a retry',
    async failure => {
      const originalFetch = globalThis.fetch;
      const fetch = rstest.fn<typeof globalThis.fetch>();
      globalThis.fetch = fetch;
      if (failure === 'network') {
        fetch.mockRejectedValueOnce(new Error('network unavailable'));
      } else if (failure === 'http') {
        fetch.mockResolvedValueOnce(new Response('', { status: 503 }));
      } else if (failure === 'body') {
        fetch.mockResolvedValueOnce({
          ok: true,
          text: () => Promise.reject(new Error('body interrupted')),
        } as Response);
      } else {
        fetch.mockResolvedValueOnce(new Response('module.exports = ;'));
      }
      fetch.mockResolvedValueOnce(new Response('module.exports = "retry-ok";'));

      const loader = createChunkLoading('/main.web.bundle', 'react');
      const callbacks = rstest.fn();
      const load = () =>
        new Promise<[string | null, BundleInitReturnObj | undefined]>(
          resolve => {
            loader.loadScriptAsync('async-chunk.js', (message, bundle) => {
              callbacks(message, bundle);
              resolve([message, bundle]);
            });
          },
        );

      try {
        const [message, failedBundle] = await load();
        expect(message).toEqual(expect.any(String));
        expect(message).not.toBe('');
        expect(failedBundle).toBeUndefined();
        expect(callbacks).toHaveBeenCalledTimes(1);

        const [retryMessage, bundle] = await load();
        expect(retryMessage).toBeNull();
        expect(bundle!.init({ tt: createTT({}) })).toBe('retry-ok');
        expect(callbacks).toHaveBeenCalledTimes(2);
      } finally {
        globalThis.fetch = originalFetch;
      }
    },
  );

  test('injects a view-scoped console without changing the Worker console', () => {
    const bundle = loadSyncBundle(bundleSource);
    const pageAConsole = { log: rstest.fn() };
    const pageBConsole = { log: rstest.fn() };
    const sharedConsole = { log: rstest.fn() };

    const pageAExports = bundle.init({
      tt: createTT({ LynxConsoleModule: pageAConsole }, sharedConsole),
    }) as BundleExports;
    const pageBExports = bundle.init({
      tt: createTT({ LynxConsoleModule: pageBConsole }, sharedConsole),
    }) as BundleExports;

    expect(pageAExports.lexicalConsole).toBe(pageAConsole);
    expect(pageBExports.lexicalConsole).toBe(pageBConsole);
    expect(pageAExports.workerConsole).toBe(globalThis.console);
    expect(pageBExports.workerConsole).toBe(globalThis.console);
  });

  test('falls back to the shared console and then the Worker console', () => {
    const bundle = loadSyncBundle(bundleSource);
    const sharedConsole = { log: rstest.fn() };

    const sharedConsoleExports = bundle.init({
      tt: createTT({}, sharedConsole),
    }) as BundleExports;
    const workerConsoleExports = bundle.init({
      tt: createTT({}),
    }) as BundleExports;

    expect(sharedConsoleExports.lexicalConsole).toBe(sharedConsole);
    expect(workerConsoleExports.lexicalConsole).toBe(globalThis.console);
  });

  test('injects the view-scoped console into asynchronously loaded chunks', async () => {
    const bundle = await loadAsyncBundle(bundleSource);
    const viewConsole = { log: rstest.fn() };

    const exports = bundle.init({
      tt: createTT({ LynxConsoleModule: viewConsole }),
    }) as BundleExports;

    expect(exports.lexicalConsole).toBe(viewConsole);
    expect(exports.workerConsole).toBe(globalThis.console);
  });
});
