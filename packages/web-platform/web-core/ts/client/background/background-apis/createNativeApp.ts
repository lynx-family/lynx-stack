// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { Rpc } from '@lynx-js/web-worker-rpc';
import type {
  Cloneable,
  II18nResource,
  NativeApp,
  NativeModulesInitData,
  NativeModulesMap,
} from '../../../types/index.js';
import {
  callLepusMethodEndpoint,
  dispatchIntersectionObserverEventEndpoint,
  setNativePropsEndpoint,
  triggerComponentEventEndpoint,
  selectComponentEndpoint,
  reportErrorEndpoint,
  queryComponentEndpoint,
  updateBTSChunkEndpoint,
} from '../../endpoints.js';
import { createInvokeUIMethod } from './crossThreadHandlers/createInvokeUIMethod.js';
import { registerPublicComponentEventHandler } from './crossThreadHandlers/registerPublicComponentEventHandler.js';
import { createNativeModules } from './createNativeModules.js';
import { registerUpdateDataHandler } from './crossThreadHandlers/registerUpdateDataHandler.js';
import { registerPublishEventHandler } from './crossThreadHandlers/registerPublishEventHandler.js';
import { createPerformanceApis } from './createPerformanceApis.js';
import { registerSendGlobalEventHandler } from './crossThreadHandlers/registerSendGlobalEvent.js';
import { createJSObjectDestructionObserver } from './crossThreadHandlers/createJSObjectDestructionObserver.js';
import type { TimingSystem } from './createTimingSystem.js';
import { registerUpdateGlobalPropsHandler } from './crossThreadHandlers/registerUpdateGlobalPropsHandler.js';
import { registerUpdateI18nResource } from './crossThreadHandlers/registerUpdateI18nResource.js';
import { createGetPathInfo } from './crossThreadHandlers/createGetPathInfo.js';
import { createGetFields } from './crossThreadHandlers/createGetFields.js';
import { createAnimationFrame } from './createAnimationFrame.js';
import { createChunkLoading } from './createChunkLoading.js';
import { installCanvasBindings } from './canvasBindings.js';
import { createFetchWithEvent } from './createFetchWithEvent.js';
import type { LynxCrossThreadContext } from '../../LynxCrossThreadContext.js';

let nativeAppCount = 0;
const sharedData: Record<string, unknown> = {};
class I18nResource implements II18nResource {
  data?: Cloneable;
  constructor(data?: Cloneable) {
    this.data = data;
  }
  setData(data: Cloneable) {
    this.data = data;
  }
}
export async function createNativeApp(
  mainThreadRpc: Rpc,
  timingSystem: TimingSystem,
  nativeModulesMap: NativeModulesMap,
  entryTemplateUrl: string,
  cardType: string,
  isProfiling = false,
  nativeModulesInitData?: NativeModulesInitData,
): Promise<NativeApp> {
  const performanceApis = createPerformanceApis(
    timingSystem,
    isProfiling,
  );
  const callLepusMethod = mainThreadRpc.createCallbackify(
    callLepusMethodEndpoint,
    2,
  );
  const setNativeProps = mainThreadRpc.createCall(setNativePropsEndpoint);
  const triggerComponentEvent = mainThreadRpc.createCall(
    triggerComponentEventEndpoint,
  );
  const selectComponent = mainThreadRpc.createCallbackify(
    selectComponentEndpoint,
    3,
  );
  const queryComponent = mainThreadRpc.createCall(
    queryComponentEndpoint,
  );
  const reportError = mainThreadRpc.createCall(reportErrorEndpoint);
  const fetchResource = createFetchWithEvent(mainThreadRpc);
  const { templateCache, loadScript, loadScriptAsync, readScript } =
    createChunkLoading(
      entryTemplateUrl,
      cardType,
      fetchResource,
      (lynx) => installCanvasBindings(lynx, fetchResource, mainThreadRpc),
    );

  mainThreadRpc.registerHandler(
    updateBTSChunkEndpoint,
    (url, btsChunkUrls) => {
      templateCache.set(url, btsChunkUrls);
    },
  );
  const i18nResource = new I18nResource();
  let release = '';
  const nativeApp: NativeApp = {
    id: (nativeAppCount++).toString(),
    ...performanceApis,
    setTimeout: setTimeout,
    setInterval: setInterval,
    clearTimeout: clearTimeout,
    clearInterval: clearInterval,
    nativeModuleProxy: await createNativeModules(
      mainThreadRpc,
      mainThreadRpc,
      nativeModulesMap,
      nativeModulesInitData,
    ),
    readScript,
    loadScriptAsync,
    loadScript,
    ...createAnimationFrame(mainThreadRpc),
    callLepusMethod,
    setNativeProps,
    getPathInfo: createGetPathInfo(mainThreadRpc),
    getFields: createGetFields(mainThreadRpc),
    invokeUIMethod: createInvokeUIMethod(mainThreadRpc),
    tt: null,
    setCard(tt) {
      registerPublicComponentEventHandler(
        mainThreadRpc,
        tt,
      );
      registerPublishEventHandler(
        mainThreadRpc,
        tt,
      );
      registerUpdateDataHandler(
        mainThreadRpc,
        tt,
      );
      registerSendGlobalEventHandler(
        mainThreadRpc,
        tt,
      );
      registerUpdateGlobalPropsHandler(mainThreadRpc, tt);
      registerUpdateI18nResource(
        mainThreadRpc,
        i18nResource,
        tt,
      );
      timingSystem.registerGlobalEmitter(tt.GlobalEventEmitter);
      // Development runtimes read the entry of a chunk from
      // `lynx.__chunk_entries__`, as the CSS hot update of
      // `@lynx-js/css-extract-webpack-plugin` does. The runtime wrapper of a
      // native bundle creates it; a web bundle has none, so the entry of every
      // chunk is unknown here.
      tt.lynx.__chunk_entries__ ??= {};
      (tt.lynx.getCoreContext() as LynxCrossThreadContext).__start();
      (tt.lynx.getDevtool() as LynxCrossThreadContext).__start();
      nativeApp.tt = tt;
    },
    triggerComponentEvent,
    selectComponent,
    createJSObjectDestructionObserver: createJSObjectDestructionObserver(),
    setSharedData<T>(dataKey: string, dataVal: T) {
      sharedData[dataKey] = dataVal;
    },
    getSharedData<T>(dataKey: string): T | undefined {
      return sharedData[dataKey] as T | undefined;
    },
    i18nResource,
    reportException: (err: Error, _: unknown) => reportError(err, _, release),
    __SetSourceMapRelease: (err: Error) => release = err.message,
    __GetSourceMapRelease: (_url: string) => release,
    queryComponent: (source, callback) => {
      queryComponent(source).then(res => {
        callback?.(res);
      });
    },
  };
  mainThreadRpc.registerHandler(
    dispatchIntersectionObserverEventEndpoint,
    (observerId, callbackId, payload) => {
      nativeApp.tt?.onIntersectionObserverEvent(
        observerId,
        callbackId,
        payload,
      );
    },
  );
  return nativeApp;
}
