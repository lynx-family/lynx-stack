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
 * Keep this context with its work, including when submission is deferred.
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
 * Context for one host page data update or reset. Keep this context with its work
 * and pass it to `flushElementTree`, including when submission is deferred.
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
 * Context for one host template reload on MTS. Keep this context with its work
 * and pass it to `flushElementTree`, including when submission is deferred.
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
 * Synchronous raw event handler registered via {@link BTSPageRuntime.setEventHandler}
 * for both page events (when `componentId` is omitted) and component events.
 */
export type BTSEventHandler<T = unknown> = (
  this: void,
  handlerName: string,
  data: T,
  componentId?: string,
) => unknown;

/** Capabilities bound to one host App instance; retain this handle across asynchronous work. */
export interface BTSPageRuntime {
  /**
   * True from the start of BTS page destruction, including inside teardown callbacks.
   *
   * @since Lynx 2.14
   */
  isDestroyed(this: void): boolean;
  /** Read live host environment information for the bound page. */
  getSystemInfo(this: void): Readonly<LynxSystemInfo>;
  /**
   * Create a host performance pipeline on BTS without imposing DSL timing stages.
   * Returns `undefined` when the bound page is destroyed or the host does not
   * provide a usable non-empty `pipelineID`.
   */
  createPipeline(
    this: void,
    options?: CreatePipelineOptions,
  ): CreatedPipelineOptions | undefined;
  /**
   * Mark a host timing key on BTS; the DSL decides whether a key needs timestamps.
   * No-ops when the bound page is destroyed, `pipeline` has no non-empty
   * identifier, `timingKey` is empty, or the host lacks timing support.
   */
  markTiming(
    this: void,
    pipeline: string | PipelineOptions | undefined,
    timingKey: string,
  ): void;
  /**
   * Detached records and arrays for mutable DSL state; opaque values remain shared.
   * Overlays the current round's processed initial or `onReload` `TemplateData`
   * onto the template's static `_params.initData` (`encoded_data`), replacing
   * previous dynamic keys across reloads while preserving static template keys.
   * Incremental updates do not change this baseline. Remains readable after destruction.
   */
  getInitData<T = Record<string, unknown>>(this: void): T;
  /**
   * Borrow the bound page's current host GlobalProps without copying
   * (defaults to `{}` when the host has not injected GlobalProps).
   * Treat the entire value as read-only, including nested objects; Readonly is
   * shallow and no freeze is applied. If a DSL mutates its own root GlobalProps
   * object in place (e.g. via `Object.assign`), shallow-copy
   * `{ ...page.getGlobalProps() }` during bootstrap.
   * Tracked automatically from `bindPage()` and remains readable after destruction.
   */
  getGlobalProps<T = Record<string, unknown>>(this: void): Readonly<T>;
  /** Subscribe to host GlobalProps updates without replaying earlier notifications. */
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
   * Payloads are read-only. The DSL owns merge/reset state and rendering;
   * registering a listener does not replay earlier updates.
   */
  onUpdateData<T = Record<string, unknown>>(
    this: void,
    listener: (data: Readonly<T>, options: Readonly<BTSUpdateOptions>) => void,
  ): Unsubscribe;
  /**
   * Subscribe to host template reloads on BTS (`tt.onAppReload`).
   * Runtime refreshes `getInitData()` by overlaying the reload payload onto
   * template static `_params.initData` before invoking listeners.
   * A reload notification alone does not destroy the bound App or retire DSL resources.
   */
  onReload<T = Record<string, unknown>>(
    this: void,
    listener: (data: Readonly<T>, options: Readonly<BTSReloadOptions>) => void,
  ): Unsubscribe;
  /**
   * Subscribe to host global events delivered to this page's `GlobalEventEmitter`
   * (such as client `sendGlobalEvent`, `exposure` / `disexposure`, and
   * `keyboardstatuschanged`) while the page and emitter are available.
   *
   * @remarks
   * Resolves `GlobalEventEmitter` from the bound page so asynchronous subscriptions
   * in a shared `LynxGroup` context remain isolated from peer pages. Shares one host
   * listener per event `name` on this page, deduplicates identical `(name, listener)`
   * callbacks, forwards all positional arguments with `undefined` `this`, and removes
   * all listeners before DSL `onDestroy` callbacks run. Does not replay earlier events
   * or validate `Args` at runtime; dispose when an owning entry retires across in-place
   * reloads (`onReload`).
   */
  onGlobalEvent<Args extends unknown[] = unknown[]>(
    this: void,
    name: string,
    listener: (this: void, ...args: Args) => void,
  ): Unsubscribe;
  /**
   * Claim both raw page and component event slots with one synchronous handler.
   * Latest registration wins; disposal clears the current handler without restoring
   * an earlier owner. Page events have no componentId; component events retain it.
   * Return values and exceptions pass through to the host (synchronous return values
   * are consumed on Native; Web event RPC is one-way); Promises are not awaited
   * and false is ordinary data, not cancellation. Register only while the page is alive.
   */
  setEventHandler<T = unknown>(
    this: void,
    handler: BTSEventHandler<T>,
  ): Unsubscribe;
  /**
   * Send to this bound page's MTS; returns no receipt and does not wait for execution.
   * Requires a live page and its host peer proxy. Install the receiver before sending:
   * there is no startup queue, retry, RPC, or cross-type ordering guarantee.
   * T constrains the caller only; it does not validate the peer's payload.
   */
  sendMessage<T = undefined>(
    this: void,
    type: string,
    ...args: undefined extends T ? [data?: T] : [data: T]
  ): void;
  /**
   * Subscribe to raw payloads from this page's MTS while the page and proxy are available.
   * Identical callbacks for a type share a registration. Dispose when the owning entry
   * retires; page destruction also removes listeners. No replay or payload validation.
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
   * Host template reload (`onReload`) does **not** trigger host destruction unless
   * the DSL explicitly invokes `callDestroyLifetimeFun()` before `reloadCard()`.
   * Runtime objects recreated across in-place reloads must invoke the returned
   * `Unsubscribe` disposer when retiring so listeners do not accumulate.
   *
   * @param listener - Callback invoked synchronously when BTS page destruction begins.
   * @returns An idempotent disposer that unsubscribes `listener`.
   * @since Lynx 2.14
   */
  onDestroy(this: void, listener: () => void): Unsubscribe;
}
