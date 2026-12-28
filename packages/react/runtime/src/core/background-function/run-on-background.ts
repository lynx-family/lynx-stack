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
import type { ClosureValueType, JsFnHandle, Worklet } from '../../worklet-runtime/bindings/types.js';
import { onReloadScopedMessage, sendReloadScopedMessage } from '../reload-scoped-event.js';
import { isRuntimeDestroyed, registerDestroyTask } from '../runtime-destroy.js';
import { dropFunctionCallReturnIds, onFunctionCall } from '../thread-function-call/return-value.js';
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
let currentBatch: number[] | undefined;
let boundPage: BTSPageRuntime | undefined;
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
    cleanupBackgroundFunctionRuntime = undefined;
  };
}

/**
 * @internal
 */
export function runBackgroundFunction(data: RunOnBackgroundData): void {
  'background only';
  const f = execIdMap!.get(data.obj._execId!)?.get(data.obj._jsFnId!);
  if (!f) {
    throw new Error('runOnBackground: JS function not found: ' + JSON.stringify(data.obj));
  }
  const page = boundPage;
  const returnValue = f(...data.params);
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
    execIdMap!.delete(id);
  }
}

/**
 * @internal
 */
export function registerBackgroundFunctionCtx(ctx: Worklet): void {
  'background only';
  initBackgroundFunctionRuntime();
  ensureBackgroundFunctionCleanup();
  execIdMap!.add(ctx);
}

export function hasBackgroundCallbacks(execId: number): boolean {
  return execIdMap?.has(execId) ?? false;
}

export function serializeWorklets(payload: object): string {
  return execIdMap ? execIdMap.serialize(payload, currentBatch) : JSON.stringify(payload);
}

export function dispatchWorklets(
  send: () => void,
  calls?: readonly { resolveId: number }[],
  wasApplied?: () => boolean,
): void {
  // Nested sends own their registrations, even if the outer send fails.
  const previous = currentBatch;
  const batch: number[] | undefined = execIdMap && [];
  currentBatch = batch;
  try {
    send();
  } catch (error) {
    if (!wasApplied?.()) {
      if (batch) {
        for (const id of batch) execIdMap!.delete(id);
      }
      // SDK 2.14 and 2.15 support calls without background callbacks.
      if (calls) dropFunctionCallReturnIds(calls.map(c => c.resolveId));
    }
    throw error;
  } finally {
    currentBatch = previous;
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
          dispatchRunBackgroundFunctionEvent(fnId, params, execId, resolve);
        });
        return;
      }

      dispatchRunBackgroundFunctionEvent(obj._jsFnId!, params, obj._execId!, resolve);
    });
  };
}

function dispatchRunBackgroundFunctionEvent(
  fnId: number,
  params: ClosureValueType[],
  execId: number,
  resolve: (value: any) => void,
): void {
  if (isRuntimeDestroyed()) {
    return;
  }
  const resolveId = onFunctionCall(resolve);
  /* v8 ignore next */
  if (__LEPUS__) {
    sendReloadScopedMessage(
      sendMtsMessage,
      WorkletEvents.runOnBackground,
      {
        obj: {
          _jsFnId: fnId,
          _execId: execId,
        },
        params,
        resolveId,
      } satisfies RunOnBackgroundData,
    );
  }
}
