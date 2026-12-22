import './jsdom.js';
import { resolveObjectURL } from 'node:buffer';
import {
  describe,
  test,
  expect,
  rstest,
  beforeEach,
  afterEach,
} from '@rstest/core';
import {
  encode,
  encodeLynxXML,
  type TasmJSONInfo,
} from '../ts/encode/index.js';
import {
  DECODE_FAILED_TIMING_KEY,
  MagicHeader0,
  MagicHeader1,
  TemplateSectionLabel,
} from '../ts/constants.js';
import { LynxViewInstance } from '../ts/client/mainthread/LynxViewInstance.js';
import type { LynxViewElement } from '../ts/client/mainthread/LynxView.js';
import type {
  HeartbreakMessage,
  MainMessage,
  SectionMessage,
} from '../ts/client/decodeWorker/types.js';
import type { LynxFetchEvent } from '../ts/client/mainthread/LynxFetchEvent.js';

// Import the worker script to execute it and register the handler
await import('../ts/client/decodeWorker/decode.worker.js');
// -------------------------------------

// Mock wasm-feature-detect to ensure we load the standard WASM
rstest.mock('wasm-feature-detect', () => ({
  referenceTypes: async () => true,
  simd: async () => true,
}));

// Import TemplateManager after mocks are set up
const { templateManager } = await import(
  '../ts/client/mainthread/TemplateManager.js'
);

const sampleTasm: TasmJSONInfo = {
  styleInfo: {},
  manifest: {},
  cardType: 'card',
  appType: 'react',
  pageConfig: {
    foo: 'bar',
    enableCSSSelector: true,
    isLazyComponentTemplate: false,
  },
  lepusCode: { root: 'console.log("hello")' },
  customSections: {
    'my-section': {
      type: 'lazy',
      content: 'some content',
    },
  },
  elementTemplates: {},
};

/** The `<lynx-view>` whose `fetch` event no listener answers. */
const mockLynxView = document.createElement('div');

const mockLynxViewInstance = {
  onPageConfigReady: rstest.fn(),
  onStyleInfoReady: rstest.fn(),
  onMTSScriptsLoaded: rstest.fn(),
  onBTSScriptsLoaded: rstest.fn(),
  backgroundThread: rstest.mockObject({
    markTiming: rstest.fn(),
    flushTimingInfo: rstest.fn(),
  }),
} as unknown as LynxViewInstance;

function isHeartbreakMessage(message: unknown): message is HeartbreakMessage {
  return typeof message === 'object'
    && message !== null
    && (message as Partial<HeartbreakMessage>).type === 'heartbreak';
}

describe('Template Manager', () => {
  beforeEach(() => {
    rstest.clearAllMocks();
    globalThis.fetch = rstest.fn();
  });
  afterEach(() => rstest.unstubAllGlobals());

  test('pairs decode timings for cold and cached cards before cached scripts start', async () => {
    const url = 'http://example.com/cached-card-timing.bundle';
    rstest.mocked(globalThis.fetch).mockResolvedValue(
      new Response(encode({
        ...sampleTasm,
        appType: 'card',
        cardType: 'react',
      })),
    );
    for (const cached of [false, true]) {
      const markTiming = rstest.fn();
      const instance = {
        ...mockLynxViewInstance,
        templateUrl: url,
        backgroundThread: { markTiming, flushTimingInfo: rstest.fn() },
        onMTSScriptsLoaded: rstest.fn(() => {
          if (cached) {
            expect(markTiming).toHaveBeenCalledWith('decode_start');
            expect(markTiming).toHaveBeenCalledWith('decode_end');
          }
        }),
      } as unknown as LynxViewInstance;
      await templateManager.fetchBundle(
        url,
        Promise.resolve(instance),
        mockLynxView,
        false,
        false,
        false,
        false,
      );
      const decodeMarks = markTiming.mock.calls.filter(([name]) =>
        name.startsWith('decode_')
      );
      expect(decodeMarks).toEqual(
        cached
          ? [['decode_start'], ['decode_end']]
          : [
            ['decode_start', undefined, expect.any(Number)],
            ['decode_end', undefined, expect.any(Number)],
          ],
      );
      if (!cached) {
        expect(decodeMarks[1]![2]).toBeGreaterThanOrEqual(decodeMarks[0]![2]);
      }
    }
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  test.each(['lazy', 'external'] as const)(
    'does not report host decode timings for a %s bundle using the host URL',
    async mode => {
      const url = 'http://example.com/host-timing-' + mode + '.bundle';
      rstest.mocked(globalThis.fetch).mockResolvedValue(
        new Response(encode(sampleTasm)),
      );
      const markTiming = rstest.fn();
      const instance = {
        ...mockLynxViewInstance,
        templateUrl: url,
        backgroundThread: { markTiming, flushTimingInfo: rstest.fn() },
      } as unknown as LynxViewInstance;
      for (let attempt = 0; attempt < 2; attempt++) {
        await templateManager.fetchBundle(
          url,
          Promise.resolve(instance),
          mockLynxView,
          false,
          false,
          false,
          false,
          {
            isLazy: String(mode === 'lazy'),
            isExternalBundle: String(mode === 'external'),
          },
        );
      }
      expect(
        markTiming.mock.calls.filter(([name]) => name.startsWith('decode_')),
      )
        .toEqual([]);
    },
  );

  test.each([false, true])(
    'preserves fetch-time source URLs through navigation and cache replay (external: %s)',
    async isExternalBundle => {
      const url = `./navigation-${isExternalBundle}.web.bundle`;
      const pageLocation = new URL('https://example.com/app/index.html');
      const sourceURL = new URL(url, pageLocation).href;
      rstest.stubGlobal('location', pageLocation);
      const fetchStarted = Promise.withResolvers<void>();
      const response = Promise.withResolvers<Response>();
      rstest.mocked(globalThis.fetch).mockImplementation(() => {
        fetchStarted.resolve();
        return response.promise;
      });
      const createInstance = () =>
        ({
          ...mockLynxViewInstance,
          onMTSScriptsLoaded: rstest.fn(),
          onBTSScriptsLoaded: rstest.fn(),
        }) as unknown as LynxViewInstance;
      const load = (instance: LynxViewInstance) =>
        templateManager.fetchBundle(
          url,
          Promise.resolve(instance),
          mockLynxView,
          false,
          false,
          false,
          false,
          {
            isLazy: isExternalBundle ? 'false' : 'true',
            isExternalBundle: isExternalBundle ? 'true' : 'false',
          },
        );
      const first = createInstance();
      const pending = load(first);
      // Navigation can happen before the ready Worker receives the fetch.
      pageLocation.pathname = '/before-worker/index.html';
      await fetchStarted.promise;
      pageLocation.pathname = '/during-fetch/index.html';
      response.resolve(
        new Response(encode({
          ...sampleTasm,
          manifest: { '/background': 'module.exports = {};' },
        })),
      );
      const bundle = await pending;
      expect(globalThis.fetch).toHaveBeenCalledWith(
        sourceURL,
        expect.any(Object),
      );
      expect(bundle.sourceURL).toBe(sourceURL);

      pageLocation.pathname = '/cached-replay/index.html';
      const replay = createInstance();
      expect(await load(replay)).toBe(bundle);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      for (const instance of [first, replay]) {
        expect(instance.onMTSScriptsLoaded).toHaveBeenCalledWith(
          url,
          !isExternalBundle,
          bundle,
        );
        expect(instance.onBTSScriptsLoaded).toHaveBeenCalledWith(
          url,
          isExternalBundle,
          bundle,
        );
      }
    },
  );

  test.each(
    [
      ['external', false, false],
      ['lazy', false, false],
      ['external', true, false],
      ['lazy', true, false],
      ['external', true, true],
    ] as const,
  )(
    'keeps real decoded modes distinct (%s first, concurrent=%s, separate instances=%s)',
    async (first, concurrent, separateInstances) => {
      const url =
        `http://example.com/mixed-${first}-${concurrent}-${separateInstances}.bundle`;
      const encoded = encode({
        ...sampleTasm,
        lepusCode: { root: '(function () { return "lazy"; })' },
        styleInfo: {
          '0': [{
            type: 'StyleRule',
            selectorText: { value: '.mode-probe' },
            style: [{ name: 'background-color', value: 'red' }],
            variables: {},
          }],
        },
      });
      rstest.mocked(globalThis.fetch).mockImplementation(async () =>
        new Response(encoded)
      );
      const modes = first === 'external'
        ? ['external', 'lazy']
        : ['lazy', 'external'];
      const load = (mode: string) =>
        templateManager.fetchBundle(
          url,
          Promise.resolve(
            separateInstances
              ? { ...mockLynxViewInstance }
              : mockLynxViewInstance,
          ),
          mockLynxView,
          false,
          false,
          false,
          false,
          {
            isLazy: mode === 'lazy' ? 'true' : 'false',
            isExternalBundle: mode === 'external' ? 'true' : 'false',
          },
        );
      const bundles = concurrent
        ? await Promise.all(modes.map(load))
        : [await load(modes[0]!), await load(modes[1]!)];
      expect(
        rstest.mocked(mockLynxViewInstance.onPageConfigReady).mock.calls.map((
          [config],
        ) => config.isLazy),
      ).toEqual(
        modes.map(mode => mode === 'lazy' ? 'true' : 'false'),
      );
      const { wasmInstance } = await import('../ts/client/wasm.js');
      for (const [index, bundle] of bundles.entries()) {
        const lazy = modes[index] === 'lazy';
        expect(bundle.config?.isLazy).toBe(lazy ? 'true' : 'false');
        const root = document.createElement('div').attachShadow({
          mode: 'open',
        });
        const context = new wasmInstance.MainThreadWasmContext(
          root,
          {} as any,
          true,
        );
        context.push_style_sheet(bundle.styleSheet!);
        const css = root.querySelector('style')!.textContent!;
        expect(css.includes(`l-e-name="${url}"`)).toBe(lazy);
        const code = await resolveObjectURL(bundle.lepusCode!.root!)!.text();
        expect(code).toContain(`${url}/root`);
        const module = { exports: undefined as unknown };
        new Function('module', code)(module);
        if (lazy) expect((module.exports as () => string)()).toBe('lazy');
        else expect(module.exports).toEqual({});
        expect(await load(modes[index]!)).toBe(bundle);
        context.free();
      }
      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    },
  );

  test.each([false, true])(
    'keeps font-scale transforms distinct in the bundle cache (first=%s)',
    async firstTransformSP => {
      const url = `http://example.com/font-scale-${firstTransformSP}.bundle`;
      const encoded = encode({
        ...sampleTasm,
        styleInfo: {
          '0': [{
            type: 'StyleRule',
            selectorText: { value: '.font-scale-probe' },
            style: [{ name: 'font-size', value: '16sp' }],
            variables: {},
          }],
        },
      });
      rstest.mocked(globalThis.fetch).mockImplementation(async () =>
        new Response(encoded)
      );
      const load = (transformSP: boolean) =>
        templateManager.fetchBundle(
          url,
          Promise.resolve(mockLynxViewInstance),
          mockLynxView,
          false,
          false,
          false,
          transformSP,
        );
      const transforms = [firstTransformSP, !firstTransformSP];
      const bundles = await Promise.all(transforms.map(load));
      expect(bundles[0]).not.toBe(bundles[1]);
      const { wasmInstance } = await import('../ts/client/wasm.js');
      for (const [index, bundle] of bundles.entries()) {
        const root = document.createElement('div').attachShadow({
          mode: 'open',
        });
        const context = new wasmInstance.MainThreadWasmContext(
          root,
          {} as any,
          true,
        );
        try {
          context.push_style_sheet(bundle.styleSheet!);
          const css = root.querySelector('style')!.textContent!;
          expect(css).toContain(
            transforms[index]
              ? 'font-size:calc(16 * var(--sp-unit))'
              : 'font-size:16sp',
          );
          expect(await load(transforms[index]!)).toBe(bundle);
        } finally {
          context.free();
        }
      }
      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    },
  );

  test.each([undefined, 'QueryComponent', 'FetchBundle'] as const)(
    'uses authored %s CSS mode without changing the lazy wrapper',
    async lazyBundleFetcher => {
      const url = `http://example.com/css-mode-${lazyBundleFetcher}.bundle`;
      const encoded = encode({
        ...sampleTasm,
        pageConfig: {
          enableCSSSelector: true,
          enableRemoveCSSScope: true,
          ...(lazyBundleFetcher ? { lazyBundleFetcher } : {}),
        },
        lepusCode: { root: '(function () { return "lazy"; })' },
        styleInfo: {
          '0': [{
            type: 'StyleRule',
            selectorText: { value: '.mode-probe' },
            style: [{ name: 'background-color', value: 'red' }],
            variables: {},
          }],
        },
      });
      rstest.mocked(globalThis.fetch).mockResolvedValue(new Response(encoded));
      const bundle = await templateManager.fetchBundle(
        url,
        Promise.resolve(mockLynxViewInstance),
        mockLynxView,
        false,
        false,
        false,
        false,
      );
      const { wasmInstance } = await import('../ts/client/wasm.js');
      const root = document.createElement('div').attachShadow({ mode: 'open' });
      const context = new wasmInstance.MainThreadWasmContext(
        root,
        {} as any,
        true,
      );
      context.push_style_sheet(bundle.styleSheet!);
      expect(
        root.querySelector('style')!.textContent!.includes(`l-e-name="${url}"`),
      ).toBe(lazyBundleFetcher !== 'FetchBundle');
      const code = await resolveObjectURL(bundle.lepusCode!.root!)!.text();
      const module = { exports: undefined as unknown };
      new Function('module', code)(module);
      expect((module.exports as () => string)()).toBe('lazy');
      context.free();
    },
  );

  test.each([true, false])(
    'queryComponent retains its decoded root alongside an external load (external first=%s)',
    async externalFirst => {
      const url = `http://example.com/instance-mixed-${externalFirst}.bundle`;
      const encoded = encode({
        ...sampleTasm,
        lepusCode: { root: '(function () { return "lazy"; })' },
        styleInfo: {
          '0': [{
            type: 'StyleRule',
            selectorText: { value: '.instance-probe' },
            style: [{ name: 'background-color', value: 'red' }],
            variables: {},
          }],
        },
      });
      rstest.mocked(globalThis.fetch).mockImplementation(async () =>
        new Response(encoded)
      );
      const parent = document.createElement('div') as LynxViewElement;
      rstest.stubGlobal('cancelAnimationFrame', rstest.fn());
      const root = parent.attachShadow({ mode: 'open' });
      root.adoptedStyleSheets ??= [];
      const instance = new LynxViewInstance(
        parent,
        {},
        {},
        'http://example.com/host.bundle',
        root,
        {
          globalWindow: {} as typeof globalThis,
          loadScript: async blobUrl => {
            const module = { exports: undefined as unknown };
            new Function('module', await resolveObjectURL(blobUrl)!.text())(
              module,
            );
            return module.exports;
          },
          loadScriptSync: rstest.fn(),
        },
        false,
        undefined,
      );
      instance.onPageConfigReady({ enableCSSSelector: 'true' });
      // The host is already running; keep the test at the bundle loading boundary.
      rstest.spyOn(instance, 'onMTSScriptsExecuted').mockImplementation(
        () => {},
      );
      rstest.spyOn(instance.backgroundThread, 'updateBTSChunk')
        .mockResolvedValue();
      rstest.spyOn(instance.backgroundThread, 'startBTS').mockImplementation(
        () => {},
      );
      const external = () => instance.loadExternalBundle(url);
      const lazy = () => instance.queryComponent(url);
      const results = await Promise.all(
        externalFirst ? [external(), lazy()] : [lazy(), external()],
      );
      const lazyResult = results[externalFirst ? 1 : 0] as () => string;
      expect(lazyResult()).toBe('lazy');
      expect(results[externalFirst ? 0 : 1]).toEqual({
        url,
        code: 0,
        errorMsg: '',
      });
      const styles = Array.from(
        root.querySelectorAll('style'),
        style => style.textContent!,
      );
      expect(styles.some(css => css.includes(`l-e-name="${url}"`))).toBe(true);
      expect(
        styles.some(css =>
          css.includes('instance-probe') && !css.includes(`l-e-name="${url}"`)
        ),
      ).toBe(true);
    },
  );

  test('retains root custom sections without a main-thread section', async () => {
    const url = 'http://example.com/background-only.json';
    const customSections = { metadata: { content: 'background-only' } };
    rstest.mocked(globalThis.fetch).mockImplementation(async () =>
      new Response(JSON.stringify({
        pageConfig: { cardType: 'react', isLazy: false },
        manifest: { '/app-service.js': 'module.exports = {};' },
        customSections,
      }))
    );
    const instance = {
      ...mockLynxViewInstance,
      templateUrl: url,
    } as LynxViewInstance;
    const bundle = await templateManager.fetchBundle(
      url,
      Promise.resolve(instance),
      mockLynxView,
      false,
      false,
      false,
      false,
    );
    expect(bundle.lepusCode).toBeUndefined();
    expect(instance.template).toBe(bundle);
    expect(instance.template?.customSections).toEqual(customSections);
    const cachedInstance = {
      ...mockLynxViewInstance,
      templateUrl: url,
    } as LynxViewInstance;
    expect(
      await templateManager.fetchBundle(
        url,
        Promise.resolve(cachedInstance),
        mockLynxView,
        false,
        false,
        false,
        false,
      ),
    ).toBe(bundle);
    expect(cachedInstance.template).toBe(bundle);
  });

  test.each(['main', 'background'] as const)(
    'replays only present sections for a cached %s-thread-only bundle',
    async thread => {
      const url = `http://example.com/cached-${thread}-only.json`;
      rstest.mocked(globalThis.fetch).mockResolvedValue(
        new Response(
          JSON.stringify({
            pageConfig: { cardType: 'react' },
            ...(thread === 'main'
              ? { lepusCode: { root: 'module.exports = {};' } }
              : { manifest: { '/app-service.js': 'module.exports = {};' } }),
          }),
        ),
      );
      const createInstance = () =>
        ({
          ...mockLynxViewInstance,
          onStyleInfoReady: rstest.fn(),
          onMTSScriptsLoaded: rstest.fn(),
          onBTSScriptsLoaded: rstest.fn(),
        }) as unknown as LynxViewInstance;
      const first = createInstance();
      const concurrent = createInstance();
      const load = (instance: LynxViewInstance) =>
        templateManager.fetchBundle(
          url,
          Promise.resolve(instance),
          mockLynxView,
          false,
          false,
          false,
          false,
        );
      const [bundle, shared] = await Promise.all([
        load(first),
        load(concurrent),
      ]);
      const cached = createInstance();
      expect(await load(cached)).toBe(bundle);
      expect(shared).toBe(bundle);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      for (const instance of [first, concurrent, cached]) {
        expect(instance.onStyleInfoReady).not.toHaveBeenCalled();
        expect(instance.onMTSScriptsLoaded).toHaveBeenCalledTimes(
          thread === 'main' ? 1 : 0,
        );
        expect(instance.onBTSScriptsLoaded).toHaveBeenCalledTimes(
          thread === 'background' ? 1 : 0,
        );
      }
    },
  );

  test('discards queued sections from a failed decode before retrying', async () => {
    const url = 'http://example.com/failed-queued-sections.bundle';
    const encoded = encode({
      ...sampleTasm,
      manifest: { '/app-service.js': 'module.exports = "failed";' },
    });
    const malformed = new Uint8Array(encoded.length + 1);
    malformed.set(encoded);
    const oldInstance = {
      ...mockLynxViewInstance,
      onPageConfigReady: rstest.fn(),
      onStyleInfoReady: rstest.fn(),
    } as unknown as LynxViewInstance;
    let resolveOldInstance!: (instance: LynxViewInstance) => void;
    const oldInstancePromise = new Promise<LynxViewInstance>(resolve => {
      resolveOldInstance = resolve;
    });
    let resolveRetryFetch!: (response: Response) => void;
    const retryFetch = new Promise<Response>(resolve => {
      resolveRetryFetch = resolve;
    });
    rstest.mocked(globalThis.fetch)
      .mockResolvedValueOnce(new Response(malformed))
      .mockReturnValueOnce(retryFetch);
    const messages = rstest.spyOn(globalThis, 'postMessage');
    const consoleError = rstest.spyOn(console, 'error').mockImplementation(
      () => {},
    );
    try {
      await expect(templateManager.fetchBundle(
        url,
        oldInstancePromise,
        mockLynxView,
        false,
        false,
        false,
        false,
      )).rejects.toThrow('Unexpected end of stream');
      const failedBlobURLs = messages.mock.calls.flatMap(([message]) => {
        const msg = message as MainMessage;
        return msg.type === 'section' && msg.url === url
            && (msg.label === TemplateSectionLabel.LepusCode
              || msg.label === TemplateSectionLabel.Manifest)
          ? Object.values(msg.data as Record<string, string>)
          : [];
      });
      expect(failedBlobURLs).toHaveLength(2);
      const oldSection = messages.mock.calls.map(([message]) =>
        message as MainMessage
      ).find((message): message is SectionMessage =>
        message.type === 'section' && message.url === url
      )!;
      expect(oldSection).toMatchObject({ decodeKey: expect.any(String) });
      const retry = templateManager.fetchBundle(
        url,
        Promise.resolve(mockLynxViewInstance),
        mockLynxView,
        false,
        false,
        false,
        false,
      );
      const staleBlob = URL.createObjectURL(
        new Blob(['throw new Error("stale")']),
      );
      globalThis.postMessage({
        type: 'section',
        url,
        decodeKey: oldSection.decodeKey,
        label: TemplateSectionLabel.LepusCode,
        data: { root: staleBlob },
      });
      globalThis.postMessage({
        type: 'done',
        url,
        decodeKey: oldSection.decodeKey,
      });
      resolveOldInstance(oldInstance);
      // Drain the failed attempt's section queue while the retry is fetching.
      await new Promise(resolve => setTimeout(resolve, 0));
      try {
        expect(oldInstance.onPageConfigReady).not.toHaveBeenCalled();
        expect(oldInstance.onStyleInfoReady).not.toHaveBeenCalled();
        expect(templateManager.getBundle(url)).toEqual({ sourceURL: url });
        for (const blobURL of failedBlobURLs) {
          expect(resolveObjectURL(blobURL)).toBeUndefined();
        }
      } finally {
        resolveRetryFetch(new Response(encode(sampleTasm)));
        await retry;
      }
      expect(templateManager.getBundle(url)?.config?.foo).toBe('bar');
      expect(resolveObjectURL(staleBlob)).toBeUndefined();
      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    } finally {
      resolveOldInstance(oldInstance);
      messages.mockRestore();
      consoleError.mockRestore();
    }
  });

  test.each(['configuration', 'style'] as const)(
    'isolates %s registration errors from shared resources and other views',
    async failure => {
      const url = `http://example.com/failed-${failure}-registration.json`;
      const json = JSON.stringify({
        ...sampleTasm,
        appType: 'card',
        cardType: 'react',
        manifest: { '/app-service.js': 'module.exports = "background";' },
      });
      rstest.mocked(globalThis.fetch).mockImplementation(async () =>
        new Response(json)
      );
      const error = new Error('Section registration failed');
      const fail = rstest.fn().mockImplementationOnce(() => {
        throw error;
      });
      const instance = {
        ...mockLynxViewInstance,
        onPageConfigReady: failure === 'configuration' ? fail : rstest.fn(),
        onStyleInfoReady: failure === 'style' ? fail : rstest.fn(),
      } as unknown as LynxViewInstance;
      const healthy = {
        ...mockLynxViewInstance,
        onPageConfigReady: rstest.fn(),
        onStyleInfoReady: rstest.fn(),
        onMTSScriptsLoaded: rstest.fn(),
        onBTSScriptsLoaded: rstest.fn(),
      } as unknown as LynxViewInstance;
      const load = (view: LynxViewInstance) =>
        templateManager.fetchBundle(
          url,
          Promise.resolve(view),
          mockLynxView,
          false,
          false,
          false,
          false,
        );
      const messages = rstest.spyOn(globalThis, 'postMessage');
      try {
        const first = load(instance);
        const second = load(healthy);
        await expect(first).rejects.toBe(error);
        const bundle = await second;
        const sharedBlobURLs = messages.mock.calls.flatMap(([message]) => {
          const msg = message as MainMessage;
          return msg.type === 'section' && msg.url === url
              && (msg.label === TemplateSectionLabel.LepusCode
                || msg.label === TemplateSectionLabel.Manifest)
            ? Object.values(msg.data as Record<string, string>)
            : [];
        });
        expect(sharedBlobURLs).toHaveLength(2);
        for (const blobURL of sharedBlobURLs) {
          expect(resolveObjectURL(blobURL)).toBeDefined();
        }
        expect(templateManager.getBundle(url)).toBe(bundle);
        expect(healthy.onMTSScriptsLoaded).toHaveBeenCalledWith(
          url,
          false,
          bundle,
        );
        expect(healthy.onBTSScriptsLoaded).toHaveBeenCalledWith(
          url,
          false,
          bundle,
        );
        expect(await load(instance)).toBe(bundle);
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        expect(bundle.lepusCode?.['root']).toBeDefined();
        expect(bundle.backgroundCode?.['/app-service.js']).toBeDefined();
      } finally {
        messages.mockRestore();
      }
    },
  );

  test.each(['first', 'concurrent'] as const)(
    'isolates a rejected %s view initialization before EOF',
    async failedView => {
      const url =
        `http://example.com/failed-${failedView}-initialization.bundle`;
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({
        start(value) {
          controller = value;
        },
      });
      rstest.mocked(globalThis.fetch).mockResolvedValue(new Response(stream));
      const initialization = Promise.withResolvers<LynxViewInstance>();
      const healthy = {
        ...mockLynxViewInstance,
        onPageConfigReady: rstest.fn(),
        onStyleInfoReady: rstest.fn(),
        onMTSScriptsLoaded: rstest.fn(),
        onBTSScriptsLoaded: rstest.fn(),
      } as unknown as LynxViewInstance;
      const load = (instance: Promise<LynxViewInstance>) =>
        templateManager.fetchBundle(
          url,
          instance,
          mockLynxView,
          false,
          false,
          false,
          false,
        );
      const first = load(
        failedView === 'first'
          ? initialization.promise
          : Promise.resolve(healthy),
      );
      const second = load(
        failedView === 'concurrent'
          ? initialization.promise
          : Promise.resolve(healthy),
      );
      const failed = failedView === 'first' ? first : second;
      const recovered = failedView === 'first' ? second : first;
      const error = new Error('view disposed during initialization');
      const rejected = expect(failed).rejects.toBe(error);
      let closed = false;
      try {
        controller.enqueue(encode(sampleTasm));
        initialization.reject(error);
        await rejected;
        expect(templateManager.getBundle(url)).toBeDefined();
        controller.close();
        closed = true;
        const bundle = await recovered;
        expect(templateManager.getBundle(url)).toBe(bundle);
        expect(healthy.onPageConfigReady).toHaveBeenCalledTimes(1);
        expect(healthy.onStyleInfoReady).toHaveBeenCalledTimes(1);
        expect(healthy.onMTSScriptsLoaded).toHaveBeenCalledTimes(1);
        expect(healthy.onBTSScriptsLoaded).toHaveBeenCalledTimes(1);
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      } finally {
        if (!closed) controller.close();
        await recovered;
      }
    },
  );

  test.each(['initialization', 'background registration'] as const)(
    'completes shared decoding and EOF timings while the first view awaits %s',
    async waitingFor => {
      const url = `http://example.com/delayed-${
        waitingFor.replace(' ', '-')
      }.bundle`;
      rstest.mocked(globalThis.fetch).mockResolvedValue(
        new Response(encode({
          ...sampleTasm,
          appType: 'card',
          cardType: 'react',
        })),
      );
      const ready = Promise.withResolvers<void>();
      const backgroundStarted = Promise.withResolvers<void>();
      const markTiming = rstest.fn();
      const flushTimingInfo = rstest.fn();
      const firstView = {
        ...mockLynxViewInstance,
        templateUrl: url,
        backgroundThread: { markTiming, flushTimingInfo },
        onBTSScriptsLoaded: rstest.fn(() => {
          backgroundStarted.resolve();
          if (waitingFor === 'background registration') return ready.promise;
        }),
      } as unknown as LynxViewInstance;
      const healthy = {
        ...mockLynxViewInstance,
        onPageConfigReady: rstest.fn(),
        onStyleInfoReady: rstest.fn(),
        onMTSScriptsLoaded: rstest.fn(),
        onBTSScriptsLoaded: rstest.fn(),
      } as unknown as LynxViewInstance;
      const load = (instance: Promise<LynxViewInstance>) =>
        templateManager.fetchBundle(
          url,
          instance,
          mockLynxView,
          false,
          false,
          false,
          false,
        );
      let settled = false;
      const first = load(
        waitingFor === 'initialization'
          ? ready.promise.then(() => firstView)
          : Promise.resolve(firstView),
      ).then(bundle => {
        settled = true;
        return bundle;
      });
      const second = load(Promise.resolve(healthy));
      try {
        const bundle = await second;
        const eofObservedAt = performance.now() + performance.timeOrigin;
        expect(settled).toBe(false);
        expect(templateManager.getBundle(url)).toBe(bundle);
        expect(healthy.onMTSScriptsLoaded).toHaveBeenCalledWith(
          url,
          false,
          bundle,
        );
        expect(healthy.onBTSScriptsLoaded).toHaveBeenCalledWith(
          url,
          false,
          bundle,
        );
        if (waitingFor === 'background registration') {
          await backgroundStarted.promise;
          expect(markTiming).toHaveBeenCalledWith(
            'decode_end',
            undefined,
            expect.any(Number),
          );
          expect(flushTimingInfo).toHaveBeenCalledTimes(1);
        } else {
          expect(markTiming).not.toHaveBeenCalled();
        }
        ready.resolve();
        expect(await first).toBe(bundle);
        const decodeMarks = markTiming.mock.calls.filter(([name]) =>
          name.startsWith('decode_')
        );
        expect(decodeMarks).toEqual([
          ['decode_start', undefined, expect.any(Number)],
          ['decode_end', undefined, expect.any(Number)],
        ]);
        expect(decodeMarks[1]![2]).toBeGreaterThanOrEqual(decodeMarks[0]![2]);
        expect(decodeMarks[1]![2]).toBeLessThanOrEqual(eofObservedAt);
        expect(flushTimingInfo).toHaveBeenCalledTimes(1);
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      } finally {
        ready.resolve();
        await Promise.all([first, second]);
      }
    },
  );

  test('should exchange worker-level heartbreak ack messages', async () => {
    const postMessageSpy = rstest.spyOn(globalThis, 'postMessage');

    try {
      const startedAt = performance.now();
      let heartbreakMessages = postMessageSpy.mock.calls.filter(
        ([message]) => isHeartbreakMessage(message),
      );

      while (
        heartbreakMessages.length < 2
        && performance.now() - startedAt < 5000
      ) {
        await new Promise(resolve => setTimeout(resolve, 50));
        heartbreakMessages = postMessageSpy.mock.calls.filter(
          ([message]) => isHeartbreakMessage(message),
        );
      }

      expect(heartbreakMessages.length).toBeGreaterThanOrEqual(2);
    } finally {
      postMessageSpy.mockRestore();
    }
  });

  test('should encode and decode correctly with version 1', async () => {
    const templateUrl = 'http://example.com/template_version_test';
    const encoded = encode(sampleTasm);

    // Verify version in encoded buffer
    const view = new DataView(encoded.buffer);
    const magic0 = view.getUint32(0, true);
    const magic1 = view.getUint32(4, true);
    expect(magic0).toBe(MagicHeader0);
    expect(magic1).toBe(MagicHeader1);
    const version = view.getUint32(8, true);
    expect(version).toBe(1);

    // Mock fetch
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoded);
        controller.close();
      },
    });
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body: stream,
    });

    await templateManager.fetchBundle(
      templateUrl,
      Promise.resolve(mockLynxViewInstance),
      mockLynxView,
      false,
      false,
      false,
      false,
    );

    // Verify data using getCustomSection
    const customSections = templateManager.getBundle(templateUrl)
      ?.customSections;
    const decoder = new TextDecoder('utf-16le');
    const decodedCustomSections = JSON.parse(
      decoder.decode(customSections as unknown as Uint8Array),
    );
    expect(decodedCustomSections).toEqual(sampleTasm.customSections);
  });

  test.each([false, true])(
    'registers styles before main-thread execution (reject=%s)',
    async reject => {
      const templateUrl =
        `http://example.com/styles_before_execution_${reject}`;
      const encoded = encode(sampleTasm);
      const view = new DataView(
        encoded.buffer,
        encoded.byteOffset,
        encoded.byteLength,
      );
      const labels: number[] = [];
      for (let offset = 12; offset < encoded.length;) {
        labels.push(view.getUint32(offset, true));
        offset += 8 + view.getUint32(offset + 4, true);
      }
      expect(labels.indexOf(TemplateSectionLabel.LepusCode)).toBeLessThan(
        labels.indexOf(TemplateSectionLabel.StyleInfo),
      );
      rstest.mocked(globalThis.fetch).mockResolvedValue(new Response(encoded));
      const instance = {
        ...mockLynxViewInstance,
        onMTSScriptsLoaded: rstest.fn(async () => {
          expect(mockLynxViewInstance.onStyleInfoReady).toHaveBeenCalledWith(
            templateUrl,
            expect.any(Object),
          );
          expect(templateManager.getStyleSheet(templateUrl)).toBeDefined();
          expect(instance.backgroundThread.markTiming).toHaveBeenCalledWith(
            'load_template_start',
          );
          if (reject) throw new Error('main-thread execution failed');
        }),
      } as unknown as LynxViewInstance;
      const pending = templateManager.fetchBundle(
        templateUrl,
        Promise.resolve(instance),
        mockLynxView,
        false,
        false,
        false,
        false,
      );
      if (reject) {
        await expect(pending).rejects.toThrow('main-thread execution failed');
        const recovered = await templateManager.fetchBundle(
          templateUrl,
          Promise.resolve(mockLynxViewInstance),
          mockLynxView,
          false,
          false,
          false,
          false,
        );
        expect(templateManager.getBundle(templateUrl)).toBe(recovered);
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      } else {
        await pending;
      }
      expect(instance.onMTSScriptsLoaded).toHaveBeenCalled();
    },
  );

  test('should wait for background chunks before resolving', async () => {
    const templateUrl = 'http://example.com/template_background_ready';
    const encoded = encode(sampleTasm);
    let resolveBackgroundChunks!: () => void;
    const backgroundChunksReady = new Promise<void>(resolve => {
      resolveBackgroundChunks = resolve;
    });
    const lynxViewInstance = {
      ...mockLynxViewInstance,
      onBTSScriptsLoaded: rstest.fn(() => backgroundChunksReady),
    } as unknown as LynxViewInstance;
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoded);
        controller.close();
      },
    });
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body: stream,
    });

    let settled = false;
    const fetchPromise = templateManager.fetchBundle(
      templateUrl,
      Promise.resolve(lynxViewInstance),
      mockLynxView,
      false,
      false,
      false,
      false,
    ).then(() => {
      settled = true;
    });
    const startedAt = performance.now();
    while (
      !lynxViewInstance.onBTSScriptsLoaded.mock.calls.length
      && performance.now() - startedAt < 5000
    ) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }

    expect(lynxViewInstance.onBTSScriptsLoaded).toHaveBeenCalled();
    expect(settled).toBe(false);
    resolveBackgroundChunks();
    await fetchPromise;
  });

  test('should throw error for unsupported version', async () => {
    const templateUrl = 'http://example.com/template_unsupported_version';
    const encoded = encode(sampleTasm);
    const buffer = new Uint8Array(encoded);
    const view = new DataView(buffer.buffer);
    view.setUint32(8, 2, true); // Set version to 2

    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(buffer);
        controller.close();
      },
    });
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body: stream,
    });

    await expect(
      templateManager.fetchBundle(
        templateUrl,
        Promise.resolve(mockLynxViewInstance),
        mockLynxView,
        false,
        false,
        false,
        false,
      ),
    )
      .rejects.toThrow('Unsupported version: 2');

    // Verify template is removed
    expect(templateManager.getBundle(templateUrl)?.customSections)
      .toBeUndefined();
  });

  /*
  test('should throw error for create same template twice', () => {
    const templateUrl = 'http://example.com/template_duplicate_url_test';
    templateManager.createBundle(templateUrl);
    expect(() => {
      templateManager.createBundle(templateUrl);
    }).toThrow();
  });
  */

  test('renders a streamed card before trailing sections and EOF', async () => {
    const url = 'http://example.com/streamed-card.bundle';
    const encoded = encode({
      ...sampleTasm,
      appType: 'card',
      cardType: 'react',
      lepusCode: {
        root:
          'globalThis.renderPage = () => { const page = globalThis.__CreatePage("0", 0); globalThis.__SetID(page, "streamed-page"); };',
      },
      manifest: { '/app-service.js': 'module.exports = {};' },
      customSections: {
        ...sampleTasm.customSections,
        'extra.css': { encoding: 'CSS', content: { ruleList: [] } },
      },
    });
    const view = new DataView(
      encoded.buffer,
      encoded.byteOffset,
      encoded.byteLength,
    );
    let trailingOffset = 12;
    while (
      view.getUint32(trailingOffset, true)
        !== TemplateSectionLabel.CustomSectionsStyleInfo
    ) {
      trailingOffset += 8 + view.getUint32(trailingOffset + 4, true);
    }
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(value) {
        controller = value;
      },
    });
    rstest.mocked(globalThis.fetch).mockResolvedValue(new Response(stream));
    rstest.stubGlobal('cancelAnimationFrame', rstest.fn());
    const parent = document.createElement('div') as LynxViewElement;
    const root = parent.attachShadow({ mode: 'open' });
    root.adoptedStyleSheets ??= [];
    const realm = {} as typeof globalThis;
    const instance = new LynxViewInstance(
      parent,
      {},
      {},
      url,
      root,
      {
        globalWindow: realm,
        loadScript: async blobUrl => {
          expect(instance.template?.config?.isLazy).toBe('false');
          expect(instance.template?.styleSheet).toBeDefined();
          expect(instance.template?.customSections).toBeDefined();
          new Function('globalThis', await resolveObjectURL(blobUrl)!.text())(
            realm,
          );
        },
        loadScriptSync: rstest.fn(),
      },
      false,
      undefined,
    );
    rstest.spyOn(instance.backgroundThread, 'startWebWorker')
      .mockImplementation(() => {});
    rstest.spyOn(instance.backgroundThread, 'updateBTSChunk')
      .mockResolvedValue();
    const started = Promise.withResolvers<void>();
    const markTiming = rstest.spyOn(instance.backgroundThread, 'markTiming');
    const startBTS = rstest.spyOn(instance.backgroundThread, 'startBTS')
      .mockImplementation(() => started.resolve());
    let settled = false;
    const load = templateManager.fetchBundle(
      url,
      Promise.resolve(instance),
      parent,
      false,
      false,
      false,
      false,
    );
    void load.then(() => {
      settled = true;
    });
    try {
      controller.enqueue(encoded.subarray(0, trailingOffset));
      await started.promise;
      expect(root.querySelector('#streamed-page')).not.toBeNull();
      expect(settled).toBe(false);
      expect(markTiming).toHaveBeenCalledWith(
        'decode_start',
        undefined,
        expect.any(Number),
      );
      expect(markTiming.mock.calls.filter(([name]) => name === 'decode_end'))
        .toHaveLength(0);
      controller.enqueue(encoded.subarray(trailingOffset));
    } finally {
      controller.close();
      await load;
    }
    expect(startBTS).toHaveBeenCalledTimes(1);
    expect(markTiming.mock.calls.filter(([name]) => name === 'decode_end'))
      .toHaveLength(1);
    expect(root.querySelectorAll('#streamed-page')).toHaveLength(1);
  });

  test.each(['main', 'background'] as const)(
    'rejects %s startup before EOF while retaining shared bytes for retry',
    async thread => {
      const url = 'http://example.com/stream-retry-' + thread + '.bundle';
      const encoded = encode({
        ...sampleTasm,
        appType: 'card',
        cardType: 'react',
      });
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({
        start(value) {
          controller = value;
        },
      });
      rstest.mocked(globalThis.fetch).mockResolvedValue(new Response(stream));
      const error = new Error('startup failed');
      const instance = {
        ...mockLynxViewInstance,
        onMTSScriptsLoaded: rstest.fn(async () => {
          if (thread === 'main') throw error;
        }),
        onBTSScriptsLoaded: rstest.fn(async () => {
          if (thread === 'background') throw error;
        }),
      } as unknown as LynxViewInstance;
      let closed = false;
      try {
        const first = templateManager.fetchBundle(
          url,
          Promise.resolve(instance),
          mockLynxView,
          false,
          false,
          false,
          false,
        );
        const rejected = expect(first).rejects.toBe(error);
        controller.enqueue(encoded);
        await rejected;
        const decoded = templateManager.getBundle(url)!;
        expect(decoded.config?.isLazy).toBe('false');
        if (thread === 'main') {
          expect(instance.onBTSScriptsLoaded).not.toHaveBeenCalled();
        }
        const healthy = {
          ...mockLynxViewInstance,
          onMTSScriptsLoaded: rstest.fn(),
          onBTSScriptsLoaded: rstest.fn(),
        } as unknown as LynxViewInstance;
        const retry = templateManager.fetchBundle(
          url,
          Promise.resolve(healthy),
          mockLynxView,
          false,
          false,
          false,
          false,
        );
        controller.close();
        closed = true;
        const bundle = await retry;
        expect(bundle).toBe(decoded);
        expect(bundle.config?.isLazy).toBe('false');
        expect(templateManager.getBundle(url)).toBe(bundle);
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        expect(healthy.onMTSScriptsLoaded).toHaveBeenCalledTimes(1);
        expect(healthy.onBTSScriptsLoaded).toHaveBeenCalledTimes(1);
        for (const blobUrl of Object.values(bundle.lepusCode!)) {
          expect(resolveObjectURL(blobUrl)).toBeDefined();
        }
      } finally {
        if (!closed) controller.close();
      }
    },
  );

  test('should handle streaming', async () => {
    const encoded = encode(sampleTasm);

    const stream = new ReadableStream({
      async start(controller) {
        const chunkSize = 10;
        for (let i = 0; i < encoded.length; i += chunkSize) {
          controller.enqueue(encoded.slice(i, i + chunkSize));
          await new Promise(resolve => setTimeout(resolve, 1));
        }
        controller.close();
      },
    });
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body: stream,
    });

    await templateManager.fetchBundle(
      'http://example.com/template',
      Promise.resolve(mockLynxViewInstance),
      mockLynxView,
      false,
      false,
      false,
      false,
    );

    // Verify data using getCustomSection
    const customSections = templateManager.getBundle(
      'http://example.com/template',
    )?.customSections;
    const decoder = new TextDecoder('utf-16le');
    const decodedCustomSections = JSON.parse(
      decoder.decode(customSections as unknown as Uint8Array),
    );
    expect(decodedCustomSections).toEqual(sampleTasm.customSections);
  });

  /*
  test('should remove template correctly', () => {
    const templateUrl = 'http://example.com/template_to_remove';
    templateManager.createBundle(templateUrl);

    // Manually set a custom section to verify existence
    templateManager.setCustomSection(templateUrl, { test: 'data' });
    expect(templateManager.getBundle(templateUrl)?.customSections).toEqual({
      test: 'data',
    });

    templateManager.removeBundle(templateUrl);

    expect(templateManager.getBundle(templateUrl)?.customSections)
      .toBeUndefined();
  });
  */

  test('reports a decode failure when the response breaks after decoding starts', async () => {
    const url = 'http://example.com/broken-stream-timing.bundle';
    const encoded = encode({
      ...sampleTasm,
      appType: 'card',
      cardType: 'react',
      manifest: { '/app-service.js': 'module.exports = {};' },
    });
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    rstest.mocked(globalThis.fetch).mockResolvedValue(
      new Response(
        new ReadableStream<Uint8Array>({
          start(value) {
            controller = value;
          },
        }),
      ),
    );
    const started = Promise.withResolvers<void>();
    const failureReported = Promise.withResolvers<void>();
    const markTiming = rstest.fn((name: string) => {
      if (name === DECODE_FAILED_TIMING_KEY) failureReported.resolve();
    });
    const load = templateManager.fetchBundle(
      url,
      Promise.resolve(
        {
          ...mockLynxViewInstance,
          templateUrl: url,
          backgroundThread: { markTiming, flushTimingInfo: rstest.fn() },
          onBTSScriptsLoaded: rstest.fn(() => started.resolve()),
        } as unknown as LynxViewInstance,
      ),
      mockLynxView,
      false,
      false,
      false,
      false,
    );
    const rejected = expect(load).rejects.toThrow();
    controller.enqueue(encoded);
    await started.promise;
    controller.error(new Error('connection lost'));
    await rejected;
    await failureReported.promise;
    expect(markTiming.mock.calls.map(([name]) => name)).not.toContain(
      'decode_end',
    );
  });

  test('should clean up template on stream error', async () => {
    const templateUrl = 'http://example.com/template_stream_error';
    const encoded = encode(sampleTasm);
    // Get valid header (8 bytes magic + 4 bytes version)
    const header = encoded.slice(0, 12);

    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(header);
        controller.error(new Error('Stream failed'));
      },
    });
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body: stream,
    });

    await expect(
      templateManager.fetchBundle(
        templateUrl,
        Promise.resolve(mockLynxViewInstance),
        mockLynxView,
        false,
        false,
        false,
        false,
      ),
    ).rejects.toThrow('Stream failed');

    expect(templateManager.getBundle(templateUrl)?.customSections)
      .toBeUndefined();
  });

  test('should handle overrideConfig correctly', async () => {
    const templateUrl = 'http://example.com/template_override_test';
    const encoded = encode(sampleTasm);

    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoded);
        controller.close();
      },
    });
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body: stream,
    });

    const overrideConfig = {
      cardType: 'override-card',
      isExternalBundle: 'true',
    };

    await templateManager.fetchBundle(
      templateUrl,
      Promise.resolve(mockLynxViewInstance),
      mockLynxView,
      false,
      false,
      false,
      false,
      overrideConfig as any,
    );

    // Verify config was merged and passed to instance
    expect(mockLynxViewInstance.onPageConfigReady).toHaveBeenCalledWith(
      expect.objectContaining({
        cardType: 'override-card',
        foo: 'bar',
      }),
    );
    expect(mockLynxViewInstance.onBTSScriptsLoaded).toHaveBeenCalledWith(
      templateUrl,
      true,
      expect.any(Object),
    );
  });

  test('should keep encoded external bundle mode over runtime fallback', async () => {
    const templateUrl = 'http://example.com/template_encoded_mode_test';
    const encoded = encode({
      ...sampleTasm,
      pageConfig: {
        ...sampleTasm.pageConfig,
        isExternalBundle: 'true',
        isLazy: 'false',
      },
    });

    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoded);
        controller.close();
      },
    });
    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body: stream,
    });

    await templateManager.fetchBundle(
      templateUrl,
      Promise.resolve(mockLynxViewInstance),
      mockLynxView,
      false,
      false,
      false,
      false,
      { isExternalBundle: 'false', isLazy: 'true' },
    );

    expect(mockLynxViewInstance.onPageConfigReady).toHaveBeenCalledWith(
      expect.objectContaining({
        isExternalBundle: 'true',
        isLazy: 'false',
      }),
    );
    expect(mockLynxViewInstance.onMTSScriptsLoaded).toHaveBeenCalledWith(
      templateUrl,
      false,
      expect.any(Object),
    );
    expect(mockLynxViewInstance.onBTSScriptsLoaded).toHaveBeenCalledWith(
      templateUrl,
      true,
      expect.any(Object),
    );
  });

  test('should reuse a bundle and ignore a later overrideConfig', async () => {
    const templateUrl = 'http://example.com/template_override_blob_test';
    const encoded = encode({
      ...sampleTasm,
      manifest: {
        '/app-service.js': 'module.exports = "background";',
      },
    });

    (globalThis.fetch as any).mockImplementation(() => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(encoded);
          controller.close();
        },
      });
      return Promise.resolve({
        ok: true,
        status: 200,
        statusText: 'OK',
        body: stream,
      });
    });

    await templateManager.fetchBundle(
      templateUrl,
      Promise.resolve(mockLynxViewInstance),
      mockLynxView,
      false,
      false,
      false,
      false,
      {
        cardType: 'first-card',
        enableCSSSelector: 'true',
      },
    );

    const oldBundle = templateManager.getBundle(templateUrl);
    expect(Object.values(oldBundle?.lepusCode ?? {}).length).toBeGreaterThan(0);
    expect(Object.values(oldBundle?.backgroundCode ?? {}).length)
      .toBeGreaterThan(0);

    const createBundleSpy = rstest.spyOn(templateManager, 'createBundle');
    const revokeObjectURLSpy = rstest.spyOn(URL, 'revokeObjectURL');
    try {
      await templateManager.fetchBundle(
        templateUrl,
        Promise.resolve(mockLynxViewInstance),
        mockLynxView,
        false,
        false,
        false,
        false,
        {
          cardType: 'ignored-card',
        },
      );

      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(templateManager.getBundle(templateUrl)).toBe(oldBundle);
      expect(templateManager.getBundle(templateUrl)?.config?.cardType)
        .toBe('first-card');
      expect(createBundleSpy).not.toHaveBeenCalled();
      expect(revokeObjectURLSpy).not.toHaveBeenCalled();
    } finally {
      createBundleSpy.mockRestore();
      revokeObjectURLSpy.mockRestore();
    }
  });

  test('should not dispose a cached bundle for a later overrideConfig', async () => {
    const templateUrl = 'http://example.com/template_override_conflict_test';
    const encoded = encode(sampleTasm);

    (globalThis.fetch as any).mockImplementation(() => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(encoded);
          controller.close();
        },
      });
      return Promise.resolve({
        ok: true,
        status: 200,
        statusText: 'OK',
        body: stream,
      });
    });

    await templateManager.fetchBundle(
      templateUrl,
      Promise.resolve(mockLynxViewInstance),
      mockLynxView,
      false,
      false,
      false,
      false,
      { cardType: 'first-card' },
    );

    const oldBundle = templateManager.getBundle(templateUrl);
    expect(oldBundle?.styleSheet).toBeDefined();
    const createBundleSpy = rstest.spyOn(templateManager, 'createBundle');
    const revokeObjectURLSpy = rstest.spyOn(URL, 'revokeObjectURL');
    const freeStyleSheetSpy = rstest.spyOn(oldBundle!.styleSheet!, 'free');
    try {
      await templateManager.fetchBundle(
        templateUrl,
        Promise.resolve(mockLynxViewInstance),
        mockLynxView,
        false,
        false,
        false,
        false,
        { cardType: 'ignored-card' },
      );

      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(templateManager.getBundle(templateUrl)).toBe(oldBundle);
      expect(templateManager.getBundle(templateUrl)?.config?.cardType)
        .toBe('first-card');
      expect(createBundleSpy).not.toHaveBeenCalled();
      expect(revokeObjectURLSpy).not.toHaveBeenCalled();
      expect(freeStyleSheetSpy).not.toHaveBeenCalled();
    } finally {
      createBundleSpy.mockRestore();
      revokeObjectURLSpy.mockRestore();
      freeStyleSheetSpy.mockRestore();
    }
  });

  test('should ignore a later overrideConfig while the URL is loading', async () => {
    const templateUrl =
      'http://example.com/template_concurrent_override_conflict_test';
    const encoded = encode(sampleTasm);
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
      },
    });

    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body: stream,
    });

    const firstLoad = templateManager.fetchBundle(
      templateUrl,
      Promise.resolve(mockLynxViewInstance),
      mockLynxView,
      false,
      false,
      false,
      false,
      { cardType: 'first-card' },
    );

    const secondLoad = templateManager.fetchBundle(
      templateUrl,
      Promise.resolve(mockLynxViewInstance),
      mockLynxView,
      false,
      false,
      false,
      false,
      { cardType: 'ignored-card' },
    );

    streamController.enqueue(encoded);
    streamController.close();
    await Promise.all([firstLoad, secondLoad]);

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(templateManager.getBundle(templateUrl)?.config?.cardType)
      .toBe('first-card');
  });

  test('should load web-core.main-thread.json correctly', async () => {
    const jsonContent = {
      'styleInfo': {
        '0': {
          'rules': [],
          'content': [],
        },
      },
      'lepusCode': {
        'app-service.js':
          'globalThis.runtime = lynxCoreInject.tt; globalThis.__lynx_worker_type = \'background\'',
        'manifest-chunk.js': 'module.exports = \'hello\';',
        'manifest-chunk2.js': 'module.exports = \'world\';',
      },
      'manifest': {
        '/app-service.js':
          'globalThis.runtime = lynxCoreInject.tt; globalThis.__lynx_worker_type = \'background\'',
        '/manifest-chunk.js': 'module.exports = \'hello\';',
        '/manifest-chunk2.js': 'module.exports = \'world\';',
        '/json': '{}',
      },
      'customSections': {},
      'cardType': 'react',
      'appType': 'card',
      'pageConfig': {
        'enableFiberArch': true,
        'useLepusNG': true,
        'enableReuseContext': true,
        'bundleModuleMode': 'ReturnByFunction',
        'templateDebugUrl': '',
        'debugInfoOutside': true,
        'defaultDisplayLinear': true,
        'enableCSSInvalidation': true,
        'enableCSSSelector': true,
        'enableLepusDebug': false,
        'enableRemoveCSSScope': true,
        'targetSdkVersion': '2.10',
      },
    };

    const jsonString = JSON.stringify(jsonContent);
    const encoded = new TextEncoder().encode(jsonString);

    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoded);
        controller.close();
      },
    });

    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body: stream,
    });

    const templateUrl = 'http://example.com/web-core.main-thread.json';
    await templateManager.fetchBundle(
      templateUrl,
      Promise.resolve(mockLynxViewInstance),
      mockLynxView,
      false,
      false,
      false,
      false,
      { isExternalBundle: 'true' },
    );

    // Verify config
    expect(mockLynxViewInstance.onPageConfigReady).toHaveBeenCalledWith(
      expect.objectContaining(
        Object.fromEntries(
          Object.entries(jsonContent.pageConfig).map((
            [k, v],
          ) => [k, String(v)]),
        ),
      ),
    );

    // Verify style info
    expect(mockLynxViewInstance.onStyleInfoReady).toHaveBeenCalled();

    // Verify script decoding (LepusCode)
    expect(mockLynxViewInstance.onMTSScriptsLoaded).toHaveBeenCalled();
    expect(mockLynxViewInstance.onBTSScriptsLoaded).toHaveBeenCalledWith(
      templateUrl,
      true,
      expect.any(Object),
    );
  });

  test('should detect lazy appType from lepusCode.root prefix for json template', async () => {
    const jsonContent = {
      'lepusCode': {
        'root': '(function (globDynamicComponentEntry) {})',
      },
      'pageConfig': {},
    };

    const jsonString = JSON.stringify(jsonContent);
    const encoded = new TextEncoder().encode(jsonString);

    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoded);
        controller.close();
      },
    });

    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body: stream,
    });

    const templateUrl = 'http://example.com/lazy.json';
    await templateManager.fetchBundle(
      templateUrl,
      Promise.resolve(mockLynxViewInstance),
      mockLynxView,
      false,
      false,
      false,
      false,
    );

    // Verify config has appType = lazy and isLazy = true
    expect(mockLynxViewInstance.onPageConfigReady).toHaveBeenCalledWith(
      expect.objectContaining({
        appType: 'lazy',
        isLazy: 'true',
      }),
    );
  });

  test('should not result in partial bundle when fetchBundle is called twice concurrently', async () => {
    const encoded = encode(sampleTasm);

    const stream = new ReadableStream({
      async start(controller) {
        // Enqueue with a small delay so concurrent requests wait
        await new Promise(resolve => setTimeout(resolve, 10));
        controller.enqueue(encoded);
        controller.close();
      },
    });

    (globalThis.fetch as any).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body: stream,
    });

    const instance1 = {
      ...mockLynxViewInstance,
      onPageConfigReady: rstest.fn(),
      backgroundThread: { markTiming: rstest.fn() },
    };
    const instance2 = {
      ...mockLynxViewInstance,
      onPageConfigReady: rstest.fn(),
      backgroundThread: { markTiming: rstest.fn() },
    };

    // Trigger both concurrently
    await Promise.all([
      templateManager.fetchBundle(
        'http://example.com/template_concurrent',
        Promise.resolve(instance1 as unknown as LynxViewInstance),
        mockLynxView,
        false,
        false,
        false,
        false,
      ),
      templateManager.fetchBundle(
        'http://example.com/template_concurrent',
        Promise.resolve(instance2 as unknown as LynxViewInstance),
        mockLynxView,
        false,
        false,
        false,
        false,
      ),
    ]);

    // Verify both finish correctly
    const customSections = templateManager.getBundle(
      'http://example.com/template_concurrent',
    )?.customSections;
    const decoder = new TextDecoder('utf-16le');
    const decodedCustomSections = JSON.parse(
      decoder.decode(customSections as unknown as Uint8Array),
    );
    expect(decodedCustomSections).toEqual(sampleTasm.customSections);
    expect(instance1.onPageConfigReady).toHaveBeenCalled();
    expect(instance2.onPageConfigReady).toHaveBeenCalled();
  });
  /**
   * A `fetch` event listener on the view answers before the decode worker
   * fetches, and the worker reads and decodes the body it is handed.
   */
  describe('fetch event', () => {
    const decodeCustomSections = (url: string) =>
      JSON.parse(
        new TextDecoder('utf-16le').decode(
          templateManager.getBundle(url)
            ?.customSections as unknown as Uint8Array,
        ),
      );
    const load = (url: string, view: EventTarget) =>
      templateManager.fetchBundle(
        url,
        Promise.resolve(mockLynxViewInstance),
        view,
        false,
        false,
        false,
        false,
      );

    test('decodes the response given to respondWith() without fetching', async () => {
      const templateUrl = 'http://example.com/template_fetch_event';
      const view = document.createElement('div');
      const requests: Request[] = [];
      view.addEventListener('fetch', (event) => {
        const fetchEvent = event as LynxFetchEvent;
        requests.push(fetchEvent.request);
        fetchEvent.respondWith(
          Promise.resolve(new Response(encode(sampleTasm))),
        );
      });

      await load(templateUrl, view);

      expect(globalThis.fetch).not.toHaveBeenCalled();
      expect(requests).toHaveLength(1);
      expect(requests[0]!.url).toBe(templateUrl);
      expect(requests[0]!.headers.get('Accept')).toBe(
        'application/octet-stream, application/json',
      );
      expect(decodeCustomSections(templateUrl)).toEqual(
        sampleTasm.customSections,
      );
      expect(mockLynxViewInstance.onPageConfigReady).toHaveBeenCalled();
    });

    test('lets the worker fetch when no listener responds', async () => {
      const templateUrl = 'http://example.com/template_fetch_event_unhandled';
      const view = document.createElement('div');
      const listener = rstest.fn();
      view.addEventListener('fetch', listener);
      (globalThis.fetch as any).mockResolvedValue(
        new Response(encode(sampleTasm)),
      );

      await load(templateUrl, view);

      expect(listener).toHaveBeenCalledTimes(1);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        templateUrl,
        expect.anything(),
      );
      expect(decodeCustomSections(templateUrl)).toEqual(
        sampleTasm.customSections,
      );
    });

    test('retries an external decode after its fetch event rejects', async () => {
      const url = 'http://example.com/retry-external-event.bundle';
      const view = document.createElement('div');
      const loadExternal = () =>
        templateManager.fetchBundle(
          url,
          Promise.resolve(mockLynxViewInstance),
          view,
          false,
          false,
          false,
          false,
          { isExternalBundle: 'true' },
        );
      view.addEventListener('fetch', event => {
        (event as LynxFetchEvent).respondWith(Response.error());
      }, { once: true });
      await expect(loadExternal()).rejects.toBeInstanceOf(TypeError);

      view.addEventListener('fetch', event => {
        (event as LynxFetchEvent).respondWith(new Response(encode(sampleTasm)));
      }, { once: true });
      expect((await loadExternal()).config?.isExternalBundle).toBe('true');
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    test('rejects and forgets the bundle on a network error', async () => {
      const templateUrl = 'http://example.com/template_fetch_event_error';
      const view = document.createElement('div');
      view.addEventListener('fetch', (event) => {
        (event as LynxFetchEvent).respondWith(Response.error());
      });

      await expect(load(templateUrl, view)).rejects.toBeInstanceOf(TypeError);
      expect(templateManager.getBundle(templateUrl)).toBeUndefined();

      // The url is not stuck: the next load fires the event again.
      const retry = document.createElement('div');
      retry.addEventListener('fetch', (event) => {
        (event as LynxFetchEvent).respondWith(
          new Response(encode(sampleTasm)),
        );
      });
      await load(templateUrl, retry);
      expect(decodeCustomSections(templateUrl)).toEqual(
        sampleTasm.customSections,
      );
    });

    test('fails a request it cannot build without sticking the url', async () => {
      // `Request` rejects a url with credentials, as `fetch()` does.
      const templateUrl = 'http://user:secret@example.com/template_credentials';
      const view = document.createElement('div');

      const first = await load(templateUrl, view).catch((error) => error);
      expect(first).toBeInstanceOf(TypeError);
      expect(templateManager.getBundle(templateUrl)).toBeUndefined();

      // A stuck url would hand back the rejection of the first load.
      const second = await load(templateUrl, view).catch((error) => error);
      expect(second).toBeInstanceOf(TypeError);
      expect(second).not.toBe(first);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    test('fails a response it cannot post without sticking the url', async () => {
      const firstUrl = 'http://example.com/template_shared_response_a';
      const secondUrl = 'http://example.com/template_shared_response_b';
      const view = document.createElement('div');
      // One `Response` for two urls: its body can only be posted once.
      const shared = new Response(encode(sampleTasm));
      view.addEventListener('fetch', (event) => {
        (event as LynxFetchEvent).respondWith(shared);
      });

      const [first, second] = await Promise.allSettled([
        load(firstUrl, view),
        load(secondUrl, view),
      ]);
      expect(first.status).toBe('fulfilled');
      expect(second.status).toBe('rejected');
      expect(templateManager.getBundle(secondUrl)).toBeUndefined();

      // The url is not stuck: the next load fires the event again.
      const retry = document.createElement('div');
      retry.addEventListener('fetch', (event) => {
        (event as LynxFetchEvent).respondWith(
          new Response(encode(sampleTasm)),
        );
      });
      await load(secondUrl, retry);
      expect(decodeCustomSections(secondUrl)).toEqual(
        sampleTasm.customSections,
      );
    });

    test('rejects a response the worker cannot use', async () => {
      const templateUrl = 'http://example.com/template_fetch_event_404';
      const view = document.createElement('div');
      view.addEventListener('fetch', (event) => {
        (event as LynxFetchEvent).respondWith(
          new Response('missing', { status: 404, statusText: 'Not Found' }),
        );
      });

      await expect(load(templateUrl, view)).rejects.toThrow(
        'Failed to fetch template: Not Found',
      );
    });
  });

  /**
   * The markup path, end to end through the worker.
   *
   * A markup card is decoded in the worker like any other artifact, and it is
   * reached the way the worker reaches everything else: `handleStream` reads the
   * 8 byte header, dispatches JSON on `{` and a bundle on the magic header, and
   * what is left over is a markup card. It is the only artifact that cannot be
   * streamed - the XML parser has no incremental mode - so it is the one that
   * waits for the whole response, and putting it last is what keeps the two that
   * do stream from paying for it.
   *
   * The conversion happens in a lazily loaded chunk and emits the ordinary
   * `Configurations` / `StyleInfo` / `LepusCode` / `Manifest` sections. The main
   * thread has no markup branch at all, so what these assert is precisely that -
   * a markup card arrives through the same section handler, and completes through
   * the same `done`, as a built card.
   */
  describe('markup cards', () => {
    const markupSource = [
      '<!doctype lynx>',
      `<lynx engine-version="4.2" config='{"defaultDisplayLinear":false,"asyncRedirect":false}'>`,
      // The viewport, root-relative and font-scale units are load bearing, not
      // decoration: they are what makes `transformVW` / `transformVH` /
      // `transformREM` / `transformSP` observable in the decoded bytes. Without
      // them those flags are no-ops and any test comparing two loads would agree
      // however they were propagated.
      '<style>.a{color:red;display:linear;width:10vw;height:20vh;font-size:2rem;margin:3sp}</style>',
      '<script thread="main">globalThis.__mts = 1;</script>',
      '<script thread="background">globalThis.__bts = 1;</script>',
      '</lynx>',
    ].join('\n');
    const mainOnlyMarkupSource = markupSource.replace(
      '<script thread="background">globalThis.__bts = 1;</script>\n',
      '',
    );

    function serveBytes(bytes: Uint8Array, chunkSize = bytes.length) {
      const stream = new ReadableStream({
        start(controller) {
          for (let offset = 0; offset < bytes.length; offset += chunkSize) {
            controller.enqueue(bytes.slice(offset, offset + chunkSize));
          }
          controller.close();
        },
      });
      (globalThis.fetch as any).mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        body: stream,
      });
    }

    function serveText(text: string, chunkSize?: number) {
      const bytes = new TextEncoder().encode(text);
      serveBytes(bytes, chunkSize ?? bytes.length);
    }

    function load(url: string, transforms = false) {
      return templateManager.fetchBundle(
        url,
        Promise.resolve(mockLynxViewInstance),
        mockLynxView,
        transforms,
        transforms,
        transforms,
        transforms,
      );
    }

    test('loads a markup card and resolves the load', async () => {
      const url = 'http://example.com/card.xml';
      serveText(markupSource);

      await load(url);

      const bundle = templateManager.getBundle(url);
      expect(bundle).toBeDefined();
      expect(bundle!.config).toMatchObject({
        cardType: 'react',
        isLazy: 'false',
        enableCSSSelector: 'true',
        defaultDisplayLinear: 'false',
        asyncRedirect: 'false',
      });
      expect(bundle!.styleSheet).toBeDefined();
      expect(Object.keys(bundle!.lepusCode ?? {})).toStrictEqual(['root']);
      expect(Object.keys(bundle!.backgroundCode ?? {})).toStrictEqual([
        '/app-service.js',
      ]);

      // Same callbacks, same order, as a bundle card.
      expect(mockLynxViewInstance.onPageConfigReady).toHaveBeenCalled();
      expect(mockLynxViewInstance.onStyleInfoReady).toHaveBeenCalledWith(
        url,
        expect.any(Object),
      );
      expect(mockLynxViewInstance.onMTSScriptsLoaded).toHaveBeenCalledWith(
        url,
        false,
        expect.any(Object),
      );
      expect(mockLynxViewInstance.onBTSScriptsLoaded).toHaveBeenCalledWith(
        url,
        false,
        expect.any(Object),
      );
    });

    test.each(['cold', 'cached'] as const)(
      'starts background scripts while external main scripts are pending (%s)',
      async (cache) => {
        const url = `http://example.com/pending-main-${cache}.xml`;
        serveText(
          markupSource.replace(
            '</lynx>',
            '<script thread="main" src="https://example.com/main.js"/>\n</lynx>',
          ),
        );
        if (cache === 'cached') await load(url);

        const mainScripts = Promise.withResolvers<void>();
        const loading = templateManager.fetchBundle(
          url,
          Promise.resolve(
            {
              ...mockLynxViewInstance,
              onMTSScriptsLoaded: rstest.fn(() => mainScripts.promise),
              onBTSScriptsLoaded: rstest.fn(() => mainScripts.resolve()),
            } as unknown as LynxViewInstance,
          ),
          mockLynxView,
          false,
          false,
          false,
          false,
        );
        await loading;
      },
    );

    test('registers an empty app-service entry for a main-only card', async () => {
      const url = 'http://example.com/main-only.xml';
      serveText(mainOnlyMarkupSource);

      await load(url);

      const bundle = templateManager.getBundle(url);
      expect(Object.keys(bundle?.backgroundCode ?? {})).toStrictEqual([
        '/app-service.js',
      ]);
      expect(mockLynxViewInstance.onBTSScriptsLoaded).toHaveBeenCalledWith(
        url,
        false,
        expect.any(Object),
      );
    });

    /**
     * The whole claim of the markup path, end to end: a hand-written card is
     * compiled in the browser into the bundle a build would have produced, and
     * loading it is therefore the same act as loading that bundle.
     *
     * Asserted on what the worker actually posts, because that is the entire
     * interface between the two threads. The section *order* matters as much as
     * the payloads: a markup card is not adapted into the section sequence, it
     * produces the encoder's own sequence, because after compiling
     * `handleMarkup` hands the bytes back to `handleStream` and the ordinary
     * binary reader takes over. If it were reordered, adapted, or given the wrong
     * transform flags on the way through, these would diverge.
     *
     * Binary payloads are copied out of the message before it is posted: the
     * worker transfers their `ArrayBuffer`s, so reading them afterwards would
     * find them detached. The `StyleInfo` payload is a decoded style sheet,
     * recorded by its style content.
     */
    test('is indistinguishable from loading the bundle compiled from it', async () => {
      const compiled = encodeLynxXML(markupSource);
      expect(compiled.success).toBe(true);
      const bundleBytes = (compiled as { buffer: Uint8Array }).buffer;

      function recordSections() {
        const seen: { label: number; bytes?: number[]; style?: string[] }[] =
          [];
        const original = globalThis.postMessage;
        const spy = rstest.spyOn(globalThis, 'postMessage')
          .mockImplementation(
            ((message: any, ...rest: any[]) => {
              if (message?.type === 'section') {
                seen.push({
                  label: message.label,
                  ...(message.data instanceof ArrayBuffer
                    ? { bytes: Array.from(new Uint8Array(message.data)) }
                    : {}),
                  ...(typeof message.data?.styleContent === 'string'
                    ? {
                      style: [
                        message.data.styleContent,
                        message.data.fontFaceContent,
                      ],
                    }
                    : {}),
                });
              }
              return (original as any).call(globalThis, message, ...rest);
            }) as any,
          );
        return { seen, restore: () => spy.mockRestore() };
      }

      async function sectionsOf(
        url: string,
        serve: () => void,
        transforms: boolean,
      ) {
        const recorder = recordSections();
        serve();
        await load(url, transforms);
        recorder.restore();
        return recorder.seen;
      }

      // Run under both flag settings. The card carries `vw`, `vh`, `rem` and `sp`, so
      // the transforms genuinely move the decoded style bytes - which is what
      // makes this sensitive to the flags being carried into the recursive
      // `handleStream` call rather than defaulted or dropped along the way.
      for (const transforms of [false, true]) {
        const suffix = transforms ? 'transformed' : 'plain';
        const asMarkup = await sectionsOf(
          `http://example.com/twin-${suffix}.xml`,
          () => serveText(markupSource),
          transforms,
        );
        const asBundle = await sectionsOf(
          `http://example.com/twin-${suffix}.web.bundle`,
          () => serveBytes(bundleBytes),
          transforms,
        );

        // Control: the recording saw a whole load, so an equality between two
        // empty arrays cannot be what passes here.
        expect(asMarkup).toHaveLength(5);
        expect(asMarkup).toStrictEqual(asBundle);
      }

      // And the two flag settings really do produce different bytes, so the
      // equality above cannot be holding because the transforms did nothing.
      const plain = await sectionsOf(
        'http://example.com/twin-a.xml',
        () => serveText(markupSource),
        false,
      );
      const transformed = await sectionsOf(
        'http://example.com/twin-b.xml',
        () => serveText(markupSource),
        true,
      );
      expect(plain).not.toStrictEqual(transformed);
    });

    /**
     * The document is reassembled from the 8 header bytes `handleStream` already
     * consumed plus the remainder, so how the response was split has to make no
     * difference. One byte at a time is the worst case for that seam.
     */
    test('loads a card delivered one byte at a time', async () => {
      const url = 'http://example.com/card-drip.xml';
      serveText(markupSource, 1);

      await load(url);
      expect(templateManager.getBundle(url)?.styleSheet).toBeDefined();
    });

    /**
     * A BOM and leading whitespace are the author's, not the tool's, so however
     * much of it there is the card still loads.
     *
     * This used to have a limit. When the markup check ran ahead of
     * `handleStream` it only ever saw 8 bytes, so a `<` pushed past byte 8 by a
     * BOM plus a few blank lines was not recognised and the card was reported as
     * a corrupt binary. Reaching markup by elimination removes the window
     * entirely: the padding here is deliberately far longer than 8 bytes.
     */
    test('tolerates a BOM and any amount of leading whitespace', async () => {
      const url = 'http://example.com/card-bom.xml';
      serveText('\ufeff\n \t\n \t\n \t\n \t\n \t\n \t\n' + markupSource);

      await load(url);
      expect(templateManager.getBundle(url)?.styleSheet).toBeDefined();
    });

    /**
     * A document that is markup but wrong is reported by the XML parser, in the
     * parser's own words and with an offset.
     */
    test('rejects an unparsable card with the parser\'s own message', async () => {
      const url = 'http://example.com/card-broken.xml';
      serveText('<lynx engine-version="1">never closed');

      await expect(load(url)).rejects.toThrow(
        /invalid TemplateBundle XML at offset \d+:/,
      );
    });

    /**
     * The cost of making markup the fallback, paid off deliberately.
     *
     * A corrupted bundle no longer stops at `Invalid Magic Header`; it reaches
     * the markup path like anything else that is not a bundle and not JSON. Left
     * alone it would come back as
     * `expected '<lynx engine-version="...">' root element`,
     * which points whoever is reading it at a markup bug in a file that is not
     * markup. So the two are told apart before the parser is even loaded, on
     * whether the content begins a tag at all, and a corrupt bundle keeps the
     * diagnosis it always had.
     */
    describe('bytes that are no kind of Lynx artifact', () => {
      test('a corrupted bundle is reported as a bad header, not as bad XML', async () => {
        const url = 'http://example.com/corrupt.bundle';
        const encoded = encode(sampleTasm);
        // One flipped bit in the magic header, the cheapest real corruption.
        // 'S' of 'SDRAWROF' becomes 0xac.
        expect(encoded[0]).toBe(0x53);
        encoded[0] = encoded[0]! ^ 0xff;
        serveBytes(encoded);

        const error = await load(url).then(
          () => undefined,
          (thrown: Error) => thrown,
        );
        expect(error).toBeDefined();
        expect(error!.message).toContain('Invalid Magic Header');
        // Not the XML parser's answer: that is the confusing outcome this
        // guards against.
        expect(error!.message).not.toContain('TemplateBundle XML');
        // The bytes that failed to match, so the reader can see how close it
        // was - 'DRAWROF' is still legible after the corrupted first byte.
        expect(error!.message).toContain('ac 44 52 41 57 52 4f 46');
      });

      test('a non-text payload is reported the same way', async () => {
        const url = 'http://example.com/not-lynx.gz';
        // A gzip member: real enough that a misconfigured server could serve it.
        serveBytes(
          new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0, 0, 0, 0, 0x00, 0x03]),
        );

        await expect(load(url)).rejects.toThrow(
          /Invalid Magic Header.*1f 8b 08 00 00 00 00 00/s,
        );
      });

      /**
       * The one input markup does *not* rescue, pinned because it is the
       * boundary of the fallback rather than an oversight.
       *
       * Markup is reached from the magic header check, which is downstream of
       * the eight byte header read, so a response too short to fill that header
       * never gets there and keeps the stream errors it always had. Making
       * markup work for a document shorter than eight bytes would mean moving
       * the read, and no useful card is that short.
       */
      test('a response too short for the header keeps the stream errors', async () => {
        serveText('<a>');
        await expect(load('http://example.com/tiny.xml')).rejects.toThrow(
          'Unexpected end of stream. Expected 8 bytes, got 3',
        );

        serveBytes(new Uint8Array(0));
        await expect(load('http://example.com/empty.xml')).rejects.toThrow(
          'Empty stream',
        );
      });
    });
  });
});
