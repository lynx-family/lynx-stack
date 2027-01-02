// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/** Idempotently remove this registration; does not destroy its page or restore a previous owner. */
export type Unsubscribe = () => void;

/** Host environment and device metrics reported by Lynx. */
export interface LynxSystemInfo {
  /** Host operating system or platform identifier (for example, `'iOS'`, `'Android'`, or `'web'`). */
  platform?: string | undefined;
  /** Device pixel ratio used to scale logical pixels to physical pixels. */
  pixelRatio?: number | undefined;
  /** Screen width in physical pixels reported by the host. */
  pixelWidth?: number | undefined;
  /** Screen height in physical pixels reported by the host. */
  pixelHeight?: number | undefined;
  /** Lynx SDK version string reported by the host. */
  lynxSdkVersion?: string | undefined;
  /** Lynx engine version string reported by the host. */
  engineVersion?: string | undefined;
  /** Host operating system version string. */
  osVersion?: string | undefined;
  /** JavaScript runtime engine identifier (for example, `'quickjs'`, `'v8'`, or `'jsc'`). */
  runtimeType?: string | undefined;
  /** Host-provided theme metadata, when available. */
  theme?: Record<string, unknown> | undefined;
  [key: string]: unknown;
}

/** Options passed to `createPipeline` when starting a host performance pipeline. */
export interface CreatePipelineOptions {
  /** Label identifying the operation that started the pipeline (for example, `'updateData'`). */
  pipelineOrigin?: string | undefined;
  /** Whether the host should collect detailed pipeline timestamps. */
  needTimestamps?: boolean | undefined;
  /** Optional timing flag requested for binding to the created pipeline when supported by the host (empty strings are ignored). */
  timingFlag?: string | undefined;
  /** DSL identifier attached to the pipeline metadata. */
  dsl?: string | undefined;
  /** Pipeline stage name attached to the pipeline metadata. */
  stage?: string | undefined;
}

/** Host performance pipeline descriptor propagated across updates and flush submissions. */
export interface PipelineOptions {
  /** Unique identifier assigned to the pipeline by the host. */
  pipelineID?: string | undefined;
  /** Label identifying the operation that started the pipeline. */
  pipelineOrigin?: string | undefined;
  /** Whether detailed pipeline timestamps are requested. */
  needTimestamps?: boolean | undefined;
  /** DSL identifier attached to the pipeline metadata. */
  dsl?: string | undefined;
  /** Pipeline stage name attached to the pipeline metadata. */
  stage?: string | undefined;
  [key: string]: unknown;
}

/** A successfully created host pipeline, with a usable identifier. */
export interface CreatedPipelineOptions extends PipelineOptions {
  /** Non-empty unique identifier assigned to the created pipeline. */
  pipelineID: string;
}

/** Options delivered by the host with a first-screen `onRenderPage` callback on MTS. */
export interface MTSRenderOptions {
  /** Optional data processor name associated with the initial render payload. */
  processorName?: string | undefined;
  /** Whether the host invoked render as part of template preloading. */
  preLoadTemplate?: boolean | undefined;
  /** Host performance pipeline context associated with the initial render. */
  pipelineOptions?: PipelineOptions | undefined;
  /** Opaque host page root handle provided on engines that pass it during render. */
  initPage?: unknown;
}

/**
 * Host pass-through context carried from MTS lifecycle callbacks into `flushElementTree`.
 *
 * @remarks
 * Keep this context with its associated work and forward it when submitting,
 * including when submission is deferred.
 */
export interface MTSFlushContext {
  /** Preserve the originating host reload context when submitting its changes. */
  reloadTemplate?: boolean | undefined;
  /** Preserve the host update sequence when forwarding or deferring a flush. */
  nativeUpdateDataOrder?: number | undefined;
  /** Host performance pipeline context to carry into `flushElementTree`. */
  pipelineOptions?: PipelineOptions | undefined;
}

/**
 * Context for a host page data update or reset on MTS.
 *
 * @remarks
 * Keep this context with its associated work and pass it to `flushElementTree`,
 * including when submission is deferred.
 */
export interface MTSUpdateOptions extends MTSFlushContext {
  /** Replace current page data rather than merging an incremental update. */
  resetPageData?: boolean | undefined;
  /** Optional data processor name associated with this update payload. */
  processorName?: string | undefined;
  /** Whether the host requested lifecycle hooks to run for this update. */
  triggerLifeCycle?: boolean | undefined;
}

/**
 * Context for a host template reload on MTS.
 *
 * @remarks
 * Keep this context with its associated work and pass it to `flushElementTree`,
 * including when submission is deferred.
 */
export interface MTSReloadOptions extends MTSUpdateOptions {
  /** Reload the template and replace the initial-input baseline. */
  reloadTemplate?: boolean | undefined;
  /** The host reload originated from JS. */
  reloadFromJS?: boolean | undefined;
}

/** Options accepted by `flushElementTree` when submitting the MTS page root. */
export interface MTSFlushOptions extends MTSFlushContext {
  /** Timing flag associated with the active performance pipeline. */
  timingFlag?: string | undefined;
  /**
   * Request layout on submission.
   * @defaultValue `true` (Native default)
   */
  triggerLayout?: boolean | undefined;
  /**
   * Request the client `OnDataUpdated` callback on submission.
   * @defaultValue `false` (Native default)
   */
  triggerDataUpdated?: boolean | undefined;
  /** Allow the unified pixel pipeline to skip resolving an empty patch. */
  emptyPatch?: boolean | undefined;
}

/** Options delivered with a host `onUpdateData` callback on BTS. */
export interface BTSUpdateOptions {
  /** Replace current page data rather than merging an incremental update. */
  resetPageData?: boolean | undefined;
  /** Optional data processor name associated with this update payload. */
  processorName?: string | undefined;
}

/** Options delivered with a host `onReload` callback on BTS. */
export interface BTSReloadOptions {
  /** Optional data processor name associated with this reload payload. */
  processorName?: string | undefined;
}

/**
 * Synchronous raw event handler registered via {@link BTSPageRuntime.setEventHandler}.
 *
 * @typeParam T - Expected event payload type.
 * @param handlerName - Name of the handler invoked by the host.
 * @param data - Event payload delivered by the host.
 * @param componentId - Component identifier for component events, or `undefined` for page-level events.
 * @returns Optional synchronous return value passed back to the host.
 */
export type BTSEventHandler<T = unknown> = (
  this: void,
  handlerName: string,
  data: T,
  componentId?: string,
) => unknown;

/**
 * Page-scoped BTS runtime capabilities bound to one host App instance.
 *
 * @remarks
 * Obtain via `bindPage()` from `@lynx-js/lynx-runtime/bts` during synchronous
 * bootstrap and retain this handle across asynchronous work.
 */
export interface BTSPageRuntime {
  /**
   * Report whether BTS page destruction has started.
   *
   * @remarks
   * Returns `true` from the start of BTS page destruction, including inside
   * {@link BTSPageRuntime.onDestroy} teardown callbacks.
   *
   * @returns `true` once destruction has started; otherwise `false`.
   * @since Lynx 2.14
   */
  isDestroyed(this: void): boolean;
  /**
   * Read live host environment information for the bound page.
   *
   * @returns Read-only view of the host {@link LynxSystemInfo}.
   */
  getSystemInfo(this: void): Readonly<LynxSystemInfo>;
  /**
   * Create a host performance pipeline on BTS without imposing DSL timing stages.
   *
   * @param options - Optional {@link CreatePipelineOptions} describing the pipeline origin and timing metadata.
   * @returns The {@link CreatedPipelineOptions} with an assigned `pipelineID`, or `undefined` when the bound page is destroyed or the host does not provide a usable non-empty `pipelineID`.
   */
  createPipeline(
    this: void,
    options?: CreatePipelineOptions,
  ): CreatedPipelineOptions | undefined;
  /**
   * Mark a host performance timing key on BTS.
   *
   * @remarks
   * The DSL decides whether a key requires timestamps. No-ops when the bound page
   * is destroyed, `pipeline` does not resolve to a non-empty `pipelineID`,
   * `timingKey` is empty, or the host lacks timing support.
   *
   * @param pipeline - A `pipelineID` string, a {@link PipelineOptions} object containing `pipelineID`, or `undefined`.
   * @param timingKey - Non-empty timing milestone name recorded on the pipeline.
   */
  markTiming(
    this: void,
    pipeline: string | PipelineOptions | undefined,
    timingKey: string,
  ): void;
  /**
   * Read a detached copy of the bound page's initial data baseline.
   *
   * @remarks
   * Plain records and arrays are copied for mutable DSL state; opaque objects
   * remain shared by reference. Overlays the current round's processed initial or
   * {@link BTSPageRuntime.onReload} `TemplateData` onto the template's static
   * `_params.initData` (`encoded_data`), replacing previous dynamic keys across
   * reloads while preserving static template keys.
   *
   * Incremental updates do not change this baseline, and the snapshot remains
   * readable after page destruction.
   *
   * @typeParam T - Expected shape of the initial page data.
   * @returns A detached copy of the current initial-data baseline.
   */
  getInitData<T = Record<string, unknown>>(this: void): T;
  /**
   * Borrow the bound page's current host `GlobalProps` without copying.
   *
   * @remarks
   * Defaults to `{}` when the host has not injected `GlobalProps`. Treat the entire
   * value as read-only, including nested objects (`Readonly` is shallow and no
   * freeze is applied). If a DSL mutates its own root `GlobalProps` object in place
   * (for example via `Object.assign`), shallow-copy `{ ...page.getGlobalProps() }`
   * during bootstrap.
   *
   * Tracked automatically from `bindPage()` and remains readable after destruction.
   *
   * @typeParam T - Expected shape of `GlobalProps`.
   * @returns Read-only view of the current `GlobalProps`.
   */
  getGlobalProps<T = Record<string, unknown>>(this: void): Readonly<T>;
  /**
   * Subscribe to host `GlobalProps` updates on BTS.
   *
   * @remarks
   * Earlier notifications are not replayed.
   *
   * @typeParam T - Expected shape of `GlobalProps`.
   * @param listener - Callback invoked with the updated read-only `GlobalProps`.
   * @returns An idempotent {@link Unsubscribe} disposer.
   */
  onGlobalPropsChanged<T = Record<string, unknown>>(
    this: void,
    listener: (globalProps: Readonly<T>) => void,
  ): Unsubscribe;
  /**
   * Subscribe to host incremental data updates and `resetPageData` replacements on BTS.
   *
   * @remarks
   * Subscribes directly to the page's `tt.updateCardData` callback without an
   * MTS-to-BTS forwarding bridge (requires `REACT_NODIFF` bundle DSL on Native,
   * used by standard Rspeedy/ReactLynx, `@lynx-js/rspeedy` Vanilla, and `.lynxml`
   * on hosts that build LynxML bundles as `REACT_NODIFF`; legacy
   * `PackageInstanceDSL::REACT` bundles skip BTS `updateCardData`).
   *
   * Payloads are read-only. The DSL owns merge/reset state and rendering;
   * registering a listener does not replay earlier updates.
   *
   * @typeParam T - Expected shape of the incoming data payload.
   * @param listener - Callback invoked with the update payload and {@link BTSUpdateOptions}.
   * @returns An idempotent {@link Unsubscribe} disposer.
   */
  onUpdateData<T = Record<string, unknown>>(
    this: void,
    listener: (data: Readonly<T>, options: Readonly<BTSUpdateOptions>) => void,
  ): Unsubscribe;
  /**
   * Subscribe to host template reloads on BTS.
   *
   * @remarks
   * Subscribes to `tt.onAppReload`. The runtime refreshes
   * {@link BTSPageRuntime.getInitData} by overlaying the reload payload onto
   * template static `_params.initData` before invoking listeners. A reload
   * notification alone does not destroy the bound App or retire DSL resources.
   *
   * @typeParam T - Expected shape of the reload payload.
   * @param listener - Callback invoked with the reload payload and {@link BTSReloadOptions}.
   * @returns An idempotent {@link Unsubscribe} disposer.
   */
  onReload<T = Record<string, unknown>>(
    this: void,
    listener: (data: Readonly<T>, options: Readonly<BTSReloadOptions>) => void,
  ): Unsubscribe;
  /**
   * Subscribe to host global events delivered to this page's `GlobalEventEmitter`.
   *
   * @remarks
   * Covers host events such as client `sendGlobalEvent`, `exposure` / `disexposure`,
   * and `keyboardstatuschanged` while the page and emitter are available. Resolves
   * `GlobalEventEmitter` from the bound page so asynchronous subscriptions in a
   * shared `LynxGroup` context remain isolated from peer pages.
   *
   * Shares one host listener per event `name` on this page, deduplicates identical
   * `(name, listener)` callbacks, forwards all positional arguments with `undefined`
   * `this`, and removes all listeners before DSL {@link BTSPageRuntime.onDestroy}
   * callbacks run. Does not replay earlier events or validate `Args` at runtime;
   * dispose when an owning entry retires across in-place reloads
   * ({@link BTSPageRuntime.onReload}).
   *
   * @typeParam Args - Positional argument tuple passed to `listener`.
   * @param name - Global event name to subscribe to.
   * @param listener - Callback invoked with the positional event arguments.
   * @returns An idempotent {@link Unsubscribe} disposer.
   *
   * @example
   * ```ts
   * const stop = page.onGlobalEvent<
   *   [status: 'on' | 'off', height: number]
   * >('keyboardstatuschanged', (status, height) => {
   *   console.log(status, height);
   * });
   * ```
   */
  onGlobalEvent<Args extends unknown[] = unknown[]>(
    this: void,
    name: string,
    listener: (this: void, ...args: Args) => void,
  ): Unsubscribe;
  /**
   * Claim both raw page and component event slots with one synchronous handler.
   *
   * @remarks
   * The latest registration wins; disposal clears the current handler without
   * restoring an earlier owner. Page events have no `componentId`; component
   * events retain it.
   *
   * Return values and exceptions pass through to the host (synchronous return
   * values are consumed on Native; Web event RPC is one-way). `Promise` results
   * are not awaited, and `false` is ordinary data rather than cancellation.
   * Register only while the page is alive.
   *
   * @typeParam T - Expected event payload type.
   * @param handler - Synchronous {@link BTSEventHandler} receiving page and component events.
   * @returns An idempotent {@link Unsubscribe} disposer.
   *
   * @example
   * ```ts
   * const stop = page.setEventHandler((handlerName, data, componentId) => {
   *   console.log(handlerName, data, componentId);
   * });
   * ```
   */
  setEventHandler<T = unknown>(
    this: void,
    handler: BTSEventHandler<T>,
  ): Unsubscribe;
  /**
   * Send a named fire-and-forget message to this bound page's MTS.
   *
   * @remarks
   * Requires a live page and its host peer proxy. This runtime layer adds no
   * startup queue, retry, RPC receipt, or cross-type ordering guarantee, and
   * returns without waiting for MTS execution; install the MTS receiver before
   * sending rather than relying on host-specific buffering. The type parameter
   * `T` constrains the caller only without validating payloads at runtime.
   *
   * @typeParam T - Payload type (`undefined` allows omitting the second argument).
   * @param type - Channel or event name matched by the MTS receiver.
   * @param args - Optional second argument (`data`), passed directly as `page.sendMessage(type, data)` and required when `T` does not include `undefined`.
   */
  sendMessage<T = undefined>(
    this: void,
    type: string,
    ...args: undefined extends T ? [data?: T] : [data: T]
  ): void;
  /**
   * Subscribe to messages sent from this page's MTS.
   *
   * @remarks
   * Available while the page and host peer proxy are alive. Delivers `event.data`
   * as provided by the host peer proxy (some hosts, such as Web, may normalize
   * `null`/`undefined` payloads to `{}`). Identical `(type, listener)` pairs
   * share a registration. Dispose when the owning entry retires; page destruction
   * also removes listeners. Missed messages are not replayed by this runtime and
   * `T` does not validate payloads at runtime.
   *
   * @typeParam T - Expected payload type delivered to `listener`.
   * @param type - Channel or event name to subscribe to.
   * @param listener - Callback invoked with each payload delivered by the host on `type`.
   * @returns An idempotent {@link Unsubscribe} disposer.
   */
  onMessage<T = unknown>(
    this: void,
    type: string,
    listener: (this: void, data: T) => void,
  ): Unsubscribe;
  /**
   * Subscribe to BTS page destruction.
   *
   * @remarks
   * Supported across **Lynx SDK 2.14+** on Native (`tt.callDestroyLifetimeFun`)
   * and on Web. Do not also register a `lynx.getNative()` `__DestroyLifetime`
   * listener on BTS, as Native skips `tt.callDestroyLifetimeFun` when one is present.
   * Use this hook to deterministically release page-scoped timers, subscriptions,
   * and shared `LynxGroup` background resources when a page instance is destroyed.
   *
   * In-place host template reloads ({@link BTSPageRuntime.onReload}) do **not**
   * trigger host destruction unless the DSL explicitly invokes
   * `callDestroyLifetimeFun()` before `reloadCard()` (unlike a full host container
   * recreation such as Web `LynxView.reload()`, which destroys the previous
   * instance). Runtime objects recreated across in-place reloads must invoke the
   * returned {@link Unsubscribe} disposer when retiring so listeners do not
   * accumulate.
   *
   * @param listener - Callback invoked synchronously when BTS page destruction begins.
   * @returns An idempotent {@link Unsubscribe} disposer.
   * @since Lynx 2.14
   */
  onDestroy(this: void, listener: () => void): Unsubscribe;
}
