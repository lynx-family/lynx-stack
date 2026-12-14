// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { createBackgroundSnapshotRoot, hydrateBackgroundSnapshotRoot } from '../../../src/snapshot/lifecycle/root';
import { render } from 'preact';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRef, useState } from '../../../src/index';
import {
  resetBackgroundFunctionRuntime,
  runBackgroundFunction,
} from '../../../src/core/background-function/run-on-background';
import { resetFunctionCallReturnListener } from '../../../src/core/thread-function-call/return-value';
import {
  removeCommitHookForTesting,
  replaceCommitHook,
  submitRootPatch,
} from '../../../src/snapshot/lifecycle/patch/commit';
import { updateSnapshotRoot } from '../../../src/snapshot/lifecycle/patch/updateMainThread';
import { destroyBackgroundSnapshotRoot, reloadBackgroundSnapshotRoot } from '../../../src/snapshot/lifecycle/root';
import { render as renderFirstScreen } from '../../../src/snapshot/renderToOpcodes';
import { backgroundSnapshotInstanceManager } from '../../../src/snapshot/snapshot/backgroundSnapshot';
import { traverseSnapshotInstance } from '../../../src/snapshot/snapshot/utils';
import { setupPage } from '../../../src/snapshot/snapshot/definition';
import { SnapshotInstance } from '../../../src/snapshot/snapshot/snapshot';
import { clearConfigCacheForTesting } from '../../../src/snapshot/worklet/functionality';
import { disposeWorkletRoot, withWorkletRoot, WorkletRootScope } from '../../../src/worklet-runtime/bindings';
import { initWorklet } from '../../../src/worklet-runtime/workletRuntime';
import { globalEnvManager } from '../utils/envManager';
import { waitSchedule } from '../utils/nativeMethod';

let page;
const roots = [];
beforeEach(() => {
  globalEnvManager.resetEnv();
  globalThis.SystemInfo.lynxSdkVersion = '2.16';
  clearConfigCacheForTesting();
  initWorklet();
  page = __CreatePage('0', 0);
  setupPage(page);
  globalEnvManager.switchToBackground();
  replaceCommitHook();
});
afterEach(() => {
  globalEnvManager.switchToBackground();
  roots.splice(0).forEach(({ root, scope }) => {
    destroyBackgroundSnapshotRoot(root);
    disposeWorkletRoot(scope);
  });
  resetBackgroundFunctionRuntime();
  resetFunctionCallReturnListener();
  removeCommitHookForTesting();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  globalEnvManager.resetEnv();
});

function mount(ui, mode = 'ordered') {
  globalEnvManager.switchToMainThread();
  const host = __CreateView(0);
  __AppendElement(page, host);
  const main = new SnapshotInstance('root');
  main.__elements = [host];
  main.__element_root = host;
  const scope = new WorkletRootScope();
  withWorkletRoot(scope, () => renderFirstScreen(ui(), undefined, main));
  const frame = JSON.parse(JSON.stringify(main));
  const commits = [];
  globalEnvManager.switchToBackground();
  const root = createBackgroundSnapshotRoot({
    commitMode: mode,
    dispatchPatch: ({ patchList: patch, patchOptions: options }, finish) => commits.push({ patch, options, finish }),
  });
  render(ui(), root);
  const result = { root, scope, host, commits, frame };
  roots.push(result);
  return result;
}

function applyNext({ commits, scope, root }) {
  const commit = commits.shift();
  globalEnvManager.switchToMainThread();
  updateSnapshotRoot(
    { data: JSON.stringify(commit.patch), patchOptions: commit.options },
    root.ownerDocument.reloadVersion,
    scope,
  );
  globalEnvManager.switchToBackground();
  if (root.ownerDocument.commitMode === 'native') commit.finish();
}

it.each(['native', 'ordered'])('restores an expired detached subtree in %s mode', mode => {
  vi.useFakeTimers();
  function Item({ id, children }) {
    return <view id={id}>{children}</view>;
  }
  const a = mount(() => (
    <view id='subtree'>
      <Item id='left' />
      <Item id='right'>
        <Item id='grandchild' />
      </Item>
    </view>
  ), mode);
  hydrateBackgroundSnapshotRoot(a.root, a.frame);
  applyNext(a);
  const document = a.root.ownerDocument;
  const subtree = a.root.childNodes[0];
  expect(subtree.childNodes).toHaveLength(2);
  const nodes = [];
  traverseSnapshotInstance(subtree, node => nodes.push(node));
  a.root.removeChild(subtree);
  submitRootPatch(document, document.takePatch());
  vi.advanceTimersByTime(5000);
  applyNext(a);
  vi.advanceTimersByTime(10001);
  expect(nodes.every(node => !backgroundSnapshotInstanceManager.values.has(node.__id))).toBe(true);

  a.root.appendChild(subtree);
  submitRootPatch(document, document.takePatch());
  applyNext(a);
  for (const id of ['left', 'right', 'grandchild']) {
    expect(__QuerySelector(a.host, `[id="${id}"]`, {})).toBeDefined();
  }
  expect(nodes.every(node => backgroundSnapshotInstanceManager.values.get(node.__id) === node)).toBe(true);
  expect(nodes.every(node => document.nodes.has(node))).toBe(true);
});

it('waits for the real B node before invoking its query, without acknowledging any commits or hydrating A', async () => {
  const measured = vi.fn();
  let insert;
  function B() {
    const [visible, setVisible] = useState(false);
    if (__BACKGROUND__) insert = setVisible;
    return visible
      ? <view id='B-target' ref={ref => ref?.invoke({ method: 'boundingClientRect', success: measured }).exec()} />
      : null;
  }
  const aRef = createRef();
  const a = mount(() => <view ref={aRef} id='A-target' />);
  const b = mount(() => <B />);
  // The test environment has no native UI implementation. Keep the real selector
  // lookup and native target, supplying only the platform's measurement response.
  const nativeInvoke = vi.fn((node, method, _params, callback) => {
    expect(node).toBe(__QuerySelector(b.host, '[id="B-target"]', {}));
    expect(method).toBe('boundingClientRect');
    callback({ code: 0, data: { width: 37, height: 19 } });
  });
  vi.stubGlobal('__InvokeUIMethod', nativeInvoke);
  const query = vi.spyOn(lynx, 'createSelectorQuery').mockImplementation(() => {
    const selectorQuery = {
      select(selector) {
        return {
          invoke(options) {
            selectorQuery.exec = () =>
              __InvokeUIMethod(
                __QuerySelector(page, selector, {}),
                options.method,
                options.params,
                res => options.success(res.data),
              );
            return selectorQuery;
          },
        };
      },
      exec() {},
    };
    return selectorQuery;
  });
  aRef.current.invoke({ method: 'boundingClientRect' }).exec();
  hydrateBackgroundSnapshotRoot(b.root, b.frame);
  applyNext(b);
  insert(true);
  await waitSchedule();
  expect(b.commits).toHaveLength(2);
  expect(query).not.toHaveBeenCalled();
  expect(__QuerySelector(b.host, '[id="B-target"]', {})).toBeUndefined();
  applyNext(b);
  const node = __QuerySelector(b.host, '[id="B-target"]', {});
  expect(node).toBeDefined();
  expect(query).not.toHaveBeenCalled();
  applyNext(b);
  await waitSchedule();
  expect(nativeInvoke).toHaveBeenCalledTimes(1);
  expect(nativeInvoke.mock.calls[0][0]).toBe(node);
  expect(measured).toHaveBeenCalledExactlyOnceWith({ width: 37, height: 19 });
  expect(b.root.ownerDocument.backgroundContextIds.size).toBe(0);
  expect(b.root.ownerDocument.commitTasks.size).toBe(0);
  expect(b.root.ownerDocument.uiReady).toBe(false);
  expect(a.root.ownerDocument.afterApplyTasks).toHaveLength(1);
  expect(a.commits).toEqual([]);
});

it('preserves every forwarded NodesRef method and drops one-shot contexts on operation failure', async () => {
  const ref = createRef();
  const a = mount(() => <view ref={ref} />);
  const methods = ['fields', 'path', 'setNativeProps', 'animate', 'playAnimation', 'pauseAnimation', 'cancelAnimation'];
  const calls = [];
  const query = vi.spyOn(lynx, 'createSelectorQuery').mockImplementation(() => ({
    select: () =>
      Object.fromEntries(methods.map(method => [method, (...args) => ({ exec: () => calls.push({ method, args }) })])),
  }));
  for (const method of methods) ref.current[method]({ [method]: true }).exec();
  hydrateBackgroundSnapshotRoot(a.root, a.frame);
  expect(query).not.toHaveBeenCalled();
  applyNext(a);
  await waitSchedule();
  expect(calls.map(call => call.method)).toEqual(methods);
  expect(calls.map(call => call.args)).toEqual(methods.map(method => [{ [method]: true }]));
  expect(a.root.ownerDocument.backgroundContextIds.size).toBe(0);
  const report = vi.spyOn(lynx, 'reportError').mockImplementation(() => {});
  query.mockImplementation(() => {
    throw new Error('native query failure');
  });
  ref.current.fields({ id: true }).exec();
  applyNext(a);
  await waitSchedule();
  expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'native query failure' }));
  expect(a.root.ownerDocument.backgroundContextIds.size).toBe(0);
});

it('retains ordered mode through reload and discards old queued or delivered operations', async () => {
  const ref = createRef();
  const a = mount(() => <view ref={ref} />);
  ref.current.fields({ id: true }).exec();
  hydrateBackgroundSnapshotRoot(a.root, a.frame);
  const [oldTask] = a.commits[0].patch.afterApplyTasks;
  const oldRef = ref.current;
  a.root = reloadBackgroundSnapshotRoot(a.root, <view ref={ref} />);
  expect(a.root.ownerDocument.commitMode).toBe('ordered');
  const query = vi.spyOn(lynx, 'createSelectorQuery');
  oldRef.fields({ id: true }).exec();
  runBackgroundFunction({ obj: oldTask, params: [], resolveId: 1 });
  applyNext(a);
  await waitSchedule();
  expect(query).not.toHaveBeenCalled();
  ref.current.fields({ id: true }).exec();
  expect(a.root.ownerDocument.afterApplyTasks).toHaveLength(1);
  destroyBackgroundSnapshotRoot(a.root);
  expect(a.root.ownerDocument.afterApplyTasks).toEqual([]);
  expect(a.root.ownerDocument.backgroundContextIds.size).toBe(0);
});

it('rejects ordered queries explicitly on unsupported SDK versions', () => {
  const ref = createRef();
  mount(() => <view ref={ref} />);
  globalThis.SystemInfo.lynxSdkVersion = '2.15';
  expect(() => ref.current.fields({ id: true }).exec()).toThrow('require Lynx sdk version 2.16');
});
