// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  defaultGetPageData,
  defaultProcessData,
  getAliveMTSState,
  initMTSHostState,
} from './host.js';
import type { MTSSingleOwnerKey } from './host.js';
import type { HostGlobalScope } from '../common/host-types.js';
import { copyHostData, subscribeListener } from '../common/protocol.js';
import type {
  MTSFlushContext,
  MTSReloadOptions,
  MTSRenderOptions,
  MTSUpdateOptions,
  Unsubscribe,
} from '../common/types.js';

function registerSingleOwnerSlot<
  K extends MTSSingleOwnerKey,
  TFn extends NonNullable<HostGlobalScope[K]>,
>(
  host: HostGlobalScope,
  slotKey: K,
  defaultFn: TFn,
  handler: TFn,
): Unsubscribe {
  const state = getAliveMTSState(host);
  state.slots[slotKey] = handler;
  host[slotKey] = handler;
  return () => {
    if (state.slots[slotKey] !== handler) {
      return;
    }
    state.slots[slotKey] = undefined;
    if (host[slotKey] === handler) {
      host[slotKey] = defaultFn;
    }
  };
}

/**
 * Read a detached copy of the initial page data on MTS.
 *
 * @remarks
 * Plain records and arrays are copied so the DSL can mutate its own state; opaque
 * objects remain shared by reference. The baseline is updated on first-screen
 * {@link onRenderPage} and on template reload ({@link onReload}), and is isolated
 * from runtime mutations to `lynx.__initData`.
 *
 * Ensure the MTS runtime is initialized during synchronous bootstrap before the
 * first host input arrives. Incremental updates do not modify this baseline, and
 * the snapshot remains readable after page destruction.
 *
 * @typeParam T - Expected shape of the initial page data.
 * @returns A detached copy of the current initial-data baseline.
 */
export function getInitData<T = Record<string, unknown>>(): T {
  return hostGetInitData(globalThis as unknown as HostGlobalScope);
}

/** @internal */
export function hostGetInitData<T = Record<string, unknown>>(
  host: HostGlobalScope,
): T {
  const state = initMTSHostState(host);
  return copyHostData(state.initData) as T;
}

/**
 * Borrow the host-exposed `GlobalProps` object on MTS without copying.
 *
 * @remarks
 * Reads `lynx.__globalProps` exposed by the host (defaulting to `{}` when unset).
 * Treat the entire returned object as read-only, including nested objects
 * (`Readonly` is shallow and no freeze is applied). If a DSL mutates its own root
 * `GlobalProps` object in place (for example via `Object.assign`), shallow-copy
 * `{ ...getGlobalProps() }` at startup.
 *
 * On hosts that deliver `GlobalProps` updates via callbacks without replacing
 * `lynx.__globalProps` (such as current `@lynx-js/web-core`), read the updated
 * object passed to {@link onGlobalPropsChanged} rather than expecting
 * `getGlobalProps()` to reflect subsequent updates. During and after destruction,
 * this returns the reference captured from `lynx.__globalProps` when destruction
 * began.
 *
 * @typeParam T - Expected shape of `GlobalProps`.
 * @returns Read-only view of the host-exposed `GlobalProps` object.
 */
export function getGlobalProps<T = Record<string, unknown>>(): Readonly<T> {
  return hostGetGlobalProps(globalThis as unknown as HostGlobalScope);
}

/** @internal */
export function hostGetGlobalProps<T = Record<string, unknown>>(
  host: HostGlobalScope,
): Readonly<T> {
  const state = initMTSHostState(host);
  if (state.destroyed) {
    return state.globalProps as Readonly<T>;
  }
  return (host.lynx?.__globalProps ?? state.globalProps) as Readonly<T>;
}

/**
 * Subscribe to the first-screen render callback on MTS.
 *
 * @remarks
 * Register synchronously during bootstrap before the first host input arrives.
 * Delivered data is read-only and is not replayed to late subscribers. The host
 * submits the first-screen element tree automatically when the callback returns.
 *
 * @typeParam T - Expected shape of the initial render payload.
 * @param listener - Callback invoked with the initial render payload and {@link MTSRenderOptions}.
 * @returns An idempotent {@link Unsubscribe} disposer.
 *
 * @example
 * ```ts
 * import { onRenderPage } from '@lynx-js/lynx-runtime/mts';
 *
 * onRenderPage<{ title: string }>((data, options) => {
 *   renderInitialTree(data.title, options.initPage);
 * });
 * ```
 */
export function onRenderPage<T = Record<string, unknown>>(
  listener: (data: Readonly<T>, options: Readonly<MTSRenderOptions>) => void,
): Unsubscribe {
  return hostOnRenderPage(globalThis as unknown as HostGlobalScope, listener);
}

/** @internal */
export function hostOnRenderPage<T = Record<string, unknown>>(
  host: HostGlobalScope,
  listener: (data: Readonly<T>, options: Readonly<MTSRenderOptions>) => void,
): Unsubscribe {
  const state = getAliveMTSState(host);
  return subscribeListener(
    state.renderListeners,
    listener as (
      data: Record<string, unknown>,
      options: MTSRenderOptions,
    ) => void,
  );
}

/**
 * Subscribe to host page data updates and resets on MTS.
 *
 * @remarks
 * Fires for non-reload host data updates (`!options.reloadTemplate`). When
 * `options.resetPageData` is `true`, replace current state rather than merging
 * an incremental patch. Preserve `options` with the work and pass it to
 * {@link flushElementTree} when submitting changes, including deferred flushes.
 *
 * Register synchronously before host input arrives; payloads are read-only, not
 * replayed, and not automatically merged into DSL state.
 *
 * @typeParam T - Expected shape of the incoming data payload.
 * @param listener - Callback invoked with the update payload and {@link MTSUpdateOptions}.
 * @returns An idempotent {@link Unsubscribe} disposer.
 *
 * @example
 * ```ts
 * import { flushElementTree, onUpdateData } from '@lynx-js/lynx-runtime/mts';
 *
 * onUpdateData<{ count: number }>((data, options) => {
 *   applyState(data, { reset: options.resetPageData });
 *   flushElementTree(options);
 * });
 * ```
 */
export function onUpdateData<T = Record<string, unknown>>(
  listener: (data: Readonly<T>, options: Readonly<MTSUpdateOptions>) => void,
): Unsubscribe {
  return hostOnUpdateData(globalThis as unknown as HostGlobalScope, listener);
}

/** @internal */
export function hostOnUpdateData<T = Record<string, unknown>>(
  host: HostGlobalScope,
  listener: (data: Readonly<T>, options: Readonly<MTSUpdateOptions>) => void,
): Unsubscribe {
  const state = getAliveMTSState(host);
  return subscribeListener(
    state.updateListeners,
    listener as (
      data: Record<string, unknown>,
      options: MTSUpdateOptions,
    ) => void,
  );
}

/**
 * Subscribe to host template reloads on MTS.
 *
 * @remarks
 * Fires when `options.reloadTemplate === true`. The runtime refreshes
 * {@link getInitData} before invoking reload listeners. Preserve `options` with
 * the work and pass it to {@link flushElementTree} when submitting changes.
 *
 * A reload does not imply page destruction or automatic cleanup of the previous
 * DSL entry; retire old registrations manually via their {@link Unsubscribe}
 * disposers.
 *
 * @typeParam T - Expected shape of the reload payload.
 * @param listener - Callback invoked with the reload payload and {@link MTSReloadOptions}.
 * @returns An idempotent {@link Unsubscribe} disposer.
 */
export function onReload<T = Record<string, unknown>>(
  listener: (data: Readonly<T>, options: Readonly<MTSReloadOptions>) => void,
): Unsubscribe {
  return hostOnReload(globalThis as unknown as HostGlobalScope, listener);
}

/** @internal */
export function hostOnReload<T = Record<string, unknown>>(
  host: HostGlobalScope,
  listener: (data: Readonly<T>, options: Readonly<MTSReloadOptions>) => void,
): Unsubscribe {
  const state = getAliveMTSState(host);
  return subscribeListener(
    state.reloadListeners,
    listener as (
      data: Record<string, unknown>,
      options: MTSReloadOptions,
    ) => void,
  );
}

/**
 * Subscribe to host `GlobalProps` updates on MTS.
 *
 * @remarks
 * Treat the delivered object as read-only; mutating it affects shared host state.
 * Earlier notifications are not replayed. Pass `options` to {@link flushElementTree}
 * after applying the update, even when the element tree itself is unchanged.
 *
 * @typeParam T - Expected shape of `GlobalProps`.
 * @param listener - Callback invoked with updated `GlobalProps` and optional {@link MTSFlushContext}.
 * @returns An idempotent {@link Unsubscribe} disposer.
 */
export function onGlobalPropsChanged<T = Record<string, unknown>>(
  listener: (
    globalProps: Readonly<T>,
    options?: Readonly<MTSFlushContext>,
  ) => void,
): Unsubscribe {
  return hostOnGlobalPropsChanged(
    globalThis as unknown as HostGlobalScope,
    listener,
  );
}

/** @internal */
export function hostOnGlobalPropsChanged<T = Record<string, unknown>>(
  host: HostGlobalScope,
  listener: (
    globalProps: Readonly<T>,
    options?: Readonly<MTSFlushContext>,
  ) => void,
): Unsubscribe {
  const state = getAliveMTSState(host);
  return subscribeListener(
    state.globalPropsListeners,
    listener as (
      globalProps: Record<string, unknown>,
      options?: MTSFlushContext,
    ) => void,
  );
}

/**
 * Register the synchronous single-owner `processData` hook on MTS.
 *
 * @remarks
 * Native consumes the return value synchronously; `PromiseLike` return values are
 * rejected at the type level. Across Native and Web, an absent `TemplateData`
 * (`undefined` or `null`) is normalized to `{}` and an empty default
 * `processorName` (`""`) is normalized to `undefined`.
 *
 * Registering a new processor replaces the previous active processor. Disposing
 * the active processor or destroying the page restores the identity processor;
 * disposing a replaced registration is a no-op. Install before the host processes
 * its first input, as earlier data cannot be reprocessed retroactively.
 *
 * @typeParam TInput - Expected shape of raw host input data.
 * @typeParam TOutput - Shape of the transformed data returned to the host.
 * @param processor - Synchronous transformation function invoked by the host before dispatching data.
 * @returns An idempotent {@link Unsubscribe} disposer.
 *
 * @example
 * ```ts
 * import { setDataProcessor } from '@lynx-js/lynx-runtime/mts';
 *
 * const stop = setDataProcessor((raw, processorName) => ({
 *   ...raw,
 *   processorName,
 * }));
 * ```
 */
export function setDataProcessor<
  TInput = Record<string, unknown>,
  TOutput = Record<string, unknown>,
>(
  processor: (
    data: TInput,
    processorName?: string,
  ) => TOutput & ({ then?: never } | null | undefined),
): Unsubscribe {
  return hostSetDataProcessor(
    globalThis as unknown as HostGlobalScope,
    processor,
  );
}

/** @internal */
export function hostSetDataProcessor<
  TInput = Record<string, unknown>,
  TOutput = Record<string, unknown>,
>(
  host: HostGlobalScope,
  processor: (
    data: TInput,
    processorName?: string,
  ) => TOutput & ({ then?: never } | null | undefined),
): Unsubscribe {
  return registerSingleOwnerSlot(
    host,
    'processData',
    defaultProcessData,
    (data: unknown, processorName?: string): unknown =>
      processor(
        (data ?? {}) as TInput,
        processorName === '' ? undefined : processorName,
      ),
  );
}

/**
 * Register the synchronous single-owner `getPageData` hook on MTS.
 *
 * @remarks
 * Invoked by Native `GetCurrentData` / `GetPageDataByKey` to query the DSL's
 * current state synchronously (`PromiseLike` results are rejected at the type
 * level). Install before host queries occur.
 *
 * The latest registration wins; disposing the active getter restores `null`
 * rather than the previous getter. The runtime does not create or maintain DSL
 * state on its own.
 *
 * @typeParam T - Shape of the page data snapshot returned to the host.
 * @param getter - Synchronous callback returning the current data snapshot or `null`.
 * @returns An idempotent {@link Unsubscribe} disposer.
 */
export function setPageDataGetter<T = Record<string, unknown>>(
  getter: (keys?: string[]) => (T & { then?: never }) | null,
): Unsubscribe {
  return hostSetPageDataGetter(
    globalThis as unknown as HostGlobalScope,
    getter,
  );
}

/** @internal */
export function hostSetPageDataGetter<T = Record<string, unknown>>(
  host: HostGlobalScope,
  getter: (keys?: string[]) => (T & { then?: never }) | null,
): Unsubscribe {
  return registerSingleOwnerSlot(
    host,
    'getPageData',
    defaultGetPageData,
    (keys?: string[]): unknown => getter(keys),
  );
}
