// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearPendingPortalInsertBefore } from '../../../src/snapshot/lynx/portalsPending';
import {
  backgroundSnapshotDocument,
  createBackgroundSnapshotRoot,
  hydrate,
} from '../../../src/snapshot/snapshot/backgroundSnapshot';
import { globalEnvManager } from '../utils/envManager';

beforeEach(() => {
  globalEnvManager.resetEnv();
  globalEnvManager.switchToBackground();
});
afterEach(() => globalEnvManager.resetEnv());

function queue(root, selector) {
  const document = root.ownerDocument;
  const child = document.createElement('text');
  const target = { _nodeSelectToken: { type: 0, identifier: selector } };
  document.portalInserts.push(target, child, undefined);
  return { child, target };
}

it('page hydration preserves pending portals of unhydrated roots, and B replays its own portals', () => {
  const page = backgroundSnapshotDocument.createElement('root');
  const a = createBackgroundSnapshotRoot(vi.fn());
  const b = createBackgroundSnapshotRoot(vi.fn());
  queue(a, '#A');
  queue(b, '#B');
  expect(() => hydrate({ id: -100, type: 'root' }, page)).not.toThrow();
  expect(a.ownerDocument.portalInserts).toHaveLength(3);
  expect(b.ownerDocument.portalInserts).toHaveLength(3);
  const bPatch = hydrate({ id: -200, type: 'root' }, b);
  expect(bPatch).toContain('#B');
  expect(bPatch).not.toContain('#A');
  expect(b.ownerDocument.portalInserts).toEqual([]);
  expect(a.ownerDocument.pending.patch).toBeUndefined();
  expect(hydrate({ id: -300, type: 'root' }, a)).toContain('#A');
});

it('consumes each successful portal replay before a later invalid target fails', () => {
  const root = createBackgroundSnapshotRoot(vi.fn());
  const document = root.ownerDocument;
  queue(root, '#first');
  const { child, target } = queue(root, '#second');
  target._nodeSelectToken.type = 2;
  document.pending.patch = [];
  expect(() => clearPendingPortalInsertBefore(document)).toThrow('unsupported NodesRef type');
  const completed = document.pending.patch.slice();
  expect(document.portalInserts).toEqual([target, child, undefined]);
  target._nodeSelectToken.type = 0;
  clearPendingPortalInsertBefore(document);
  expect(document.pending.patch.slice(0, completed.length)).toEqual(completed);
  expect(document.pending.patch.filter(value => value === '#first')).toHaveLength(1);
  expect(document.portalInserts).toEqual([]);
});
