// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getExecutingWorkletRoot, WorkletRootScope, withWorkletRoot } from '../../../src/worklet-runtime/bindings';
import { initWorklet } from '../../../src/worklet-runtime/workletRuntime';
import { destroyMainThreadSnapshotRoot } from '../../../src/snapshot/lifecycle/mainThreadRoot';
import {
  applyNodesRefInsertBefore,
  applyNodesRefRemoveChild,
} from '../../../src/snapshot/lifecycle/patch/nodesRefApply';
import { detachedHosts, takeSnapshotResources } from '../../../src/snapshot/snapshot/mainThreadResources';
import { SnapshotInstance, snapshotInstanceManager } from '../../../src/snapshot/snapshot/snapshot';
import { setupPage } from '../../../src/snapshot/snapshot/definition';
import { unref } from '../../../src/snapshot/snapshot/ref';
import { applyRefQueue } from '../../../src/snapshot/snapshot/workletRef';
import { render as renderFirstScreen } from '../../../src/snapshot/renderToOpcodes';
import { globalEnvManager } from '../utils/envManager';

let page;
beforeEach(() => {
  globalEnvManager.resetEnv();
  initWorklet();
  page = __CreatePage('0', 0);
  setupPage(page);
});
afterEach(() => {
  vi.restoreAllMocks();
  globalEnvManager.resetEnv();
});

function mount(ui) {
  const scope = new WorkletRootScope();
  const root = withWorkletRoot(scope, () => new SnapshotInstance('root'));
  const host = __CreateView(0);
  __AppendElement(page, host);
  root.__elements = [host];
  root.__element_root = host;
  withWorkletRoot(scope, () => renderFirstScreen(ui(), undefined, root));
  return { root, scope, host };
}

it('destroys its attached, portaled and detached nodes while leaving sibling resources alive', () => {
  const a = mount(() => <view id='A' />);
  const b = mount(() => <view id='B' />);
  __SetAttribute(b.host, 'portal-host', true);
  const detached = withWorkletRoot(a.scope, () => new SnapshotInstance('view'));
  const portal = withWorkletRoot(a.scope, () => new SnapshotInstance('view'));
  applyNodesRefInsertBefore('[portal-host]', portal);
  const ids = [a.root.__id, a.root.childNodes[0].__id, detached.__id, portal.__id];
  expect(detachedHosts.get(portal)).toBe(b.host);
  destroyMainThreadSnapshotRoot(a.root, a.scope);
  destroyMainThreadSnapshotRoot(a.root, a.scope);
  expect(ids.every(id => !snapshotInstanceManager.values.has(id))).toBe(true);
  expect(a.host.children).toEqual([]);
  expect(b.host.children).toHaveLength(1);
  expect(b.root.childNodes[0].__element_root).toBe(b.host.children[0]);
  expect(detachedHosts.has(portal)).toBe(false);
  expect(detached.childNodes).toEqual([]);
  expect(takeSnapshotResources(a.scope).size).toBe(0);
  destroyMainThreadSnapshotRoot(b.root, b.scope);
});

it('keeps ref order and ownership when the middle root retires before flush', () => {
  const attached = [];
  registerWorklet('main-thread', 'track-ref', ref => {
    if (ref) attached.push([ref.element, getExecutingWorkletRoot()]);
  });
  const ui = () => <view main-thread:ref={{ _wkltId: 'track-ref' }} />;
  const a = mount(ui);
  const b = mount(ui);
  const c = mount(ui);
  destroyMainThreadSnapshotRoot(b.root, b.scope);
  applyRefQueue();
  expect(attached).toEqual([[a.host.children[0], a.scope], [c.host.children[0], c.scope]]);
  destroyMainThreadSnapshotRoot(a.root, a.scope);
  destroyMainThreadSnapshotRoot(c.root, c.scope);
});

it('cancels only its pending main-thread refs, including deferred native materialization', () => {
  const call = vi.fn();
  registerWorklet('main-thread', 'ref', call);
  const a = mount(() => <view main-thread:ref={{ _wkltId: 'ref' }} />);
  const b = mount(() => <view main-thread:ref={{ _wkltId: 'ref' }} />);
  destroyMainThreadSnapshotRoot(a.root, a.scope);
  call.mockClear();
  applyRefQueue();
  expect(call).toHaveBeenCalledTimes(1);
  expect(call.mock.calls[0][0].element).toBe(b.host.children[0]);
  destroyMainThreadSnapshotRoot(b.root, b.scope);
});

it('removes list callbacks and still releases other nodes if a worklet cleanup throws', () => {
  const a = mount(() => <view />);
  const list = withWorkletRoot(a.scope, () => new SnapshotInstance('list'));
  a.root.insertBefore(list);
  const nativeList = list.__element_root;
  const detached = withWorkletRoot(a.scope, () => new SnapshotInstance('view'));
  detached.__worklet_ref_set = new Set([{
    _wkltId: 'cleanup',
    _unmount: () => {
      throw new Error('cleanup');
    },
  }]);
  const cleanup = vi.spyOn(globalThis, '__UpdateListCallbacks');
  const second = withWorkletRoot(a.scope, () => new SnapshotInstance('view'));
  second.__worklet_ref_set = new Set([{
    _wkltId: 'cleanup',
    _unmount: () => {
      throw new Error('second cleanup');
    },
  }]);
  const detachedId = detached.__id;
  expect(() => destroyMainThreadSnapshotRoot(a.root, a.scope)).toThrow('cleanup');
  expect(cleanup).toHaveBeenCalledWith(nativeList, expect.any(Function), expect.any(Function), expect.any(Function));
  expect(snapshotInstanceManager.values.has(detachedId)).toBe(false);
  expect(a.scope.disposed).toBe(true);
});

it.each([new Error('first cleanup'), undefined])(
  'cleans every ref on a disposed snapshot and preserves the first thrown value: %s',
  failure => {
    const calls = [];
    registerWorklet('main-thread', 'first-cleanup', () => () => {
      calls.push('first');
      throw failure;
    });
    registerWorklet('main-thread', 'second-cleanup', () => () => {
      calls.push('second');
      throw new Error('second cleanup');
    });
    registerWorklet('main-thread', 'last-cleanup', () => () => {
      calls.push('last');
    });
    registerWorklet('main-thread', 'sibling-tap', () => {
      calls.push('sibling tap');
    });
    const a = mount(() => (
      <view>
        <view main-thread:ref={{ _wkltId: 'first-cleanup' }} />
        <view main-thread:ref={{ _wkltId: 'second-cleanup' }} />
        <view main-thread:ref={{ _wkltId: 'last-cleanup' }} />
      </view>
    ));
    const b = mount(() => <view main-thread:bindtap={{ _wkltId: 'sibling-tap' }} />);
    applyRefQueue();
    const snapshot = a.root.childNodes[0];
    expect(snapshot.__worklet_ref_set.size).toBe(3);
    const thrown = [];
    try {
      destroyMainThreadSnapshotRoot(a.root, a.scope);
    } catch (error) {
      thrown.push(error);
    }
    expect(thrown).toEqual([failure]);
    expect(calls).toEqual(['first', 'second', 'last']);
    expect(snapshot.__worklet_ref_set.size).toBe(0);
    expect(snapshotInstanceManager.values.has(snapshot.__id)).toBe(false);
    expect(a.host.children).toEqual([]);
    const event = b.host.children[0].props.event['bindEvent:tap'].value;
    runWorklet(event, []);
    expect(calls).toEqual(['first', 'second', 'last', 'sibling tap']);
    destroyMainThreadSnapshotRoot(a.root, a.scope);
    destroyMainThreadSnapshotRoot(b.root, b.scope);
  },
);

it('continues recursive ref cleanup after a descendant throws without running a ref twice', () => {
  const root = new SnapshotInstance('root');
  const first = new SnapshotInstance('view');
  const next = new SnapshotInstance('view');
  root.__insertBefore(first);
  root.__insertBefore(next);
  const cleanup = vi.fn();
  first.__worklet_ref_set = new Set([{
    _wkltId: 'unused',
    _unmount: () => {
      throw new Error('child cleanup');
    },
  }]);
  next.__worklet_ref_set = new Set([{ _wkltId: 'unused', _unmount: cleanup }]);
  expect(() => unref(root, true)).toThrow('child cleanup');
  expect(first.__worklet_ref_set.size).toBe(0);
  expect(next.__worklet_ref_set.size).toBe(0);
  expect(cleanup).toHaveBeenCalledOnce();
  unref(root, true);
  expect(cleanup).toHaveBeenCalledOnce();
});

it('skips a sibling ref that was retired while the detached apply queue is running', () => {
  let b;
  const attached = vi.fn();
  registerWorklet('main-thread', 'retire-b', element => {
    if (element) destroyMainThreadSnapshotRoot(b.root, b.scope);
  });
  registerWorklet('main-thread', 'attach-b', element => {
    if (element) attached();
  });
  const a = mount(() => <view main-thread:ref={{ _wkltId: 'retire-b' }} />);
  b = mount(() => <view main-thread:ref={{ _wkltId: 'attach-b' }} />);
  applyRefQueue();
  expect(attached).not.toHaveBeenCalled();
  destroyMainThreadSnapshotRoot(a.root, a.scope);
});

it('forgets normal removals before root disposal and tolerates a manager-cleared detached node', () => {
  const a = mount(() => (
    <view>
      <text>A</text>
    </view>
  ));
  const child = a.root.childNodes[0];
  a.root.removeChild(child);
  const portal = withWorkletRoot(a.scope, () => new SnapshotInstance('view'));
  __SetAttribute(a.host, 'portal-host', true);
  applyNodesRefInsertBefore('[portal-host]', portal);
  applyNodesRefRemoveChild('[portal-host]', portal);
  const detached = withWorkletRoot(a.scope, () => new SnapshotInstance('view'));
  snapshotInstanceManager.values.delete(detached.__id);
  destroyMainThreadSnapshotRoot(a.root, a.scope);
  expect(takeSnapshotResources(a.scope).size).toBe(0);
});

it('tracks recycled element holders without deleting a different live instance with the same id', () => {
  const a = mount(() => <view />);
  const source = a.root.childNodes[0];
  const holder = source.takeElements();
  expect(holder.__element_root).toBeDefined();
  const foreign = new SnapshotInstance('view', holder.__id);
  destroyMainThreadSnapshotRoot(a.root, a.scope);
  expect(holder.__element_root).toBeUndefined();
  expect(a.host.children).toEqual([]);
  expect(holder.childNodes).toEqual([]);
  expect(snapshotInstanceManager.values.get(foreign.__id)).toBe(foreign);
  foreign.dispose();
});
