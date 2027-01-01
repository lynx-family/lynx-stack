// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The main-thread script realm: the card's scope
// (`ts/engine-worker/scope.ts`), which the built-ins of
// `@lynx-js/web-core-wasm-builtins` write their names on.
//
// The built-ins
// are made one after another, each from the host and those before it, and the
// order is fixed: the runtime is made last because it takes the names of the Element PAPI from the PAPI. The realm then hands the host its entry
// points, the event dispatch and the exposure records. What the page and the
// card's background script ask of the realm (`CardCalls` in `card-host.ts`) and
// tell it is answered here, each an entry of its own.
//
// The shared `lynx` object has no `module`, since the modules are a property of
// the `LynxViewElement` element. The realm adds web-core's, which answers from
// those the Worker has imported (`ts/engine-worker/main-thread-modules.ts`).
//
// Boot is a function of the runtime (`__WebCoreWasmBoot`). It loads the card's
// entry through `loadModuleSync`, out of the bundle the engine holds already.

import {
  createElementPapi,
  createMainThreadRuntime,
  type MainThreadRuntime,
  type Startup,
} from '@lynx-js/web-core-wasm-builtins';
import type { CardCalls, CardHost } from './card-host.js';
import type { EngineContext, RealmContext } from './host/context.js';
import type { RealmHost } from './host/host.js';

export interface Realm {
  /** Settles when boot has rendered and flushed its first screen. */
  boot(): Promise<void>;
  /** Answers what settles once the BTS has taken the data, if the realm's own part went through. */
  updateData(
    data: unknown,
    processorName: string | undefined,
  ): Promise<void> | undefined;
  updateGlobalProps(data: unknown): void;
  requests: CardCalls;
  dispose(): void;
}

/** Makes the realm of one card: every built-in, in order. */
export function createRealm(
  scope: object,
  cardHost: Pick<CardHost, 'mainThreadModule' | 'natives'>,
  { context }: RealmContext,
  host: RealmHost,
  startup: Startup,
): Realm {
  const papi = createElementPapi(scope, host);
  const runtime: MainThreadRuntime = createMainThreadRuntime(
    scope as Record<string, unknown>,
    {
      host,
      papi,
      startup,
    },
  );

  context.dispatchEvent = papi
    .__WebCoreWasmDispatchEvent as EngineContext['dispatchEvent'];
  context.sendExposureRecords = papi.__WebCoreWasmSendExposureRecords;

  Object.assign(runtime.lynx, {
    module: (name: string): unknown => cardHost.mainThreadModule(name),
  });

  // What an event's listener throws is the card's error. What another call throws is its answer.
  const { receiveContextEvent, ...calls } =
    runtime.__WebCoreWasmBackgroundRequests;
  const backgroundRequests = Object.fromEntries(
    Object.entries(calls).map(([name, run]) => [
      name,
      (...args: never[]) =>
        host.call(() => (run as (...given: never[]) => unknown)(...args)),
    ]),
  ) as unknown as typeof calls;

  return {
    boot: runtime.__WebCoreWasmBoot,
    updateData: (data, processorName) =>
      host.enter(() =>
        runtime.__WebCoreWasmUpdateData(data ?? {}, processorName ?? '')
      ),
    updateGlobalProps(data) {
      host.enter(() => {
        runtime.__WebCoreWasmUpdateGlobalProps(
          (data ?? {}) as Record<string, unknown>,
        );
      });
    },
    requests: {
      ...backgroundRequests,
      receiveContextEvent(event) {
        host.enter(() => {
          receiveContextEvent(event);
        });
      },
      switchExposure: host.switchExposure,
      installContainer: host.installContainer,
      replaceEntrySheet: host.replaceEntrySheet,
      inspect: host.inspect,
    },
    dispose: runtime.__WebCoreWasmDispose,
  };
}
