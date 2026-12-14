import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkletEvents } from '@lynx-js/react/worklet-runtime/bindings';
import { options, render } from 'preact';
import type { ContainerNode } from 'preact';
import {
  createBackgroundElementTemplateRoot,
  destroyBackgroundElementTemplateRoot,
} from '../../../../src/element-template/background/root.js';
import { commitPage } from '../../test-utils/debug/commit.js';
import { Component, createElement } from 'preact/compat';

import { MainThreadRef, clearMainThreadRefLastIdForTesting } from '../../../../src/core/main-thread-ref.js';
import { takeMainThreadRefInitValuePatch } from '../../../../src/core/main-thread-ref-init-value.js';
import { clearMtsConfigCacheForTesting } from '../../../../src/core/mts-capability.js';
import { getReloadVersion } from '../../../../src/core/reload-version.js';
import * as elementTemplateAlog from '../../../../src/element-template/debug/alog.js';
import {
  installElementTemplateCommitHook,
  resetElementTemplateCommitState,
  scheduleElementTemplateRemovedSubtreeCleanup,
  uninstallElementTemplateCommitHookForTesting,
} from '../../../../src/element-template/background/commit-hook.js';
import { destroyElementTemplateBackgroundRuntime } from '../../../../src/element-template/background/destroy.js';
import {
  installElementTemplateHydrationListener,
  resetElementTemplateHydrationListener,
} from '../../../../src/element-template/background/hydration-listener.js';
import {
  BackgroundElementTemplateInstance,
  pageElementTemplateRoot,
} from '../../../../src/element-template/background/instance.js';
import { backgroundElementTemplateInstanceManager } from '../../../../src/element-template/background/manager.js';
import { ElementTemplateUpdateOps } from '../../../../src/element-template/protocol/opcodes.js';
import { ElementTemplateLifecycleConstant } from '../../../../src/element-template/protocol/lifecycle-constant.js';
import { parseElementTemplateUpdateEventPayload } from '../../../../src/element-template/protocol/update-event.js';
import { PipelineOrigins } from '../../../../src/core/performance.js';
import { pageTiming } from '../../../../src/element-template/lynx/performance.js';
import {
  enqueueDelayedRunOnMainThreadData,
  takeDelayedRunOnMainThreadData,
} from '../../../../src/core/thread-function-call/main-thread.js';
import {
  onFunctionCall,
  resetFunctionCallReturnListener,
} from '../../../../src/core/thread-function-call/return-value.js';
import {
  InitDataConsumer,
  InitDataProvider,
  root,
  useInitData,
  useInitDataChanged,
  withInitDataInState,
} from '../../../../src/element-template/index.js';
import { ElementTemplateEnvManager } from '../../test-utils/debug/envManager.js';
import { clearRefState, queueRefAttrUpdate } from '../../../../src/element-template/prop-adapters/ref.js';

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

type DataChangeListener = (...args: unknown[]) => void;

function installDataChangeHarness() {
  const scheduledRenders: Array<() => void> = [];
  const previousDebounce = options.debounceRendering;
  options.debounceRendering = (cb) => {
    scheduledRenders.push(cb);
  };

  const listeners = new Set<DataChangeListener>();
  const emitter = {
    addListener: vi.fn((eventName: string, listener: DataChangeListener) => {
      if (eventName === 'onDataChanged') {
        listeners.add(listener);
      }
    }),
    removeListener: vi.fn((eventName: string, listener: DataChangeListener) => {
      if (eventName === 'onDataChanged') {
        listeners.delete(listener);
      }
    }),
  };
  const originalGetJSModule = lynx.getJSModule;
  const app = lynx.getApp() as { GlobalEventEmitter?: unknown };
  const originalAppEmitter = app.GlobalEventEmitter;
  app.GlobalEventEmitter = emitter;
  lynx.getJSModule = ((moduleName: string) => {
    if (moduleName === 'GlobalEventEmitter') {
      return emitter;
    }
    return originalGetJSModule?.(moduleName);
  }) as typeof lynx.getJSModule;

  return {
    listeners,
    emitDataChanged(...args: unknown[]) {
      for (const listener of [...listeners]) {
        listener(...args);
      }
    },
    flushScheduledRenders() {
      while (scheduledRenders.length > 0) {
        scheduledRenders.shift()?.();
      }
    },
    restore() {
      options.debounceRendering = previousDebounce;
      app.GlobalEventEmitter = originalAppEmitter;
      lynx.getJSModule = originalGetJSModule;
    },
  };
}

describe('ElementTemplate commit hook', () => {
  const envManager = new ElementTemplateEnvManager();
  let updateEvents: unknown[] = [];
  let originalLynxSdkVersion: string | undefined;

  const onUpdate = (event: { data: unknown }) => {
    updateEvents.push(parseElementTemplateUpdateEventPayload(event.data));
  };

  beforeEach(() => {
    originalLynxSdkVersion = SystemInfo.lynxSdkVersion;
    resetElementTemplateCommitState();
    backgroundElementTemplateInstanceManager.clear();
    backgroundElementTemplateInstanceManager.nextId = 0;
    clearRefState();
    SystemInfo.lynxSdkVersion = '4.0';
    clearMainThreadRefLastIdForTesting();
    clearMtsConfigCacheForTesting();
    takeMainThreadRefInitValuePatch();
    updateEvents = [];
    envManager.resetEnv('background');
    installElementTemplateCommitHook();

    envManager.switchToMainThread();
    lynx.getJSContext().addEventListener(ElementTemplateLifecycleConstant.update, onUpdate);
    envManager.switchToBackground();
  });

  afterEach(() => {
    globalThis.__ALOG__ = true;
    envManager.switchToMainThread();
    lynx.getJSContext().removeEventListener(ElementTemplateLifecycleConstant.update, onUpdate);
    envManager.switchToBackground();
    resetElementTemplateHydrationListener();
    resetElementTemplateCommitState();
    clearRefState();
    takeMainThreadRefInitValuePatch();
    takeDelayedRunOnMainThreadData();
    resetFunctionCallReturnListener();
    SystemInfo.lynxSdkVersion = originalLynxSdkVersion;
    clearMtsConfigCacheForTesting();
  });

  it('dispatches update after commit when hydrated', () => {
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = createRawTextOps(1, 'hello');
    pageElementTemplateRoot.commit.flushOptions = { nativeUpdateDataOrder: 7 };

    commitPage();

    envManager.switchToMainThread();
    expect(updateEvents).toHaveLength(1);
    expect(updateEvents[0]).toEqual({
      ops: createRawTextOps(1, 'hello'),
      flushOptions: { nativeUpdateDataOrder: 7 },
      flowIds: undefined,
      reloadVersion: getReloadVersion(),
    });
    envManager.switchToBackground();
    expect(pageElementTemplateRoot.patch).toEqual([]);
  });

  it('dispatches flush-only update after commit when hydrated', () => {
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.commit.flushOptions = { triggerDataUpdated: true };

    commitPage();

    envManager.switchToMainThread();
    expect(updateEvents).toHaveLength(1);
    expect(updateEvents[0]).toEqual({
      ops: [],
      flushOptions: { triggerDataUpdated: true, emptyPatch: true },
      flowIds: undefined,
      reloadVersion: getReloadVersion(),
    });
    envManager.switchToBackground();
    expect(pageElementTemplateRoot.commit.flushOptions).toEqual({});

    commitPage();
    envManager.switchToMainThread();
    expect(updateEvents).toHaveLength(1);
    envManager.switchToBackground();
  });

  it('dispatches delayed-only runOnMainThread payload after commit when hydrated', () => {
    const worklet = { _wkltId: 'delayed-commit-main-thread-function' };
    const delayedData = {
      worklet,
      params: ['from-commit'],
      resolveId: 1,
    };
    pageElementTemplateRoot.hydrated = true;
    enqueueDelayedRunOnMainThreadData(delayedData);

    commitPage();

    envManager.switchToMainThread();
    expect(updateEvents).toEqual([
      {
        ops: [],
        flushOptions: {},
        flowIds: undefined,
        reloadVersion: getReloadVersion(),
        delayedRunOnMainThreadData: [delayedData],
      },
    ]);
    envManager.switchToBackground();
    expect(takeDelayedRunOnMainThreadData()).toEqual([]);
  });

  it.each([false, true])('dispatches ref initialization separately (hydrated: %s)', (hydrated) => {
    if (hydrated) pageElementTemplateRoot.hydrated = true;
    const dispatch = vi.spyOn(lynx.getCoreContext(), 'dispatchEvent');
    new MainThreadRef('commit-init');

    commitPage();

    expect(dispatch).toHaveBeenCalledExactlyOnceWith({
      type: ElementTemplateLifecycleConstant.updateMTRefInitValue,
      data: JSON.stringify([[1, 'commit-init']]),
    });
    expect(takeMainThreadRefInitValuePatch()).toEqual([]);
    envManager.switchToMainThread();
    expect(updateEvents).toEqual([]);
    envManager.switchToBackground();
  });

  it.each(['update', 'ref', 'circular-ref', 'dispatch'])(
    'cleans commit state when %s fails and allows the next commit',
    (failure) => {
      vi.useFakeTimers();
      globalThis.__ALOG__ = false;
      const serializeError = new Error('update serialization failed');
      const dispatch = vi.spyOn(lynx.getCoreContext(), 'dispatchEvent');
      const throwingValue = {
        toJSON() {
          throw serializeError;
        },
      } as unknown as string;
      const circularValue: { self?: unknown } = {};
      circularValue.self = circularValue;
      new MainThreadRef(
        failure === 'ref' ? throwingValue : failure === 'circular-ref' ? circularValue : 'survives-ui-serialization',
      );
      if (failure === 'dispatch') {
        dispatch.mockImplementationOnce(() => {
          throw serializeError;
        });
      }
      const ref = vi.fn();
      const removedRoot = new BackgroundElementTemplateInstance('removed');
      const removeEventListener = vi.spyOn(lynx.getCoreContext(), 'removeEventListener');

      try {
        pageElementTemplateRoot.hydrated = true;
        queueRefAttrUpdate(null, ref, { ownerDocument: pageElementTemplateRoot, instanceId: -2 }, 0);
        pageElementTemplateRoot.removals.add(removedRoot);
        pageElementTemplateRoot.patch = createRawTextOps(1, failure === 'update' ? throwingValue : 'failed');
        enqueueDelayedRunOnMainThreadData({
          worklet: { _wkltId: 'failed-serialize-main-thread-function' },
          params: [],
          resolveId: onFunctionCall(vi.fn()),
        });

        expect(() => commitPage()).toThrow(
          failure === 'circular-ref' ? TypeError : serializeError,
        );
        if (failure === 'update' || failure === 'dispatch') {
          expect(dispatch).toHaveBeenCalledExactlyOnceWith({
            type: ElementTemplateLifecycleConstant.updateMTRefInitValue,
            data: JSON.stringify([[1, 'survives-ui-serialization']]),
          });
        } else {
          expect(dispatch).not.toHaveBeenCalled();
        }
        expect(takeMainThreadRefInitValuePatch()).toEqual([]);
        expect(takeDelayedRunOnMainThreadData()).toEqual([]);
        expect(removeEventListener).toHaveBeenCalledWith(WorkletEvents.FunctionCallRet, expect.any(Function));
        expect(pageElementTemplateRoot.patch).toEqual([]);
        expect([...pageElementTemplateRoot.removals]).toEqual([]);

        dispatch.mockClear();
        new MainThreadRef('next-ref');
        pageElementTemplateRoot.patch = createRawTextOps(2, 'next-commit');
        commitPage();
        expect(ref).not.toHaveBeenCalled();
        expect(dispatch.mock.calls.map(([event]) => event.type)).toEqual([
          ElementTemplateLifecycleConstant.updateMTRefInitValue,
          ElementTemplateLifecycleConstant.update,
        ]);
        expect(dispatch.mock.calls[0]![0].data).toBe(JSON.stringify([[2, 'next-ref']]));
        expect(parseElementTemplateUpdateEventPayload(dispatch.mock.calls[1]![0].data)).toMatchObject({
          ops: createRawTextOps(2, 'next-commit'),
        });
        expect(parseElementTemplateUpdateEventPayload(dispatch.mock.calls[1]![0].data).delayedRunOnMainThreadData)
          .toBeUndefined();

        vi.advanceTimersByTime(10000);
        expect(backgroundElementTemplateInstanceManager.get(removedRoot.instanceId)).toBeUndefined();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('cleans a failed ref initialization commit before hydration', () => {
    const circularValue: { self?: unknown } = {};
    circularValue.self = circularValue;
    new MainThreadRef(circularValue);
    const ref = vi.fn();
    queueRefAttrUpdate(null, ref, { ownerDocument: pageElementTemplateRoot, instanceId: -2 }, 0);
    pageElementTemplateRoot.patch = createRawTextOps(1, 'failed');
    enqueueDelayedRunOnMainThreadData({
      worklet: { _wkltId: 'failed-ref-init' },
      params: [],
      resolveId: onFunctionCall(vi.fn()),
    });
    const removeEventListener = vi.spyOn(lynx.getCoreContext(), 'removeEventListener');

    expect(() => commitPage()).toThrow(TypeError);
    expect(pageElementTemplateRoot.patch).toEqual([]);
    expect(takeDelayedRunOnMainThreadData()).toEqual([]);
    expect(removeEventListener).toHaveBeenCalledWith(WorkletEvents.FunctionCallRet, expect.any(Function));
    commitPage();
    expect(ref).not.toHaveBeenCalled();
  });

  it('attributes init data subscriptions to the independent document even after a page render', () => {
    const dataChange = installDataChangeHarness();
    const independent = createBackgroundElementTemplateRoot({ dispatchPatch: vi.fn() });
    function Subscriber() {
      useInitData();
      return null;
    }
    try {
      lynx.__initData = { msg: 'before' };
      render(createElement(Subscriber, null), independent as unknown as ContainerNode);
      root.render(createElement('view'));
      lynx.__initData = { msg: 'after' };
      dataChange.emitDataChanged();
      expect(independent.ownerDocument.commit.flushOptions.triggerDataUpdated).toBe(true);
      expect(pageElementTemplateRoot.commit.flushOptions.triggerDataUpdated).toBeUndefined();
      dataChange.flushScheduledRenders();
    } finally {
      destroyBackgroundElementTemplateRoot(independent);
      dataChange.restore();
    }
  });

  it('dispatches triggerDataUpdated when useInitData observes a data change', () => {
    const dataChange = installDataChangeHarness();

    try {
      function App() {
        useInitData();
        return createElement('view');
      }

      lynx.__initData = { msg: 'before' };
      root.render(createElement(App, null));
      expect(dataChange.listeners.size).toBe(1);

      pageElementTemplateRoot.hydrated = true;
      lynx.__initData = { msg: 'after' };
      dataChange.emitDataChanged();
      dataChange.flushScheduledRenders();

      envManager.switchToMainThread();
      expect(updateEvents).toHaveLength(1);
      expect(updateEvents[0]).toMatchObject({
        ops: [],
        flushOptions: { triggerDataUpdated: true },
      });
    } finally {
      dataChange.restore();
    }
  });

  it('dispatches triggerDataUpdated when InitDataProvider observes a data change', () => {
    const dataChange = installDataChangeHarness();
    const renderedMessages: unknown[] = [];

    try {
      function App() {
        return createElement(
          InitDataProvider,
          null,
          createElement(InitDataConsumer, null, (initData: { msg?: string }) => {
            renderedMessages.push(initData.msg);
            return createElement('view');
          }),
        );
      }

      lynx.__initData = { msg: 'before' };
      root.render(createElement(App, null));
      expect(dataChange.listeners.size).toBe(1);
      expect(renderedMessages).toEqual(['before']);

      pageElementTemplateRoot.hydrated = true;
      lynx.__initData = { msg: 'after' };
      dataChange.emitDataChanged();
      dataChange.flushScheduledRenders();

      expect(renderedMessages).toContain('after');
      envManager.switchToMainThread();
      expect(updateEvents).toHaveLength(1);
      expect(updateEvents[0]).toMatchObject({
        ops: [],
        flushOptions: { triggerDataUpdated: true },
      });
    } finally {
      dataChange.restore();
    }
  });

  it('notifies useInitDataChanged listeners through aliased ET hooks', () => {
    const dataChange = installDataChangeHarness();
    const onChanged = vi.fn();

    try {
      function App() {
        useInitDataChanged(onChanged);
        return createElement('view');
      }

      root.render(createElement(App, null));
      expect(dataChange.listeners.size).toBe(1);

      dataChange.emitDataChanged({ msg: 'after' });

      expect(onChanged).toHaveBeenCalledTimes(1);
      expect(onChanged).toHaveBeenCalledWith({ msg: 'after' });
    } finally {
      dataChange.restore();
    }
  });

  it('dispatches triggerDataUpdated when withInitDataInState observes a data change', () => {
    const dataChange = installDataChangeHarness();

    try {
      class App extends Component<Record<string, never>, { msg?: string }> {
        override render() {
          return createElement('view');
        }
      }
      const WrappedApp = withInitDataInState(App);

      lynx.__initData = { msg: 'before' };
      root.render(createElement(WrappedApp, null));
      expect(dataChange.listeners.size).toBe(1);

      pageElementTemplateRoot.hydrated = true;
      dataChange.emitDataChanged({ msg: 'after' });
      dataChange.flushScheduledRenders();

      envManager.switchToMainThread();
      expect(updateEvents).toHaveLength(1);
      expect(updateEvents[0]).toMatchObject({
        ops: [],
        flushOptions: { triggerDataUpdated: true },
      });
    } finally {
      dataChange.restore();
    }
  });

  it('dispatches one data-updated payload for multiple initData readers', () => {
    const dataChange = installDataChangeHarness();
    let first: unknown;
    let second: unknown;
    let consumed: unknown;

    try {
      function App() {
        first = useInitData();
        second = useInitData();
        return createElement(
          InitDataProvider,
          null,
          createElement(InitDataConsumer, null, (initData: { msg?: string }) => {
            consumed = initData;
            return createElement('view');
          }),
        );
      }

      lynx.__initData = { msg: 'before' };
      root.render(createElement(App, null));
      expect(first).toEqual({ msg: 'before' });
      expect(second).toEqual({ msg: 'before' });
      expect(consumed).toEqual({ msg: 'before' });

      pageElementTemplateRoot.hydrated = true;
      lynx.__initData = { msg: 'after' };
      dataChange.emitDataChanged();
      dataChange.flushScheduledRenders();

      expect(first).toEqual({ msg: 'after' });
      expect(second).toEqual({ msg: 'after' });
      expect(consumed).toEqual({ msg: 'after' });
      envManager.switchToMainThread();
      expect(updateEvents).toHaveLength(1);
      expect(updateEvents[0]).toMatchObject({
        ops: [],
        flushOptions: { triggerDataUpdated: true },
      });
    } finally {
      dataChange.restore();
    }
  });

  it('skips dispatch before hydration', () => {
    pageElementTemplateRoot.patch = createRawTextOps(1, 'hello');

    commitPage();

    envManager.switchToMainThread();
    expect(updateEvents).toHaveLength(0);
  });

  it('does not leak pre-hydration patches into later commits', () => {
    installElementTemplateHydrationListener();

    pageElementTemplateRoot.patch = createRawTextOps(1, 'before');
    pageElementTemplateRoot.commit.flushOptions = { nativeUpdateDataOrder: 1 };

    envManager.switchToMainThread();
    lynx.getJSContext().dispatchEvent({
      type: ElementTemplateLifecycleConstant.hydrate,
      data: {
        page: {
          tag: 'page',
          attributes: null,
          childSlots: [[]],
          uid: 0,
        },
        reloadVersion: getReloadVersion(),
      },
    });
    envManager.switchToBackground();

    pageElementTemplateRoot.patch.push(...createRawTextOps(1, 'after'));
    pageElementTemplateRoot.commit.flushOptions = { nativeUpdateDataOrder: 2 };

    commitPage();

    envManager.switchToMainThread();
    expect(updateEvents).toHaveLength(2);
    expect(updateEvents[0]).toMatchObject({
      ops: [],
      flushOptions: {
        pipelineOptions: {
          pipelineID: 'pipelineID',
          needTimestamps: true,
          pipelineOrigin: PipelineOrigins.reactLynxHydrate,
          dsl: 'reactLynx',
          stage: 'hydrate',
        },
      },
      isHydration: true,
    });
    expect(updateEvents[1]).toMatchObject({
      ops: createRawTextOps(1, 'after'),
      flushOptions: {
        nativeUpdateDataOrder: 2,
      },
    });
    expect(updateEvents[1]?.flushOptions.pipelineOptions).toBeUndefined();
    expect(lynx.performance._markTiming.mock.calls).toEqual([
      ['pipelineID', 'hydrateParseSnapshotStart'],
      ['pipelineID', 'hydrateParseSnapshotEnd'],
      ['pipelineID', 'diffVdomStart'],
      ['pipelineID', 'diffVdomEnd'],
      ['pipelineID', 'packChangesStart'],
      ['pipelineID', 'packChangesEnd'],
    ]);
    envManager.switchToBackground();
  });

  it('logs post-hydration update commits when alog is enabled', () => {
    const alog = console.alog as unknown as { mock: { calls: unknown[][] }; mockClear(): void };
    alog.mockClear();

    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = createRawTextOps(1, 'hello');
    pageElementTemplateRoot.commit.flushOptions = { nativeUpdateDataOrder: 7 };
    pageElementTemplateRoot.commit.flowIds = [101, 202];

    commitPage();

    const output = alog.mock.calls.map(args => String(args[0])).join('\n');
    expect(output).toContain('[ReactLynxDebug] ElementTemplate BTS -> MTS update');
    expect(output).toContain('createTemplate');
    expect(output).toContain('nativeUpdateDataOrder');
    expect(output).toContain('101');
  });

  it('does not format update commit alog when alog is disabled', () => {
    globalThis.__ALOG__ = false;
    const alog = console.alog as unknown as { mock: { calls: unknown[][] }; mockClear(): void };
    alog.mockClear();
    const formatSpy = vi.spyOn(elementTemplateAlog, 'formatElementTemplateUpdateCommands');

    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = createRawTextOps(1, 'hello');
    pageElementTemplateRoot.commit.flushOptions = { nativeUpdateDataOrder: 7 };

    commitPage();

    expect(formatSpy).not.toHaveBeenCalled();
    expect(alog.mock.calls).toHaveLength(0);
  });

  it('schedules delayed cleanup from the current commit non-payload state', () => {
    vi.useFakeTimers();
    try {
      pageElementTemplateRoot.hydrated = true;
      const root = new BackgroundElementTemplateInstance('root');
      pageElementTemplateRoot.removals.add(root);
      pageElementTemplateRoot.patch = createRawTextOps(1, 'flush');

      commitPage();
      envManager.switchToMainThread();
      expect(updateEvents).toEqual([{
        ops: createRawTextOps(1, 'flush'),
        flushOptions: {},
        reloadVersion: getReloadVersion(),
      }]);
      envManager.switchToBackground();
      expect([...pageElementTemplateRoot.removals]).toEqual([]);
      vi.advanceTimersByTime(9999);
      expect(backgroundElementTemplateInstanceManager.get(root.instanceId)).toBe(root);

      vi.advanceTimersByTime(1);

      expect(backgroundElementTemplateInstanceManager.get(root.instanceId)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a removed subtree that is reattached before delayed cleanup', () => {
    vi.useFakeTimers();
    try {
      const parent = new BackgroundElementTemplateInstance('parent');
      const root = new BackgroundElementTemplateInstance('root');
      parent.appendChild(root);
      pageElementTemplateRoot.hydrated = true;
      parent.markMaterializedByHydration();
      root.markMaterializedByHydration();

      parent.removeChild(root);
      scheduleElementTemplateRemovedSubtreeCleanup(pageElementTemplateRoot.takeRemovals());
      parent.appendChild(root);

      vi.advanceTimersByTime(10000);

      expect(backgroundElementTemplateInstanceManager.get(root.instanceId)).toBe(root);
      expect(root.parent).toBe(parent);
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases detached subtrees without destroying data needed for later reattach', () => {
    vi.useFakeTimers();
    try {
      const parent = new BackgroundElementTemplateInstance('parent');
      const root = new BackgroundElementTemplateInstance('root');
      const child = new BackgroundElementTemplateInstance('child', ['value']);
      root.appendChild(child);
      parent.appendChild(root);
      pageElementTemplateRoot.hydrated = true;
      parent.markMaterializedByHydration();
      root.markMaterializedByHydration();
      child.markMaterializedByHydration();

      parent.removeChild(root);
      scheduleElementTemplateRemovedSubtreeCleanup(pageElementTemplateRoot.takeRemovals());
      vi.advanceTimersByTime(10000);

      expect(backgroundElementTemplateInstanceManager.get(root.instanceId)).toBeUndefined();
      expect(backgroundElementTemplateInstanceManager.get(child.instanceId)).toBeUndefined();
      expect(root.firstChild).toBe(child);
      expect(child.parent).toBe(root);
      expect(child.attributeSlots).toEqual(['value']);

      pageElementTemplateRoot.patch = [];
      parent.appendChild(root);

      expect(backgroundElementTemplateInstanceManager.get(root.instanceId)).toBe(root);
      expect(backgroundElementTemplateInstanceManager.get(child.instanceId)).toBe(child);
      expect(pageElementTemplateRoot.patch).toEqual([
        ElementTemplateUpdateOps.createTemplate,
        child.instanceId,
        'child',
        null,
        ['value'],
        [],
        null,
        ElementTemplateUpdateOps.createTemplate,
        root.instanceId,
        'root',
        null,
        [],
        [[child.instanceId]],
        null,
        ElementTemplateUpdateOps.insertNode,
        parent.instanceId,
        0,
        root.instanceId,
        0,
        null,
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not overwrite a conflicting manager entry when recreating a detached subtree', () => {
    vi.useFakeTimers();
    try {
      const parent = new BackgroundElementTemplateInstance('parent');
      const root = new BackgroundElementTemplateInstance('root');
      parent.appendChild(root);
      pageElementTemplateRoot.hydrated = true;
      parent.markMaterializedByHydration();
      root.markMaterializedByHydration();

      parent.removeChild(root);
      scheduleElementTemplateRemovedSubtreeCleanup(pageElementTemplateRoot.takeRemovals());
      vi.advanceTimersByTime(10000);
      expect(backgroundElementTemplateInstanceManager.get(root.instanceId)).toBeUndefined();

      const conflicting = new BackgroundElementTemplateInstance('conflicting');
      backgroundElementTemplateInstanceManager.updateId(conflicting.instanceId, root.instanceId);
      pageElementTemplateRoot.patch = [];

      expect(() => parent.appendChild(root)).toThrow(
        `ElementTemplate handleId ${root.instanceId} is already bound.`,
      );
      expect(backgroundElementTemplateInstanceManager.get(root.instanceId)).toBe(conflicting);
      expect(pageElementTemplateRoot.patch).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('flushes ref-only updates without dispatching native ops', () => {
    const ref = vi.fn();
    pageElementTemplateRoot.hydrated = true;
    queueRefAttrUpdate(null, ref, { ownerDocument: pageElementTemplateRoot, instanceId: -2 }, 0);

    commitPage();

    envManager.switchToMainThread();
    expect(updateEvents).toHaveLength(0);
    envManager.switchToBackground();
    expect(ref).toHaveBeenCalledWith(expect.objectContaining({
      selector: '[ref=-2-0]',
    }));
  });

  it('dispatches data-updated payload while flushing ref-only effects', () => {
    const ref = vi.fn();
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.commit.flushOptions = { triggerDataUpdated: true };
    queueRefAttrUpdate(null, ref, { ownerDocument: pageElementTemplateRoot, instanceId: -2 }, 0);

    commitPage();

    envManager.switchToMainThread();
    expect(updateEvents).toEqual([
      {
        ops: [],
        flushOptions: { triggerDataUpdated: true, emptyPatch: true },
        flowIds: undefined,
        reloadVersion: getReloadVersion(),
      },
    ]);
    envManager.switchToBackground();
    expect(ref).toHaveBeenCalledWith(expect.objectContaining({
      selector: '[ref=-2-0]',
    }));
  });

  it('flushes pre-hydration ref effects on commit without dispatching native ops', () => {
    const ref = vi.fn();
    queueRefAttrUpdate(null, ref, { ownerDocument: pageElementTemplateRoot, instanceId: 1 }, 0);

    commitPage();

    envManager.switchToMainThread();
    expect(updateEvents).toHaveLength(0);
    envManager.switchToBackground();
    expect(ref).toHaveBeenCalledWith(expect.objectContaining({
      selector: '[ref=1-0]',
    }));
  });

  it('keeps pending removed subtrees when only the hydration listener is reset', () => {
    const root = new BackgroundElementTemplateInstance('root');
    pageElementTemplateRoot.removals.add(root);

    resetElementTemplateHydrationListener();

    expect([...pageElementTemplateRoot.removals]).toEqual([root]);
  });

  it('cancels scheduled removed subtree cleanup on background destroy', () => {
    vi.useFakeTimers();
    try {
      const root = new BackgroundElementTemplateInstance('root');
      const tearDown = vi.spyOn(root, 'tearDown');
      scheduleElementTemplateRemovedSubtreeCleanup([root]);

      destroyElementTemplateBackgroundRuntime();
      vi.advanceTimersByTime(10000);

      expect(tearDown).not.toHaveBeenCalled();
      expect(backgroundElementTemplateInstanceManager.get(root.instanceId)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('is idempotent', () => {
    installElementTemplateCommitHook();
    const wrapped = options.__c;
    installElementTemplateCommitHook();
    expect(options.__c).toBe(wrapped);
  });

  it('can be uninstalled and reinstalled', () => {
    installElementTemplateCommitHook();
    const wrapped = options.__c;
    uninstallElementTemplateCommitHookForTesting();
    const original = options.__c;
    expect(original).not.toBe(wrapped);

    uninstallElementTemplateCommitHookForTesting();
    expect(options.__c).toBe(original);

    installElementTemplateCommitHook();
    expect(options.__c).not.toBe(original);
    uninstallElementTemplateCommitHookForTesting();
    expect(options.__c).toBe(original);
    installElementTemplateCommitHook();
  });

  it('deletes the commit option when none existed before install', () => {
    uninstallElementTemplateCommitHookForTesting();
    const hadCommit = '__c' in options;
    const original = options.__c;
    try {
      delete options.__c;

      installElementTemplateCommitHook();
      expect(typeof options.__c).toBe('function');
      uninstallElementTemplateCommitHookForTesting();
      expect('__c' in options).toBe(false);
    } finally {
      uninstallElementTemplateCommitHookForTesting();
      if (hadCommit && original) {
        options.__c = original;
      } else {
        delete options.__c;
      }
      installElementTemplateCommitHook();
    }
  });
});
