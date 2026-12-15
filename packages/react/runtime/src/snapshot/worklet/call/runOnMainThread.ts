// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  createRunOnMainThread,
  takeDelayedRunOnMainThreadData,
} from '../../../core/thread-function-call/main-thread.js';
import { resetFunctionCallReturnListener } from '../../../core/thread-function-call/return-value.js';
import { isRendering } from '../../lifecycle/isRendering.js';
import { submitRootPatch } from '../../lifecycle/patch/commit.js';
import { createSnapshotFunctionScope, getExecutingSnapshotDocument } from '../../lifecycle/rootScope.js';
import { pageSnapshotRoot } from '../../snapshot/backgroundSnapshot.js';

let runOnMainThreadImpl: ReturnType<typeof createRunOnMainThread> | undefined;

/**
 * `runOnMainThread` allows triggering main thread functions on the main thread asynchronously.
 * @param fn - The main thread functions to be called.
 * @returns A function. Calling which with the arguments to be passed to the main thread function to trigger it on the main thread. This function returns a promise that resolves to the return value of the main thread function.
 * @example
 * ```ts
 * import { runOnMainThread } from '@lynx-js/react';
 *
 * async function someFunction() {
 *   const fn = runOnMainThread(() => {
 *     'main thread';
 *     return 'hello';
 *   });
 *   const result = await fn();
 * }
 * ```
 * @public
 *
 * @group Functions
 */
export function runOnMainThread<R, Fn extends (...args: any[]) => R>(
  fn: Fn,
): (...args: Parameters<Fn>) => Promise<R> {
  if (__LEPUS__) {
    throw new Error('runOnMainThread can only be used on the background thread.');
  }
  const document = getExecutingSnapshotDocument();
  if (document?.dispatchPatch) {
    return createRunOnMainThread({
      isDisposed: () => document.disposed,
      backgroundScope: createSnapshotFunctionScope(document),
      onRegister(resolveId, execId) {
        document.functionReturnIds.add(resolveId);
        if (execId !== undefined) document.backgroundContextIds.add(execId);
      },
      onReturn: id => {
        document.functionReturnIds.delete(id);
      },
      dispatch(data) {
        document.mainThreadCalls.push(data);
        if (document.patch !== undefined && !isRendering.value) {
          submitRootPatch(document, document.takePatch()!);
        }
      },
    })(fn);
  }
  return (runOnMainThreadImpl ??= createRunOnMainThread({
    shouldDispatchRunOnMainThreadDirectly() {
      return pageSnapshotRoot.patch !== undefined && !isRendering.value;
    },
  }))(fn);
}

export function resetSnapshotMainThreadFunctionRuntime(): void {
  takeDelayedRunOnMainThreadData();
  resetFunctionCallReturnListener();
}
