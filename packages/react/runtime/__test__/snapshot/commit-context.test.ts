// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { beforeEach, describe, expect, it } from 'vitest';

import {
  BackgroundSnapshotInstance,
  BackgroundSnapshotRoot,
  backgroundSnapshotInstanceManager,
  pageSnapshotRoot,
} from '../../src/snapshot/snapshot/backgroundSnapshot.js';

describe('page commit context', () => {
  beforeEach(() => {
    backgroundSnapshotInstanceManager.clear();
    pageSnapshotRoot.reset();
  });

  it('resets shared commit state used by snapshot flush options', () => {
    pageSnapshotRoot.commit.flushOptions = { triggerDataUpdated: true };
    pageSnapshotRoot.commit.flowIds = [1, 2];

    expect(pageSnapshotRoot.commit.take().flushOptions).toEqual({ triggerDataUpdated: true });
    expect(pageSnapshotRoot.commit.flushOptions).toEqual({});

    pageSnapshotRoot.commit.flushOptions = { __lynx_timing_flag: 'timing' };

    pageSnapshotRoot.commit.reset();

    expect(pageSnapshotRoot.commit.flushOptions).toEqual({});
    expect(pageSnapshotRoot.commit.flowIds).toBeUndefined();
  });

  it('constructs standalone BackgroundSnapshotRoot instances with isolated ownerDocument and state', () => {
    const rootA = new BackgroundSnapshotRoot();
    const rootB = new BackgroundSnapshotRoot();
    rootA.patch = [];

    const parentA = rootA.createElement('view');
    const childA = rootA.createElementNS(null, 'view');
    const textA = rootA.createTextNode('hello');
    const nodeB = rootB.createElement('view');
    const defaultNode = new BackgroundSnapshotInstance('view');

    expect(parentA.ownerDocument).toBe(rootA);
    expect(childA.ownerDocument).toBe(rootA);
    expect(textA.ownerDocument).toBe(rootA);
    expect(nodeB.ownerDocument).toBe(rootB);
    expect(defaultNode.ownerDocument).toBe(pageSnapshotRoot);
    expect(Object.keys(parentA)).not.toContain('ownerDocument');

    parentA.appendChild(childA);
    parentA.removeChild(childA);

    expect(rootA.patch.length).toBeGreaterThan(0);
    expect(rootB.patch).toBeUndefined();
    expect(pageSnapshotRoot.patch).toBeUndefined();
    expect(rootA.takeRemovals()).toEqual([childA.__id]);
    expect(rootA.removals).toEqual([]);
    expect(rootB.removals).toEqual([]);

    rootA.portalInserts.push('pending');
    rootA.commitTasks.set(1, () => {});
    rootA.removals.push(childA.__id);
    rootA.reset();

    expect(rootA.patch).toBeUndefined();
    expect(rootA.removals).toEqual([]);
    expect(rootA.portalInserts).toEqual([]);
    expect(rootA.commitTasks.size).toBe(0);
  });
});
