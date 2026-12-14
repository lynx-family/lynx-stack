// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { bindPage } from '@lynx-js/lynx-runtime/bts';

import { retireContainerRoots } from './containerRoots.js';
import { resetSnapshotEvents } from './event/delayEvents.js';
import { delayedLifecycleEvents } from './event/delayLifecycleEvents.js';
import { destroyBackgroundSnapshotRoot } from './root.js';
import { takeMainThreadRefInitValuePatch } from '../../core/main-thread-ref-init-value.js';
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

  try {
    destroyBackgroundSnapshotRoot(__root as BackgroundSnapshotInstance);
  } finally {
    // Reload keeps refs alive; only host destruction discards their pending sync.
    if (bindPage().isDestroyed()) takeMainThreadRefInitValuePatch();
    // Clear delayed events which should not be executed after destroyed.
    // This is important when the page is performing a reload.
    delayedLifecycleEvents.length = 0;
    // IDs remain monotonic on in-place reload; keep tombstones for late events.
    // Terminal entry destruction clears them through the registered destroy task.
    resetSnapshotEvents(false);
    resetSnapshotBackgroundFunctionRuntime();
    resetSnapshotMainThreadFunctionRuntime();
    if (typeof __PROFILE__ !== 'undefined' && __PROFILE__) {
      profileEnd();
    }
  }
}

export { destroyBackground };
