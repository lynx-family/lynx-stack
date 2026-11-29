// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

interface BundleListener {
  resolve(bundleName: string): void;
  reject(error: unknown): void;
}

// Native bundle names belong to the Lynx runtime that resolved them.
const runtimeBundles = new WeakMap<
  typeof lynx,
  Map<string, string | BundleListener[]>
>();

/**
 * Request an island on either thread and return its bundle name if
 * immediately available. Pass undefined for an inline entry in the host card.
 * A pending external fetch returns undefined and warms the native cache.
 * @public
 */
export function requestIslandBundle(
  entry: string | undefined,
): string | undefined {
  return fetchIslandBundle(entry);
}

export function fetchIslandBundle(
  entry: string | undefined,
  listener?: BundleListener,
): string | undefined {
  if (entry === undefined) {
    const bundleName = '__Card__';
    listener?.resolve(bundleName);
    return bundleName;
  }
  let bundles = runtimeBundles.get(lynx);
  if (!bundles) {
    bundles = new Map();
    runtimeBundles.set(lynx, bundles);
  }
  const cached = bundles.get(entry);
  if (typeof cached === 'string') {
    listener?.resolve(cached);
    return cached;
  }
  if (cached) {
    if (listener) cached.push(listener);
    return undefined;
  }

  const listeners = listener ? [listener] : [];
  bundles.set(entry, listeners);
  const fail = (error: unknown): void => {
    bundles.delete(entry);
    for (const waiter of listeners) waiter.reject(error);
  };

  // A cache hit invokes the native callback before fetchIslandBundle returns.
  let ready: string | undefined;
  try {
    lynx.fetchBundle(entry, {}).then(info => {
      if (info?.code !== 0 || !info.url) {
        fail(
          new Error(
            `Failed to fetch ${entry} (${info?.code}): ${info?.error_msg}`,
          ),
        );
        return;
      }
      ready = info.url;
      bundles.set(entry, info.url);
      for (const waiter of listeners) waiter.resolve(info.url);
    });
  } catch (error) {
    fail(error);
  }
  return ready;
}
