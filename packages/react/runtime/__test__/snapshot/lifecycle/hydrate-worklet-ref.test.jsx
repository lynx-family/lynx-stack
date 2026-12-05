// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __root, setRoot } from '../../../src/root';
import { setMainThreadHydrating } from '../../../src/snapshot/lifecycle/patch/isMainThreadHydrating';
import { completeMainThreadReload } from '../../../src/snapshot/lifecycle/reload';
import { hydrate } from '../../../src/snapshot/renderToOpcodes/hydrate';
import { SnapshotInstance } from '../../../src/snapshot/snapshot/snapshot';
import { applyRefQueue, setRecordDeclaredRefs } from '../../../src/snapshot/snapshot/workletRef';
import { hydrateCtx } from '../../../src/worklet-runtime/hydrate';
import { initRunOnBackgroundDelay } from '../../../src/worklet-runtime/run-on-background/index';
import { initWorkletRef } from '../../../src/worklet-runtime/workletRef';
import { initWorklet } from '../../../src/worklet-runtime/workletRuntime';
import { globalEnvManager } from '../utils/envManager';
import { elementTree, options as nativeOptions } from '../utils/nativeMethod';

function makeCallbackRef(id, events) {
  return { _wkltId: id, _c: { id } };
}

describe('snapshot hydration main-thread:ref lifecycle', () => {
  let prevRunWorklet;
  let prevWorkletImpl;
  let cleanupByMount;
  let mountSeq;
  let events;

  beforeEach(() => {
    globalEnvManager.resetEnv();
    globalEnvManager.switchToMainThread();
    elementTree.clear();
    prevRunWorklet = globalThis.runWorklet;
    prevWorkletImpl = globalThis.lynxWorkletImpl;
    cleanupByMount = new Map();
    mountSeq = 0;
    events = [];

    globalThis.runWorklet = vi.fn((worklet, args) => {
      const arg = args[0];
      if (arg === null) {
        events.push(`null:${worklet._wkltId}`);
        return undefined;
      }
      const id = ++mountSeq;
      events.push(`mount:${worklet._wkltId}#${id}`);
      if (worklet._noCleanup) {
        return undefined;
      }
      const cleanup = vi.fn(() => {
        events.push(`cleanup:${worklet._wkltId}#${id}`);
      });
      cleanupByMount.set(id, cleanup);
      return cleanup;
    });
  });

  afterEach(() => {
    globalThis.runWorklet = prevRunWorklet;
    globalThis.lynxWorkletImpl = prevWorkletImpl;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    globalEnvManager.resetEnv();
    elementTree.clear();
  });

  describe('template reload', () => {
    it('reuses native element and runs old cleanup once when main-thread:ref becomes null', () => {
      const onRef = makeCallbackRef('toggle');
      function App() {
        return <view main-thread:ref={lynx.__initData.enabled ? onRef : null} />;
      }

      __root.__jsx = <App />;
      renderPage({ enabled: true });
      const view = elementTree.root.children[0];
      expect(events).toEqual(['mount:toggle#1']);

      updatePage({ enabled: false }, { reloadTemplate: true });

      expect(elementTree.root.children[0]).toBe(view);
      expect(events).toEqual(['mount:toggle#1', 'cleanup:toggle#1']);
      expect(cleanupByMount.get(1)).toHaveBeenCalledTimes(1);
    });

    it('cleans up and reattaches a stable callback ref on a reused native element', () => {
      const onRef = makeCallbackRef('stable');
      function App() {
        return <view main-thread:ref={onRef} />;
      }

      __root.__jsx = <App />;
      renderPage({});
      const view = elementTree.root.children[0];
      expect(events).toEqual(['mount:stable#1']);

      updatePage({}, { reloadTemplate: true });

      expect(elementTree.root.children[0]).toBe(view);
      expect(events).toEqual(['mount:stable#1', 'cleanup:stable#1', 'mount:stable#2']);

      __root.removeChildren();
      expect(events).toEqual([
        'mount:stable#1',
        'cleanup:stable#1',
        'mount:stable#2',
        'cleanup:stable#2',
      ]);
    });

    it('cleans up and reattaches spread main-thread:ref across reload and cleans up when removed', () => {
      const onRef = makeCallbackRef('spread-ref');
      function App() {
        const props = lynx.__initData.enabled
          ? { className: lynx.__initData.cls, 'main-thread:ref': onRef }
          : { className: lynx.__initData.cls };
        return <view {...props} />;
      }

      __root.__jsx = <App />;
      renderPage({ enabled: true, cls: 'a' });
      const view = elementTree.root.children[0];
      expect(events).toEqual(['mount:spread-ref#1']);

      // Reload with equal spread props still detaches old and attaches new.
      updatePage({ enabled: true, cls: 'a' }, { reloadTemplate: true });
      expect(elementTree.root.children[0]).toBe(view);
      expect(events).toEqual([
        'mount:spread-ref#1',
        'cleanup:spread-ref#1',
        'mount:spread-ref#2',
      ]);

      // Reload removing the spread key cleans up the active binding once.
      updatePage({ enabled: false, cls: 'b' }, { reloadTemplate: true });
      expect(elementTree.root.children[0]).toBe(view);
      expect(events).toEqual([
        'mount:spread-ref#1',
        'cleanup:spread-ref#1',
        'mount:spread-ref#2',
        'cleanup:spread-ref#2',
      ]);
    });

    it('cleans up refs inside removed subtrees on reload', () => {
      const childRef = makeCallbackRef('subtree');
      function App() {
        return (
          <view>
            {lynx.__initData.show ? <view main-thread:ref={childRef} /> : null}
          </view>
        );
      }

      __root.__jsx = <App />;
      renderPage({ show: true });
      expect(events).toEqual(['mount:subtree#1']);

      updatePage({ show: false }, { reloadTemplate: true });
      expect(events).toEqual(['mount:subtree#1', 'cleanup:subtree#1']);
    });

    it('clears first-screen negative-ID MainThreadRef before worklet runtime resets its map', () => {
      const refImpl = initWorkletRef();
      const firstScreenRef = { _wvid: -1, _initValue: null, _type: 'main-thread' };
      const resetEvents = [];
      const clearFirstScreenWorkletRefMap = vi.fn(() => {
        resetEvents.push(`clear:${oldCell.current ? 'attached' : 'null'}`);
        refImpl.clearFirstScreenWorkletRefMap();
      });

      globalThis.lynxWorkletImpl = {
        _refImpl: {
          ...refImpl,
          updateWorkletRef(handle, element) {
            refImpl.updateWorkletRef(handle, element);
            resetEvents.push(`update:${handle._wvid}:${element ? 'el' : 'null'}`);
          },
          clearFirstScreenWorkletRefMap,
        },
      };

      function App() {
        return <view main-thread:ref={lynx.__initData.enabled ? firstScreenRef : null} />;
      }

      __root.__jsx = <App />;
      renderPage({ enabled: true });
      const oldCell = refImpl._firstScreenWorkletRefMap[-1];
      expect(oldCell.current).not.toBeNull();

      updatePage({ enabled: false }, { reloadTemplate: true });

      expect(oldCell.current).toBeNull();
      expect(clearFirstScreenWorkletRefMap).toHaveBeenCalledTimes(1);
      expect(resetEvents).toEqual([
        'update:-1:el',
        'update:-1:null',
        'clear:null',
      ]);
    });
  });

  describe('updatePage before first-screen sync (preserve mode)', () => {
    beforeEach(() => {
      vi.stubGlobal('__FIRST_SCREEN_SYNC_TIMING__', 'jsReady');
    });

    it('preserves unchanged direct ref (same object and deep-equal recreation) and transfers cleanup ownership', () => {
      const stableRef = makeCallbackRef('keep-same');
      function App() {
        const directRef = lynx.__initData.step === 0
          ? { _wkltId: 'keep-eq' }
          : lynx.__initData.step === 1
          ? { _wkltId: 'keep-eq' }
          : null;
        return (
          <view>
            <view main-thread:ref={lynx.__initData.step < 2 ? stableRef : null} />
            <view main-thread:ref={directRef} />
          </view>
        );
      }

      __root.__jsx = <App />;
      renderPage({ step: 0 });
      const container = elementTree.root.children[0];
      const [firstView, secondView] = container.children;
      expect(events).toEqual(['mount:keep-same#1', 'mount:keep-eq#2']);

      // Pre-sync update: both refs remain equal (same object & deep-equal recreation).
      updatePage({ step: 1 });
      expect(container.children[0]).toBe(firstView);
      expect(container.children[1]).toBe(secondView);
      expect(events).toEqual(['mount:keep-same#1', 'mount:keep-eq#2']);

      // Subsequent pre-sync update removing both refs must run both transferred cleanups once.
      updatePage({ step: 2 });
      expect(container.children[0]).toBe(firstView);
      expect(container.children[1]).toBe(secondView);
      expect(events).toEqual([
        'mount:keep-same#1',
        'mount:keep-eq#2',
        'cleanup:keep-same#1',
        'cleanup:keep-eq#2',
      ]);
    });

    it('preserves unchanged spread ref when sibling props change and cleans up replaced refs and removed subtrees', () => {
      const spreadRef = makeCallbackRef('spread-keep');
      const refA = makeCallbackRef('ref-a');
      const refB = makeCallbackRef('ref-b');
      const subRef = makeCallbackRef('sub-rm');

      function App() {
        const spreadProps = lynx.__initData.removeSpreadRef
          ? { className: lynx.__initData.cls }
          : { className: lynx.__initData.cls, 'main-thread:ref': spreadRef };
        return (
          <view>
            <view {...spreadProps} />
            <view main-thread:ref={lynx.__initData.useB ? refB : refA} />
            {lynx.__initData.showSub ? <view main-thread:ref={subRef} /> : null}
          </view>
        );
      }

      __root.__jsx = <App />;
      renderPage({ cls: 'a', useB: false, showSub: true, removeSpreadRef: false });
      const container = elementTree.root.children[0];
      const spreadView = container.children[0];
      expect(events).toEqual([
        'mount:spread-keep#1',
        'mount:ref-a#2',
        'mount:sub-rm#3',
      ]);

      // Change sibling spread prop, swap direct ref A -> B, remove subtree.
      updatePage({ cls: 'b', useB: true, showSub: false, removeSpreadRef: false });
      expect(container.children[0]).toBe(spreadView);
      expect(spreadView.props.class).toBe('b');
      expect(events).toEqual([
        'mount:spread-keep#1',
        'mount:ref-a#2',
        'mount:sub-rm#3',
        'cleanup:ref-a#2',
        'cleanup:sub-rm#3',
        'mount:ref-b#4',
      ]);

      // Removing the spread ref later still cleans up the transferred binding.
      updatePage({ cls: 'c', useB: true, showSub: false, removeSpreadRef: true });
      expect(events).toEqual([
        'mount:spread-keep#1',
        'mount:ref-a#2',
        'mount:sub-rm#3',
        'cleanup:ref-a#2',
        'cleanup:sub-rm#3',
        'mount:ref-b#4',
        'cleanup:spread-keep#1',
      ]);
    });

    it('preserves first-screen worklet refs that mutate _delayIndices and hydrates cleanup runOnBackground calls', () => {
      const delayImpl = initRunOnBackgroundDelay();
      const delivered = [];
      globalThis.lynxWorkletImpl = {
        _runOnBackgroundDelayImpl: delayImpl,
        _hydrateCtx: hydrateCtx,
        _eventDelayImpl: { runDelayedWorklet() {}, clearDelayedWorklets() {} },
        _refImpl: { clearFirstScreenWorkletRefMap() {} },
      };

      globalThis.runWorklet = vi.fn((worklet, args) => {
        if (args[0] === null) {
          events.push(`null:${worklet._wkltId}`);
          return undefined;
        }
        const id = ++mountSeq;
        events.push(`mount:${worklet._wkltId}#${id}`);
        if (worklet._jsFn?.onMount) {
          delayImpl.delayRunOnBackground(worklet._jsFn.onMount, (fnId, execId) => {
            delivered.push(`mount:${fnId}@${execId}`);
          });
        }
        return () => {
          events.push(`cleanup:${worklet._wkltId}#${id}`);
          if (worklet._jsFn?.onCleanup) {
            delayImpl.delayRunOnBackground(worklet._jsFn.onCleanup, (fnId, execId) => {
              delivered.push(`cleanup:${fnId}@${execId}`);
            });
          }
        };
      });

      function App() {
        const mountRef = {
          _wkltId: 'mount-bg',
          _jsFn: { onMount: { _isFirstScreen: true } },
        };
        const cleanupRef = {
          _wkltId: 'cleanup-bg',
          _jsFn: { onCleanup: { _isFirstScreen: true } },
        };
        return (
          <view>
            <view main-thread:ref={mountRef} />
            <view main-thread:ref={cleanupRef} />
          </view>
        );
      }

      __root.__jsx = <App />;
      renderPage({ tick: 0 });
      expect(events).toEqual(['mount:mount-bg#1', 'mount:cleanup-bg#2']);

      // Pre-sync update recreates equal descriptors: `_delayIndices` on mountRef must not force remount.
      updatePage({ tick: 1 });
      expect(events).toEqual(['mount:mount-bg#1', 'mount:cleanup-bg#2']);

      // Simulate BTS hydration patch replacing both preserved refs with background worklets.
      const containerSnapshot = __root.childNodes[0];
      setMainThreadHydrating(true);
      containerSnapshot.setAttribute(0, { _wkltId: 'mount-bg', _execId: 10, _jsFn: { onMount: { _jsFnId: 1 } } });
      containerSnapshot.setAttribute(1, { _wkltId: 'cleanup-bg', _execId: 20, _jsFn: { onCleanup: { _jsFnId: 2 } } });
      setMainThreadHydrating(false);
      applyRefQueue();

      expect(delivered).toEqual(['mount:1@10', 'cleanup:2@20']);
    });

    it('compares pre-execution worklet declarations across preserve updates even when execution mutates captured worklets', () => {
      const prevRegister = globalThis.registerWorklet;
      const prevRegisterInternal = globalThis.registerWorkletInternal;
      const prevRunWorkletSaved = globalThis.runWorklet;
      initWorklet();
      try {
        registerWorklet('main-thread', 'nested-helper', function() {
          return 'ok';
        });
        registerWorklet('main-thread', 'outer-ref', function(el) {
          if (!el) return;
          const id = ++mountSeq;
          events.push(`mount:${this._c.helper()}:${this._c.data._delayIndices}#${id}`);
          return () => {
            events.push(`cleanup:${this._c.data._delayIndices}#${id}`);
          };
        });

        const mtRefUpdates = [];
        const origUpdate = globalThis.lynxWorkletImpl._refImpl.updateWorkletRef;
        globalThis.lynxWorkletImpl._refImpl.updateWorkletRef = (handle, el) => {
          mtRefUpdates.push(`${handle._wvid}:${el ? 'el' : 'null'}`);
          origUpdate(handle, el);
        };

        function App() {
          const sharedRefWorklet = {
            _wkltId: 'outer-ref',
            _c: {
              helper: { _wkltId: 'nested-helper' },
              data: { _delayIndices: lynx.__initData.delayVal },
            },
          };
          const listRowRefWorklet = {
            _wkltId: 'outer-ref',
            _c: {
              helper: { _wkltId: 'nested-helper' },
              data: { _delayIndices: lynx.__initData.delayVal },
            },
          };
          const objectRef = { _wvid: -7, _initValue: null, _type: 'main-thread' };
          return (
            <>
              <view>
                <view main-thread:ref={sharedRefWorklet} />
                <view main-thread:ref={sharedRefWorklet} />
                <view main-thread:ref={objectRef} />
              </view>
              <list>
                <list-item key='row' item-key='row' main-thread:ref={listRowRefWorklet} />
              </list>
            </>
          );
        }

        __root.__jsx = <App />;
        renderPage({ delayVal: 1 });
        const [container, listElement] = elementTree.root.children;
        const [firstView, secondView] = container.children;
        elementTree.triggerComponentAtIndex(listElement, 0, 1, false);
        expect(events).toEqual(['mount:ok:1#1', 'mount:ok:1#2', 'mount:ok:1#3']);
        expect(mtRefUpdates).toEqual(['-7:el']);

        // Same declaration: execution replaced `_c.helper` with a bound function on both shared views and the list row.
        updatePage({ delayVal: 1 });
        expect(container.children[0]).toBe(firstView);
        expect(container.children[1]).toBe(secondView);
        expect(events).toEqual(['mount:ok:1#1', 'mount:ok:1#2', 'mount:ok:1#3']);
        expect(mtRefUpdates).toEqual(['-7:el']);

        // Business-captured `_delayIndices` changes 1 -> 2: all three bindings must detach old and mount new.
        updatePage({ delayVal: 2 });
        expect(container.children[0]).toBe(firstView);
        expect(container.children[1]).toBe(secondView);
        expect(events).toEqual([
          'mount:ok:1#1',
          'mount:ok:1#2',
          'mount:ok:1#3',
          'cleanup:1#1',
          'cleanup:1#2',
          'cleanup:1#3',
          'mount:ok:2#4',
          'mount:ok:2#5',
          'mount:ok:2#6',
        ]);
        expect(mtRefUpdates).toEqual(['-7:el']);
      } finally {
        globalThis.registerWorklet = prevRegister;
        globalThis.registerWorkletInternal = prevRegisterInternal;
        globalThis.runWorklet = prevRunWorkletSaved;
      }
    });

    it('preserves refs against already-executed next worklets and restores recording on pre-sync reload', () => {
      const prevRegister = globalThis.registerWorklet;
      const prevRegisterInternal = globalThis.registerWorkletInternal;
      const prevRunWorkletSaved = globalThis.runWorklet;
      initWorklet();
      try {
        registerWorklet('main-thread', 'nested-helper-sym', function() {
          return 'ok';
        });
        registerWorklet('main-thread', 'outer-ref-sym', function(el) {
          if (!el) return;
          const id = ++mountSeq;
          events.push(`mount:${this._c.helper()}:${this._c.data._delayIndices}#${id}`);
          return () => {
            events.push(`cleanup:${this._c.data._delayIndices}#${id}`);
          };
        });

        const refA = {
          _wkltId: 'outer-ref-sym',
          _c: { helper: { _wkltId: 'nested-helper-sym' }, data: { _delayIndices: 9 } },
        };
        const refB = {
          _wkltId: 'outer-ref-sym',
          _c: { helper: { _wkltId: 'nested-helper-sym' }, data: { _delayIndices: 9 } },
        };
        function SymmetricApp() {
          return (
            <view>
              <view main-thread:ref={lynx.__initData.stage === 0 ? refA : refB} />
              {lynx.__initData.stage > 0 ? <view main-thread:ref={refB} /> : null}
            </view>
          );
        }

        __root.__jsx = <SymmetricApp />;
        renderPage({ stage: 0 });
        expect(events).toEqual(['mount:ok:9#1']);
        // Stage 1: view 1 preserves refA, view 2 mounts and executes refB (mutating refB._c.helper).
        updatePage({ stage: 1 });
        expect(events).toEqual(['mount:ok:9#1', 'mount:ok:9#2']);
        // Stage 2: unrelated pre-sync update keeps both views without remounting view 1.
        updatePage({ stage: 2 });
        expect(events).toEqual(['mount:ok:9#1', 'mount:ok:9#2']);

        // Ordinary pre-sync reload preserves cached declarations so switching between two stable
        // already-executed refs with distinct nested helpers still detaches A and mounts B.
        registerWorklet('main-thread', 'helper-a', function() {
          return 'A';
        });
        registerWorklet('main-thread', 'helper-b', function() {
          return 'B';
        });
        const stableHelperRefA = {
          _wkltId: 'outer-ref-sym',
          _c: { helper: { _wkltId: 'helper-a' }, data: { _delayIndices: 1 } },
        };
        const stableHelperRefB = {
          _wkltId: 'outer-ref-sym',
          _c: { helper: { _wkltId: 'helper-b' }, data: { _delayIndices: 1 } },
        };
        function DistinctStableReloadApp() {
          return (
            <view>
              <view main-thread:ref={lynx.__initData.swap ? stableHelperRefB : stableHelperRefA} />
              <view main-thread:ref={stableHelperRefB} />
            </view>
          );
        }
        __root.__jsx = <DistinctStableReloadApp />;
        updatePage({ swap: false }, { reloadTemplate: true });
        events.length = 0;
        // Now reload again (ordinary pre-sync reload reusing already-executed stable objects), then switch A -> B.
        updatePage({ swap: false }, { reloadTemplate: true });
        expect(events).toEqual(['cleanup:1#3', 'cleanup:1#4', 'mount:A:1#5', 'mount:B:1#6']);
        updatePage({ swap: true });
        expect(events).toEqual([
          'cleanup:1#3',
          'cleanup:1#4',
          'mount:A:1#5',
          'mount:B:1#6',
          'cleanup:1#5',
          'mount:B:1#7',
        ]);

        // Re-eval reload (`completeMainThreadReload`) restores declaration recording on a fresh module.
        const makeReloadRef = () => ({
          _wkltId: 'outer-ref-sym',
          _c: { helper: { _wkltId: 'nested-helper-sym' }, data: { _delayIndices: 10 } },
        });
        function ReloadPreserveApp() {
          return <view main-thread:ref={makeReloadRef()} />;
        }
        const prevRoot = __root;
        const page = __root.__element_root;
        setRecordDeclaredRefs(false);
        setRoot(new SnapshotInstance('root'));
        __root.__jsx = <ReloadPreserveApp />;
        events.length = 0;
        completeMainThreadReload({ oldRoot: prevRoot, page, options: { reloadTemplate: true } });
        expect(events).toEqual(['cleanup:1#7', 'cleanup:1#6', 'mount:ok:10#8']);
        updatePage({ tick: 1 });
        expect(events).toEqual(['cleanup:1#7', 'cleanup:1#6', 'mount:ok:10#8']);
      } finally {
        globalThis.registerWorklet = prevRegister;
        globalThis.registerWorkletInternal = prevRegisterInternal;
        globalThis.runWorklet = prevRunWorkletSaved;
      }
    });

    it('does not preserve a failed mount binding on a subsequent equal preserve update', () => {
      let shouldThrow = true;
      globalThis.runWorklet = vi.fn((worklet, args) => {
        if (shouldThrow) {
          shouldThrow = false;
          throw new Error('transient mount failure');
        }
        if (args[0] === null) {
          events.push(`null:${worklet._wkltId}`);
          return undefined;
        }
        const id = ++mountSeq;
        events.push(`mount:${worklet._wkltId}#${id}`);
        return () => events.push(`cleanup:${worklet._wkltId}#${id}`);
      });

      const flakyRef = makeCallbackRef('flaky');
      function App() {
        return <view main-thread:ref={flakyRef} />;
      }

      __root.__jsx = <App />;
      expect(() => renderPage({ tick: 0 })).toThrow('transient mount failure');
      expect(events).toEqual([]);

      // Subsequent equal pre-sync update must retry mounting instead of transferring the failed binding.
      updatePage({ tick: 1 });
      expect(events).toEqual(['mount:flaky#1']);

      __root.removeChildren();
      expect(events).toEqual(['mount:flaky#1', 'cleanup:flaky#1']);
    });

    it('handles pre-sync updatePage after SSR hydration when before slot has declaration without active binding', () => {
      const refImpl = initWorkletRef();
      const updateWorkletRef = vi.fn((handle, el) => refImpl.updateWorkletRef(handle, el));
      const ssrIDMap = new Map();
      let nextSsrId = 1;
      const prevOnCreate = nativeOptions.onCreateElement;
      nativeOptions.onCreateElement = element => {
        element.ssrID = nextSsrId++;
        element.toJSON = function() {
          return { ssrID: this.ssrID };
        };
        ssrIDMap.set(element.ssrID, element);
      };

      try {
        globalThis.lynxWorkletImpl = {
          _refImpl: {
            ...refImpl,
            updateWorkletRef,
          },
        };

        const mtRef = { _wvid: -1, _initValue: null, _type: 'main-thread' };
        function App() {
          return <view main-thread:ref={mtRef} />;
        }

        __root.__jsx = <App />;
        renderPage({});
        const page = __root.__element_root;
        const info = ssrEncode();

        globalEnvManager.resetEnv();
        globalEnvManager.switchToMainThread();
        vi.stubGlobal('__FIRST_SCREEN_SYNC_TIMING__', 'jsReady');
        vi.stubGlobal('__GetPageElement', () => page);
        vi.stubGlobal('__GetTemplateParts', () => Object.fromEntries(ssrIDMap.entries()));
        globalThis.lynxWorkletImpl = {
          _refImpl: {
            ...refImpl,
            updateWorkletRef,
          },
        };

        ssrHydrate(info);
        __root.__jsx = <App />;
        updateWorkletRef.mockClear();

        expect(() => updatePage({ tick: 1 })).not.toThrow();
        expect(updateWorkletRef).toHaveBeenCalledTimes(1);
        expect(updateWorkletRef).toHaveBeenCalledWith(mtRef, page.children[0]);
      } finally {
        nativeOptions.onCreateElement = prevOnCreate;
      }
    });
  });

  describe('binding ownership and list hydration', () => {
    it('tracks independent cleanups per slot for the same callback object and falls back to null when no cleanup is returned', () => {
      const shared = makeCallbackRef('shared');
      const noCleanup = { _wkltId: 'no-cleanup', _noCleanup: true };

      function App() {
        return (
          <view>
            <view main-thread:ref={lynx.__initData.first ? shared : null} />
            <view main-thread:ref={lynx.__initData.second ? shared : null} />
            <view main-thread:ref={lynx.__initData.third ? noCleanup : null} />
          </view>
        );
      }

      vi.stubGlobal('__FIRST_SCREEN_SYNC_TIMING__', 'jsReady');
      __root.__jsx = <App />;
      renderPage({ first: true, second: true, third: true });
      expect(events).toEqual([
        'mount:shared#1',
        'mount:shared#2',
        'mount:no-cleanup#3',
      ]);

      updatePage({ first: false, second: true, third: false });
      expect(events).toEqual([
        'mount:shared#1',
        'mount:shared#2',
        'mount:no-cleanup#3',
        'cleanup:shared#1',
        'null:no-cleanup',
      ]);

      updatePage({ first: false, second: false, third: false });
      expect(events).toEqual([
        'mount:shared#1',
        'mount:shared#2',
        'mount:no-cleanup#3',
        'cleanup:shared#1',
        'null:no-cleanup',
        'cleanup:shared#2',
      ]);
    });

    it('cleans up materialized removed list items, ignores unmaterialized removals, and preserves bindings across takeElements', () => {
      const stableItemRef = makeCallbackRef('list-item');
      function ListApp() {
        return (
          <list>
            {lynx.__initData.keys.map((key) => <list-item key={key} item-key={key} main-thread:ref={stableItemRef} />)}
          </list>
        );
      }

      vi.stubGlobal('__FIRST_SCREEN_SYNC_TIMING__', 'jsReady');
      __root.__jsx = <ListApp />;
      renderPage({ keys: ['k1', 'k2'] });
      const listSnapshot = __root.childNodes[0];
      const [materializedItem] = listSnapshot.childNodes;
      // Materialize only the first item, leaving the second unmaterialized.
      materializedItem.ensureElements();
      applyRefQueue();
      expect(events).toEqual(['mount:list-item#1']);

      // Remove both items during hydrate: materialized item cleans up once, unmaterialized item does nothing.
      updatePage({ keys: [] });
      expect(events).toEqual(['mount:list-item#1', 'cleanup:list-item#1']);

      // takeElements moves mounted binding to the clone while keeping declaration on the logical item.
      updatePage({ keys: ['k3', 'k4'] });
      const [logicalItem, recycledCell] = __root.childNodes[0].childNodes;
      logicalItem.ensureElements();
      recycledCell.ensureElements();
      applyRefQueue();
      expect(events).toEqual([
        'mount:list-item#1',
        'cleanup:list-item#1',
        'mount:list-item#2',
        'mount:list-item#3',
      ]);

      const taken = logicalItem.takeElements();
      expect(events).toEqual([
        'mount:list-item#1',
        'cleanup:list-item#1',
        'mount:list-item#2',
        'mount:list-item#3',
      ]);

      // Reusing another cell with the same ref detaches the recycled cell's ref and reattaches logicalItem's ref.
      hydrate(recycledCell, logicalItem);
      applyRefQueue();
      expect(events).toEqual([
        'mount:list-item#1',
        'cleanup:list-item#1',
        'mount:list-item#2',
        'mount:list-item#3',
        'cleanup:list-item#3',
        'mount:list-item#4',
      ]);

      // Recycling the taken clone cleans up its transferred binding (#2).
      const replacement = new SnapshotInstance(logicalItem.type);
      hydrate(taken, replacement);
      expect(events).toEqual([
        'mount:list-item#1',
        'cleanup:list-item#1',
        'mount:list-item#2',
        'mount:list-item#3',
        'cleanup:list-item#3',
        'mount:list-item#4',
        'cleanup:list-item#2',
      ]);
    });

    it('reattaches stable ref when a recycled list cell bounces A -> B -> A', () => {
      const stableItemRef = makeCallbackRef('list-bounce');
      function ListApp() {
        return (
          <list>
            {['a', 'b'].map(k => <list-item key={k} item-key={k} main-thread:ref={stableItemRef} />)}
          </list>
        );
      }

      __root.__jsx = <ListApp />;
      renderPage({});
      const listElement = elementTree.root.children[0];

      // Show A (creates native cell), recycle A, show B (reuses A's cell), recycle B, show A again (reuses B's cell).
      const signA1 = elementTree.triggerComponentAtIndex(listElement, 0, 1, false);
      elementTree.triggerEnqueueComponent(listElement, signA1);
      const signB = elementTree.triggerComponentAtIndex(listElement, 1, 2, false);
      expect(signB).toBe(signA1);
      elementTree.triggerEnqueueComponent(listElement, signB);
      const signA2 = elementTree.triggerComponentAtIndex(listElement, 0, 3, false);
      expect(signA2).toBe(signA1);

      expect(events).toEqual([
        'mount:list-bounce#1',
        'cleanup:list-bounce#1',
        'mount:list-bounce#2',
        'cleanup:list-bounce#2',
        'mount:list-bounce#3',
      ]);
    });

    it('reattaches conditional subtree ref when a recycled list cell bounces A -> B -> C -> A', () => {
      const stableSubRef = makeCallbackRef('list-sub-bounce');
      const rows = [
        { key: 'a', hasChild: true },
        { key: 'b', hasChild: false },
        { key: 'c', hasChild: true },
      ];
      function ListApp() {
        return (
          <list>
            {rows.map(row => (
              <list-item key={row.key} item-key={row.key}>
                {row.hasChild ? <view main-thread:ref={stableSubRef} /> : null}
              </list-item>
            ))}
          </list>
        );
      }

      __root.__jsx = <ListApp />;
      renderPage({});
      const listElement = elementTree.root.children[0];

      // A -> B removes A's conditional child, B -> C inserts C's child, C -> A reuses C's child for A.
      const signA1 = elementTree.triggerComponentAtIndex(listElement, 0, 1, false);
      elementTree.triggerEnqueueComponent(listElement, signA1);
      const signB = elementTree.triggerComponentAtIndex(listElement, 1, 2, false);
      expect(signB).toBe(signA1);
      elementTree.triggerEnqueueComponent(listElement, signB);
      const signC = elementTree.triggerComponentAtIndex(listElement, 2, 3, false);
      expect(signC).toBe(signA1);
      elementTree.triggerEnqueueComponent(listElement, signC);
      const signA2 = elementTree.triggerComponentAtIndex(listElement, 0, 4, false);
      expect(signA2).toBe(signA1);

      expect(events).toEqual([
        'mount:list-sub-bounce#1',
        'cleanup:list-sub-bounce#1',
        'mount:list-sub-bounce#2',
        'cleanup:list-sub-bounce#2',
        'mount:list-sub-bounce#3',
      ]);
    });

    it('keeps remaining queued refs pending when an earlier ref mount throws', () => {
      const boomRef = makeCallbackRef('boom');
      const okRef = makeCallbackRef('ok');
      globalThis.runWorklet = vi.fn((worklet, args) => {
        if (worklet._wkltId === 'boom') {
          throw new Error('mount boom');
        }
        if (args[0] === null) {
          events.push(`null:${worklet._wkltId}`);
          return undefined;
        }
        const id = ++mountSeq;
        events.push(`mount:${worklet._wkltId}#${id}`);
        return () => events.push(`cleanup:${worklet._wkltId}#${id}`);
      });

      function App() {
        return (
          <view>
            <view main-thread:ref={boomRef} />
            <view main-thread:ref={okRef} />
          </view>
        );
      }

      __root.__jsx = <App />;
      expect(() => renderPage({})).toThrow('mount boom');
      expect(events).toEqual([]);

      // Subsequent flush mounts the remaining queued ref cleanly.
      applyRefQueue();
      expect(events).toEqual(['mount:ok#1']);

      // Unmounting cleans up only the ref that actually mounted, not the one that threw.
      __root.removeChildren();
      expect(events).toEqual(['mount:ok#1', 'cleanup:ok#1']);
    });
  });
});
