// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { getAliveMTSState, isMTSHostDestroyed } from './host.js';
import type { MTSHostState } from './host.js';
import type {
  HostContextProxy,
  HostGlobalScope,
} from '../common/host-types.js';
import { subscribeMessage } from '../common/messages.js';
import { createHostPipeline, markHostTiming } from '../common/performance.js';
import type {
  CreatePipelineOptions,
  CreatedPipelineOptions,
  LynxSystemInfo,
  PipelineOptions,
  Unsubscribe,
} from '../common/types.js';

function resolveSystemInfo(host: HostGlobalScope): LynxSystemInfo {
  return host.lynx?.SystemInfo ?? host.SystemInfo ?? {};
}

function getJSContext(
  host: HostGlobalScope,
  state: MTSHostState,
): HostContextProxy {
  let proxy = state.jsContext;
  if (!proxy) {
    proxy = host.lynx?.getJSContext?.();
    if (!proxy) {
      throw new Error('[lynx-runtime/mts] requires lynx.getJSContext()');
    }
    state.jsContext = proxy;
  }
  return proxy;
}

/**
 * Read live host environment information on MTS without initializing MTS input bindings.
 *
 * @returns Read-only view of the host {@link LynxSystemInfo}.
 */
export function getSystemInfo(): Readonly<LynxSystemInfo> {
  return hostGetSystemInfo(globalThis as unknown as HostGlobalScope);
}

/** @internal */
export function hostGetSystemInfo(
  host: HostGlobalScope,
): Readonly<LynxSystemInfo> {
  if (!isMTSHostDestroyed(host) && host.lynx?.SystemInfo && !host.SystemInfo) {
    // Native UpdateScreenMetrics updates global `SystemInfo.pixelRatio` in place.
    host.SystemInfo = host.lynx.SystemInfo;
  }
  return resolveSystemInfo(host);
}

/**
 * Create a host performance pipeline on MTS without imposing DSL timing stages.
 *
 * @param options - Optional {@link CreatePipelineOptions} describing the pipeline origin and timing metadata.
 * @returns The {@link CreatedPipelineOptions} with an assigned `pipelineID`, or `undefined` if the host is destroyed or does not provide a usable non-empty `pipelineID`.
 */
export function createPipeline(
  options?: CreatePipelineOptions,
): CreatedPipelineOptions | undefined {
  return hostCreatePipeline(globalThis as unknown as HostGlobalScope, options);
}

/** @internal */
export function hostCreatePipeline(
  host: HostGlobalScope,
  options?: CreatePipelineOptions,
): CreatedPipelineOptions | undefined {
  if (isMTSHostDestroyed(host)) return undefined;
  return createHostPipeline(host.lynx?.performance, options, 'mts');
}

/**
 * Mark a host performance timing key on MTS.
 *
 * @remarks
 * The DSL decides whether a key requires timestamps. No-ops when the host is
 * destroyed, `pipeline` does not resolve to a non-empty `pipelineID`,
 * `timingKey` is empty, or the host lacks timing support.
 *
 * @param pipeline - A `pipelineID` string, a {@link PipelineOptions} object containing `pipelineID`, or `undefined`.
 * @param timingKey - Non-empty timing milestone name recorded on the pipeline.
 */
export function markTiming(
  pipeline: string | PipelineOptions | undefined,
  timingKey: string,
): void {
  return hostMarkTiming(
    globalThis as unknown as HostGlobalScope,
    pipeline,
    timingKey,
  );
}

/** @internal */
export function hostMarkTiming(
  host: HostGlobalScope,
  pipeline: string | PipelineOptions | undefined,
  timingKey: string,
): void {
  if (isMTSHostDestroyed(host)) return;
  markHostTiming(host.lynx?.performance, pipeline, timingKey);
}

/**
 * Send a named fire-and-forget message from MTS to this page's BTS.
 *
 * @remarks
 * Requires a live MTS host and its peer proxy. This runtime layer adds no
 * startup queue, retry, RPC receipt, or cross-type ordering guarantee, and
 * returns without waiting for BTS execution; install the BTS receiver before
 * sending rather than relying on host-specific buffering. The type parameter
 * `T` constrains the caller only without validating payloads at runtime.
 *
 * @typeParam T - Payload type (`undefined` allows omitting the second argument).
 * @param type - Channel or event name matched by the BTS receiver.
 * @param args - Optional second argument (`data`), passed directly as `sendMessage(type, data)` and required when `T` does not include `undefined`.
 *
 * @example
 * ```ts
 * import { sendMessage } from '@lynx-js/lynx-runtime/mts';
 *
 * sendMessage('ready');
 * sendMessage<{ count: number }>('sync-state', { count: 1 });
 * ```
 */
export function sendMessage<T = undefined>(
  type: string,
  ...args: undefined extends T ? [data?: T] : [data: T]
): void;
export function sendMessage(type: string, data?: unknown): void {
  return hostSendMessage(globalThis as unknown as HostGlobalScope, type, data);
}

/** @internal */
export function hostSendMessage(
  host: HostGlobalScope,
  type: string,
  data?: unknown,
): void {
  const state = getAliveMTSState(host);
  getJSContext(host, state).dispatchEvent({ type, data });
}

/**
 * Subscribe to named messages sent from this page's BTS.
 *
 * @remarks
 * Delivers `event.data` as provided by the host peer proxy without runtime
 * validation for `T` (some hosts, such as Web, may normalize `null`/`undefined`
 * payloads to `{}`). Requires a live MTS host and peer proxy; messages sent
 * before subscribing are not replayed by this runtime. Identical
 * `(type, listener)` pairs share a single registration. Dispose when the owning
 * entry retires; observed page destruction also removes listeners.
 *
 * @typeParam T - Expected payload type delivered to `listener`.
 * @param type - Channel or event name to subscribe to.
 * @param listener - Callback invoked with each payload delivered by the host on `type`.
 * @returns An idempotent {@link Unsubscribe} disposer.
 *
 * @example
 * ```ts
 * import { onMessage } from '@lynx-js/lynx-runtime/mts';
 *
 * const stop = onMessage<{ count: number }>('set-count', (payload) => {
 *   console.log(payload.count);
 * });
 * ```
 */
export function onMessage<T = unknown>(
  type: string,
  listener: (this: void, data: T) => void,
): Unsubscribe {
  return hostOnMessage(
    globalThis as unknown as HostGlobalScope,
    type,
    listener,
  );
}

/** @internal */
export function hostOnMessage<T = unknown>(
  host: HostGlobalScope,
  type: string,
  listener: (this: void, data: T) => void,
): Unsubscribe {
  const state = getAliveMTSState(host);
  const proxy = getJSContext(host, state);
  state.messages ??= new Map();
  return subscribeMessage(state.messages, proxy, type, listener);
}
