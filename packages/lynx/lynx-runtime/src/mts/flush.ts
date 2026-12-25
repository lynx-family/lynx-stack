// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { getAliveMTSState } from './host.js';
import type { HostGlobalScope } from '../common/host-types.js';
import type { MTSFlushOptions } from '../common/types.js';

/**
 * Submit the page root element tree (`__FlushElementTree`); returning does not imply layout or paint completion.
 * Unlike the 2-arg PAPI `__FlushElementTree(target, options)`, `flushElementTree(options)`
 * flushes the page root only and accepts `MTSFlushOptions` as its first argument.
 * Preserve the originating update/reload/GlobalProps options, even for an empty
 * update. First-screen render is submitted by the host when its callback returns.
 * Requires a live MTS host with __FlushElementTree; throws if destroyed.
 * There is no completion Promise.
 */
export function flushElementTree(options?: Readonly<MTSFlushOptions>): void {
  return hostFlushElementTree(
    globalThis as unknown as HostGlobalScope,
    options,
  );
}

/** @internal */
export function hostFlushElementTree(
  host: HostGlobalScope,
  options?: Readonly<MTSFlushOptions>,
): void {
  getAliveMTSState(host);
  const flush = host.__FlushElementTree!;
  if (options === undefined) {
    // Call 0-arg __FlushElementTree() directly when no options are provided.
    flush();
    return;
  }
  const rawOptions = options as Readonly<
    MTSFlushOptions & {
      __lynx_timing_flag?: string | undefined;
    }
  >;
  flush(
    undefined,
    rawOptions.timingFlag !== undefined
      && rawOptions.__lynx_timing_flag === undefined
      ? { ...rawOptions, __lynx_timing_flag: rawOptions.timingFlag }
      : rawOptions,
  );
}

/**
 * Request a page-root flush (`flushElementTree()`) in a host animation frame callback.
 *
 * Multiple calls on the same MTS host coalesce until the scheduled callback begins.
 * Calls made during that flush schedule a subsequent callback. Explicit
 * `flushElementTree()` calls remain independent and do not cancel a pending request.
 *
 * Use only for DSL-owned updates that require no host flush options; host updates,
 * reloads, and GlobalProps changes must still submit their originating options via
 * `flushElementTree(options)`.
 *
 * Pending requests are invalidated on reload and canceled/invalidated on observed
 * host destruction. Requires a live MTS host with global `requestAnimationFrame`
 * and `__FlushElementTree`.
 *
 * This schedules submission only: it does not defer element mutations, guarantee a
 * single flush per display frame, or signal layout/paint completion.
 */
export function requestNextFlush(): void {
  return hostRequestNextFlush(globalThis as unknown as HostGlobalScope);
}

/** @internal */
export function hostRequestNextFlush(host: HostGlobalScope): void {
  const state = getAliveMTSState(host);
  if (state.pendingFlush) return;
  const cancel = (): void => {
    host.cancelAnimationFrame?.(id);
  };
  const id = host.requestAnimationFrame!(() => {
    if (state.pendingFlush !== cancel) return;
    state.pendingFlush = undefined;
    hostFlushElementTree(host);
  });
  state.pendingFlush = cancel;
}
