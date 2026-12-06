// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runOnBackground } from '../../src/core/background-function/run-on-background';
import { resetFunctionCallReturnListener } from '../../src/core/thread-function-call/return-value';
import { shouldDelayRunOnBackground } from '../../src/worklet-runtime/bindings/bindings';
import { WorkletEvents } from '../../src/worklet-runtime/bindings/events';
import {
  onHydrationFinished,
  onRootHydrationFinished,
  retainWorkletCtx,
} from '../../src/worklet-runtime/bindings/observers';
import {
  disposeWorkletRoot,
  getExecutingWorkletRoot,
  getWorkletRoot,
  retainWorkletRoot,
  withWorkletRoot,
  WorkletRootScope,
} from '../../src/worklet-runtime/bindings/rootScope';
import { hydrateJsFnHandles } from '../../src/worklet-runtime/run-on-background';
import { scopeWorkletCtx } from '../../src/worklet-runtime/rootContext';
import { getFromWorkletRefMap } from '../../src/worklet-runtime/workletRef';
import { initWorklet } from '../../src/worklet-runtime/workletRuntime';
import { globalEnvManager } from '../snapshot/utils/envManager';

beforeEach(() => {
  globalEnvManager.switchToMainThread();
  globalThis.SystemInfo.lynxSdkVersion = '2.16';
  initWorklet();
});
afterEach(() => {
  resetFunctionCallReturnListener();
  lynxWorkletImpl._jsFunctionLifecycleManager.dispose();
  delete globalThis.lynxWorkletImpl;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function firstScreen(root, id) {
  const context = {
    _wkltId: 'first-screen',
    _jsFn: { callback: { _isFirstScreen: true } },
    ref: { _wvid: id, _initValue: id },
  };
  registerWorklet('main-thread', 'first-screen', function() {
    return this;
  });
  withWorkletRoot(root, () => retainWorkletCtx(context));
  const bound = runWorklet(context, []);
  const task = vi.fn();
  lynxWorkletImpl._runOnBackgroundDelayImpl.delayRunOnBackground(bound._jsFn.callback, task);
  return { context, bound, task };
}

function hydrate(root, screen, id) {
  withWorkletRoot(root, () => {
    lynxWorkletImpl._hydrateCtx({
      _wkltId: 'first-screen',
      _execId: id,
      _rootScoped: true,
      _jsFn: { callback: { _jsFnId: id } },
      ref: { _wvid: id },
    }, screen.context);
  });
  onRootHydrationFinished(root);
}

it('unscoped partial hydration does not release bound callbacks from pending roots', () => {
  const root = new WorkletRootScope();
  const screen = firstScreen(root, -1);
  const page = firstScreen(undefined, -2);
  withWorkletRoot(root, () =>
    hydrateJsFnHandles(
      { callback: { _jsFnId: 1 } },
      screen.bound._jsFn,
      1,
    ));
  hydrateJsFnHandles({ callback: { _jsFnId: 2 } }, page.bound._jsFn, 2);
  onRootHydrationFinished();
  expect(page.task).toHaveBeenCalledExactlyOnceWith(2, 2);
  expect(screen.task).not.toHaveBeenCalled();
  onRootHydrationFinished(root);
  expect(screen.task).toHaveBeenCalledExactlyOnceWith(1, 1);
});

it('caches a shared module worklet and its nested function separately for each root', () => {
  const a = new WorkletRootScope();
  const b = new WorkletRootScope();
  registerWorklet('main-thread', 'shared-parent', function() {
    return this.child;
  });
  registerWorklet('main-thread', 'shared-child', getExecutingWorkletRoot);
  const context = { _wkltId: 'shared-parent', child: { _wkltId: 'shared-child' } };
  const first = withWorkletRoot(a, () => runWorklet(context, []));
  const second = withWorkletRoot(b, () => runWorklet(context, []));
  expect(first()).toBe(a);
  expect(second()).toBe(b);
  expect(typeof context.child).toBe('object');
  disposeWorkletRoot(a);
  expect(first()).toBeUndefined();
  expect(second()).toBe(b);
  expect(withWorkletRoot(b, () => runWorklet(context, []))).toBe(second);
  disposeWorkletRoot(b);
});

it('scopes nested worklets after the shared descriptor was already executed without a root', () => {
  const calls = vi.fn(getExecutingWorkletRoot);
  registerWorklet('main-thread', 'shared-grandparent', function() {
    return this._c.child;
  });
  registerWorklet('main-thread', 'shared-parent', function() {
    return this._c.children[0]();
  });
  registerWorklet('main-thread', 'shared-leaf', calls);
  const context = {
    _wkltId: 'shared-grandparent',
    _c: { child: { _wkltId: 'shared-parent', _c: { children: [{ _wkltId: 'shared-leaf' }] } } },
  };
  const unscoped = runWorklet(context, []);
  unscoped();
  expect(calls).toHaveBeenCalledTimes(1);
  const a = new WorkletRootScope();
  const b = new WorkletRootScope();
  const first = withWorkletRoot(a, () => runWorklet(context, []));
  const second = withWorkletRoot(b, () => runWorklet(context, []));
  expect(first()).toBe(a);
  expect(second()).toBe(b);
  disposeWorkletRoot(a);
  first();
  expect(calls).toHaveBeenCalledTimes(3);
  expect(second()).toBe(b);
  expect(withWorkletRoot(b, () => runWorklet(context, []))).toBe(second);
  expect(runWorklet(context, [])).toBe(unscoped);
  expect(unscoped()).toBeUndefined();
  expect(calls).toHaveBeenCalledTimes(5);
  disposeWorkletRoot(b);
  second();
  expect(calls).toHaveBeenCalledTimes(5);
});

it.each([
  'direct',
  'nested',
])('isolates a worklet stored on a shared class capture (%s)', (kind) => {
  registerWorklet('main-thread', 'class-capture-parent', function() {
    return this._c.instance;
  });
  registerWorklet('main-thread', 'class-capture-child', getExecutingWorkletRoot);
  const child = { _wkltId: 'class-capture-child' };
  class Capture {
    marker = 'capture';
    child = kind === 'nested' ? { array: [child] } : child;
    getMarker() {
      return this.marker;
    }
  }
  const instance = new Capture();
  const sourceChild = instance.child;
  const context = { _wkltId: 'class-capture-parent', _c: { instance } };
  const a = new WorkletRootScope();
  const b = new WorkletRootScope();
  const first = withWorkletRoot(a, () => runWorklet(context, []));
  const second = withWorkletRoot(b, () => runWorklet(context, []));
  const method = capture => kind === 'nested' ? capture.child.array[0] : capture.child;
  expect(method(first)()).toBe(a);
  expect(method(second)()).toBe(b);
  expect(instance.child).toBe(sourceChild);
  expect(method(instance)).toBe(child);
  expect(Object.getPrototypeOf(first)).toBe(Capture.prototype);
  expect(Object.getPrototypeOf(second)).toBe(Capture.prototype);
  expect(first.getMarker()).toBe('capture');
  disposeWorkletRoot(a);
  expect(method(first)()).toBeUndefined();
  expect(method(second)()).toBe(b);
  expect(withWorkletRoot(b, () => runWorklet(context, []))).toBe(second);
  disposeWorkletRoot(b);
});

it('isolates background handles stored on a shared class capture', () => {
  registerWorklet('main-thread', 'class-handles', function() {
    return this._c.instance;
  });
  const handle = { _jsFnId: 7 };
  class Capture {
    handle = handle;
    alias = handle;
    pending = { _isFirstScreen: true };
  }
  const instance = new Capture();
  const context = { _wkltId: 'class-handles', _execId: 3, _c: { instance } };
  const a = new WorkletRootScope();
  const b = new WorkletRootScope();
  const first = withWorkletRoot(a, () => runWorklet(context, []));
  const second = withWorkletRoot(b, () => runWorklet(context, []));
  expect(first.handle).toBe(first.alias);
  expect(second.handle).toBe(second.alias);
  expect(first.handle).not.toBe(second.handle);
  expect(first.handle._execId).toBe(3);
  expect(instance.handle).toEqual({ _jsFnId: 7 });
  expect(getWorkletRoot(instance.handle)).toBeUndefined();
  expect(getWorkletRoot(instance.pending)).toBeUndefined();
  expect(getWorkletRoot(first.handle)).toBe(a);
  expect(getWorkletRoot(second.handle)).toBe(b);
  const firstTask = vi.fn();
  const secondTask = vi.fn();
  lynxWorkletImpl._runOnBackgroundDelayImpl.delayRunOnBackground(first.pending, firstTask);
  lynxWorkletImpl._runOnBackgroundDelayImpl.delayRunOnBackground(second.pending, secondTask);
  disposeWorkletRoot(a);
  expect(first.pending._delayIndices).toBeUndefined();
  expect(second.pending._delayIndices).toHaveLength(1);
  disposeWorkletRoot(b);
});

it('preserves class captures without transformed fields', () => {
  class Capture {
    #value = 42;
    value() {
      return this.#value;
    }
  }
  registerWorklet('main-thread', 'opaque-class-parent', function() {
    return this._c.instance;
  });
  const instance = new Capture();
  const root = new WorkletRootScope();
  const context = { _wkltId: 'opaque-class-parent', _c: { instance } };
  const captured = withWorkletRoot(root, () => runWorklet(context, []));
  expect(captured).toBe(instance);
  expect(captured.value()).toBe(42);
  disposeWorkletRoot(root);
});

it.each(['object', 'array', 'cycle'])('preserves private receivers with ordinary %s fields', (kind) => {
  class Capture {
    #value = 42;
    state = kind === 'array' ? [{ n: 0 }] : { n: 0, nested: { label: 'state' } };
    value() {
      return this.#value;
    }
    increment() {
      const state = kind === 'array' ? this.state[0] : this.state;
      return ++state.n;
    }
  }
  const instance = new Capture();
  if (kind === 'cycle') instance.state.self = instance.state;
  registerWorklet('main-thread', 'private-receiver', function() {
    return [this._c.instance.value(), this._c.instance];
  });
  const context = { _wkltId: 'private-receiver', _c: { instance } };
  const a = new WorkletRootScope();
  const b = new WorkletRootScope();
  for (const root of [a, b]) {
    const [value, receiver] = withWorkletRoot(root, () => runWorklet(context, []));
    expect(value).toBe(42);
    expect(receiver).toBe(instance);
    expect(receiver.state).toBe(instance.state);
    expect(root.captureCopies.has(instance)).toBe(false);
  }
  expect(instance.increment()).toBe(1);
  disposeWorkletRoot(a);
  expect(withWorkletRoot(b, () => runWorklet(context, []))).toEqual([42, instance]);
  disposeWorkletRoot(b);
});

it('keeps typed private-slot instances opaque even when their data resembles worklets', () => {
  class Capture {
    #value = 42;
    state = { _wkltId: 'user-data' };
    value() {
      return this.#value;
    }
  }
  const instance = new Capture();
  lynxWorkletImpl._refImpl.registerMainThreadObjectType('@test/private-capture', () => instance);
  lynxWorkletImpl._refImpl.updateWorkletRefInitValueChanges([[1, null, '@test/private-capture']]);
  registerWorklet('main-thread', 'typed-private-receiver', function() {
    return this._c.target;
  });
  const context = { _wkltId: 'typed-private-receiver', _c: { target: { _wvid: 1, _type: '@test/private-capture' } } };
  const a = new WorkletRootScope();
  const b = new WorkletRootScope();
  const first = withWorkletRoot(a, () => runWorklet(context, []));
  const second = withWorkletRoot(b, () => runWorklet(context, []));
  expect(first).toBe(instance);
  expect(second).toBe(instance);
  expect(first.value()).toBe(42);
  disposeWorkletRoot(a);
  expect(second.value()).toBe(42);
  expect(second.state).toEqual({ _wkltId: 'user-data' });
  disposeWorkletRoot(b);
});

it('preserves native element identity in root-scoped ref arguments', () => {
  registerWorklet('main-thread', 'native-ref-argument', element => element);
  const native = { type: 'view', children: [] };
  const descriptor = { elementRefptr: native };
  const root = new WorkletRootScope();
  const element = withWorkletRoot(root, () => runWorklet({ _wkltId: 'native-ref-argument' }, [descriptor]));
  expect(element.element).toBe(native);
  expect(descriptor.elementRefptr).toBe(native);
  expect(root.captureCopies.has(descriptor)).toBe(false);
  expect(root.captureCopies.has(native)).toBe(false);
  disposeWorkletRoot(root);
});

it.each([
  { kind: 'object', aliasFirst: false, closure: false },
  { kind: 'object', aliasFirst: true, closure: false },
  { kind: 'array', aliasFirst: false, closure: false },
  { kind: 'array', aliasFirst: true, closure: false },
  { kind: 'object', aliasFirst: false, closure: true },
  { kind: 'object', aliasFirst: true, closure: true },
  { kind: 'array', aliasFirst: false, closure: true },
  { kind: 'array', aliasFirst: true, closure: true },
  { kind: 'object', aliasFirst: false, closure: false, readonly: true },
  { kind: 'object', aliasFirst: true, closure: true, readonly: true },
])('isolates class $kind aliases (alias first: $aliasFirst, closure: $closure, readonly: $readonly)', ({
  kind,
  aliasFirst,
  closure,
  readonly,
}) => {
  const state = kind === 'array' ? [{ n: 0 }] : { n: 0 };
  const getter = vi.fn(function() {
    return closure ? state : this.state;
  });
  const setter = vi.fn();
  class Capture {
    constructor() {
      const defineState = () =>
        Object.defineProperty(this, 'state', { value: state, enumerable: true, writable: !readonly });
      if (!aliasFirst) defineState();
      Object.defineProperty(this, 'alias', { get: getter, set: setter, enumerable: true });
      if (aliasFirst) defineState();
    }
  }
  const instance = new Capture();
  registerWorklet('main-thread', 'class-alias', function() {
    const captured = this._c.instance;
    (kind === 'array' ? captured.state[0] : captured.state).n++;
    return [kind === 'array' ? captured.alias[0].n : captured.alias.n, captured.state === captured.alias];
  });
  const context = { _wkltId: 'class-alias', _c: { instance } };
  const a = new WorkletRootScope();
  const b = new WorkletRootScope();
  const first = scopeWorkletCtx(context, a);
  const second = scopeWorkletCtx(context, b);
  expect(getter).not.toHaveBeenCalled();
  expect(withWorkletRoot(a, () => runWorklet(first, []))).toEqual([1, true]);
  expect(withWorkletRoot(a, () => runWorklet(first, []))).toEqual([2, true]);
  expect(withWorkletRoot(b, () => runWorklet(second, []))).toEqual([1, true]);
  disposeWorkletRoot(a);
  expect(withWorkletRoot(b, () => runWorklet(second, []))).toEqual([2, true]);
  expect(setter).not.toHaveBeenCalled();
  expect(Object.getOwnPropertyDescriptor(instance, 'alias').get).toBe(getter);
  expect(kind === 'array' ? state[0].n : state.n).toBe(0);
  disposeWorkletRoot(b);
});

it.each([false, true])('preserves aliases across plain and class captures (class first: %s)', (classFirst) => {
  const state = { n: 0 };
  class Capture {
    state = state;
    constructor() {
      Object.defineProperty(this, 'alias', { enumerable: true, get: () => state });
    }
  }
  const instance = new Capture();
  registerWorklet('main-thread', 'mixed-alias', function() {
    this._c.state.n++;
    return [this._c.instance.state.n, this._c.instance.alias.n, this._c.instance.state === this._c.state];
  });
  const context = {
    _wkltId: 'mixed-alias',
    _c: classFirst ? { instance, state } : { state, instance },
  };
  const a = new WorkletRootScope();
  const b = new WorkletRootScope();
  expect(withWorkletRoot(a, () => runWorklet(context, []))).toEqual([1, 1, true]);
  expect(withWorkletRoot(b, () => runWorklet(context, []))).toEqual([1, 1, true]);
  expect(state.n).toBe(0);
  disposeWorkletRoot(a);
  expect(withWorkletRoot(b, () => runWorklet(context, []))).toEqual([2, 2, true]);
  disposeWorkletRoot(b);
});

it.each([
  { kind: 'object', aliasFirst: false },
  { kind: 'object', aliasFirst: true },
  { kind: 'array', aliasFirst: false },
  { kind: 'array', aliasFirst: true },
])('preserves root-local getter aliases of $kind captures (alias first: $aliasFirst)', ({ kind, aliasFirst }) => {
  registerWorklet('main-thread', 'getter-alias', function() {
    const source = this._c.source;
    const state = kind === 'array' ? source.state[0] : source.state;
    const alias = kind === 'array' ? source.alias[0] : source.alias;
    state.n++;
    return [alias.n, source.alias === source.state];
  });
  const state = kind === 'array' ? [{ n: 0 }] : { n: 0 };
  const source = {};
  const getter = function() {
    return this.state;
  };
  const setter = vi.fn();
  if (!aliasFirst) source.state = state;
  Object.defineProperty(source, 'alias', { get: getter, set: setter, enumerable: true });
  if (aliasFirst) source.state = state;
  const context = { _wkltId: 'getter-alias', _c: { source } };
  const a = new WorkletRootScope();
  const b = new WorkletRootScope();
  expect(withWorkletRoot(a, () => runWorklet(context, []))).toEqual([1, true]);
  expect(withWorkletRoot(a, () => runWorklet(context, []))).toEqual([2, true]);
  expect(withWorkletRoot(b, () => runWorklet(context, []))).toEqual([1, true]);
  disposeWorkletRoot(a);
  expect(withWorkletRoot(b, () => runWorklet(context, []))).toEqual([2, true]);
  expect(kind === 'array' ? state[0].n : state.n).toBe(0);
  expect(Object.getOwnPropertyDescriptor(source, 'alias').get).toBe(getter);
  expect(setter).not.toHaveBeenCalled();
  disposeWorkletRoot(b);
});

it.each([false, true])('preserves aliases after accessor materialization (alias first: %s)', (aliasFirst) => {
  registerWorklet('main-thread', 'getter-alias-parent', function() {
    return this._c.source;
  });
  registerWorklet('main-thread', 'getter-alias-child', getExecutingWorkletRoot);
  const child = { _wkltId: 'getter-alias-child' };
  const state = {
    n: 0,
    get child() {
      return child;
    },
  };
  const source = {
    ...(!aliasFirst && { state }),
    get alias() {
      return this.state;
    },
    get wrapper() {
      return [this.state];
    },
    ...(aliasFirst && { state }),
  };
  const context = { _wkltId: 'getter-alias-parent', _c: { source } };
  const a = new WorkletRootScope();
  const b = new WorkletRootScope();
  const first = withWorkletRoot(a, () => runWorklet(context, []));
  const second = withWorkletRoot(b, () => runWorklet(context, []));
  for (const captured of [first, second]) {
    captured.state.n++;
    expect(captured.alias).toBe(captured.state);
    expect(captured.wrapper[0]).toBe(captured.state);
    expect(captured.alias.n).toBe(1);
  }
  expect(first.state).not.toBe(second.state);
  expect(first.alias.child()).toBe(a);
  expect(second.wrapper[0].child()).toBe(b);
  disposeWorkletRoot(a);
  expect(first.alias.child()).toBeUndefined();
  expect(second.wrapper[0].child()).toBe(b);
  expect(withWorkletRoot(b, () => runWorklet(context, []))).toBe(second);
  expect(state.n).toBe(0);
  expect(source.state.child).toBe(child);
  disposeWorkletRoot(b);
});

it.each([
  { kind: 'object', fresh: false },
  { kind: 'object', fresh: true },
  { kind: 'array', fresh: false },
  { kind: 'array', fresh: true },
])('isolates lazy getter-returned $kind worklets (fresh container: $fresh)', ({ kind, fresh }) => {
  registerWorklet('main-thread', 'getter-parent', function() {
    return this._c.source.captured;
  });
  registerWorklet('main-thread', 'getter-method', function() {
    return this._c.children[0]();
  });
  registerWorklet('main-thread', 'getter-leaf', getExecutingWorkletRoot);
  const leaf = { _wkltId: 'getter-leaf' };
  const shared = { _wkltId: 'getter-method', _c: { children: [leaf] } };
  const createCapture = () => kind === 'array' ? [shared] : { method: shared };
  const capture = createCapture();
  const getter = vi.fn(function() {
    expect(this.marker).toBe('receiver');
    return fresh ? createCapture() : capture;
  });
  const setter = vi.fn();
  const source = { marker: 'receiver' };
  Object.defineProperty(source, 'captured', { get: getter, set: setter, enumerable: true });
  const context = { _wkltId: 'getter-parent', _c: { source } };
  const a = new WorkletRootScope();
  const b = new WorkletRootScope();
  const scopedA = scopeWorkletCtx(context, a);
  const scopedB = scopeWorkletCtx(context, b);
  expect(getter).not.toHaveBeenCalled();
  const first = withWorkletRoot(a, () => runWorklet(scopedA, []));
  const second = withWorkletRoot(b, () => runWorklet(scopedB, []));
  const method = capture => kind === 'array' ? capture[0] : capture.method;
  expect(method(first)()).toBe(a);
  expect(method(second)()).toBe(b);
  expect(shared._c.children[0]).toBe(leaf);
  expect(getter).toHaveBeenCalledTimes(2);
  expect(setter).not.toHaveBeenCalled();
  expect(Object.getOwnPropertyDescriptor(source, 'captured').get).toBe(getter);
  disposeWorkletRoot(a);
  expect(method(first)()).toBeUndefined();
  expect(method(second)()).toBe(b);
  expect(withWorkletRoot(b, () => runWorklet(scopedB, []))).toBe(second);
  expect(getter).toHaveBeenCalledTimes(2);
  disposeWorkletRoot(b);
});

it('page hydration preserves pending independent roots, including roots created afterwards', () => {
  const a = new WorkletRootScope();
  const b = new WorkletRootScope();
  const page = firstScreen(undefined, -1);
  const screenA = firstScreen(a, -2);
  const screenB = firstScreen(b, -3);
  const refs = lynxWorkletImpl._refImpl;
  onHydrationFinished();
  expect(refs._firstScreenWorkletRefMap[-1]).toBeUndefined();
  expect(refs._firstScreenWorkletRefMap[-2]).toBe(screenA.bound.ref);
  expect(refs._firstScreenWorkletRefMap[-3]).toBe(screenB.bound.ref);
  expect(page.bound._jsFn.callback).not.toHaveProperty('_delayIndices');
  hydrate(b, screenB, 30);
  expect(screenB.task).toHaveBeenCalledExactlyOnceWith(30, 30);
  expect(refs._firstScreenWorkletRefMap[-3]).toBeUndefined();
  expect(refs._workletRefMap[30]).toBe(screenB.bound.ref);
  expect(screenA.task).not.toHaveBeenCalled();
  const c = new WorkletRootScope();
  const screenC = firstScreen(c, -4);
  hydrate(c, screenC, 40);
  hydrate(a, screenA, 20);
  expect(screenA.task).toHaveBeenCalledExactlyOnceWith(20, 20);
  expect(screenC.task).toHaveBeenCalledExactlyOnceWith(40, 40);
  expect(refs._firstScreenWorkletRefMap).toEqual({});
  expect(refs._firstScreenOwners.size).toBe(0);
  expect(lynxWorkletImpl._runOnBackgroundDelayImpl.delayedBackgroundFunctionArray).toEqual([]);
});

it('destroy drops only its unbound calls and refs, and rejects retained callbacks', () => {
  const a = new WorkletRootScope();
  const b = new WorkletRootScope();
  const page = firstScreen(undefined, -1);
  const screenA = firstScreen(a, -2);
  const screenB = firstScreen(b, -3);
  disposeWorkletRoot(a);
  disposeWorkletRoot(a);
  expect(runWorklet(screenA.context, [])).toBeUndefined();
  expect(shouldDelayRunOnBackground(screenA.bound._jsFn.callback)).toBe(true);
  lynxWorkletImpl._runOnBackgroundDelayImpl.delayRunOnBackground(screenA.bound._jsFn.callback, screenA.task);
  expect(screenA.bound._jsFn.callback).not.toHaveProperty('_delayIndices');
  expect(lynxWorkletImpl._refImpl._firstScreenWorkletRefMap[-1]).toBe(page.bound.ref);
  expect(lynxWorkletImpl._refImpl._firstScreenWorkletRefMap[-2]).toBeUndefined();
  hydrate(b, screenB, 30);
  expect(screenB.task).toHaveBeenCalledExactlyOnceWith(30, 30);
  expect(screenA.task).not.toHaveBeenCalled();
  onHydrationFinished();
});

it('clears unbound handles on root hydration and retains a shared ref until every owner releases it', () => {
  const a = new WorkletRootScope();
  const b = new WorkletRootScope();
  const ref = { _wvid: -1, _initValue: 'shared' };
  const shared = getFromWorkletRefMap(ref);
  withWorkletRoot(a, () => expect(getFromWorkletRefMap(ref)).toBe(shared));
  withWorkletRoot(b, () => expect(getFromWorkletRefMap(ref)).toBe(shared));
  const screen = firstScreen(a, -2);
  onRootHydrationFinished(a);
  expect(screen.task).not.toHaveBeenCalled();
  expect(screen.bound._jsFn.callback).not.toHaveProperty('_delayIndices');
  lynxWorkletImpl._runOnBackgroundDelayImpl.delayRunOnBackground(screen.bound._jsFn.callback, screen.task);
  expect(lynxWorkletImpl._runOnBackgroundDelayImpl.delayedBackgroundFunctionArray).toEqual([]);
  disposeWorkletRoot(b);
  expect(lynxWorkletImpl._refImpl._firstScreenWorkletRefMap[-1]).toBe(shared);
  onHydrationFinished();
  expect(lynxWorkletImpl._refImpl._firstScreenWorkletRefMap).toEqual({});
});

it('restores nested execution identity after an exception and scopes directly executed contexts', () => {
  const a = new WorkletRootScope();
  const b = new WorkletRootScope();
  withWorkletRoot(a, () => {
    expect(() =>
      withWorkletRoot(b, () => {
        throw new Error('render');
      })
    ).toThrow('render');
    expect(getExecutingWorkletRoot()).toBe(a);
    registerWorklet('main-thread', 'direct', getExecutingWorkletRoot);
    expect(runWorklet({ _wkltId: 'direct' }, [])).toBe(a);
  });
  expect(getExecutingWorkletRoot()).toBeUndefined();
});

it('keeps root handles independent of the page epoch and stops replay when a callback destroys its root', () => {
  const root = new WorkletRootScope();
  const delay = lynxWorkletImpl._runOnBackgroundDelayImpl;
  const first = { _isFirstScreen: true };
  const second = { _isFirstScreen: true };
  const skipped = vi.fn();
  withWorkletRoot(root, () => {
    retainWorkletRoot(first);
    retainWorkletRoot(second);
    delay.delayRunOnBackground(first, () => disposeWorkletRoot(root));
    delay.delayRunOnBackground(second, skipped);
    hydrateJsFnHandles({ first: { _jsFnId: 1 }, second: { _jsFnId: 2 } }, { first, second }, 1);
    delay.epoch++;
    hydrateJsFnHandles({ first: { _jsFnId: 3 } }, { first }, 2);
  });
  expect(first._execId).toBe(1);
  onRootHydrationFinished(root);
  expect(skipped).not.toHaveBeenCalled();
});

it('retains execution ownership for a nested function and rejects it after retirement', () => {
  const root = new WorkletRootScope();
  registerWorklet('main-thread', 'parent', function() {
    return this.child;
  });
  registerWorklet('main-thread', 'child', getExecutingWorkletRoot);
  const callback = withWorkletRoot(root, () =>
    runWorklet({
      _wkltId: 'parent',
      child: { _wkltId: 'child' },
    }, []));
  expect(callback()).toBe(root);
  expect(getExecutingWorkletRoot()).toBeUndefined();
  disposeWorkletRoot(root);
  expect(callback()).toBeUndefined();
});

it('preserves legacy delayed events through page hydration and cancels only a retired root', () => {
  vi.useFakeTimers();
  const a = new WorkletRootScope();
  const b = new WorkletRootScope();
  const elementA = {};
  const elementB = {};
  const paramsA = [{ currentTarget: { elementRefptr: elementA } }];
  const paramsB = [{ currentTarget: { elementRefptr: elementB } }];
  withWorkletRoot(a, () => runWorklet({ _lepusWorkletHash: 'legacy' }, paramsA));
  withWorkletRoot(b, () => runWorklet({ _lepusWorkletHash: 'legacy' }, paramsB));
  runWorklet({ _lepusWorkletHash: 'legacy' }, []);
  onHydrationFinished();
  expect(lynxWorkletImpl._eventDelayImpl._delayedWorkletParamsMap.get('legacy')).toEqual([paramsA, paramsB]);
  const callback = vi.fn();
  registerWorklet('main-thread', 'legacy', callback);
  const eventA = { _wkltId: 'legacy' };
  withWorkletRoot(a, () => retainWorkletCtx(eventA));
  lynxWorkletImpl._eventDelayImpl.runDelayedWorklet(eventA, elementA);
  disposeWorkletRoot(a);
  vi.runAllTimers();
  expect(callback).not.toHaveBeenCalled();
  disposeWorkletRoot(b);
  expect(lynxWorkletImpl._eventDelayImpl._delayedWorkletParamsMap.size).toBe(0);
});

it('retires only its pending background-call return IDs, without allowing late returns into a replacement', async () => {
  const sent = [];
  vi.spyOn(lynx.getJSContext(), 'dispatchEvent').mockImplementation(event => sent.push(JSON.parse(event.data)));
  const root = new WorkletRootScope();
  const replacement = new WorkletRootScope();
  const handle = { _jsFnId: 1, _execId: 1 };
  const nextHandle = { _jsFnId: 2, _execId: 2 };
  retainWorkletRoot(handle, root);
  retainWorkletRoot(nextHandle, replacement);
  const complete = vi.fn();
  void runOnBackground(handle)().then(complete);
  const oldId = sent[0].resolveId;
  expect(root.functionReturnIds.has(oldId)).toBe(true);
  disposeWorkletRoot(root);
  const promise = runOnBackground(nextHandle)();
  const id = sent[1].resolveId;
  expect(id).toBeGreaterThan(oldId);
  globalEnvManager.switchToBackground();
  lynx.getCoreContext().dispatchEvent({
    type: WorkletEvents.FunctionCallRet,
    data: JSON.stringify({ resolveId: oldId, returnValue: 'stale', reloadVersion: 0 }),
  });
  lynx.getCoreContext().dispatchEvent({
    type: WorkletEvents.FunctionCallRet,
    data: JSON.stringify({ resolveId: id, returnValue: 'current', reloadVersion: 0 }),
  });
  await expect(promise).resolves.toBe('current');
  globalEnvManager.switchToMainThread();
  expect(complete).not.toHaveBeenCalled();
  expect(root.functionReturnIds.size).toBe(0);
  expect(replacement.functionReturnIds.size).toBe(0);
});
