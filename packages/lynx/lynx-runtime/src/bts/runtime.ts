// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  scopeOnGlobalPropsChanged,
  scopeOnReload,
  scopeOnUpdateData,
} from './data.js';
import { scopeOnGlobalEvent, scopeSetEventHandler } from './events.js';
import type { BTSPageScope } from './scope.js';
import { resolveCurrentHostScope, scopeOnDestroy } from './scope.js';
import {
  scopeCreatePipeline,
  scopeGetSystemInfo,
  scopeMarkTiming,
  scopeOnMessage,
  scopeSendMessage,
} from './services.js';
import { copyHostData } from '../common/protocol.js';
import type {
  BTSEventHandler,
  BTSPageRuntime,
  BTSReloadOptions,
  BTSUpdateOptions,
} from '../common/types.js';

/** @internal */
export function bindScope(scope: BTSPageScope): BTSPageRuntime {
  scope.runtime ??= {
    isDestroyed: () => scope.destroyed,
    getSystemInfo: () => scopeGetSystemInfo(scope),
    createPipeline: (options) => scopeCreatePipeline(scope, options),
    markTiming: (pipeline, timingKey) =>
      scopeMarkTiming(scope, pipeline, timingKey),
    getInitData: <T = Record<string, unknown>>() =>
      copyHostData(scope.initData) as T,
    getGlobalProps: <T = Record<string, unknown>>() =>
      scope.globalProps as Readonly<T>,
    onGlobalPropsChanged: <T = Record<string, unknown>>(
      listener: (globalProps: Readonly<T>) => void,
    ) => scopeOnGlobalPropsChanged<T>(scope, listener),
    onUpdateData: <T = Record<string, unknown>>(
      listener: (
        data: Readonly<T>,
        options: Readonly<BTSUpdateOptions>,
      ) => void,
    ) => scopeOnUpdateData<T>(scope, listener),
    onReload: <T = Record<string, unknown>>(
      listener: (
        data: Readonly<T>,
        options: Readonly<BTSReloadOptions>,
      ) => void,
    ) => scopeOnReload<T>(scope, listener),
    onGlobalEvent: <Args extends unknown[] = unknown[]>(
      name: string,
      listener: (this: void, ...args: Args) => void,
    ) => scopeOnGlobalEvent(scope, name, listener),
    setEventHandler: <T = unknown>(handler: BTSEventHandler<T>) =>
      scopeSetEventHandler(scope, handler),
    sendMessage: (type: string, data?: unknown) =>
      scopeSendMessage(scope, type, data),
    onMessage: <T = unknown>(
      type: string,
      listener: (this: void, data: T) => void,
    ) => scopeOnMessage(scope, type, listener),
    onDestroy: (listener: () => void) => scopeOnDestroy(scope, listener),
  };
  return scope.runtime;
}

/**
 * Bind the BTS runtime to the page currently bootstrapping in the host environment.
 *
 * @remarks
 * Call `bindPage()` synchronously during page bootstrap and retain the returned
 * {@link BTSPageRuntime} handle for all subsequent asynchronous work so it stays
 * isolated from other pages loaded in the same `LynxGroup`.
 *
 * Repeated calls on the same host App return the same handle, including its
 * destruction state. Binding captures the initial data baseline and `GlobalProps`,
 * and tracks reload, `GlobalProps` updates, and destruction; other channels attach
 * lazily on use. Binding alone does not claim the raw event handler.
 *
 * Throws if the host provides no BTS App; calling `bindPage()` does not create a page.
 *
 * @returns The page-scoped {@link BTSPageRuntime} handle for the bootstrapping page.
 *
 * @example
 * ```ts
 * import { bindPage } from '@lynx-js/lynx-runtime/bts';
 *
 * const page = bindPage();
 * const stop = page.onUpdateData((data, options) => {
 *   console.log(data, options.resetPageData);
 * });
 * page.onDestroy(() => stop());
 * ```
 */
export function bindPage(): BTSPageRuntime {
  return bindScope(resolveCurrentHostScope());
}
