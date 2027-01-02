// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type {
  HostContextProxy,
  HostGlobalScope,
  HostMessageEvent,
} from '../common/host-types.js';
import { clearMultiplexed } from '../common/messages.js';
import type { MessageSubscriptions } from '../common/messages.js';
import {
  NATIVE_EVENT_DESTROY_LIFETIME,
  NATIVE_EVENT_RENDER_PAGE,
  NATIVE_EVENT_UPDATE_GLOBAL_PROPS,
  NATIVE_EVENT_UPDATE_PAGE,
  copyHostData,
  dispatchListeners,
  invokeAll,
  subscribeListener,
} from '../common/protocol.js';
import type {
  MTSFlushContext,
  MTSReloadOptions,
  MTSRenderOptions,
  MTSUpdateOptions,
  Unsubscribe,
} from '../common/types.js';

/** @internal */
export type MTSSingleOwnerKey = 'processData' | 'getPageData';

/** @internal */
export interface MTSHostState {
  destroyed: boolean;
  canObserveDestroy: boolean;
  destroyListeners: Map<() => void, Unsubscribe>;
  jsContext?: HostContextProxy | undefined;
  globalProps: Record<string, unknown>;
  initData: Record<string, unknown>;
  renderListeners: Map<
    (data: Record<string, unknown>, options: MTSRenderOptions) => void,
    Unsubscribe
  >;
  updateListeners: Map<
    (data: Record<string, unknown>, options: MTSUpdateOptions) => void,
    Unsubscribe
  >;
  reloadListeners: Map<
    (data: Record<string, unknown>, options: MTSReloadOptions) => void,
    Unsubscribe
  >;
  // Older copies sharing this page through Symbol.for lack this phase.
  scopeGlobalPropsListeners?: Map<
    (props: Record<string, unknown>) => void,
    Unsubscribe
  >;
  globalPropsListeners: Map<
    (
      globalProps: Record<string, unknown>,
      options?: MTSFlushContext,
    ) => void,
    Unsubscribe
  >;
  slots: {
    [K in MTSSingleOwnerKey]?: HostGlobalScope[K];
  };
  messages?: MessageSubscriptions | undefined;
  pendingFlush?: (() => void) | undefined;
}

const MTS_STATE_MAP_SYMBOL = Symbol.for(
  '@lynx-js/lynx-runtime/mts:stateMap',
);

type HostWithMTSStateMap = HostGlobalScope & {
  [MTS_STATE_MAP_SYMBOL]?: WeakMap<object, MTSHostState>;
};

function getMTSStateMap(host: HostGlobalScope): WeakMap<object, MTSHostState> {
  const store = host as HostWithMTSStateMap;
  let map = store[MTS_STATE_MAP_SYMBOL];
  if (!map) {
    map = new WeakMap<object, MTSHostState>();
    store[MTS_STATE_MAP_SYMBOL] = map;
  }
  return map;
}

/** @internal */
export const defaultProcessData = <T>(data: T): T => data;
/** @internal */
export const defaultGetPageData = (): null => null;
const noop = (): void => {
  // Safe placeholder for C++ QuickContext::GetAndCall (try_call = false) entrypoints.
};

/** @internal */
export function getMTSHostState(
  host: HostGlobalScope,
): MTSHostState | undefined {
  return (host as HostWithMTSStateMap)[MTS_STATE_MAP_SYMBOL]?.get(
    host.lynx ?? host,
  );
}

/** @internal */
export function isMTSHostDestroyed(host: HostGlobalScope): boolean {
  return getMTSHostState(host)?.destroyed === true;
}

/**
 * On first initialization, a host can capture the same teardown used by native destruction.
 * @internal
 */
export function initMTSHostState(
  host: HostGlobalScope,
  registerDestroy?: (destroy: () => void) => void,
): MTSHostState {
  const mtsStateMap = getMTSStateMap(host);
  const key = host.lynx ?? host;
  const existing = mtsStateMap.get(key);
  if (existing) return existing;

  const nativeProxy = host.lynx?.getNative?.();
  const state: MTSHostState = {
    destroyed: false,
    canObserveDestroy: nativeProxy !== undefined
      || registerDestroy !== undefined,
    destroyListeners: new Map(),
    globalProps: {},
    initData: {},
    renderListeners: new Map(),
    updateListeners: new Map(),
    reloadListeners: new Map(),
    scopeGlobalPropsListeners: new Map(),
    globalPropsListeners: new Map(),
    slots: {},
  };
  mtsStateMap.set(key, state);

  const onRenderInput = (
    data?: Record<string, unknown> | null,
    options?: MTSRenderOptions,
  ): void => {
    if (state.destroyed) return;
    const normalizedData = data ?? {};
    state.initData = copyHostData(normalizedData);
    const normalizedOptions = options ?? {};
    dispatchListeners(state.renderListeners, (listener) => {
      listener(normalizedData, normalizedOptions);
    });
  };

  const onUpdateInput = (
    data?: Record<string, unknown> | null,
    options?: MTSReloadOptions,
  ): void => {
    if (state.destroyed) return;
    const normalizedData = data ?? {};
    const normalizedOptions = options ?? {};
    if (normalizedOptions.reloadTemplate) {
      // Logically invalidate any coalesced flush scheduled before this reload
      // before dispatching onReload listeners so stale rAF callbacks cannot
      // flush the incoming page or clear a request queued by the new entry.
      state.pendingFlush = undefined;
      state.initData = copyHostData(normalizedData);
      dispatchListeners(state.reloadListeners, (listener) => {
        listener(normalizedData, normalizedOptions);
      });
    } else {
      dispatchListeners(state.updateListeners, (listener) => {
        listener(normalizedData, normalizedOptions);
      });
    }
  };

  const rebindHost = (): void => {
    if (state.destroyed) return;
    if (host.lynx) {
      // On Lynx Engine 2.11-2.12, UpdateGlobalProps replaces globalThis.lynx
      // with a new dictionary before invoking updateGlobalProps(data). Re-bind
      // it so subsequent flushElementTree() / MTS calls stay on the active state.
      mtsStateMap.set(host.lynx, state);
      if (host.lynx.SystemInfo && !host.SystemInfo) {
        host.SystemInfo = host.lynx.SystemInfo;
      }
    }
  };

  const onGlobalPropsInput = (
    data?: Record<string, unknown> | null,
    options?: MTSFlushContext,
  ): void => {
    if (state.destroyed) return;
    rebindHost();
    const normalizedData = data ?? {};
    const notifyPage = () =>
      dispatchListeners(state.globalPropsListeners, listener => {
        listener(normalizedData, options);
      });
    const scopes = state.scopeGlobalPropsListeners;
    if (!scopes || scopes.size === 0) return notifyPage();

    // Page callbacks may submit immediately. Finish all scoped draws first,
    // even if one throws, and keep native submission options on the page.
    const draws = [...scopes].map(([draw, registration]) => () => {
      if (scopes.get(draw) === registration) draw(normalizedData);
    });
    draws.push(notifyPage);
    invokeAll(draws);
  };

  // Install global entrypoints and placeholders upfront so C++ GetAndCall (try_call = false)
  // never fails when a capability (such as updateGlobalProps or processData) has no user listener.
  host.renderPage = onRenderInput;
  host.updatePage = onUpdateInput;
  // cache-events can defer notifications, but the new host must work immediately.
  onGlobalPropsInput.__lynxRebindHost = rebindHost;
  host.updateGlobalProps = onGlobalPropsInput;
  host.processData ??= defaultProcessData;
  host.removeComponents ??= noop;
  host.getPageData ??= defaultGetPageData;
  if (host.lynx?.SystemInfo && !host.SystemInfo) {
    // Native UpdateScreenMetrics mutates global SystemInfo.pixelRatio in place.
    host.SystemInfo = host.lynx.SystemInfo;
  }

  const engine = host.lynx?.getEngine?.();
  if (engine) {
    const listen = <TOptions>(
      type: string,
      handler: (
        data?: Record<string, unknown> | null,
        options?: TOptions,
      ) => void,
    ): void => {
      engine.addEventListener(type, (event: HostMessageEvent<unknown[]>) => {
        const [data, options] = event.data;
        handler(
          data as Record<string, unknown> | null | undefined,
          options as TOptions | undefined,
        );
      });
    };
    listen(NATIVE_EVENT_RENDER_PAGE, onRenderInput);
    listen(NATIVE_EVENT_UPDATE_PAGE, onUpdateInput);
    listen(NATIVE_EVENT_UPDATE_GLOBAL_PROPS, onGlobalPropsInput);
  }

  if (state.canObserveDestroy) {
    const destroy = (): void => {
      if (state.destroyed) return;
      state.globalProps = host.lynx?.__globalProps ?? state.globalProps;
      state.destroyed = true;
      const pendingFlush = state.pendingFlush;
      state.pendingFlush = undefined;
      try {
        if (state.messages) {
          clearMultiplexed(state.messages);
          state.messages = undefined;
        }
        const teardowns = [...state.destroyListeners].map(
          ([listener, reg]) => () => {
            if (state.destroyListeners.get(listener) === reg) {
              listener();
            }
          },
        );
        if (pendingFlush) teardowns.unshift(pendingFlush);
        invokeAll(teardowns);
      } finally {
        state.renderListeners.clear();
        state.updateListeners.clear();
        state.reloadListeners.clear();
        state.scopeGlobalPropsListeners?.clear();
        state.globalPropsListeners.clear();
        state.destroyListeners.clear();
        if (
          state.slots.processData
          && host.processData === state.slots.processData
        ) {
          host.processData = defaultProcessData;
        }
        state.slots.processData = undefined;
        if (
          state.slots.getPageData
          && host.getPageData === state.slots.getPageData
        ) {
          host.getPageData = defaultGetPageData;
        }
        state.slots.getPageData = undefined;
        nativeProxy?.removeEventListener(
          NATIVE_EVENT_DESTROY_LIFETIME,
          destroy,
        );
      }
    };
    nativeProxy?.addEventListener(NATIVE_EVENT_DESTROY_LIFETIME, destroy);
    registerDestroy?.(destroy);
  }

  return state;
}

/** @internal */
export function getAliveMTSState(host: HostGlobalScope): MTSHostState {
  const state = initMTSHostState(host);
  if (state.destroyed) {
    throw new Error('[lynx-runtime/mts] host destroying or destroyed');
  }
  return state;
}

/**
 * Report whether the MTS host destruction signal has been observed.
 *
 * @remarks
 * Becomes `true` once the host's `__DestroyLifetime` signal on `lynx.getNative()`
 * is observed, before DSL {@link onDestroy} callbacks run.
 *
 * Observing MTS destruction requires `lynx.getNative()` (**Lynx SDK 3.4+** on
 * Native; **`@lynx-js/web-core` 0.29.0+** on Web). On older hosts without
 * `lynx.getNative()` (**Lynx SDK 2.14–3.3** or earlier `@lynx-js/web-core`),
 * `isDestroyed()` remains `false`; a `false` return value means destruction has
 * not been observed rather than guaranteeing host liveness.
 *
 * @returns `true` once MTS destruction has been observed; otherwise `false`.
 * @since Lynx 3.4 (Native); `@lynx-js/web-core` 0.29.0 (Web)
 */
export function isDestroyed(): boolean {
  return isMTSHostDestroyed(globalThis as unknown as HostGlobalScope);
}

/**
 * Subscribe to MTS page destruction.
 *
 * @remarks
 * Listens for `__DestroyLifetime` on `lynx.getNative()`, which requires
 * **Lynx SDK 3.4+** on Native and **`@lynx-js/web-core` 0.29.0+** on Web. On
 * **Lynx SDK 2.14–3.3** or earlier `@lynx-js/web-core` without
 * `lynx.getNative()`, calling `onDestroy` safely degrades to a no-op and returns
 * an idempotent {@link Unsubscribe} function without throwing, because the
 * single-page context is torn down as a whole without an MTS destroy event.
 *
 * In-place template reloads (`ReloadTemplate` / `ReloadFromJS`, dispatched via
 * {@link onReload}) reuse the same MTS context and do **not** dispatch
 * `__DestroyLifetime` (unlike a full host container recreation such as Web
 * `LynxView.reload()`, which destroys the previous instance). Runtime objects
 * recreated across in-place reloads or entry re-evaluations must invoke the
 * returned {@link Unsubscribe} disposer when retiring so listeners do not
 * accumulate until page teardown.
 *
 * @param listener - Callback invoked synchronously when MTS destruction begins.
 * @returns An idempotent {@link Unsubscribe} disposer (no-op when the host does not emit MTS destroy notifications).
 * @since Lynx 3.4 (Native); `@lynx-js/web-core` 0.29.0 (Web)
 */
export function onDestroy(listener: () => void): Unsubscribe {
  return hostOnDestroy(globalThis as unknown as HostGlobalScope, listener);
}

/** @internal */
export function hostOnDestroy(
  host: HostGlobalScope,
  listener: () => void,
): Unsubscribe {
  const state = getAliveMTSState(host);
  if (!state.canObserveDestroy) {
    return noop;
  }
  return subscribeListener(state.destroyListeners, listener);
}
