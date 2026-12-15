// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { BTSPageRuntime } from '@lynx-js/lynx-runtime';
import { bindPage } from '@lynx-js/lynx-runtime/bts';
import { isDestroyed as isMtsDestroyed } from '@lynx-js/lynx-runtime/mts';

type DestroyTask = () => void;

const destroyTasks = new Set<DestroyTask>();
let destroyed = false;

// Calls from a retired entry or destroyed host stay pending: settling them would run stale continuations.
export function isRuntimeDestroyed(page?: BTSPageRuntime): boolean {
  if (destroyed) {
    return true;
  }
  return __JS__ ? (page ?? bindPage()).isDestroyed() : isMtsDestroyed();
}

export function destroyRuntime(): void {
  destroyed = true;
  runDestroyTasks();
}

export function registerDestroyTask(task: DestroyTask): () => void {
  destroyTasks.add(task);
  return () => {
    destroyTasks.delete(task);
  };
}

export function runDestroyTasks(): void {
  const tasks = Array.from(destroyTasks);
  destroyTasks.clear();
  for (const task of tasks) {
    task();
  }
}
