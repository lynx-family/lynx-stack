// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import '../../runtime-marker.js';
import '../../lynx.js';

import type { ComponentType } from 'preact';

import type { PageRegistration } from './page/protocol.js';
import { createPageRuntime } from './page/runtime.js';

const components = new Map<string, PageRegistration>();
const initialized = new Set<boolean>();

/**
 * Registers components for independent native pages in a Snapshot bundle.
 *
 * Import this opt-in entry on both runtime threads. The entry can register pages
 * without calling `root.render`. Native hosts control creation, props updates, reload and
 * destruction; each page ID identifies one lifetime and must not be reused.
 *
 * This experimental entry supports Snapshot main-page bundles. Element Template
 * and standalone lazy bundles are not supported. Ordered ref operations require
 * Lynx SDK 2.16 or later.
 *
 * @example
 * ```tsx
 * import { PageRegistry } from '@lynx-js/react/experimental/page';
 *
 * PageRegistry.registerComponent('Message', ({ pageId }) =>
 *   function Message({ text }) {
 *     return <text id={pageId}>{String(text)}</text>;
 *   }
 * );
 * ```
 * @experimental
 * @public
 */
export const PageRegistry: {
  /**
   * Registers a provider that selects a component separately for each host instance.
   * @param componentName - The name used by the native create command.
   * @param provider - Called once per instance on each thread with its page ID.
   * @param options - Ordered CSS sections imported with `?sheet` for independent native pages.
   */
  registerComponent(
    componentName: string,
    provider: (instance: { pageId: string }) => ComponentType<Record<string, unknown>>,
    options?: { styleSheets?: readonly string[] },
  ): void;
} = {
  registerComponent(componentName, provider, options) {
    components.set(componentName, { provider, styleSheets: options?.styleSheets ?? [] });
    if (!initialized.has(__MAIN_THREAD__)) {
      const thread = __MAIN_THREAD__;
      createPageRuntime(components, () => initialized.delete(thread));
      initialized.add(thread);
    }
  },
};
