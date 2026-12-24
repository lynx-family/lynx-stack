// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { SnapshotInstance } from './snapshot.js';
import { cardLifetime } from '../../core/card-lifetime.js';

interface Binding {
  props: Record<string, unknown>;
  owner: SnapshotInstance;
}

// Element UIDs distinguish repeated instances of the same template and part.
export const pendingBindings: Map<number, Binding> = /*#__PURE__*/ cardLifetime(
  'ssrMainThreadBindings',
  () => new Map<number, Binding>(),
);

export function takeBinding<T>(element: FiberElement, key: string): T | undefined {
  if (!pendingBindings.size) return;
  const binding = pendingBindings.get(__GetElementUniqueID(element));
  if (!binding) return;
  const value = binding.props[key];
  delete binding.props[key];
  return value as T | undefined;
}
