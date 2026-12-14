// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { createBackgroundSnapshotRoot, hydrateBackgroundSnapshotRoot } from '../../../src/snapshot/lifecycle/root';
import { render } from 'preact';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { dispatchSnapshotRootEvent } from '../../../src/snapshot/lifecycle/event/rootEvents';
import { replaceCommitHook, removeCommitHookForTesting } from '../../../src/snapshot/lifecycle/patch/commit';
import { destroyBackgroundSnapshotRoot } from '../../../src/snapshot/lifecycle/root';
import { globalEnvManager } from '../utils/envManager';

beforeEach(() => {
  globalEnvManager.resetEnv();
  globalEnvManager.switchToBackground();
  replaceCommitHook();
});
afterEach(() => {
  removeCommitHookForTesting();
  globalEnvManager.resetEnv();
  vi.restoreAllMocks();
});

function mount(id, callback) {
  const commits = [];
  const root = createBackgroundSnapshotRoot({
    dispatchPatch: ({ patchList: patch, patchOptions: options }, finish) => commits.push({ patch, options, finish }),
  });
  render(<view bindtap={callback} />, root);
  const child = root.childNodes[0];
  const frame = { id: id - 1, type: 'root', children: [{ id, type: child.type, values: [1] }] };
  const event = { reloadVersion: 0, handlerName: `${id}:0:`, data: { type: 'tap' } };
  return { root, frame, event, commits };
}

it('replays only B first-screen events while A waits, without waiting for a commit result', () => {
  const aHandler = vi.fn();
  const bHandler = vi.fn();
  const a = mount(-100, aHandler);
  const b = mount(-200, bHandler);
  dispatchSnapshotRootEvent(a.root, a.event);
  dispatchSnapshotRootEvent(b.root, b.event);
  hydrateBackgroundSnapshotRoot(b.root, b.frame);
  expect(bHandler).toHaveBeenCalledExactlyOnceWith(b.event.data);
  expect(aHandler).not.toHaveBeenCalled();
  b.commits[0].finish();
  expect(bHandler).toHaveBeenCalledTimes(1);
  hydrateBackgroundSnapshotRoot(a.root, a.frame);
  expect(aHandler).toHaveBeenCalledExactlyOnceWith(a.event.data);
  expect(b.root.ownerDocument.events).toEqual([]);
});

it('rejects stale, cross-root, removed and destroyed targets', () => {
  const aHandler = vi.fn();
  const bHandler = vi.fn();
  const a = mount(-100, aHandler);
  const b = mount(-200, bHandler);
  hydrateBackgroundSnapshotRoot(a.root, a.frame);
  hydrateBackgroundSnapshotRoot(b.root, b.frame);
  dispatchSnapshotRootEvent(a.root, { ...a.event, reloadVersion: 1 });
  dispatchSnapshotRootEvent(a.root, b.event);
  dispatchSnapshotRootEvent(a.root, { ...a.event, handlerName: '-999:0:' });
  destroyBackgroundSnapshotRoot(a.root);
  dispatchSnapshotRootEvent(a.root, a.event);
  expect(aHandler).not.toHaveBeenCalled();
  expect(bHandler).not.toHaveBeenCalled();
  dispatchSnapshotRootEvent(b.root, b.event);
  expect(bHandler).toHaveBeenCalledTimes(1);
});

it('keeps event errors local and tolerates a missing event callback', () => {
  const failure = new Error('event failed');
  const a = mount(0, () => {
    throw failure;
  });
  hydrateBackgroundSnapshotRoot(a.root, a.frame);
  const report = vi.spyOn(lynx, 'reportError').mockImplementation(() => {});
  const before = lynx.getApp().callBeforePublishEvent = vi.fn();
  dispatchSnapshotRootEvent(a.root, a.event);
  expect(report).toHaveBeenCalledWith(failure);
  expect(before).toHaveBeenCalledWith(a.event.data);
  dispatchSnapshotRootEvent(a.root, { ...a.event, handlerName: '0:999:' });
  expect(report).toHaveBeenCalledTimes(1);
  delete lynx.getApp().callBeforePublishEvent;
});

it('routes an event through a portal synthetic parent owned by the same document', () => {
  const callback = vi.fn();
  const a = mount(-600, callback);
  hydrateBackgroundSnapshotRoot(a.root, a.frame);
  const child = a.root.childNodes[0];
  a.root.removeChild(child);
  child.__parent = { ownerDocument: a.root.ownerDocument };
  dispatchSnapshotRootEvent(a.root, a.event);
  expect(callback).toHaveBeenCalledExactlyOnceWith(a.event.data);
});
