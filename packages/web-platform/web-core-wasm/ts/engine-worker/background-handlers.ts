// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What a card answers its background thread (BTS), one handler for each
// endpoint web-core's Worker calls (`@lynx-js/web-core/endpoints`).
//
// web-core's own handlers work on the DOM of its main thread, which this
// runtime does not have: the tree is the engine's, behind the main-thread
// script realm. So a handler either calls the realm (`CardCalls` in
// `card-host.ts`) and puts the answer in the shape web-core's handler gives it,
// or, for what needs the `LynxViewElement` element, asks the page
// (`PageRequests` in `protocol.ts`), or is this Worker's own: the containers and
// the animation frames.
//
// The `Rpc` logs what a handler throws and rejects the Worker's promise. It can
// not do so for an endpoint without a reply, so the handlers of those throw
// nothing: the realm reports what a card's code threw there.
//
// The answers of the queries leave in the order of the queries, as web-core's
// do: a card may show or count them as they come. Here a rectangle is asked of
// the page and a query that finds nothing is answered at once, so an answer
// waits for those before it.
//
// No element of this runtime has a component id, since no function of the
// Element PAPI here gives one. A query scoped to a component finds nothing and
// is answered so, and an event for a component reaches nobody, which web-core
// treats the same for an id it does not know.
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
import type { Rpc } from '@lynx-js/web-worker-rpc';

import type { CardCalls, CardProgram } from '../engine-realm/card-host.ts';
import type { PageRequests } from '../runtime/protocol.ts';
import type {
  NodeSelectToken,
  QueryNode,
  QueryOperation,
  QueryStatus,
} from '../shared/background-calls.ts';
import type { Containers } from './containers.ts';

/** What the handlers work on. */
export interface BackgroundHost {
  /** Makes a call into the card's main-thread script, in its turn. */
  readonly request: CardProgram['request'];
  /** `request` for a call nobody waits for; what it throws ends the card, as a message's does. */
  run<Call extends keyof CardCalls>(
    call: Call,
    ...args: Parameters<CardCalls[Call]>
  ): void;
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

/** Registers every handler; the card's background thread is told to start right after. */
export function registerHandlers(rpc: Rpc, host: BackgroundHost): void {
  rpc.registerHandler(
    callLepusMethodEndpoint,
    async (name, data) => {
      await host.request('callLepusMethod', name, data);
    },
  );
  rpc.registerHandler(dispatchJSContextOnMainThreadEndpoint, (event) => {
    host.run('receiveContextEvent', event);
  });
  rpc.registerHandler(reportErrorEndpoint, (error, _info, release) => {
    host.tell('reportError', error, release);
  });
  rpc.registerHandler(
    nativeModulesCallEndpoint,
    (name, data, module) => host.ask('nativeModulesCall', name, data, module),
  );
  rpc.registerHandler(
    napiModulesCallEndpoint,
    (name, data, module) => host.ask('napiModulesCall', name, data, module),
  );
  rpc.registerHandler(dispatchDevtoolEventOnMainThreadEndpoint, (event) => {
    host.tell('dispatchViewEvent', 'devtoolMessage', event);
  });
  rpc.registerHandler(dispatchLynxViewEventEndpoint, (type, detail) => {
    host.tell('dispatchViewEvent', type, detail);
  });
  rpc.registerHandler(requestAnimationFrameEndpoint, () => host.frame());
  rpc.registerHandler(
    dispatchFetchEventEndpoint,
    async (url) =>
      await host.ask('dispatchFetchEvent', url) as {
        data: FetchEventResult;
        transfer?: Transferable[];
      },
  );
  rpc.registerHandler(reloadEndpoint, () => {
    host.tell('reload');
  });

  registerQueries(rpc, host);

  rpc.registerHandler(switchExposureServiceEndpoint, (on, sendEvent) => {
    host.run('switchExposure', on, sendEvent);
  });
  rpc.registerHandler(intersectionObserverCommandEndpoint, (command) => {
    host.run('intersectionObserverCommand', command);
  });

  rpc.registerHandler(
    fetchExternalBundleEndpoint,
    (url) => host.containers.fetchBundle(url),
  );
  rpc.registerHandler(queryComponentEndpoint, async (url) => {
    await host.containers.queryComponent(url);
    // lynx-core loads the component's background script at this event.
    rpc.invoke(dispatchCoreContextOnBackgroundEndpoint, [
      { type: '__OnDynamicJSSourcePrepared', data: url },
    ]);
    return { code: 0, detail: { schema: url } };
  });
}

function registerQueries(rpc: Rpc, host: BackgroundHost): void {
  /** Settles once every query so far is answered. */
  let answered: Promise<unknown> = Promise.resolve();
  const query = async <T>(
    operation: QueryOperation,
    token: NodeSelectToken,
    params: unknown,
  ): Promise<T | undefined> => {
    const before = answered;
    const answer = host.request('queryNodes', { operation, token, params });
    answered = Promise.allSettled([before, answer]).then(() => undefined);
    await before;
    return await answer as T | undefined;
  };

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
      query('animate', {
        type: ID_SELECTOR,
        identifier,
        component_id: '',
        first_only: true,
        root_unique_id: undefined,
      }, options).catch((error: unknown) => {
        console.error(error);
      });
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
