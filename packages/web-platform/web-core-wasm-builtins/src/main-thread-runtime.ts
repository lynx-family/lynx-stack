// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The Lynx names of a card's main-thread script, and what the page calls of the
// realm.
//
// `NativeModules` is `undefined` here, as it is on native's main thread and in
// web-core. `lynx.module(name)`, which native's main thread has off by default
// and which reads the element's `mainThreadModules`, is not here: the runtime that
// uses this package adds it to `lynx`.
//
// What this realm tells the background script are calls of the host's functions
// (`background-calls.ts`), behind the host member `background()`.
//
// Card code has the names as globals of its realm, as in web-core: each is
// assigned once, before any card code runs. A bare name is looked up at each
// read, so `__globalProps`, assigned again at an update, and a function the
// card replaces reach code that has already run.
//
// This is not an Element PAPI implementation: every `__*` element member
// belongs to element-papi.ts, and background-thread-only bindings such as
// `lynxCoreInject` do not belong in this realm.

import type { BackgroundCalls } from './background-calls.js';
import type { Diagnostics } from './diagnostics.js';
import type { ElementPapi, ExposureRecord } from './element-papi.js';
import {
  type ContextEvent,
  createContext,
  type EventGlobals,
} from './event-target.js';
import type { WebCoreWasmNative } from './native.js';
import {
  sectionURL,
  styleSheetURL as sectionStyleSheetURL,
} from './section-url.js';
import { createSystemInfo } from './system-info.js';

type Context = ReturnType<typeof createContext>;

/** A function body of a container, as the host compiled it. */
type Body = (...values: unknown[]) => unknown;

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
}

/** What the runtime of a card is made over: the card's host, the built-ins made before it, and what the page gave. */
export interface MainThreadParts {
  host: WebCoreWasmNative;
  papi: ElementPapi;
  diagnostics: Diagnostics;
  startup: Startup;
}

export type MainThreadRuntime = ReturnType<typeof createMainThreadRuntime>;

/**
 * Makes the runtime of one card and assigns its names on the card's `scope`.
 */
export function createMainThreadRuntime(
  scope: Record<string, unknown>,
  {
    host,
    papi,
    diagnostics,
    startup,
  }: MainThreadParts,
) {
  const { reportError: _ReportError } = diagnostics;
  const {
    customSections,
    loadModuleSync,
    hasStyleSheet,
    adoptStyleSheet,
    replaceStyleSheet,
    switchExposure,
    setSourceMapRelease,
    markLoadTiming,
    background,
    cancelAnimationFrame,
    requestAnimationFrame,
    clearInterval,
    clearTimeout,
    setInterval,
    setTimeout,
    resolveUrl,
    fetchResource,
  } = host;

  function noop() {
    return undefined;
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

  /**
   * The card URL: the view's `ViewSources::card_url` — a container page's
   * container URL, its entry being `<container>/root.js` — or else the entry's
   * response URL, as the view's fetcher answered it. It names this page's own
   * container for chunks and stylesheets.
   */
  let __Card__: string;

  /**
   * Names the card: the host calls this with the card URL, and boot waits for it
   * (`__WebCoreWasmEntryAnswered`) before it runs the entry, so `__Card__` is
   * there for the first line of the card. Nothing calls it for a chunk.
   */
  function __WebCoreWasmInitEntry(url: string): void {
    __Card__ = url;
    scope['__Card__'] = url;
    entryAnswered.resolve();
  }

  const entryAnswered = Promise.withResolvers<void>();

  /** Settles once `__WebCoreWasmInitEntry` has named the card. */
  function __WebCoreWasmEntryAnswered(): Promise<void> {
    return entryAnswered.promise;
  }

  /** Runs the card's entry. It throws what the entry throws, and a `SyntaxError` for one that does not compile; boot raises either again. */
  function __WebCoreWasmRunEntry(url: string): void {
    const body = loadModuleSync(url, '').value as Body;
    body();
  }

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
   * Called by boot once the MTS entry has run and `data` has been through the
   * card's processor: starts the BTS with it, as web-core posts its worker's
   * start message. Boot renders the page synchronously right after this call,
   * and what the render sends reaches the BTS before its script runs.
   */
  function __WebCoreWasmConnectBackground(data: unknown): void {
    toBackground()?.start(data, SystemInfo);
  }

  function __WebCoreWasmPublishEvent(
    componentId: string | undefined,
    handlerName: string,
    event: unknown,
  ) {
    const bts = toBackground();
    if (componentId) bts?.publicComponentEvent(componentId, handlerName, event);
    else bts?.publishEvent(handlerName, event);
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

  let SystemInfo: Readonly<Record<string, unknown>> = Object.freeze({});

  const { structuredClone } = scope as unknown as {
    structuredClone: <T>(value: T) => T;
  };

  // The host's props, separate from the copy the script may mutate.
  let hostGlobalProps = startup.globalProps;
  let __globalProps: Record<string, unknown> = {};
  let jsDataProcessor = false;

  function __WebCoreWasmInitializeMTS(options: {
    systemInfo: Record<string, unknown>;
    enableJSDataProcessor: boolean;
  }) {
    lynx.__initData = startup.initData;
    __globalProps = structuredClone(hostGlobalProps);
    lynx.__globalProps = __globalProps;
    SystemInfo = createSystemInfo(options.systemInfo);
    lynx.SystemInfo = SystemInfo;
    jsDataProcessor = options.enableJSDataProcessor;
    Object.assign(scope, { SystemInfo, __globalProps });
  }

  function __WebCoreWasmProcessInitData(data: unknown) {
    return __WebCoreWasmProcessData(data, startup.initialProcessor);
  }

  /** What the card's `processData` makes of `data`, as in web-core, or `data` itself where the page has it processed in the background or the processor throws. */
  function __WebCoreWasmProcessData(
    data: unknown,
    processorName: string,
  ): unknown {
    const processData = scope['processData'] as Function | undefined;
    if (jsDataProcessor || !processData) return data;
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

  function __WebCoreWasmRenderPage(data: unknown) {
    // The load's `mtsRenderStart`: the realm's next flush ends its load.
    markLoadTiming('mtsRenderStart');
    tellCard('__RenderPage', 'renderPage', [data]);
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
    const processed = __WebCoreWasmProcessData(data, processorName);
    tellCard('__UpdatePage', 'updatePage', [processed, { processorName }]);
    // React's BTS registerDataProcessors is a no-op: its hook must receive
    // the same processed data as MTS, even if the MTS update reported an error.
    return toBackground()?.updateData(processed, processorName);
  }

  /**
   * Sends the exposure records one delivery queued to the BTS: the `exposure`
   * list, then the `disexposure` list, web-core's order
   * (`ExposureServices.ts:256-271`), skipping a list that is empty.
   * `element-papi.ts` builds each record where the element state is and calls
   * this from the one promise job its first record scheduled.
   *
   * Each list is its global event's one argument, as web-core sends it
   * (`sendGlobalEvent(kind, [list])`), so a BTS `GlobalEventEmitter` listener
   * for `exposure` receives the array itself. Every entry gets the same
   * epoch `timestamp`, read once here with web-core's `Date.now()`, where a
   * dispatched event's is on the view's timeline.
   */
  function __WebCoreWasmSendExposureRecords(
    exposure: ExposureRecord[],
    disexposure: ExposureRecord[],
  ) {
    const timestamp = Date.now();
    const bts = toBackground();
    for (
      const [name, list] of [['exposure', exposure], [
        'disexposure',
        disexposure,
      ]] as const
    ) {
      if (list.length === 0) continue;
      bts?.sendGlobalEvent(name, [
        list.map((record) => ({ ...record, timestamp })),
      ]);
    }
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
    hostGlobalProps = { ...hostGlobalProps, ...data };
    __globalProps = structuredClone(hostGlobalProps);
    lynx.__globalProps = __globalProps;
    scope['__globalProps'] = __globalProps;
    tellCard('__UpdateGlobalProps', 'updateGlobalProps', [__globalProps]);
    toBackground()?.updateGlobalProps(hostGlobalProps);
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
   * `__LoadLepusChunk`: load this page's chunk of that name and run it.
   *
   * The chunk is a script resource of its own, at the URL `chunkURL` builds and
   * `ContainerSources` registered it under, and it is loaded through the same
   * synchronous host loader a `require` uses — so the job this call runs in
   * parks until the host answers, and no other job of this realm runs meanwhile.
   * **It runs on every call**, as native's `TemplateEntry` does.
   *
   * Without `options` the chunk is the card's own, as in web-core, whose lowering
   * of a Lynx XML `<page>` writes that call.
   *
   * A chunk does not share the entry's lexical scope. What it has is this
   * card's `scope`, and a `var` at its top level is local to the call.
   *
   * The answer is native's: `false` for a chunk this page does not carry and for
   * a different component entry, and `true` for a chunk that was found — even
   * when running it threw, which is reported and nothing more. A chunk that
   * does not *compile* was found too: the host answers a `SyntaxError`, where a
   * chunk it could not load at all is an ordinary `Error`.
   */
  function __LoadLepusChunk(
    path: string,
    options?: { dynamicComponentEntry?: string; chunkType?: number } | null,
  ) {
    const entry = options?.dynamicComponentEntry;
    if (entry && cardURL(entry) !== __Card__) return false;
    let body: Body;
    try {
      body = loadModuleSync(chunkURL(path, '__Card__'), '').value as Body;
    } catch (error) {
      if (!(error instanceof SyntaxError)) return false;
      _ReportError(error);
      return true;
    }
    try {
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
   * `lynx.loadScript(key, {bundleName})`: one named custom section of a
   * container this realm has, evaluated once per realm.
   *
   * The load is the synchronous one `__LoadLepusChunk` is written over, of the
   * URL the section name builds under the container's. A function body is
   * compiled with `module` and `exports` as its parameters and answers
   * `module.exports`: a `main-thread` body assigns its expression's value there,
   * and a `*__main-thread` body is a `CommonJS` file. JSON answers the value
   * parsed.
   *
   * Unlike the background thread's, this answers the value itself rather than an `{init}` object:
   * ReactLynx calls what it gets (`lynx.loadScript('main-thread', …)(entry)`),
   * and a container's `main-thread` section is the function expression it
   * calls.
   */
  const loadScript = function loadScript(
    key: string,
    options: { bundleName?: string },
  ): unknown {
    return loadSection(chunkURL(key, options.bundleName ?? '__Card__'));
  };

  /** What each section URL answered, which its one evaluation made. */
  const sections = new Map<string, unknown>();

  function loadSection(url: string): unknown {
    if (sections.has(url)) return sections.get(url);
    const { kind, value } = loadModuleSync(url, 'module, exports');
    let answer = value;
    if (kind === 'commonjs') {
      const module = { exports: {} as unknown };
      const body = value as Body;
      body(module, module.exports);
      answer = module.exports;
    }
    sections.set(url, answer);
    return answer;
  }

  /** The value of each component that has been evaluated, by name. */
  const components = new Map<string, unknown>();

  /**
   * Runs the main-thread root of the container at `url` once and answers its
   * value, or what the card's `processEvalResult` makes of it, as web-core does
   * for either thread. `name` is the URL as the script wrote it, under which
   * ReactLynx files the component.
   */
  function __WebCoreWasmEvaluateComponent(
    url: string,
    name: string,
  ): unknown {
    if (components.has(name)) return components.get(name);
    const root = loadSection(sectionURL('root', url));
    const processEvalResult = scope['processEvalResult'];
    const value: unknown = typeof processEvalResult === 'function'
      ? Reflect.apply(processEvalResult, scope, [root, name]) ?? root
      : root;
    components.set(name, value);
    return value;
  }

  /**
   * web-core's `__QueryComponent`: answers `null`, and calls `callback` in a later
   * job with the component's value once its container is there. A component that
   * cannot be loaded or evaluated is reported and `callback` is not called.
   */
  function __QueryComponent(
    url: string,
    callback?: (
      result: { code: number; data: { url: string; evalResult: unknown } },
    ) => void,
  ): null {
    Promise.resolve(fetchResource(url)).then(() => {
      const evalResult = __WebCoreWasmEvaluateComponent(resolveUrl(url), url);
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
    __initData: {} as unknown,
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
   * `SystemInfo` and `__globalProps` are assigned by `__WebCoreWasmInitializeMTS`
   * and `__Card__` by `__WebCoreWasmInitEntry`, both before the entry runs, and
   * `_I18nResourceTranslation` by the runtime that uses this package. `console`
   * is the realm's own.
   */
  for (const [name, member] of Object.entries(papi)) {
    if (isElementPAPIName(name)) scope[name] = member;
  }
  Object.assign(scope, {
    lynx,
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

  return {
    _ReportError,
    __WebCoreWasmConnectBackground,
    __WebCoreWasmDispose,
    __WebCoreWasmEntryAnswered,
    __WebCoreWasmEvaluateComponent,
    __WebCoreWasmInitEntry,
    __WebCoreWasmInitializeMTS,
    __WebCoreWasmProcessInitData,
    __WebCoreWasmPublishEvent,
    __WebCoreWasmRenderPage,
    __WebCoreWasmRunEntry,
    __WebCoreWasmSendExposureRecords,
    __WebCoreWasmUpdateData,
    __WebCoreWasmUpdateGlobalProps,
    lynx,
  };
}
