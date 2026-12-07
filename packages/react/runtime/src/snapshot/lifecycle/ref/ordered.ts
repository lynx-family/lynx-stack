// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { createBackgroundFunctionHandle } from '../../../core/background-function/handle.js';
import {
  registerBackgroundFunctionCtx,
  releaseBackgroundFunctionContexts,
} from '../../../core/background-function/run-on-background.js';
import { isSdkVersionGt } from '../../../shared/version.js';
import type { Worklet } from '../../../worklet-runtime/bindings/types.js';
import type { BackgroundSnapshotDocument } from '../../snapshot/backgroundDocument.js';
import { isRendering } from '../isRendering.js';
import { createSnapshotFunctionScope } from '../rootScope.js';

/** Sends the operation itself behind its patch, without acknowledging unrelated commits. */
export function enqueueOrderedUiOperation(document: BackgroundSnapshotDocument, task: () => void): void {
  if (!isSdkVersionGt(2, 15)) {
    throw new Error('Ordered Snapshot ref operations require Lynx sdk version 2.16.');
  }
  const handle = createBackgroundFunctionHandle(() => {
    try {
      task();
    } catch (error) {
      lynx.reportError(error as Error);
    } finally {
      releaseBackgroundFunctionContexts([context._execId!]);
      document.backgroundContextIds.delete(context._execId!);
    }
  });
  // This context retains a one-shot background operation, not a main-thread function.
  const context: Worklet = { _wkltId: 'SnapshotUiOperation', _c: { task: handle } };
  registerBackgroundFunctionCtx(context, createSnapshotFunctionScope(document));
  document.backgroundContextIds.add(context._execId!);
  document.afterApplyTasks.push({ _jsFnId: handle._jsFnId!, _execId: context._execId!, _rootScoped: true });
  if (document.pending.patch !== undefined && !isRendering.value) {
    document.requestCommit!();
  }
}
