// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { WorkletRootScope } from './bindings/rootScope.js';
import type { ClosureValueType, Worklet } from './bindings/types.js';
import type { EventDelayImpl } from './delayWorkletEvent.js';
import type { EomImpl } from './eomImpl.js';
import type { JsFunctionLifecycleManager, RunOnBackgroundDelayImpl } from './run-on-background/index.js';
import type { RefImpl } from './workletRef.js';

declare global {
  var lynxWorkletImpl: {
    _workletMap: Record<string, (...args: unknown[]) => unknown>;
    _jsFunctionLifecycleManager?: JsFunctionLifecycleManager;
    // for pre-0.99 compatibility
    _eventDelayImpl: EventDelayImpl;
    _refImpl: RefImpl;
    _runOnBackgroundDelayImpl: RunOnBackgroundDelayImpl;
    _hydrateCtx: (worklet: Worklet, firstScreenWorklet: Worklet) => void;
    _scopeWorkletCtx: (worklet: Worklet, root: WorkletRootScope) => Worklet;
    _eomImpl: EomImpl;
    _runRunOnMainThreadTask: (task: Worklet, params: ClosureValueType[], resolveId: number) => void;
  };

  function runWorklet(ctx: Worklet, params: ClosureValueType[]): unknown;

  function registerWorklet(type: string, id: string, worklet: (...args: unknown[]) => unknown): void;
  function registerWorkletInternal(type: string, id: string, worklet: (...args: unknown[]) => unknown): void;
}
