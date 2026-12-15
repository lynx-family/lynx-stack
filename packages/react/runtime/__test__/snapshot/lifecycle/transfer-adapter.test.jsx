// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TransferRegistry } from '@lynx-js/react/experimental/transfer';
import { root as pageRoot, useState } from '../../../src/index';
import { resetBackgroundFunctionRuntime } from '../../../src/core/background-function/run-on-background';
import { resetFunctionCallReturnListener } from '../../../src/core/thread-function-call/return-value';
import { __root } from '../../../src/root';
import { createTransferRuntime } from '../../../src/snapshot/experimental/transfer/runtime';
import { RELOAD_VERSION } from '../../../src/snapshot/experimental/transfer/protocol';
import { LifecycleConstant } from '../../../src/snapshot/lifecycle/constant';
import { removeCommitHookForTesting } from '../../../src/snapshot/lifecycle/patch/commit';
import { getExecutingSnapshotDocument } from '../../../src/snapshot/lifecycle/rootScope';
import { clearPage, __page } from '../../../src/snapshot/snapshot/definition';
import { snapshotInstanceManager } from '../../../src/snapshot/snapshot/snapshot';
import { clearConfigCacheForTesting } from '../../../src/snapshot/worklet/functionality';
import { initWorklet } from '../../../src/worklet-runtime/workletRuntime';
import { globalEnvManager } from '../utils/envManager';
import { waitSchedule } from '../utils/nativeMethod';
import { inThread, installTransferHost } from '../utils/transferHost';

let host;
let providers;
let updates;
beforeEach(() => {
  globalEnvManager.resetEnv();
  clearPage();
  SystemInfo.lynxSdkVersion = '2.16';
  clearConfigCacheForTesting();
  initWorklet();
  host = installTransferHost();
  updates = new Map();
  providers = new Map([[
    'Counter',
    ({ transferId }) =>
      function Counter({ label = transferId, empty = false, fail = false }) {
        if (fail) throw new Error('render failed');
        const [count, setCount] = useState(0);
        if (__BACKGROUND__) updates.set(transferId, setCount);
        return empty && count === 0 ? null : <view id={`${label}-${count}`} bindtap={() => setCount(n => n + 1)} />;
      },
  ]]);
});
afterEach(() => {
  host.native.fire('__DestroyLifetime', {});
  globalEnvManager.switchToBackground();
  resetBackgroundFunctionRuntime();
  resetFunctionCallReturnListener();
  removeCommitHookForTesting();
  vi.restoreAllMocks();
  host.restore();
  vi.unstubAllGlobals();
  globalEnvManager.resetEnv();
  clearPage();
});

function start() {
  return [
    inThread(true, () => createTransferRuntime(providers)),
    inThread(false, () => createTransferRuntime(providers)),
  ];
}
function create(id, props = {}) {
  host.native.fire('__CreateTransfer', { transferId: id, componentName: 'Counter', initialProps: props });
}
function element(id) {
  return __QuerySelector(__page, `[transfer-id="${id}"]`, {});
}
function view(id, label) {
  return __QuerySelector(element(id), `[id="${label}"]`, {});
}

it('keeps the ordinary page and hydrates empty B while A first screen is held, with no commit ACK', async () => {
  start();
  function Page() {
    return <text>ordinary page</text>;
  }
  inThread(true, () => pageRoot.render(<Page />));
  create('A');
  create('B', { empty: true });
  inThread(true, () => globalThis.renderPage({ initial: true }));
  expect(lynx.__initData).toEqual({ initial: true });
  expect(__page.children).toHaveLength(3);
  inThread(false, () => pageRoot.render(<Page />));
  host.take('__CreateTransfer', 'A').deliver();
  host.take('__CreateTransfer', 'B').deliver();
  const aFrame = host.take('__TransferSyncFirstScreen', 'A');
  host.take('__TransferSyncFirstScreen', 'B').deliver();
  host.drain();
  expect(element('B').children).toEqual([]);
  globalEnvManager.switchToBackground();
  updates.get('B')(1);
  await waitSchedule();
  expect(element('B').children).toEqual([]);
  host.drain();
  expect(view('B', 'B-1')).toBeDefined();
  expect(view('A', 'A-0')).toBeDefined();
  const aSign = element('A').children[0].props.event['bindEvent:tap'];
  lynx.getApp().OnLifecycleEvent([LifecycleConstant.publishEvent, { handlerName: aSign, data: { type: 'tap' } }]);
  aFrame.deliver();
  await waitSchedule();
  host.drain();
  expect(view('A', 'A-1')).toBeDefined();
  expect(view('B', 'B-1')).toBeDefined();
  expect(new Set(host.sent.map(packet => packet.type))).toEqual(
    new Set([
      '__CreateTransfer',
      '__TransferSyncFirstScreen',
      '__TransferUpdateMainThread',
    ]),
  );
  const packet = host.sent.find(packet => packet.type === '__TransferUpdateMainThread').data;
  expect(Object.keys(packet).sort()).toEqual(['kind', 'patchList', 'patchOptions', 'reloadVersion', 'transferId']);
  expect(host.errors).not.toHaveBeenCalled();
});

it('updates props without resetting state and reloads only one root, rejecting old commits and frames', async () => {
  start();
  inThread(true, () => globalThis.renderPage());
  create('A');
  create('B');
  host.drain();
  globalEnvManager.switchToBackground();
  updates.get('A')(3);
  await waitSchedule();
  const stale = host.take('__TransferUpdateMainThread', 'A');
  host.native.fire('__UpdateTransfer', { transferId: 'B', props: { label: 'updated' } });
  host.drain();
  expect(view('B', 'updated-0')).toBeDefined();
  host.native.fire('__ReloadTransfer', { transferId: 'A', props: { label: 'reload' } });
  const frame = host.take('__TransferSyncFirstScreen', 'A');
  frame.deliver();
  host.drain();
  stale.deliver();
  frame.deliver();
  host.drain();
  expect(view('A', 'reload-0')).toBeDefined();
  expect(view('B', 'updated-0')).toBeDefined();
  updates.get('A')(1);
  await waitSchedule();
  host.drain();
  expect(view('A', 'reload-1')).toBeDefined();
  host.native.fire('__DestroyTransfer', { transferId: 'A' });
  host.drain();
  expect(element('A')).toBeUndefined();
  expect(view('B', 'updated-0')).toBeDefined();
  frame.deliver();
  stale.deliver();
  host.native.fire('__DestroyTransfer', { transferId: 'A' });
  host.native.fire('__UpdateTransfer', { transferId: 'A', props: {} });
  host.native.fire('__ReloadTransfer', { transferId: 'missing', props: {} });
  create('A');
  host.drain();
  expect(element('A')).toBeUndefined();
  expect(host.sent.filter(packet => packet.type === '__DestroyTransfer')).toHaveLength(1);
  expect(host.errors).not.toHaveBeenCalled();
});

it('handles queued native commands before page rendering and reports an unknown component', () => {
  start();
  create('pending');
  host.native.fire('__UpdateTransfer', { transferId: 'pending', props: { label: 'early' } });
  host.native.fire('__ReloadTransfer', { transferId: 'pending', props: { label: 'latest' } });
  host.native.fire('__CreateTransfer', { transferId: 'unknown', componentName: 'Missing', initialProps: {} });
  create('retired');
  host.native.fire('__DestroyTransfer', { transferId: 'retired' });
  inThread(true, () => globalThis.renderPage());
  create('pending');
  host.drain();
  expect(view('pending', 'latest-0')).toBeDefined();
  expect(element('retired')).toBeUndefined();
  expect(host.errors).toHaveBeenCalledExactlyOnceWith(new Error('Unknown transfer component: Missing'));
});

it('keeps a newer first screen delivered ahead of create and reload commands', () => {
  start();
  inThread(true, () => globalThis.renderPage());
  create('future');
  host.native.fire('__ReloadTransfer', { transferId: 'future', props: { label: 'one' } });
  host.native.fire('__ReloadTransfer', { transferId: 'future', props: { label: 'two' } });
  const newest = host.take('__TransferSyncFirstScreen', 'future', true);
  expect(JSON.parse(newest.data.snapshot).extraProps[RELOAD_VERSION]).toBe(2);
  newest.deliver();
  host.take('__TransferSyncFirstScreen', 'future').deliver();
  host.drain();
  expect(view('future', 'two-0')).toBeDefined();
  expect(host.errors).not.toHaveBeenCalled();
});

it('rejects malformed frames and inconsistent current-lifetime patches without changing siblings', () => {
  start();
  inThread(true, () => globalThis.renderPage());
  create('A');
  host.drain();
  host.send(true, '__TransferSyncFirstScreen', {
    transferId: 'A',
    snapshot: JSON.stringify({ id: -100, type: 'root' }),
  });
  for (
    const packet of [
      { reloadVersion: 0, kind: 'update', patchOptions: { reloadVersion: 1 } },
      { reloadVersion: 0, kind: 'hydrate', patchOptions: { reloadVersion: 0 } },
      { reloadVersion: 0, kind: 'unknown', patchOptions: { reloadVersion: 0 } },
    ]
  ) host.send(false, '__TransferUpdateMainThread', { ...packet, transferId: 'A', patchList: { patchList: [] } });
  host.send(false, '__TransferUpdateMainThread', { transferId: 'missing', reloadVersion: 0 });
  host.send(false, '__TransferUpdateMainThread', { transferId: 'A', reloadVersion: 99 });
  host.drain();
  expect(host.errors).toHaveBeenCalledTimes(4);
  expect(view('A', 'A-0')).toBeDefined();
});

it('cleans a failed first-screen render and keeps the old root when reload preparation fails', () => {
  start();
  inThread(true, () => globalThis.renderPage());
  const baseline = snapshotInstanceManager.values.size;
  create('broken', { fail: true });
  expect(element('broken')).toBeUndefined();
  expect(snapshotInstanceManager.values.size).toBe(baseline);
  create('good');
  host.drain();
  host.native.fire('__ReloadTransfer', { transferId: 'good', props: { fail: true } });
  expect(view('good', 'good-0')).toBeDefined();
  expect(host.errors).toHaveBeenCalledTimes(2);
  providers.set('Counter', () => undefined);
  create('invalid-component');
  expect(host.errors).toHaveBeenLastCalledWith(new Error('Transfer provider must return a component: Counter'));
});

it('registers the public opt-in API on both threads without disabling ordinary root.render', () => {
  const provider = vi.fn(providers.get('Counter'));
  inThread(true, () => TransferRegistry.registerComponent('Counter', provider));
  inThread(true, () => TransferRegistry.registerComponent('Counter', provider));
  inThread(false, () => TransferRegistry.registerComponent('Counter', provider));
  inThread(true, () => pageRoot.render(<text>page</text>));
  expect(__root.__jsx).toBeDefined();
  inThread(true, () => globalThis.renderPage());
  create('public');
  host.drain();
  expect(provider.mock.calls).toEqual([[{ transferId: 'public' }], [{ transferId: 'public' }]]);
  expect(view('public', 'public-0')).toBeDefined();
  expect(host.errors).not.toHaveBeenCalled();
});

it('retires child roots on an enclosing page reload and accepts new transfer IDs afterwards', () => {
  start();
  inThread(true, () => globalThis.renderPage());
  create('old');
  host.drain();
  inThread(true, () => globalThis.updatePage({ value: 1 }, {}));
  expect(element('old')).toBeDefined();
  inThread(true, () => globalThis.updatePage({ value: 2 }, { reloadTemplate: true }));
  host.drain();
  expect(element('old')).toBeUndefined();
  create('new');
  host.drain();
  expect(view('new', 'new-0')).toBeDefined();
  expect(host.errors).not.toHaveBeenCalled();
});

it('rolls back native attachment failures and forwards destruction when reload attachment fails', () => {
  start();
  inThread(true, () => globalThis.renderPage());
  const flush = vi.spyOn(globalThis, '__FlushElementTree');
  flush.mockImplementationOnce(() => {
    throw new Error('attach failed');
  });
  create('failed');
  expect(element('failed')).toBeUndefined();
  create('reload-failed');
  host.drain();
  flush.mockImplementationOnce(() => {
    throw new Error('reload attach failed');
  });
  host.native.fire('__ReloadTransfer', { transferId: 'reload-failed', props: {} });
  host.drain();
  expect(element('reload-failed')).toBeUndefined();
  expect(host.errors).toHaveBeenCalledTimes(2);
});

it.each(['__CreateElement', '__SetAttribute', '__AppendElement'])(
  'releases a prepared root when %s fails before native attachment',
  operation => {
    start();
    inThread(true, () => globalThis.renderPage());
    create('sibling');
    host.drain();
    const baseline = new Map(snapshotInstanceManager.values);
    const remove = vi.spyOn(globalThis, '__RemoveElement');
    const failure = new Error(`${operation} failed`);
    vi.spyOn(globalThis, operation).mockImplementationOnce(() => {
      throw failure;
    });
    create('failed-host');
    expect(host.errors).toHaveBeenCalledExactlyOnceWith(failure);
    expect(snapshotInstanceManager.values).toEqual(baseline);
    expect(remove).not.toHaveBeenCalled();
    expect(element('failed-host')).toBeUndefined();
    expect(host.sent.some(packet => packet.data.transferId === 'failed-host')).toBe(false);

    create('recovered');
    host.drain();
    expect(view('recovered', 'recovered-0')).toBeDefined();
    expect(view('sibling', 'sibling-0')).toBeDefined();
  },
);

it('uses current queued props and skips a retired queued instance during reentrant attachment', async () => {
  start();
  registerWorklet('main-thread', 'update-queued-transfer', element => {
    if (!element) return;
    host.native.fire('__UpdateTransfer', { transferId: 'B', props: { label: 'updated-during-A-attach' } });
    host.native.fire('__DestroyTransfer', { transferId: 'C' });
  });
  providers.set('Starter', () => () => <view main-thread:ref={{ _wkltId: 'update-queued-transfer' }} />);
  host.native.fire('__CreateTransfer', { transferId: 'A', componentName: 'Starter', initialProps: {} });
  create('B');
  create('C');
  inThread(true, () => globalThis.renderPage());
  host.drain();
  expect(view('B', 'updated-during-A-attach-0')).toBeDefined();
  expect(element('C')).toBeUndefined();
  expect(host.sent.some(packet => packet.type === '__CreateTransfer' && packet.data.transferId === 'C')).toBe(false);
  globalEnvManager.switchToBackground();
  updates.get('B')(1);
  await waitSchedule();
  host.drain();
  expect(view('B', 'updated-during-A-attach-1')).toBeDefined();
  expect(element('A')).toBeDefined();
  expect(host.errors).not.toHaveBeenCalled();
});

it('releases a prepared replacement if old cleanup throws, and continues terminal cleanup across roots', () => {
  const dispose = start();
  inThread(true, () => globalThis.renderPage());
  registerWorklet('main-thread', 'throw-cleanup', element => {
    if (element) {
      return () => {
        throw new Error('cleanup failed');
      };
    }
  });
  providers.set('Counter', () => () => <view main-thread:ref={{ _wkltId: 'throw-cleanup' }} />);
  create('reload');
  host.native.fire('__ReloadTransfer', { transferId: 'reload', props: {} });
  expect(element('reload')).toBeUndefined();
  create('one');
  create('two');
  expect(() => inThread(true, dispose[0])).toThrow('cleanup failed');
  expect(element('one')).toBeUndefined();
  expect(element('two')).toBeUndefined();
  expect(() => inThread(true, dispose[0])).not.toThrow();
});

it('cleans a failed background render without inventing a reverse destroy event', () => {
  start();
  inThread(true, () => globalThis.renderPage());
  providers.set('Counter', () => () => {
    if (__BACKGROUND__) throw new Error('background render failed');
    return <view />;
  });
  create('failed-background');
  host.drain();
  expect(host.errors).toHaveBeenCalledExactlyOnceWith(new Error('background render failed'));
  expect(host.sent.some(packet => packet.type === '__DestroyTransfer')).toBe(false);
  host.native.fire('__DestroyTransfer', { transferId: 'failed-background' });
  host.drain();
  expect(element('failed-background')).toBeUndefined();
});

it('recovers from a failed first background render through reload rather than props updates', async () => {
  start();
  inThread(true, () => globalThis.renderPage());
  const documents = [];
  providers.set('Counter', () =>
    function Counter({ fail = false }) {
      const [count, setCount] = useState(0);
      if (__BACKGROUND__) {
        documents.push(getExecutingSnapshotDocument());
        updates.set('failed-background', setCount);
        if (fail) throw new Error('initial background render failed');
      }
      return <view id={`recovered-${count}`} />;
    });
  create('failed-background', { fail: true });
  host.drain();
  const failed = documents[0];
  expect(failed.disposed).toBe(true);
  expect(failed.nodes.size).toBe(0);
  host.native.fire('__UpdateTransfer', { transferId: 'failed-background', props: {} });
  host.drain();
  expect(documents).toHaveLength(1);
  host.native.fire('__ReloadTransfer', { transferId: 'failed-background', props: {} });
  host.drain();
  expect(documents.at(-1).reloadVersion).toBe(1);
  globalEnvManager.switchToBackground();
  updates.get('failed-background')(1);
  await waitSchedule();
  host.drain();
  expect(view('failed-background', 'recovered-1')).toBeDefined();
  expect(host.errors).toHaveBeenCalledExactlyOnceWith(new Error('initial background render failed'));
});

it('does not retire a shared first-screen worklet when another root is destroyed', () => {
  start();
  inThread(true, () => globalThis.renderPage());
  const callback = vi.fn();
  registerWorklet('main-thread', 'shared', callback);
  const shared = { _wkltId: 'shared' };
  providers.set('Counter', () => () => <view main-thread:bindtap={shared} />);
  create('A');
  create('B');
  host.take('__CreateTransfer', 'A').deliver();
  const held = host.take('__TransferSyncFirstScreen', 'A');
  host.drain();
  host.native.fire('__DestroyTransfer', { transferId: 'B' });
  host.drain();
  const event = element('A').children[0].props.event['bindEvent:tap'].value;
  inThread(true, () => runWorklet(event, []));
  expect(callback).toHaveBeenCalledTimes(1);
  held.deliver();
  host.drain();
  expect(host.errors).not.toHaveBeenCalled();
});

it('ignores replayed create and stale background commands after native destruction', () => {
  start();
  inThread(true, () => globalThis.renderPage());
  create('A');
  const init = host.take('__CreateTransfer', 'A');
  init.deliver();
  init.deliver();
  host.drain();
  expect(view('A', 'A-0')).toBeDefined();
  host.native.fire('__DestroyTransfer', { transferId: 'A' });
  host.drain();
  init.deliver();
  host.send(true, '__UpdateTransfer', { transferId: 'A', props: {} });
  host.send(true, '__ReloadTransfer', { transferId: 'A', props: {} });
  host.send(true, '__DestroyTransfer', { transferId: 'A' });
  host.drain();
  expect(element('A')).toBeUndefined();
  expect(host.errors).not.toHaveBeenCalled();
});

it('rejects native callbacks already queued when the controller is disposed', () => {
  start();
  inThread(true, () => globalThis.renderPage());
  const queued = host.native.queue('__CreateTransfer', {
    transferId: 'late',
    componentName: 'Counter',
    initialProps: {},
  });
  host.native.fire('__DestroyLifetime', {});
  queued();
  expect(element('late')).toBeUndefined();
  expect(host.errors).not.toHaveBeenCalled();
});

it('defers reentrant creates from cleanup until the enclosing page has reloaded', () => {
  start();
  inThread(true, () => globalThis.renderPage());
  registerWorklet('main-thread', 'create-on-cleanup', element => {
    if (element) return () => create('replacement');
  });
  providers.set('Old', () => () => <view main-thread:ref={{ _wkltId: 'create-on-cleanup' }} />);
  host.native.fire('__CreateTransfer', { transferId: 'old', componentName: 'Old', initialProps: {} });
  inThread(true, () => globalThis.updatePage({}, { reloadTemplate: true }));
  host.drain();
  expect(element('old')).toBeUndefined();
  expect(view('replacement', 'replacement-0')).toBeDefined();
  expect(host.errors).not.toHaveBeenCalled();
});

it.each([new Error('child cleanup failed'), undefined])(
  'finishes page reload before reporting cleanup error %s',
  error => {
    start();
    inThread(true, () => pageRoot.render(<text>ordinary page</text>));
    inThread(true, () => globalThis.renderPage());
    const updatePage = vi.spyOn(globalThis, 'updatePage');
    let reloading = false;
    registerWorklet('main-thread', 'failing-page-cleanup', element => {
      if (element) {
        return () => {
          if (!reloading) return;
          create('replacement');
          throw error;
        };
      }
    });
    providers.set('Old', () => () => <view main-thread:ref={{ _wkltId: 'failing-page-cleanup' }} />);
    host.native.fire('__CreateTransfer', { transferId: 'old', componentName: 'Old', initialProps: {} });
    create('sibling');
    host.drain();
    expect(host.errors).not.toHaveBeenCalled();
    reloading = true;
    inThread(true, () => globalThis.updatePage({ value: 'new page' }, { reloadTemplate: true }));
    host.drain();
    expect(updatePage).toHaveBeenCalledExactlyOnceWith({ value: 'new page' }, { reloadTemplate: true });
    expect(element('old')).toBeUndefined();
    expect(element('sibling')).toBeUndefined();
    expect(host.errors).toHaveBeenCalledExactlyOnceWith(error);
    expect(view('replacement', 'replacement-0')).toBeDefined();
  },
);

it.each([false, true])('drains reentrant creates when page reload throws (cleanup also fails: %s)', cleanupFails => {
  start();
  inThread(true, () => globalThis.renderPage());
  const pageError = new Error('page reload failed');
  const cleanupError = new Error('cleanup failed');
  registerWorklet('main-thread', 'create-before-failed-reload', element => {
    if (element) {
      return () => {
        create('replacement');
        if (cleanupFails) throw cleanupError;
      };
    }
  });
  providers.set('Old', () => () => <view main-thread:ref={{ _wkltId: 'create-before-failed-reload' }} />);
  host.native.fire('__CreateTransfer', { transferId: 'old', componentName: 'Old', initialProps: {} });
  vi.spyOn(snapshotInstanceManager, 'clear').mockImplementationOnce(() => {
    throw pageError;
  });
  expect(() => inThread(true, () => globalThis.updatePage({}, { reloadTemplate: true }))).toThrow(pageError);
  host.drain();
  expect(element('old')).toBeUndefined();
  expect(view('replacement', 'replacement-0')).toBeDefined();
  expect(host.errors.mock.calls).toEqual(cleanupFails ? [[cleanupError]] : []);
});

it('consumes failed background reload lifetimes and cleans their nodes before a later reload', async () => {
  start();
  inThread(true, () => globalThis.renderPage());
  const documents = [];
  function FailingChild({ fail }) {
    if (__BACKGROUND__ && fail) throw new Error('background reload failed');
    return <view id='last-child' />;
  }
  providers.set('Recovering', () =>
    function Recovering({ fail = false }) {
      const [count, setCount] = useState(0);
      if (__BACKGROUND__) {
        documents.push(getExecutingSnapshotDocument());
        updates.set('recovering', setCount);
      }
      return (
        <view id={`recovered-${count}`}>
          <view id='first-child' />
          <FailingChild fail={fail} />
        </view>
      );
    });
  host.native.fire('__CreateTransfer', { transferId: 'recovering', componentName: 'Recovering', initialProps: {} });
  create('sibling');
  host.drain();
  host.native.fire('__ReloadTransfer', { transferId: 'recovering', props: { fail: true } });
  host.drain();
  const failed = documents.at(-1);
  expect(failed.reloadVersion).toBe(1);
  expect(failed.disposed).toBe(true);
  expect(failed.nodes.size).toBe(0);
  expect(host.errors).toHaveBeenCalledExactlyOnceWith(new Error('background reload failed'));
  host.native.fire('__UpdateTransfer', { transferId: 'recovering', props: {} });
  host.drain();
  expect(failed.nodes.size).toBe(0);

  host.native.fire('__ReloadTransfer', { transferId: 'recovering', props: {} });
  host.drain();
  expect(documents.at(-1).reloadVersion).toBe(2);
  expect(documents.at(-1).disposed).toBe(false);
  globalEnvManager.switchToBackground();
  updates.get('recovering')(1);
  await waitSchedule();
  host.drain();
  expect(view('recovering', 'recovered-1')).toBeDefined();
  expect(view('recovering', 'last-child')).toBeDefined();
  expect(view('sibling', 'sibling-0')).toBeDefined();
  expect(host.errors).toHaveBeenCalledTimes(1);
});
