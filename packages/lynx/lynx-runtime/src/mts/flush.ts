// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { getAliveMTSState } from './host.js';
import type { HostGlobalScope } from '../common/host-types.js';
import type { MTSFlushOptions } from '../common/types.js';

/**
 * Submit the MTS page root element tree to the host.
 *
 * @remarks
 * Wraps the host's `__FlushElementTree` entrypoint for page-root submission only
 * and accepts {@link MTSFlushOptions} as its sole argument (unlike the two-argument
 * element PAPI `__FlushElementTree(target, options)`). Returning does not imply
 * layout or paint completion, and there is no completion `Promise`.
 *
 * Preserve the originating update, reload, or `GlobalProps` context options and
 * pass them here, even for an empty update. First-screen render is submitted by
 * the host when {@link onRenderPage} returns.
 *
 * Requires a live MTS host with `__FlushElementTree`; throws if the host is destroyed.
 *
 * @param options - Optional {@link MTSFlushOptions} and pass-through host flush context.
 *
 * @example
 * ```ts
 * import { flushElementTree, onUpdateData } from '@lynx-js/lynx-runtime/mts';
 *
 * onUpdateData((data, options) => {
 *   patchTree(data);
 *   flushElementTree({ ...options, timingFlag: 'update_done' });
 * });
 * ```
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
 * Schedule a coalesced page-root flush on the next host animation frame.
 *
 * @remarks
 * Multiple calls on the same MTS host coalesce into a single optionless
 * {@link flushElementTree} call until the scheduled callback begins. Calls made
 * during that flush schedule a subsequent callback. Explicit
 * {@link flushElementTree} calls remain independent and do not cancel a pending
 * request.
 *
 * Use only for DSL-owned updates that require no host flush options; host updates,
 * reloads, and `GlobalProps` changes must still submit their originating options
 * via {@link flushElementTree}.
 *
 * Pending requests are invalidated on reload and canceled/invalidated on observed
 * host destruction. Requires a live MTS host with global `requestAnimationFrame`
 * and `__FlushElementTree`. This schedules submission only: it does not defer
 * element mutations, guarantee a single flush per display frame, or signal
 * layout/paint completion.
 *
 * @example
 * ```ts
 * import { requestNextFlush } from '@lynx-js/lynx-runtime/mts';
 *
 * function scheduleMutation(node: unknown) {
 *   mutateElement(node);
 *   requestNextFlush();
 * }
 * ```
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
