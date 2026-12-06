// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { isRunOnBackgroundEnabled } from '../shared/version.js';
import { Element } from './api/element.js';
import { getExecutingWorkletRoot, getWorkletRoot, retainWorkletRoot, withWorkletRoot } from './bindings/rootScope.js';
import type { ClosureValueType, JsFnHandle, RunWorkletOptions, Worklet, WorkletRefImpl } from './bindings/types.js';
import { RunWorkletSource } from './bindings/types.js';
import { initEventDelay } from './delayWorkletEvent.js';
import { initEomImpl } from './eomImpl.js';
import { addEventMethodsIfNeeded } from './eventPropagation.js';
import { hydrateCtx } from './hydrate.js';
import { isRealizedMainThreadObject } from './mainThreadObject.js';
import {
  copyWorkletCapture,
  hasTransformableCapture,
  scopeWorkletCtx,
  unscopedNestedWorkletContexts,
} from './rootContext.js';
import {
  JsFunctionLifecycleManager,
  bindCapturedJsFnHandle,
  initRunOnBackgroundDelay,
} from './run-on-background/index.js';
import { runRunOnMainThreadTask } from './runOnMainThread.js';
import { mainThreadFlushLoopMark } from './utils/mainThreadFlushLoopGuard.js';
import { profile } from './utils/profile.js';
import { getFromWorkletRefMap, initWorkletRef } from './workletRef.js';

function initWorklet(): void {
  const previousManager = globalThis.lynxWorkletImpl?._jsFunctionLifecycleManager;
  previousManager?.dispose();
  globalThis.lynxWorkletImpl = {
    _workletMap: {},
    _refImpl: initWorkletRef(),
    _runOnBackgroundDelayImpl: initRunOnBackgroundDelay(),
    _hydrateCtx: hydrateCtx,
    _scopeWorkletCtx: scopeWorkletCtx,
    _eventDelayImpl: initEventDelay(),
    _eomImpl: initEomImpl(),
    _runRunOnMainThreadTask: runRunOnMainThreadTask,
  };

  if (isRunOnBackgroundEnabled()) {
    globalThis.lynxWorkletImpl._jsFunctionLifecycleManager = new JsFunctionLifecycleManager();
  }

  globalThis.registerWorklet = registerWorklet;
  globalThis.registerWorkletInternal = registerWorklet;
  globalThis.runWorklet = runWorklet;
}

/**
 * Register a worklet function, allowing it to be executed by `runWorklet()`.
 * This is called in lepus.js.
 * @param _type worklet type, 'main-thread' or 'ui'
 * @param id worklet hash
 * @param worklet worklet function
 */
function registerWorklet(_type: string, id: string, worklet: (...args: unknown[]) => unknown): void {
  lynxWorkletImpl._workletMap[id] = worklet;
}

/**
 * Entrance of all worklet calls.
 * Native event touch handler will call this function.
 * @param ctx worklet object.
 * @param params worklet params.
 * @param options run worklet options.
 */
function runWorklet(ctx: Worklet, params: ClosureValueType[], options?: RunWorkletOptions): unknown {
  if (!validateWorklet(ctx)) {
    return;
  }

  if (__DEV__) {
    if (options?.source === RunWorkletSource.EVENT && Array.isArray(params)) {
      const first = params[0];
      const t = (first as { type?: unknown }).type;
      if (typeof t === 'string') {
        mainThreadFlushLoopMark(`event:${t}`);
      }
    }

    mainThreadFlushLoopMark(`MainThreadFunction id=${String(ctx._wkltId)}`);
  }

  const owner = getWorkletRoot(ctx);
  const root = owner ?? getExecutingWorkletRoot();
  if (root?.disposed) return;
  if ('_lepusWorkletHash' in ctx) {
    retainWorkletRoot(params, root);
    lynxWorkletImpl._eventDelayImpl.delayExecUntilJsReady(ctx._lepusWorkletHash, params);
    return;
  }
  // Unbound module-level descriptors can execute in several roots. Bound native
  // contexts already have private hydration metadata and must keep that identity.
  if (root && !owner) ctx = scopeWorkletCtx(ctx, root);
  return root
    ? withWorkletRoot(root, () => runWorkletImpl(ctx, params, options))
    : runWorkletImpl(ctx, params, options);
}

function runWorkletImpl(ctx: Worklet, params: ClosureValueType[], options?: RunWorkletOptions): unknown {
  const worklet: (...args: unknown[]) => unknown = profile(
    'transformWorkletCtx ' + ctx._wkltId,
    () => transformWorklet(ctx, true),
  );
  const params_: ClosureValueType[] = profile(
    'transformWorkletParams',
    () => transformWorklet(params || [], false),
  );

  const [hasEventMethods, eventCtx] = addEventMethodsIfNeeded(params_, options);

  const result = profile('runWorklet', () => worklet(...params_));

  if (hasEventMethods) {
    return {
      returnValue: result,
      eventReturnResult: eventCtx._eventReturnResult,
    };
  }

  return result;
}

function validateWorklet(ctx: unknown): ctx is Worklet {
  return typeof ctx === 'object' && ctx !== null && ('_wkltId' in ctx || '_lepusWorkletHash' in ctx);
}

const workletCache = /*#__PURE__*/ new WeakMap<object, ClosureValueType | ((...args: unknown[]) => unknown)>();

function transformWorklet(ctx: Worklet, isWorklet: true): (...args: unknown[]) => unknown;
function transformWorklet(
  ctx: ClosureValueType[],
  isWorklet: false,
): ClosureValueType[];

function transformWorklet(
  ctx: ClosureValueType,
  isWorklet: boolean,
): ClosureValueType | ((...args: unknown[]) => unknown) {
  /* v8 ignore next 3 */
  if (typeof ctx !== 'object' || ctx === null) {
    return ctx;
  }

  if (isWorklet) {
    const res = workletCache.get(ctx);
    if (res) {
      return res;
    }
  }

  const worklet = transformWorkletInner(
    { main: ctx },
    0,
    ctx,
    getExecutingWorkletRoot() ? new WeakMap() : undefined,
  ) as { main: ClosureValueType };

  if (isWorklet) {
    workletCache.set(ctx, worklet.main);
  }

  return worklet.main;
}

const transformWorkletInner = (
  value: ClosureValueType,
  depth: number,
  ctx: unknown,
  transformedCaptures: WeakMap<object, ClosureValueType> | undefined,
): ClosureValueType => {
  const limit = 1000;
  if (++depth >= limit) {
    throw new Error('Depth of value exceeds limit of ' + limit + '.');
  }
  /* v8 ignore next 3 */
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  const existing = transformedCaptures?.get(value);
  if (existing) return existing;
  if (transformedCaptures && !Array.isArray(value)) {
    const prototype = Object.getPrototypeOf(value) as object | null;
    if (prototype !== Object.prototype && prototype !== null && !hasTransformableCapture(value, depth)) return value;
  }
  let obj = value as Record<string, ClosureValueType>;

  for (const key in obj) {
    const capturedValue: ClosureValueType = obj[key];
    if (typeof capturedValue !== 'object' || capturedValue === null) {
      continue;
    }
    // Class fields and lazy getter results can bypass the initial plain-object
    // copy. Resolve both through the same root-owned capture graph.
    const root = getExecutingWorkletRoot();
    const subObj = root && capturedValue !== ctx && !root.scopedCaptures.has(capturedValue)
        && getWorkletRoot(capturedValue) !== root
      ? copyWorkletCapture(capturedValue, root, depth) as object
      : capturedValue;

    // A MainThreadObject initialization payload is user data. Resolve the
    // typed descriptor before walking it so payload properties that resemble
    // worklet metadata remain untouched. Legacy MainThreadRef descriptors retain
    // the existing recursive path.
    if (isRealizedMainThreadObject(subObj)) {
      continue;
    }
    if (isMainThreadObjectDescriptor(subObj)) {
      obj = replaceCapturedProperty(obj, value, key, getFromWorkletRefMap(subObj));
      continue;
    }

    if (/** isEventTarget */ 'elementRefptr' in subObj) {
      obj = replaceCapturedProperty(obj, value, key, new Element(subObj.elementRefptr as ElementNode));
      continue;
    } else if (subObj instanceof Element) {
      continue;
    }

    if ('_isFirstScreen' in subObj || '_jsFnId' in subObj) retainWorkletRoot(subObj);

    const transformedSubObj = transformWorkletInner(subObj, depth, ctx, transformedCaptures) as Record<
      string,
      ClosureValueType
    >;

    const isWorkletRef = '_wvid' in (subObj as object);
    if (isWorkletRef) {
      obj = replaceCapturedProperty(
        obj,
        value,
        key,
        getFromWorkletRefMap(subObj as unknown as WorkletRefImpl<unknown>),
      );
      continue;
    }
    const isWorklet = '_wkltId' in subObj;
    if (isWorklet) {
      const isRootWorklet = subObj === ctx;
      const boundCtx = { ...transformedSubObj };
      // Keep the original context collectible. PrimJS traces WeakMap values even
      // when their keys are otherwise unreachable, so the cached function must not point back to its key.
      const implementation = lynxWorkletImpl
        ._workletMap[(subObj as Worklet)._wkltId]!
        .bind(boundCtx);
      const root = getExecutingWorkletRoot();
      const boundWorklet: ((...args: unknown[]) => unknown) & { boundCtx?: object } = root
        ? (...args) => root.disposed ? undefined : withWorkletRoot(root, () => implementation(...args))
        : implementation;
      if (transformedSubObj !== subObj && obj === value && obj !== ctx) obj = copyAccessorCapture(obj);
      obj = replaceCapturedProperty(obj, value, key, boundWorklet);
      if (!isRootWorklet) {
        // Hydration needs the same context that the function already owns through bind().
        // The original nested context can disappear after its parent replaces it with this function.
        boundWorklet.boundCtx = boundCtx;
        if (!root) unscopedNestedWorkletContexts.set(boundWorklet, boundCtx as Worklet);
      }
      continue;
    }
    if (transformedSubObj !== capturedValue) {
      // The root context is runtime-owned: hydration must see its captured copy.
      if (obj === value && obj !== ctx) obj = copyAccessorCapture(obj);
      obj = replaceCapturedProperty(obj, value, key, transformedSubObj);
    }
    const isJsFn = '_jsFnId' in subObj;
    if (isJsFn) {
      bindCapturedJsFnHandle(subObj as JsFnHandle, ctx as Worklet);
      continue;
    }
  }
  // Keep aliases on the same materialized copy, independent of property order.
  // This traversal-local map must not retain clone-as-own-value keys on the root.
  transformedCaptures?.set(value, obj);
  return obj;
};

function replaceCapturedProperty(
  obj: Record<string, ClosureValueType>,
  source: object,
  key: string,
  value: ClosureValueType,
): Record<string, ClosureValueType> {
  const root = getExecutingWorkletRoot();
  if (root && !root.scopedCaptures.has(obj) && getWorkletRoot(obj) !== root) obj = copyAccessorCapture(obj);
  const descriptor = Object.getOwnPropertyDescriptor(obj, key);
  if (descriptor?.get) {
    // Getters can refresh handles or method receivers. Materialize the captured
    // value without consuming the source getter or invoking its setter.
    const capturedDescriptor = {
      value,
      writable: true,
      enumerable: descriptor.enumerable!,
      configurable: descriptor.configurable!,
    };
    if (obj === source || !descriptor.configurable) {
      // Replace before defining the copy, including non-configurable getters.
      const descriptors = Object.getOwnPropertyDescriptors(obj);
      descriptors[key] = capturedDescriptor;
      return copyAccessorCapture(obj, descriptors);
    }
    Object.defineProperty(obj, key, capturedDescriptor);
  } else if (root && descriptor && !descriptor.writable) {
    const descriptors = Object.getOwnPropertyDescriptors(obj);
    descriptors[key] = { ...descriptor, value };
    obj = copyAccessorCapture(obj, descriptors);
  } else {
    obj[key] = value;
  }
  return obj;
}

function copyAccessorCapture(
  obj: Record<string, ClosureValueType>,
  descriptors: PropertyDescriptorMap = Object.getOwnPropertyDescriptors(obj),
): Record<string, ClosureValueType> {
  // Copy descriptors without evaluating getters a second time. Array ancestors
  // retain their array identity when a nested accessor requires a captured copy.
  const result = Object.defineProperties(
    Array.isArray(obj)
      ? []
      : Object.create(Object.getPrototypeOf(obj) as object | null) as Record<string, ClosureValueType>,
    descriptors,
  ) as Record<string, ClosureValueType>;
  getExecutingWorkletRoot()?.scopedCaptures.add(result);
  return result;
}

function isMainThreadObjectDescriptor(
  value: object,
): value is WorkletRefImpl<unknown> {
  const descriptor = value as Partial<WorkletRefImpl<unknown>>;
  return typeof descriptor._wvid === 'number'
    && typeof descriptor._type === 'string'
    && descriptor._type !== 'main-thread';
}
export { initWorklet };
