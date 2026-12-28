// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The `web-core-wasm:runtime` module: the Lynx names of a card's main-thread
// script, and what the page calls of the realm.
//
// `NativeModules` is `undefined` here, as it is on native's main thread and in
// web-core. `lynx.module(name)`, which native's main thread has off by default
// and web-core's reads from the element's `mainThreadModules`, is not here: the
// page's own object is added to `lynx` by the host
// (`ts/engine-realm/realm.ts`).
//
// The background script runs in a Worker of web-core's, whose RPC is the
// page's. What this realm tells it are calls of the page's functions
// (`ts/shared/background-calls.ts`), behind the host member `background()`, and
// what it asks of this realm arrives as calls of the exports below.
//
// Card code has the names as globals of its realm, as in web-core
// (`mainThreadGlobals`): each is assigned once, before any card code runs. A
// bare name is looked up at each read, so `__globalProps`, assigned again at an
// update, and a function the card replaces reach code that has already run.
//
// A `frame`'s card runs this same module in a `ShadowRealm` child of the
// page realm, so what the host's startup members give the page, the child
// is handed through `__WebCoreWasmInitializeMTS` instead.
//
// This is not an Element PAPI implementation: every `__*` element member
// belongs to element-papi.ts, and background-thread-only bindings such as
// `lynxCoreInject` do not belong in this realm.
//
// `EventTarget` is imported rather than defined here, because other built-ins
// (`web-core-wasm:abort`, `web-core-wasm:cross-thread-context`) need the same
// class.

import {
  EventTarget,
  hasEventListener,
  installExceptionReporter,
} from 'web-core-wasm:event-target';
import { createCrossThreadContext } from 'web-core-wasm:cross-thread-context';
import {
  __WebCoreWasmQueryNodes,
  __WebCoreWasmSwitchExposure,
  type ExposureRecord,
} from 'web-core-wasm:element';
// The whole PAPI as one namespace: the export names are this module's only
// list of what `mainThreadGlobals` assigns.
import * as elementPAPI from 'web-core-wasm:element';
import 'web-core-wasm:timers';
import 'web-core-wasm:abort';
import {
  cancelAnimationFrame,
  clearAnimationFrames,
  requestAnimationFrame,
} from 'web-core-wasm:animation-frame';
import { createSystemInfo } from 'web-core-wasm:system-info';
import {
  initialProcessor as getInitialProcessor,
  globalProps,
  initData,
  loadModuleSync,
  nativeModuleEsmsBeforeEntry,
  hasStyleSheet,
  preloadStyleSheet,
  adoptStyleSheet,
  replaceStyleSheet,
  setSourceMapRelease,
  generatePipelineId,
  onPipelineStart,
  markPipelineTiming,
  bindPipelineTimingFlag,
  markLoadTiming,
  openNativePipeline,
  background,
  resolveUrl,
} from 'web-core-wasm-internal:host';
import { createPipelineHooks } from 'web-core-wasm:performance';
import {
  disposeIntersectionObservers,
  handleIntersectionCommand,
  installIntersectionSink,
} from 'web-core-wasm:intersection-observer';
import {
  reportError as _ReportError,
  console,
} from 'web-core-wasm:diagnostics';
import {
  sectionURL,
  styleSheetURL as sectionStyleSheetURL,
} from 'web-core-wasm:section-url';
import {
  type BundleHandle,
  createBundleFetches,
} from 'web-core-wasm:bundle-fetch';
import type {
  BackgroundCalls,
  ContextMessage,
  IntersectionObserverCommand,
  NodeQueryRequest,
} from '../shared/background-calls.ts';
import type { TimerGlobals } from 'web-core-wasm:timers';

const timers = globalThis as unknown as TimerGlobals;

// This realm reports a listener exception the way it reports any other script
// error: through `_ReportError`, over the host's `reportScriptError`.
// Installed as this module evaluates, before anything here can dispatch; the
// import is what makes that possible, because `web-core-wasm:diagnostics` has
// evaluated before this module starts.
installExceptionReporter(_ReportError);

function noop() {
  return undefined;
}

function createContextSink() {
  return {
    postMessage: noop,
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: function() {
      // Lynx's ContextProxy result for an event suppressed before delivery.
      return 3;
    },
  };
}

const coreContext = createContextSink();
const jsContext = createCrossThreadContext('CoreContext');
const nativeContext = createContextSink();
// A plain EventTarget: per-listener isolation is EventTarget's own, and the
// reporter installed above is this realm's. Promise jobs a listener schedules
// are left to the existing outer checkpoint.
const engineContext = new EventTarget();
// The realm's global object, where a card installs the methods
// `callLepusMethod` looks up by name.
const scope = globalThis as Record<string, unknown>;

/**
 * The card URL: the view's `ViewSources::card_url` — a container page's
 * container URL, its entry being `<container>/root.js` — or else the entry's
 * response URL, as the view's fetcher answered it. It names this page's own
 * container for chunks and stylesheets.
 */
export let __Card__: string;

/**
 * Names the card: the host calls this with the card URL, and boot waits for it
 * (`__WebCoreWasmEntryAnswered`) before it runs the entry, so `__Card__` is
 * there for the first line of the card. Nothing calls it for a chunk.
 */
export function __WebCoreWasmInitEntry(url: string): void {
  __Card__ = url;
  scope['__Card__'] = url;
  entryAnswered.resolve();
}

const entryAnswered = Promise.withResolvers<void>();

/** Settles once `__WebCoreWasmInitEntry` has named the card. */
export function __WebCoreWasmEntryAnswered(): Promise<void> {
  return entryAnswered.promise;
}

/** A function body of a container, as the host compiled it. */
type Body = (...values: unknown[]) => unknown;

/** Runs the card's entry. It throws what the entry throws, and a `SyntaxError` for one that does not compile; boot raises either again. */
export function __WebCoreWasmRunEntry(url: string): void {
  const body = loadModuleSync(url, '').value as Body;
  body();
}

function cardURL(bundleName: string): string {
  return bundleName === '__Card__' ? __Card__ : bundleName;
}

/**
 * The resource URL one named stylesheet of that container lives at, which is
 * the string `named_style_url` writes in
 * `src/bundle/section_url.rs`. `__Card__` names this page's own
 * container.
 */
function styleSheetURL(key: string, bundleName: string): string {
  return sectionStyleSheetURL(key, cardURL(bundleName));
}

/**
 * The resource URL one named Lepus chunk or custom section of that container
 * lives at, which is the string `named_chunk_url` writes in
 * `src/bundle/section_url.rs`.
 */
function chunkURL(name: string, bundleName: string): string {
  return sectionURL(name, cardURL(bundleName));
}

// `__DestroyLifetime` was dispatched: nothing is sent to the BTS any more.
let disposed = false;

/** The card's background thread, `undefined` once the card is being let go of. */
function toBackground(): BackgroundCalls | undefined {
  return disposed ? undefined : background();
}

// What this realm sends before its BTS starts is held by the channel to it and
// arrives in order.
jsContext.connect(({ type, data }) => {
  toBackground()?.dispatchContextEvent({ type, data });
});

// What this realm's intersection observers report for the BTS's
// `lynx.createIntersectionObserver`: lynx-core's `onIntersectionObserverEvent`
// arguments.
installIntersectionSink((observerId, callbackId, payload) => {
  toBackground()?.dispatchIntersectionObserverEvent(
    observerId,
    callbackId,
    payload,
  );
});

/** An event of the BTS's `lynx.getCoreContext()`, for the listeners of `lynx.getJSContext()`. */
export function __WebCoreWasmReceiveContextEvent(
  { type, data }: ContextMessage,
): void {
  jsContext.receive({ type, data, origin: 'JSContext' });
}

/**
 * The BTS's `lynx.getNativeApp().callLepusMethod(name, data)`: web-core's call
 * of the global function `name`, whose result, or the value of a promise it
 * returns, is the answer.
 */
export function __WebCoreWasmCallLepusMethod(
  name: string,
  data: unknown,
): unknown {
  const method = scope[name];
  if (typeof method === 'function') {
    return Reflect.apply(method, scope, [data]) as unknown;
  }
  console['error']!(`Method ${name} not found on mainThreadGlobalThis`);
  return undefined;
}

/**
 * Runs a node query of the BTS and answers its result, or a promise of it. A
 * query that fails is reported here and answered with status 1.
 */
export function __WebCoreWasmAnswerQuery(request: NodeQueryRequest): unknown {
  const failed = (error: unknown): unknown => {
    _ReportError(error);
    const status = { code: 1, data: String(error) };
    return request.operation === 'invoke'
      ? status
      : { status, data: request.token.first_only ? null : [] };
  };
  try {
    const result: unknown = __WebCoreWasmQueryNodes(request);
    return result instanceof Promise ? result.catch(failed) : result;
  } catch (error) {
    return failed(error);
  }
}

/** The BTS's `lynx.stopExposure` (`on` false) or `lynx.resumeExposure`, run as this realm's own. */
export function __WebCoreWasmBackgroundExposure(
  on: boolean,
  sendEvent: boolean,
): void {
  __WebCoreWasmSwitchExposure(on, sendEvent);
}

/** One command of the BTS's `IntersectionObserverModule`. */
export function __WebCoreWasmIntersectionCommand(
  command: IntersectionObserverCommand,
): void {
  handleIntersectionCommand(command);
}

/**
 * Called by boot once the MTS entry has run and `data` has been through the
 * card's processor: starts the BTS with it, as web-core posts its worker's
 * start message. Boot renders the page synchronously right after this call,
 * and what the render sends reaches the BTS before its script runs.
 */
export function __WebCoreWasmConnectBackground(data: unknown): void {
  toBackground()?.start(data, SystemInfo);
}

export function __WebCoreWasmPublishEvent(
  componentId: string | undefined,
  handlerName: string,
  event: unknown,
) {
  const bts = toBackground();
  if (componentId) bts?.publicComponentEvent(componentId, handlerName, event);
  else bts?.publishEvent(handlerName, event);
}

engineContext.addEventListener('__DestroyLifetime', () => {
  disposeIntersectionObservers();
  disposed = true;
  clearAnimationFrames();
});

/**
 * Lets go of this realm's card. The page then ends the BTS.
 *
 * Whoever disposes of a realm lets go of the cards its frames hold first
 * (`web-core-wasm:frame`'s `__WebCoreWasmCloseFrames`). Not from here: importing
 * `web-core-wasm:frame` into this module closes a cycle (`web-core-wasm:frame`
 * imports this one).
 */
export function __WebCoreWasmDispose(): void {
  engineContext.dispatchEvent({ type: '__DestroyLifetime' });
}

const globalEventEmitter = {
  addListener: noop,
  removeListener: noop,
  removeAllListeners: noop,
  emit: noop,
  trigger: noop,
  toggle: noop,
};

// ReactLynx's main-thread patch path marks `mtsRenderStart`/`mtsRenderEnd`
// on the pipeline its BTS opened through these. This realm has no
// `createObserver`: Lynx delivers entries to a main thread only in Air mode.
const runtimePerformance = {
  ...createPipelineHooks({
    generatePipelineId,
    onPipelineStart,
    markPipelineTiming,
    bindPipelineTimingFlag,
  }),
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

export let SystemInfo: Readonly<Record<string, unknown>> = Object.freeze({});

const { structuredClone } = globalThis as unknown as {
  structuredClone: <T>(value: T) => T;
};

/** The host's init data, which boot hands to `processData`; `{}` when it was given none, as in web-core. */
export const __WebCoreWasmInitData: unknown = initData() ?? {};
export let __globalProps = (globalProps() ?? {}) as Record<string, unknown>;
// Host state is separate from the copy the script may mutate.
let hostGlobalProps: Record<string, unknown> = {};
const hostInitialProcessor = getInitialProcessor() ?? '';
// The record of the `lynx:<name>` MTS ES modules the view flagged to be
// imported before an entry, which is empty in this runtime (`host.ts`). The
// page's boot never reads it; `web-core-wasm:frame` hands it to a frame's card, whose
// boot imports them before its `root`, and a frame's realm is handed it by
// `__WebCoreWasmInitializeMTS` as it is handed the table.
let hostNativeModuleEsmsBeforeEntry = nativeModuleEsmsBeforeEntry() ?? '';

let initialProcessor = hostInitialProcessor;
let jsDataProcessor = false;

/**
 * The record of the MTS ES modules the view flagged to be imported before an
 * entry, as this realm holds it, for `web-core-wasm:frame` to hand a frame's card,
 * which imports them before its `root` as the page's boot does before its
 * entry.
 */
export function __WebCoreWasmNativeModuleEsmsBeforeEntry(): string {
  return hostNativeModuleEsmsBeforeEntry;
}

export function __WebCoreWasmInitializeMTS(options: {
  initData?: unknown;
  globalProps?: Record<string, unknown>;
  systemInfo?: Record<string, unknown>;
  processorName?: string;
  enableJSDataProcessor?: boolean;
  /** The record of MTS ES modules imported before an entry, where the host gave none. */
  nativeModuleEsmsBeforeEntry?: string;
}) {
  lynx.__initData = 'initData' in options
    ? options.initData
    : __WebCoreWasmInitData;
  hostGlobalProps = structuredClone(
    'globalProps' in options ? options.globalProps ?? {} : __globalProps,
  );
  __globalProps = structuredClone(hostGlobalProps);
  lynx.__globalProps = __globalProps;
  SystemInfo = createSystemInfo(options.systemInfo);
  lynx.SystemInfo = SystemInfo;
  initialProcessor = options.processorName ?? hostInitialProcessor;
  jsDataProcessor = options.enableJSDataProcessor === true;
  if (options.nativeModuleEsmsBeforeEntry !== undefined) {
    hostNativeModuleEsmsBeforeEntry = options.nativeModuleEsmsBeforeEntry;
  }
  Object.assign(scope, { SystemInfo, __globalProps });
}

export function __WebCoreWasmProcessInitData(data: unknown) {
  return __WebCoreWasmProcessData(data, initialProcessor);
}

export function __WebCoreWasmProcessData(data: unknown, processorName = '') {
  if (jsDataProcessor) return data;
  let candidate;
  try {
    const processData = scope['processData'];
    candidate = typeof processData === 'function'
      ? Reflect.apply(processData, scope, [data, processorName])
      : data;
  } catch (error) {
    _ReportError(error);
  }
  // ProcessTemplateDataForFiber replaces data only for a table. Each native
  // context call reports an exception and returns to the assembler.
  return candidate !== null && typeof candidate === 'object'
      && !Array.isArray(candidate)
    ? candidate
    : data;
}

export function __WebCoreWasmRenderPage(data: unknown) {
  // The load's `mtsRenderStart`: the realm's next flush ends its load.
  markLoadTiming('mtsRenderStart');
  const options = {
    preLoadTemplate: false,
    ...processorOptions(initialProcessor),
  };
  try {
    if (hasEventListener(engineContext, '__RenderPage')) {
      engineContext.dispatchEvent({
        type: '__RenderPage',
        data: [data, options],
      });
    } else {
      const renderPage = scope['renderPage'];
      if (typeof renderPage === 'function') {
        Reflect.apply(renderPage, scope, [data, options]);
      }
    }
  } catch (error) {
    _ReportError(error);
  }
}

function processorOptions(name: string) {
  return jsDataProcessor ? { processorName: name } : {};
}

function updatePage(data: unknown, options: Record<string, unknown>) {
  try {
    if (hasEventListener(engineContext, '__UpdatePage')) {
      engineContext.dispatchEvent({
        type: '__UpdatePage',
        data: [data, options],
      });
    } else {
      const update = scope['updatePage'];
      if (update != null) {
        Reflect.apply(update as Function, scope, [data, options]);
      }
    }
  } catch (error) {
    _ReportError(error);
  }
}

/**
 * Opens the native-triggered pipeline a host update starts, which the
 * realm's next flush binds: an update or a global-props update whose data carries a `__lynx_timing_flag`, which the pipeline then
 * reports, as native's `TemplateData` flag does.
 */
function openHostPipeline(origin: string, data: unknown) {
  const flag = (data as { __lynx_timing_flag?: unknown } | null | undefined)
    ?.__lynx_timing_flag;
  const timingFlag = typeof flag === 'string' ? flag : '';
  if (timingFlag !== '') openNativePipeline(origin, timingFlag);
}

/**
 * The page's `updateData`: the card's processor and its `updatePage`, then the
 * processed data to the BTS. The answer settles once the BTS has taken it.
 */
export function __WebCoreWasmUpdateData(
  data: unknown,
  processorName: string,
  reset: boolean,
): Promise<void> | undefined {
  openHostPipeline('updateTriggeredByNative', data);
  // The compiled MTS entry owns processData/updatePage and its data model.
  const processed = __WebCoreWasmProcessData(data, processorName);
  updatePage(processed, {
    resetPageData: reset,
    reloadFromJS: false,
    reloadTemplate: false,
    nativeUpdateDataOrder: 0,
    ...processorOptions(processorName),
  });
  // React's BTS registerDataProcessors is a no-op: its hook must receive
  // the same processed data as MTS, even if the MTS update reported an error.
  return toBackground()?.updateData(processed, processorName);
}

/**
 * Sends the exposure records one delivery queued to the BTS: the `exposure`
 * list, then the `disexposure` list, web-core's order
 * (`ExposureServices.ts:256-271`), skipping a list that is empty.
 * `web-core-wasm:element` builds each record where the element state is and calls
 * this from the one promise job its first record scheduled.
 *
 * Each list is its global event's one argument, as web-core sends it
 * (`sendGlobalEvent(kind, [list])`), so a BTS `GlobalEventEmitter` listener
 * for `exposure` receives the array itself. Every entry gets the same
 * epoch `timestamp`, read once here with web-core's `Date.now()`, where a
 * dispatched event's is on the view's timeline.
 */
export function __WebCoreWasmSendExposureRecords(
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
 * Whether `lynx.stopExposure(options)` sends a `disexposure` for every exposed
 * element: web-core's `param.sendEvent ?? true`
 * (`background-apis/createNativeModules.ts:27-29`), behind lynx-core's shim,
 * which turns an omitted argument into `{sendEvent: true}`
 * (`lynx-core/src/app/app.ts:402-408`).
 *
 * Native differs for an object that names no `sendEvent`: its `stopExposure`
 * sends only for a missing argument or a true `sendEvent`
 * (`UIExposure.java:488-492`, `LynxUIExposure.m:549-553`), so `{}` sends
 * nothing there and everything here.
 */
function sendsDisexposure(options: unknown): boolean {
  return Boolean(
    (options as { sendEvent?: unknown } | null | undefined)?.sendEvent ?? true,
  );
}

/**
 * The page's `updateGlobalProps`: this realm's props are merged by top-level
 * key, as native's host merges them, and the BTS is then given the merged
 * props. web-core gives it what the page gave; lynx-core keeps nothing of it
 * and hands it to the card, so a card that merges ends with the same props.
 */
export function __WebCoreWasmUpdateGlobalProps(
  data: Record<string, unknown>,
): void {
  openHostPipeline('updateGlobalProps', data);
  hostGlobalProps = { ...hostGlobalProps, ...data };
  __globalProps = structuredClone(hostGlobalProps);
  lynx.__globalProps = __globalProps;
  scope['__globalProps'] = __globalProps;
  try {
    if (hasEventListener(engineContext, '__UpdateGlobalProps')) {
      engineContext.dispatchEvent({
        type: '__UpdateGlobalProps',
        data: [__globalProps],
      });
    } else {
      const update = scope['updateGlobalProps'];
      if (typeof update === 'function') {
        Reflect.apply(update, scope, [__globalProps]);
      }
    }
  } catch (error) {
    _ReportError(error);
  }
  toBackground()?.updateGlobalProps(hostGlobalProps);
}

export function _AddEventListener() {
  return undefined;
}

// `lynx.reportError` below is `_ReportError` too.
export { _ReportError, console };

export function _SetSourceMapRelease(errInfo?: { release?: string }): void {
  setSourceMapRelease(errInfo?.release);
}

export function __OnLifecycleEvent(data: unknown) {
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
 * realm's `globalThis`, and a `var` at its top level is local to the call.
 *
 * The answer is native's: `false` for a chunk this page does not carry and for
 * a different component entry, and `true` for a chunk that was found — even
 * when running it threw, which is reported and nothing more. A chunk that
 * does not *compile* was found too: the host answers a `SyntaxError`, where a
 * chunk it could not load at all is an ordinary `Error`.
 */
export function __LoadLepusChunk(
  path: string,
  options: { dynamicComponentEntry?: string; chunkType?: number } = {},
) {
  if (
    typeof path !== 'string' || options === null
    || typeof options !== 'object'
  ) {
    throw new TypeError(
      '__LoadLepusChunk requires a string path and, if it has options, an object',
    );
  }
  const entry = options.dynamicComponentEntry;
  if (typeof entry === 'string' && cardURL(entry) !== __Card__) return false;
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

export const NativeModules = undefined;

/**
 * The handle `__AdoptStyleSheet` takes: the URL the section was resolved to,
 * and nothing else. No realm state survives the call, so a handle is only
 * ever as good as the URL it names.
 */
export function __LoadStyleSheet(
  key: string,
  bundleName: string,
): { url: string } | null {
  if (
    arguments.length < 2 || typeof key !== 'string'
    || typeof bundleName !== 'string'
  ) {
    throw new TypeError(
      '__LoadStyleSheet requires a section key and bundle name',
    );
  }
  const url = styleSheetURL(key, bundleName);
  // A section the container does not carry is `null`, so a card that adopts
  // only a non-null handle — `rLynxPrepareLazyBundleMTS` — adopts nothing, as
  // native's `undefined` makes it. The host answers from what its fetcher
  // holds, synchronously, and requests nothing.
  if (!hasStyleSheet(url)) return null;
  preloadStyleSheet(url);
  return { url };
}

export function __AdoptStyleSheet(handle: { url: string }) {
  const url = (handle as { url?: unknown } | null | undefined)?.url;
  if (typeof url !== 'string') {
    throw new TypeError('__AdoptStyleSheet requires a stylesheet handle');
  }
  adoptStyleSheet(url);
  return null;
}

/**
 * This realm's `lynx.fetchBundle`.
 *
 * `later` is **inline**: on the main thread native runs a callback registered
 * on a handle whose value is already there then and there
 * (`LynxActor::Act`), which is what ReactLynx's `rLynxPrepareLazyBundleMTS`
 * depends on — its `loadScript('main-thread')` and `__LoadStyleSheet('CSS')`
 * have to run before the `callLepusMethod` reply reaches BTS.
 */
const bundleFetches = createBundleFetches({
  report: error => {
    _ReportError(error);
  },
  later: run => {
    run();
  },
});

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
  if (
    typeof key !== 'string' || options === null || typeof options !== 'object'
  ) {
    throw new TypeError(
      'loadScript requires a section key and an options object',
    );
  }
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
export function __WebCoreWasmEvaluateComponent(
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
export function __QueryComponent(
  url: string,
  callback?: (
    result: { code: number; data: { url: string; evalResult: unknown } },
  ) => void,
): null {
  const bundle = bundleFetches.fetchBundle(url);
  void Promise.resolve().then(() => {
    bundle.then(({ code, error_msg }) => {
      if (code !== 0) throw new Error(error_msg);
      const evalResult = __WebCoreWasmEvaluateComponent(resolveUrl(url), url);
      callback?.({ code: 0, data: { url, evalResult } });
    });
  });
  return null;
}

export const lynx = {
  setTimeout: timers.setTimeout,
  setInterval: timers.setInterval,
  clearTimeout: timers.clearTimeout,
  clearInterval: timers.clearInterval,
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
    return nativeContext;
  },
  getEngine: function() {
    return engineContext;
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
  getJSModule: function(name: unknown) {
    return name === 'GlobalEventEmitter' ? globalEventEmitter : undefined;
  },
  registerDataProcessors: noop,
  reportError: _ReportError,
  // `options` is accepted and ignored, as native ignores it.
  fetchBundle(url: string, _options?: unknown): BundleHandle {
    return bundleFetches.fetchBundle(url, _options);
  },
  loadScript,
  triggerGlobalEventFromLepus: noop,
  /**
   * Stops exposure detection for the elements this realm registered, as
   * native does for one card: their detection stops, and with `sendEvent`
   * (the default; see [`sendsDisexposure`]) every exposed one is sent one
   * `disexposure`. Another realm's elements — a frame's card's for the page,
   * the page's for a card — are that realm's to stop. What the stop sends is
   * delivered by the host's next intersection delivery entry.
   */
  stopExposure(options?: { sendEvent?: boolean }) {
    __WebCoreWasmSwitchExposure(false, sendsDisexposure(options));
  },
  /**
   * Resumes exposure detection for the elements this realm registered,
   * those it registered while stopped included.
   */
  resumeExposure() {
    __WebCoreWasmSwitchExposure(true, false);
  },
  /**
   * Accepted and ignored: exposure is detected by the intersection update
   * each rendering step runs, not by a polling timer whose rate could be set.
   */
  setObserverFrameRate(_options?: unknown) {
    return undefined;
  },
};

/**
 * Whether an export of `web-core-wasm:element` is an Element PAPI member: every
 * `__` name except this runtime's own `__WebCoreWasm` entry points.
 */
function isElementPAPIName(name: string): boolean {
  return name.startsWith('__') && !name.startsWith('__WebCoreWasm');
}

/**
 * The names a card has as globals of its realm from the start: every Element
 * PAPI member and the Lynx names. web-core assigns its own onto its main-thread
 * realm's global (`LynxViewInstance.ts`, with `Object.assign`, so each is a
 * writable, enumerable, configurable data property), and native registers them
 * as globals of its Lepus context.
 *
 * `SystemInfo` and `__globalProps` are assigned by `__WebCoreWasmInitializeMTS`
 * and `__Card__` by `__WebCoreWasmInitEntry`, both before the entry runs, and
 * `_I18nResourceTranslation` by the host (`ts/engine-realm/i18n.ts`). `console`
 * is the realm's own.
 */
export function mainThreadGlobals(): Record<string, unknown> {
  const globals: Record<string, unknown> = {};
  for (const name of Object.keys(elementPAPI)) {
    if (isElementPAPIName(name)) {
      globals[name] = (elementPAPI as Record<string, unknown>)[name];
    }
  }
  return Object.assign(globals, {
    lynx,
    NativeModules,
    _AddEventListener,
    _ReportError,
    _SetSourceMapRelease,
    __OnLifecycleEvent,
    __LoadLepusChunk,
    __LoadStyleSheet,
    __AdoptStyleSheet,
    __QueryComponent,
  });
}

Object.assign(globalThis, mainThreadGlobals());
