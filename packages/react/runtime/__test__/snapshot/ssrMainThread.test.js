// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { globalEnvManager } from './utils/envManager.js';
import { elementTree } from './utils/nativeMethod.js';
import { createBackgroundFunctionHandle } from '../../src/core/background-function/handle.js';
import { runOnBackground } from '../../src/core/background-function/run-on-background.js';
import { __root } from '../../src/root.js';
import { isMainThreadBinding } from '../../src/shared/ssrMainThread.js';
import {
  isPendingBtsElementHydration,
  setPendingBtsElementHydration,
} from '../../src/snapshot/lifecycle/patch/hydrateExistingElements.js';
import { setMainThreadHydrating } from '../../src/snapshot/lifecycle/patch/isMainThreadHydrating.js';
import { SnapshotOperation } from '../../src/snapshot/lifecycle/patch/snapshotPatch.js';
import { bindServerMainThread, clearServerMainThread } from '../../src/snapshot/lifecycle/patch/ssrMainThread.js';
import { createSnapshot } from '../../src/snapshot/snapshot/definition.js';
import { updateSpread } from '../../src/snapshot/snapshot/spread.js';
import { pendingBindings, takeBinding } from '../../src/snapshot/snapshot/ssrBindings.js';
import { applyRefQueue, workletUnRef } from '../../src/snapshot/snapshot/workletRef.js';
import { onPostWorkletCtx, resetSnapshotBackgroundFunctionRuntime } from '../../src/snapshot/worklet/ctx.js';
import { clearConfigCacheForTesting } from '../../src/snapshot/worklet/functionality.js';
import { initWorklet } from '../../src/worklet-runtime/workletRuntime.js';

function mark(el, props) {
  el.props['data-lynx-mts'] = '1:' + encodeURIComponent(JSON.stringify(props));
}

beforeEach(() => {
  globalEnvManager.resetEnv();
  globalEnvManager.switchToMainThread();
  elementTree.clear();
  vi.stubGlobal('SystemInfo', { ...SystemInfo, lynxSdkVersion: '4.0' });
  clearConfigCacheForTesting();
  for (const name of ['lynxWorkletImpl', 'registerWorklet', 'registerWorkletInternal', 'runWorklet']) {
    vi.stubGlobal(name, globalThis[name]);
  }
  initWorklet();
});

afterEach(() => {
  setMainThreadHydrating(false);
  clearServerMainThread();
  resetSnapshotBackgroundFunctionRuntime();
  clearConfigCacheForTesting();
  setPendingBtsElementHydration(false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  elementTree.clear();
});

describe('server main-thread bindings', () => {
  it('runs before the first BTS patch and hands off state and callback cleanup exactly once', async () => {
    const page = __CreatePage('0', 0);
    const el = __CreateView(0);
    __AppendElement(page, el);
    vi.stubGlobal('__GetPageElement', () => page);
    vi.stubGlobal('__LYNX_SSR_HYDRATE__', true);
    vi.stubGlobal('__QuerySelectorAll', () => [el]);
    vi.stubGlobal('__GetTemplateParts', () => ({}));
    vi.stubGlobal('__NextElement', () => undefined);
    const type = createSnapshot(
      '__test_ssr_mts',
      null,
      [(si, i, old) => updateSpread(si, i, old, 0)],
      [],
      undefined,
      undefined,
      null,
    );
    el.props['data-lynx-snapshot'] = type;
    const cleanup = vi.fn();
    const mount = vi.fn(() => cleanup);
    const notify = vi.fn(value => value * 2);
    registerWorklet('main-thread', 'mount', mount);
    registerWorklet('main-thread', 'tap', function() {
      return runOnBackground(this._jsFn.notify)(++this._c.count.current);
    });
    mark(el, {
      'main-thread:ref': { _wkltId: 'mount' },
      'main-thread:bindtap': {
        _wkltId: 'tap',
        _jsFn: { notify: { _isFirstScreen: true } },
        _c: { count: { _wvid: -1, _type: 'main-thread', _initValue: 6 } },
      },
    });
    __root.__jsx = null;
    renderPage({});
    const tap = () => runWorklet(el.props.event['bindEvent:tap'].value, []);
    expect(isPendingBtsElementHydration()).toBe(true);
    expect(__root.childNodes).toHaveLength(0);
    expect(mount).toHaveBeenCalledOnce();
    const earlyResult = tap();
    expect(notify).not.toHaveBeenCalled();
    globalEnvManager.switchToBackground();
    const handler = onPostWorkletCtx({
      _wkltId: 'tap',
      _jsFn: { notify: createBackgroundFunctionHandle(notify) },
      _c: { count: { _wvid: 1 } },
    });
    globalEnvManager.switchToMainThread();
    lynxWorkletImpl._refImpl.updateWorkletRefInitValueChanges([[1, 6]]);
    const patch = [
      SnapshotOperation.CreateElement,
      type,
      10,
      SnapshotOperation.SetAttributes,
      10,
      [{
        'main-thread:ref': { _wkltId: 'mount' },
        'main-thread:bindtap': handler,
      }],
      SnapshotOperation.InsertBefore,
      __root.__id,
      10,
      undefined,
      0,
    ];
    globalThis.rLynxChange({
      data: JSON.stringify({ patchList: [{ snapshotPatch: patch, id: 1 }] }),
      patchOptions: { isHydration: true, reloadVersion: 0 },
    });
    expect(pendingBindings.size).toBe(0);
    expect(__root.childNodes[0].__element_root).toBe(el);
    expect(mount).toHaveBeenCalledOnce();
    expect(cleanup).not.toHaveBeenCalled();
    expect(await earlyResult).toBe(14);
    expect(await tap()).toBe(16);
    expect(notify.mock.calls).toEqual([[7], [8]]);
    workletUnRef([...__root.childNodes[0].__worklet_ref_set][0]);
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it('replaces changed ref callbacks and adopts composed gesture detectors by element', () => {
    const page = __CreatePage('0', 0);
    const el = __CreateView(0);
    __AppendElement(page, el);
    vi.stubGlobal('__QuerySelectorAll', () => [el]);
    vi.stubGlobal('__SetGestureDetector', vi.fn());
    vi.stubGlobal('__RemoveGestureDetector', vi.fn());
    const cleanup = vi.fn();
    const replacement = vi.fn();
    registerWorklet('main-thread', 'old', () => cleanup);
    registerWorklet('main-thread', 'new', replacement);
    registerWorklet('main-thread', 'tap', () => {});
    const gesture = id => ({
      type: -1,
      __isSerialized: true,
      gestures: [{
        type: 3,
        id,
        callbacks: { onEnd: { _wkltId: 'tap' } },
        waitFor: [{ id: 10 }],
        simultaneousWith: [],
        continueWith: [],
        __isSerialized: true,
      }],
    });
    mark(el, { 'main-thread:ref': { _wkltId: 'old' }, 'main-thread:gesture': gesture(5) });
    bindServerMainThread(page);
    expect(__SetGestureDetector.mock.calls[0][1]).toBe(5);
    const owner = {
      __elements: [el],
      __values: [{ 'main-thread:ref': { _wkltId: 'new' }, 'main-thread:gesture': gesture(6) }],
    };
    setMainThreadHydrating(true);
    updateSpread(owner, 0, undefined, 0);
    clearServerMainThread();
    setMainThreadHydrating(false);
    applyRefQueue();
    expect(cleanup).toHaveBeenCalledOnce();
    expect(replacement).toHaveBeenCalledOnce();
    expect(__RemoveGestureDetector.mock.calls).toEqual([[el, 5]]);
    expect(__SetGestureDetector.mock.calls[1][1]).toBe(6);
  });

  it('isolates repeated instances, ignores invalid bindings and unmounts unmatched refs', () => {
    const page = __CreatePage('0', 0);
    const elements = Array.from({ length: 6 }, () => __CreateView(0));
    const [first, second, stale, malformed, invalid, unknown] = elements;
    for (const el of elements) __AppendElement(page, el);
    vi.stubGlobal('__QuerySelectorAll', undefined);
    vi.stubGlobal('__NextElement', (el) => elements[elements.indexOf(el) + 1]);
    const cleanup = vi.fn();
    const mount = vi.fn(() => cleanup);
    registerWorklet('main-thread', 'mount', mount);
    mark(first, { 'main-thread:ref': { _wkltId: 'mount' } });
    mark(second, { 'main-thread:ref': { _wvid: -2, _type: 'main-thread', _initValue: null } });
    stale.props['data-lynx-mts'] = '0:old';
    malformed.props['data-lynx-mts'] = '1:%';
    mark(invalid, { id: 'fake' });
    mark(unknown, { 'main-thread:bindtap': { _wkltId: 'missing' } });
    bindServerMainThread(page);
    expect(pendingBindings.size).toBe(2);
    expect(takeBinding(stale, 'main-thread:ref')).toBeUndefined();
    expect(mount).toHaveBeenCalledOnce();
    expect(lynxWorkletImpl._refImpl._firstScreenWorkletRefMap[-2].current).toBeTruthy();
    expect(invalid.props.id).toBeUndefined();
    expect(unknown.props.event).toBeUndefined();
    clearServerMainThread();
    expect(cleanup).toHaveBeenCalledOnce();
    expect(lynxWorkletImpl._refImpl._firstScreenWorkletRefMap[-2].current).toBeNull();
  });

  it('skips uncompiled handlers and incomplete detector metadata', () => {
    expect(isMainThreadBinding('bindtap', { _wkltId: 'tap' })).toBe(false);
    expect(isMainThreadBinding('main-thread:bindtap', null)).toBe(false);
    expect(isMainThreadBinding('main-thread:bindtap', {})).toBe(false);
    expect(isMainThreadBinding('main-thread:ref', { _wvid: 1 })).toBe(false);
    expect(isMainThreadBinding('main-thread:gesture', {})).toBe(false);
    const composed = { type: -1, __isSerialized: true };
    expect(isMainThreadBinding('main-thread:gesture', { ...composed, gestures: [null] })).toBe(false);
    expect(isMainThreadBinding('main-thread:gesture', composed)).toBe(false);
    const base = { type: 3, id: 1, __isSerialized: true };
    expect(isMainThreadBinding('main-thread:gesture', base)).toBe(false);
    expect(isMainThreadBinding('main-thread:gesture', { ...base, callbacks: { tap: null } })).toBe(false);
    expect(isMainThreadBinding('main-thread:gesture', { ...base, callbacks: {} })).toBe(false);
    vi.stubGlobal('lynxWorkletImpl', undefined);
    bindServerMainThread(__CreatePage('0', 0));
    expect(pendingBindings.size).toBe(0);
  });
});
