// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { WorkletRootScope } from '@lynx-js/react/worklet-runtime/bindings';

/** Keep the native page bindings out of ordinary Snapshot and Transfer bundles. */
export function createPageScope(pageId: string): WorkletRootScope {
  const scope = new WorkletRootScope();
  scope.runInScope = function<T>(callback: () => T): T {
    if (!__EnterPage(pageId)) throw new Error('Cannot enter a retired native page: ' + pageId);
    let result: T;
    let restored: boolean;
    try {
      result = callback();
    } finally {
      restored = __LeavePage(pageId);
    }
    // A failed render must preserve its original error.
    if (!restored) throw new Error('Unbalanced native page scope: ' + pageId);
    return result;
  };
  return scope;
}
