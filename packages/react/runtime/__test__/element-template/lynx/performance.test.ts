import { resetGlobalCommitContext } from '../../../src/core/commit-context.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Component, createElement, options, render } from 'preact';
import type { ContainerNode } from 'preact';
import { installComponentCompat } from '../../../src/core/component.js';

import {
  BackgroundElementTemplateRoot,
  pageElementTemplateRoot,
} from '../../../src/element-template/background/instance.js';
import { initTimingAPI } from '../../../src/element-template/lynx/performance.js';
import { PerformanceTimingFlags, PipelineOrigins } from '../../../src/core/performance.js';
import { ElementTemplateUpdateOps } from '../../../src/element-template/protocol/opcodes.js';
import { RENDER_COMPONENT } from '../../../src/shared/render-constants.js';
import { ElementTemplateEnvManager } from '../test-utils/debug/envManager.js';

const pageTiming = pageElementTemplateRoot.timing!;

const envManager = new ElementTemplateEnvManager();

let nativeMarkTiming: ReturnType<typeof vi.fn>;
let originalLynx: unknown;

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

beforeEach(() => {
  envManager.resetEnv('background');

  nativeMarkTiming = vi.fn();
  originalLynx = globalThis.lynx;
  globalThis.lynx = {
    ...(originalLynx as object),
    getNativeApp: () => ({ markTiming: nativeMarkTiming }),
  } as typeof lynx;

  globalThis.lynx.performance.__functionCallHistory = [];
  globalThis.lynx.performance._markTiming.mockClear();
  globalThis.lynx.performance._onPipelineStart.mockClear();
  globalThis.lynx.performance._bindPipelineIdWithTimingFlag.mockClear();
});

afterEach(() => {
  pageTiming.resetTimingState();
  pageElementTemplateRoot.patch = [];
  globalThis.lynx = originalLynx as typeof lynx;
});

describe('ElementTemplate performance timing (current api)', () => {
  it('beginPipeline wires pipeline options and markTiming respects needTimestamps', () => {
    pageTiming.beginPipeline(true, PipelineOrigins.reactLynxHydrate, PerformanceTimingFlags.reactLynxHydrate);

    const onStartCalls = globalThis.lynx.performance._onPipelineStart.mock.calls;
    expect(onStartCalls).toHaveLength(1);
    expect(onStartCalls[0]?.[0]).toBe('pipelineID');
    expect(onStartCalls[0]?.[1]).toMatchObject({
      pipelineID: 'pipelineID',
      needTimestamps: true,
      pipelineOrigin: PipelineOrigins.reactLynxHydrate,
      dsl: 'reactLynx',
      stage: 'hydrate',
    });

    const bindCalls = globalThis.lynx.performance._bindPipelineIdWithTimingFlag.mock.calls;
    expect(bindCalls).toHaveLength(1);
    expect(bindCalls[0]).toEqual(['pipelineID', PerformanceTimingFlags.reactLynxHydrate]);

    pageTiming.markTiming('diffVdomStart');
    expect(globalThis.lynx.performance._markTiming.mock.calls).toEqual([
      ['pipelineID', 'diffVdomStart'],
    ]);
  });

  it('markTiming only emits when needTimestamps is true or forced', () => {
    pageTiming.beginPipeline(false, PipelineOrigins.updateTriggeredByBts);

    pageTiming.markTiming('diffVdomStart');
    expect(globalThis.lynx.performance._markTiming).not.toHaveBeenCalled();

    pageTiming.markTiming('diffVdomStart', true);
    expect(globalThis.lynx.performance._markTiming).toHaveBeenCalledWith(
      'pipelineID',
      'diffVdomStart',
    );
  });

  it('does not start ET page timing until an operation is queued', () => {
    initTimingAPI();
    const container = pageElementTemplateRoot.createElement('view');
    pageElementTemplateRoot.patch = [];
    options.__?.({}, container);
    expect(lynx.performance._onPipelineStart).not.toHaveBeenCalled();
    pageElementTemplateRoot.patch = createRawTextOps(1, 'page');
    options.__?.({}, container);
    expect(lynx.performance._onPipelineStart).toHaveBeenCalledTimes(1);
  });

  it('initTimingAPI hooks diff timing when updates are detected', () => {
    initTimingAPI();

    pageElementTemplateRoot.patch = createRawTextOps(1, 'payload');
    options[RENDER_COMPONENT]?.({} as unknown as object, { __P: pageElementTemplateRoot.createElement('view') } as any);

    expect(globalThis.lynx.performance._markTiming).toHaveBeenCalledWith(
      'pipelineID',
      'diffVdomStart',
    );
  });

  it('ignores an independent root while the page has pending changes', () => {
    initTimingAPI();
    const other = new BackgroundElementTemplateRoot();
    pageElementTemplateRoot.patch = createRawTextOps(1, 'page');
    options.__?.({}, {} as any);
    expect(lynx.performance._onPipelineStart).not.toHaveBeenCalled();
    options.__?.({}, other.createElement('view'));
    expect(lynx.performance._onPipelineStart).not.toHaveBeenCalled();
    expect(other.timing).toBeUndefined();
    expect(pageElementTemplateRoot.timing).toBeDefined();
    options.__?.({}, pageElementTemplateRoot.createElement('view'));
    expect(lynx.performance._onPipelineStart).toHaveBeenCalledTimes(1);
  });

  it('initTimingAPI triggers legacy diff start on ROOT hook', () => {
    initTimingAPI();

    pageTiming.markTimingLegacy('updateSetStateTrigger', 'flag');
    pageElementTemplateRoot.patch = createRawTextOps(1, 'payload');

    options.__?.({}, pageElementTemplateRoot.createElement('view'));

    expect(nativeMarkTiming.mock.calls).toEqual([
      ['flag', 'updateSetStateTrigger'],
      ['flag', 'updateDiffVdomStart'],
    ]);
  });

  it('initTimingAPI reuses installed hooks and resets page timing', () => {
    initTimingAPI();
    pageTiming.markTimingLegacy('updateSetStateTrigger', 'stale-flag');

    initTimingAPI();
    nativeMarkTiming.mockClear();
    pageElementTemplateRoot.patch = createRawTextOps(1, 'payload');
    options[RENDER_COMPONENT]?.({} as unknown as object, { __P: pageElementTemplateRoot.createElement('view') } as any);

    expect(nativeMarkTiming).not.toHaveBeenCalled();
    expect(globalThis.lynx.performance._markTiming.mock.calls).toEqual([
      ['pipelineID', 'diffVdomStart'],
    ]);
  });
});

describe('ElementTemplate performance timing (legacy api)', () => {
  it('marks a page constructor synchronously and skips independent class mounts', () => {
    installComponentCompat(pageElementTemplateRoot);
    initTimingAPI();
    const counts: number[] = [];
    class Early extends Component<object, { __lynx_timing_flag: string }> {
      constructor(props: object) {
        super(props);
        this.setState({ __lynx_timing_flag: 'constructor' });
        counts.push(nativeMarkTiming.mock.calls.length);
      }
      override render() {
        return null;
      }
    }
    for (const doc of [new BackgroundElementTemplateRoot(), pageElementTemplateRoot]) {
      render(createElement(Early, null), doc.createElement('view') as unknown as ContainerNode);
    }
    expect(counts).toEqual([0, 1]);
    expect(nativeMarkTiming.mock.calls[0]).toEqual(['constructor', 'updateSetStateTrigger']);
    resetGlobalCommitContext();
  });

  it('markTimingLegacy follows update timing flag flow', () => {
    pageTiming.markTimingLegacy('updateSetStateTrigger', 'flag');
    expect(nativeMarkTiming).toHaveBeenCalledWith('flag', 'updateSetStateTrigger');

    pageTiming.markTimingLegacy('updateDiffVdomStart');
    pageTiming.markTimingLegacy('updateDiffVdomEnd');

    expect(nativeMarkTiming.mock.calls).toEqual([
      ['flag', 'updateSetStateTrigger'],
      ['flag', 'updateDiffVdomStart'],
      ['flag', 'updateDiffVdomEnd'],
    ]);
  });

  it('markTimingLegacy ignores diff end without trigger', () => {
    pageTiming.markTimingLegacy('updateDiffVdomEnd');
    expect(nativeMarkTiming).not.toHaveBeenCalled();
  });

  it('markTimingLegacy ignores diff start without trigger', () => {
    pageTiming.markTimingLegacy('updateDiffVdomStart');
    expect(nativeMarkTiming).not.toHaveBeenCalled();
  });
});
