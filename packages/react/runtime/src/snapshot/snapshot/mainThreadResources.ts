// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { getExecutingWorkletRoot } from '@lynx-js/react/worklet-runtime/bindings';
import type { WorkletRootScope } from '@lynx-js/react/worklet-runtime/bindings';

import type { SnapshotInstance } from './snapshot.js';

const resources = /*#__PURE__*/ new WeakMap<WorkletRootScope, Set<SnapshotInstance>>();
const owners = /*#__PURE__*/ new WeakMap<SnapshotInstance, WorkletRootScope>();
export const detachedHosts: WeakMap<SnapshotInstance, FiberElement> = new WeakMap<SnapshotInstance, FiberElement>();

export function retainSnapshotResource(
  node: SnapshotInstance,
  scope: WorkletRootScope | undefined = getExecutingWorkletRoot(),
): void {
  if (!scope) return;
  let nodes = resources.get(scope);
  if (!nodes) resources.set(scope, nodes = new Set());
  nodes.add(node);
  owners.set(node, scope);
}

export function releaseSnapshotResource(node: SnapshotInstance): void {
  const scope = owners.get(node);
  if (scope) resources.get(scope)!.delete(node);
  owners.delete(node);
  detachedHosts.delete(node);
}

export function getSnapshotResourceScope(node: SnapshotInstance): WorkletRootScope | undefined {
  return owners.get(node);
}

export function takeSnapshotResources(scope: WorkletRootScope): Set<SnapshotInstance> {
  const nodes = resources.get(scope) ?? new Set<SnapshotInstance>();
  resources.delete(scope);
  for (const node of nodes) owners.delete(node);
  return nodes;
}
