// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { getWorkletRoot } from './bindings/rootScope.js';
import type { WorkletRootScope } from './bindings/rootScope.js';
import type { ClosureValueType, Worklet } from './bindings/types.js';
import { profile } from './utils/profile.js';

interface EventDelayImpl {
  _delayedWorkletParamsMap: Map<string, ClosureValueType[][]>;
  delayExecUntilJsReady(hash: string, params: ClosureValueType[]): void;
  runDelayedWorklet(worklet: Worklet, element: ElementNode): void;
  clearDelayedWorklets(cancelScheduled?: boolean, root?: WorkletRootScope): void;
}

function initEventDelay(): EventDelayImpl {
  let generation = 0;
  const instance: EventDelayImpl = {
    _delayedWorkletParamsMap: new Map(),
    delayExecUntilJsReady(
      hash: string,
      params: ClosureValueType[],
    ): void {
      profile('delayExecUntilJsReady: ' + hash, () => {
        const map = instance._delayedWorkletParamsMap;
        const paramVec = map.get(hash);
        if (paramVec) {
          paramVec.push(params);
        } else {
          map.set(hash, [params]);
        }
      });
    },
    runDelayedWorklet(worklet: Worklet, element: ElementNode): void {
      profile('commitDelayedWorklet', () => {
        const paramsVec = instance._delayedWorkletParamsMap.get(
          worklet._wkltId,
        );
        if (paramsVec === undefined) {
          return;
        }
        const scheduledGeneration = generation;
        const leftParamsVec: ClosureValueType[][] = [];
        paramsVec.forEach((params) => {
          const firstParam = params[0] as { currentTarget?: { elementRefptr?: ElementNode } } | undefined;
          if (firstParam?.currentTarget?.elementRefptr === element) {
            setTimeout(() => {
              if (scheduledGeneration !== generation) {
                return;
              }
              profile('runDelayedWorklet', () => {
                runWorklet(worklet, params);
              });
            }, 0);
          } else {
            leftParamsVec.push(params);
          }
        });
        instance._delayedWorkletParamsMap.set(
          worklet._wkltId,
          leftParamsVec,
        );
      });
    },
    clearDelayedWorklets(cancelScheduled?: boolean, root?: WorkletRootScope): void {
      if (cancelScheduled) {
        generation++;
        instance._delayedWorkletParamsMap.clear();
        return;
      }
      for (const [hash, params] of instance._delayedWorkletParamsMap) {
        const remaining = params.filter(param => getWorkletRoot(param) !== root);
        if (remaining.length) instance._delayedWorkletParamsMap.set(hash, remaining);
        else instance._delayedWorkletParamsMap.delete(hash);
      }
    },
  };
  return instance;
}

export { type EventDelayImpl, initEventDelay };
