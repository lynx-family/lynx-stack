// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { BackgroundSnapshotInstance } from './backgroundSnapshot.js';
import type { RefToken } from './ref.js';
import { SnapshotDocument } from './snapshotDocument.js';
import { OrdinaryRefEffectQueue } from '../../core/ref.js';
import type { RunWorkletCtxData } from '../../worklet-runtime/bindings/events.js';
import type { JsFnHandle } from '../../worklet-runtime/bindings/types.js';
import type { SnapshotRootEvent } from '../lifecycle/event/rootEvents.js';
import type { PatchList, PatchOptions } from '../lifecycle/patch/commit.js';
import type { SnapshotPatch } from '../lifecycle/patch/snapshotPatch.js';
import type { RefProxy } from '../lifecycle/ref/delay.js';

interface PendingSnapshotWork {
  patch: SnapshotPatch | undefined;
  removals: number[];
}

/** A host container's node factory, hydration state and pending UI work. */
export class BackgroundSnapshotDocument extends SnapshotDocument<BackgroundSnapshotInstance> {
  disposed = false;
  reloadVersion = 0;
  uiReady = false;
  readonly uiOps: (() => void)[] = [];
  readonly events: SnapshotRootEvent[] = [];
  readonly mainThreadCalls: RunWorkletCtxData[] = [];
  readonly afterApplyTasks: JsFnHandle[] = [];
  requestCommit: (() => void) | undefined;
  readonly functionReturnIds: Set<number> = new Set<number>();
  readonly backgroundContextIds: Set<number> = new Set<number>();
  readonly portalInserts: unknown[] = [];
  readonly nodes: Set<BackgroundSnapshotInstance> = new Set<BackgroundSnapshotInstance>();
  readonly hydrationIds: Set<number> = new Set<number>();
  readonly refs: OrdinaryRefEffectQueue<RefProxy, RefToken> = new OrdinaryRefEffectQueue<RefProxy, RefToken>();
  readonly commitTasks: Map<number, () => void> = new Map<number, () => void>();
  readonly pending: PendingSnapshotWork = { patch: undefined, removals: [] };

  constructor(
    BackgroundNode: typeof BackgroundSnapshotInstance,
    readonly onCommit?: (patchList: PatchList, patchOptions: PatchOptions, onApplied: () => void) => void,
    readonly commitMode: 'native' | 'ordered' = 'native',
  ) {
    super(type => new BackgroundNode(type, this));
  }

  takePatch(): SnapshotPatch | undefined {
    const patch = this.pending.patch;
    if (patch) this.pending.patch = [];
    return patch;
  }
}
