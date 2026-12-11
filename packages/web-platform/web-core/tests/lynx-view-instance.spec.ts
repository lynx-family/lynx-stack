/*
 * Copyright 2026 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */

import './jsdom.js';
import { afterEach, expect, rstest, test } from '@rstest/core';

import { LynxViewInstance } from '../ts/client/mainthread/LynxViewInstance.js';
import type { LynxViewElement } from '../ts/client/mainthread/LynxView.js';
import { templateManager } from '../ts/client/mainthread/TemplateManager.js';
import { encode } from '../ts/encode/webEncoder.js';
import type {
  DecodedTemplate,
  JSRealm,
  PageConfig,
} from '../ts/types/index.js';

const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;

afterEach(() => {
  rstest.restoreAllMocks();
  rstest.unstubAllGlobals();
  if (originalRequestAnimationFrame) {
    globalThis.requestAnimationFrame = originalRequestAnimationFrame;
  } else {
    Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
  }
  if (originalCancelAnimationFrame) {
    globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
  } else {
    Reflect.deleteProperty(globalThis, 'cancelAnimationFrame');
  }
});

function createInstance(
  loadScript: JSRealm['loadScript'],
  config = {} as PageConfig,
) {
  const parentDom = document.createElement('div') as LynxViewElement;
  const rootDom = parentDom.attachShadow({ mode: 'open' });
  rootDom.adoptedStyleSheets ??= [];
  const globalWindow = {} as typeof globalThis;
  globalThis.requestAnimationFrame ??= rstest.fn();
  globalThis.cancelAnimationFrame ??= rstest.fn();
  const instance = new LynxViewInstance(
    parentDom,
    {},
    {},
    'app.web.bundle',
    rootDom,
    { globalWindow, loadScript, loadScriptSync: rstest.fn() },
    false,
    undefined,
  );
  instance.onPageConfigReady(config);
  return instance;
}

function mockBundleFetch() {
  let active = false;
  return rstest.spyOn(templateManager, 'fetchBundle')
    .mockImplementation(async (url, instancePromise, ...args) => {
      expect(active).toBe(false);
      active = true;
      await Promise.resolve();
      const overrideConfig = args.at(-1);
      if (overrideConfig?.isExternalBundle !== 'true') {
        (await instancePromise).lepusCodeUrls.set(url, { root: 'blob:root' });
      }
      active = false;
      return { lepusCode: { root: 'blob:root' } };
    });
}

test('a lazy load followed by an external load keeps both results', async () => {
  const exports = { ids: ['catalog'], modules: {} };
  const instance = createInstance(rstest.fn(async () => exports));
  const fetchBundle = mockBundleFetch();
  const url = 'https://cdn.example.com/catalog.web.bundle';

  await expect(Promise.all([
    instance.queryComponent(url),
    instance.loadExternalBundle(url),
  ])).resolves.toEqual([
    exports,
    { url, code: 0, errorMsg: '' },
  ]);

  expect(fetchBundle).toHaveBeenCalledTimes(2);
});

test('an external load followed by a lazy load keeps both results', async () => {
  const exports = { ids: ['catalog'], modules: {} };
  const instance = createInstance(rstest.fn(async () => exports));
  const fetchBundle = mockBundleFetch();
  const url = 'https://cdn.example.com/catalog.web.bundle';

  await expect(Promise.all([
    instance.loadExternalBundle(url),
    instance.queryComponent(url),
  ])).resolves.toEqual([
    { url, code: 0, errorMsg: '' },
    exports,
  ]);

  expect(fetchBundle).toHaveBeenCalledTimes(2);
});

test('FetchBundle keeps lazy and external decode modes independent', async () => {
  const instance = createInstance(rstest.fn());
  const fetchBundle = rstest.spyOn(templateManager, 'fetchBundle')
    .mockResolvedValue({});
  const url = 'https://cdn.example.com/catalog.web.bundle';

  await Promise.all([
    instance.loadExternalBundle(url),
    instance.loadExternalBundle(url, { isLazyBundle: true }),
  ]);

  expect(fetchBundle).toHaveBeenCalledTimes(2);
  expect(fetchBundle.mock.calls.map(call => call.at(-1))).toEqual([
    {
      enableCSSSelector: undefined,
      isLazy: 'false',
      isExternalBundle: 'true',
    },
    {
      enableCSSSelector: undefined,
      isLazy: 'true',
      isExternalBundle: 'false',
    },
  ]);
});

test.each([false, true])(
  'FetchBundle restores a cached decode mode after another mode replaces it: lazy=%s',
  async (firstIsLazy) => {
    const instance = createInstance(rstest.fn());
    const url = 'https://cdn.example.com/shared.web.bundle';
    rstest.mocked(instance.mtsRealm.loadScriptSync).mockImplementation(
      scriptURL => scriptURL,
    );
    rstest.spyOn(templateManager, 'fetchBundle').mockImplementation(
      async (url, instancePromise, ...args) => {
        const config = args.at(-1) as PageConfig;
        const isLazy = config.isLazy === 'true';
        const bundle = {
          config,
          lepusCode: { root: isLazy ? 'blob:lazy' : 'blob:external' },
        };
        await (await instancePromise).onMTSScriptsLoaded(url, isLazy, bundle);
        return bundle;
      },
    );

    for (const isLazyBundle of [firstIsLazy, !firstIsLazy, firstIsLazy]) {
      await expect(instance.loadExternalBundle(url, { isLazyBundle })).resolves
        .toEqual({ url, code: 0, errorMsg: '' });
      expect(instance.mainThreadGlobalThis.lynx.loadScript('root', {
        bundleName: url,
      })).toBe(isLazyBundle ? 'blob:lazy' : 'blob:external');
    }
  },
);

test('queryComponent restores its registration without evaluating cached exports again', async () => {
  const exports = { ids: ['component'], modules: {} };
  const loadScript = rstest.fn(async () => exports);
  const instance = createInstance(loadScript);
  const url = 'https://cdn.example.com/component.web.bundle';
  rstest.mocked(instance.mtsRealm.loadScriptSync).mockImplementation(
    scriptURL => scriptURL,
  );
  rstest.spyOn(templateManager, 'fetchBundle').mockImplementation(
    async (url, instancePromise, ...args) => {
      const overrideConfig = args.at(-1) as PageConfig;
      const isLazy = overrideConfig.isExternalBundle !== 'true';
      const bundle = {
        config: { ...overrideConfig, isLazy: isLazy ? 'true' : 'false' },
        lepusCode: { root: isLazy ? 'blob:component' : 'blob:external' },
      };
      await (await instancePromise).onMTSScriptsLoaded(url, isLazy, bundle);
      return bundle;
    },
  );

  const first = instance.queryComponent(url);
  expect(instance.queryComponent(url)).toBe(first);
  await expect(first).resolves.toBe(exports);
  await instance.loadExternalBundle(url);
  expect(instance.mainThreadGlobalThis.lynx.loadScript('root', {
    bundleName: url,
  })).toBe('blob:external');

  const replayed = instance.queryComponent(url);
  expect(instance.queryComponent(url)).toBe(replayed);
  await expect(replayed).resolves.toBe(exports);
  expect(instance.mainThreadGlobalThis.lynx.loadScript('root', {
    bundleName: url,
  })).toBe('blob:component');
  expect(loadScript).toHaveBeenCalledTimes(1);
});

test.each([false, true])(
  'preserves a component registration through overlapping evaluation before another mode: evaluation fails=%s',
  async evaluationFails => {
    const url = 'https://cdn.example.com/overlapping-component.web.bundle';
    const started = Promise.withResolvers<void>();
    const evaluate = Promise.withResolvers<void>();
    const error = new Error('component evaluation failed');
    let failed = false;
    const loadScript = rstest.fn(async () => {
      started.resolve();
      await evaluate.promise;
      return (source: string) => ({
        chunk: instance.mainThreadGlobalThis.lynx.loadScript('chunk', {
          bundleName: source,
        }),
      });
    });
    const instance = createInstance(loadScript);
    instance.mainThreadGlobalThis.processEvalResult = (
      factory: (source: string) => unknown,
      source: string,
    ) => {
      const result = factory(source);
      if (evaluationFails && !failed) {
        failed = true;
        throw error;
      }
      return result;
    };
    rstest.mocked(instance.mtsRealm.loadScriptSync).mockImplementation(
      scriptURL => scriptURL,
    );
    const fetchBundle = rstest.spyOn(templateManager, 'fetchBundle')
      .mockImplementation(async (url, instancePromise, ...args) => {
        const config = args.at(-1) as PageConfig;
        const isLazy = config.isExternalBundle !== 'true';
        const bundle = {
          config: { ...config, isLazy: isLazy ? 'true' : 'false' },
          lepusCode: {
            root: isLazy ? 'blob:component' : 'blob:external',
            chunk: isLazy ? 'blob:component-chunk' : 'blob:external-chunk',
          },
        };
        await (await instancePromise).onMTSScriptsLoaded(url, isLazy, bundle);
        return bundle;
      });
    const query = instance.queryComponent(url);
    const queryResult = Promise.allSettled([query]);
    await started.promise;
    const external = instance.loadExternalBundle(url);
    try {
      // Let a queued mode run if it incorrectly waits for registration alone.
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(fetchBundle).toHaveBeenCalledTimes(1);
      evaluate.resolve();
      const [result] = await queryResult;
      expect(result).toEqual(
        evaluationFails
          ? { status: 'rejected', reason: error }
          : { status: 'fulfilled', value: { chunk: 'blob:component-chunk' } },
      );
      expect(instance.mtsRealm.loadScriptSync).toHaveBeenCalledWith(
        'blob:component-chunk',
        url,
      );
      await expect(external).resolves.toEqual({ url, code: 0, errorMsg: '' });
      expect(instance.mainThreadGlobalThis.lynx.loadScript('chunk', {
        bundleName: url,
      })).toBe('blob:external-chunk');

      const replayed = await instance.queryComponent(url);
      expect(replayed).toEqual({ chunk: 'blob:component-chunk' });
      if (result!.status === 'fulfilled') {
        expect(replayed).toBe(result!.value);
      }
      expect(loadScript).toHaveBeenCalledTimes(evaluationFails ? 2 : 1);
      expect(fetchBundle).toHaveBeenCalledTimes(3);
    } finally {
      evaluate.resolve();
      await Promise.allSettled([query, external]);
    }
  },
);

test('does not install a late resource into a disposed view', async () => {
  const instance = createInstance(rstest.fn());
  const url = 'https://cdn.example.com/disposed-component.web.bundle';
  const started = Promise.withResolvers<void>();
  const resourceReady = Promise.withResolvers<void>();
  const registerStyle = rstest.spyOn(
    instance.mtsWasmBinding.wasmContext!,
    'push_style_sheet',
  ).mockImplementation(() => {});
  const registerBackground = rstest.spyOn(
    instance.backgroundThread,
    'updateBTSChunk',
  )
    .mockResolvedValue();
  const bundle: DecodedTemplate = {
    styleSheet: {} as NonNullable<DecodedTemplate['styleSheet']>,
    lepusCode: { root: 'blob:late-root' },
    backgroundCode: {},
  };
  rstest.spyOn(templateManager, 'fetchBundle').mockImplementation(
    async (url, instancePromise) => {
      started.resolve();
      await resourceReady.promise;
      const view = await instancePromise;
      view.onStyleInfoReady(url, bundle);
      await view.onMTSScriptsLoaded(url, false, bundle);
      await view.onBTSScriptsLoaded(url, true, bundle);
      return bundle;
    },
  );
  // Keep the deferred WASM teardown pending: disposed views must already stop
  // registering resources while their context is still alive for cleanup.
  rstest.useFakeTimers();
  const pending = instance.loadExternalBundle(url);
  try {
    await started.promise;
    await instance[Symbol.asyncDispose]();
    resourceReady.resolve();
    await expect(pending).resolves.toEqual({ url, code: 0, errorMsg: '' });
    expect(registerStyle).not.toHaveBeenCalled();
    expect(registerBackground).not.toHaveBeenCalled();
    expect(instance.lepusCodeUrls.has(url)).toBe(false);
  } finally {
    resourceReady.resolve();
    await pending;
    rstest.runOnlyPendingTimers();
    rstest.useRealTimers();
  }
});

test('component evaluation can retry while preserving the successful installation', async () => {
  const exports = { ids: ['component'], modules: {} };
  const loadScript = rstest.fn()
    .mockRejectedValueOnce(new Error('evaluation failed'))
    .mockResolvedValueOnce(exports);
  const instance = createInstance(loadScript);
  const fetchBundle = mockBundleFetch();
  const url = 'https://cdn.example.com/component.web.bundle';

  await expect(instance.queryComponent(url)).rejects.toThrow(
    'evaluation failed',
  );
  await expect(instance.queryComponent(url)).resolves.toBe(exports);
  await expect(instance.queryComponent(url)).resolves.toBe(exports);

  expect(fetchBundle).toHaveBeenCalledTimes(1);
  expect(loadScript).toHaveBeenCalledTimes(2);
});

test('a failed earlier mode does not evict the queued successful installation', async () => {
  const instance = createInstance(rstest.fn());
  const fetchBundle = rstest.spyOn(templateManager, 'fetchBundle')
    .mockRejectedValueOnce(new Error('external registration failed'))
    .mockResolvedValueOnce({});
  const url = 'https://cdn.example.com/component.web.bundle';
  const external = instance.loadExternalBundle(url);
  const lazy = instance.loadExternalBundle(url, { isLazyBundle: true });

  await expect(external).resolves.toEqual({
    url,
    code: -1,
    errorMsg: 'external registration failed',
  });
  await expect(lazy).resolves.toEqual({ url, code: 0, errorMsg: '' });
  expect(instance.loadExternalBundle(url, { isLazyBundle: true })).toBe(lazy);
  expect(fetchBundle).toHaveBeenCalledTimes(2);
});

test('a rejected lazy load can be retried', async () => {
  const exports = { ids: ['catalog'], modules: {} };
  const instance = createInstance(rstest.fn(async () => exports));
  const fetchBundle = rstest.spyOn(templateManager, 'fetchBundle')
    .mockRejectedValueOnce(new Error('transient failure'))
    .mockImplementationOnce(async (url, instancePromise) => {
      (await instancePromise).lepusCodeUrls.set(url, { root: 'blob:root' });
      return { lepusCode: { root: 'blob:root' } };
    });
  const url = 'https://cdn.example.com/catalog.web.bundle';

  await expect(instance.queryComponent(url)).rejects.toThrow(
    'transient failure',
  );
  await expect(instance.queryComponent(url)).resolves.toBe(exports);

  expect(fetchBundle).toHaveBeenCalledTimes(2);
});

test('a rejected external load can be retried', async () => {
  const instance = createInstance(rstest.fn());
  const fetchBundle = rstest.spyOn(templateManager, 'fetchBundle')
    .mockRejectedValueOnce(new Error('transient failure'))
    .mockResolvedValueOnce({});
  const url = 'https://cdn.example.com/catalog.web.bundle';

  await expect(instance.loadExternalBundle(url)).resolves.toEqual({
    url,
    code: -1,
    errorMsg: 'transient failure',
  });
  await expect(instance.loadExternalBundle(url)).resolves.toEqual({
    url,
    code: 0,
    errorMsg: '',
  });

  expect(fetchBundle).toHaveBeenCalledTimes(2);
});

test.each([
  { url: 'remote.web.bundle', config: { isExternalBundle: 'true' } },
  { url: 'app.web.bundle', config: { isExternalBundle: 'true' } },
  { url: 'legacy-external.web.bundle', config: {} },
])('registers external root sections for on-demand execution: $url', async ({
  url,
  config,
}) => {
  const loadScript = rstest.fn();
  const instance = createInstance(loadScript);
  const executePage = rstest.spyOn(instance, 'onMTSScriptsExecuted')
    .mockImplementation(() => {});
  const lepusCode = { root: 'blob:external-root' };
  const sourceURL = new URL(url, 'https://example.com/app/index.html').href;
  await instance.onMTSScriptsLoaded(url, false, {
    lepusCode,
    config,
    sourceURL,
  });

  expect(instance.lepusCodeUrls.get(url)).toBe(lepusCode);
  expect(loadScript).not.toHaveBeenCalled();
  expect(executePage).not.toHaveBeenCalled();

  const exports = { external: true };
  rstest.mocked(instance.mtsRealm.loadScriptSync).mockReturnValue(exports);
  expect(instance.mainThreadGlobalThis.lynx.loadScript('root', {
    bundleName: url,
  })).toBe(exports);
  expect(instance.mtsRealm.loadScriptSync).toHaveBeenCalledWith(
    'blob:external-root',
    sourceURL,
  );
});

test('executes the entry card root and starts its page lifecycle', async () => {
  const pageLocation = new URL('https://example.com/after-fetch/index.html');
  rstest.stubGlobal('location', pageLocation);
  const loadScript = rstest.fn<JSRealm['loadScript']>(async () => {
    // Entry execution can load embedded chunks before fetchBundle resolves.
    expect(instance.mainThreadGlobalThis.__LoadLepusChunk('chunk.js')).toBe(
      true,
    );
  });
  const instance = createInstance(loadScript);
  const executePage = rstest.spyOn(instance, 'onMTSScriptsExecuted')
    .mockImplementation(() => {});
  const sourceURL = 'https://example.com/app/app.web.bundle';

  await instance.onMTSScriptsLoaded(instance.templateUrl, false, {
    sourceURL,
    config: { isExternalBundle: 'false' },
    lepusCode: { root: 'blob:entry-root', 'chunk.js': 'blob:entry-chunk' },
  });

  expect(loadScript).toHaveBeenCalledTimes(1);
  expect(loadScript).toHaveBeenCalledWith(
    'blob:entry-root',
    `${sourceURL}/root`,
  );
  expect(instance.mtsRealm.loadScriptSync).toHaveBeenCalledWith(
    'blob:entry-chunk',
    `${sourceURL}/chunk.js`,
  );
  expect(executePage).toHaveBeenCalledTimes(1);

  pageLocation.pathname = '/after-registration/index.html';
  instance.mainThreadGlobalThis.__LoadLepusChunk('chunk.js');
  expect(instance.mtsRealm.loadScriptSync).toHaveBeenLastCalledWith(
    'blob:entry-chunk',
    `${sourceURL}/chunk.js`,
  );
});

test('executes lazy roots from their fetch URL while preserving logical identity', async () => {
  const url = './catalog.web.bundle';
  const sourceURL = 'https://example.com/app/catalog.web.bundle';
  rstest.stubGlobal(
    'location',
    new URL('https://example.com/navigated/index.html'),
  );
  const exports = { ids: ['catalog'], modules: {} };
  const loadScript = rstest.fn(async () => exports);
  const instance = createInstance(loadScript);
  const processEvalResult = rstest.fn((result: unknown) => result);
  instance.mainThreadGlobalThis.processEvalResult = processEvalResult;
  rstest.spyOn(templateManager, 'fetchBundle').mockResolvedValue({
    sourceURL,
    lepusCode: { root: 'blob:lazy-root' },
  });

  await expect(instance.queryComponent(url)).resolves.toBe(exports);
  expect(loadScript).toHaveBeenCalledWith(
    'blob:lazy-root',
    `${sourceURL}/root`,
  );
  expect(processEvalResult).toHaveBeenCalledWith(exports, url);
});

const hotUpdateConfig: PageConfig = {
  enableCSSSelector: 'true',
  enableRemoveCSSScope: 'false',
  defaultDisplayLinear: 'false',
  defaultOverflowVisible: 'false',
  enableJSDataProcessor: 'false',
  isLazy: 'false',
  cardType: 'react',
};

function hotUpdateBundle(isLazy: boolean): string {
  return Buffer.from(encode(
    {
      styleInfo: {
        '0': [{
          type: 'StyleRule',
          selectorText: { value: '.hmr-probe' },
          style: [{ name: 'background-color', value: 'blue' }],
          variables: {},
        }],
      },
      manifest: {},
      cardType: 'react',
      appType: isLazy ? 'DynamicComponent' : 'card',
      pageConfig: {},
      lepusCode: {},
      customSections: {},
      elementTemplates: {},
    } as unknown as Parameters<typeof encode>[0],
  )).toString('base64');
}

function styleText(instance: LynxViewInstance): string {
  return Array.from(
    instance.rootDom.querySelectorAll('style'),
    style => style.textContent ?? '',
  ).join('\n');
}

test.each(
  [
    ['QueryComponent lazy', true, 'QueryComponent', true],
    ['FetchBundle lazy', true, 'FetchBundle', false],
    ['external', false, undefined, false],
  ] as const,
)(
  'hot updates %s styles with the installed bundle config',
  async (_name, isLazy, lazyBundleFetcher, scoped) => {
    const instance = createInstance(rstest.fn(), hotUpdateConfig);
    const url = 'https://cdn.example.com/hmr.web.bundle';
    rstest.spyOn(templateManager, 'fetchBundle').mockResolvedValue({
      config: {
        ...hotUpdateConfig,
        isLazy: isLazy ? 'true' : 'false',
        isExternalBundle: isLazy ? 'false' : 'true',
        ...(lazyBundleFetcher === undefined ? {} : { lazyBundleFetcher }),
      },
    });

    try {
      await expect(instance.loadExternalBundle(url, { isLazyBundle: isLazy }))
        .resolves.toMatchObject({ code: 0 });
      instance.replaceStyleSheetWithBase64(hotUpdateBundle(isLazy), url);

      const css = styleText(instance);
      expect(css).toContain('.hmr-probe');
      expect(css).toContain('background-color:blue');
      expect(css.includes(`l-e-name="${url}"`)).toBe(scoped);
    } finally {
      await instance[Symbol.asyncDispose]();
    }
  },
);

test('hot updates entry styles using the view\'s template config', async () => {
  const instance = createInstance(rstest.fn(), hotUpdateConfig);
  instance.template = { config: hotUpdateConfig };

  try {
    instance.replaceStyleSheetWithBase64(hotUpdateBundle(false));

    const css = styleText(instance);
    expect(css).toContain('.hmr-probe');
    expect(css).toContain('background-color:blue');
    expect(css).toContain('.hmr-probe:not([l-e-name])');
    expect(css).not.toContain(`l-e-name="${instance.templateUrl}"`);
  } finally {
    await instance[Symbol.asyncDispose]();
  }
});

test('keeps hot update scope independent for views loading the same URL', async () => {
  const scoped = createInstance(rstest.fn(), hotUpdateConfig);
  const unscoped = createInstance(rstest.fn(), hotUpdateConfig);
  const url = 'https://cdn.example.com/shared-hmr.web.bundle';
  rstest.spyOn(templateManager, 'fetchBundle')
    .mockResolvedValueOnce({
      config: {
        ...hotUpdateConfig,
        isLazy: 'true',
        lazyBundleFetcher: 'QueryComponent',
      },
    })
    .mockResolvedValueOnce({
      config: {
        ...hotUpdateConfig,
        isLazy: 'true',
        lazyBundleFetcher: 'FetchBundle',
      },
    });

  try {
    await scoped.loadExternalBundle(url, { isLazyBundle: true });
    await unscoped.loadExternalBundle(url, { isLazyBundle: true });
    const update = hotUpdateBundle(true);
    scoped.replaceStyleSheetWithBase64(update, url);
    unscoped.replaceStyleSheetWithBase64(update, url);

    expect(styleText(scoped)).toContain('background-color:blue');
    expect(styleText(unscoped)).toContain('background-color:blue');
    expect(styleText(scoped)).toContain(`l-e-name="${url}"`);
    expect(styleText(unscoped)).toContain('.hmr-probe:not([l-e-name])');
    expect(styleText(unscoped)).not.toContain(`l-e-name="${url}"`);
  } finally {
    await scoped[Symbol.asyncDispose]();
    await unscoped[Symbol.asyncDispose]();
  }
});
