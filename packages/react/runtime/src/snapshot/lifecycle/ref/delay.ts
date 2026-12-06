// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { enqueueOrderedUiOperation } from './ordered.js';
import { SelectorRefProxy } from '../../../core/ref.js';
import type { RefProxyForwardedMethods } from '../../../core/ref.js';
import type { BackgroundSnapshotDocument } from '../../snapshot/backgroundDocument.js';
import { hydrationMap } from '../../snapshot/snapshotInstanceHydrationMap.js';

function runDelayedUiOps(document: BackgroundSnapshotDocument): void {
  if (document.disposed) return;
  document.uiReady = true;
  const tasks = document.uiOps.splice(0);
  for (const task of tasks) {
    if (document.disposed) break;
    task();
  }
}

/**
 * A proxy class designed for managing and executing reference-based tasks.
 * It delays the execution of tasks until hydration is complete.
 */
class RefProxy extends SelectorRefProxy<RefProxy> {
  private readonly refAttr: [snapshotInstanceId: number, expIndex: number];
  declare private readonly document: BackgroundSnapshotDocument;

  constructor(
    refAttr: [snapshotInstanceId: number, expIndex: number],
    snapshotType: string | undefined,
    document: BackgroundSnapshotDocument,
  ) {
    super();
    this.refAttr = refAttr;
    Object.defineProperty(this, 'document', { value: document });

    return this.createProxy(snapshotType);
  }

  protected createProxyTarget(): RefProxy {
    return new RefProxy(this.refAttr, undefined, this.document);
  }

  protected runOrDelay(task: () => void): void {
    const document = this.document;
    if (document.disposed) return;
    if (document.commitMode === 'ordered') {
      enqueueOrderedUiOperation(document, task);
      return;
    }
    if (!document.uiReady || (document.onCommit && document.commitTasks.size)) {
      document.uiOps.push(task);
    } else {
      task();
    }
  }

  get selector(): string {
    const realRefId = hydrationMap.get(this.refAttr[0]) ?? this.refAttr[0];
    return `[react-ref-${realRefId}-${this.refAttr[1]}]`;
  }
}

interface RefProxy extends RefProxyForwardedMethods<RefProxy> {}

/**
 * @internal
 */
export { RefProxy, runDelayedUiOps };
