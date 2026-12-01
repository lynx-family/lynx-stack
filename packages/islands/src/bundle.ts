// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

interface BundleListener {
  resolve(bundleName: string): void;
  reject(error: unknown): void;
}

const bundles = new Map<string, string | BundleListener[]>();

/**
 * Request an external island on either thread and return its bundle name if
 * immediately available. A pending fetch returns undefined and warms the native cache.
 * @public
 */
export function requestIslandBundle(url: string): string | undefined {
  return fetchIslandBundle(url);
}

export function fetchIslandBundle(
  url: string,
  listener?: BundleListener,
): string | undefined {
  const cached = bundles.get(url);
  if (typeof cached === 'string') {
    listener?.resolve(cached);
    return cached;
  }
  if (cached) {
    if (listener) cached.push(listener);
    return undefined;
  }

  const listeners = listener ? [listener] : [];
  bundles.set(url, listeners);
  const fail = (error: unknown): void => {
    if (bundles.get(url) !== listeners) return;
    bundles.delete(url);
    for (const waiter of listeners) waiter.reject(error);
  };

  // A cache hit invokes the native callback before fetchIslandBundle returns.
  let ready: string | undefined;
  try {
    lynx.fetchBundle(url, {}).then(info => {
      if (bundles.get(url) !== listeners) return;
      if (info?.code !== 0 || !info.url) {
        fail(
          new Error(
            `Failed to fetch ${url} (${info?.code}): ${info?.error_msg}`,
          ),
        );
        return;
      }
      ready = info.url;
      bundles.set(url, info.url);
      for (const waiter of listeners) waiter.resolve(info.url);
    });
  } catch (error) {
    fail(error);
  }
  return ready;
}
