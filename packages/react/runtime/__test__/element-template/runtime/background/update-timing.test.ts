import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, options, render } from 'preact';

import {
  installElementTemplateCommitHook,
  resetElementTemplateCommitState,
} from '../../../../src/element-template/background/commit-hook.js';
import { root } from '../../../../src/element-template/client/root.js';
import { globalCommitContext } from '../../../../src/core/commit-context.js';
import {
  BackgroundElementTemplateRoot,
  pageElementTemplateRoot,
} from '../../../../src/element-template/background/instance.js';
import { installElementTemplateRenderScopeHooks } from '../../../../src/element-template/background/render-scope.js';
import { installTimingHooks, PipelineOrigins } from '../../../../src/core/performance.js';
import { ElementTemplateUpdateOps } from '../../../../src/element-template/protocol/opcodes.js';
import { ElementTemplateLifecycleConstant } from '../../../../src/element-template/protocol/lifecycle-constant.js';
import {
  parseElementTemplateUpdateEventPayload,
  type ElementTemplateUpdateEventData,
  type ElementTemplateUpdatePatchOptions,
} from '../../../../src/element-template/protocol/update-event.js';
import { __root } from '../../../../src/element-template/runtime/page/root-instance.js';
import {
  __etAttrPlanBundle,
  clearEtAttrPlanMap,
} from '../../../../src/element-template/runtime/template/attr-slot-plan.js';
import { ElementTemplateEnvManager } from '../../test-utils/debug/envManager.js';

interface UpdateEvent {
  flushOptions?: Record<string, unknown>;
}

interface UpdateRuntimeEvent {
  data: unknown;
}

function createRawTextOps(id: number, text: string) {
  return [
    ElementTemplateUpdateOps.createTemplate,
    id,
    '_et_builtin_raw_text',
    null,
    [text],
    [],
    null,
  ];
}

describe('ElementTemplate update timing (background commit)', () => {
  const pageTiming = pageElementTemplateRoot.timing!;
  const envManager = new ElementTemplateEnvManager();
  let updateEvents: UpdateEvent[] = [];
  let updatePatchOptions: Array<ElementTemplateUpdatePatchOptions | undefined> = [];
  let nativeMarkTiming: ReturnType<typeof vi.fn>;
  let originalLynx: typeof lynx;

  beforeAll(() => {
    installTimingHooks();
  });

  const onUpdate = (event: UpdateRuntimeEvent) => {
    const data = event.data as ElementTemplateUpdateEventData;
    updateEvents.push(parseElementTemplateUpdateEventPayload(data) as UpdateEvent);
    updatePatchOptions.push(data.patchOptions);
  };

  beforeEach(() => {
    envManager.resetEnv('background');
    resetElementTemplateCommitState();
    installElementTemplateCommitHook();

    updateEvents = [];
    updatePatchOptions = [];
    nativeMarkTiming = vi.fn();
    originalLynx = globalThis.lynx;
    globalThis.lynx = {
      ...(originalLynx as object),
      getNativeApp: () => ({ markTiming: nativeMarkTiming }),
    } as typeof lynx;

    envManager.switchToMainThread();
    lynx.getJSContext().addEventListener(ElementTemplateLifecycleConstant.update, onUpdate);
    envManager.switchToBackground();

    lynx.performance._markTiming.mockClear();
  });

  afterEach(() => {
    envManager.switchToMainThread();
    lynx.getJSContext().removeEventListener(ElementTemplateLifecycleConstant.update, onUpdate);
    envManager.switchToBackground();

    resetElementTemplateCommitState();
    clearEtAttrPlanMap();
    globalThis.lynx = originalLynx as typeof lynx;
  });

  it('marks diff/pack timings and forwards pipeline options', () => {
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.timing!.beginPipeline(true, PipelineOrigins.updateTriggeredByBts);
    pageElementTemplateRoot.timing!.markTimingLegacy('updateSetStateTrigger', 'flag');

    pageElementTemplateRoot.patch = createRawTextOps(1, 'payload');
    globalCommitContext.flushOptions = { nativeUpdateDataOrder: 9 };

    options.__c?.({} as unknown as object, []);

    envManager.switchToMainThread();
    expect(updateEvents).toHaveLength(1);
    expect(updateEvents[0]?.flushOptions).toMatchObject({
      nativeUpdateDataOrder: 9,
      pipelineOptions: {
        pipelineID: 'pipelineID',
        needTimestamps: true,
        pipelineOrigin: PipelineOrigins.updateTriggeredByBts,
        dsl: 'reactLynx',
        stage: 'update',
      },
    });
    expect(updatePatchOptions[0]).toMatchObject({
      pipelineOptions: {
        pipelineID: 'pipelineID',
        needTimestamps: true,
        pipelineOrigin: PipelineOrigins.updateTriggeredByBts,
        dsl: 'reactLynx',
        stage: 'update',
      },
    });
    envManager.switchToBackground();

    expect(nativeMarkTiming.mock.calls).toEqual([
      ['flag', 'updateSetStateTrigger'],
      ['flag', 'updateDiffVdomEnd'],
    ]);

    expect(lynx.performance._markTiming.mock.calls).toEqual([
      ['pipelineID', 'diffVdomEnd'],
      ['pipelineID', 'packChangesStart'],
      ['pipelineID', 'packChangesEnd'],
    ]);
  });

  it('does not consume a previous environment timing flag during commit', () => {
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.timing!.markTimingLegacy('updateSetStateTrigger', 'stale-flag');

    envManager.resetEnv('background');
    nativeMarkTiming.mockClear();
    pageElementTemplateRoot.patch = createRawTextOps(1, 'payload');

    options.__c?.({} as unknown as object, []);

    envManager.switchToMainThread();
    expect(updateEvents).toHaveLength(1);
    expect(nativeMarkTiming).not.toHaveBeenCalled();
  });

  it('sets needTimestamps on static direct __lynx_timing_flag creation only', () => {
    const plans = __etAttrPlanBundle('__Card__');
    plans['et_static_timing'] = 'T';

    render(createElement('__Card__:et_static_timing', { attributeSlots: ['v1'] }), __root as never);
    pageElementTemplateRoot.hydrated = true;
    (__root.firstChild as { markMaterializedByHydration(): void }).markMaterializedByHydration();
    pageElementTemplateRoot.takePatch();
    updatePatchOptions.length = 0;

    // Updating another attribute on an already-materialized node keeps needTimestamps=false.
    render(createElement('__Card__:et_static_timing', { attributeSlots: ['v2'] }), __root as never);
    envManager.switchToMainThread();
    expect(updatePatchOptions).toHaveLength(1);
    expect(updatePatchOptions[0]?.pipelineOptions?.needTimestamps).toBe(false);
    envManager.switchToBackground();

    // Mounting a new instance with static __lynx_timing_flag flips needTimestamps=true.
    updatePatchOptions.length = 0;
    render(
      createElement('__Card__:et_container', null, createElement('__Card__:et_static_timing', null)),
      __root as never,
    );
    envManager.switchToMainThread();
    expect(updatePatchOptions).toHaveLength(1);
    expect(updatePatchOptions[0]?.pipelineOptions?.needTimestamps).toBe(true);
    envManager.switchToBackground();
  });

  it('sets needTimestamps when dynamic direct __lynx_timing_flag mounts or changes', () => {
    const plans = __etAttrPlanBundle('__Card__');
    plans['et_dynamic_timing'] = 't0';

    render(createElement('__Card__:et_dynamic_timing', { attributeSlots: [undefined, 'a'] }), __root as never);
    pageElementTemplateRoot.hydrated = true;
    (__root.firstChild as { markMaterializedByHydration(): void }).markMaterializedByHydration();
    pageElementTemplateRoot.takePatch();
    updatePatchOptions.length = 0;

    // Changing only an unrelated slot while flag stays undefined keeps needTimestamps=false.
    render(createElement('__Card__:et_dynamic_timing', { attributeSlots: [null, 'b'] }), __root as never);
    envManager.switchToMainThread();
    expect(updatePatchOptions).toHaveLength(1);
    expect(updatePatchOptions[0]?.pipelineOptions?.needTimestamps).toBe(false);
    envManager.switchToBackground();

    // Setting a non-null timing flag flips needTimestamps=true.
    updatePatchOptions.length = 0;
    render(
      createElement('__Card__:et_dynamic_timing', { attributeSlots: ['__lynx_timing_actual_fmp', 'b'] }),
      __root as never,
    );
    envManager.switchToMainThread();
    expect(updatePatchOptions).toHaveLength(1);
    expect(updatePatchOptions[0]?.pipelineOptions?.needTimestamps).toBe(true);
    envManager.switchToBackground();

    // Keeping the same timing flag while updating another slot keeps needTimestamps=false.
    updatePatchOptions.length = 0;
    render(
      createElement('__Card__:et_dynamic_timing', { attributeSlots: ['__lynx_timing_actual_fmp', 'c'] }),
      __root as never,
    );
    envManager.switchToMainThread();
    expect(updatePatchOptions).toHaveLength(1);
    expect(updatePatchOptions[0]?.pipelineOptions?.needTimestamps).toBe(false);
    envManager.switchToBackground();
  });

  it('sets needTimestamps when spread __lynx_timing_flag mounts or changes and clears no-op pipelines', () => {
    const plans = __etAttrPlanBundle('__Card__');
    plans['et_spread_timing'] = 's0';

    render(createElement('__Card__:et_wrapper', null), __root as never);
    pageElementTemplateRoot.hydrated = true;
    (__root.firstChild as { markMaterializedByHydration(): void }).markMaterializedByHydration();
    pageElementTemplateRoot.takePatch();
    updatePatchOptions.length = 0;

    // A hydrated no-op commit must clear page timing pipeline instead of leaking it.
    render(createElement('__Card__:et_wrapper', null), __root as never);
    expect(pageTiming.pipeline).toBeUndefined();
    expect(updatePatchOptions).toHaveLength(0);

    // Mounting a spread node with __lynx_timing_flag flips needTimestamps=true.
    render(
      createElement(
        '__Card__:et_wrapper',
        null,
        createElement('__Card__:et_spread_timing', {
          attributeSlots: [{ xxx: 1, __lynx_timing_flag: '__lynx_timing_actual_fmp' }],
        }),
      ),
      __root as never,
    );
    envManager.switchToMainThread();
    expect(updatePatchOptions).toHaveLength(1);
    expect(updatePatchOptions[0]?.pipelineOptions?.needTimestamps).toBe(true);
    envManager.switchToBackground();

    // Updating another spread prop while __lynx_timing_flag stays identical keeps needTimestamps=false.
    updatePatchOptions.length = 0;
    render(
      createElement(
        '__Card__:et_wrapper',
        null,
        createElement('__Card__:et_spread_timing', {
          attributeSlots: [{ xxx: 2, __lynx_timing_flag: '__lynx_timing_actual_fmp' }],
        }),
      ),
      __root as never,
    );
    envManager.switchToMainThread();
    expect(updatePatchOptions).toHaveLength(1);
    expect(updatePatchOptions[0]?.pipelineOptions?.needTimestamps).toBe(false);
    envManager.switchToBackground();

    // Changing __lynx_timing_flag in spread flips needTimestamps=true.
    updatePatchOptions.length = 0;
    render(
      createElement(
        '__Card__:et_wrapper',
        null,
        createElement('__Card__:et_spread_timing', {
          attributeSlots: [{ xxx: 2, __lynx_timing_flag: 'next_flag' }],
        }),
      ),
      __root as never,
    );
    envManager.switchToMainThread();
    expect(updatePatchOptions).toHaveLength(1);
    expect(updatePatchOptions[0]?.pipelineOptions?.needTimestamps).toBe(true);
    envManager.switchToBackground();
  });

  it('sets needTimestamps on cross-commit re-materialization for dynamic and spread timing flags and cleans up thrown renders', async () => {
    installElementTemplateRenderScopeHooks();
    const plans = __etAttrPlanBundle('__Card__');
    plans['et_remount_dynamic'] = 'e0,t1';
    plans['et_remount_spread'] = 's0';

    pageElementTemplateRoot.hydrated = true;

    // Fresh dynamic mount with non-null timing flag flips needTimestamps=true; null keeps false.
    const container = pageElementTemplateRoot.createElement('__Card__:et_box');
    (__root as { appendChild(child: unknown): void }).appendChild(container);
    pageElementTemplateRoot.takePatch();

    // Creating a plain template with no attr plan leaves needTimestamps=false.
    const plainChild = pageElementTemplateRoot.createElement('__Card__:et_plain_no_plan');
    pageTiming.beginPipeline(false, PipelineOrigins.updateTriggeredByBts);
    container.appendChild(plainChild);
    expect(pageTiming.pipeline?.needTimestamps).toBe(false);
    pageTiming.clearPipeline();

    // Independent roots without timing leave the page pipeline untouched.
    const otherDoc = new BackgroundElementTemplateRoot();
    otherDoc.hydrated = true;
    const otherContainer = otherDoc.createElement('__Card__:et_box');
    otherContainer.markMaterializedByHydration();
    const otherFlag = otherDoc.createElement('__Card__:et_remount_dynamic');
    pageTiming.beginPipeline(false, PipelineOrigins.updateTriggeredByBts);
    otherFlag.setAttribute('attributeSlots', [vi.fn(), '__lynx_timing_actual_fmp']);
    otherContainer.appendChild(otherFlag);
    expect(pageTiming.pipeline?.needTimestamps).toBe(false);
    pageTiming.clearPipeline();

    // Ref-only hydrated commit clears page timing pipeline before running ref callbacks.
    plans['et_ref_only'] = 'r0';
    let pipelineInsideRefCallback: unknown = 'not-called';
    const refA = vi.fn();
    const refB = vi.fn(() => {
      pipelineInsideRefCallback = pageTiming.pipeline;
    });
    render(createElement('__Card__:et_ref_only', { attributeSlots: [refA] }), __root as never);
    pageElementTemplateRoot.takePatch();
    render(createElement('__Card__:et_ref_only', { attributeSlots: [refB] }), __root as never);
    expect(refB).toHaveBeenCalledTimes(1);
    expect(pipelineInsideRefCallback).toBeUndefined();

    const dynNull = pageElementTemplateRoot.createElement('__Card__:et_remount_dynamic');
    dynNull.setAttribute('attributeSlots', [vi.fn(), null]);
    pageTiming.beginPipeline(false, PipelineOrigins.updateTriggeredByBts);
    container.appendChild(dynNull);
    expect(pageTiming.pipeline?.needTimestamps).toBe(false);
    pageTiming.clearPipeline();

    const dynFlag = pageElementTemplateRoot.createElement('__Card__:et_remount_dynamic');
    dynFlag.setAttribute('attributeSlots', [vi.fn(), '__lynx_timing_actual_fmp']);
    pageTiming.beginPipeline(false, PipelineOrigins.updateTriggeredByBts);
    container.appendChild(dynFlag);
    expect(pageTiming.pipeline?.needTimestamps).toBe(true);
    pageTiming.clearPipeline();

    // Cross-commit detach + re-attach re-materializes with the existing dynamic timing flag.
    container.removeChild(dynFlag);
    container.removeChild(dynNull);
    pageTiming.beginPipeline(false, PipelineOrigins.updateTriggeredByBts);
    container.appendChild(dynNull);
    expect(pageTiming.pipeline?.needTimestamps).toBe(false);
    container.appendChild(dynFlag);
    expect(pageTiming.pipeline?.needTimestamps).toBe(true);
    pageTiming.clearPipeline();

    // Same cross-commit re-materialization for spread timing flags.
    const spreadPlain = pageElementTemplateRoot.createElement('__Card__:et_remount_spread');
    spreadPlain.setAttribute('attributeSlots', [{ xxx: 1 }]);
    const spreadFlag = pageElementTemplateRoot.createElement('__Card__:et_remount_spread');
    spreadFlag.setAttribute('attributeSlots', [{ __lynx_timing_flag: '__lynx_timing_actual_fmp' }]);
    container.appendChild(spreadPlain);
    container.appendChild(spreadFlag);
    container.removeChild(spreadPlain);
    container.removeChild(spreadFlag);
    pageTiming.beginPipeline(false, PipelineOrigins.updateTriggeredByBts);
    container.appendChild(spreadPlain);
    expect(pageTiming.pipeline?.needTimestamps).toBe(false);
    container.appendChild(spreadFlag);
    expect(pageTiming.pipeline?.needTimestamps).toBe(true);
    pageTiming.clearPipeline();

    // Clearing or discarding a timing flag on an unmaterialized node must not poison needTimestamps.
    const unmountedDynamic = pageElementTemplateRoot.createElement('__Card__:et_remount_dynamic');
    const unmountedSpread = pageElementTemplateRoot.createElement('__Card__:et_remount_spread');
    pageTiming.beginPipeline(false, PipelineOrigins.updateTriggeredByBts);
    unmountedDynamic.setAttribute('attributeSlots', [vi.fn(), '__lynx_timing_actual_fmp']);
    unmountedDynamic.setAttribute('attributeSlots', [vi.fn(), null]);
    unmountedSpread.setAttribute('attributeSlots', [{ __lynx_timing_flag: '__lynx_timing_actual_fmp' }]);
    unmountedSpread.setAttribute('attributeSlots', [{ xxx: 1 }]);
    expect(pageTiming.pipeline?.needTimestamps).toBe(false);
    container.appendChild(unmountedDynamic);
    container.appendChild(unmountedSpread);
    expect(pageTiming.pipeline?.needTimestamps).toBe(false);
    pageTiming.clearPipeline();

    // Cross-commit re-materialization for typed <list> host timing flags.
    const plainList = pageElementTemplateRoot.createElement('list');
    plainList.setAttribute('attributes', { 'list-type': 'single' });
    const timingList = pageElementTemplateRoot.createElement('list');
    timingList.setAttribute('attributes', {
      'list-type': 'single',
      __lynx_timing_flag: '__lynx_timing_actual_fmp',
    });
    container.appendChild(plainList);
    container.appendChild(timingList);
    container.removeChild(plainList);
    container.removeChild(timingList);
    pageTiming.beginPipeline(false, PipelineOrigins.updateTriggeredByBts);
    container.appendChild(plainList);
    expect(pageTiming.pipeline?.needTimestamps).toBe(false);
    container.appendChild(timingList);
    expect(pageTiming.pipeline?.needTimestamps).toBe(true);
    pageTiming.clearPipeline();

    // An uncommitted throwing render via root.render clears page timing pipeline synchronously.
    function Thrower() {
      throw new Error('render boom');
    }
    expect(() => root.render(createElement(Thrower, null))).toThrow('render boom');
    expect(pageTiming.pipeline).toBeUndefined();

    // Direct Preact render throws still clear page timing pipeline on microtask cleanup.
    expect(() => render(createElement(Thrower, null), __root as never)).toThrow('render boom');
    expect(pageTiming.pipeline).toBeDefined();
    await Promise.resolve();
    expect(pageTiming.pipeline).toBeUndefined();
  });
});
