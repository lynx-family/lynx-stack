// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { createBackgroundSnapshotRoot, hydrateBackgroundSnapshotRoot } from '../../../src/snapshot/lifecycle/root';
import { render } from 'preact';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { root as pageRoot } from '../../../src/index';
import { __root } from '../../../src/root';
import { runDestroyTasks } from '../../../src/core/runtime-destroy';
import { LifecycleConstant } from '../../../src/snapshot/lifecycle/constant';
import {
  delayedEvents,
  isAcceptedFrameId,
  resetSnapshotEvents,
  takeFrameEvents,
} from '../../../src/snapshot/lifecycle/event/delayEvents';
import { removeCommitHookForTesting, replaceCommitHook } from '../../../src/snapshot/lifecycle/patch/commit';
import { destroyBackgroundSnapshotRoot } from '../../../src/snapshot/lifecycle/root';
import { getExecutingSnapshotDocument } from '../../../src/snapshot/lifecycle/rootScope';
import { render as renderFirstScreen } from '../../../src/snapshot/renderToOpcodes';
import { SnapshotInstance } from '../../../src/snapshot/snapshot/snapshot';
import { globalEnvManager } from '../utils/envManager';
import { waitSchedule } from '../utils/nativeMethod';

beforeEach(() => {
  globalEnvManager.resetEnv();
  replaceCommitHook();
});
afterEach(() => {
  globalEnvManager.switchToBackground();
  removeCommitHookForTesting();
  globalEnvManager.resetEnv();
  vi.restoreAllMocks();
});

function emit(handlerName, value) {
  lynx.getApp().OnLifecycleEvent([LifecycleConstant.publishEvent, { handlerName, data: { value } }]);
}

it('routes B native events without a page render, and claims A only when its frame arrives', async () => {
  globalEnvManager.switchToBackground();
  const calls = [];
  function mount(id, name) {
    const root = createBackgroundSnapshotRoot({ dispatchPatch: vi.fn() });
    render(<view bindtap={data => calls.push([name, data.value, getExecutingSnapshotDocument()])} />, root);
    const child = root.childNodes[0];
    return {
      root,
      frame: { id: id - 1, type: 'root', children: [{ id, type: child.type, values: [1] }] },
      sign: `${id}:0:`,
    };
  }
  const a = mount(-100, 'A');
  const b = mount(-200, 'B');
  emit(a.sign, 'before A');
  emit(b.sign, 'before B');
  hydrateBackgroundSnapshotRoot(b.root, b.frame);
  expect(calls).toEqual([['B', 'before B', b.root.ownerDocument]]);
  emit(b.sign, 'after B');
  lynx.getApp().publicComponentEvent('unused', b.sign, { value: 'component B' });
  expect(calls.slice(1).map(call => call[1])).toEqual(['after B', 'component B']);
  expect(delayedEvents.map(event => event[0])).toEqual([a.sign]);
  destroyBackgroundSnapshotRoot(b.root);
  emit(b.sign, 'destroyed B');
  expect(delayedEvents.map(event => event[0])).toEqual([a.sign]);
  hydrateBackgroundSnapshotRoot(a.root, a.frame);
  await waitSchedule();
  expect(calls.at(-1)).toEqual(['A', 'before A', a.root.ownerDocument]);
  expect(calls).toHaveLength(4);
  expect(delayedEvents).toEqual([]);
  destroyBackgroundSnapshotRoot(a.root);
});

it('page hydration does not consume another root early event and page events remain compatible', () => {
  const calls = [];
  const pageHandler = value => calls.push(['page', value.value]);
  function Page() {
    return <view bindtap={pageHandler} />;
  }
  function Host({ onTap }) {
    return <view bindtap={onTap} />;
  }
  pageRoot.render(<Page />);
  globalThis.__OnLifecycleEvent.mockClear();
  renderPage();
  const [pageFrame] = globalThis.__OnLifecycleEvent.mock.calls;
  const pageSign = `${__root.childNodes[0].__id}:0:`;
  const native = new SnapshotInstance('root');
  native.__elements = [__CreateView(0)];
  native.__element_root = native.__elements[0];
  renderFirstScreen(<Host onTap={() => {}} />, undefined, native);
  const frame = JSON.parse(JSON.stringify(native));
  const sign = `${frame.children[0].id}:0:`;
  globalEnvManager.switchToBackground();
  pageRoot.render(<Page />);
  const root = createBackgroundSnapshotRoot({ dispatchPatch: vi.fn() });
  render(<Host onTap={value => calls.push(['root', value.value])} />, root);
  emit(pageSign, 'early page');
  emit(sign, 'early root');
  lynx.getApp().OnLifecycleEvent(...pageFrame);
  expect(calls).toEqual([['page', 'early page']]);
  expect(delayedEvents.map(event => event[0])).toEqual([sign]);
  emit(sign, 'root after page');
  hydrateBackgroundSnapshotRoot(root, frame);
  expect(calls).toEqual([['page', 'early page'], ['root', 'early root'], ['root', 'root after page']]);
  emit(pageSign, 'page after');
  expect(calls.at(-1)).toEqual(['page', 'page after']);
  destroyBackgroundSnapshotRoot(root);
  emit(sign, 'retired');
  expect(delayedEvents).toEqual([]);
});

it('drops an accepted but removed first-screen target instead of treating it as a future frame', () => {
  globalEnvManager.switchToBackground();
  const callback = vi.fn();
  const root = createBackgroundSnapshotRoot({ dispatchPatch: vi.fn() });
  render(<view bindtap={callback} />, root);
  const type = root.childNodes[0].type;
  render(null, root);
  emit('-300:0:', 'before');
  hydrateBackgroundSnapshotRoot(root, { id: -301, type: 'root', children: [{ id: -300, type, values: [1] }] });
  emit('-300:0:', 'after');
  expect(callback).not.toHaveBeenCalled();
  expect(delayedEvents).toEqual([]);
  destroyBackgroundSnapshotRoot(root);
});

it('does not invoke handlers retained for delayed cleanup after logical removal', () => {
  globalEnvManager.switchToBackground();
  const callback = vi.fn();
  const root = createBackgroundSnapshotRoot({ dispatchPatch: vi.fn() });
  render(<view bindtap={callback} />, root);
  const type = root.childNodes[0].type;
  hydrateBackgroundSnapshotRoot(root, { id: -401, type: 'root', children: [{ id: -400, type, values: [1] }] });
  render(null, root);
  emit('-400:0:', 'removed');
  expect(callback).not.toHaveBeenCalled();
  destroyBackgroundSnapshotRoot(root);
});

it('retains stale-id tombstones during page reload but releases them at terminal destruction', () => {
  takeFrameEvents({ id: -500, type: 'root' });
  expect(isAcceptedFrameId(-500)).toBe(true);
  resetSnapshotEvents(false);
  expect(isAcceptedFrameId(-500)).toBe(true);
  runDestroyTasks();
  expect(isAcceptedFrameId(-500)).toBe(false);
});
