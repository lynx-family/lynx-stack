// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Element } from '../../src/worklet-runtime/api/element';
import { disposeWorkletRoot, WorkletRootScope } from '../../src/worklet-runtime/bindings/rootScope';
import {
  hasTransformableCapture,
  scopeWorkletCtx,
  unscopedNestedWorkletContexts,
} from '../../src/worklet-runtime/rootContext';
import { getFromWorkletRefMap } from '../../src/worklet-runtime/workletRef';
import { initWorklet } from '../../src/worklet-runtime/workletRuntime';

beforeEach(() => initWorklet());
afterEach(() => {
  lynxWorkletImpl._jsFunctionLifecycleManager?.dispose();
  delete globalThis.lynxWorkletImpl;
});

it('copies hydration metadata per root without evaluating getters or cloning opaque captures', () => {
  const getter = vi.fn(() => 'value');
  const handle = { _wvid: -1, _initValue: 0 };
  const custom = Object.create({ method() {} });
  const opaque = new Proxy({}, {
    get(_target, key) {
      throw new Error('opaque access ' + String(key));
    },
  });
  lynxWorkletImpl._refImpl.registerMainThreadObjectType('opaque', () => opaque);
  lynxWorkletImpl._refImpl.updateWorkletRefInitValueChanges([[1, {}, 'opaque']]);
  const target = getFromWorkletRefMap({ _wvid: 1 });
  const element = new Element({});
  const elementTarget = { elementRefptr: {} };
  const shared = {
    _wkltId: 'shared',
    _jsFn: { callback: { _isFirstScreen: true } },
    _c: {
      handle,
      custom,
      target,
      element,
      elementTarget,
      callback: getter,
      nested: { _wkltId: 'nested' },
      array: [1, null],
      nil: Object.create(null),
      get _wvid() {
        throw new Error('must not inspect a capture accessor');
      },
      get value() {
        return getter();
      },
    },
  };
  shared.self = shared;
  const a = new WorkletRootScope();
  const b = new WorkletRootScope();
  const first = scopeWorkletCtx(shared, a);
  const second = scopeWorkletCtx(shared, b);
  expect(first === second).toBe(false);
  expect(first._jsFn.callback).not.toBe(shared._jsFn.callback);
  expect(first.self === first).toBe(true);
  expect(first._c.array).toEqual([1, null]);
  expect(Object.getPrototypeOf(first._c.nil)).toBeNull();
  expect(Object.getOwnPropertyDescriptor(first._c, '_wvid').get).toBe(
    Object.getOwnPropertyDescriptor(shared._c, '_wvid').get,
  );
  expect(getter).not.toHaveBeenCalled();
  expect(first._c.value).toBe('value');
  expect(getter).toHaveBeenCalledTimes(1);
  for (const key of ['handle', 'custom', 'target', 'element', 'elementTarget', 'callback']) {
    expect(first._c[key] === shared._c[key]).toBe(true);
  }
  expect(scopeWorkletCtx(shared, a) === first).toBe(true);
  expect(scopeWorkletCtx(first, a) === first).toBe(true);
  expect(a.scopedCaptures.has(first._c.array)).toBe(true);
  expect(a.scopedCaptures.has(first._c.nested)).toBe(true);
  expect(scopeWorkletCtx(first._c.nested, a)).toBe(first._c.nested);
  expect(a.contexts.has(first._c.nested)).toBe(false);
  expect(a.captureCopies.get(shared._c.array)).toBe(first._c.array);
  expect(a.captureCopies.has(first._c.array)).toBe(false);
  expect(a.captureCopies.has(custom)).toBe(false);
  disposeWorkletRoot(a);
  expect(a.contexts.has(shared)).toBe(false);
  expect(a.scopedContexts.has(first)).toBe(false);
  expect(a.scopedCaptures.has(first._c.array)).toBe(false);
  expect(a.captureCopies.has(shared._c.array)).toBe(false);
  expect(scopeWorkletCtx(shared, b) === second).toBe(true);
  disposeWorkletRoot(b);
});

it('preserves the worklet capture depth limit', () => {
  const worklet = { _wkltId: 'deep' };
  let child = worklet;
  for (let index = 0; index < 1001; index++) child = child.next = {};
  const root = new WorkletRootScope();
  expect(() => scopeWorkletCtx(worklet, root)).toThrow('Depth of value exceeds limit of 1000');
  expect(root.captureCopies.has(worklet)).toBe(false);
  expect(() => scopeWorkletCtx(worklet, root)).toThrow('Depth of value exceeds limit of 1000');
});

it('detects runtime captures without evaluating getters or inspecting opaque targets', () => {
  const getter = vi.fn(() => ({ _wkltId: 'nested' }));
  const data = { state: [null, 1, undefined, { label: 'state', method() {} }] };
  data.self = data;
  expect(hasTransformableCapture(data, 0)).toBe(false);
  expect(hasTransformableCapture(new Element({}), 0)).toBe(false);
  const target = new Proxy({}, {
    get() {
      throw new Error('opaque');
    },
  });
  lynxWorkletImpl._refImpl.registerMainThreadObjectType('@test/private-receiver', () => target);
  lynxWorkletImpl._refImpl.updateWorkletRefInitValueChanges([[1, null, '@test/private-receiver']]);
  expect(hasTransformableCapture(getFromWorkletRefMap({ _wvid: 1 }), 0)).toBe(false);
  for (const key of ['_wkltId', '_wvid', 'elementRefptr', '_isFirstScreen', '_jsFnId']) {
    expect(hasTransformableCapture({ nested: [{ [key]: 1 }] }, 0)).toBe(true);
  }
  expect(hasTransformableCapture(Object.create({ inherited: { _wkltId: 'nested' } }), 0)).toBe(true);
  expect(hasTransformableCapture(Object.defineProperty({}, 'captured', { get: getter, enumerable: true }), 0)).toBe(
    true,
  );
  expect(getter).not.toHaveBeenCalled();
  const unscoped = () => {};
  unscopedNestedWorkletContexts.set(unscoped, { _wkltId: 'nested' });
  expect(hasTransformableCapture({ method: unscoped }, 0)).toBe(true);
  unscopedNestedWorkletContexts.delete(unscoped);
  expect(() => hasTransformableCapture({}, 999)).toThrow('Depth of value exceeds limit of 1000');
});
