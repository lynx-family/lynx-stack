// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the page answers a card's background thread (BTS), one handler for each
// endpoint web-core's Worker calls (`@lynx-js/web-core/endpoints`).
//
// web-core's own handlers work on the DOM of its main thread, which this
// runtime does not have: the tree is the engine's, behind the main-thread
// script realm in the engine's Worker. So a handler either speaks to the
// `LynxViewElement` element, or sends the realm a message or a request
// (`protocol.ts`) and puts the answer in the shape web-core's handler gives it.
//
// The `Rpc` logs what a handler throws and rejects the Worker's promise. It can
// not do so for an endpoint without a reply, so the handlers of those throw
// nothing: the realm reports what a card's code threw there.
//
// No element of this runtime has a component id, since no function of the
// Element PAPI here gives one. A query scoped to a component finds nothing and
// is answered so, and an event for a component reaches nobody, which web-core
// treats the same for an id it does not know.
//
// Not handled: `markTiming` and `postTimingFlags`, the legacy timing API, which
// this runtime does not have, and `getCustomSections`, which web-core does not
// handle either.

import { dispatchFetchEvent } from '@lynx-js/web-core/decode-worker/client';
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
  Cloneable,
  ExternalBundleResponse,
  FetchEventResult,
  FieldsCallbackRes,
  InvokeCallbackRes,
} from '@lynx-js/web-core/endpoints';
import type { Rpc } from '@lynx-js/web-worker-rpc';

import type { LynxViewElement } from '../client/lynx-view.ts';
import type {
  NodeSelectToken,
  QueryNode,
  QueryOperation,
  QueryStatus,
} from '../shared/background-calls.ts';
import type { EngineCard } from './engine-worker.ts';

/** What the handlers work on. */
export interface BackgroundHost {
  readonly element: LynxViewElement;
  /** The card in the engine's Worker. */
  readonly engine: Pick<EngineCard, 'post' | 'request'>;
  /** Reports an error of the background script with the element's `error` event. */
  reportError(error: Error, release: string): void;
  fetchBundle(url: string): Promise<ExternalBundleResponse>;
  queryComponent(url: string): Promise<void>;
  /** Takes what the page's `onNapiModulesCall` sends the card's NAPI listeners. */
  dispatchNapiModules(data: Cloneable): void;
}

/** web-core's `IdentifierType.ID_SELECTOR` and `ErrorCode.UNKNOWN`. */
const ID_SELECTOR = 0;
const UNKNOWN = 1;

/** What a `fields` or a `path` query answers (`__WebCoreWasmQueryNodes`). */
interface QueryAnswer<T> {
  status: QueryStatus;
  data: T | T[] | null;
}

/** A node of a path as web-core gives it: its classes as the attribute has them, and no empty id. */
function pathNode({ tag, id, class: names, dataSet, index }: QueryNode) {
  return {
    tag,
    id: id || undefined,
    class: (names as string[]).join(' ') || undefined,
    dataSet,
    index,
  };
}

async function fetchEvent(
  element: LynxViewElement,
  url: string,
): Promise<{ data: FetchEventResult; transfer?: Transferable[] }> {
  try {
    const answer = dispatchFetchEvent(element, new Request(url));
    if (answer === undefined) return { data: undefined };
    const { response, transfer } = await answer;
    return { data: { response }, transfer };
  } catch (error) {
    return { data: { error: (error as Error).message } };
  }
}

/** Registers every handler; the card's background thread is told to start right after. */
export function registerHandlers(rpc: Rpc, host: BackgroundHost): void {
  const { element, engine } = host;
  const dispatch = (type: string, detail: unknown): void => {
    element.dispatchEvent(
      new CustomEvent(type, {
        detail,
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
  };

  rpc.registerHandler(
    callLepusMethodEndpoint,
    async (name, data) => {
      await engine.request('callLepusMethod', name, data);
    },
  );
  rpc.registerHandler(dispatchJSContextOnMainThreadEndpoint, (event) => {
    engine.post({ type: 'contextEvent', event });
  });
  rpc.registerHandler(reportErrorEndpoint, (error, _info, release) => {
    host.reportError(error, release);
  });
  rpc.registerHandler(
    nativeModulesCallEndpoint,
    (name, data, module): unknown =>
      element.onNativeModulesCall?.(name, data, module),
  );
  rpc.registerHandler(
    napiModulesCallEndpoint,
    (name, data, module) =>
      element.onNapiModulesCall?.(
        name,
        data,
        module,
        element,
        host.dispatchNapiModules,
      ),
  );
  rpc.registerHandler(dispatchDevtoolEventOnMainThreadEndpoint, (event) => {
    dispatch('devtoolMessage', event);
  });
  rpc.registerHandler(dispatchLynxViewEventEndpoint, dispatch);
  rpc.registerHandler(
    requestAnimationFrameEndpoint,
    () =>
      new Promise<number>((resolve) => {
        requestAnimationFrame((time) => {
          resolve(performance.timeOrigin + time);
        });
      }),
  );
  rpc.registerHandler(
    dispatchFetchEventEndpoint,
    (url) => fetchEvent(element, url),
  );
  rpc.registerHandler(reloadEndpoint, () => {
    element.reload();
  });

  registerQueries(rpc, host);

  rpc.registerHandler(switchExposureServiceEndpoint, (on, sendEvent) => {
    engine.post({ type: 'backgroundExposure', on, sendEvent });
  });
  rpc.registerHandler(intersectionObserverCommandEndpoint, (command) => {
    engine.post({ type: 'intersectionCommand', command });
  });

  rpc.registerHandler(
    fetchExternalBundleEndpoint,
    (url) => host.fetchBundle(url),
  );
  rpc.registerHandler(queryComponentEndpoint, async (url) => {
    await host.queryComponent(url);
    // lynx-core loads the component's background script at this event.
    rpc.invoke(dispatchCoreContextOnBackgroundEndpoint, [
      { type: '__OnDynamicJSSourcePrepared', data: url },
    ]);
    return { code: 0, detail: { schema: url } };
  });
}

function registerQueries(rpc: Rpc, host: BackgroundHost): void {
  const query = async <T>(
    operation: QueryOperation,
    token: NodeSelectToken,
    params: unknown,
  ): Promise<T | undefined> =>
    await host.engine.request('queryNodes', { operation, token, params }) as
      | T
      | undefined;

  rpc.registerHandler(
    getFieldsEndpoint,
    async (type, identifier, component_id, first_only, fields, root) =>
      await query<QueryAnswer<QueryNode>>(
        'fields',
        { type, identifier, component_id, first_only, root_unique_id: root },
        fields,
      ) as FieldsCallbackRes,
  );
  rpc.registerHandler(
    getPathInfoEndpoint,
    async (type, identifier, component_id, first_only, root) => {
      const answer = await query<QueryAnswer<QueryNode[]>>('path', {
        type,
        identifier,
        component_id,
        first_only,
        root_unique_id: root,
      }, undefined);
      const { code } = answer?.status ?? { code: UNKNOWN };
      if (code !== 0) return { code, data: undefined };
      // web-core answers one path, the last found node's.
      const path = first_only
        ? answer!.data as QueryNode[]
        : (answer!.data as QueryNode[][]).at(-1)!;
      return { code, data: { path: path.map(pathNode) } };
    },
  );
  rpc.registerHandler(
    invokeUIMethodEndpoint,
    async (type, identifier, component_id, method, params, root) =>
      await query<InvokeCallbackRes>(
        'invoke',
        {
          type,
          identifier,
          component_id,
          first_only: true,
          root_unique_id: root,
        },
        { method, params },
      ) ?? { code: UNKNOWN },
  );
  rpc.registerHandler(
    setNativePropsEndpoint,
    async (type, identifier, component_id, first_only, props, root) => {
      await query<void>(
        'setNativeProps',
        { type, identifier, component_id, first_only, root_unique_id: root },
        props,
      );
    },
  );
  rpc.registerHandler(
    triggerElementMethodEndpoint,
    (method, identifier, options) => {
      // web-core has this one method.
      if (method !== 'animate') return;
      void query('animate', {
        type: ID_SELECTOR,
        identifier,
        component_id: '',
        first_only: true,
        root_unique_id: undefined,
      }, options);
    },
  );
  rpc.registerHandler(selectComponentEndpoint, () => [] as never);
  rpc.registerHandler(
    triggerComponentEventEndpoint,
    (name, { componentId }) => {
      console.error(
        `[lynx-web] no component ${componentId} for the event ${name}: this runtime gives elements no component id`,
      );
    },
  );
}
