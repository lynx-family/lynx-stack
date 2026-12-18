// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { Worklet } from './types.js';
import { dropFunctionCallReturnIds } from '../../core/thread-function-call/return-value.js';

/** Main-thread execution lifetime, independent of the page's hydration epoch. */
export class WorkletRootScope {
  /** Optional execution wrapper supplied by a host with independent documents. */
  declare runInScope?: <T>(callback: () => T) => T;
  hydrated = false;
  disposed = false;
  readonly functionReturnIds: Set<number> = new Set<number>();
  contexts: WeakMap<object, Worklet> = new WeakMap<object, Worklet>();
  scopedContexts: WeakSet<object> = new WeakSet<object>();
  scopedCaptures: WeakSet<object> = new WeakSet<object>();
  captureCopies: WeakMap<object, object> = new WeakMap<object, object>();
}

let executingRoot: WorkletRootScope | undefined;
const owners = /*#__PURE__*/ new WeakMap<object, WorkletRootScope>();

export function getExecutingWorkletRoot(): WorkletRootScope | undefined {
  return executingRoot;
}

export function getWorkletRoot(value: object): WorkletRootScope | undefined {
  return owners.get(value);
}

export function retainWorkletRoot(value: object, root: WorkletRootScope | undefined = executingRoot): void {
  if (root) owners.set(value, root);
}

/** Tracks resource ownership only; never replaces the page root or patch buffers. */
export function withWorkletRoot<T>(root: WorkletRootScope | undefined, callback: () => T): T {
  const previous = executingRoot;
  executingRoot = root;
  try {
    return root !== previous && root?.runInScope ? root.runInScope(callback) : callback();
  } finally {
    executingRoot = previous;
  }
}

export function disposeWorkletRoot(root: WorkletRootScope): void {
  if (root.disposed) return;
  root.disposed = true;
  dropFunctionCallReturnIds([...root.functionReturnIds], false);
  root.functionReturnIds.clear();
  root.contexts = new WeakMap();
  root.scopedContexts = new WeakSet();
  root.scopedCaptures = new WeakSet();
  root.captureCopies = new WeakMap();
  const impl = globalThis.lynxWorkletImpl;
  impl?._runOnBackgroundDelayImpl.clearRoot(root);
  impl?._refImpl.clearFirstScreenWorkletRefMap(root);
  impl?._eventDelayImpl.clearDelayedWorklets(false, root);
}
