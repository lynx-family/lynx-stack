// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { getWorkletRoot } from './rootScope.js';
import type { ClosureValueType, JsFnHandle, MainThreadRefInitValuePatch, Worklet, WorkletRefImpl } from './types.js';
import type { Element } from '../api/element.js';

/**
 * Executes the worklet ctx.
 * @param worklet - The Worklet ctx to run.
 * @param params - An array as parameters of the worklet run.
 */
function runWorkletCtx(worklet: Worklet, params: ClosureValueType[]): unknown {
  return globalThis.runWorklet?.(worklet, params);
}

/**
 * Save an element to a `WorkletRef`.
 *
 * @param workletRef - The `WorkletRef` to be updated.
 * @param element - The element.
 * @internal
 */
function updateWorkletRef(workletRef: WorkletRefImpl<Element>, element: ElementNode | null): void {
  globalThis.lynxWorkletImpl?._refImpl.updateWorkletRef(workletRef, element);
}

/**
 * Update the initial value of the `WorkletRef`.
 *
 * @param patch - An array containing the index and new value of the worklet value.
 */
function updateWorkletRefInitValueChanges(
  patch?: MainThreadRefInitValuePatch,
): void {
  if (patch) {
    globalThis.lynxWorkletImpl?._refImpl.updateWorkletRefInitValueChanges(patch);
  }
}

/**
 * Register a definition for an opaque main-thread object type.
 *
 * @internal
 */
function registerMainThreadObjectType(
  type: string,
  create: ((initialValue: unknown) => object) | Worklet,
): void {
  globalThis.lynxWorkletImpl._refImpl.registerMainThreadObjectType(type, create);
}

/**
 * Releases the temporary negative-ID MainThreadRefs after hydration handoff.
 */
function clearFirstScreenMainThreadRefs(): void {
  globalThis.lynxWorkletImpl?._refImpl.clearFirstScreenWorkletRefMap();
}

/**
 * Register a worklet.
 *
 * @internal
 */
function registerWorklet(type: string, id: string, worklet: (...args: unknown[]) => unknown): void {
  globalThis.registerWorklet(type, id, worklet);
}

function shouldDelayRunOnBackground(fnObj: JsFnHandle): boolean {
  const root = getWorkletRoot(fnObj);
  if (root) return root.disposed || fnObj._isFirstScreen === true;
  if (fnObj._isFirstScreen) {
    return true;
  }
  if (fnObj._hydratedEpoch === undefined) {
    return false;
  }
  const delayImpl = globalThis.lynxWorkletImpl?._runOnBackgroundDelayImpl;
  return Boolean(delayImpl && !delayImpl.hasHydrated && fnObj._hydratedEpoch !== delayImpl.epoch);
}

/**
 * Delay a runOnBackground after hydration.
 *
 * @internal
 */
function delayRunOnBackground(fnObj: JsFnHandle, fn: (fnId: number, execId: number) => void): void {
  globalThis.lynxWorkletImpl?._runOnBackgroundDelayImpl.delayRunOnBackground(fnObj, fn);
}

/**
 * Set whether EOM operations should flush the element tree.
 *
 * @internal
 */
function setEomShouldFlushElementTree(value: boolean) {
  globalThis.lynxWorkletImpl?._eomImpl.setShouldFlush(value);
}

/**
 * Runs a task on the main thread.
 *
 * @internal
 */
function runRunOnMainThreadTask(task: Worklet, params: ClosureValueType[], resolveId: number): void {
  globalThis.lynxWorkletImpl?._runRunOnMainThreadTask(task, params, resolveId);
}

export {
  runWorkletCtx,
  updateWorkletRef,
  updateWorkletRefInitValueChanges,
  clearFirstScreenMainThreadRefs,
  registerMainThreadObjectType,
  registerWorklet,
  shouldDelayRunOnBackground,
  delayRunOnBackground,
  setEomShouldFlushElementTree,
  runRunOnMainThreadTask,
};
