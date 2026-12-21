// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { IslandEntry } from './entry.js';

interface BundleListener {
  resolve(bundleName: string): void;
  reject(error: unknown): void;
}

type BundleResponse =
  | ReturnType<typeof lynx.fetchBundle>
  | Promise<{ url: string; code: number; errorMsg: string }>;

interface PendingBundle {
  listeners: BundleListener[];
  response?: BundleResponse;
  waited: boolean;
}

const SYNC_TIMEOUT_SECONDS = 5;
const bundles = new Map<
  string,
  string | PendingBundle | { error: unknown }
>();

/**
 * Request an external island on either thread and return its bundle name if
 * available before returning. A pending fetch returns undefined and warms the native cache.
 * @param url - External bundle URL. Omit or use `'default'` for resources bundled with the calling runtime.
 * @param mode - Use `'sync'` to wait up to five seconds on Native. Timeouts and
 * hosts without `wait` continue asynchronously. Concurrent consumers share the
 * request and make at most one synchronous wait per request. Defaults to `'async'`.
 * @example
 * ```ts
 * const bundleName = requestIslandBundle(bundleUrl, 'sync');
 * ```
 * @public
 */
export function requestIslandBundle(
  url = 'default',
  mode: IslandEntry['mode'] = 'async',
): string | undefined {
  return fetchIslandBundle(url, undefined, mode);
}

export function hasResolvedIslandBundle(url = 'default'): boolean {
  return url === 'default' || typeof bundles.get(url) === 'string';
}

export function clearFailedIslandBundle(url = 'default'): void {
  const cached = bundles.get(url);
  if (cached && typeof cached === 'object' && 'error' in cached) {
    bundles.delete(url);
  }
}

function resolveBundle(
  url: string,
  pending: PendingBundle,
  bundleName: string,
): void {
  if (bundles.get(url) !== pending) return;
  bundles.set(url, bundleName);
  for (const waiter of pending.listeners) waiter.resolve(bundleName);
}

function waitForBundle(url: string, pending: PendingBundle): void {
  const response = pending.response;
  if (
    pending.waited || !response || !('wait' in response)
    || typeof response.wait !== 'function'
  ) return;
  pending.waited = true;
  try {
    const info = response.wait(SYNC_TIMEOUT_SECONDS);
    if (info?.code === 0 && info.url) resolveBundle(url, pending, info.url);
  } catch {
    // A wait failure does not cancel the request or replace its eventual result.
  }
}

export function fetchIslandBundle(
  url: string,
  listener?: BundleListener,
  mode: IslandEntry['mode'] = 'async',
): string | undefined {
  if (url === 'default') {
    listener?.resolve(url);
    return url;
  }
  const cached = bundles.get(url);
  if (typeof cached === 'string') {
    listener?.resolve(cached);
    return cached;
  }
  if (cached) {
    if ('error' in cached) listener?.reject(cached.error);
    else {
      if (listener) cached.listeners.push(listener);
      if (mode === 'sync') waitForBundle(url, cached);
    }
    const ready = bundles.get(url);
    return typeof ready === 'string' ? ready : undefined;
  }

  const pending: PendingBundle = {
    listeners: listener ? [listener] : [],
    waited: false,
  };
  bundles.set(url, pending);
  const fail = (error: unknown): void => {
    if (bundles.get(url) !== pending) return;
    bundles.set(url, { error });
    for (const waiter of pending.listeners) waiter.reject(error);
  };

  // A cache hit invokes the native callback before fetchIslandBundle returns.
  try {
    const response = pending.response = lynx.fetchBundle(
      url,
      {},
    ) as BundleResponse;
    const completion = response.then(info => {
      if (bundles.get(url) !== pending) return;
      if (info?.code !== 0 || !info.url) {
        const reason = info
          && ('errorMsg' in info ? info.errorMsg : info.error_msg);
        fail(new Error(`Failed to fetch ${url} (${info?.code}): ${reason}`));
        return;
      }
      resolveBundle(url, pending, info.url);
    });
    completion?.catch(fail);
    if (mode === 'sync' && bundles.get(url) === pending) {
      waitForBundle(url, pending);
    }
  } catch (error) {
    fail(error);
  }
  const ready = bundles.get(url);
  return typeof ready === 'string' ? ready : undefined;
}
