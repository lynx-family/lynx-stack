// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The Lynx names of a card's main-thread script, and what the page calls of the
// realm.
//
// `NativeModules` is `undefined` here, as it is on native's main thread and in
// web-core. `lynx.module(name)`, which native's main thread has off by default
// and which reads the element's `mainThreadModules`, is not here: the realm
// (`ts/engine-realm/realm.ts`) adds it to `lynx`.
//
// What this realm tells the background script are calls of the host's functions
// (`background-calls.ts`), behind the host member `background()`. What that script
// asks of this realm is `__WebCoreWasmBackgroundRequests`.
//
// Card code has the names as globals of its realm, as in web-core: each is
// assigned once, before any card code runs. A bare name is looked up at each
// read, so `__globalProps`, assigned again at an update, and a function the
// card replaces reach code that has already run.
//
// This is not an Element PAPI implementation: every `__*` element member
// belongs to element-papi.ts, and background-thread-only bindings such as
// `lynxCoreInject` do not belong in this realm.

import type {
  BackgroundCalls,
  BackgroundRequests,
} from './background-calls.js';
import { createBackgroundQueries } from './background-queries.js';
import type { ElementPapi } from './element-papi.js';
import {
  type ContextEvent,
  createContext,
  type EventGlobals,
} from './event-target.js';
import { createIntersectionObservers } from './intersection-observer.js';
import type { WebCoreWasmNative } from './native.js';
import {
  sectionURL,
  styleSheetURL as sectionStyleSheetURL,
} from './section-url.js';

type Context = ReturnType<typeof createContext>;

/**
 * Whether a member of `element-papi.ts`'s PAPI is an Element PAPI member: every
 * `__` name except this runtime's own `__WebCoreWasm` entry points.
 */
function isElementPAPIName(name: string): boolean {
  return name.startsWith('__') && !name.startsWith('__WebCoreWasm');
}

/** What the page starts a card with. */
export interface Startup {
  /** The absolute URL of the card, which names its own container for chunks and style sheets. */
  cardUrl: string;
  initData: unknown;
  globalProps: Record<string, unknown>;
  /** The processor of the init data; empty for the default one. */
  initialProcessor: string;
  /** The screen `SystemInfo` reports. */
  screen: { pixelRatio: number; pixelWidth: number; pixelHeight: number };
  /** Whether the page has its data processed in the background, so that the card's `processData` is not called. */
  enableJSDataProcessor: boolean;
}

/** What the runtime of a card is made over: the card's host, the built-ins made before it, and what the page gave. */
export interface MainThreadParts {
  host: WebCoreWasmNative;
  papi: ElementPapi;
  startup: Startup;
}

/** The members `createMainThreadRuntime` returns, in the order of its `return`. */
export interface MainThreadRuntime {
  __WebCoreWasmBackgroundRequests: BackgroundRequests;
  __WebCoreWasmBoot: () => Promise<void>;
  __WebCoreWasmDispose: () => void;
  __WebCoreWasmUpdateData: (
    data: unknown,
    processorName: string,
  ) => Promise<void> | undefined;
  __WebCoreWasmUpdateGlobalProps: (data: Record<string, unknown>) => void;
  lynx: {
    setTimeout: WebCoreWasmNative['setTimeout'];
    setInterval: WebCoreWasmNative['setInterval'];
    clearTimeout: WebCoreWasmNative['clearTimeout'];
    clearInterval: WebCoreWasmNative['clearInterval'];
    requestAnimationFrame: WebCoreWasmNative['requestAnimationFrame'];
    cancelAnimationFrame: WebCoreWasmNative['cancelAnimationFrame'];
    SystemInfo: Readonly<Record<string, unknown>>;
    __initData: unknown;
    __globalProps: Record<string, unknown>;
    performance: {
      _generatePipelineOptions(): {
        pipelineID: string;
        needTimestamps: boolean;
      };
      _onPipelineStart: () => undefined;
      _markTiming: () => undefined;
      _bindPipelineIdWithTimingFlag: () => undefined;
      profileStart: () => undefined;
      profileEnd: () => undefined;
      profileMark: () => undefined;
      profileFlowId: () => number;
      isProfileRecording: () => boolean;
    };
    getCoreContext: () => Context['source'] & {
      dispatchEvent(event: ContextEvent): number;
      postMessage(data: unknown): void;
    };
    getJSContext: () => Context['source'] & {
      dispatchEvent(event: ContextEvent): number;
      postMessage(data: unknown): void;
      receive: (event: ContextEvent) => boolean;
    };
    getNative: () => Context['source'];
    getEngine: () => Context['source'];
    getCustomSectionSync(key: string): unknown;
    getDevtool: () => {
      replaceStyleSheetByIdWithBase64(
        _cssId: number,
        base64Bundle: string,
        entry?: string,
      ): void;
    };
    reportError: (error?: unknown, options?: {
      level?: string;
    }) => void;
    fetchBundle: (url: string) =>
      & Promise<{
        url: string;
        code: number;
        errorMsg: string;
      }>
      & {
        wait: (seconds: number) => {
          url: string;
          code: number;
          errorMsg: string;
        };
      };
    loadScript: (key: string, options: {
      bundleName?: string;
    }) => unknown;
    stopExposure(
      options?: {
        sendEvent?: boolean;
      } | null,
    ): void;
    resumeExposure(): void;
  };
}

/**
 * Makes the runtime of one card and assigns its names on the card's `scope`.
 */
export function createMainThreadRuntime(
  scope: Record<string, unknown>,
  {
    host,
    papi,
    startup,
  }: MainThreadParts,
): MainThreadRuntime {
  const {
    customSections,
    loadModuleSync,
    hasStyleSheet,
    adoptStyleSheet,
    replaceStyleSheet,
    reportScriptError,
    switchExposure,
    setSourceMapRelease,
    background,
    cancelAnimationFrame,
    requestAnimationFrame,
    clearInterval,
    clearTimeout,
    setInterval,
    setTimeout,
    fetchResource,
  } = host;

  function noop() {
    return undefined;
  }

  /** `_ReportError` and `lynx.reportError`: reports `error`, the value itself, to the page, and at the level `'warning'` to the console. */
  function _ReportError(error?: unknown, options?: { level?: string }): void {
    reportScriptError(options?.level === 'warning' ? 'warn' : 'error', error);
  }

  const [core, js, native, engine] = Array.from(
    { length: 4 },
    () => createContext(scope as unknown as EventGlobals, _ReportError),
  ) as [Context, Context, Context, Context];

  /** `lynx.getCoreContext()`: what the card dispatches here, its own listeners receive, as on web-core's `LynxLocalContext`. */
  const coreContext = {
    ...core.source,
    dispatchEvent({ type, data }: ContextEvent): number {
      if (!disposed) core.dispatch({ type, data, origin: 'CoreContext' });
      return 0;
    },
    postMessage(data: unknown): void {
      coreContext.dispatchEvent({ type: 'message', data });
    },
  };

  /** `lynx.getJSContext()`: this script's end of the events it and the background script send each other. */
  const jsContext = {
    ...js.source,
    dispatchEvent({ type, data }: ContextEvent): number {
      toBackground()?.dispatchContextEvent({ type, data });
      return 0;
    },
    postMessage(data: unknown): void {
      jsContext.dispatchEvent({ type: 'message', data });
    },
    /** Runs the listeners for an event the background script sent. */
    receive: js.dispatch,
  };

  const __Card__ = startup.cardUrl;

  function cardURL(bundleName: string): string {
    return bundleName === '__Card__' ? __Card__ : bundleName;
  }

  /**
   * The resource URL one named stylesheet of that container lives at, which is
   * the string `named_style_url` of the runtime's engine writes. `__Card__`
   * names this page's own container.
   */
  function styleSheetURL(key: string, bundleName: string): string {
    return sectionStyleSheetURL(key, cardURL(bundleName));
  }

  /**
   * The resource URL one named Lepus chunk or custom section of that container
   * lives at, which is the string `named_chunk_url` of the runtime's
   * engine writes.
   */
  function chunkURL(name: string, bundleName: string): string {
    return sectionURL(name, cardURL(bundleName));
  }

  // The card is disposed of: nothing is sent to the BTS any more, and no listener of the core context runs.
  let disposed = false;

  /** The card's background thread, `undefined` once the card is being let go of. */
  function toBackground(): BackgroundCalls | undefined {
    return disposed ? undefined : background();
  }

  /**
   * Lets go of this realm's card. The page then ends the BTS. The card's
   * `__DestroyLifetime` listeners run first and can still tell the BTS
   * something, as in web-core.
   */
  function __WebCoreWasmDispose(): void {
    native.dispatch({
      type: '__DestroyLifetime',
      data: undefined,
      origin: 'NATIVECONTEXT',
    });
    disposed = true;
  }

  // ReactLynx's main-thread patch path marks `mtsRenderStart`/`mtsRenderEnd`
  // on the pipeline its BTS opened through these, and binds one of its own to a
  // timing flag. Nothing observes a pipeline, so an id is all there is of one.
  let pipelines = 0;
  const runtimePerformance = {
    _generatePipelineOptions() {
      pipelines += 1;
      return { pipelineID: String(pipelines), needTimestamps: false };
    },
    _onPipelineStart: noop,
    _markTiming: noop,
    _bindPipelineIdWithTimingFlag: noop,
    profileStart: noop,
    profileEnd: noop,
    profileMark: noop,
    profileFlowId: function() {
      return 0;
    },
    isProfileRecording: function() {
      return false;
    },
  };

  const SystemInfo: Readonly<Record<string, unknown>> = Object.freeze({
    platform: 'web',
    lynxSdkVersion: '4.1.0',
    ...startup.screen,
  });

  /** One object for the host, `lynx` and the scope, as in web-core. */
  let { globalProps: __globalProps } = startup;

  /** What the card's `processData` makes of `data`, as in web-core, or `data` itself where the page has it processed in the background or the processor throws. */
  function runProcessor(data: unknown, processorName: string): unknown {
    const processData = scope['processData'] as Function | undefined;
    if (startup.enableJSDataProcessor || !processData) return data;
    try {
      return processData.call(scope, data, processorName);
    } catch (error) {
      _ReportError(error);
      return data;
    }
  }

  /** Gives the card one step of the page: the listener of its engine context, or else the function of its scope, as in web-core. */
  function tellCard(type: string, hook: string, data: unknown[]): void {
    try {
      if (!engine.dispatch({ type, data, origin: 'ENGINECONTEXT' })) {
        (scope[hook] as Function | undefined)?.call(scope, ...data);
      }
    } catch (error) {
      _ReportError(error);
    }
  }

  /**
   * Boots the card: its entry, its processor, the start of the BTS and the
   * render. It settles once the first screen is flushed.
   *
   * What the entry throws is reported and boot goes on past it, as a native MTS
   * renders a page whose script threw. A card without an entry is not booted.
   *
   * The init data is what the page gave and not `lynx.__initData`, which React's
   * entry clears.
   */
  async function __WebCoreWasmBoot(): Promise<void> {
    if (!__LoadLepusChunk('root')) {
      throw new Error(
        `the bundle at ${__Card__} has no main-thread entry (\`root\`)`,
      );
    }
    // The jobs the entry queued run before the card's processor.
    await Promise.resolve().then(() => {});
    const data = runProcessor(startup.initData, startup.initialProcessor);
    toBackground()?.start(data, SystemInfo);
    // In the same job as the start, so what the render sends reaches the BTS
    // before its script runs.
    tellCard('__RenderPage', 'renderPage', [data]);
    // The flush comes after the jobs the card's hooks queued.
    await Promise.resolve().then(() => papi.__FlushElementTree());
  }

  /**
   * The page's `updateData`: the card's processor and its `updatePage`, then the
   * processed data to the BTS. The answer settles once the BTS has taken it.
   */
  function __WebCoreWasmUpdateData(
    data: unknown,
    processorName: string,
  ): Promise<void> | undefined {
    // The compiled MTS entry owns processData/updatePage and its data model.
    const processed = runProcessor(data, processorName);
    tellCard('__UpdatePage', 'updatePage', [processed, { processorName }]);
    // React's BTS registerDataProcessors is a no-op: its hook must receive
    // the same processed data as MTS, even if the MTS update reported an error.
    return toBackground()?.updateData(processed, processorName);
  }

  /**
   * The page's `updateGlobalProps`: this realm's props are merged by top-level
   * key, as native's host merges them, and the BTS is then given the merged
   * props. web-core gives it what the page gave; lynx-core keeps nothing of it
   * and hands it to the card, so a card that merges ends with the same props.
   */
  function __WebCoreWasmUpdateGlobalProps(
    data: Record<string, unknown>,
  ): void {
    __globalProps = { ...__globalProps, ...data };
    lynx.__globalProps = __globalProps;
    scope['__globalProps'] = __globalProps;
    tellCard('__UpdateGlobalProps', 'updateGlobalProps', [__globalProps]);
    toBackground()?.updateGlobalProps(__globalProps);
  }

  function _AddEventListener() {
    return undefined;
  }

  function _SetSourceMapRelease(errInfo?: { release?: string }): void {
    setSourceMapRelease(errInfo?.release);
  }

  function __OnLifecycleEvent(data: unknown) {
    jsContext.dispatchEvent({ type: '__OnLifecycleEvent', data });
  }

  /**
   * `__LoadLepusChunk`: runs a chunk, at each call. It is the card's own unless
   * `options` name the container of another component.
   *
   * A chunk does not share the entry's lexical scope. What it has is this
   * card's `scope`, and a `var` at its top level is local to the call.
   *
   * The answer is web-core's: `false` for a chunk that is not there, and `true`
   * for one that is, even when it does not compile or throws, which is reported.
   */
  function __LoadLepusChunk(
    path: string,
    options?: { dynamicComponentEntry?: string; chunkType?: number } | null,
  ) {
    const entry = options?.dynamicComponentEntry || '__Card__';
    try {
      const body = loadModuleSync(chunkURL(path, entry), '');
      if (!body) return false;
      body();
    } catch (error) {
      _ReportError(error);
    }
    return true;
  }

  /**
   * The handle `__AdoptStyleSheet` takes: the URL the section was resolved to,
   * and nothing else. No realm state survives the call, so a handle is only
   * ever as good as the URL it names.
   */
  function __LoadStyleSheet(
    key: string,
    bundleName: string,
  ): { url: string } | null {
    const url = styleSheetURL(key, bundleName);
    // A section the container does not carry is `null`, so a card that adopts
    // only a non-null handle — `rLynxPrepareLazyBundleMTS` — adopts nothing, as
    // native's `undefined` makes it. The host answers from what its fetcher
    // holds, synchronously, and requests nothing.
    if (!hasStyleSheet(url)) return null;
    return { url };
  }

  function __AdoptStyleSheet(handle: { url: string }) {
    adoptStyleSheet(handle.url);
    return null;
  }

  /**
   * `lynx.fetchBundle(url)`: web-core's promise of a record, which a failure
   * does not reject, with native's `wait(seconds)` on it. A job here cannot wait
   * for the page, so `wait` answers what is known at the call: the record, or
   * else native's of a timeout. Nothing is cancelled by it.
   */
  function fetchBundle(url: string) {
    const record = (code: number, errorMsg = '') => ({ url, code, errorMsg });
    const fetched = fetchResource(url);
    let settled = fetched === true ? record(0) : undefined;
    const response = Promise.resolve(fetched).then(
      () => settled ??= record(0),
      (error: unknown) =>
        settled = record(-1, (error as Error)?.message ?? String(error)),
    );
    return Object.assign(response, {
      wait: (seconds: number) =>
        settled ?? record(
          -2,
          `ResponsePromise wait timeout after ${seconds} seconds for url: ${url}`,
        ),
    });
  }

  /**
   * `lynx.loadScript(key, {bundleName})`: what one named section of a container
   * exports, evaluated at each call as in web-core.
   *
   * Unlike the background thread's, this answers the value itself rather than an `{init}` object:
   * ReactLynx calls what it gets (`lynx.loadScript('main-thread', …)(entry)`),
   * and a container's `main-thread` section is the function expression it
   * calls.
   */
  function loadScript(key: string, options: { bundleName?: string }): unknown {
    const bundleName = options.bundleName ?? '__Card__';
    const body = loadModuleSync(chunkURL(key, bundleName), 'module, exports');
    if (!body) {
      throw new Error(
        `lynx.loadScript: section "${key}" not found in bundle ${bundleName}`,
      );
    }
    const module = { exports: {} as unknown };
    body(module, module.exports);
    return module.exports;
  }

  /** The value of each component that has been evaluated, by the URL the card gave, under which ReactLynx files it. */
  const components = new Map<string, unknown>();

  /**
   * Runs the main-thread root of the container at `url` once and answers its
   * value, or what the card's `processEvalResult` makes of it, as in web-core.
   */
  function evaluateComponent(url: string): unknown {
    if (components.has(url)) return components.get(url);
    const root = loadScript('root', { bundleName: url });
    const processEvalResult = scope['processEvalResult'];
    const value: unknown = typeof processEvalResult === 'function'
      ? Reflect.apply(processEvalResult, scope, [root, url]) ?? root
      : root;
    components.set(url, value);
    return value;
  }

  /**
   * web-core's `__QueryComponent`: answers `null`, and in a later job, once the
   * container is there, evaluates the component and calls `callback`, if one is
   * given, with its value. A component that cannot be loaded or evaluated is
   * reported and `callback` is not called.
   */
  function __QueryComponent(
    url: string,
    callback?: (
      result: { code: number; data: { url: string; evalResult: unknown } },
    ) => void,
  ): null {
    Promise.resolve(fetchResource(url)).then(() => {
      const evalResult = evaluateComponent(url);
      callback?.({ code: 0, data: { url, evalResult } });
    }).catch(_ReportError);
    return null;
  }

  const lynx = {
    setTimeout,
    setInterval,
    clearTimeout,
    clearInterval,
    requestAnimationFrame,
    cancelAnimationFrame,
    SystemInfo,
    __initData: startup.initData,
    __globalProps,
    performance: runtimePerformance,
    getCoreContext: function() {
      return coreContext;
    },
    getJSContext: function() {
      return jsContext;
    },
    getNative: function() {
      return native.source;
    },
    getEngine: function() {
      return engine.source;
    },
    /** The content of a custom section of the card's own bundle. */
    getCustomSectionSync(key: string): unknown {
      return customSections()?.[key]?.content;
    },
    /** What the CSS hot update of a card calls, as in web-core: the bundle has all the CSS of the entry, so `cssId` is not read. */
    getDevtool: function() {
      return {
        replaceStyleSheetByIdWithBase64(
          _cssId: number,
          base64Bundle: string,
          entry?: string,
        ): void {
          replaceStyleSheet(base64Bundle, entry);
        },
      };
    },
    reportError: _ReportError,
    fetchBundle,
    loadScript,
    /**
     * Stops the view's exposure detection, and unless `sendEvent` is false every
     * exposed element is sent one `disexposure`: web-core's
     * `param.sendEvent ?? true` (`background-apis/createNativeModules.ts:27-29`).
     */
    stopExposure(options?: { sendEvent?: boolean } | null) {
      switchExposure(false, Boolean(options?.sendEvent ?? true));
    },
    resumeExposure() {
      switchExposure(true, false);
    },
  };

  /**
   * The names a card has as globals of its realm from the start: every Element
   * PAPI member and the Lynx names, as in web-core and on native.
   *
   * `_I18nResourceTranslation` is assigned by `ts/engine-realm/i18n.ts`.
   * `console` is the realm's own.
   */
  for (const [name, member] of Object.entries(papi)) {
    if (isElementPAPIName(name)) scope[name] = member;
  }
  Object.assign(scope, {
    lynx,
    SystemInfo,
    __Card__,
    __globalProps,
    NativeModules: undefined,
    _AddEventListener,
    _ReportError,
    _SetSourceMapRelease,
    __OnLifecycleEvent,
    __LoadLepusChunk,
    __LoadStyleSheet,
    __AdoptStyleSheet,
    __QueryComponent,
    cancelAnimationFrame,
    requestAnimationFrame,
    clearInterval,
    clearTimeout,
    setInterval,
    setTimeout,
  });

  /** What the background script asks of this realm. */
  const __WebCoreWasmBackgroundRequests: BackgroundRequests = {
    ...createBackgroundQueries(host, papi),
    callLepusMethod(name, data) {
      const method = scope[name];
      if (typeof method === 'function') {
        return Reflect.apply(method, scope, [data]);
      }
      (scope['console'] as { error(message: string): void }).error(
        `Method ${name} not found on mainThreadGlobalThis`,
      );
      return undefined;
    },
    receiveContextEvent({ type, data }) {
      jsContext.receive({ type, data: data ?? {}, origin: 'JSContext' });
    },
    intersectionObserverCommand: createIntersectionObservers(host, papi),
    evaluateComponent(url) {
      evaluateComponent(url);
    },
  };

  return {
    __WebCoreWasmBackgroundRequests,
    __WebCoreWasmBoot,
    __WebCoreWasmDispose,
    __WebCoreWasmUpdateData,
    __WebCoreWasmUpdateGlobalProps,
    lynx,
  };
}
