// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { expect } from 'vitest';

const handles = new WeakSet<object>();

// Compare handles in nested PAPI arguments by identity. Keep ordinary object
// matching for assertions that inspect a handle's rendered properties.
expect.addEqualityTesters([
  (a, b) => handles.has(a) && handles.has(b) ? a === b : undefined,
]);

export function trackHandle<T extends object>(handle: T): T {
  handles.add(handle);
  return handle;
}
