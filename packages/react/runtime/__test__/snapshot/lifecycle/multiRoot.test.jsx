// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { render } from 'preact';
import { afterEach, expect, it, vi } from 'vitest';

import { root as pageRoot, useState } from '../../../src/index';
import { __root } from '../../../src/root';
import { LifecycleConstant } from '../../../src/snapshot/lifecycle/constant';
import {
  hydrateBackgroundSnapshotRoot,
  removeCommitHookForTesting,
  replaceCommitHook,
} from '../../../src/snapshot/lifecycle/patch/commit';
import { injectUpdateMainThread } from '../../../src/snapshot/lifecycle/patch/updateMainThread';
import { render as renderInto } from '../../../src/snapshot/renderToOpcodes';
import {
  BackgroundSnapshotInstance,
  backgroundSnapshotDocument,
  backgroundSnapshotInstanceManager,
  createBackgroundSnapshotRoot,
} from '../../../src/snapshot/snapshot/backgroundSnapshot';
import { SnapshotInstance } from '../../../src/snapshot/snapshot/snapshot';
import { globalEnvManager } from '../utils/envManager';
import { elementTree, waitSchedule } from '../utils/nativeMethod';

afterEach(() => {
  removeCommitHookForTesting();
  globalEnvManager.resetEnv();
  elementTree.clear();
  vi.useRealTimers();
});

it('gives detached elements and text nodes their creating document, without a page fallback', () => {
  const root = createBackgroundSnapshotRoot(vi.fn());
  const document = root.ownerDocument;
  const element = document.createElement('view');
  const text = document.createTextNode('detached');

  expect(element.parentNode).toBeNull();
  expect(text.parentNode).toBeNull();
  expect(element.ownerDocument).toBe(document);
  expect(text.ownerDocument).toBe(document);
  expect(Object.keys(element)).not.toContain('ownerDocument');
  expect(() => {
    element.ownerDocument = backgroundSnapshotDocument;
  }).toThrow(TypeError);
  expect(element.ownerDocument).toBe(document);
  root.appendChild(element);
  element.appendChild(text);
  expect(text.ownerDocument).toBe(document);
  expect(() => new BackgroundSnapshotInstance('view')).toThrow(TypeError);
});

it('updates an empty hydrated root while the other roots wait for their first screen', async () => {
  globalEnvManager.resetEnv();
  injectUpdateMainThread();
  replaceCommitHook();
  const updates = {};
  function Counter({ name }) {
    const [count, setCount] = useState(0);
    if (__BACKGROUND__) updates[name] = setCount;
    if (name === 'b' && count === 0) return null;
    return (
      <view id={`${name}-${count}`}>
        {count > 0 && <text id={`${name}-child-${count}`}>{count}</text>}
      </view>
    );
  }

  globalThis.__OnLifecycleEvent.mockClear();
  pageRoot.render(<Counter name='page' />);
  renderPage();
  const page = __root.__element_root;
  const [pageFrame] = globalThis.__OnLifecycleEvent.mock.calls;

  function renderFirstFrame(name) {
    const host = __CreateView(0);
    __AppendElement(page, host);
    const root = new SnapshotInstance('root');
    root.__elements = [host];
    root.__element_root = host;
    renderInto(<Counter name={name} />, undefined, root);
    return { host, frame: JSON.parse(JSON.stringify(root)) };
  }
  const a = renderFirstFrame('a');
  const b = renderFirstFrame('b');
  expect(b.host.children).toHaveLength(0);

  globalEnvManager.switchToBackground();
  const commits = [];
  function recordCommit(owner) {
    return (patchList, patchOptions, onApplied) => {
      commits.push({ owner, data: JSON.stringify(patchList), patchOptions, onApplied });
    };
  }
  const rootA = createBackgroundSnapshotRoot(recordCommit('a'));
  const rootB = createBackgroundSnapshotRoot(recordCommit('b'));
  expect(rootA.ownerDocument).not.toBe(rootB.ownerDocument);
  const pageSend = lynx.getNativeApp().callLepusMethod;
  pageSend.mockClear();
  pageRoot.render(<Counter name='page' />);
  render(<Counter name='a' />, rootA);
  render(<Counter name='b' />, rootB);

  function applyCommit(owner) {
    expect(commits.map(commit => commit.owner)).toEqual([owner]);
    const { data, patchOptions, onApplied } = commits.shift();
    globalEnvManager.switchToMainThread();
    globalThis[LifecycleConstant.patchUpdate]({ data, patchOptions });
    globalEnvManager.switchToBackground();
    onApplied();
  }

  expect(commits).toHaveLength(0);
  hydrateBackgroundSnapshotRoot(rootB, b.frame);
  applyCommit('b');
  hydrateBackgroundSnapshotRoot(rootB, b.frame);
  expect(commits).toHaveLength(0);
  function find(host, id) {
    return __QuerySelector(host, `[id="${id}"]`, {});
  }

  // All three components are dirty in one Preact flush, but only B has its frame.
  updates.page(1);
  updates.a(1);
  updates.b(1);
  await waitSchedule();
  applyCommit('b');
  expect(find(b.host, 'b-child-1')).toBeDefined();
  expect(rootB.childNodes[0].ownerDocument).toBe(rootB.ownerDocument);
  expect(find(a.host, 'a-0')).toBeDefined();
  expect(commits).toHaveLength(0);
  expect(pageSend).not.toHaveBeenCalled();
  expect(find(a.host, 'a-child-1')).toBeUndefined();
  expect(find(page, 'page-0')).toBeDefined();

  function applyPageCommit() {
    expect(pageSend).toHaveBeenCalledTimes(1);
    const [[method, packet, onApplied]] = pageSend.mock.calls;
    expect(method).toBe(LifecycleConstant.patchUpdate);
    pageSend.mockClear();
    globalEnvManager.switchToMainThread();
    globalThis[method](packet);
    globalEnvManager.switchToBackground();
    onApplied?.();
  }
  lynx.getApp().OnLifecycleEvent(...pageFrame);
  applyPageCommit();
  expect(commits).toHaveLength(0);
  expect(find(page, 'page-child-1')).toBeDefined();
  expect(find(a.host, 'a-0')).toBeDefined();
  expect(find(b.host, 'b-child-1')).toBeDefined();

  hydrateBackgroundSnapshotRoot(rootA, a.frame);
  applyCommit('a');
  expect(find(a.host, 'a-child-1')).toBeDefined();
  expect(find(b.host, 'b-child-1')).toBeDefined();

  updates.page(2);
  updates.b(2);
  await waitSchedule();
  applyCommit('b');
  expect(find(page, 'page-child-1')).toBeDefined();
  applyPageCommit();
  expect(find(page, 'page-child-2')).toBeDefined();
  expect(find(b.host, 'b-child-2')).toBeDefined();
  expect(find(a.host, 'a-child-1')).toBeDefined();

  updates.a(2);
  await waitSchedule();
  applyCommit('a');
  expect(find(a.host, 'a-child-2')).toBeDefined();
  expect(find(b.host, 'b-child-2')).toBeDefined();
  expect(pageSend).not.toHaveBeenCalled();
});

it('preserves other roots pending patches when hydrating or draining a document', () => {
  globalEnvManager.resetEnv();
  globalEnvManager.switchToBackground();
  const commits = [];
  const rootA = createBackgroundSnapshotRoot((...args) => commits.push(args));
  const rootB = createBackgroundSnapshotRoot(vi.fn());
  rootB.ownerDocument.pending.patch = [];
  const text = rootB.ownerDocument.createTextNode('before');
  expect(text.ownerDocument).toBe(rootB.ownerDocument);
  rootB.appendChild(text);
  text.data = 'after';
  const pendingB = [...rootB.ownerDocument.pending.patch];
  expect(pendingB.length).toBeGreaterThan(0);

  backgroundSnapshotDocument.pending.patch = [];
  __root.setAttribute(0, 'page-pending');
  const pendingPage = [...backgroundSnapshotDocument.pending.patch];

  hydrateBackgroundSnapshotRoot(rootA, { id: -100, type: 'root' });
  expect(commits).toHaveLength(1);
  expect(commits[0][1].isHydration).toBe(true);
  expect(rootB.ownerDocument.pending.patch).toEqual(pendingB);
  expect(backgroundSnapshotDocument.pending.patch).toEqual(pendingPage);

  expect(rootB.ownerDocument.takePatch()).toEqual(pendingB);
  expect(rootB.ownerDocument.takePatch()).toEqual([]);
  expect(backgroundSnapshotDocument.pending.patch).toEqual(pendingPage);
  commits[0][2]();
});

it('keeps removal completion local to the document that submitted it', () => {
  globalEnvManager.resetEnv();
  globalEnvManager.switchToBackground();
  vi.useFakeTimers();
  const commitsA = [];
  const commitsB = [];
  const rootA = createBackgroundSnapshotRoot((...args) => commitsA.push(args));
  const rootB = createBackgroundSnapshotRoot((...args) => commitsB.push(args));
  const childA = rootA.ownerDocument.createElement('view');
  const childB = rootB.ownerDocument.createElement('view');
  rootA.appendChild(childA);
  rootB.appendChild(childB);
  rootA.removeChild(childA);
  rootB.removeChild(childB);

  hydrateBackgroundSnapshotRoot(rootB, { id: -200, type: 'root' });
  expect(commitsA).toHaveLength(0);
  expect(backgroundSnapshotInstanceManager.values.has(childA.__id)).toBe(true);
  expect(backgroundSnapshotInstanceManager.values.has(childB.__id)).toBe(true);
  commitsB[0][2]();
  vi.advanceTimersByTime(10000);
  expect(backgroundSnapshotInstanceManager.values.has(childB.__id)).toBe(false);
  expect(backgroundSnapshotInstanceManager.values.has(childA.__id)).toBe(true);

  hydrateBackgroundSnapshotRoot(rootA, { id: -100, type: 'root' });
  commitsA[0][2]();
  vi.advanceTimersByTime(10000);
  expect(backgroundSnapshotInstanceManager.values.has(childA.__id)).toBe(false);
  expect(rootA.ownerDocument.commitTasks.size).toBe(0);
  expect(rootB.ownerDocument.commitTasks.size).toBe(0);
});
