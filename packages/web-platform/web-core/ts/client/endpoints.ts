// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * The RPC endpoints between the background thread worker and the page that
 * starts it, with the types of their payloads.
 *
 * @packageDocumentation
 */

import { createRpcEndpoint } from '@lynx-js/web-worker-rpc';
import type {
  Cloneable,
  CloneableObject,
  LynxCrossThreadEvent,
  InvokeCallbackRes,
  FieldsCallbackRes,
  ElementAnimationOptions,
  ElementSetPropertyOptions,
  ExternalBundleResponse,
  ContextCrossThreadEvent,
  LynxIntersectionObserverCommand,
  LynxIntersectionObserverEntry,
  UpdateDataOptions,
  TimingEntry,
  FetchEventResult,
} from '../types/index.js';
import type { IdentifierType } from '../constants.js';

export type {
  Cloneable,
  CloneableObject,
  LynxCrossThreadEvent,
  InvokeCallbackRes,
  FieldsCallbackRes,
  ElementAnimationOptions,
  ElementSetPropertyOptions,
  ExternalBundleResponse,
  ContextCrossThreadEvent,
  LynxIntersectionObserverCommand,
  LynxIntersectionObserverEntry,
  UpdateDataOptions,
  TimingEntry,
  FetchEventResult,
  WorkerStartMessage,
} from '../types/index.js';
export type { IdentifierType } from '../constants.js';

export const publicComponentEventEndpoint = createRpcEndpoint<
  [componentId: string, hname: string, LynxCrossThreadEvent],
  void
>('publicComponentEvent', false, false);

export const publishEventEndpoint = createRpcEndpoint<
  [string, LynxCrossThreadEvent],
  void
>('publishEvent', false, false);

export const switchExposureServiceEndpoint = createRpcEndpoint<
  [boolean, boolean],
  void
>(
  'switchExposureServiceEndpoint',
  false,
  false,
);

export const intersectionObserverCommandEndpoint = createRpcEndpoint<
  [LynxIntersectionObserverCommand],
  void
>('intersectionObserverCommand', false, false);

export const dispatchIntersectionObserverEventEndpoint = createRpcEndpoint<
  [
    observerId: number,
    callbackId: number,
    payload: LynxIntersectionObserverEntry,
  ],
  void
>('dispatchIntersectionObserverEvent', false, false);

export const updateDataEndpoint = createRpcEndpoint<
  [Cloneable, UpdateDataOptions | undefined],
  void
>('updateData', false, true);

export const sendGlobalEventEndpoint = createRpcEndpoint<
  [string, Cloneable[] | undefined],
  void
>('sendGlobalEventEndpoint', false, false);

export const disposeEndpoint = createRpcEndpoint<
  [],
  void
>('dispose', false, true);

export const BackgroundThreadStartEndpoint = createRpcEndpoint<[], void>(
  'start',
  false,
  true,
);

/**
 * Resolves in the next animation frame, with its time since the Unix epoch.
 */
export const requestAnimationFrameEndpoint = createRpcEndpoint<[], number>(
  'requestAnimationFrame',
  false,
  true,
);

/**
 * Error message, info
 */
export const reportErrorEndpoint = createRpcEndpoint<
  [Error, unknown, string],
  void
>('reportError', false, false);

export const callLepusMethodEndpoint = createRpcEndpoint<
  [name: string, data: unknown],
  unknown
>('callLepusMethod', false, true);

export const invokeUIMethodEndpoint = createRpcEndpoint<
  [
    type: IdentifierType,
    identifier: string,
    component_id: string,
    method: string,
    params: object,
    root_unique_id: number | undefined,
  ],
  InvokeCallbackRes
>('__invokeUIMethod', false, true);

export const setNativePropsEndpoint = createRpcEndpoint<
  [
    type: IdentifierType,
    identifier: string,
    component_id: string,
    first_only: boolean,
    native_props: object,
    root_unique_id: number | undefined,
  ],
  void
>('__setNativeProps', false, true);

export const getPathInfoEndpoint = createRpcEndpoint<
  [
    type: IdentifierType,
    identifier: string,
    component_id: string,
    first_only: boolean,
    root_unique_id?: number | undefined,
  ],
  InvokeCallbackRes
>('__getPathInfo', false, true);

export const getFieldsEndpoint = createRpcEndpoint<
  [
    type: IdentifierType,
    identifier: string,
    component_id: string,
    first_only: boolean,
    fields: string[],
    root_unique_id: number | undefined,
  ],
  FieldsCallbackRes
>('__getFields', false, true);

export const nativeModulesCallEndpoint = createRpcEndpoint<
  [name: string, data: Cloneable, moduleName: string],
  any
>('nativeModulesCall', false, true);

export const napiModulesCallEndpoint = createRpcEndpoint<
  [name: string, data: Cloneable, moduleName: string],
  any
>('napiModulesCall', false, true, true);

export const getCustomSectionsEndpoint = createRpcEndpoint<
  [string],
  Cloneable
>('getCustomSections', false, true);

export const markTimingEndpoint = createRpcEndpoint<
  [TimingEntry[]],
  void
>('markTiming', false, false);

export const postTimingFlagsEndpoint = createRpcEndpoint<
  [
    timingFlags: string[],
    pipelineId: string | undefined,
  ],
  void
>('postTimingFlags', false, false);

export const triggerComponentEventEndpoint = createRpcEndpoint<
  [
    id: string,
    params: {
      eventDetail: CloneableObject;
      eventOption: CloneableObject;
      componentId: string;
    },
  ],
  void
>('__triggerComponentEvent', false, false);

export const selectComponentEndpoint = createRpcEndpoint<
  [
    componentId: string,
    idSelector: string,
    single: boolean,
  ],
  void
>('__selectComponent', false, true);

export const dispatchLynxViewEventEndpoint = createRpcEndpoint<
  [
    eventType: string,
    detail: CloneableObject,
  ],
  void
>('dispatchLynxViewEvent', false, false);

export const dispatchNapiModuleEndpoint = createRpcEndpoint<
  [data: Cloneable],
  void
>('dispatchNapiModule', false, false);

export const dispatchNativeModuleEventEndpoint = createRpcEndpoint<
  [moduleName: string, data: unknown],
  void
>('dispatchNativeModuleEvent', false, false);
export const dispatchCoreContextOnBackgroundEndpoint = createRpcEndpoint<
  [{
    type: string;
    data: Cloneable;
  }],
  void
>('dispatchCoreContextOnBackground', false, false);

export const dispatchJSContextOnMainThreadEndpoint = createRpcEndpoint<
  [{
    type: string;
    data: Cloneable;
  }],
  void
>('dispatchJSContextOnMainThread', false, false);

export const dispatchDevtoolEventOnBackgroundEndpoint = createRpcEndpoint<
  [ContextCrossThreadEvent],
  void
>('dispatchDevtoolEventOnBackground', false, false);

export const dispatchDevtoolEventOnMainThreadEndpoint = createRpcEndpoint<
  [ContextCrossThreadEvent],
  void
>('dispatchDevtoolEventOnMainThread', false, false);

export const triggerElementMethodEndpoint = createRpcEndpoint<
  | [
    method: 'animate',
    id: string,
    options: ElementAnimationOptions,
  ]
  | [
    method: 'setProperty',
    id: string,
    options: ElementSetPropertyOptions,
  ],
  void
>('__triggerElementMethod', false, false);

export const updateGlobalPropsEndpoint = createRpcEndpoint<
  [Cloneable],
  void
>('updateGlobalProps', false, false);

export const updateI18nResourcesEndpoint = createRpcEndpoint<
  [Cloneable],
  void
>('updateI18nResources', false, false);

export const dispatchI18nResourceEndpoint = createRpcEndpoint<
  [Cloneable],
  void
>('dispatchI18nResource', false, false);

export const queryComponentEndpoint = createRpcEndpoint<
  [string],
  { code: number; detail: { schema: string } }
>('queryComponent', false, true);

/**
 * Fetch + decode + cache an external `.lynx.bundle` on the main thread for a
 * background-thread `lynx.fetchBundle` call. The handler also registers the
 * bundle's raw JS sections with the worker (via {@link updateBTSChunkEndpoint})
 * so the bts `lynx.loadScript` can load them through the shared chunk loader.
 */
export const fetchExternalBundleEndpoint = createRpcEndpoint<
  [url: string],
  ExternalBundleResponse
>('fetchExternalBundle', false, true);

/**
 * Fires the `fetch` event of the view for a resource the background thread is
 * about to fetch. A response given to `respondWith()` comes back with its body
 * transferred, so the background thread reads it; without one the background
 * thread fetches the url itself.
 */
export const dispatchFetchEventEndpoint = createRpcEndpoint<
  [url: string],
  FetchEventResult
>('dispatchFetchEvent', false, true, true);

export const runMarkupScriptEndpoint = createRpcEndpoint<
  [source: string, async: boolean],
  void
>('runMarkupScript', false, false);

export const updateBTSChunkEndpoint = createRpcEndpoint<
  [/** url */ string, Record<string, string>],
  void
>('updateBTSChunkEndpoint', false, true);

export const reloadEndpoint = createRpcEndpoint<
  [],
  void
>('reload', false, false);
