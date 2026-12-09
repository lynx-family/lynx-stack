// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { BackgroundSnapshotInstance } from './backgroundSnapshot.js';
import { SnapshotDocument } from './snapshotDocument.js';
import type { PatchList, PatchOptions } from '../lifecycle/patch/commit.js';
import type { SnapshotPatch } from '../lifecycle/patch/snapshotPatch.js';

/**
 * Per-root timing hooks invoked during diff and commit.
 * A root without `timing` opts out of page-level timing.
 */
export interface RootTiming {
  markDiffVdomEnd(): void;
  enableTimestamps(): boolean;
}

/**
 * Normalized patch payload dispatched by a {@link BackgroundSnapshotRoot}.
 */
export interface RootPatchPayload {
  readonly id: number;
  readonly snapshotPatch: SnapshotPatch;
  readonly isHydration: boolean;
  readonly patchList: PatchList;
  readonly patchOptions: PatchOptions;
}

/**
 * Configuration for a {@link BackgroundSnapshotRoot}.
 * Every root (including the default page root) provides a required `dispatchPatch` callback.
 */
export interface BackgroundSnapshotRootOptions {
  dispatchPatch: (payload: RootPatchPayload, onApplied: () => void) => void;
  onPreHydrationCommit?: () => void;
  timing?: RootTiming;
}

/**
 * Owns a Snapshot tree's DOM node factory, hydration state, pending patches,
 * removals, portal replay queue, timing hooks, and patch dispatch callback.
 */
export class BackgroundSnapshotRoot extends SnapshotDocument<BackgroundSnapshotInstance> {
  readonly dispatchPatch: BackgroundSnapshotRootOptions['dispatchPatch'];
  readonly onPreHydrationCommit: BackgroundSnapshotRootOptions['onPreHydrationCommit'];
  readonly timing: RootTiming | undefined;
  readonly portalInserts: unknown[] = [];
  readonly commitTasks: Map<number, () => void> = new Map<number, () => void>();
  patch: SnapshotPatch | undefined = undefined;
  removals: number[] = [];

  constructor(
    BackgroundNode: typeof BackgroundSnapshotInstance,
    options: BackgroundSnapshotRootOptions,
  ) {
    super(type => new BackgroundNode(type, this));
    this.dispatchPatch = options.dispatchPatch;
    this.onPreHydrationCommit = options.onPreHydrationCommit;
    this.timing = options.timing;
  }

  takePatch(): SnapshotPatch | undefined {
    const patch = this.patch;
    if (patch) this.patch = [];
    return patch;
  }

  reset(): void {
    this.patch = undefined;
    this.removals.length = 0;
    this.portalInserts.length = 0;
    this.commitTasks.clear();
  }
}
