// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { render } from 'preact';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { removeCommitHookForTesting, replaceCommitHook } from '../../../src/snapshot/lifecycle/patch/commit';
import {
  createBackgroundSnapshotRoot,
  hydrateBackgroundSnapshotRoot,
  pageSnapshotRoot,
} from '../../../src/snapshot/lifecycle/root';
import { clearPendingPortalInsertBefore } from '../../../src/snapshot/lynx/portalsPending';
import { hydrate } from '../../../src/snapshot/snapshot/backgroundSnapshot';
import { globalEnvManager } from '../utils/envManager';

beforeEach(() => {
  globalEnvManager.resetEnv();
  globalEnvManager.switchToBackground();
});
afterEach(() => {
  removeCommitHookForTesting();
  globalEnvManager.resetEnv();
});

function queue(root, selector) {
  const ownerRoot = root.ownerDocument;
  const child = ownerRoot.createElement('text');
  const target = { _nodeSelectToken: { type: 0, identifier: selector } };
  ownerRoot.portalInserts.push(target, child, undefined);
  return { child, target };
}

it('page hydration preserves pending portals of unhydrated roots, and B replays its own portals', () => {
  const page = pageSnapshotRoot.createElement('root');
  const a = createBackgroundSnapshotRoot({ dispatchPatch: vi.fn() });
  const b = createBackgroundSnapshotRoot({ dispatchPatch: vi.fn() });
  queue(a, '#A');
  queue(b, '#B');
  expect(() => hydrate({ id: -100, type: 'root' }, page)).not.toThrow();
  expect(a.ownerDocument.portalInserts).toHaveLength(3);
  expect(b.ownerDocument.portalInserts).toHaveLength(3);
  const bPatch = hydrate({ id: -200, type: 'root' }, b);
  expect(bPatch).toContain('#B');
  expect(bPatch).not.toContain('#A');
  expect(b.ownerDocument.portalInserts).toEqual([]);
  expect(a.ownerDocument.patch).toBeUndefined();
  expect(hydrate({ id: -300, type: 'root' }, a)).toContain('#A');
});

it('consumes each successful portal replay before a later invalid target fails', () => {
  const root = createBackgroundSnapshotRoot({ dispatchPatch: vi.fn() });
  const ownerRoot = root.ownerDocument;
  queue(root, '#first');
  const { child, target } = queue(root, '#second');
  target._nodeSelectToken.type = 2;
  ownerRoot.patch = [];
  expect(() => clearPendingPortalInsertBefore(ownerRoot)).toThrow('unsupported NodesRef type');
  const completed = ownerRoot.patch.slice();
  expect(ownerRoot.portalInserts).toEqual([target, child, undefined]);
  target._nodeSelectToken.type = 0;
  clearPendingPortalInsertBefore(ownerRoot);
  expect(ownerRoot.patch.slice(0, completed.length)).toEqual(completed);
  expect(ownerRoot.patch.filter(value => value === '#first')).toHaveLength(1);
  expect(ownerRoot.portalInserts).toEqual([]);
});

it('discards partial hydration patches when hydrateBackgroundSnapshotRoot throws on portal replay', () => {
  replaceCommitHook();
  const dispatchPatch = vi.fn();
  const root = createBackgroundSnapshotRoot({ dispatchPatch });
  const ownerRoot = root.ownerDocument;
  render(<view id='before' />, root);
  queue(root, '#first');
  const { target } = queue(root, '#second');
  target._nodeSelectToken.type = 2;

  expect(() => hydrateBackgroundSnapshotRoot(root, { id: -100, type: 'root' })).toThrow('unsupported NodesRef type');
  expect(ownerRoot.patch).toBeUndefined();
  expect(dispatchPatch).not.toHaveBeenCalled();

  // Subsequent normal commits must not flush stale partial hydration ops as isHydration: false.
  render(<view id='after' />, root);
  expect(dispatchPatch).not.toHaveBeenCalled();
});
