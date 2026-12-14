// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { BTSPageRuntime } from '@lynx-js/lynx-runtime';
import { bindPage } from '@lynx-js/lynx-runtime/bts';
import { sendMessage as sendMtsMessage } from '@lynx-js/lynx-runtime/mts';

import { BackgroundFunctionExecMap } from './exec-map.js';
import { delayRunOnBackground, shouldDelayRunOnBackground } from '../../worklet-runtime/bindings/bindings.js';
import { WorkletEvents } from '../../worklet-runtime/bindings/events.js';
import type { RunWorkletCtxRetData } from '../../worklet-runtime/bindings/events.js';
import { getWorkletRoot } from '../../worklet-runtime/bindings/rootScope.js';
import type { WorkletRootScope } from '../../worklet-runtime/bindings/rootScope.js';
import type { ClosureValueType, JsFnHandle, Worklet } from '../../worklet-runtime/bindings/types.js';
import { onReloadScopedMessage, sendReloadScopedMessage } from '../reload-scoped-event.js';
import { isRuntimeDestroyed, registerDestroyTask } from '../runtime-destroy.js';
import { onFunctionCall } from '../thread-function-call/return-value.js';
import { isSdkVersionGt } from '../version.js';

/**
 * @internal
 */
interface RunOnBackgroundData {
  obj: JsFnHandle;
  params: unknown[];
  resolveId: number;
}

let execIdMap: BackgroundFunctionExecMap | undefined;
let boundPage: BTSPageRuntime | undefined;
export interface BackgroundFunctionScope {
  readonly disposed: boolean;
  invoke(fn: (...params: unknown[]) => unknown, params: unknown[]): unknown;
  release(execId: number): void;
}
const executionScopes = new Map<number, BackgroundFunctionScope>();
let cleanupBackgroundFunctionRuntime: (() => void) | undefined;
let unregisterBackgroundFunctionCleanup: (() => void) | undefined;

function initBackgroundFunctionRuntime(): void {
  'background only';
  if (cleanupBackgroundFunctionRuntime) {
    return;
  }

  execIdMap ??= new BackgroundFunctionExecMap();
  const page = bindPage();
  boundPage = page;
  const unsubRun = onReloadScopedMessage(page.onMessage, WorkletEvents.runOnBackground, runBackgroundFunction);
  const unsubRelease = page.onMessage<number[]>(
    WorkletEvents.releaseBackgroundWorkletCtx,
    releaseBackgroundFunctionCtx,
  );

  cleanupBackgroundFunctionRuntime = () => {
    unsubRun();
    unsubRelease();
    execIdMap!.clear();
    boundPage = undefined;
    executionScopes.clear();
    cleanupBackgroundFunctionRuntime = undefined;
  };
}

/**
 * @internal
 */
export function runBackgroundFunction(data: RunOnBackgroundData): void {
  'background only';
  const obj = execIdMap!.findJsFnHandle(data.obj._execId!, data.obj._jsFnId!);
  const f = obj?._fn;
  if (!f) {
    if (data.obj._rootScoped) return;
    throw new Error('runOnBackground: JS function not found: ' + JSON.stringify(data.obj));
  }
  const page = boundPage;
  const scope = executionScopes.get(data.obj._execId!);
  if (scope?.disposed) return;
  const returnValue = scope ? scope.invoke(f, data.params) : f(...data.params);
  if (!page || boundPage !== page || isRuntimeDestroyed(page)) {
    return;
  }
  sendReloadScopedMessage(
    page.sendMessage,
    WorkletEvents.FunctionCallRet,
    {
      resolveId: data.resolveId,
      returnValue,
    } satisfies RunWorkletCtxRetData,
  );
}

function releaseBackgroundFunctionCtx(ids: number[]): void {
  'background only';
  for (const id of ids) {
    execIdMap!.remove(id);
    executionScopes.get(id)?.release(id);
    executionScopes.delete(id);
  }
}

/**
 * @internal
 */
export function registerBackgroundFunctionCtx(ctx: Worklet, scope?: BackgroundFunctionScope): void {
  'background only';
  initBackgroundFunctionRuntime();
  ensureBackgroundFunctionCleanup();
  const id = execIdMap!.add(ctx);
  if (scope) {
    ctx['_rootScoped'] = true;
    executionScopes.set(id, scope);
  }
}

function ensureBackgroundFunctionCleanup(): void {
  if (unregisterBackgroundFunctionCleanup) {
    return;
  }
  unregisterBackgroundFunctionCleanup = registerDestroyTask(() => {
    resetBackgroundFunctionRuntime();
  });
}

export function resetBackgroundFunctionRuntime(): void {
  cleanupBackgroundFunctionRuntime?.();
  unregisterBackgroundFunctionCleanup?.();
  unregisterBackgroundFunctionCleanup = undefined;
}

/** Retires one root's contexts without removing the shared listener or sibling contexts. */
export function releaseBackgroundFunctionContexts(ids: Iterable<number>): void {
  if (!execIdMap) return;
  for (const id of ids) {
    execIdMap.remove(id);
    executionScopes.delete(id);
  }
}

/**
 * `runOnBackground` allows triggering js functions on the background thread asynchronously.
 * @param f - The js function to be called.
 * @returns A function. Calling which with the arguments to be passed to the js function to trigger it on the background thread. This function returns a promise that resolves to the return value of the js function.
 * @public
 *
 * @example
 *
 * ```ts
 * import { runOnBackground } from '@lynx-js/react';
 *
 * async function someMainthreadFunction() {
 *   'main thread';
 *   const fn = runOnBackground(() => {
 *     return 'hello';
 *   });
 *   const result = await fn();
 * }
 * ```
 *
 * @group Functions
 */
export function runOnBackground<R, Fn extends (...args: any[]) => R>(
  f: Fn,
): (...args: Parameters<Fn>) => Promise<R> {
  if (!isSdkVersionGt(2, 15)) {
    throw new Error('runOnBackground requires Lynx sdk version 2.16.');
  }
  if (__JS__) {
    throw new Error('runOnBackground can only be used on the main thread.');
  }
  const obj = f as any as JsFnHandle;
  if (obj._error) {
    throw new Error(obj._error);
  }
  return async (...params: ClosureValueType[]): Promise<R> => {
    return new Promise((resolve) => {
      if (isRuntimeDestroyed()) return;

      if (shouldDelayRunOnBackground(obj)) {
        delayRunOnBackground(obj, (fnId: number, execId: number) => {
          dispatchRunBackgroundFunctionEvent(fnId, params, execId, resolve, obj._rootScoped, getWorkletRoot(obj));
        });
        return;
      }

      dispatchRunBackgroundFunctionEvent(
        obj._jsFnId!,
        params,
        obj._execId!,
        resolve,
        obj._rootScoped,
        getWorkletRoot(obj),
      );
    });
  };
}

function dispatchRunBackgroundFunctionEvent(
  fnId: number,
  params: ClosureValueType[],
  execId: number,
  resolve: (value: any) => void,
  rootScoped?: boolean,
  root?: WorkletRootScope,
): void {
  if (isRuntimeDestroyed()) {
    return;
  }
  const resolveId = onFunctionCall(
    root
      ? value => {
        root.functionReturnIds.delete(resolveId);
        resolve(value);
      }
      : resolve,
  );
  root?.functionReturnIds.add(resolveId);
  /* v8 ignore next */
  if (__LEPUS__) {
    sendReloadScopedMessage(
      sendMtsMessage,
      WorkletEvents.runOnBackground,
      {
        obj: {
          _jsFnId: fnId,
          _execId: execId,
          ...(rootScoped ? { _rootScoped: true } : {}),
        },
        params,
        resolveId,
      } satisfies RunOnBackgroundData,
    );
  }
}
