// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { MTSFlushOptions } from '@lynx-js/lynx-runtime';

import type { PageTiming } from './performance.js';

export type CommitFlushOptions = MTSFlushOptions & {
  __lynx_timing_flag?: string | undefined;
};

export interface CommitOwner {
  readonly timing: PageTiming | undefined;
  readonly commit: CommitContext;
}

/** Pending metadata for one background root. Detach it before invoking a
 * dispatcher or ref callback, either of which can synchronously render again. */
export class CommitContext {
  flushOptions: CommitFlushOptions = {};
  flowIds: number[] | undefined;

  take(): Pick<CommitContext, 'flushOptions' | 'flowIds'> {
    const { flushOptions, flowIds } = this;
    this.reset();
    return { flushOptions, flowIds };
  }

  reset(): void {
    this.flushOptions = {};
    this.flowIds = undefined;
  }
}
