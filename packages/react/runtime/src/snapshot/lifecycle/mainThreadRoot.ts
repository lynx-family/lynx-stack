// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { ReactNode } from 'react';

import { WorkletRootScope, disposeWorkletRoot, withWorkletRoot } from '@lynx-js/react/worklet-runtime/bindings';

import { __pendingListUpdates } from '../list/pendingListUpdates.js';
import { render } from '../renderToOpcodes/index.js';
import { __page } from '../snapshot/definition.js';
import { detachedHosts, takeSnapshotResources } from '../snapshot/mainThreadResources.js';
import { SnapshotInstance } from '../snapshot/snapshot.js';
import { applyRefQueue, clearRootRefQueue } from '../snapshot/workletRef.js';

/** Prepares an independent first screen without depending on the page root. */
export function createMainThreadSnapshotRoot(
  jsx: ReactNode,
  scope: WorkletRootScope = new WorkletRootScope(),
): { root: SnapshotInstance; scope: WorkletRootScope } {
  const root = withWorkletRoot(scope, () => new SnapshotInstance('root'));
  try {
    withWorkletRoot(scope, () => {
      render(jsx, undefined, root);
    });
  } catch (error) {
    destroyMainThreadSnapshotRoot(root, scope);
    throw error;
  }
  return { root, scope };
}

/** Materializes a prepared root in an existing native container. */
export function attachMainThreadSnapshotRoot(
  root: SnapshotInstance,
  scope: WorkletRootScope,
  host: FiberElement,
  pageOptions?: FlushOptions,
): void {
  root.__elements = [host];
  root.__element_root = host;
  withWorkletRoot(scope, () => {
    for (const child of root.childNodes) {
      root.__removeChild(child);
      root.insertBefore(child);
    }
    __pendingListUpdates.flush();
    applyRefQueue();
  });
  if (pageOptions) __FlushElementTree(host, pageOptions);
  else __FlushElementTree(__page, {});
}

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
