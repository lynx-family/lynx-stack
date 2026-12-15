// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { render } from 'preact';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRef, useEffect, useState } from '../../../src/index';
import { removeCommitHookForTesting, replaceCommitHook } from '../../../src/snapshot/lifecycle/patch/commit';
import {
  createBackgroundSnapshotRoot,
  hydrateBackgroundSnapshotRoot,
  destroyBackgroundSnapshotRoot,
  reloadBackgroundSnapshotRoot,
} from '../../../src/snapshot/lifecycle/root';
import { backgroundSnapshotInstanceManager } from '../../../src/snapshot/snapshot/backgroundSnapshot';
import { clearPendingPortalInsertBefore } from '../../../src/snapshot/lynx/portalsPending';
import { hydrationMap } from '../../../src/snapshot/snapshot/snapshotInstanceHydrationMap';
import { runDelayedUiOps } from '../../../src/snapshot/lifecycle/ref/delay';
import { globalEnvManager } from '../utils/envManager';
import { waitSchedule } from '../utils/nativeMethod';

beforeEach(() => {
  globalEnvManager.resetEnv();
  globalEnvManager.switchToBackground();
  replaceCommitHook();
});
afterEach(() => {
  removeCommitHookForTesting();
  vi.restoreAllMocks();
  vi.useRealTimers();
  globalEnvManager.resetEnv();
});

function mount(ui) {
  const commits = [];
  const root = createBackgroundSnapshotRoot({
    dispatchPatch: ({ patchList: patch, patchOptions: options }, finish) => commits.push({ patch, options, finish }),
  });
  render(ui, root);
  return { root, commits };
}

it('flushes only the hydrated root refs, after its own native completion', () => {
  const aRef = createRef();
  const bRef = createRef();
  const a = mount(<text ref={aRef}>A</text>);
  const b = mount(<text ref={bRef}>B</text>);
  const query = vi.spyOn(lynx, 'createSelectorQuery');
  aRef.current.fields({ size: true }).exec();
  bRef.current.fields({ size: true }).exec();
  hydrateBackgroundSnapshotRoot(b.root, { id: -200, type: 'root' });
  expect(query).not.toHaveBeenCalled();
  b.commits[0].finish();
  expect(query).toHaveBeenCalledTimes(1);
  expect(a.root.ownerDocument.uiOps).toHaveLength(1);
  expect(b.root.ownerDocument.uiOps).toHaveLength(0);
  hydrateBackgroundSnapshotRoot(a.root, { id: -100, type: 'root' });
  a.commits[0].finish();
  expect(query).toHaveBeenCalledTimes(2);
});

it('reload retires old refs and completions without changing a sibling', async () => {
  const ref = createRef();
  const a = mount(<text ref={ref}>old</text>);
  let updateB;
  function B() {
    const [count, setCount] = useState(0);
    updateB = setCount;
    return <text>{count}</text>;
  }
  const b = mount(<B />);
  hydrateBackgroundSnapshotRoot(a.root, { id: -100, type: 'root' });
  hydrateBackgroundSnapshotRoot(b.root, { id: -200, type: 'root' });
  b.commits.shift().finish();
  const oldRef = ref.current;
  const oldIds = [...a.root.ownerDocument.nodes].map(node => node.__id);
  const replacement = reloadBackgroundSnapshotRoot(a.root, <text ref={ref}>new</text>);
  const query = vi.spyOn(lynx, 'createSelectorQuery');
  oldRef.fields({ size: true }).exec();
  ref.current.fields({ size: true }).exec();
  a.commits.shift().finish();
  expect(query).not.toHaveBeenCalled();
  expect(oldIds.every(id => !backgroundSnapshotInstanceManager.values.has(id))).toBe(true);
  expect(replacement.ownerDocument.reloadVersion).toBe(1);
  hydrateBackgroundSnapshotRoot(replacement, { id: -300, type: 'root' }, { reloadVersion: 0 });
  expect(a.commits).toHaveLength(0);
  hydrateBackgroundSnapshotRoot(replacement, { id: -300, type: 'root' }, { reloadVersion: 1 });
  a.commits.shift().finish();
  expect(query).toHaveBeenCalledTimes(1);
  updateB(1);
  await waitSchedule();
  expect(b.commits).toHaveLength(1);
  expect(b.commits[0].patch.patchList[0].snapshotPatch.length).toBeGreaterThan(0);
  expect(b.root.ownerDocument.disposed).toBe(false);
});

it('destroy is idempotent and drops pre-hydration work and late frames', async () => {
  const ref = createRef();
  const cleanup = vi.fn();
  function App() {
    useEffect(() => cleanup, []);
    return <text ref={ref}>A</text>;
  }
  const a = mount(<App />);
  await waitSchedule();
  const oldRef = ref.current;
  const document = a.root.ownerDocument;
  const remappedId = a.root.__id;
  document.hydrationIds.add(remappedId);
  hydrationMap.set(remappedId, -100);
  oldRef.fields({ size: true }).exec();
  document.portalInserts.push('pending');
  destroyBackgroundSnapshotRoot(a.root);
  destroyBackgroundSnapshotRoot(a.root);
  hydrateBackgroundSnapshotRoot(a.root, { id: -100, type: 'root' });
  expect(document.nodes.size).toBe(0);
  expect(document.refs.hasPending()).toBe(false);
  expect(document.uiOps).toEqual([]);
  expect(document.portalInserts).toEqual([]);
  expect(hydrationMap.has(remappedId)).toBe(false);
  expect(a.commits).toEqual([]);
  expect(ref.current).toBeNull();
  expect(cleanup).toHaveBeenCalledTimes(1);
});

it('reconstructs only the hydrating document portal children', () => {
  const a = mount(null);
  const b = mount(null);
  for (const { root } of [a, b]) {
    const child = root.ownerDocument.createElement('text');
    root.ownerDocument.portalInserts.push({ _nodeSelectToken: { type: 0, identifier: '#host' } }, child, undefined);
  }
  b.root.ownerDocument.patch = [];
  clearPendingPortalInsertBefore(b.root.ownerDocument);
  expect(b.root.ownerDocument.portalInserts).toEqual([]);
  expect(b.root.ownerDocument.patch.length).toBeGreaterThan(0);
  expect(a.root.ownerDocument.portalInserts).toHaveLength(3);
  expect(a.root.ownerDocument.patch).toBeUndefined();
});

it('stops flushing a retired document and defers ref operations behind a pending commit', () => {
  const ref = createRef();
  const a = mount(<text ref={ref}>A</text>);
  const document = a.root.ownerDocument;
  hydrateBackgroundSnapshotRoot(a.root, { id: -100, type: 'root' });
  document.uiReady = true;
  ref.current.fields({ size: true }).exec();
  expect(document.uiOps).toHaveLength(1);
  a.commits.shift().finish();
  expect(document.uiOps).toHaveLength(0);

  const skipped = vi.fn();
  document.uiOps.push(() => destroyBackgroundSnapshotRoot(a.root), skipped);
  runDelayedUiOps(document);
  runDelayedUiOps(document);
  expect(skipped).not.toHaveBeenCalled();
});
