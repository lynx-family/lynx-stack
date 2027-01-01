// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What a card answers its background thread (BTS), one handler for each
// endpoint web-core's Worker calls (`@lynx-js/web-core/endpoints`).
//
// web-core's own handlers work on the DOM of its main thread, which this
// runtime does not have: the tree is the engine's, behind the main-thread
// script realm. So a handler calls the realm (`BackgroundRequests` of
// `@lynx-js/web-core-wasm-builtins`), whose answers have the shape of web-core's
// handlers, or, for what needs the `LynxViewElement` element, asks the page
// (`PageRequests` in `protocol.ts`), or is this Worker's own: the containers and
// the animation frames.
//
// The `Rpc` logs what a handler throws and rejects the Worker's promise. It can
// not do so for an endpoint without a reply, so what a call of those throws is
// logged here (`run`).
//
// The answers of the queries leave in the order of the queries, as web-core's
// do: a card may show or count them as they come. Here a rectangle is asked of
// the page and a query that finds nothing is answered at once, so an answer
// waits for those before it.
//
// A query of a card whose engine has failed, or that is closed, has no value
// from the realm and is answered with web-core's `ErrorCode.UNKNOWN`.
//
// `requestAnimationFrame` is asked only where the BTS has none of its own, in a
// `SharedWorker`.
//
// Not handled: `markTiming` and `postTimingFlags`, the legacy timing API, which
// this runtime does not have, and `getCustomSections`, which web-core does not
// handle either.

import {
  callLepusMethodEndpoint,
  dispatchCoreContextOnBackgroundEndpoint,
  dispatchDevtoolEventOnMainThreadEndpoint,
  dispatchFetchEventEndpoint,
  dispatchJSContextOnMainThreadEndpoint,
  dispatchLynxViewEventEndpoint,
  fetchExternalBundleEndpoint,
  getFieldsEndpoint,
  getPathInfoEndpoint,
  intersectionObserverCommandEndpoint,
  invokeUIMethodEndpoint,
  napiModulesCallEndpoint,
  nativeModulesCallEndpoint,
  queryComponentEndpoint,
  reloadEndpoint,
  reportErrorEndpoint,
  requestAnimationFrameEndpoint,
  selectComponentEndpoint,
  setNativePropsEndpoint,
  switchExposureServiceEndpoint,
  triggerComponentEventEndpoint,
  triggerElementMethodEndpoint,
} from '@lynx-js/web-core/endpoints';
import type {
  FetchEventResult,
  FieldsCallbackRes,
  InvokeCallbackRes,
} from '@lynx-js/web-core/endpoints';
import type {
  ElementMethodCall,
  NodeSelection,
} from '@lynx-js/web-core-wasm-builtins';
import type { Rpc } from '@lynx-js/web-worker-rpc';

import type { CardCalls, CardProgram } from '../engine-realm/card-host.js';
import type { PageRequests } from '../runtime/protocol.js';
import type { Containers } from './containers.js';

/** What the handlers work on. */
export interface BackgroundHost {
  /** Makes a call into the card's main-thread script, in its turn. */
  readonly request: CardProgram['request'];
  /** Asks the page and waits for its answer. */
  ask<Call extends keyof PageRequests>(
    call: Call,
    ...args: Parameters<PageRequests[Call]>
  ): Promise<ReturnType<PageRequests[Call]>>;
  /** Has the page do something, in the order of the card's other messages. */
  tell<Call extends keyof PageRequests>(
    call: Call,
    ...args: Parameters<PageRequests[Call]>
  ): void;
  /** Settles in the next animation frame, with its time since the Unix epoch. */
  frame(): Promise<number>;
  readonly containers: Containers;
}

/** web-core's `ErrorCode.UNKNOWN`. */
const UNKNOWN = 1;

/** Registers every handler; the card's background thread is told to start right after. */
export function registerHandlers(rpc: Rpc, host: BackgroundHost): void {
  const { request, ask, tell, containers } = host;

  /** `request` for a call nobody waits for. */
  const run = <Call extends keyof CardCalls>(
    call: Call,
    ...args: Parameters<CardCalls[Call]>
  ): void => {
    request(call, ...args).catch((error: unknown) => {
      console.error(error);
    });
  };

  rpc.registerHandler(
    callLepusMethodEndpoint,
    (name, data) => request('callLepusMethod', name, data),
  );
  rpc.registerHandler(dispatchJSContextOnMainThreadEndpoint, (event) => {
    run('receiveContextEvent', event);
  });
  rpc.registerHandler(reportErrorEndpoint, (error, _info, release) => {
    tell('reportError', error, release);
  });
  rpc.registerHandler(
    nativeModulesCallEndpoint,
    (name, data, module) => ask('nativeModulesCall', name, data, module),
  );
  rpc.registerHandler(
    napiModulesCallEndpoint,
    (name, data, module) => ask('napiModulesCall', name, data, module),
  );
  rpc.registerHandler(dispatchDevtoolEventOnMainThreadEndpoint, (event) => {
    tell('dispatchViewEvent', 'devtoolMessage', event);
  });
  rpc.registerHandler(dispatchLynxViewEventEndpoint, (type, detail) => {
    tell('dispatchViewEvent', type, detail);
  });
  rpc.registerHandler(requestAnimationFrameEndpoint, () => host.frame());
  rpc.registerHandler(
    dispatchFetchEventEndpoint,
    async (url) =>
      await ask('dispatchFetchEvent', url) as {
        data: FetchEventResult;
        transfer?: Transferable[];
      },
  );
  rpc.registerHandler(reloadEndpoint, () => {
    tell('reload');
  });

  registerQueries(rpc, request);

  rpc.registerHandler(triggerElementMethodEndpoint, (...call) => {
    run('triggerElementMethod', ...call as ElementMethodCall);
  });
  rpc.registerHandler(
    selectComponentEndpoint,
    // web-core's endpoint has the type of a call without an answer.
    (...selected) => request('selectComponent', ...selected) as Promise<never>,
  );
  rpc.registerHandler(triggerComponentEventEndpoint, (name, params) => {
    run('triggerComponentEvent', name, params);
  });
  rpc.registerHandler(switchExposureServiceEndpoint, (on, sendEvent) => {
    run('switchExposure', on, sendEvent);
  });
  rpc.registerHandler(intersectionObserverCommandEndpoint, (command) => {
    run('intersectionObserverCommand', command);
  });

  rpc.registerHandler(
    fetchExternalBundleEndpoint,
    (url) => containers.fetchBundle(url),
  );
  rpc.registerHandler(queryComponentEndpoint, async (url) => {
    await containers.queryComponent(url);
    // lynx-core loads the component's background script at this event.
    rpc.invoke(dispatchCoreContextOnBackgroundEndpoint, [
      { type: '__OnDynamicJSSourcePrepared', data: url },
    ]);
    return { code: 0, detail: { schema: url } };
  });
}

function registerQueries(rpc: Rpc, request: CardProgram['request']): void {
  /** Settles once every query so far is answered. */
  let answered: Promise<unknown> = Promise.resolve();
  const inOrder = async <T>(asked: Promise<T>): Promise<T> => {
    const before = answered;
    // Without a value, which would hold every answer so far.
    answered = Promise.allSettled([before, asked]).then(() => undefined);
    await before;
    return asked;
  };
  const nodes = (
    type: number,
    identifier: string,
    componentId: string,
    firstOnly: boolean,
    rootUniqueId: number | undefined,
  ): NodeSelection => ({
    type,
    identifier,
    componentId,
    firstOnly,
    rootUniqueId,
  });

  rpc.registerHandler(
    getFieldsEndpoint,
    async (type, identifier, component, firstOnly, fields, root) =>
      (await inOrder(request(
        'getFields',
        nodes(type, identifier, component, firstOnly, root),
        fields,
      )) ?? {
        data: null,
        status: { code: UNKNOWN, data: '' },
      }) as FieldsCallbackRes,
  );
  rpc.registerHandler(
    getPathInfoEndpoint,
    async (type, identifier, component, firstOnly, root) =>
      (await inOrder(request(
        'getPathInfo',
        nodes(type, identifier, component, firstOnly, root),
      )) ?? { code: UNKNOWN }) as InvokeCallbackRes,
  );
  rpc.registerHandler(
    invokeUIMethodEndpoint,
    async (type, identifier, component, method, params, root) =>
      (await inOrder(request(
        'invokeUIMethod',
        nodes(type, identifier, component, true, root),
        method,
        params,
      )) ?? { code: UNKNOWN }) as InvokeCallbackRes,
  );
  rpc.registerHandler(
    setNativePropsEndpoint,
    (type, identifier, component, firstOnly, props, root) =>
      inOrder(request(
        'setNativeProps',
        nodes(type, identifier, component, firstOnly, root),
        props as Record<string, unknown>,
      )),
  );
}
