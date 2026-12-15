import { afterEach, describe, expect, it, vi } from 'vitest';

import { JsFunctionLifecycleManager } from '../../../src/worklet-runtime/run-on-background/lifecycle.js';
import {
  installOnMtsDestruction,
  onMtsDestruction,
  retireElementTemplateMainThreadForReload,
} from '../../../src/element-template/native/mts-destroy.js';
import {
  composeElementTemplateListAttributes,
  createElementTemplateListState,
  registerElementTemplateListState,
} from '../../../src/element-template/runtime/list/list.js';
import {
  getNextElementTemplateId,
  reserveElementTemplateId,
} from '../../../src/element-template/runtime/template/handle.js';
import {
  attachMainThreadDynamicAttrRefsForSubtree,
  applyPendingMainThreadRefAttachments,
  clearMainThreadDynamicAttrState,
  getMainThreadDynamicAttrState,
  initializeMainThreadDynamicAttrSlots,
} from '../../../src/element-template/runtime/template/main-thread-dynamic-attr-state.js';
import {
  adaptMTEventAttrSlot,
  adaptMTRefAttrSlot,
  clearEtAttrPlanMap,
} from '../../../src/element-template/runtime/template/attr-slot-plan.js';
import { elementTemplateRegistry } from '../../../src/element-template/runtime/template/registry.js';
import { setEtAttrPlan } from '../test-utils/attr-slot-plan.js';

type LynxWithNative = typeof globalThis & {
  lynx: {
    getNative?: () => {
      addEventListener: (type: string, handler: () => void) => void;
      removeEventListener: (type: string, handler: () => void) => void;
    };
  };
};

describe('mts-destroy', () => {
  afterEach(() => {
    elementTemplateRegistry.clear();
    clearMainThreadDynamicAttrState();
    clearEtAttrPlanMap();
    vi.doUnmock('../../../src/element-template/native/patch-listener.js');
    vi.doUnmock('../../../src/element-template/runtime/template/registry.js');
    vi.unstubAllGlobals();
  });

  it('registers and unregisters destruction listener when native exists', () => {
    const g = globalThis as LynxWithNative;
    const addEventListener = vi.fn();
    const removeEventListener = vi.fn();

    const native = { addEventListener, removeEventListener };
    vi.stubGlobal('lynx', { ...g.lynx, getNative: () => native });

    installOnMtsDestruction();
    const listener = addEventListener.mock.calls.find(([type]) => type === '__DestroyLifetime')![1];
    listener();
    expect(removeEventListener).toHaveBeenCalledWith('__DestroyLifetime', listener);
  });

  it('degrades to a no-op when Native destruction is unavailable', () => {
    const g = globalThis as LynxWithNative;
    const originalGetNative = g.lynx.getNative;

    // Simulate legacy SDK (< 3.4) without lynx.getNative()
    g.lynx.getNative = undefined;

    expect(() => installOnMtsDestruction()).not.toThrow();
    expect(() => onMtsDestruction()).not.toThrow();

    g.lynx.getNative = originalGetNative;
  });

  it('does not throw when performance hooks are missing', () => {
    const g = globalThis as typeof globalThis & {
      lynx: typeof lynx & {
        performance: Partial<typeof lynx.performance>;
      };
    };
    const originalPerformance = g.lynx.performance;

    try {
      g.lynx.performance = {};

      expect(() => onMtsDestruction()).not.toThrow();
    } finally {
      g.lynx.performance = originalPerformance;
    }
  });

  it('disposes callback owners without allocating a replacement manager on terminal destruction', () => {
    const previousWorkletImpl = globalThis.lynxWorkletImpl;
    const previous = new JsFunctionLifecycleManager();
    const clearFirstScreenWorkletRefMap = vi.fn();
    const clearDelayedWorklets = vi.fn();
    const oldCtx = { _wkltId: 'tap', _execId: 3 };
    previous.addRef(3, oldCtx);
    globalThis.lynxWorkletImpl = {
      ...previousWorkletImpl,
      _jsFunctionLifecycleManager: previous,
      _refImpl: {
        clearFirstScreenWorkletRefMap,
      },
      _eventDelayImpl: {
        clearDelayedWorklets,
      },
    } as typeof globalThis.lynxWorkletImpl;
    const dispatch = vi.spyOn(lynx.getJSContext(), 'dispatchEvent');
    try {
      onMtsDestruction();
      expect(globalThis.lynxWorkletImpl._jsFunctionLifecycleManager).toBeUndefined();
      expect(clearFirstScreenWorkletRefMap).toHaveBeenCalledTimes(1);
      expect(clearDelayedWorklets).toHaveBeenCalledTimes(1);
      previous.removeRef(3);
      previous.fire();
      expect(dispatch).not.toHaveBeenCalled();
    } finally {
      dispatch.mockRestore();
      globalThis.lynxWorkletImpl = previousWorkletImpl;
    }
  });

  it('retires callback owners and recreates a fresh manager when retiring for entry reload', () => {
    const g = globalThis as LynxWithNative;
    const addEventListener = vi.fn();
    const removeEventListener = vi.fn();
    const native = { addEventListener, removeEventListener };
    vi.stubGlobal('lynx', { ...g.lynx, getNative: () => native });

    installOnMtsDestruction();
    const destroyListener = addEventListener.mock.calls.find(([type]) => type === '__DestroyLifetime')![1];

    const previousWorkletImpl = globalThis.lynxWorkletImpl;
    const previous = new JsFunctionLifecycleManager();
    const clearFirstScreenWorkletRefMap = vi.fn();
    const clearDelayedWorklets = vi.fn();
    const oldCtx = { _wkltId: 'tap', _execId: 3 };
    previous.addRef(3, oldCtx);
    globalThis.lynxWorkletImpl = {
      ...previousWorkletImpl,
      _jsFunctionLifecycleManager: previous,
      _refImpl: {
        clearFirstScreenWorkletRefMap,
      },
      _eventDelayImpl: {
        clearDelayedWorklets,
      },
    } as typeof globalThis.lynxWorkletImpl;
    const dispatch = vi.spyOn(lynx.getJSContext(), 'dispatchEvent');
    try {
      retireElementTemplateMainThreadForReload();
      expect(clearFirstScreenWorkletRefMap).toHaveBeenCalledTimes(1);
      expect(clearDelayedWorklets).toHaveBeenCalledTimes(1);
      const current = globalThis.lynxWorkletImpl._jsFunctionLifecycleManager!;
      const next = { _wkltId: 'tap', _execId: 3 };
      current.addRef(3, next);
      expect(current).not.toBe(previous);
      previous.removeRef(3);
      previous.fire();
      expect(dispatch).not.toHaveBeenCalled();
      current.removeRef(3);
      current.fire();
      expect(dispatch).toHaveBeenCalledExactlyOnceWith({
        type: 'Lynx.Worklet.releaseBackgroundWorkletCtx',
        data: [3],
      });

      // The retired entry's destruction subscription must no longer fire on later host teardown.
      destroyListener();
      expect(clearFirstScreenWorkletRefMap).toHaveBeenCalledTimes(1);
      expect(clearDelayedWorklets).toHaveBeenCalledTimes(1);
    } finally {
      dispatch.mockRestore();
      globalThis.lynxWorkletImpl = previousWorkletImpl;
    }
  });

  it('clears the element template registry on destruction', () => {
    const registryRef = {} as ElementTemplateHandle;
    const mtRef = { _wvid: 7 };
    const updateWorkletRef = vi.fn();
    const previousWorkletImpl = globalThis.lynxWorkletImpl;
    globalThis.lynxWorkletImpl = {
      ...previousWorkletImpl,
      _refImpl: {
        updateWorkletRef,
      },
    } as typeof globalThis.lynxWorkletImpl;
    elementTemplateRegistry.set(-1, registryRef);
    setEtAttrPlan('_et_destroy', [0, adaptMTEventAttrSlot, 1, adaptMTRefAttrSlot]);
    initializeMainThreadDynamicAttrSlots(
      -1,
      '_et_destroy',
      [
        {
          type: 'worklet',
          value: { _wkltId: 'tap' },
        },
        {
          type: 'main-thread-ref',
          value: mtRef,
        },
      ],
    );
    attachMainThreadDynamicAttrRefsForSubtree([{ uid: -1, ref: registryRef }]);
    vi.mocked(__GetElementByAttrSlot).mockReturnValue({ id: 'actual-element' } as unknown as ElementRef);
    applyPendingMainThreadRefAttachments();

    try {
      expect(elementTemplateRegistry.get(-1)).toBe(registryRef);
      expect(getMainThreadDynamicAttrState(-1, 0)).toBeDefined();
      expect(getMainThreadDynamicAttrState(-1, 1)).toBeDefined();

      onMtsDestruction();

      expect(elementTemplateRegistry.get(-1)).toBeUndefined();
      expect(getMainThreadDynamicAttrState(-1, 0)).toBeUndefined();
      expect(getMainThreadDynamicAttrState(-1, 1)).toBeUndefined();
      expect(updateWorkletRef).toHaveBeenCalledWith(mtRef, null);
    } finally {
      globalThis.lynxWorkletImpl = previousWorkletImpl;
    }
  });

  it('clears delayed runOnBackground tasks on destruction', () => {
    const delayedBackgroundFunctionArray = [{ task: vi.fn() }];
    globalThis.lynxWorkletImpl = {
      ...(globalThis.lynxWorkletImpl ?? {}),
      _runOnBackgroundDelayImpl: {
        delayedBackgroundFunctionArray,
        clearDelayedBackgroundFunctions: vi.fn(() => {
          delayedBackgroundFunctionArray.length = 0;
        }),
      },
    } as typeof globalThis.lynxWorkletImpl;

    onMtsDestruction();

    expect(globalThis.lynxWorkletImpl._runOnBackgroundDelayImpl.clearDelayedBackgroundFunctions).toHaveBeenCalledTimes(
      1,
    );
    expect(delayedBackgroundFunctionArray).toHaveLength(0);
  });

  it('resets main-thread template id counter on destruction', () => {
    expect(reserveElementTemplateId()).toBe(-1);
    expect(reserveElementTemplateId()).toBe(-2);
    expect(getNextElementTemplateId()).toBe(-3);

    onMtsDestruction();

    expect(getNextElementTemplateId()).toBe(-1);
  });

  it('still clears dynamic attr state and resets template id when a materialized main-thread ref cleanup throws', () => {
    const registryRef = {} as ElementTemplateHandle;
    const cleanupError = new Error('mt-ref cleanup failed');
    const throwingRef: { _wkltId: string; _unmount?: () => void } = {
      _wkltId: 'ref-cleanup',
    };
    expect(reserveElementTemplateId()).toBe(-1);
    elementTemplateRegistry.set(-1, registryRef);
    setEtAttrPlan('_et_throwing_destroy', [0, adaptMTEventAttrSlot, 1, adaptMTRefAttrSlot]);
    initializeMainThreadDynamicAttrSlots(
      -1,
      '_et_throwing_destroy',
      [
        {
          type: 'worklet',
          value: { _wkltId: 'tap' },
        },
        {
          type: 'main-thread-ref',
          value: throwingRef,
        },
      ],
    );
    vi.stubGlobal(
      'runWorklet',
      vi.fn(() => () => {
        throw cleanupError;
      }),
    );
    attachMainThreadDynamicAttrRefsForSubtree([{ uid: -1, ref: registryRef }]);
    vi.mocked(__GetElementByAttrSlot).mockReturnValue({ id: 'actual-element' } as unknown as ElementRef);
    applyPendingMainThreadRefAttachments();

    expect(() => onMtsDestruction()).toThrow(cleanupError);
    expect(getMainThreadDynamicAttrState(-1, 0)).toBeUndefined();
    expect(getMainThreadDynamicAttrState(-1, 1)).toBeUndefined();
    expect(getNextElementTemplateId()).toBe(-1);
  });

  it('marks list callbacks destroyed on main-thread runtime destruction', () => {
    const listRef = { __isNativeRef: true, id: 'list', __mockNativeId: 100 } as unknown as ElementTemplateHandle;
    const insertNode = vi.fn();
    const removeNode = vi.fn();
    const flush = vi.fn();
    vi.stubGlobal('__InsertNodeToElementTemplate', insertNode);
    vi.stubGlobal('__RemoveNodeFromElementTemplate', removeNode);
    vi.stubGlobal('__FlushElementTree', flush);
    elementTemplateRegistry.set(100, listRef);
    const state = createElementTemplateListState();
    registerElementTemplateListState(100, state, listRef);
    const attrs = composeElementTemplateListAttributes(null, state);
    const componentAtIndex = attrs['component-at-index'] as (listUid: number, itemUid: number) => void;
    const enqueueComponent = attrs['enqueue-component'] as (listUid: number, itemUid: number) => void;

    onMtsDestruction();

    expect(state.destroyed).toBe(true);
    expect(state.holderRef).toBeNull();
    expect(state.callbacks).not.toHaveProperty('componentAtIndexes');
    expect(componentAtIndex(100, 101)).toBeUndefined();
    enqueueComponent(100, 101);
    expect(insertNode).not.toHaveBeenCalled();
    expect(removeNode).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
  });

  it('clears registry and removes native listener even when patch listener reset throws', async () => {
    vi.resetModules();
    const resetError = new Error('patch listener reset failed');
    const clear = vi.fn();
    const addEventListener = vi.fn();
    const removeEventListener = vi.fn();
    const g = globalThis as LynxWithNative;

    vi.doMock('../../../src/element-template/native/patch-listener.js', () => ({
      resetElementTemplatePatchListener: vi.fn(() => {
        throw resetError;
      }),
    }));
    vi.doMock('../../../src/element-template/runtime/template/registry.js', () => ({
      elementTemplateRegistry: {
        clear,
      },
    }));

    const native = { addEventListener, removeEventListener };
    vi.stubGlobal('lynx', { ...g.lynx, getNative: () => native });
    const { installOnMtsDestruction: installWithThrowingReset } = await import(
      '../../../src/element-template/native/mts-destroy.js'
    );

    installWithThrowingReset();
    const listener = addEventListener.mock.calls.find(([type]) => type === '__DestroyLifetime')![1];
    expect(() => listener()).toThrow(resetError);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(removeEventListener).toHaveBeenCalledWith(
      '__DestroyLifetime',
      listener,
    );
  });
});
