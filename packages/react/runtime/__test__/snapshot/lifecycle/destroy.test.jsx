import { act } from 'preact/test-utils';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';

describe('Destroy', () => {
  const addEventListener = vi.fn();
  const removeEventListener = vi.fn();

  beforeAll(() => {
    lynx.getCoreContext = vi.fn(() => {
      return {
        addEventListener,
        removeEventListener,
      };
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test('preserves pending refs on reload and stops patches and ref values during host destruction', async () => {
    const previousApp = lynx.getApp();
    const app = { GlobalEventEmitter: previousApp.GlobalEventEmitter, _params: {} };
    vi.spyOn(lynx, 'getApp').mockReturnValue(app);
    vi.resetModules();
    // Load the MTS module in its own context before the mixed-thread DSL graph.
    const wasJS = globalThis.__JS__;
    globalThis.__JS__ = false;
    await import('@lynx-js/lynx-runtime/mts');
    globalThis.__JS__ = wasJS;
    const { globalEnvManager } = await import('../utils/envManager');
    globalEnvManager.switchToBackground();
    await import('../../../src/lynx');
    vi.stubGlobal('SystemInfo', { lynxSdkVersion: '4.2' });
    const { clearMtsConfigCacheForTesting, isMtsEnabled } = await import('../../../src/core/mts-capability');
    clearMtsConfigCacheForTesting();
    expect(isMtsEnabled()).toBe(true);
    const { Component, h, render } = await import('preact');
    const { MainThreadRef, useEffect } = await import('../../../src/index');
    const { __root } = await import('../../../src/root');
    const { replaceCommitHook } = await import(
      '../../../src/snapshot/lifecycle/patch/commit'
    );
    const { takeMainThreadRefInitValuePatch } = await import('../../../src/core/main-thread-ref-init-value');
    const initialRef = new MainThreadRef('initial');
    expect(takeMainThreadRefInitValuePatch()).toEqual([[initialRef.toJSON()._wvid, 'initial']]);
    const { backgroundSnapshotInstanceManager, pageSnapshotRoot } = await import(
      '../../../src/snapshot/snapshot/backgroundSnapshot'
    );
    const events = await import('../../../src/snapshot/lifecycle/event/delayEvents');
    const lifecycleEvents = await import('../../../src/snapshot/lifecycle/event/delayLifecycleEvents');
    replaceCommitHook();

    const cleanup = vi.fn(() => {
      new MainThreadRef('created in cleanup');
    });
    const ref = vi.fn();
    let sharedRef;
    const renderedRefs = [];
    function Effect() {
      useEffect(() => cleanup, []);
      return h('view');
    }
    class Comp extends Component {
      componentWillUnmount() {
        new MainThreadRef('created before unmount commit');
      }

      render() {
        renderedRefs.push(sharedRef);
        return h(Effect);
      }
    }

    pageSnapshotRoot.patch = [];
    __root.__jsx = h(Comp, { ref });
    render(__root.__jsx, __root);
    await Promise.resolve();
    const nativeApp = lynx.getNativeApp();
    nativeApp.callLepusMethod.mockClear();
    sharedRef = new MainThreadRef('retained across reload');
    vi.useFakeTimers();
    app.onAppReload({});
    await Promise.resolve();
    const synchronizedRefs = nativeApp.callLepusMethod.mock.calls
      .filter(([name]) => name === 'rLynxChangeRefInitValue')
      .flatMap(([, payload]) => JSON.parse(payload.data));
    expect(synchronizedRefs).toContainEqual([sharedRef.toJSON()._wvid, 'retained across reload']);
    expect(renderedRefs.at(-1)).toBe(sharedRef);
    expect(cleanup).toHaveBeenCalledTimes(1);
    cleanup.mockClear();
    pageSnapshotRoot.patch = [];
    const removedId = __root.childNodes[0].__id;
    const completed = vi.fn();
    pageSnapshotRoot.commitTasks.set(-1, completed);
    nativeApp.callLepusMethod.mockClear();
    events.delayedPublishEvent('pending', {});
    lifecycleEvents.delayLifecycleEvent('pending', {});

    expect(() => act(() => app.callDestroyLifetimeFun())).not.toThrow();
    expect(nativeApp.callLepusMethod).not.toHaveBeenCalled();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(ref).toHaveBeenLastCalledWith(null);
    expect(takeMainThreadRefInitValuePatch()).toEqual([]);
    expect(completed).toHaveBeenCalledTimes(1);
    expect(pageSnapshotRoot.commitTasks.size).toBe(0);
    expect(pageSnapshotRoot.removals).toEqual([]);
    expect(events.delayedEvents).toEqual([]);
    expect(lifecycleEvents.delayedLifecycleEvents).toEqual([]);
    expect(pageSnapshotRoot.patch).toBeUndefined();
    vi.runAllTimers();
    expect(backgroundSnapshotInstanceManager.values.has(removedId)).toBe(false);
  });

  test('should remove event listener when throw in cleanup', async function() {
    // A new page evaluates fresh modules against a new SDK App instance.
    const previousApp = lynx.getApp();
    vi.spyOn(lynx, 'getApp').mockReturnValue({
      GlobalEventEmitter: previousApp.GlobalEventEmitter,
      _params: {},
    });
    vi.resetModules();
    // Load the MTS module in its own context before the mixed-thread DSL graph.
    const wasJS = globalThis.__JS__;
    globalThis.__JS__ = false;
    await import('@lynx-js/lynx-runtime/mts');
    globalThis.__JS__ = wasJS;
    await import('../../../src/lynx');

    expect(addEventListener).toHaveBeenCalled();
    expect(removeEventListener).toHaveBeenCalledTimes(0);

    const { h, render } = await import('preact');
    const { useEffect } = await import('../../../src/index');
    const { __root } = await import('../../../src/root');

    const callback = vi.fn().mockImplementation(() => {
      throw '???';
    });

    function Comp() {
      useEffect(() => callback, []);
      return null;
    }

    render(h(Comp), __root);
    await Promise.resolve().then(() => {});

    // Preact 11 defers passive-effect cleanups of unmounted components to the
    // after-paint flush; act() drains that flush synchronously and rethrows
    // the cleanup's error, so the assertion stays synchronous.
    expect(() => act(() => lynx.getApp().callDestroyLifetimeFun())).toThrow('???');
    expect(callback).toHaveBeenCalledTimes(1);
    expect(removeEventListener).toHaveBeenCalledTimes(addEventListener.mock.calls.length);
  });

  test.each(['pending', 'hydrated', 'dispatch error'])(
    'releases skipped siblings and portals on unmount error (%s)',
    async (phase) => {
      const hydrated = phase !== 'pending';
      vi.resetModules();
      const { globalEnvManager } = await import('../utils/envManager');
      globalEnvManager.resetEnv();
      globalEnvManager.switchToBackground();
      const { Component, Fragment, h, render } = await import('preact');
      const { createPortal } = await import('../../../src/snapshot/lynx/portals');
      const { SnapshotOperation } = await import('../../../src/snapshot/lifecycle/patch/snapshotPatch');
      const {
        createBackgroundSnapshotRoot,
        destroyBackgroundSnapshotRoot,
        hydrateBackgroundSnapshotRoot,
        pageSnapshotRoot,
      } = await import(
        '../../../src/snapshot/lifecycle/root'
      );
      const { backgroundSnapshotInstanceManager } = await import('../../../src/snapshot/snapshot/backgroundSnapshot');

      class Broken extends Component {
        componentWillUnmount() {
          throw new Error('unmount boom');
        }

        render() {
          return null;
        }
      }

      const { values } = backgroundSnapshotInstanceManager;
      const page = pageSnapshotRoot.createElement('view');
      const other = createBackgroundSnapshotRoot({ dispatchPatch: vi.fn() });
      const dispatchPatch = vi.fn();
      const root = createBackgroundSnapshotRoot({ dispatchPatch });
      // Detached nodes are outside both the skipped subtree and the portal.
      root.ownerDocument.createElement('view');
      const host = { _nodeSelectToken: { type: 0, identifier: '#live-host' } };
      render(h(Fragment, null, h(Broken), h('view'), createPortal(h('view'), host)), root);
      const portal = root.ownerDocument.portalInserts[1];
      expect(values.get(portal.__id)).toBe(portal);
      if (hydrated) {
        hydrateBackgroundSnapshotRoot(root, { id: -100, type: 'root' });
        dispatchPatch.mockClear();
      }
      const dispatchError = new Error('dispatch failed');
      if (phase === 'dispatch error') {
        dispatchPatch.mockImplementationOnce(() => {
          throw dispatchError;
        });
        vi.spyOn(lynx, 'reportError').mockImplementation(() => {});
      }
      expect(() => destroyBackgroundSnapshotRoot(root)).toThrow('unmount boom');
      if (phase === 'dispatch error') expect(lynx.reportError).toHaveBeenCalledWith(dispatchError);
      expect([...values.values()].some(node => node.ownerDocument === root.ownerDocument)).toBe(false);
      expect(values.get(page.__id)).toBe(page);
      expect(values.get(other.__id)).toBe(other);
      if (hydrated) {
        expect(dispatchPatch.mock.calls[0][0].snapshotPatch).toEqual([
          SnapshotOperation.nodesRefRemoveChild,
          '#live-host',
          portal.__id,
        ]);
      } else {
        expect(dispatchPatch).not.toHaveBeenCalled();
      }
    },
  );

  test('schedules teardown for un-committed removals when unmount throws during destroy', async function() {
    const previousApp = lynx.getApp();
    const app = {
      GlobalEventEmitter: previousApp.GlobalEventEmitter,
      _params: {},
    };
    vi.spyOn(lynx, 'getApp').mockReturnValue(app);
    vi.resetModules();
    const wasJS = globalThis.__JS__;
    globalThis.__JS__ = false;
    await import('@lynx-js/lynx-runtime/mts');
    globalThis.__JS__ = wasJS;
    const { globalEnvManager } = await import('../utils/envManager');
    globalEnvManager.switchToBackground();
    await import('../../../src/lynx');

    const { Component, Fragment, h, render } = await import('preact');
    const { __root } = await import('../../../src/root');
    const { replaceCommitHook } = await import('../../../src/snapshot/lifecycle/patch/commit');
    const { backgroundSnapshotInstanceManager, pageSnapshotRoot } = await import(
      '../../../src/snapshot/snapshot/backgroundSnapshot'
    );
    replaceCommitHook();

    class ThrowingUnmount extends Component {
      componentWillUnmount() {
        throw new Error('unmount boom');
      }

      render() {
        return h('view');
      }
    }

    pageSnapshotRoot.patch = [];
    // This earlier removal is still waiting for the main thread to acknowledge the commit.
    const pending = pageSnapshotRoot.createElement('view');
    __root.appendChild(pending);
    __root.removeChild(pending);
    render(h(Fragment, null, h('view'), h(ThrowingUnmount)), __root);
    expect(pageSnapshotRoot.commitTasks.size).toBe(1);
    const removedId = __root.childNodes[0].__id;
    expect(backgroundSnapshotInstanceManager.values.has(removedId)).toBe(true);

    vi.useFakeTimers();
    expect(() => app.callDestroyLifetimeFun()).toThrow('unmount boom');
    expect(pageSnapshotRoot.removals).toEqual([]);
    expect(backgroundSnapshotInstanceManager.values.has(removedId)).toBe(true);

    vi.runAllTimers();
    expect(backgroundSnapshotInstanceManager.values.has(pending.__id)).toBe(false);
    expect(backgroundSnapshotInstanceManager.values.has(removedId)).toBe(false);
  });
});
