// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Implements the main-thread reload (thinking of "refresh" in browser).
 */

import { flushElementTree } from '@lynx-js/lynx-runtime/mts';
import type { MTSReloadOptions } from '@lynx-js/lynx-runtime/mts';

import { mountContainerRoots, retireContainerRoots } from './containerRoots.js';
import { clearFirstScreenEventIdSwap, firstScreenSync } from './event/firstScreenSync.js';
import { pageHost } from './pageHost.js';
import { renderMainThread } from './render.js';
import {
  canReEvalMainThreadEntry,
  installMainThreadReloadCompleter,
  reEvalMainThreadEntry,
} from '../../core/entry-reload.js';
import { increaseReloadVersion } from '../../core/reload-version.js';
import { resetFunctionCallReturnListener } from '../../core/thread-function-call/return-value.js';
import { __root, setRoot } from '../../root.js';
import { profileEnd, profileStart } from '../../shared/profile.js';
import { isEmptyObject } from '../../shared/utils.js';
import { resetWorkletRuntimeForReload } from '../../worklet-runtime/bindings/lifecycle.js';
import { LifecycleConstant } from '../lifecycle/constant.js';
import { __pendingListUpdates } from '../list/pendingListUpdates.js';
import { hydrate } from '../renderToOpcodes/hydrate.js';
import { __page, setupPage } from '../snapshot/definition.js';
import { SnapshotInstance, snapshotInstanceManager } from '../snapshot/snapshot.js';
import { applyRefQueue } from '../snapshot/workletRef.js';

function reloadMainThread(data: unknown, options: Readonly<MTSReloadOptions>): void {
  const afterReload = pageHost?.beforeReload();
  try {
    retireContainerRoots(true);
    reloadPage(data, options);
  } finally {
    afterReload?.();
  }
}

function reloadPage(data: unknown, options: Readonly<MTSReloadOptions>): void {
  if (typeof __PROFILE__ !== 'undefined' && __PROFILE__) {
    profileStart('ReactLynx::reloadMainThread');
  }

  resetWorkletRuntimeForReload();
  resetFunctionCallReturnListener();
  increaseReloadVersion();

  if (typeof data == 'object' && data !== null && !isEmptyObject(data)) {
    Object.assign(lynx.__initData, data);
  }

  snapshotInstanceManager.clear();
  __pendingListUpdates.clearAttachedLists();
  clearFirstScreenEventIdSwap();

  const oldRoot = __root;
  if (canReEvalMainThreadEntry()) {
    reEvalMainThreadEntry<MainThreadReloadHandoff>({ oldRoot: oldRoot as SnapshotInstance, page: __page, options });
    return;
  }
  setRoot(new SnapshotInstance('root'));
  __root.__jsx = oldRoot.__jsx;
  finishMainThreadReload(oldRoot as SnapshotInstance, options);
}

interface MainThreadReloadHandoff {
  oldRoot: SnapshotInstance;
  page: FiberElement;
  options: Readonly<MTSReloadOptions>;
}

function completeMainThreadReload({ oldRoot, page, options }: MainThreadReloadHandoff): void {
  setupPage(page);
  finishMainThreadReload(oldRoot, options);
}

if (typeof __MAIN_THREAD__ !== 'undefined' && __MAIN_THREAD__) {
  installMainThreadReloadCompleter(completeMainThreadReload);
}

function finishMainThreadReload(oldRoot: SnapshotInstance, options: Readonly<MTSReloadOptions>): void {
  mountContainerRoots(true);
  renderMainThread();
  hydrate(oldRoot, __root as SnapshotInstance, {
    skipUnRef: true,
  });

  // always call this before `__FlushElementTree`
  __pendingListUpdates.flush();
  applyRefQueue();
  mountContainerRoots();

  if (typeof lepusng_gc === 'function') {
    lepusng_gc();
  }

  if (firstScreenSync.isSynced) {
    __OnLifecycleEvent([
      LifecycleConstant.firstScreen, /* FIRST_SCREEN */
      {
        root: JSON.stringify(__root),
      },
    ]);
  }

  flushElementTree(options);

  if (typeof __PROFILE__ !== 'undefined' && __PROFILE__) {
    profileEnd();
  }
}

export { completeMainThreadReload, reloadMainThread };
