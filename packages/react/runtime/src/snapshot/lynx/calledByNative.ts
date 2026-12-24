// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import {
  flushElementTree,
  onGlobalPropsChanged,
  onReload,
  onRenderPage,
  onUpdateData,
  setPageDataGetter,
} from '@lynx-js/lynx-runtime/mts';
import type { MTSFlushContext, MTSFlushOptions, MTSUpdateOptions } from '@lynx-js/lynx-runtime/mts';

import { applyUpdatePageData } from '../../core/lynx-page-data.js';
import { markMainThreadTiming } from '../../core/performance.js';
import { registerDestroyTask } from '../../core/runtime-destroy.js';
import { __root, setRoot } from '../../root.js';
import { LifecycleConstant } from '../lifecycle/constant.js';
import {
  firstScreenSync,
  onFirstScreenSyncReady,
  onFirstScreenTreeReady,
  resetFirstScreenTreeReady,
  syncFirstScreen,
} from '../lifecycle/event/firstScreenSync.js';
import { setPendingBtsElementHydration } from '../lifecycle/patch/hydrateExistingElements.js';
import { bindServerMainThread, clearServerMainThread } from '../lifecycle/patch/ssrMainThread.js';
import { reloadMainThread } from '../lifecycle/reload.js';
import { renderMainThread } from '../lifecycle/render.js';
import { __pendingListUpdates } from '../list/pendingListUpdates.js';
import { hydrate } from '../renderToOpcodes/hydrate.js';
import { ssrHydrateByOpcodes } from '../renderToOpcodes/opcodes.js';
import { setupPage } from '../snapshot/definition.js';
import { SnapshotInstance } from '../snapshot/snapshot.js';
import { applyRefQueue } from '../snapshot/workletRef.js';

function ssrEncode() {
  const { __opcodes } = __root;
  delete __root.__opcodes;

  // eslint-disable-next-line @typescript-eslint/unbound-method
  const oldToJSON = SnapshotInstance.prototype.toJSON;
  SnapshotInstance.prototype.toJSON = function(this: SnapshotInstance): any {
    return [
      this.type,
      this.__id,
      this.__elements,
    ];
  };

  try {
    const replacer = (_key: string, value: unknown): unknown => {
      if (value && typeof value === 'object' && '_wkltId' in (value as Record<string, unknown>)) {
        return null;
      }
      return value;
    };
    return JSON.stringify({ __opcodes, __root_values: __root.__values }, replacer);
  } finally {
    SnapshotInstance.prototype.toJSON = oldToJSON;
  }
}

function ssrHydrate(info: string) {
  const nativePage = __GetPageElement();
  if (!nativePage) {
    throw new Error('SSR Hydration Failed! Please check if the SSR content loaded successfully!');
  }

  setupPage(nativePage);
  const refsMap = __GetTemplateParts(nativePage);

  const { __opcodes, __root_values } = JSON.parse(info) as {
    __opcodes: unknown[];
    __root_values: unknown[] | undefined;
  };
  if (__root_values) {
    __root.setAttribute('values', __root_values);
  }
  ssrHydrateByOpcodes(__opcodes, __root as SnapshotInstance, refsMap);

  (__root as SnapshotInstance).__elements = [nativePage];
  (__root as SnapshotInstance).__element_root = nativePage;

  onFirstScreenTreeReady();
}

function injectCalledByNative(): void {
  if (process.env['NODE_ENV'] !== 'test' && __FIRST_SCREEN_SYNC_TIMING__ !== 'jsReady' && __ENABLE_SSR__) {
    throw new Error('`firstScreenSyncTiming` must be `jsReady` when SSR is enabled');
  }

  const unsubRenderPage = onRenderPage(renderPage);
  const unsubUpdateData = onUpdateData(updatePage);
  const unsubReload = onReload(reloadMainThread);
  const unsubGlobalProps = onGlobalPropsChanged(updateGlobalProps);
  const unsubPageDataGetter = setPageDataGetter(() => null);
  registerDestroyTask(() => {
    setPendingBtsElementHydration(false);
    clearServerMainThread();
    unsubRenderPage();
    unsubUpdateData();
    unsubReload();
    unsubGlobalProps();
    unsubPageDataGetter();
  });

  Object.assign(globalThis, {
    ...(__ENABLE_SSR__ ? { ssrEncode, ssrHydrate } : {}),
    __LYNX_SSR_HYDRATE_SUPPORTED__: true,
    [LifecycleConstant.firstScreenSyncReady]: onFirstScreenSyncReady,
  });
}

function renderPage(data: Readonly<Record<string, unknown>> | undefined): void {
  lynx.__initData = { ...data };

  const isBtsElementHydrate = Boolean(
    (globalThis as Record<string, unknown>)['__LYNX_SSR_HYDRATE__'],
  );
  const existingPage = isBtsElementHydrate ? __GetPageElement() : undefined;
  if (existingPage) {
    setupPage(existingPage);
    // Install first-screen interactions without rendering the app on MTS.
    // BTS still owns the SnapshotInstance tree.
    bindServerMainThread(existingPage);
    setPendingBtsElementHydration(true);
    if (__FIRST_SCREEN_SYNC_TIMING__ === 'immediately') {
      syncFirstScreen();
    } else {
      onFirstScreenTreeReady();
    }
    return;
  }

  setupPage(__CreatePage('0', 0));
  (__root as SnapshotInstance).ensureElements();

  renderMainThread();

  // always call this before `__FlushElementTree`
  // (There is an implicit `__FlushElementTree` in `renderPage`)
  __pendingListUpdates.flush();
  applyRefQueue();

  if (__FIRST_SCREEN_SYNC_TIMING__ === 'immediately') {
    syncFirstScreen();
  } else {
    // `jsReady` / `manual`: the tree is ready, but the sync waits for the
    // `rLynxFirstScreenSyncReady` signal.
    onFirstScreenTreeReady();
  }
}

function updatePage(
  data: Readonly<Record<string, unknown>> | undefined,
  options: Readonly<MTSUpdateOptions>,
): void {
  applyUpdatePageData(data, options);

  let flushOptions: Readonly<MTSFlushOptions> = options;
  if (!firstScreenSync.isSynced) {
    if (__FIRST_SCREEN_SYNC_TIMING__ === 'manual') {
      // a `markFirstScreenSyncReady` call during the re-render below must not
      // sync the half-rendered tree; it is deferred to `onFirstScreenTreeReady`
      resetFirstScreenTreeReady();
    }

    const oldRoot = __root;
    setRoot(new SnapshotInstance('root'));
    __root.__jsx = oldRoot.__jsx;

    markMainThreadTiming(options?.pipelineOptions, 'updateDiffVdomStart');

    __pendingListUpdates.clearAttachedLists();
    renderMainThread();
    // As said by codename `firstScreenEventIdSwap`, this swap will only be used for event remap,
    // because ref & unref cause by previous render will be ignored
    hydrate(
      oldRoot as SnapshotInstance,
      __root as SnapshotInstance,
      { skipUnRef: true, swap: firstScreenSync.eventIdSwap },
    );

    // always call this before `__FlushElementTree`
    __pendingListUpdates.flush();
    applyRefQueue();

    if (__FIRST_SCREEN_SYNC_TIMING__ === 'manual') {
      onFirstScreenTreeReady();
    }

    flushOptions = { ...options, triggerDataUpdated: true };
    markMainThreadTiming(options?.pipelineOptions, 'updateDiffVdomEnd');

    if (typeof lepusng_gc === 'function') {
      lepusng_gc();
    }
  }

  flushElementTree(flushOptions);
}

function updateGlobalProps(_data: unknown, options?: Readonly<MTSFlushContext>): void {
  flushElementTree(options);
}

/**
 * @internal
 */
export { injectCalledByNative };
