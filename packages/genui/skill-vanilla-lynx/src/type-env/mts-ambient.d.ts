// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

// Temporary standalone main-thread ambient declarations for type-driven `.lynxml`
// validation. Replace with upstream pure thread entrypoints once `@lynx-js/types`
// splits `declare global` out of `common/global.d.ts`.

export interface LynxConsole {
  log(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
  debug(...args: unknown[]): void;
  trace?(...args: unknown[]): void;
  assert?(condition?: boolean, ...data: unknown[]): void;
}

export interface LynxPerformance {
  _generatePipelineOptions?(): Record<string, unknown>;
  _onPipelineStart?(
    pipelineId: string,
    pipelineOrigin?: string | Record<string, unknown>,
  ): void;
  _markTiming?(pipelineId: string, timingKey: string): void;
  _bindPipelineIDWithTimingFlag?(pipelineId: string, timingFlag: string): void;
  addTimingListener?(listener: (...args: unknown[]) => void): void;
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

export interface LynxNapiLoader {
  load(moduleName: string): unknown;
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

export interface LynxBundleInfo {
  url: string;
  code: number;
  error_msg: string;
}

export interface LynxBundleResponseHandler {
  wait(timeout: number): LynxBundleInfo;
  then(callback: (info: LynxBundleInfo) => void): void;
}

/**
 * Main-thread `lynx` surface aligned with `@lynx-js/types` `MainThreadLynx`.
 * Intentionally omits background-only APIs (`createSelectorQuery`, `fetch`,
 * `getElementById`, `getJSModule`, `queueMicrotask`) and internal
 * `lynx.SystemInfo` (use `LynxRuntime.getSystemInfo()`).
 */
export interface MainThreadLynx {
  readonly performance: LynxPerformance;
  readonly targetSdkVersion?: string;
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
  getModuleLoader(): LynxNapiLoader;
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
  requestAnimationFrame?(cb: (timestamp: number) => void): number;
  cancelAnimationFrame?(id: number): void;
}

declare global {
  var lynx: MainThreadLynx;
  var console: LynxConsole;
  function setTimeout(
    callback: (...args: unknown[]) => unknown,
    delay?: number,
    ...args: unknown[]
  ): number;
  function clearTimeout(timeoutId?: number): void;
  function setInterval(
    callback: (...args: unknown[]) => unknown,
    delay?: number,
    ...args: unknown[]
  ): number;
  function clearInterval(intervalId?: number): void;
  function requestAnimationFrame(
    callback: (timestamp: number) => void,
  ): number;
  function cancelAnimationFrame(requestId: number): void;
}
