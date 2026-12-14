// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import '../../runtime-marker.js';
import '../../lynx.js';

import type { ComponentType } from 'preact';

import type { ComponentProvider } from './transfer/protocol.js';
import { createTransferRuntime } from './transfer/runtime.js';

const providers = new Map<string, ComponentProvider>();
const initialized = new Set<boolean>();

/**
 * Registers components rendered by a native Transfer host as independent Snapshot roots.
 *
 * Import this opt-in entry on both runtime threads. Registration does not disable
 * ordinary `root.render`. Native hosts control creation, props updates, reload and
 * destruction; each transfer ID identifies one lifetime and must not be reused.
 *
 * This experimental entry supports Snapshot main-page bundles. Element Template
 * and standalone lazy bundles are not supported. Ordered ref operations require
 * Lynx SDK 2.16 or later.
 *
 * @example
 * ```tsx
 * import { TransferRegistry } from '@lynx-js/react/experimental/transfer';
 *
 * TransferRegistry.registerComponent('Message', ({ transferId }) =>
 *   function Message({ text }) {
 *     return <text id={transferId}>{String(text)}</text>;
 *   }
 * );
 * ```
 * @experimental
 * @public
 */
export const TransferRegistry: {
  /**
   * Registers a provider that selects a component separately for each host instance.
   * @param componentName - The name used by the native create command.
   * @param provider - Called once per instance on each thread with its transfer ID.
   */
  registerComponent(
    componentName: string,
    provider: (instance: { transferId: string }) => ComponentType<Record<string, unknown>>,
  ): void;
} = {
  registerComponent(componentName, provider) {
    providers.set(componentName, provider);
    if (!initialized.has(__MAIN_THREAD__)) {
      const thread = __MAIN_THREAD__;
      createTransferRuntime(providers, () => initialized.delete(thread));
      initialized.add(thread);
    }
  },
};
