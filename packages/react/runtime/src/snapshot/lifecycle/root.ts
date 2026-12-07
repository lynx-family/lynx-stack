// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { render } from 'preact';
import type { ComponentChild, ContainerNode } from 'preact';

import { releaseBackgroundFunctionContexts } from '../../core/background-function/run-on-background.js';
import { withSyncEffectFlush } from '../../core/sync-effect-flush.js';
import { dropFunctionCallReturnIds } from '../../core/thread-function-call/return-value.js';
import { createBackgroundSnapshotRoot } from '../snapshot/backgroundSnapshot.js';
import type { BackgroundSnapshotInstance } from '../snapshot/backgroundSnapshot.js';
import { hydrationMap } from '../snapshot/snapshotInstanceHydrationMap.js';

/** Retires one root without resetting the shared runtime or its sibling roots. */
export function destroyBackgroundSnapshotRoot(root: BackgroundSnapshotInstance): void {
  const document = root.ownerDocument;
  if (document.disposed) return;
  document.disposed = true;
  document.pending.patch = undefined;
  try {
    withSyncEffectFlush(() => render(null, root as unknown as ContainerNode));
  } finally {
    for (const node of document.nodes) node.tearDown();
    for (const id of document.hydrationIds) hydrationMap.delete(id);
    document.hydrationIds.clear();
    document.commitTasks.clear();
    document.refs.clear();
    document.uiOps.length = 0;
    document.events.length = 0;
    document.mainThreadCalls.length = 0;
    document.afterApplyTasks.length = 0;
    document.requestCommit = undefined;
    dropFunctionCallReturnIds([...document.functionReturnIds], false);
    document.functionReturnIds.clear();
    releaseBackgroundFunctionContexts(document.backgroundContextIds);
    document.backgroundContextIds.clear();
    document.portalInserts.length = 0;
    document.pending.removals.length = 0;
  }
}

/** Replaces a root's lifetime; callers must discard frames from earlier versions. */
export function reloadBackgroundSnapshotRoot(
  root: BackgroundSnapshotInstance,
  jsx: ComponentChild,
): BackgroundSnapshotInstance {
  destroyBackgroundSnapshotRoot(root);
  const replacement = createBackgroundSnapshotRoot(root.ownerDocument.onCommit!, root.ownerDocument.commitMode);
  replacement.ownerDocument.reloadVersion = root.ownerDocument.reloadVersion + 1;
  render(jsx, replacement as unknown as ContainerNode);
  return replacement;
}
