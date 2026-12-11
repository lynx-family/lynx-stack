/*
 * Copyright 2025 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */

import type {
  FetchBundleOptions,
  MainThreadGlobalAPIs,
  MainThreadLynx,
} from '../../types/index.js';
import { getExecutionSourceURL } from '../executionSourceURL.js';
import type { LynxViewInstance } from './LynxViewInstance.js';
import { createMainThreadLynxPerformance } from './createMainThreadLynxPerformance.js';

function createMainThreadLynx(
  lynxViewInstance: LynxViewInstance,
): MainThreadLynx {
  const requestAnimationFrameBrowserImpl = requestAnimationFrame;
  const cancelAnimationFrameBrowserImpl = cancelAnimationFrame;
  const setTimeoutBrowserImpl = setTimeout;
  const clearTimeoutBrowserImpl = clearTimeout;
  const setIntervalBrowserImpl = setInterval;
  const clearIntervalBrowserImpl = clearInterval;
  return {
    module(name) {
      return lynxViewInstance.parentDom.mainThreadModules?.[name];
    },
    performance: createMainThreadLynxPerformance(
      lynxViewInstance.backgroundThread.markTiming.bind(
        lynxViewInstance.backgroundThread,
      ),
      lynxViewInstance.isProfiling,
    ),
    getJSContext() {
      return lynxViewInstance.backgroundThread.jsContext;
    },
    getCoreContext() {
      return lynxViewInstance.coreContext;
    },
    getEngine() {
      return lynxViewInstance.engineContext.source;
    },
    getNative() {
      return lynxViewInstance.nativeContext.source;
    },
    getDevtool() {
      return {
        // A web bundle keeps one style sheet per entry, and the CSS hot
        // update bundle holds all the CSS of its template, so the whole
        // entry is replaced whatever `cssId` is.
        replaceStyleSheetByIdWithBase64(_cssId, base64Bundle, entry) {
          lynxViewInstance.replaceStyleSheetWithBase64(base64Bundle, entry);
        },
      };
    },
    requestAnimationFrame(cb: FrameRequestCallback) {
      return requestAnimationFrameBrowserImpl(cb);
    },
    cancelAnimationFrame(handler: number) {
      return cancelAnimationFrameBrowserImpl(handler);
    },
    __globalProps: lynxViewInstance.globalprops,
    getCustomSectionSync(key: string) {
      return (lynxViewInstance.template?.customSections as any)?.[key]
        ?.content;
    },
    markPipelineTiming: lynxViewInstance.backgroundThread.markTiming.bind(
      lynxViewInstance.backgroundThread,
    ),
    SystemInfo: lynxViewInstance.systemInfo,
    setTimeout: setTimeoutBrowserImpl,
    clearTimeout: clearTimeoutBrowserImpl,
    setInterval: setIntervalBrowserImpl,
    clearInterval: clearIntervalBrowserImpl,
    fetchBundle(url: string, options?: FetchBundleOptions) {
      return lynxViewInstance.loadExternalBundle(url, options);
    },
    loadLazyBundle(source: string) {
      return lynxViewInstance.queryComponent(source);
    },
    loadScript(sectionPath: string, options: { bundleName: string }) {
      // An external bundle's mts chunk rides the `lepusCode` section: the decode
      // worker already wrapped it (with a `module`/`exports` env) into a blob
      // url registered under `lepusCodeUrls`. Evaluate it in the mts iframe
      // realm; `loadScriptSync` returns its `module.exports`.
      const blobUrl = lynxViewInstance.lepusCodeUrls.get(options.bundleName)
        ?.[sectionPath];
      if (blobUrl === undefined) {
        throw new Error(
          `lynx.loadScript: section "${sectionPath}" not found in bundle ${options.bundleName}`,
        );
      }
      return lynxViewInstance.mtsRealm!.loadScriptSync(
        blobUrl,
        lynxViewInstance.getBundleSourceURL(options.bundleName),
      );
    },
  };
}

export function createMainThreadGlobalAPIs(
  lynxViewInstance: LynxViewInstance,
): MainThreadGlobalAPIs {
  let releaseSetting = '';
  return {
    __globalProps: lynxViewInstance.globalprops,
    SystemInfo: lynxViewInstance.systemInfo,
    lynx: createMainThreadLynx(
      lynxViewInstance,
    ),
    __OnLifecycleEvent: (data) => {
      lynxViewInstance.backgroundThread.jsContext.dispatchEvent({
        type: '__OnLifecycleEvent',
        data,
      });
    },
    __LoadLepusChunk: (
      path,
      config?: { dynamicComponentEntry?: string; chunkType?: number },
    ) => {
      try {
        let entryUrl = config?.dynamicComponentEntry;
        if (!entryUrl || entryUrl === '__Card__') {
          entryUrl = lynxViewInstance.templateUrl;
        }
        const chunkURL = lynxViewInstance.lepusCodeUrls.get(entryUrl)?.[path];
        if (chunkURL === undefined) {
          lynxViewInstance.mtsRealm!.loadScriptSync(path);
        } else {
          lynxViewInstance.mtsRealm!.loadScriptSync(
            chunkURL,
            getExecutionSourceURL(
              lynxViewInstance.getBundleSourceURL(entryUrl),
              path,
            ),
          );
        }
        return true;
      } catch (e) {
        console.error(`failed to load lepus chunk ${path}`, e);
        return false;
      }
    },
    _AddEventListener: () => {}, // no-op for main thread
    _ReportError: (err, _) => {
      lynxViewInstance.reportError?.(err, releaseSetting, 'lepus.js');
    },
    _SetSourceMapRelease: (errInfo) => releaseSetting = errInfo?.release,
    _I18nResourceTranslation: lynxViewInstance.i18nManager
      ._I18nResourceTranslation.bind(
        lynxViewInstance.i18nManager,
      ),
    __QueryComponent: (url: string, callback) => {
      lynxViewInstance.queryComponent(url).then((lepusRootChunkExport) => {
        callback?.({
          code: 0,
          data: {
            url,
            evalResult: lepusRootChunkExport,
          },
        });
      });
      return null;
    },
  };
}
