// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { clearPendingRootMessages } from './rootChannel.js';

interface ContainerRootLifetime {
  main: boolean;
  mount(reserveOnly: boolean): void;
  dispose(): void;
}

const roots = new Set<ContainerRootLifetime>();

export function registerContainerRoot(lifetime: ContainerRootLifetime): () => void {
  roots.add(lifetime);
  const native = lynx.getNative();
  const destroy = () => lifetime.dispose();
  native.addEventListener('__DestroyLifetime', destroy);
  return () => {
    roots.delete(lifetime);
    native.removeEventListener('__DestroyLifetime', destroy);
  };
}

/** Reserve page positions before application rendering can create later roots. */
export function mountContainerRoots(reserveOnly = false): void {
  for (const root of roots) {
    if (!root.main) continue;
    try {
      root.mount(reserveOnly);
    } catch (error) {
      lynx.reportError(error as Error);
    }
  }
}

export function retireContainerRoots(main: boolean): void {
  clearPendingRootMessages(main);
  const failures: unknown[] = [];
  for (const root of [...roots]) {
    if (root.main !== main) continue;
    try {
      root.dispose();
    } catch (error) {
      failures.push(error);
    }
  }
  for (const error of failures) lynx.reportError(error as Error);
}
