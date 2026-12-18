import { pageElementTemplateRoot } from '../../../../src/element-template/background/instance.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  hasTimingFlagForCreate,
  prepareAttributeSlots,
  queueRefAttributeSlotUpdates,
} from '../../../../src/element-template/background/attr-slots.js';
import { resetElementTemplateBackgroundFunctionRuntime } from '../../../../src/element-template/runtime/template/main-thread-background-function.js';
import {
  __etAttrPlanBundle,
  adaptEventAttrSlot,
  adaptMTEventAttrSlot,
  adaptMTRefAttrSlot,
  adaptRefAttrSlot,
  adaptSpreadAttrSlot,
  clearEtAttrPlanMap,
  getEtAttrPlan,
} from '../../../../src/element-template/runtime/template/attr-slot-plan.js';
import { setEtAttrPlan } from '../../test-utils/attr-slot-plan.js';
import { ElementTemplateEnvManager } from '../../test-utils/debug/envManager.js';
import { isMTEventNativeWrapper } from '../../../../src/element-template/runtime/template/main-thread-event-ctx.js';
import type { MTRefNativeWrapper } from '../../../../src/element-template/runtime/template/main-thread-ref-ctx.js';
import { clearRefState, flushPendingRefs } from '../../../../src/element-template/prop-adapters/ref.js';

function expectMTEventPreparedWrapper(value: unknown): {
  type: 'worklet';
  value: {
    _c?: Record<string, unknown>;
    _execId?: number;
    _jsFn?: Record<string, unknown>;
    _wkltId: string;
  };
} {
  expect(isMTEventNativeWrapper(value)).toBe(true);
  return value as {
    type: 'worklet';
    value: {
      _c?: Record<string, unknown>;
      _execId?: number;
      _jsFn?: Record<string, unknown>;
      _wkltId: string;
    };
  };
}

function expectMTRefPreparedWrapper(value: unknown): MTRefNativeWrapper {
  expect(value).toEqual(expect.objectContaining({ type: 'main-thread-ref' }));
  return value as MTRefNativeWrapper;
}

describe('ElementTemplate attr slot plan registry', () => {
  afterEach(() => {
    clearEtAttrPlanMap();
    clearRefState();
  });

  it('returns undefined for unregistered bundles and templates', () => {
    expect(getEtAttrPlan('_et_without_backend_attrs')).toBeUndefined();
    expect(getEtAttrPlan('__Card__:_et_without_backend_attrs')).toBeUndefined();
    __etAttrPlanBundle('__Card__');
    expect(getEtAttrPlan('other-bundle:_et_without_backend_attrs')).toBeUndefined();
  });

  it('preserves timing metadata when plans are first decoded on non-background threads', () => {
    const envManager = new ElementTemplateEnvManager();
    envManager.resetEnv('main');
    try {
      const plans = __etAttrPlanBundle('__Card__');
      plans['et_mixed_static_timing'] = 'T';
      plans['et_mixed_event_and_static_timing'] = 'e0,T';
      plans['et_mixed_event_only'] = 'e0';
      plans['et_mixed_dynamic_timing'] = 't0';
      plans['et_mixed_spread_timing'] = 's0';
      expect(getEtAttrPlan('__Card__:et_mixed_static_timing')).toBeUndefined();
      expect(getEtAttrPlan('__Card__:et_mixed_event_and_static_timing')).toEqual([0, adaptEventAttrSlot]);
      expect(getEtAttrPlan('__Card__:et_mixed_event_only')).toEqual([0, adaptEventAttrSlot]);
      expect(getEtAttrPlan('__Card__:et_mixed_dynamic_timing')).toHaveLength(2);
      expect(getEtAttrPlan('__Card__:et_mixed_spread_timing')).toEqual([0, adaptSpreadAttrSlot]);
    } finally {
      envManager.switchToBackground();
    }

    expect(hasTimingFlagForCreate('__Card__:et_mixed_static_timing', [])).toBe(true);
    expect(hasTimingFlagForCreate('__Card__:et_mixed_event_and_static_timing', [])).toBe(true);
    expect(hasTimingFlagForCreate('__Card__:et_mixed_event_only', [])).toBe(false);
    expect(hasTimingFlagForCreate('__Card__:et_mixed_dynamic_timing', ['flag'])).toBe(true);
    expect(hasTimingFlagForCreate('__Card__:et_mixed_dynamic_timing', [null])).toBe(false);
    expect(hasTimingFlagForCreate('__Card__:et_mixed_spread_timing', [{ __lynx_timing_flag: 'flag' }])).toBe(true);
    expect(hasTimingFlagForCreate('__Card__:et_mixed_spread_timing', [{ a: 1 }])).toBe(false);
  });

  it('lazily decodes encoded bundle entries in place and clears them on reset', () => {
    const plans = __etAttrPlanBundle('__Card__');
    plans._et_card = 'e0,r2';

    const decoded = getEtAttrPlan('__Card__:_et_card');
    expect(decoded).toEqual([0, adaptEventAttrSlot, 2, adaptRefAttrSlot]);
    expect(plans._et_card).toBe(decoded);
    expect(getEtAttrPlan('__Card__:_et_card')).toBe(decoded);
    expect(getEtAttrPlan('__Card__:_et_missing')).toBeUndefined();

    clearEtAttrPlanMap();
    expect(getEtAttrPlan('__Card__:_et_card')).toBeUndefined();
  });

  it('prepares direct ref slots as native ref markers', () => {
    expect(adaptRefAttrSlot(-2, 0, () => {})).toBe('-2-0');
    expect(adaptRefAttrSlot(17, 3, { current: null })).toBe('17-3');
    expect(adaptRefAttrSlot(-2, 0, 1)).toBe('-2-0');
  });

  it('normalizes empty direct ref slots to null', () => {
    expect(adaptRefAttrSlot(-2, 0, null)).toBeNull();
    expect(adaptRefAttrSlot(-2, 0, undefined)).toBeNull();
  });

  it('rejects non-marker invalid direct ref values like the Snapshot runtime', () => {
    const error = 'Elements\' "ref" property should be a function, or an object created by createRef()';

    expect(() => adaptRefAttrSlot(-2, 0, false)).toThrowError(error);
    expect(() => adaptRefAttrSlot(-2, 0, 'ref')).toThrowError(error);
    expect(() => adaptRefAttrSlot(-2, 0, {})).toThrowError(error);
  });

  it('prepares registered ref attr slots through the attr plan consumer', () => {
    setEtAttrPlan('_et_ref', [0, adaptRefAttrSlot]);

    expect(prepareAttributeSlots('_et_ref', -2, [() => {}])).toEqual(['-2-0']);
    expect(prepareAttributeSlots('_et_ref', -2, [1])).toEqual(['-2-0']);
  });

  it('wraps direct main-thread event ctx for native consumption', () => {
    const ctx = { _wkltId: 'main-thread-event', _c: { label: 'first' } };

    const wrapper = expectMTEventPreparedWrapper(adaptMTEventAttrSlot(-2, 0, ctx));

    expect(wrapper.type).toBe('worklet');
    expect(wrapper.value).toEqual(expect.objectContaining({
      _c: { label: 'first' },
      _wkltId: 'main-thread-event',
    }));
    expect(wrapper.value).not.toBe(ctx);
    expect(wrapper.value._c).toBe(ctx._c);
    expect(ctx).not.toHaveProperty('_execId');
  });

  it('registers the prepared direct main-thread event ctx on background when runOnBackground is supported', () => {
    const previousFlags = {
      __BACKGROUND__: globalThis.__BACKGROUND__,
      __JS__: globalThis.__JS__,
      __LEPUS__: globalThis.__LEPUS__,
      __MAIN_THREAD__: globalThis.__MAIN_THREAD__,
    };
    const previousSdkVersion = SystemInfo.lynxSdkVersion;
    const rawCtx = { _wkltId: 'main-thread-event' };

    try {
      globalThis.__LEPUS__ = false;
      globalThis.__JS__ = true;
      globalThis.__MAIN_THREAD__ = false;
      globalThis.__BACKGROUND__ = true;
      SystemInfo.lynxSdkVersion = '4.0';

      const wrapper = expectMTEventPreparedWrapper(adaptMTEventAttrSlot(-2, 0, rawCtx));

      expect(wrapper.value._execId).toEqual(expect.any(Number));
      expect(rawCtx).not.toHaveProperty('_execId');
    } finally {
      resetElementTemplateBackgroundFunctionRuntime();
      globalThis.__BACKGROUND__ = previousFlags.__BACKGROUND__;
      globalThis.__JS__ = previousFlags.__JS__;
      globalThis.__LEPUS__ = previousFlags.__LEPUS__;
      globalThis.__MAIN_THREAD__ = previousFlags.__MAIN_THREAD__;
      SystemInfo.lynxSdkVersion = previousSdkVersion;
    }
  });

  it('keeps background exec writes off the raw direct main-thread event root ctx', () => {
    const fn = vi.fn();
    const rawClosureObject = { _fn: 'ordinary-field', label: 'shared' };
    const rawJsFnHandle = { _fn: fn, _jsFnId: 1 };
    const rawNestedCtx = {
      _wkltId: 'nested',
      _jsFn: {
        handler: rawJsFnHandle,
      },
    };
    const rawCtx = {
      _wkltId: 'main-thread-event',
      _c: {
        nested: rawNestedCtx,
        object: rawClosureObject,
      },
    };

    const wrapper = expectMTEventPreparedWrapper(adaptMTEventAttrSlot(-2, 0, rawCtx));
    const preparedNestedCtx = wrapper.value._c!.nested as {
      _execId?: number;
      _jsFn: Record<string, { _execId?: number; _fn?: unknown; _jsFnId?: number }>;
      _wkltId: string;
    };
    const preparedJsFnHandle = preparedNestedCtx._jsFn.handler;

    expect(wrapper.value).not.toBe(rawCtx);
    expect(wrapper.value._c).toBe(rawCtx._c);
    expect(preparedNestedCtx).toBe(rawNestedCtx);
    expect(wrapper.value._c!.object).toBe(rawClosureObject);
    expect(preparedJsFnHandle).toBe(rawJsFnHandle);
    expect(preparedJsFnHandle._fn).toBe(fn);

    wrapper.value._execId = 71;

    expect(rawCtx).not.toHaveProperty('_execId');
  });

  it('reuses the previous prepared direct main-thread event wrapper for the same raw ctx', () => {
    const ctx = { _wkltId: 'main-thread-event' };
    const firstWrapper = adaptMTEventAttrSlot(-2, 0, ctx);

    expect(adaptMTEventAttrSlot(-2, 0, ctx, {
      previousPreparedSlots: [firstWrapper],
      previousRawSlots: [ctx],
    })).toBe(firstWrapper);

    expect(adaptMTEventAttrSlot(-2, 0, { _wkltId: 'main-thread-event' }, {
      previousPreparedSlots: [firstWrapper],
      previousRawSlots: [ctx],
    })).not.toBe(firstWrapper);
  });

  it('normalizes empty direct main-thread event slots to null', () => {
    expect(adaptMTEventAttrSlot(-2, 0, null)).toBeNull();
    expect(adaptMTEventAttrSlot(-2, 0, undefined)).toBeNull();
    expect(adaptMTEventAttrSlot(-2, 0, false)).toBeNull();
  });

  it('reports invalid direct main-thread event values without mutating them', () => {
    const reportError = vi.spyOn(lynx, 'reportError');

    expect(adaptMTEventAttrSlot(-2, 0, true)).toBeNull();
    expect(adaptMTEventAttrSlot(-2, 0, 'handler')).toBeNull();
    expect(adaptMTEventAttrSlot(-2, 0, {})).toBeNull();
    expect(adaptMTEventAttrSlot(-2, 0, { _lepusWorkletHash: 'legacy' })).toBeNull();
    expect(adaptMTEventAttrSlot(-2, 0, { _wkltId: 1 })).toBeNull();
    expect(reportError).toHaveBeenCalledTimes(5);
    expect(reportError.mock.calls[0]?.[0]).toBeInstanceOf(Error);
    reportError.mockClear();
    (globalThis as unknown as { __LYNX_REPORT_ERROR_CALLS?: Error[] }).__LYNX_REPORT_ERROR_CALLS = [];
  });

  it('prepares registered direct main-thread event slots through the attr plan consumer', () => {
    const ctx = { _wkltId: 'main-thread-event' };
    setEtAttrPlan('_et_mt_event', [0, adaptMTEventAttrSlot]);

    const preparedSlots = prepareAttributeSlots('_et_mt_event', -2, [ctx]);
    const wrapper = expectMTEventPreparedWrapper(preparedSlots[0]);

    expect(wrapper.value).toEqual(expect.objectContaining({
      _wkltId: 'main-thread-event',
    }));
    expect(wrapper.value).not.toBe(ctx);
    expect(
      prepareAttributeSlots('_et_mt_event', -2, [ctx], {
        previousPreparedSlots: preparedSlots,
        previousRawSlots: [ctx],
      })[0],
    ).toBe(preparedSlots[0]);
  });

  it('wraps direct main-thread ref object values for ET runtime state', () => {
    const ref = { _wvid: 7, _type: 'main-thread' };

    const wrapper = expectMTRefPreparedWrapper(adaptMTRefAttrSlot(-2, 0, ref));

    expect(wrapper.type).toBe('main-thread-ref');
    expect(wrapper.value).toBe(ref);
  });

  it('wraps direct main-thread callback refs without mutating the raw callback', () => {
    const rawCallback = { _wkltId: 'main-thread-ref-callback', _c: { label: 'first' } };

    const wrapper = expectMTRefPreparedWrapper(adaptMTRefAttrSlot(-2, 0, rawCallback));

    expect(wrapper.value).toEqual(expect.objectContaining({
      _c: { label: 'first' },
      _wkltId: 'main-thread-ref-callback',
    }));
    expect(wrapper.value).not.toBe(rawCallback);
    expect(wrapper.value._c).toBe(rawCallback._c);
    expect(rawCallback).not.toHaveProperty('_execId');
  });

  it('normalizes empty direct main-thread ref slots to null', () => {
    expect(adaptMTRefAttrSlot(-2, 0, null)).toBeNull();
    expect(adaptMTRefAttrSlot(-2, 0, undefined)).toBeNull();
  });

  it('throws for invalid direct main-thread ref values', () => {
    for (const value of [false, true, 1, 'ref', {}, { _lepusWorkletHash: 'legacy' }, { _wkltId: 1 }]) {
      expect(() => adaptMTRefAttrSlot(-2, 0, value)).toThrow(
        'ElementTemplate main-thread:ref expects a MainThreadRef object or a main-thread function.',
      );
    }
  });

  it('rejects false before it can replace an existing direct main-thread ref', () => {
    const ref = { _wvid: 7 };
    const previousWrapper = adaptMTRefAttrSlot(-2, 0, ref);

    expect(() =>
      adaptMTRefAttrSlot(-2, 0, false, {
        previousPreparedSlots: [previousWrapper],
        previousRawSlots: [ref],
      })
    ).toThrow(
      'ElementTemplate main-thread:ref expects a MainThreadRef object or a main-thread function.',
    );
    expect(expectMTRefPreparedWrapper(previousWrapper).value).toBe(ref);
  });

  it('reuses the previous prepared direct main-thread ref wrapper for the same raw value', () => {
    const ref = { _wvid: 7 };
    const firstWrapper = adaptMTRefAttrSlot(-2, 0, ref);

    expect(adaptMTRefAttrSlot(-2, 0, ref, {
      previousPreparedSlots: [firstWrapper],
      previousRawSlots: [ref],
    })).toBe(firstWrapper);

    expect(adaptMTRefAttrSlot(-2, 0, { _wvid: 7 }, {
      previousPreparedSlots: [firstWrapper],
      previousRawSlots: [ref],
    })).not.toBe(firstWrapper);
  });

  it('skips queued ref effects for templates without attr plans', () => {
    expect(() => {
      queueRefAttributeSlotUpdates('_et_without_backend_attrs', {
        ownerDocument: pageElementTemplateRoot,
        instanceId: -2,
      }, [() => {}]);
    }).not.toThrow();
  });

  it('queues registered ref slot updates from previous and next raw slots', () => {
    const oldRef = vi.fn();
    const newRef = vi.fn();
    setEtAttrPlan('_et_ref', [0, adaptRefAttrSlot]);

    queueRefAttributeSlotUpdates('_et_ref', { ownerDocument: pageElementTemplateRoot, instanceId: -2 }, [oldRef], [
      newRef,
    ]);
    flushPendingRefs();

    expect(oldRef).toHaveBeenCalledWith(null);
    expect(newRef).toHaveBeenCalledWith(expect.objectContaining({
      selector: '[ref=-2-0]',
    }));
  });

  it('queues every ref-bearing attr slot independently', () => {
    const directRef = vi.fn();
    const objectRef = { current: null };
    const spreadRef = vi.fn();
    setEtAttrPlan('_et_multi_ref', [
      0,
      adaptRefAttrSlot,
      1,
      adaptRefAttrSlot,
      2,
      adaptSpreadAttrSlot,
    ]);

    const rawSlots = [directRef, objectRef, { ref: spreadRef }];

    expect(prepareAttributeSlots('_et_multi_ref', -7, rawSlots)).toEqual([
      '-7-0',
      '-7-1',
      { ref: '-7-2' },
    ]);
    queueRefAttributeSlotUpdates(
      '_et_multi_ref',
      { ownerDocument: pageElementTemplateRoot, instanceId: -7 },
      undefined,
      rawSlots,
    );
    flushPendingRefs();

    expect(directRef).toHaveBeenCalledWith(expect.objectContaining({
      selector: '[ref=-7-0]',
    }));
    expect(objectRef.current).toMatchObject({
      selector: '[ref=-7-1]',
    });
    expect(spreadRef).toHaveBeenCalledWith(expect.objectContaining({
      selector: '[ref=-7-2]',
    }));
  });

  it('queues spread ref cleanup without detaching sibling direct refs', () => {
    const directRef = vi.fn();
    const spreadRef = vi.fn();
    setEtAttrPlan('_et_multi_ref', [
      0,
      adaptRefAttrSlot,
      1,
      adaptSpreadAttrSlot,
    ]);

    queueRefAttributeSlotUpdates(
      '_et_multi_ref',
      { ownerDocument: pageElementTemplateRoot, instanceId: -7 },
      [directRef, { ref: spreadRef }],
      [directRef, { ref: undefined }],
    );
    flushPendingRefs();

    expect(directRef).not.toHaveBeenCalled();
    expect(spreadRef).toHaveBeenCalledWith(null);
  });
});
