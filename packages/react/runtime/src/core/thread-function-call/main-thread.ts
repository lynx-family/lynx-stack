// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { BTSPageRuntime } from '@lynx-js/lynx-runtime';
import { bindPage } from '@lynx-js/lynx-runtime/bts';

import { onFunctionCall } from './return-value.js';
import { WorkletEvents } from '../../worklet-runtime/bindings/events.js';
import type { RunWorkletCtxData } from '../../worklet-runtime/bindings/events.js';
import type { Worklet } from '../../worklet-runtime/bindings/types.js';
import { registerBackgroundFunctionCtx } from '../background-function/run-on-background.js';
import type { BackgroundFunctionScope } from '../background-function/run-on-background.js';
import { isMainThreadFunction } from '../main-thread-function.js';
import { isMtsEnabled } from '../mts-capability.js';
import { sendReloadScopedMessage } from '../reload-scoped-event.js';
import { isRuntimeDestroyed } from '../runtime-destroy.js';
import { isSdkVersionGt } from '../version.js';

type RunOnMainThreadOptions =
  & {
    isDisposed?: () => boolean;
    onRegister?: (resolveId: number, execId: number | undefined) => void;
    onReturn?: (resolveId: number) => void;
    backgroundScope?: BackgroundFunctionScope;
  }
  & (
    | { dispatch: (data: RunWorkletCtxData) => void }
    | { dispatch?: never; shouldDispatchRunOnMainThreadDirectly: () => boolean }
  );

export type RunOnMainThread = <R, Fn extends (...args: any[]) => R>(fn: Fn) => (...args: Parameters<Fn>) => Promise<R>;

export let delayedRunOnMainThreadData: RunWorkletCtxData[] = [];

export function enqueueDelayedRunOnMainThreadData(data: RunWorkletCtxData): void {
  delayedRunOnMainThreadData.push(data);
}

export function takeDelayedRunOnMainThreadData(): typeof delayedRunOnMainThreadData {
  const data = delayedRunOnMainThreadData;
  delayedRunOnMainThreadData = [];
  return data;
}

/**
 * @internal
 */
export function createRunOnMainThread(
  options: RunOnMainThreadOptions,
): RunOnMainThread {
  return <R, Fn extends (...args: any[]) => R>(fn: Fn): (...args: Parameters<Fn>) => Promise<R> => {
    if (__LEPUS__) {
      throw new Error('runOnMainThread can only be used on the background thread.');
    }
    if (!isMtsEnabled()) {
      throw new Error('runOnMainThread requires Lynx sdk version 2.14.');
    }
    /* v8 ignore next */
    const page = __JS__ ? bindPage() : undefined;
    return async (...params: Parameters<Fn>): Promise<R> => {
      return new Promise((resolve) => {
        if (isRuntimeDestroyed(page) || options.isDisposed?.()) return;
        const worklet = options.dispatch ? { ...fn as unknown as Worklet } : fn as unknown as Worklet;
        const execId = prepareMainThreadFunctionCtx(worklet, options.backgroundScope);
        const resolveId = onFunctionCall(value => {
          options.onReturn?.(resolveId);
          if (!options.isDisposed?.()) resolve(value as R);
        }, page);
        options.onRegister?.(resolveId, execId);
        const data = {
          worklet,
          params,
          resolveId,
        } as RunWorkletCtxData;

        if (options.dispatch) {
          options.dispatch(data);
          return;
        }
        if (options.shouldDispatchRunOnMainThreadDirectly()) {
          dispatchRunOnMainThreadEvent(data, page);
          return;
        }

        enqueueDelayedRunOnMainThreadData(data);
      });
    };
  };
}

function isRunOnBackgroundSupported(): boolean {
  return isSdkVersionGt(2, 15);
}

function prepareMainThreadFunctionCtx(worklet: unknown, scope?: BackgroundFunctionScope): number | undefined {
  if (isMainThreadFunction(worklet) && isRunOnBackgroundSupported()) {
    registerBackgroundFunctionCtx(worklet, scope);
    return worklet._execId;
  }
  return undefined;
}

function dispatchRunOnMainThreadEvent(data: RunWorkletCtxData, page: BTSPageRuntime | undefined): void {
  /* v8 ignore next */
  if (__JS__) {
    sendReloadScopedMessage(page!.sendMessage, WorkletEvents.runWorkletCtx, data);
  }
}
