// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { render } from 'preact';
import { Suspense } from 'preact/compat';
import { afterEach, expect, it, vi } from 'vitest';

import { createBackgroundFunctionHandle } from '../../../src/core/background-function/handle';
import {
  registerBackgroundFunctionCtx,
  resetBackgroundFunctionRuntime,
  runBackgroundFunction,
} from '../../../src/core/background-function/run-on-background';
import { createPortal, root as pageRoot, useState } from '../../../src/index';
import { __root } from '../../../src/root';
import { LifecycleConstant } from '../../../src/snapshot/lifecycle/constant';
import {
  dispatchRootPatch,
  removeCommitHookForTesting,
  replaceCommitHook,
} from '../../../src/snapshot/lifecycle/patch/commit';
import { SnapshotOperation } from '../../../src/snapshot/lifecycle/patch/snapshotPatch';
import { injectUpdateMainThread } from '../../../src/snapshot/lifecycle/patch/updateMainThread';
import {
  createBackgroundSnapshotRoot,
  destroyBackgroundSnapshotRoot,
  hydrateBackgroundSnapshotRoot,
  pageSnapshotRoot,
} from '../../../src/snapshot/lifecycle/root';
import { render as renderInto } from '../../../src/snapshot/renderToOpcodes';
import { backgroundSnapshotInstanceManager } from '../../../src/snapshot/snapshot/backgroundSnapshot';
import { SnapshotInstance } from '../../../src/snapshot/snapshot/snapshot';
import { hydrateJsFnHandles, initRunOnBackgroundDelay } from '../../../src/worklet-runtime/run-on-background/index';
import { globalEnvManager } from '../utils/envManager';
import { elementTree, waitSchedule } from '../utils/nativeMethod';

afterEach(() => {
  vi.unstubAllGlobals();
  removeCommitHookForTesting();
  globalEnvManager.resetEnv();
  elementTree.clear();
  vi.useRealTimers();
});

it.each([false, true])('uses the custom root acknowledgement when dispatch throws (applied=%s)', applied => {
  globalEnvManager.resetEnv();
  globalEnvManager.switchToBackground();
  const fn = vi.fn();
  const ctx = { _wkltId: 'event', _jsFn: { cb: createBackgroundFunctionHandle(fn) } };
  const root = createBackgroundSnapshotRoot({
    dispatchPatch(_, onApplied) {
      if (applied) onApplied();
      throw new Error('dispatch failed');
    },
  });
  try {
    registerBackgroundFunctionCtx(ctx);
    expect(() => dispatchRootPatch(root.ownerDocument, [ctx], false, 1)).toThrow('dispatch failed');
    const invoke = () =>
      runBackgroundFunction({
        obj: { _execId: ctx._execId, _jsFnId: ctx._jsFn.cb._jsFnId },
        params: [],
        resolveId: 1,
      });
    if (applied) {
      invoke();
      expect(fn).toHaveBeenCalledOnce();
    } else {
      expect(invoke).toThrow('JS function not found');
    }
  } finally {
    resetBackgroundFunctionRuntime();
  }
});

it('gives detached elements and text nodes their creating root, without falling back to the page root', () => {
  const root = createBackgroundSnapshotRoot({ dispatchPatch: vi.fn() });
  const ownerRoot = root.ownerDocument;
  const element = ownerRoot.createElement('view');
  const text = ownerRoot.createTextNode('detached');

  expect(element.parentNode).toBeNull();
  expect(text.parentNode).toBeNull();
  expect(element.ownerDocument).toBe(ownerRoot);
  expect(text.ownerDocument).toBe(ownerRoot);
  expect(Object.keys(element)).not.toContain('ownerDocument');
  expect(() => {
    element.ownerDocument = pageSnapshotRoot;
  }).toThrow(TypeError);
  expect(element.ownerDocument).toBe(ownerRoot);
  root.appendChild(element);
  element.appendChild(text);
  expect(text.ownerDocument).toBe(ownerRoot);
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
  function createRecordingOptions(owner) {
    return {
      dispatchPatch({ data, patchOptions }, onApplied) {
        commits.push({ owner, data, patchOptions, onApplied });
      },
    };
  }
  const rootA = createBackgroundSnapshotRoot(createRecordingOptions('a'));
  const rootB = createBackgroundSnapshotRoot(createRecordingOptions('b'));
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
  const delay = initRunOnBackgroundDelay();
  const handle = { _isFirstScreen: true };
  const pageCallback = vi.fn();
  vi.stubGlobal('lynxWorkletImpl', {
    _runOnBackgroundDelayImpl: delay,
    _eventDelayImpl: { clearDelayedWorklets: vi.fn() },
    _refImpl: { clearFirstScreenWorkletRefMap: vi.fn() },
  });
  delay.delayRunOnBackground(handle, pageCallback);
  hydrateBackgroundSnapshotRoot(rootB, b.frame);
  applyCommit('b');
  expect(delay.delayedBackgroundFunctionArray).toHaveLength(1);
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
  hydrateJsFnHandles({ callback: { _jsFnId: 7 } }, { callback: handle }, 9);
  lynx.getApp().OnLifecycleEvent(...pageFrame);
  applyPageCommit();
  expect(pageCallback).toHaveBeenCalledExactlyOnceWith(7, 9);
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

it('preserves other roots pending patches when hydrating or draining a root', () => {
  globalEnvManager.resetEnv();
  globalEnvManager.switchToBackground();
  const commits = [];
  const rootA = createBackgroundSnapshotRoot({
    dispatchPatch(payload, onApplied) {
      commits.push([payload, onApplied]);
    },
  });
  const rootB = createBackgroundSnapshotRoot({ dispatchPatch: vi.fn() });
  rootB.ownerDocument.patch = [];
  const text = rootB.ownerDocument.createTextNode('before');
  expect(text.ownerDocument).toBe(rootB.ownerDocument);
  rootB.appendChild(text);
  text.data = 'after';
  const pendingB = [...rootB.ownerDocument.patch];
  expect(pendingB.length).toBeGreaterThan(0);

  pageSnapshotRoot.patch = [];
  __root.setAttribute(0, 'page-pending');
  const pendingPage = [...pageSnapshotRoot.patch];

  hydrateBackgroundSnapshotRoot(rootA, { id: -100, type: 'root' });
  expect(commits).toHaveLength(1);
  expect(commits[0][0].isHydration).toBe(true);
  expect(commits[0][0].patchOptions.isHydration).toBe(true);
  expect(rootB.ownerDocument.patch).toEqual(pendingB);
  expect(pageSnapshotRoot.patch).toEqual(pendingPage);

  expect(rootB.ownerDocument.takePatch()).toEqual(pendingB);
  expect(rootB.ownerDocument.takePatch()).toEqual([]);
  expect(pageSnapshotRoot.patch).toEqual(pendingPage);
  commits[0][1]();
});

it('keeps removal completion local to the root that submitted it', () => {
  globalEnvManager.resetEnv();
  globalEnvManager.switchToBackground();
  replaceCommitHook();
  vi.useFakeTimers();
  const commitsA = [];
  const commitsB = [];
  const rootA = createBackgroundSnapshotRoot({
    dispatchPatch(payload, onApplied) {
      commitsA.push([payload, onApplied]);
    },
  });
  const rootB = createBackgroundSnapshotRoot({
    dispatchPatch(payload, onApplied) {
      commitsB.push([payload, onApplied]);
    },
  });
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
  commitsB[0][1]();
  vi.advanceTimersByTime(10000);
  expect(backgroundSnapshotInstanceManager.values.has(childB.__id)).toBe(false);
  expect(backgroundSnapshotInstanceManager.values.has(childA.__id)).toBe(true);

  hydrateBackgroundSnapshotRoot(rootA, { id: -100, type: 'root' });
  const laterChildA = rootA.ownerDocument.createElement('view');
  rootA.appendChild(laterChildA);
  rootA.removeChild(laterChildA);
  render(<view />, rootA);
  expect(commitsA).toHaveLength(2);

  // Hydration ack must only drain tasks up to the hydration commitTaskId, leaving later updates intact.
  commitsA[0][1]();
  vi.advanceTimersByTime(10000);
  expect(backgroundSnapshotInstanceManager.values.has(childA.__id)).toBe(false);
  expect(backgroundSnapshotInstanceManager.values.has(laterChildA.__id)).toBe(true);
  expect(rootA.ownerDocument.commitTasks.size).toBe(1);

  commitsA[1][1]();
  vi.advanceTimersByTime(10000);
  expect(backgroundSnapshotInstanceManager.values.has(laterChildA.__id)).toBe(false);
  expect(rootA.ownerDocument.commitTasks.size).toBe(0);
  expect(rootB.ownerDocument.commitTasks.size).toBe(0);
});

it('ignores an old removal when a node was reattached and removed again', () => {
  globalEnvManager.resetEnv();
  globalEnvManager.switchToBackground();
  vi.useFakeTimers();
  const dispatchPatch = vi.fn();
  const root = createBackgroundSnapshotRoot({ dispatchPatch });
  const kept = root.ownerDocument.createElement('view');
  const removedAgain = root.ownerDocument.createElement('view');
  for (const node of [kept, removedAgain]) {
    root.appendChild(node);
    root.removeChild(node);
  }
  hydrateBackgroundSnapshotRoot(root, { id: -100, type: 'root' });
  dispatchPatch.mock.calls[0][1]();
  root.appendChild(kept);
  root.appendChild(removedAgain);
  root.removeChild(removedAgain);

  vi.advanceTimersByTime(10000);
  expect(kept.parentNode).toBe(root);
  expect(backgroundSnapshotInstanceManager.values.get(kept.__id)).toBe(kept);
  expect(backgroundSnapshotInstanceManager.values.get(removedAgain.__id)).toBe(removedAgain);
  destroyBackgroundSnapshotRoot(root);
  vi.advanceTimersByTime(10000);
  expect(backgroundSnapshotInstanceManager.values.has(removedAgain.__id)).toBe(false);
});

it('ignores late hydration and repeated destroys after an independent root is disposed', () => {
  globalEnvManager.resetEnv();
  globalEnvManager.switchToBackground();
  replaceCommitHook();
  const dispatchPatch = vi.fn();
  const root = createBackgroundSnapshotRoot({ dispatchPatch });
  render(<view />, root);
  destroyBackgroundSnapshotRoot(root);
  destroyBackgroundSnapshotRoot(root);
  expect(hydrateBackgroundSnapshotRoot(root, { id: -101, type: 'root' })).toBeUndefined();
  expect(dispatchPatch).not.toHaveBeenCalled();
});

it('does not dispatch if the root was destroyed by a first-screen hook', () => {
  globalEnvManager.resetEnv();
  globalEnvManager.switchToBackground();
  replaceCommitHook();
  const dispatchPatch = vi.fn();
  const root = createBackgroundSnapshotRoot({ dispatchPatch });
  render(<view />, root);
  hydrateBackgroundSnapshotRoot(root, { id: -100, type: 'root' }, {
    beforeDispatch: () => destroyBackgroundSnapshotRoot(root),
  });
  expect(dispatchPatch).not.toHaveBeenCalled();
});

it('removes a portal from the surviving page when its root is destroyed', () => {
  globalEnvManager.resetEnv();
  globalEnvManager.switchToBackground();
  replaceCommitHook();
  const dispatchPatch = vi.fn();
  const root = createBackgroundSnapshotRoot({ dispatchPatch });
  const host = { _nodeSelectToken: { type: 0, identifier: '#live-host' } };
  render(createPortal(<view />, host), root);
  const childId = root.ownerDocument.portalInserts[1].__id;
  hydrateBackgroundSnapshotRoot(root, { id: -100, type: 'root' });
  dispatchPatch.mockClear();
  destroyBackgroundSnapshotRoot(root);
  expect(dispatchPatch).toHaveBeenCalledOnce();
  expect(dispatchPatch.mock.calls[0][0].snapshotPatch).toEqual([
    SnapshotOperation.nodesRefRemoveChild,
    '#live-host',
    childId,
  ]);
});

it('destroys one background root without affecting sibling roots or the page root', () => {
  globalEnvManager.resetEnv();
  globalEnvManager.switchToBackground();
  replaceCommitHook();
  vi.useFakeTimers();
  const rootA = createBackgroundSnapshotRoot({ dispatchPatch: vi.fn() });
  const rootB = createBackgroundSnapshotRoot({ dispatchPatch: vi.fn() });

  render(<view id='a' />, rootA);
  render(<view id='b' />, rootB);
  const childAId = rootA.childNodes[0].__id;
  rootA.ownerDocument.patch = [];
  rootB.ownerDocument.patch = [];
  pageSnapshotRoot.patch = [];

  destroyBackgroundSnapshotRoot(rootA);
  vi.advanceTimersByTime(10000);

  expect(rootA.childNodes).toHaveLength(0);
  expect(rootA.ownerDocument.patch).toBeUndefined();
  expect(rootA.ownerDocument.commitTasks.size).toBe(0);
  expect(backgroundSnapshotInstanceManager.values.has(rootA.__id)).toBe(false);
  expect(backgroundSnapshotInstanceManager.values.has(childAId)).toBe(false);
  expect(rootB.childNodes).toHaveLength(1);
  expect(backgroundSnapshotInstanceManager.values.has(rootB.__id)).toBe(true);
  expect(rootB.ownerDocument.patch).toEqual([]);
  expect(pageSnapshotRoot.patch).toEqual([]);
});

it('handles a mounted component suspending during its own state update without throwing', async () => {
  globalEnvManager.resetEnv();
  globalEnvManager.switchToBackground();
  replaceCommitHook();
  const commits = [];
  const root = createBackgroundSnapshotRoot({
    dispatchPatch(payload, onApplied) {
      commits.push(payload);
      onApplied();
    },
  });

  let triggerSuspend;
  let resolvePromise;
  let pendingPromise;
  let resumed = false;
  function SuspendingChild() {
    const [phase, setPhase] = useState('ready');
    triggerSuspend = () => {
      pendingPromise = new Promise(resolve => {
        resolvePromise = () => {
          pendingPromise = undefined;
          resumed = true;
          resolve();
        };
      });
      setPhase('loading');
    };
    if (phase === 'loading' && pendingPromise) {
      throw pendingPromise;
    }
    return <view id={resumed ? 'resumed' : 'ready'} />;
  }

  const fallbackId = 'fallback';
  render(
    <Suspense fallback={<view id={fallbackId} />}>
      <view>
        <SuspendingChild />
      </view>
    </Suspense>,
    root,
  );
  hydrateBackgroundSnapshotRoot(root, { id: -100, type: 'root' });
  commits.length = 0;

  triggerSuspend();
  await waitSchedule();
  expect(commits.length).toBeGreaterThan(0);
  expect(JSON.stringify(commits)).toContain('fallback');

  commits.length = 0;
  resolvePromise();
  await waitSchedule();
  await waitSchedule();
  expect(commits.length).toBeGreaterThan(0);
  expect(JSON.stringify(commits)).toContain('resumed');
});
