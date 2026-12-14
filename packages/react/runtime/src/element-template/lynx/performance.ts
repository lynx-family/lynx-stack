// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { CommitOwner } from '../../core/commit-context.js';
import { createPageTiming, initTimingAPI as initCoreTimingAPI } from '../../core/performance.js';
import type { PageTiming } from '../../core/performance.js';

export const pageTiming: PageTiming = /* @__PURE__ */ createPageTiming();

export function initTimingAPI(): void {
  initCoreTimingAPI({
    timing: pageTiming,
    shouldStartUpdatePipeline(ownerDocument) {
      const root = ownerDocument as (CommitOwner & { patch?: unknown[] }) | undefined;
      return root?.timing === pageTiming && !!root.patch?.length;
    },
  });
}
