// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The main-thread script realm: the card's scope
// (`ts/engine-worker/scope.ts`), which the built-ins of `ts/builtins` write
// their names on.
//
// The program makes the realm once the card's startup values are in the
// host's context, since the runtime reads them as it is made. The built-ins
// are made one after another, each from the host and those before it, and the
// order is fixed: the runtime is made last because it takes the timers from
// the scope and the names of the Element PAPI from the PAPI. The PAPI calls the
// runtime too, but only while the card runs, so it is given two functions that
// find the runtime at the call. The realm then hands the host its entry
// points: the timer and frame callbacks, a future's settle and the event
// dispatch. What the page asks of the realm (`CardCalls` in `card-host.ts`) and
// tells it is answered here, each an entry of its own.
//
// The shared `lynx` object has no `module`, since the modules are a property of
// the `LynxViewElement` element. The realm adds web-core's, which answers from
// those the Worker has imported (`ts/engine-worker/main-thread-modules.ts`).
//
// Boot is a text the engine writes (`Engine.bootText`,
// `web-core-engine/src/lynx/page/script.rs`). It runs as the body of an async
// function with `require` and `exports`: `require` answers the two modules the
// text names, the main-thread built-ins as one object and the host. The card's
// entry is a function body the realm loads through `loadModuleSync`
// (`__WebCoreWasmRunEntry`); the bundle's bytes are already in the engine, so
// the entry is answered as soon as boot asks, and `__WebCoreWasmInitEntry`
// names the card right after boot starts.

import { createAbort } from '../builtins/abort.ts';
import { createAnimationFrames } from '../builtins/animation-frame.ts';
import { createCrossThreadContexts } from '../builtins/cross-thread-context.ts';
import { createElementPapi } from '../builtins/element-papi.ts';
import { createEventTargets } from '../builtins/event-target.ts';
import { createFrameBoot } from '../builtins/frame-boot.ts';
import { createRealmFutures } from '../builtins/future.ts';
import {
  createMainThreadRuntime,
  type MainThreadRuntime,
} from '../builtins/main-thread-runtime.ts';
import { createRealmTimers } from '../builtins/timers.ts';
import { createWorkerDiagnostics } from '../shared/diagnostics.ts';
import type { CardCalls, CardHost } from './card-host.ts';
import { compileAsyncFunction } from './compile.ts';
import * as frames from './frame.ts';
import type { RealmContext, RealmEntries } from './host/context.ts';
import type { RealmHost } from './host/host.ts';

type Module = Readonly<Record<string, unknown>>;

type AsyncBody = (
  requireModule: (name: string) => Module,
  exports: Record<string, unknown>,
) => Promise<void>;

export interface Realm {
  /** Runs the boot text; settles when boot has rendered and flushed its first screen. */
  boot(text: string): Promise<void>;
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
): Realm {
  const eventTargets = createEventTargets();
  const contexts = createCrossThreadContexts(eventTargets);
  const diagnostics = createWorkerDiagnostics(host, cardHost.natives.console);
  const futures = createRealmFutures(host);
  const timers = createRealmTimers(scope, host);
  createAbort(scope, eventTargets, timers);
  const animationFrames = createAnimationFrames(host, eventTargets);
  const papi = createElementPapi(scope, host, {
    __WebCoreWasmPublishEvent: (...event) => {
      runtime.__WebCoreWasmPublishEvent(...event);
    },
    __WebCoreWasmSendExposureRecords: (...records) => {
      runtime.__WebCoreWasmSendExposureRecords(...records);
    },
  }, frames);
  const runtime: MainThreadRuntime = createMainThreadRuntime(
    scope as Record<string, unknown>,
    {
      host,
      eventTargets,
      contexts,
      papi,
      animationFrames,
      diagnostics,
      futures,
    },
  );
  const frameBoot = createFrameBoot(host, runtime, papi, frames);

  context.entries = {
    runTimer: timers.__WebCoreWasmRunTimer,
    settleFuture: futures.__WebCoreWasmSettleFuture,
    beginFrame: animationFrames.__WebCoreWasmBeginFrame,
    dispatchEvent: papi
      .__WebCoreWasmDispatchEvent as RealmEntries['dispatchEvent'],
  };

  Object.assign(runtime.lynx, {
    module: (name: string): unknown => cardHost.mainThreadModule(name),
  });

  /** What the boot text requires, by the names it is written with. */
  const modules = new Map<string, Module>([
    [
      'web-core-wasm:main-thread',
      // By descriptor, since the runtime has getters for what it assigns again.
      Object.defineProperties({}, {
        ...Object.getOwnPropertyDescriptors(frames),
        ...Object.getOwnPropertyDescriptors(frameBoot),
        ...Object.getOwnPropertyDescriptors(papi),
        ...Object.getOwnPropertyDescriptors(runtime),
      }),
    ],
    ['web-core-wasm-internal:host', host as unknown as Module],
  ]);

  function requireModule(name: string): Module {
    const module = modules.get(name);
    if (module === undefined) {
      throw new TypeError(
        `\`${name}\` is not a module of the main-thread realm`,
      );
    }
    return module;
  }

  return {
    async boot(text) {
      const body = compileAsyncFunction(
        'require, exports',
        `${text}\n//# sourceURL=web-core-wasm:boot`,
      ) as AsyncBody;
      const done = body(requireModule, {});
      runtime.__WebCoreWasmInitEntry(context.cardUrl);
      await done;
    },
    updateData: (data, processorName) =>
      host.enter(() =>
        runtime.__WebCoreWasmUpdateData(data ?? {}, processorName ?? '', false)
      ),
    updateGlobalProps(data) {
      host.enter(() => {
        runtime.__WebCoreWasmUpdateGlobalProps(
          (data ?? {}) as Record<string, unknown>,
        );
      });
    },
    requests: {
      installContainer: host.installContainer,
      replaceEntrySheet: host.replaceEntrySheet,
      inspect: host.inspect,
    },
    dispose: runtime.__WebCoreWasmDispose,
  };
}
