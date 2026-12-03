// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/** Identifies an island in the current bundle or an external bundle. @public */
export interface IslandEntry {
  /**
   * External bundle URL, or `'default'` for a resource compiled with the calling
   * Island runtime. An omitted URL selects that local resource, including
   * inside an external bundle; no fetch or wait is performed.
   * @defaultValue 'default'
   */
  url?: string;
  /** Logical entry name, or the resource name configured in the current build. */
  name: string;
  /**
   * Choose asynchronous loading or wait up to five seconds for the bundle on Native.
   * A synchronous wait can include the island in the host's first frame and adds
   * resource loading time to rendering. Timeouts and hosts without `wait` continue
   * loading asynchronously; background readiness is signaled separately.
   * Local resources are already available and ignore this loading policy.
   * @defaultValue 'async'
   * @example
   * ```tsx
   * <Island entry={{ url: bundleUrl, name: 'card', mode: 'sync' }} props={{ title: 'Hello' }} />
   * ```
   */
  mode?: 'async' | 'sync';
}
