// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { isElementTemplateHydrated } from './commit-context.js';
import { isElementTemplateRendering } from './render-scope.js';
import { createRunOnMainThread, takeDelayedRunOnMainThreadData } from '../../core/thread-function-call/main-thread.js';
import { resetFunctionCallReturnListener } from '../../core/thread-function-call/return-value.js';

let runOnMainThreadImpl: ReturnType<typeof createRunOnMainThread> | undefined;

/**
 * `runOnMainThread` allows triggering main-thread functions on the main thread asynchronously.
 * @public
 */
export function runOnMainThread<R, Fn extends (...args: any[]) => R>(
  fn: Fn,
): (...args: Parameters<Fn>) => Promise<R> {
  if (__LEPUS__) {
    throw new Error('runOnMainThread can only be used on the background thread.');
  }
  return (runOnMainThreadImpl ??= createRunOnMainThread({
    shouldDispatchRunOnMainThreadDirectly() {
      return isElementTemplateHydrated() && !isElementTemplateRendering();
    },
  }))(fn);
}

export function resetElementTemplateMainThreadFunctionRuntime(): void {
  takeDelayedRunOnMainThreadData();
  resetFunctionCallReturnListener();
}
