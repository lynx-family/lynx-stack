// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { BackgroundSnapshotDocument } from '../../snapshot/backgroundDocument.js';
import { BackgroundSnapshotInstance, backgroundSnapshotInstanceManager } from '../../snapshot/backgroundSnapshot.js';
import { withSnapshotDocument } from '../rootScope.js';

export interface SnapshotRootEvent {
  reloadVersion: number;
  handlerName: string;
  data: EventDataType;
}

/** Routes native events even while the ordinary page is waiting for its first frame. */
export function routeSnapshotRootEvent(handlerName: string, data: EventDataType): boolean {
  const node = backgroundSnapshotInstanceManager.values.get(Number(handlerName.split(':', 1)[0]));
  if (!node?.ownerDocument.onCommit) return false;
  const document = node.ownerDocument;
  dispatchSnapshotRootEvent(node, { handlerName, data, reloadVersion: document.reloadVersion });
  return true;
}

/** Delays only this root's first-screen events, rejecting retired lifetimes. */
export function dispatchSnapshotRootEvent(root: BackgroundSnapshotInstance, event: SnapshotRootEvent): void {
  const document = root.ownerDocument;
  if (document.disposed || event.reloadVersion !== document.reloadVersion) return;
  if (document.pending.patch === undefined) {
    document.events.push(event);
    return;
  }
  dispatch(document, event);
}

function dispatch(document: BackgroundSnapshotDocument, event: SnapshotRootEvent): void {
  const id = Number(event.handlerName.split(':', 1)[0]);
  const node = backgroundSnapshotInstanceManager.values.get(id);
  // A mismatched or removed first-screen node must not target another root.
  if (!node || node.ownerDocument !== document) return;
  let top = node;
  while (top.parentNode instanceof BackgroundSnapshotInstance) top = top.parentNode;
  // Portals use a synthetic parent with the same document. Detached subtrees
  // retained for delayed removal are not native event targets anymore.
  const parent = top.parentNode as { ownerDocument: BackgroundSnapshotDocument } | null;
  if (top.type !== 'root' && parent?.ownerDocument !== document) return;
  try {
    lynx.getApp().callBeforePublishEvent?.(event.data);
    const handler = backgroundSnapshotInstanceManager.getValueBySign(event.handlerName) as
      | ((data: EventDataType) => void)
      | undefined;
    if (handler) withSnapshotDocument(document, () => handler(event.data));
  } catch (error) {
    lynx.reportError(error as Error);
  }
}

export function flushSnapshotRootEvents(root: BackgroundSnapshotInstance): void {
  const events = root.ownerDocument.events.splice(0);
  for (const event of events) dispatchSnapshotRootEvent(root, event);
}
