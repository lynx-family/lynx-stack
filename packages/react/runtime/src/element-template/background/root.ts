// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { render } from 'preact';
import type { ContainerNode } from 'preact';

import { cancelElementTemplateRemovedSubtreeCleanup, flushElementTemplateRoot } from './commit-hook.js';
import { hydrateRootChildrenIntoContext } from './hydrate.js';
import { BackgroundElementTemplateRoot } from './instance.js';
import type { BackgroundElementTemplateInstance } from './instance.js';
import { backgroundElementTemplateInstanceManager } from './manager.js';
import { withSyncEffectFlush } from '../../core/sync-effect-flush.js';
import { flushDelayedRefUiOps } from '../prop-adapters/ref.js';
import type { SerializedEtNodeBase } from '../protocol/types.js';
import type { ElementTemplateUpdateEvent } from '../protocol/update-event.js';

/** An independent host owns the children of slot zero in an existing native template. */
export function createBackgroundElementTemplateRoot(
  options: { dispatchPatch: (event: ElementTemplateUpdateEvent) => void },
): BackgroundElementTemplateInstance {
  return new BackgroundElementTemplateRoot(options.dispatchPatch).createElement('root');
}

export function hydrateBackgroundElementTemplateRoot(
  container: BackgroundElementTemplateInstance,
  frame: SerializedEtNodeBase,
): boolean {
  const root = container.ownerDocument;
  if (root.disposed || root.hydrated) return false;
  let dispatched = false;
  try {
    // The page exclusively owns handle 0. The host itself already exists on MTS.
    backgroundElementTemplateInstanceManager.updateId(container.instanceId, frame.uid);
    container.markMaterializedByHydration();
    root.takePatch();
    root.removals.clear();
    if (!hydrateRootChildrenIntoContext(frame.childSlots?.[0] ?? [], container)) return false;
    root.hydrated = true;
    flushElementTemplateRoot(root, true);
    if (root.disposed) return false;
    dispatched = true;
  } finally {
    // Rebinding handles is not transactional. Retire a partially bound tree.
    if (!dispatched) destroyBackgroundElementTemplateRoot(container);
  }
  flushDelayedRefUiOps(root.refs);
  return true;
}

export function destroyBackgroundElementTemplateRoot(container: BackgroundElementTemplateInstance): void {
  const root = container.ownerDocument;
  if (root.disposed) return;
  root.disposed = true;
  root.hydrated = false;
  try {
    withSyncEffectFlush(() => render(null, container as unknown as ContainerNode));
  } finally {
    cancelElementTemplateRemovedSubtreeCleanup(root);
    root.refs.effects.clear();
    root.refs.delayedUiOps.length = 0;
    root.refs.handles.clear();
    root.refs.ready = false;
    root.reset();
    // Detached nodes can still be waiting for delayed removal after an update.
    for (const node of backgroundElementTemplateInstanceManager.values.values()) {
      if (node.ownerDocument === root) node.tearDown();
    }
  }
}
