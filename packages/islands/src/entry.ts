// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/** Identifies a logical entry in an external island bundle. @public */
export interface IslandEntry {
  /** URL of the external island bundle. */
  url: string;
  /** Logical entry name in the external bundle. */
  name: string;
  /**
   * Choose asynchronous loading or wait up to five seconds for the bundle on Native.
   * A synchronous wait can include the island in the host's first frame and adds
   * resource loading time to rendering. Timeouts and hosts without `wait` continue
   * loading asynchronously; background readiness is signaled separately.
   * @defaultValue 'async'
   * @example
   * ```tsx
   * <Island entry={{ url: bundleUrl, name: 'card', mode: 'sync' }} props={{ title: 'Hello' }} />
   * ```
   */
  mode?: 'async' | 'sync';
}
