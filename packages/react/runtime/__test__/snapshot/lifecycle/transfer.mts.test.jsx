// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
// Main thread side of the transfer protocol. The first `registerComponent` fixes
// the thread, so the background side lives in `transfer.test.jsx`.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { runOnBackground } from '../../../src/core/background-function/run-on-background';
import { resetFunctionCallReturnListener } from '../../../src/core/thread-function-call/return-value';
import { root } from '../../../src/index';
import { TransferRegistry } from '@lynx-js/react/experimental/transfer';
import { __root } from '../../../src/root';
import { gSignMap } from '../../../src/snapshot/list/list';
import { __pendingListUpdates } from '../../../src/snapshot/list/pendingListUpdates';
import { snapshotInstanceManager } from '../../../src/snapshot/snapshot/snapshotInstanceManager';
import { WorkletEvents } from '../../../src/worklet-runtime/bindings/events';
import { hydrateJsFnHandles, initRunOnBackgroundDelay } from '../../../src/worklet-runtime/run-on-background/index';
import { globalEnvManager } from '../utils/envManager';
import { elementTree } from '../utils/nativeMethod';

function makeBus(stringify) {
  const listeners = {};
  const sent = [];
  return {
    of: type => sent.filter(event => event.type === type).map(event => event.data),
    addEventListener(type, listener) {
      (listeners[type] ??= []).push(listener);
    },
    removeEventListener(type, listener) {
      listeners[type] = listeners[type]?.filter(l => l !== listener);
    },
    dispatchEvent(event) {
      sent.push({ type: event.type, data: JSON.parse(event.data) });
    },
    fire(type, data) {
      listeners[type]?.forEach(listener => listener({ data: stringify ? JSON.stringify(data) : data }));
    },
  };
}

// Background payloads are JSON strings; native and engine payloads are objects.
const link = makeBus(true);
const native = makeBus(false);
const engine = makeBus(false);
const reportError = vi.fn();

function Bubble(props) {
  return (
    <view>
      <text>{props.text}</text>
    </view>
  );
}
function Page() {
  return <view />;
}

function create(transferId) {
  native.fire('__CreateTransfer', { transferId, componentName: 'Bubble', initialProps: { text: `t${transferId}` } });
}
function commit(transferId, seq, isHydration = false, version = 0) {
  link.fire('__TransferCommit', {
    transferId,
    version,
    seq,
    kind: isHydration ? 'hydrate' : 'update',
    patchList: { patchList: [{ id: seq, snapshotPatch: [] }] },
    patchOptions: { reloadVersion: 0, isHydration },
  });
  return link.of('__TransferCommitResult').at(-1);
}

beforeAll(() => {
  globalEnvManager.resetEnv();
  elementTree.clear();
  vi.stubGlobal('lynx', {
    ...lynx,
    getCoreContext: () => link,
    getJSContext: () => link,
    getEngine: () => engine,
    getNative: () => native,
    reportError,
  });
});

afterAll(() => {
  native.fire('__DestroyLifetime', {});
  vi.unstubAllGlobals();
  globalEnvManager.resetEnv();
  elementTree.clear();
});

describe('transfer (main thread)', () => {
  it('creates components after the page renders and sends their first frames', () => {
    TransferRegistry.registerComponent('Bubble', () => Bubble);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    root.render(<Page />);
    expect(__root.__jsx).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('`root.render` is ignored on transfer pages'));
    warn.mockRestore();

    create('1');
    native.fire('__CreateTransfer', { transferId: 'missing', componentName: 'Missing', initialProps: {} });
    // Props sent before the page renders replace the queued initial props.
    native.fire('__UpdateTransfer', { transferId: '1', props: { text: 'early' } });
    native.fire('__ReloadTransfer', { transferId: '1', props: { text: 'queued' } });
    expect(link.of('__TransferFirstFrame')).toHaveLength(0);
    expect(link.of('__UpdateTransfer')).toHaveLength(0);
    expect(link.of('__ReloadTransfer')).toHaveLength(0);

    engine.fire('__RenderPage', [{ text: 'init' }]);
    expect(lynx.__initData).toEqual({ text: 'init' });
    expect(reportError).toHaveBeenCalledWith(new Error('Unknown transfer component: Missing'));
    expect(elementTree.root.type).toBe('page');
    expect(elementTree.root.children).toHaveLength(1);
    const element = elementTree.root.children[0];
    expect(element.type).toBe('transfer-view');
    expect(element.props['transfer-id']).toBe('1');
    expect(element.children[0].type).toBe('view');

    expect(link.of('__CreateTransfer')).toMatchObject([{ transferId: '1', componentName: 'Bubble' }]);
    const [frame] = link.of('__TransferFirstFrame');
    expect(frame.transferId).toBe('1');
    expect(JSON.parse(frame.snapshot).type).toBe('root');
    expect(frame.snapshot).toContain('queued');
  });

  it('applies commits in sequence and reports the result', () => {
    expect(commit('1', 1, true)).toEqual({ transferId: '1', version: 0, seq: 1, status: 'applied' });
    expect(commit('1', 2)).toEqual({ transferId: '1', version: 0, seq: 2, status: 'applied' });
    expect(commit('1', 4)).toEqual({ transferId: '1', version: 0, seq: 4, status: 'failed' });
    expect(reportError).toHaveBeenCalledWith(new Error('Transfer commit sequence mismatch'));
    expect(commit('404', 1)).toEqual({ transferId: '404', version: 0, seq: 1, status: 'disposed' });
  });

  it('re-renders and re-syncs the first frame when props reload', () => {
    const view = elementTree.root.children[0].children[0];
    const size = snapshotInstanceManager.values.size;
    native.fire('__ReloadTransfer', { transferId: '1', props: { text: 'x' } });
    expect(link.of('__ReloadTransfer')).toEqual([{ transferId: '1', props: { text: 'x' } }]);

    // Like a template reload, the new frame reuses the elements of the previous one.
    expect(elementTree.root.children[0].children[0]).toBe(view);
    expect(view.children[0].children[0].props.text).toBe('x');
    expect(snapshotInstanceManager.values.size).toBe(size);
    const frames = link.of('__TransferFirstFrame');
    expect(frames).toHaveLength(2);
    expect(frames[1].snapshot).toContain('"x"');

    // Commits rendered against the replaced frame are dropped; the new version restarts at seq 1.
    const results = link.of('__TransferCommitResult').length;
    commit('1', 3);
    expect(link.of('__TransferCommitResult')).toHaveLength(results);
    expect(commit('1', 1, true, 1)).toEqual({ transferId: '1', version: 1, seq: 1, status: 'applied' });
  });

  it('disposes in both directions', () => {
    const before = snapshotInstanceManager.values.size;
    create('2');
    expect(elementTree.root.children).toHaveLength(2);
    expect(snapshotInstanceManager.values.size).toBeGreaterThan(before);

    // Disposed by native: the background thread is told to tear down.
    native.fire('__DestroyTransfer', { transferId: '2' });
    expect(elementTree.root.children).toHaveLength(1);
    expect(snapshotInstanceManager.values.size).toBe(before);
    expect(link.of('__DestroyTransfer')).toEqual([{ transferId: '2' }]);

    // Disposed by the background thread: nothing is echoed back.
    link.fire('__TransferDisposed', { transferId: '1' });
    expect(elementTree.root.children).toHaveLength(0);
    expect(link.of('__DestroyTransfer')).toHaveLength(1);
    expect(commit('1', 3).status).toBe('disposed');
  });

  it('rolls back a creation whose first frame throws', () => {
    TransferRegistry.registerComponent('Broken', () => () => {
      throw new Error('broken');
    });
    native.fire('__CreateTransfer', { transferId: '3', componentName: 'Broken', initialProps: {} });
    expect(reportError).toHaveBeenCalledWith(new Error('broken'));
    expect(elementTree.root.children).toHaveLength(0);
    expect(link.of('__DestroyTransfer')).toEqual([{ transferId: '2' }, { transferId: '3' }]);

    // A props update whose frame throws rolls back the same way.
    TransferRegistry.registerComponent('Flaky', () => props => {
      if (props.fail) throw new Error('flaky');
      return <view />;
    });
    const size = snapshotInstanceManager.values.size;
    native.fire('__CreateTransfer', { transferId: '4', componentName: 'Flaky', initialProps: {} });
    native.fire('__ReloadTransfer', { transferId: '4', props: { fail: true } });
    expect(reportError).toHaveBeenCalledWith(new Error('flaky'));
    expect(elementTree.root.children).toHaveLength(0);
    expect(snapshotInstanceManager.values.size).toBe(size);
    expect(link.of('__DestroyTransfer').at(-1)).toEqual({ transferId: '4' });

    // A page rendered without data gets empty init data.
    engine.fire('__RenderPage', []);
    expect(lynx.__initData).toEqual({});
  });

  it('runs first-screen runOnBackground calls after their own transfer hydrates', () => {
    const previousImpl = globalThis.lynxWorkletImpl;
    const previousSdkVersion = SystemInfo.lynxSdkVersion;
    SystemInfo.lynxSdkVersion = '4.0';
    // Only the parts of the worklet runtime that `onHydrationFinished` touches.
    globalThis.lynxWorkletImpl = {
      _runOnBackgroundDelayImpl: initRunOnBackgroundDelay(),
      _refImpl: { clearFirstScreenWorkletRefMap() {} },
      _eventDelayImpl: { clearDelayedWorklets() {} },
    };
    const firstScreenHandle = () => Object.assign(() => {}, { _isFirstScreen: true });
    // What the hydrate patch of an instance binds onto its first-screen handles.
    const bind = (handle, jsFnId, execId) =>
      hydrateJsFnHandles({ _jsFn: { _jsFnId: jsFnId } }, { _jsFn: handle }, execId);
    const sent = () => link.of(WorkletEvents.runOnBackground).map(({ obj }) => obj);
    try {
      create('rb-a');
      create('rb-b');
      const handleA = firstScreenHandle();
      const handleB = firstScreenHandle();
      const lateHandleB = firstScreenHandle();

      // Both instances call from their first frames before any hydration.
      void runOnBackground(handleA)();
      void runOnBackground(handleB)();

      // `rb-a` hydrates first.
      bind(handleA, 1, 101);
      expect(commit('rb-a', 1, true).status).toBe('applied');
      expect(sent()).toEqual([{ _jsFnId: 1, _execId: 101 }]);

      // `rb-b` is still waiting and calls again from its first frame.
      void runOnBackground(lateHandleB)();

      // `rb-b` hydrates: both of its calls should reach the background now.
      bind(handleB, 2, 202);
      bind(lateHandleB, 3, 202);
      expect(commit('rb-b', 1, true).status).toBe('applied');
      expect(sent()).toEqual([
        { _jsFnId: 1, _execId: 101 },
        { _jsFnId: 2, _execId: 202 },
        { _jsFnId: 3, _execId: 202 },
      ]);
    } finally {
      native.fire('__DestroyTransfer', { transferId: 'rb-a' });
      native.fire('__DestroyTransfer', { transferId: 'rb-b' });
      resetFunctionCallReturnListener();
      globalThis.lynxWorkletImpl = previousImpl;
      SystemInfo.lynxSdkVersion = previousSdkVersion;
    }
  });

  it('keeps its elements on an update and re-renders them on a reload', () => {
    const element = () => elementTree.root.children.find(child => child.props['transfer-id'] === 'u');
    const text = () => element().children[0].children[0].children[0].props.text;
    native.fire('__CreateTransfer', { transferId: 'u', componentName: 'Bubble', initialProps: { text: 'a' } });
    const frames = link.of('__TransferFirstFrame').length;
    const view = element().children[0];
    expect(commit('u', 1, true).status).toBe('applied');

    // The background renders updates; the main thread only forwards them.
    native.fire('__UpdateTransfer', { transferId: 'u', props: { text: 'b' } });
    expect(link.of('__UpdateTransfer')).toEqual([{ transferId: 'u', props: { text: 'b' } }]);
    expect(link.of('__TransferFirstFrame')).toHaveLength(frames);
    expect(text()).toBe('a');
    expect(commit('u', 2)).toEqual({ transferId: 'u', version: 0, seq: 2, status: 'applied' });

    // A reload renders the latest props into the same elements and re-syncs the first frame.
    const reloads = link.of('__ReloadTransfer').length;
    native.fire('__ReloadTransfer', { transferId: 'u', props: { text: 'c' } });
    expect(link.of('__ReloadTransfer').at(-1)).toEqual({ transferId: 'u', props: { text: 'c' } });
    expect(link.of('__TransferFirstFrame')).toHaveLength(frames + 1);
    expect(element().children[0]).toBe(view);
    expect(text()).toBe('c');
    expect(commit('u', 1, true, 1).status).toBe('applied');
    native.fire('__DestroyTransfer', { transferId: 'u' });

    // Updates and reloads for unknown or destroyed instances are ignored.
    native.fire('__UpdateTransfer', { transferId: 'u', props: { text: 'd' } });
    native.fire('__UpdateTransfer', { transferId: 'missing', props: {} });
    native.fire('__ReloadTransfer', { transferId: 'u', props: { text: 'e' } });
    native.fire('__ReloadTransfer', { transferId: 'missing', props: {} });
    expect(link.of('__UpdateTransfer')).toHaveLength(1);
    expect(link.of('__ReloadTransfer')).toHaveLength(reloads + 1);
  });

  it('scopes pending main-thread:ref mounts per transfer instance version across reload, commit, and dispose', () => {
    const events = [];
    let mountSeq = 0;
    const prevRunWorklet = globalThis.runWorklet;
    globalThis.runWorklet = vi.fn((worklet, args) => {
      if (args[0] === null) {
        events.push(`null:${worklet._wkltId}`);
        return undefined;
      }
      const id = ++mountSeq;
      events.push(`mount:${worklet._wkltId}#${id}`);
      return () => {
        events.push(`cleanup:${worklet._wkltId}#${id}`);
      };
    });

    const refA0 = { _wkltId: 'ref-a0' };
    const refA1 = { _wkltId: 'ref-a1' };
    const refB = { _wkltId: 'ref-b' };
    const refC = { _wkltId: 'ref-c' };
    const refHydrated = { _wkltId: 'ref-hydrated', _execId: 1 };

    function RefBubble(props) {
      return <view main-thread:ref={props.mtRef ?? null} />;
    }

    try {
      TransferRegistry.registerComponent('RefBubble', () => RefBubble);

      // Create A and B with pending first-frame refs (not yet committed).
      native.fire('__CreateTransfer', {
        transferId: 'ref-a',
        componentName: 'RefBubble',
        initialProps: { mtRef: refA0 },
      });
      native.fire('__CreateTransfer', {
        transferId: 'ref-b',
        componentName: 'RefBubble',
        initialProps: { mtRef: refB },
      });
      expect(events).toEqual([]);

      const viewA = elementTree.root.children.find(c => c.props['transfer-id'] === 'ref-a').children[0];

      // Reload A while its v0 ref is still pending: cancel v0 without spurious detach, preserve B's pending work.
      native.fire('__ReloadTransfer', { transferId: 'ref-a', props: { mtRef: refA1 } });
      expect(elementTree.root.children.find(c => c.props['transfer-id'] === 'ref-a').children[0]).toBe(viewA);
      expect(events).toEqual([]);

      // Committing B only flushes B's ref; A's v1 ref stays pending and v0 never runs.
      expect(commit('ref-b', 1, true, 0).status).toBe('applied');
      expect(events).toEqual(['mount:ref-b#1']);

      // Committing A v1 mounts only A's v1 ref.
      expect(commit('ref-a', 1, true, 1).status).toBe('applied');
      expect(events).toEqual(['mount:ref-b#1', 'mount:ref-a1#2']);

      // Reload A after mount with the same stable ref: cleans up v1 immediately and queues v2 until commit.
      native.fire('__ReloadTransfer', { transferId: 'ref-a', props: { mtRef: refA1 } });
      expect(elementTree.root.children.find(c => c.props['transfer-id'] === 'ref-a').children[0]).toBe(viewA);
      expect(events).toEqual(['mount:ref-b#1', 'mount:ref-a1#2', 'cleanup:ref-a1#2']);
      expect(commit('ref-a', 1, true, 2).status).toBe('applied');
      expect(events).toEqual(['mount:ref-b#1', 'mount:ref-a1#2', 'cleanup:ref-a1#2', 'mount:ref-a1#3']);

      // Reload A to null cleans up v2 and mounts nothing on v3 commit.
      native.fire('__ReloadTransfer', { transferId: 'ref-a', props: { mtRef: null } });
      expect(events).toEqual([
        'mount:ref-b#1',
        'mount:ref-a1#2',
        'cleanup:ref-a1#2',
        'mount:ref-a1#3',
        'cleanup:ref-a1#3',
      ]);
      expect(commit('ref-a', 1, true, 3).status).toBe('applied');
      expect(events).toEqual([
        'mount:ref-b#1',
        'mount:ref-a1#2',
        'cleanup:ref-a1#2',
        'mount:ref-a1#3',
        'cleanup:ref-a1#3',
      ]);

      // Disposing a transfer whose first-frame ref is still pending cancels it without calling ref(null).
      native.fire('__CreateTransfer', {
        transferId: 'ref-c',
        componentName: 'RefBubble',
        initialProps: { mtRef: refC },
      });
      native.fire('__DestroyTransfer', { transferId: 'ref-c' });
      expect(commit('ref-b', 2, false, 0).status).toBe('applied');
      expect(events).toEqual([
        'mount:ref-b#1',
        'mount:ref-a1#2',
        'cleanup:ref-a1#2',
        'mount:ref-a1#3',
        'cleanup:ref-a1#3',
      ]);

      // Hydration patch replacing a pending first-frame ref cancels the pending ref without spurious detach.
      native.fire('__CreateTransfer', {
        transferId: 'ref-d',
        componentName: 'RefBubble',
        initialProps: { mtRef: refC },
      });
      const frameD = JSON.parse(link.of('__TransferFirstFrame').at(-1).snapshot);
      const viewNodeId = frameD.children[0].id;
      link.fire('__TransferCommit', {
        transferId: 'ref-d',
        version: 0,
        seq: 1,
        kind: 'hydrate',
        patchList: {
          patchList: [{ id: 1, snapshotPatch: [3, viewNodeId, 0, refHydrated] }],
        },
        patchOptions: { reloadVersion: 0, isHydration: true },
      });
      expect(link.of('__TransferCommitResult').at(-1)).toEqual({
        transferId: 'ref-d',
        version: 0,
        seq: 1,
        status: 'applied',
      });
      expect(events).toEqual([
        'mount:ref-b#1',
        'mount:ref-a1#2',
        'cleanup:ref-a1#2',
        'mount:ref-a1#3',
        'cleanup:ref-a1#3',
        'mount:ref-hydrated#4',
      ]);

      // Disposing mounted transfers cleans up their active bindings.
      native.fire('__DestroyTransfer', { transferId: 'ref-d' });
      native.fire('__DestroyTransfer', { transferId: 'ref-b' });
      native.fire('__DestroyTransfer', { transferId: 'ref-a' });
      expect(events).toEqual([
        'mount:ref-b#1',
        'mount:ref-a1#2',
        'cleanup:ref-a1#2',
        'mount:ref-a1#3',
        'cleanup:ref-a1#3',
        'mount:ref-hydrated#4',
        'cleanup:ref-hydrated#4',
        'cleanup:ref-b#1',
      ]);

      // Reload failure during main-thread hydration rolls back new IDs and disposes the instance.
      const sizeBefore = snapshotInstanceManager.values.size;
      native.fire('__CreateTransfer', {
        transferId: 'ref-invalid',
        componentName: 'RefBubble',
        initialProps: { mtRef: refA0 },
      });
      expect(commit('ref-invalid', 1, true, 0).status).toBe('applied');
      expect(events.at(-1)).toBe('mount:ref-a0#5');
      native.fire('__ReloadTransfer', {
        transferId: 'ref-invalid',
        props: { mtRef: 123 },
      });
      expect(reportError).toHaveBeenCalledWith(
        new Error('MainThreadRef: main-thread:ref must be of type MainThreadRef or main-thread function.'),
      );
      expect(events.at(-1)).toBe('cleanup:ref-a0#5');
      expect(snapshotInstanceManager.values.size).toBe(sizeBefore);
      expect(link.of('__DestroyTransfer').at(-1)).toEqual({ transferId: 'ref-invalid' });

      // Partial hydrate failure after replacing a view with a list + invalid ref tears down both materialized and pending lists cleanly.
      TransferRegistry.registerComponent('PartialFail', () => props =>
        props.broken === 'after-list'
          ? (
            <>
              <list />
              <text main-thread:ref={123} />
            </>
          )
          : props.broken === 'before-list'
          ? (
            <>
              <text main-thread:ref={123} />
              <list>
                <list-item key='a' item-key='a' />
              </list>
            </>
          )
          : <view main-thread:ref={refA0} />);
      const listKeysBefore = Object.keys(gSignMap).length;
      const pendingListsBefore = Object.keys(__pendingListUpdates.values ?? {}).length;
      const errorsBefore = reportError.mock.calls.length;
      native.fire('__CreateTransfer', {
        transferId: 'ref-partial',
        componentName: 'PartialFail',
        initialProps: { broken: false },
      });
      expect(commit('ref-partial', 1, true, 0).status).toBe('applied');
      expect(events.at(-1)).toBe('mount:ref-a0#6');
      native.fire('__ReloadTransfer', {
        transferId: 'ref-partial',
        props: { broken: 'after-list' },
      });
      expect(reportError.mock.calls.length).toBe(errorsBefore + 1);
      expect(reportError.mock.calls.at(-1)[0]).toEqual(
        new Error('MainThreadRef: main-thread:ref must be of type MainThreadRef or main-thread function.'),
      );
      expect(events.at(-1)).toBe('cleanup:ref-a0#6');
      expect(Object.keys(gSignMap).length).toBe(listKeysBefore);
      expect(Object.keys(__pendingListUpdates.values ?? {}).length).toBe(pendingListsBefore);
      expect(snapshotInstanceManager.values.size).toBe(sizeBefore);
      expect(elementTree.root.children.find(c => c.props['transfer-id'] === 'ref-partial')).toBeUndefined();
      expect(link.of('__DestroyTransfer').at(-1)).toEqual({ transferId: 'ref-partial' });

      // Invalid ref before an unmaterialized non-empty list also clears its pending list update entry.
      native.fire('__CreateTransfer', {
        transferId: 'ref-partial-pending',
        componentName: 'PartialFail',
        initialProps: { broken: false },
      });
      expect(commit('ref-partial-pending', 1, true, 0).status).toBe('applied');
      expect(events.at(-1)).toBe('mount:ref-a0#7');
      native.fire('__ReloadTransfer', {
        transferId: 'ref-partial-pending',
        props: { broken: 'before-list' },
      });
      expect(reportError.mock.calls.length).toBe(errorsBefore + 2);
      expect(events.at(-1)).toBe('cleanup:ref-a0#7');
      expect(Object.keys(gSignMap).length).toBe(listKeysBefore);
      expect(Object.keys(__pendingListUpdates.values ?? {}).length).toBe(pendingListsBefore);
      expect(snapshotInstanceManager.values.size).toBe(sizeBefore);
      expect(link.of('__DestroyTransfer').at(-1)).toEqual({ transferId: 'ref-partial-pending' });
    } finally {
      globalThis.runWorklet = prevRunWorklet;
    }
  });
});
