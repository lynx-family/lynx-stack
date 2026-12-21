// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Rpc } from '@lynx-js/web-worker-rpc';
import { createBackgroundLynx } from './createBackgroundLynx.js';
import { createNativeApp } from './createNativeApp.js';
import { registerDisposeHandler } from './crossThreadHandlers/registerDisposeHandler.js';
import {
  BackgroundThreadStartEndpoint,
  runMarkupScriptEndpoint,
} from '../../endpoints.js';
import { createNapiLoader } from './createNapiLoader.js';
import { createTimingSystem } from './createTimingSystem.js';
import type { BundleInitReturnObj } from '../../../types/index.js';
import type { WorkerStartMessage } from '../../../types/WorkerStartMessage.js';

export function startBackgroundThread(
  startMessage: WorkerStartMessage,
): void {
  const {
    mainThreadMessagePort,
    napiModulesMap,
    nativeModulesMap,
    nativeModulesInitData,
    initData,
    globalProps,
    customSections,
    cardType,
    entryTemplateUrl,
    isProfiling,
  } = startMessage;
  const mainThreadPort = mainThreadMessagePort;
  const mainThreadRpc = new Rpc(mainThreadPort, 'bg-to-main');
  const timingSystem = createTimingSystem(mainThreadRpc, mainThreadRpc);
  timingSystem.markTimingInternal('load_core_start');
  const nativeApp = createNativeApp(
    mainThreadRpc,
    timingSystem,
    nativeModulesMap,
    entryTemplateUrl,
    cardType,
    isProfiling,
    nativeModulesInitData,
  );
  const lynxCore = import(
    /* webpackChunkName: "lynx-core-chunk" */
    '@lynx-js/lynx-core/web'
  );
  const napiLoader = createNapiLoader(
    mainThreadRpc,
    napiModulesMap,
  );
  Promise.all([lynxCore, nativeApp, napiLoader]).then(
    ([lynxCore, nativeApp, napiLoader]) => {
      timingSystem.markTimingInternal('load_core_end');
      const { nativeLynx, dispose } = createBackgroundLynx(
        globalProps,
        customSections,
        nativeApp,
        mainThreadRpc,
      );
      const {
        loadCard,
        destroyCard,
        callDestroyLifetimeFun,
        nativeGlobal,
        loadDynamicComponent,
      } = lynxCore;
      // @lynx-js/lynx-core >= 0.1.3 will export nativeGlobal and loadDynamicComponent
      if (nativeGlobal && loadDynamicComponent) {
        nativeGlobal.loadDynamicComponent = loadDynamicComponent;
      }
      mainThreadRpc.registerHandler(
        BackgroundThreadStartEndpoint,
        () => {
          // Only started cards are disposed, which removes the loader again.
          (globalThis as any)['napiLoaderOnRT' + nativeApp.id] = napiLoader;
          loadCard(nativeApp, {
            initData,
            cardType,
            // @ts-ignore
            updateData: initData,
          }, nativeLynx);
        },
      );
      // Serialize default scripts on this card without blocking other cards
      // sharing the worker. Async loads only wait for preceding defaults.
      let disposed = false;
      let pending = Promise.resolve();
      const run = async (source: string, isAsync: boolean) => {
        if (disposed) return;
        const script = await new Promise<BundleInitReturnObj>(
          (resolve, reject) => {
            nativeApp.loadScriptAsync(source, (error, chunk) => {
              if (chunk) resolve(chunk);
              else reject(new Error(error ?? 'Missing script'));
            });
          },
        );
        // An async completion cannot interrupt a default script's load.
        if (isAsync) await pending;
        if (!disposed && nativeApp.tt) script.init({ tt: nativeApp.tt });
      };
      mainThreadRpc.registerHandler(
        runMarkupScriptEndpoint,
        (source, isAsync) => {
          const task = pending.then(() => run(source, isAsync)).catch(error => {
            console.error('[lynx-web] Failed to run', source, error);
          });
          if (!isAsync) pending = task;
        },
      );
      registerDisposeHandler(
        mainThreadRpc,
        nativeApp,
        destroyCard,
        callDestroyLifetimeFun,
        () => {
          disposed = true;
          dispose();
        },
      );
    },
  );
}
