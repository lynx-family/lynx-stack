// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type {
  HostBTSApp,
  HostGlobalScope,
  HostLynxObject,
} from '../common/host-types.js';
import { clearMultiplexed } from '../common/messages.js';
import type { MessageSubscriptions, MultiplexMap } from '../common/messages.js';
import {
  copyHostData,
  invokeAll,
  subscribeListener,
} from '../common/protocol.js';
import type {
  BTSEventHandler,
  BTSPageRuntime,
  LynxSystemInfo,
  Unsubscribe,
} from '../common/types.js';

declare const lynx: HostLynxObject | undefined;

/** @internal */
export type AnySlotFn = (...args: unknown[]) => void;

/** @internal */
export type BTSSlotListeners = Map<
  object,
  { invoke: AnySlotFn; dispose: Unsubscribe }
>;

/** @internal */
export interface BTSEventEntry {
  current: { handler: BTSEventHandler } | undefined;
  publishEvent: NonNullable<HostBTSApp['publishEvent']>;
  publicComponentEvent: NonNullable<HostBTSApp['publicComponentEvent']>;
}

/** @internal */
export interface BTSPageScope {
  app: HostBTSApp | undefined;
  lynx: HostLynxObject | undefined;
  systemInfo?: LynxSystemInfo | undefined;
  rawInitData: Record<string, unknown> | undefined;
  initData: Record<string, unknown>;
  globalProps: Record<string, unknown>;
  destroyed: boolean;
  runtime?: BTSPageRuntime | undefined;
  eventEntry?: BTSEventEntry | undefined;
  globalEvents?: MultiplexMap<(...args: unknown[]) => void> | undefined;
  messages?: MessageSubscriptions | undefined;
  slots: Map<string, BTSSlotListeners>;
  destroyListeners: Map<() => void, Unsubscribe>;
}

/** @internal */
export type LiveBTSPageScope = BTSPageScope & { app: HostBTSApp };

// Attach the scope directly to targetApp rather than a globalThis WeakMap:
// older PrimJS GC/RC unconditionally traces WeakMap values, so a WeakMap
// entry whose value points back to its key (targetApp / boundLynx) leaks
// the entire page App across LynxGroup navigations (primjs#406).
const BTS_SCOPE_SYMBOL = Symbol.for('@lynx-js/lynx-runtime/bts:scope');

type HostBTSAppWithScope = HostBTSApp & {
  [BTS_SCOPE_SYMBOL]?: BTSPageScope;
};

/** @internal */
export function getOwnBTSScope(
  targetApp: HostBTSApp,
): BTSPageScope | undefined {
  return Object.prototype.hasOwnProperty.call(targetApp, BTS_SCOPE_SYMBOL)
    ? (targetApp as HostBTSAppWithScope)[BTS_SCOPE_SYMBOL]
    : undefined;
}

/** @internal */
export function assertScopeAlive(
  scope: BTSPageScope,
): asserts scope is LiveBTSPageScope {
  if (scope.destroyed) {
    throw new Error('[lynx-runtime/bts] destroying or destroyed page');
  }
}

/** Resolve host services without binding the owning App. @internal */
export function resolveBTSOwnerLynx(
  app: HostBTSApp | undefined,
  host: HostGlobalScope,
  candidate: HostLynxObject | undefined,
): HostLynxObject | undefined {
  // Standalone scopes may have a message transport but no page App.
  if (!app) return candidate ?? host.lynx;
  const owner = app.lynx;
  if (owner) return owner;
  if (candidate && (!candidate.getApp || candidate.getApp() === app)) {
    return candidate;
  }
  const hostLynx = host.lynx;
  if (
    hostLynx
    && (hostLynx.getApp?.() === app
      || (!hostLynx.getApp && !host.multiApps && host.tt === app))
  ) {
    return hostLynx;
  }
  return undefined;
}

/** @internal */
export function getScopeLynx(scope: BTSPageScope): HostLynxObject | undefined {
  const app = scope.app;
  if (!app) {
    return undefined;
  }
  return resolveBTSOwnerLynx(
    app,
    globalThis as unknown as HostGlobalScope,
    scope.lynx,
  );
}

function mergeBTSInitData(
  rawInitData: Record<string, unknown> | undefined,
  dynamicData: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  return {
    ...rawInitData,
    ...(dynamicData ? copyHostData(dynamicData) : undefined),
  };
}

/** @internal */
export function ensureBTSSlot(
  scope: LiveBTSPageScope,
  key: string,
  before?: AnySlotFn,
): BTSSlotListeners {
  let listeners = scope.slots.get(key);
  if (listeners) return listeners;

  const appRecord = scope.app as Record<string, AnySlotFn | undefined>;
  listeners = new Map();
  const currentListeners = listeners;
  appRecord[key] = function(...args: unknown[]): void {
    if (scope.destroyed) return;
    before?.(...args);
    for (const [identity, reg] of [...currentListeners]) {
      if (currentListeners.get(identity) === reg) {
        reg.invoke(...args);
      }
    }
  };
  scope.slots.set(key, listeners);
  return listeners;
}

/** @internal */
export function subscribeBTSSlot<Args extends unknown[]>(
  scope: BTSPageScope,
  key: string,
  invoke: (...args: Args) => void,
  identity: object = invoke,
): Unsubscribe {
  assertScopeAlive(scope);
  const listeners = ensureBTSSlot(scope, key);
  const existing = listeners.get(identity);
  if (existing) return existing.dispose;

  const dispose = (): void => {
    if (listeners.get(identity)?.dispose === dispose) {
      listeners.delete(identity);
    }
  };
  listeners.set(identity, { invoke: invoke as AnySlotFn, dispose });
  return dispose;
}

/** @internal */
export function scopeOnDestroy(
  scope: BTSPageScope,
  listener: () => void,
): Unsubscribe {
  assertScopeAlive(scope);
  return subscribeListener(scope.destroyListeners, listener);
}

/** @internal */
export function createBTSPageScope(
  targetApp: HostBTSApp,
  host: HostGlobalScope,
  lexicalLynx: HostLynxObject | undefined,
  sharesGlobalEmitter = false,
): BTSPageScope {
  const existing = getOwnBTSScope(targetApp);
  if (existing) {
    return existing;
  }

  const boundLynx = resolveBTSOwnerLynx(targetApp, host, lexicalLynx);

  const params = targetApp._params;
  const rawInitData = params?.initData
    ? copyHostData(params.initData)
    : undefined;
  const initData = mergeBTSInitData(rawInitData, params?.updateData);

  const scope: LiveBTSPageScope = {
    app: targetApp,
    lynx: boundLynx,
    rawInitData,
    initData,
    globalProps: boundLynx?.__globalProps ?? {},
    destroyed: false,
    slots: new Map(),
    destroyListeners: new Map(),
  };

  ensureBTSSlot(scope, 'onAppReload', (newData) => {
    scope.initData = mergeBTSInitData(
      scope.rawInitData,
      newData as Record<string, unknown> | undefined,
    );
  });
  ensureBTSSlot(scope, 'updateGlobalProps', (newData) => {
    scope.globalProps = (newData as Record<string, unknown> | null | undefined)
      ?? {};
  });

  targetApp.callDestroyLifetimeFun = function(): void {
    if (scope.destroyed) {
      return;
    }
    scope.destroyed = true;
    scope.systemInfo = getScopeLynx(scope)?.SystemInfo;
    if (scope.globalEvents) {
      // A page must detach before its modules are destroyed. An isolated
      // scope leaves the emitter alive for sibling scopes on the same page.
      clearMultiplexed(scope.globalEvents, sharesGlobalEmitter);
      scope.globalEvents = undefined;
    }
    if (scope.messages) {
      clearMultiplexed(scope.messages);
      scope.messages = undefined;
    }
    if (scope.eventEntry) {
      scope.eventEntry.current = undefined;
      scope.eventEntry = undefined;
    }
    try {
      invokeAll(
        [...scope.destroyListeners].map(([listener, reg]) => () => {
          if (scope.destroyListeners.get(listener) === reg) {
            listener();
          }
        }),
      );
    } finally {
      scope.destroyListeners.clear();
      for (const listeners of scope.slots.values()) {
        listeners.clear();
      }
      scope.slots.clear();
      // Break targetApp <-> scope cycles immediately for PrimJS RC mode and
      // detach scope-owned host references after destruction.
      const detached: BTSPageScope = scope;
      detached.app = detached.lynx = detached.rawInitData = undefined;
    }
  };

  Object.defineProperty(targetApp, BTS_SCOPE_SYMBOL, { value: scope });
  return scope;
}

/** @internal */
export function resolveOptionalHostApp(
  host: HostGlobalScope,
  lexicalLynx: HostLynxObject | undefined,
): HostBTSApp | undefined {
  const currentMultiApp = host.currentAppId && host.multiApps
    ? host.multiApps[host.currentAppId]
    : undefined;
  return (
    lexicalLynx?.getApp?.()
      ?? host.lynx?.getApp?.()
      ?? currentMultiApp
      ?? host.tt
  );
}

/** @internal */
export function resolveCurrentHostScope(): BTSPageScope {
  const host = globalThis as unknown as HostGlobalScope;
  const lexicalLynx = typeof lynx === 'undefined' ? undefined : lynx;
  const resolved = resolveOptionalHostApp(host, lexicalLynx);
  if (!resolved) {
    throw new Error(
      '[lynx-runtime/bts] Unable to resolve BTS App: the host provides none of '
        + '`lynx.getApp()`, `multiApps[currentAppId]` or a global `tt` '
        + '(@lynx-js/testing-environment provides `lynx.getApp()` from 0.3.4)',
    );
  }
  return createBTSPageScope(resolved, host, lexicalLynx);
}
