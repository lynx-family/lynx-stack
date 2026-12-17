// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  dispatchCoreContextOnBackgroundEndpoint,
  dispatchDevtoolEventOnBackgroundEndpoint,
  dispatchDevtoolEventOnMainThreadEndpoint,
  dispatchJSContextOnMainThreadEndpoint,
  fetchExternalBundleEndpoint,
  reloadEndpoint,
} from '../../endpoints.js';
import type { Rpc } from '@lynx-js/web-worker-rpc';
import { createGetCustomSection } from './crossThreadHandlers/createGetCustomSection.js';
import { createElement } from './createElement.js';
import type {
  Cloneable,
  FetchBundleOptions,
  NativeApp,
} from '../../../types/index.js';
import { LynxCrossThreadContext } from '../../LynxCrossThreadContext.js';
import { LynxLocalContext } from '../../LynxLocalContext.js';
import {
  disposeHostContexts,
  LynxEngineContextImpl,
} from '../../mainthread/LynxEngineContext.js';

const PREPARE_LAZY_BUNDLE_MTS = 'rLynxPrepareLazyBundleMTS';

export function createBackgroundLynx(
  globalProps: Cloneable,
  customSections: Record<string, Cloneable>,
  nativeApp: NativeApp,
  mainThreadRpc: Rpc,
) {
  const engineContext = new LynxEngineContextImpl();
  const nativeContext = new LynxEngineContextImpl('NATIVECONTEXT');
  const jsContext = new LynxLocalContext('JSContext');
  const coreContext = new LynxCrossThreadContext({
    rpc: mainThreadRpc,
    receiveEventEndpoint: dispatchCoreContextOnBackgroundEndpoint,
    sendEventEndpoint: dispatchJSContextOnMainThreadEndpoint,
  });
  const devtoolContext = new LynxCrossThreadContext({
    rpc: mainThreadRpc,
    receiveEventEndpoint: dispatchDevtoolEventOnBackgroundEndpoint,
    sendEventEndpoint: dispatchDevtoolEventOnMainThreadEndpoint,
  });
  const fetchExternalBundle = mainThreadRpc.createCall(
    fetchExternalBundleEndpoint,
  );
  interface LazyBundle {
    exports: unknown;
    preparations: Map<string | undefined, Promise<unknown>>;
  }
  const lazyBundleLoads = new Map<string, Promise<LazyBundle>>();
  const evaluateLazyBundle = (source: string): Promise<LazyBundle> => {
    const cached = lazyBundleLoads.get(source);
    if (cached) {
      return cached;
    }
    const pending = Promise.resolve(
      fetchExternalBundle(source, { isLazyBundle: true }),
    ).then(
      response => {
        if (response.code !== 0) {
          const error = new Error(
            `Lazy bundle load failed, schema: ${source}`,
          );
          error.cause = response.errorMsg;
          throw error;
        }
        const runtimeLynx = nativeApp.tt?.lynx;
        if (!runtimeLynx?.loadScript) {
          throw new Error('lynx.loadScript is unavailable');
        }
        const runtimeGlobal = globalThis as {
          globDynamicComponentEntry?: string;
        };
        const previousEntry = runtimeGlobal.globDynamicComponentEntry;
        runtimeGlobal.globDynamicComponentEntry = source;
        let exports: unknown;
        try {
          exports = runtimeLynx.loadScript('background', {
            bundleName: response.url,
          });
        } finally {
          runtimeGlobal.globDynamicComponentEntry = previousEntry;
        }
        return {
          exports,
          preparations: new Map<string | undefined, Promise<unknown>>(),
        };
      },
    );
    const retryable = pending.catch(error => {
      if (lazyBundleLoads.get(source) === retryable) {
        lazyBundleLoads.delete(source);
      }
      throw error;
    });
    lazyBundleLoads.set(source, retryable);
    return retryable;
  };
  const loadLazyBundle = (
    source: string,
    _mode?: 'sync' | 'async',
    host?: string,
  ): Promise<unknown> =>
    evaluateLazyBundle(source).then(bundle => {
      const cached = bundle.preparations.get(host);
      if (cached) return cached;
      const pending = new Promise((resolve, reject) => {
        const payload = host === undefined
          ? { url: source }
          : { url: source, host };
        nativeApp.callLepusMethod(
          PREPARE_LAZY_BUNDLE_MTS,
          payload,
          result => {
            const response = result as
              | { code?: number; errorMsg?: string }
              | null
              | undefined;
            if (response?.code === -1) {
              reject(
                new Error(
                  response.errorMsg ?? 'Lazy bundle preparation failed',
                ),
              );
            } else {
              // Older runtimes acknowledge successful preparation with void.
              resolve(bundle.exports);
            }
          },
        );
      });
      const retryable = pending.catch(error => {
        if (bundle.preparations.get(host) === retryable) {
          bundle.preparations.delete(host);
        }
        throw error;
      });
      bundle.preparations.set(host, retryable);
      return retryable;
    });
  const nativeLynx = {
    __globalProps: globalProps,
    getJSModule(_moduleName: string): any {
    },
    getNativeApp(): NativeApp {
      return nativeApp;
    },
    getCoreContext() {
      return coreContext;
    },
    getJSContext() {
      return jsContext;
    },
    getEngine() {
      return engineContext.source;
    },
    getNative() {
      return nativeContext.source;
    },
    getDevtool() {
      return devtoolContext;
    },
    getCustomSectionSync(key: string) {
      return customSections[key];
    },
    getCustomSection: createGetCustomSection(
      mainThreadRpc,
      customSections,
    ),
    queueMicrotask: (callback: () => void) => {
      queueMicrotask(callback);
    },
    createElement(_: string, id: string) {
      return createElement(id, mainThreadRpc);
    },
    getI18nResource: () => nativeApp.i18nResource.data,
    QueryComponent: (
      source: string,
      callback: (
        ret: { __hasReady: boolean } | {
          code: number;
          detail?: { schema: string };
        },
      ) => void,
    ) => nativeApp.queryComponent(source, callback),
    reload: () => {
      mainThreadRpc.invoke(reloadEndpoint, []);
    },
    fetchBundle(url: string, options?: FetchBundleOptions) {
      return fetchExternalBundle(url, options);
    },
    loadLazyBundle,
    loadScript(sectionPath: string, options: { bundleName: string }) {
      // `fetchBundle` registered the bundle's raw sections with the worker as
      // bts chunks (updateBTSChunk -> templateCache); hand the section's init
      // object to lynx-core (>= 0.1.4), which runs `_$executeInit` and caches
      // the resulting exports.
      return nativeApp.loadScript(sectionPath, options.bundleName);
    },
  };
  return {
    nativeLynx,
    dispose: () => {
      disposeHostContexts(engineContext, nativeContext);
      jsContext.dispose();
    },
  };
}
