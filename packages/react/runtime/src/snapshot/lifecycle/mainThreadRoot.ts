// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { disposeWorkletRoot, withWorkletRoot } from '@lynx-js/react/worklet-runtime/bindings';
import type { WorkletRootScope } from '@lynx-js/react/worklet-runtime/bindings';

import { detachedHosts, takeSnapshotResources } from '../snapshot/mainThreadResources.js';
import type { SnapshotInstance } from '../snapshot/snapshot.js';
import { clearRootRefQueue } from '../snapshot/workletRef.js';

/** Retires attached, portaled and detached nodes belonging to one host root. */
export function destroyMainThreadSnapshotRoot(root: SnapshotInstance, scope: WorkletRootScope): void {
  if (scope.disposed) return;
  let firstError: unknown;
  let failed = false;
  const clean = (task: () => void) => {
    try {
      task();
    } catch (error) {
      if (!failed) firstError = error;
      failed = true;
    }
  };
  try {
    withWorkletRoot(scope, () => {
      clearRootRefQueue(scope);
      for (const child of root.childNodes) {
        if (child.__element_root) clean(() => __RemoveElement(root.__element_root!, child.__element_root!));
      }
      for (const node of takeSnapshotResources(scope)) {
        if (node === root) continue;
        const host = detachedHosts.get(node);
        if (host && node.__element_root) clean(() => __RemoveElement(host, node.__element_root!));
        clean(() => node.dispose());
      }
      clean(() => root.dispose());
    });
  } finally {
    disposeWorkletRoot(scope);
  }
  if (failed) throw firstError;
}
