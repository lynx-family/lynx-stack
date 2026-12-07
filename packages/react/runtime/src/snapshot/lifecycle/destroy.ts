// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { render } from 'preact';

import { retireContainerRoots } from './containerRoots.js';
import { resetSnapshotEvents } from './event/delayEvents.js';
import { delayedLifecycleEvents } from './event/delayLifecycleEvents.js';
import { globalCommitTaskMap } from './patch/commit.js';
import { withSyncEffectFlush } from '../../core/sync-effect-flush.js';
import { __root } from '../../root.js';
import { profileEnd, profileStart } from '../../shared/profile.js';
import type { BackgroundSnapshotInstance } from '../snapshot/backgroundSnapshot.js';
import { resetSnapshotMainThreadFunctionRuntime } from '../worklet/call/runOnMainThread.js';
import { resetSnapshotBackgroundFunctionRuntime } from '../worklet/ctx.js';

function destroyBackground(): void {
  retireContainerRoots(false);
  if (typeof __PROFILE__ !== 'undefined' && __PROFILE__) {
    profileStart('ReactLynx::destroyBackground');
  }

  (__root as BackgroundSnapshotInstance).ownerDocument.pending.patch = undefined;

  try {
    withSyncEffectFlush(() => {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      render(null, __root as any);
    });

    globalCommitTaskMap.forEach(task => {
      task();
    });
  } finally {
    globalCommitTaskMap.clear();
    // Clear delayed events which should not be executed after destroyed.
    // This is important when the page is performing a reload.
    delayedLifecycleEvents.length = 0;
    // IDs remain monotonic on in-place reload; keep tombstones for late events.
    // Terminal entry destruction clears them through the registered destroy task.
    resetSnapshotEvents(false);
    (__root as BackgroundSnapshotInstance).ownerDocument.uiOps.length = 0;
    resetSnapshotBackgroundFunctionRuntime();
    resetSnapshotMainThreadFunctionRuntime();
    if (typeof __PROFILE__ !== 'undefined' && __PROFILE__) {
      profileEnd();
    }
  }
}

export { destroyBackground };
