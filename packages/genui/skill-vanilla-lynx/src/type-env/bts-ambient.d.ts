// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

// Temporary standalone background-thread ambient declarations for type-driven
// `.lynxml` validation. Replace with upstream pure thread entrypoints once
// `@lynx-js/types` splits `declare global` out of `common/global.d.ts` and
// removes implicit DOM dependencies.

export interface LynxConsole {
  log(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
  debug(...args: unknown[]): void;
  trace?(...args: unknown[]): void;
  assert?(condition?: boolean, ...data: unknown[]): void;
}

export interface LynxTimingListener {
  onSetup?(info: Record<string, unknown>): void;
  onUpdate?(info: Record<string, unknown>): void;
  [key: string]: unknown;
}

export interface LynxPerformance {
  _generatePipelineOptions?(): Record<string, unknown>;
  _onPipelineStart?(
    pipelineId: string,
    pipelineOrigin?: string | Record<string, unknown>,
  ): void;
  _markTiming?(pipelineId: string, timingKey: string): void;
  _bindPipelineIdWithTimingFlag?(pipelineId: string, timingFlag: string): void;
  addTimingListener?(
    listener: LynxTimingListener | ((...args: unknown[]) => void),
  ): void;
  removeTimingListener?(
    listener: LynxTimingListener | ((...args: unknown[]) => void),
  ): void;
  removeAllTimingListener?(): void;
  profileStart?(traceName: string, option?: Record<string, unknown>): void;
  profileEnd?(): void;
  profileMark?(traceName: string, option?: Record<string, unknown>): void;
  profileFlowId?(): number;
  isProfileRecording?(): boolean;
  createObserver?(callback: (entry: Record<string, unknown>) => void): {
    observe(entryTypes: string[]): void;
    disconnect(): void;
  };
}

export interface LynxSystemInfo {
  platform?: string;
  osVersion?: string;
  lynxSdkVersion?: string;
  pixelRatio?: number;
  pixelWidth?: number;
  pixelHeight?: number;
  engineVersion?: string;
  [key: string]: unknown;
}

export interface LynxTextInfo {
  fontSize: string;
  fontFamily?: string;
  maxWidth?: string;
  maxLine?: number;
}

export interface LynxTextMetrics {
  width: number;
  content?: string[];
}

export interface LynxReadableStreamReadResult<T = ArrayBuffer> {
  done: boolean;
  value: T | undefined;
}

export interface LynxReadableStreamDefaultReader<T = ArrayBuffer> {
  read(): Promise<LynxReadableStreamReadResult<T>>;
  cancel(reason?: unknown): Promise<unknown>;
}

export interface LynxReadableStream<T = ArrayBuffer> {
  readonly locked: boolean;
  cancel(reason?: unknown): Promise<unknown>;
  getReader(): LynxReadableStreamDefaultReader<T> | null;
}

export interface LynxEventSource {
  onerror: ((ev: unknown) => unknown) | null;
  onmessage: ((ev: Record<string, unknown>) => unknown) | null;
  close(): void;
  addEventListener(
    type: string,
    listener: (event: Record<string, unknown>) => void,
  ): void;
  removeEventListener(
    type: string,
    listener: (event: Record<string, unknown>) => void,
  ): void;
}

export interface LynxEventSourceConstructor {
  new(url: string, options?: Record<string, unknown>): LynxEventSource;
}

export interface LynxFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly statusText: string;
  readonly url: string;
  readonly headers: Record<string, unknown>;
  readonly body: LynxReadableStream | null;
  readonly bodyUsed: boolean;
  clone(): LynxFetchResponse;
  text(): Promise<string>;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface LynxBundleInfo {
  url: string;
  code: number;
  error_msg: string;
  data?: unknown;
  [key: string]: unknown;
}

export interface LynxBundleResponseHandler {
  wait(timeout: number): LynxBundleInfo;
  then(callback: (info: LynxBundleInfo) => void): void;
}

export interface LynxBaseNodesRef {
  animate(
    animations: Record<string, unknown> | Record<string, unknown>[],
  ): LynxSelectorQuery;
  playAnimation(ids: string | string[]): LynxSelectorQuery;
  pauseAnimation(ids: string | string[]): LynxSelectorQuery;
  cancelAnimation(ids: string | string[]): LynxSelectorQuery;
  setNativeProps(nativeProps: Record<string, unknown>): LynxSelectorQuery;
  fields(
    fields: Record<string, unknown>,
    callback?: (res: unknown, status?: { data: string; code: number }) => void,
  ): LynxSelectorQuery;
  boundingClientRect(
    callback?: (rect: Record<string, unknown>) => void,
  ): LynxSelectorQuery;
  exec(): void;
}

export interface LynxNodesRef extends LynxBaseNodesRef {
  invoke(options: {
    method: string;
    params?: Record<string, unknown>;
    success?: (res: unknown) => void;
    fail?: (res: unknown) => void;
  }): LynxSelectorQuery;
  path(
    callback: (
      data: Record<string, unknown> | null,
      status?: { data: string; code: number },
    ) => void,
  ): LynxSelectorQuery;
}

export interface LynxMultiNodesRef extends LynxBaseNodesRef {
  path(
    callback: (
      data: Record<string, unknown>[],
      status?: { data: string; code: number },
    ) => void,
  ): LynxSelectorQuery;
}

export interface LynxSelectorQuery {
  select(selector: string): LynxNodesRef;
  selectAll(selector: string): LynxMultiNodesRef;
  selectRoot(): LynxNodesRef;
  exec(): void;
}

export interface LynxContextProxy {
  postMessage(message: unknown): void;
  dispatchEvent(event: Record<string, unknown>): number;
  addEventListener(
    type: string,
    listener: (event: Record<string, unknown>) => void,
    options?: boolean | Record<string, unknown>,
  ): void;
  removeEventListener(
    type: string,
    listener: (event: Record<string, unknown>) => void,
    options?: boolean | Record<string, unknown>,
  ): void;
  onTriggerEvent?: (event: Record<string, unknown>) => void;
}

export interface LynxJSModule {
  addListener?(eventName: string, listener: (...args: unknown[]) => void): void;
  removeListener?(
    eventName: string,
    listener: (...args: unknown[]) => void,
  ): void;
  removeAllListeners?(eventName?: string): void;
  [key: string]: unknown;
}

export interface LynxNapiLoader {
  load(moduleName: string): unknown;
}

export type INativeModules = Record<
  string,
  Record<string, (...args: unknown[]) => unknown>
>;

export type LynxFetchFn = (
  input: string | Record<string, unknown>,
  init?: Record<string, unknown>,
) => Promise<LynxFetchResponse>;

export type LynxTimerFn = (
  callback: (...args: unknown[]) => unknown,
  delay?: number,
  ...args: unknown[]
) => number;

export type LynxClearTimerFn = (timeoutId?: number) => void;
export type LynxRAFFn = (callback: (timestamp: number) => void) => number;
export type LynxCancelRAFFn = (requestId: number) => void;

export interface BackgroundLynx {
  readonly performance: LynxPerformance;
  readonly targetSdkVersion?: string;
  readonly __globalProps?: Record<string, unknown>;
  readonly __presetData?: Record<string, unknown>;
  readonly fetch: LynxFetchFn;
  readonly EventSource: LynxEventSourceConstructor;
  readonly ReadableStream: {
    new(): LynxReadableStream;
  };
  getTextInfo(text: string, info: LynxTextInfo): LynxTextMetrics;
  reportError(
    error: unknown,
    options?: { level?: 'error' | 'warning' },
  ): void;
  getDevtool(): LynxContextProxy;
  getCoreContext(): LynxContextProxy;
  getJSContext(): LynxContextProxy;
  getUIContext(): LynxContextProxy;
  getNative(): LynxContextProxy;
  getEngine(): LynxContextProxy;
  createSelectorQuery(): LynxSelectorQuery;
  createIntersectionObserver(
    component: unknown,
    options?: Record<string, unknown>,
  ): Record<string, unknown>;
  getElementById(id: string): Record<string, unknown> | null;
  getJSModule<Module = LynxJSModule>(moduleName: string): Module;
  getNapiLoader(): LynxNapiLoader;
  queueMicrotask(callback: () => void): void;
  fetchBundle(
    url: string,
    options?: Record<string, unknown>,
  ): LynxBundleResponseHandler;
  loadScript<T = unknown>(
    sectionName: string,
    options?: { bundleName?: string; useModuleWrapper?: boolean },
  ): T;
  stopExposure(options?: { sendEvent?: boolean }): void;
  resumeExposure(): void;
  setSessionStorageItem(key: string, value: unknown): void;
  getSessionStorageItem(key: string, callback: (value: unknown) => void): void;
  subscribeSessionStorage(
    key: string,
    callback: (value: unknown) => void,
  ): number;
  unsubscribeSessionStorage(key: string, listenerId: number): void;
  setSharedData<T = unknown>(dataKey: string, dataVal: T): void;
  getSharedData<T = unknown>(dataKey: string): T;
  registerSharedDataObserver<T = unknown>(callback: (data: T) => void): void;
  removeSharedDataObserver<T = unknown>(callback: (data: T) => void): void;
  requireModule<T = unknown>(
    path: string,
    entryName?: string,
    options?: { timeout: number },
  ): T;
  requireModuleAsync<T = unknown>(
    path: string,
    callback: (error: Error | null, exports?: T) => void,
  ): void;
  registerModule(name: string, module: object): void;
  requestResourcePrefetch(
    data: Record<string, unknown>,
    callback: (res: Record<string, unknown>) => void,
    config?: Record<string, unknown>,
  ): void;
  cancelResourcePrefetch(
    data: Record<string, unknown>,
    callback: (res: Record<string, unknown>) => void,
  ): void;
  reload(value: object, callback?: () => void): void;
  pause(): void;
  resume(): void;
  addFont(fontFace: Record<string, string>, callback?: () => void): void;
  setObserverFrameRate(options?: {
    forPageRect?: number;
    forExposureCheck?: number;
  }): void;
  addGlobalEventListener?(
    eventName: string,
    listener: (...args: unknown[]) => void,
  ): void;
  removeGlobalEventListener?(
    eventName: string,
    listener: (...args: unknown[]) => void,
  ): void;
  requestAnimationFrame?(cb: (timestamp: number) => void): number;
  cancelAnimationFrame?(id: number): void;
  onError?: (error: Error) => void;
}

export interface BTSApp {
  readonly lynx: BackgroundLynx;
  readonly __globalProps?: Record<string, unknown>;
  [key: string]: unknown;
}

// Note: `lynx`, `fetch`, `NativeModules`, and timers are injected as BTS factory
// wrapper parameters rather than `globalThis` properties. Only true realm globals
// live here.
declare global {
  var SystemInfo: LynxSystemInfo;
  var console: LynxConsole;
}
