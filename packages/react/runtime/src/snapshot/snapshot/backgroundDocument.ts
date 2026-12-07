// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { BackgroundSnapshotInstance } from './backgroundSnapshot.js';
import { SnapshotDocument } from './snapshotDocument.js';
import type { PatchList, PatchOptions } from '../lifecycle/patch/commit.js';
import type { SnapshotPatch } from '../lifecycle/patch/snapshotPatch.js';

interface PendingSnapshotWork {
  patch: SnapshotPatch | undefined;
  removals: number[];
}

/** A host container's node factory, hydration state and pending UI work. */
export class BackgroundSnapshotDocument extends SnapshotDocument<BackgroundSnapshotInstance> {
  readonly portalInserts: unknown[] = [];
  readonly commitTasks: Map<number, () => void> = new Map<number, () => void>();
  readonly pending: PendingSnapshotWork = { patch: undefined, removals: [] };

  constructor(
    BackgroundNode: typeof BackgroundSnapshotInstance,
    readonly onCommit?: (patchList: PatchList, patchOptions: PatchOptions, onApplied: () => void) => void,
  ) {
    super(type => new BackgroundNode(type, this));
  }

  takePatch(): SnapshotPatch | undefined {
    const patch = this.pending.patch;
    if (patch) this.pending.patch = [];
    return patch;
  }
}
