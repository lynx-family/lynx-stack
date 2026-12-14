// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { Worklet } from '@lynx-js/react/worklet-runtime/bindings';

import { isMtsEnabled, isRunOnBackgroundEnabled } from './functionality.js';
import {
  registerBackgroundFunctionCtx,
  resetBackgroundFunctionRuntime,
} from '../../core/background-function/run-on-background.js';
import { resetFunctionCallReturnListener } from '../../core/thread-function-call/return-value.js';
import { createSnapshotFunctionScope } from '../lifecycle/rootScope.js';
import type { BackgroundSnapshotRoot } from '../snapshot/backgroundSnapshot.js';

/**
 * @internal
 */
export function onPostWorkletCtx(afterValue: Worklet | null, document?: BackgroundSnapshotRoot): Worklet | null {
  if (!isMtsEnabled() && afterValue) {
    lynx.reportError(new Error('Main thread script requires Lynx sdk version 2.14'));
    return null;
  }
  if (!afterValue || !isRunOnBackgroundEnabled()) {
    return afterValue;
  }
  registerBackgroundFunctionCtx(
    afterValue,
    document?.dispatchPatch ? createSnapshotFunctionScope(document) : undefined,
  );
  if (document?.dispatchPatch) document.backgroundContextIds.add(afterValue._execId!);
  return afterValue;
}

export function resetSnapshotBackgroundFunctionRuntime(): void {
  resetBackgroundFunctionRuntime();
  resetFunctionCallReturnListener();
}
