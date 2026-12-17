// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import * as services from '../src/bts.js';
import { bindPage } from '../src/bts.js';
import type {
  HostBTSApp,
  HostContextProxy,
  HostGlobalEventEmitter,
  HostGlobalScope,
  HostMessageEvent,
  HostPerformanceObject,
} from '../src/common/host-types.js';
import { NATIVE_EVENT_DESTROY_LIFETIME } from '../src/common/protocol.js';
import type { LynxSystemInfo } from '../src/common/types.js';

const hostGlobal = globalThis as unknown as HostGlobalScope;

afterEach(() => {
  delete hostGlobal.lynx;
  delete hostGlobal.tt;
  delete hostGlobal.currentAppId;
  delete hostGlobal.multiApps;
  delete hostGlobal.SystemInfo;
});

describe('BTS runtime functions', () => {
  it('has zero module-evaluation side effects on tt until bindPage is called', async () => {
    vi.resetModules();
    const onAppReload = vi.fn();
    const callDestroyLifetimeFun = vi.fn();
    const app: HostBTSApp = {
      _params: { initData: { a: 1 } },
      onAppReload,
      callDestroyLifetimeFun,
    };
    hostGlobal.tt = app;

    const freshBts = await import('../src/bts.js');
    expect(app.onAppReload).toBe(onAppReload);
    expect(app.callDestroyLifetimeFun).toBe(callDestroyLifetimeFun);

    const card = freshBts.bindPage();
    expect(card.getInitData()).toEqual({ a: 1 });
    expect(app.onAppReload).not.toBe(onAppReload);
    expect(app.callDestroyLifetimeFun).not.toBe(callDestroyLifetimeFun);
  });

  it('requires a card for messages even when the peer proxy exists', () => {
    const proxy = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    };
    hostGlobal.lynx = { getCoreContext: () => proxy };

    expect(() => services.bindPage().sendMessage('test', {})).toThrow(
      'Unable to resolve BTS App',
    );
    expect(() => services.bindPage().onMessage('test', vi.fn())).toThrow(
      'Unable to resolve BTS App',
    );
    expect(proxy.dispatchEvent).not.toHaveBeenCalled();
    expect(proxy.addEventListener).not.toHaveBeenCalled();
  });

  const notifications = [
    {
      api: 'onGlobalPropsChanged',
      emit: (app: HostBTSApp) => app.updateGlobalProps?.({ count: 1 }),
    },
    {
      api: 'onUpdateData',
      emit: (app: HostBTSApp) => app.updateCardData?.({ count: 1 }),
    },
    {
      api: 'onReload',
      emit: (app: HostBTSApp) => app.onAppReload?.({ count: 1 }),
    },
  ] as const;
  it.each(notifications)(
    'deduplicates $api across repeated bindings without retaining stale disposers',
    ({ api, emit }) => {
      const app: HostBTSApp = { _params: { cardType: 'react_nodiff' } };
      hostGlobal.tt = app;
      const card = bindPage();
      const listener = vi.fn();
      const other = vi.fn();
      const stop = bindPage()[api](listener);
      const duplicateStop = card[api](listener);
      const stopOther = card[api](other);
      expect(duplicateStop).toBe(stop);
      emit(app);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(other).toHaveBeenCalledTimes(1);

      duplicateStop();
      emit(app);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(other).toHaveBeenCalledTimes(2);

      const stopNew = card[api](listener);
      stop();
      duplicateStop();
      emit(app);
      expect(listener).toHaveBeenCalledTimes(2);
      expect(other).toHaveBeenCalledTimes(3);
      stopOther();
      emit(app);
      expect(listener).toHaveBeenCalledTimes(3);
      expect(other).toHaveBeenCalledTimes(3);

      stopNew();
      stopNew();
      emit(app);
      expect(listener).toHaveBeenCalledTimes(3);
      const stopLast = card[api](listener);
      const stopManualCleanup = card.onDestroy(stopLast);
      stopManualCleanup();
      app.callDestroyLifetimeFun?.();
      emit(app);
      expect(listener).toHaveBeenCalledTimes(3);
      stopLast();
      stopLast();
    },
  );

  it.each([false, true])(
    'deduplicates destruction callbacks and allows either disposer to remove them (cancel: %s)',
    cancel => {
      const app: HostBTSApp = {};
      hostGlobal.tt = app;
      const card = bindPage();
      const listener = vi.fn();
      const other = vi.fn();
      const stop = bindPage().onDestroy(listener);
      const duplicateStop = card.onDestroy(listener);
      expect(duplicateStop).toBe(stop);
      card.onDestroy(other);
      if (cancel) {
        duplicateStop();
        stop();
      }
      const capturedDestroy = app.callDestroyLifetimeFun;
      capturedDestroy?.();
      expect(listener).toHaveBeenCalledTimes(cancel ? 0 : 1);
      expect(other).toHaveBeenCalledTimes(1);
      capturedDestroy?.();
      stop();
      duplicateStop();
      expect(listener).toHaveBeenCalledTimes(cancel ? 0 : 1);
      expect(other).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps callback identity independent for each card and notification', () => {
    const first: HostBTSApp = {};
    const second: HostBTSApp = {};
    hostGlobal.multiApps = { first, second };
    hostGlobal.currentAppId = 'first';
    const firstCard = bindPage();
    hostGlobal.currentAppId = 'second';
    const secondCard = bindPage();
    const listener = vi.fn();
    const stop = firstCard.onUpdateData(listener);
    firstCard.onReload(listener);
    secondCard.onUpdateData(listener);
    first.updateCardData?.({ n: 1 });
    first.onAppReload?.({ n: 2 });
    second.updateCardData?.({ n: 3 });
    expect(listener).toHaveBeenCalledTimes(3);
    stop();
    first.updateCardData?.({ n: 4 });
    first.onAppReload?.({ n: 5 });
    second.updateCardData?.({ n: 6 });
    expect(listener).toHaveBeenCalledTimes(5);
    first.callDestroyLifetimeFun?.();
    first.onAppReload?.({ n: 7 });
    second.updateCardData?.({ n: 8 });
    expect(listener).toHaveBeenCalledTimes(6);
    second.callDestroyLifetimeFun?.();
  });

  it('merges static data and Native-processed initial data, keeps getInitData read-only without overwriting DSL __initData, syncs reload/globalProps even with pre-existing own callbacks, and does not short-circuit C++ BTSRuntime::Destroy', () => {
    const initialUpdateData = { processed: true, count: 1 };
    const nativeListeners = new Map<
      string,
      Set<(event: HostMessageEvent) => void>
    >();
    const nativeProxy: HostContextProxy = {
      dispatchEvent: vi.fn(),
      addEventListener: vi.fn(
        <T = unknown>(
          type: string,
          listener: (event: HostMessageEvent<T>) => void,
        ) => {
          let set = nativeListeners.get(type);
          if (!set) {
            set = new Set();
            nativeListeners.set(type, set);
          }
          set.add(listener as (event: HostMessageEvent) => void);
        },
      ),
      removeEventListener: vi.fn(
        <T = unknown>(
          type: string,
          listener: (event: HostMessageEvent<T>) => void,
        ) => {
          nativeListeners
            .get(type)
            ?.delete(listener as (event: HostMessageEvent) => void);
        },
      ),
    };

    const existingUpdateGlobalProps = vi.fn();
    const existingReload = vi.fn();
    const existingDestroySpy = vi.fn();
    const app: HostBTSApp = {
      nativeAppId: 'card-42',
      _params: {
        appGUID: 'guid-42',
        cardType: 'react_nodiff',
        initData: { raw: true, fromTemplate: 'yes', count: 0 },
        updateData: initialUpdateData,
      },
      lynx: {
        __initData: { dslState: 'initial' },
        __globalProps: { appVer: '1.0.0' },
        getNative: () => nativeProxy,
      },
      updateGlobalProps: existingUpdateGlobalProps,
      onAppReload: existingReload,
      callDestroyLifetimeFun: existingDestroySpy,
    };

    // Simulate real lynx-core pageGlobal (no globalThis.lynx / globalThis.tt, bound via multiApps[currentAppId]):
    hostGlobal.currentAppId = 'card-42';
    hostGlobal.multiApps = { 'card-42': app };

    // Native-processed data overlays static template data; Runtime does not execute processors:
    expect(bindPage().getInitData()).toEqual({
      raw: true,
      fromTemplate: 'yes',
      processed: true,
      count: 1,
    });

    // Simulate DSL updating lynx.__initData on incremental update; read-only bindPage().getInitData() must NOT overwrite it:
    app.lynx!.__initData = { dslState: 'updated-by-dsl', count: 42 };
    expect(bindPage().getInitData()).toEqual({
      raw: true,
      fromTemplate: 'yes',
      processed: true,
      count: 1,
    });
    expect(app.lynx!.__initData).toEqual({
      dslState: 'updated-by-dsl',
      count: 42,
    });

    expect(bindPage().getGlobalProps()).toEqual({ appVer: '1.0.0' });

    // Pre-existing callbacks on app are replaced when bindPage() takes ownership of host slots:
    app.updateGlobalProps?.({ appVer: '1.1.0' });
    expect(existingUpdateGlobalProps).not.toHaveBeenCalled();
    expect(bindPage().getGlobalProps()).toEqual({ appVer: '1.1.0' });

    // Even before subscribing to onAppReload, reload still syncs bindPage().getInitData() without invoking pre-existing app callbacks:
    app.onAppReload?.(
      { reloaded: 0, count: 5 },
      { processorName: 'preSubReloadProc' },
    );
    expect(existingReload).not.toHaveBeenCalled();
    expect(bindPage().getInitData()).toEqual({
      raw: true,
      fromTemplate: 'yes',
      count: 5,
      reloaded: 0,
    });

    const reloadSpy = vi.fn(() => {
      // Inside onAppReload callback, bindPage().getInitData() overlays reload data onto static _params.initData without retaining prior dynamic keys:
      expect(bindPage().getInitData()).toEqual({
        raw: true,
        fromTemplate: 'yes',
        count: 10,
        reloaded: 1,
      });
    });
    const updateSpy = vi.fn();
    const destroySpy = vi.fn();

    const unsubReload = bindPage().onReload(reloadSpy);
    bindPage().onUpdateData(updateSpy);
    bindPage().onDestroy(destroySpy);

    // Forward second argument options ({ processorName }) from C++ App::OnAppReload and sync bindPage().getInitData():
    app.onAppReload?.(
      { reloaded: 1, count: 10 },
      { processorName: 'reloadProc' },
    );
    expect(reloadSpy).toHaveBeenCalledWith(
      { reloaded: 1, count: 10 },
      { processorName: 'reloadProc' },
    );
    expect(bindPage().getInitData()).toEqual({
      raw: true,
      fromTemplate: 'yes',
      count: 10,
      reloaded: 1,
    });

    // After unsubscribing onAppReload, subsequent reload still syncs bindPage().getInitData():
    unsubReload();
    app.onAppReload?.(
      { count: 20 },
      { processorName: 'postUnsubReloadProc' },
    );
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(bindPage().getInitData()).toEqual({
      raw: true,
      fromTemplate: 'yes',
      count: 20,
    });
    app.onAppReload?.(undefined as unknown as Record<string, unknown>);
    expect(bindPage().getInitData()).toEqual({
      raw: true,
      fromTemplate: 'yes',
      count: 0,
    });

    app.updateCardData?.({ count: 30 });
    expect(updateSpy).toHaveBeenCalledTimes(1);

    // Simulate C++ BTSRuntime::Destroy (`if (nativeProxy.HasEventListener("__DestroyLifetime")) ... else app.callDestroyLifetimeFun()`):
    if ((nativeListeners.get(NATIVE_EVENT_DESTROY_LIFETIME)?.size ?? 0) > 0) {
      for (const fn of nativeListeners.get(NATIVE_EVENT_DESTROY_LIFETIME)!) {
        fn({ type: NATIVE_EVENT_DESTROY_LIFETIME, data: undefined });
      }
    } else {
      app.callDestroyLifetimeFun?.();
    }

    // Only Runtime destroy listeners run; pre-existing app callbacks are never chained:
    expect(existingDestroySpy).not.toHaveBeenCalled();
    expect(destroySpy).toHaveBeenCalledTimes(1);
    app.updateGlobalProps?.({ appVer: 'post-destroy' });
    expect(existingUpdateGlobalProps).not.toHaveBeenCalled();
    expect(bindPage().getGlobalProps()).toEqual({ appVer: '1.1.0' });

    // Listeners are cleaned up on destroy:
    app.updateCardData?.({ count: 31 });
    expect(updateSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps captured handles bound to their cards across repeated bindPage() calls, and preserves globalProps sync after unsubscribe without chaining pre-existing callbacks', () => {
    hostGlobal.lynx = { __globalProps: { theme: 'host-shared' } };

    const prevUpdateGlobalProps = vi.fn();
    const app1: HostBTSApp = {
      _params: { appGUID: 'card-1', cardType: 'react_nodiff' },
      lynx: { __globalProps: { theme: 'light' } },
      updateGlobalProps: prevUpdateGlobalProps,
    };
    const app2: HostBTSApp = {
      _params: { appGUID: 'card-2', cardType: 'react_nodiff' },
      lynx: { __globalProps: { theme: 'card2-initial' } },
    };

    hostGlobal.multiApps = { 'card-1': app1 };
    hostGlobal.currentAppId = 'card-1';
    const card1 = bindPage();

    const spy1 = vi.fn();
    const spy2 = vi.fn();
    const unsub1 = bindPage().onGlobalPropsChanged(spy1);
    const unsub2 = bindPage().onGlobalPropsChanged(spy2);

    // Simulate card-2 loading in the same LynxGroup and calling bindPage():
    hostGlobal.multiApps['card-2'] = app2;
    hostGlobal.currentAppId = 'card-2';
    const card2 = bindPage();

    expect(bindPage()).toBe(card2);
    hostGlobal.currentAppId = 'card-1';
    expect(bindPage()).toBe(card1);
    hostGlobal.currentAppId = 'card-2';
    expect(card1).not.toBe(card2);

    app1.updateGlobalProps?.({ theme: 'dark' });
    expect(prevUpdateGlobalProps).not.toHaveBeenCalled();
    expect(spy1).toHaveBeenCalledWith({ theme: 'dark' });
    expect(spy2).toHaveBeenCalledWith({ theme: 'dark' });
    expect(card1.getGlobalProps()).toEqual({ theme: 'dark' });
    expect(card1.getGlobalProps()).toEqual({ theme: 'dark' });
    expect(card2.getGlobalProps()).toEqual({ theme: 'card2-initial' });

    // Updating app1 must NOT pollute hostGlobal.lynx.__globalProps or card-2:
    expect(hostGlobal.lynx.__globalProps).toEqual({ theme: 'host-shared' });

    // Out-of-order unsubscribe (unsub1 first, then unsub2) keeps automatic sync active on app1 while card-1 is alive:
    unsub1();
    unsub2();
    app1.updateGlobalProps?.({ theme: 'card1-after-unsub' });
    expect(prevUpdateGlobalProps).not.toHaveBeenCalled();
    expect(spy1).toHaveBeenCalledTimes(1);
    expect(spy2).toHaveBeenCalledTimes(1);
    expect(card1.getGlobalProps()).toEqual({ theme: 'card1-after-unsub' });

    // On card-2, getGlobalProps also continues to work after onGlobalPropsChanged unsubscribes:
    const unsubApp2 = card2.onGlobalPropsChanged(vi.fn());
    unsubApp2();
    app2.updateGlobalProps?.({ theme: 'card2-after-unsub' });
    expect(card2.getGlobalProps()).toEqual({ theme: 'card2-after-unsub' });

    // When card-1 is destroyed, its Runtime listeners stop while card-2 remains active:
    app1.callDestroyLifetimeFun?.();
    app1.updateGlobalProps?.({ theme: 'ignored-after-destroy' });
    expect(prevUpdateGlobalProps).not.toHaveBeenCalled();
    expect(card1.getGlobalProps()).toEqual({ theme: 'card1-after-unsub' });
    expect(bindPage()).toBe(card2);
  });

  it('consumes tt.updateCardData directly across cardTypes without requiring getCoreContext, and runs all destroy cleanups even if a destroy listener throws', () => {
    const initialData = { a: 0 };
    const prevUpdateCardData = vi.fn();
    const app1: HostBTSApp = {
      _params: {
        appGUID: 'card-1',
        cardType: 'react_nodiff',
        updateData: initialData,
      },
      lynx: { __initData: { dslState: true } },
      updateCardData: prevUpdateCardData,
    };
    const app2: HostBTSApp = {
      _params: { appGUID: 'card-2', cardType: 'react' },
      lynx: { __initData: { card: 2 } },
    };

    hostGlobal.multiApps = { 'card-1': app1, 'card-2': app2 };
    hostGlobal.currentAppId = 'card-1';
    const card1 = bindPage();

    bindPage().onDestroy(() => {
      throw new Error('bts destroy error');
    });

    const received1: Array<{ data: unknown; options: unknown }> = [];
    const unsub1 = bindPage().onUpdateData((data, options) => {
      received1.push({ data, options });
    });
    const afterThrowDestroySpy = vi.fn();
    bindPage().onDestroy(afterThrowDestroySpy);

    hostGlobal.currentAppId = 'card-2';
    const card2 = bindPage();
    const received2 = vi.fn();
    const unsub2 = card2.onUpdateData(received2);
    expect(typeof app2.updateCardData).toBe('function');
    app2.updateCardData?.({ c: 3 });
    expect(received2).toHaveBeenCalledExactlyOnceWith({ c: 3 }, {
      resetPageData: false,
      processorName: undefined,
    });
    unsub2();
    app2.updateCardData?.({ c: 4 });
    expect(received2).toHaveBeenCalledTimes(1);

    // GlobalProps updates delivered after bindPage() and before the first getGlobalProps() read are captured:
    app2.updateGlobalProps?.({ syncedBeforeRead: true });
    expect(card2.getGlobalProps()).toEqual({ syncedBeforeRead: true });
    expect(typeof app1.onAppReload).toBe('function');

    app1.updateCardData?.({ b: 2 }, { type: 1, processorName: 'pReset' });
    app1.updateCardData?.({ d: 4 }, { type: 0, processorName: 'pLive' });

    expect(prevUpdateCardData).not.toHaveBeenCalled();
    expect(received1).toEqual([
      {
        data: { b: 2 },
        options: { resetPageData: true, processorName: 'pReset' },
      },
      {
        data: { d: 4 },
        options: { resetPageData: false, processorName: 'pLive' },
      },
    ]);
    // Incremental updateCardData does not mutate initial data snapshot:
    expect(card1.getInitData()).toEqual(initialData);

    expect(() => app1.callDestroyLifetimeFun?.()).toThrow('bts destroy error');
    expect(afterThrowDestroySpy).toHaveBeenCalledTimes(1);
    app1.updateCardData?.({ e: 5 });
    expect(prevUpdateCardData).not.toHaveBeenCalled();
    expect(received1).toHaveLength(2);
    expect(card1.getGlobalProps()).toEqual({});
    expect(card1.getGlobalProps()).toBe(card1.getGlobalProps());

    unsub1();
  });

  it('uses direct host updates on Web even with the legacy react cardType', () => {
    const app: HostBTSApp = {
      _params: { appGUID: 'web-card', cardType: 'react' },
    };
    hostGlobal.SystemInfo = { platform: 'web' };
    const getCoreContext = vi.fn(() => {
      throw new Error('unexpected forwarding');
    });
    hostGlobal.lynx = { getApp: () => app, getCoreContext };
    const card = bindPage();
    const listener = vi.fn();
    card.onUpdateData(listener);
    app.updateCardData?.({ count: 1 });
    app.updateCardData?.({ count: 2 }, { type: 1 });
    expect(listener.mock.calls).toEqual([
      [{ count: 1 }, { resetPageData: false, processorName: undefined }],
      [{ count: 2 }, { resetPageData: true, processorName: undefined }],
    ]);
    expect(getCoreContext).not.toHaveBeenCalled();
    app.callDestroyLifetimeFun?.();
    app.updateCardData?.({ count: 3 });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it.each([
    { sharedHost: false, wrapDestroy: false },
    { sharedHost: true, wrapDestroy: false },
    { sharedHost: false, wrapDestroy: true },
    { sharedHost: true, wrapDestroy: true },
  ])(
    'keeps the dying card bound through callbacks and final cleanup ($sharedHost, wrapped: $wrapDestroy)',
    ({ sharedHost, wrapDestroy }) => {
      const app1: HostBTSApp = {
        _params: {
          appGUID: 'destroying-card',
          cardType: 'react_nodiff',
          initData: { initial: 'card-1' },
        },
        lynx: { __globalProps: { theme: 'card-1' } },
        callDestroyLifetimeFun: vi.fn(() => {
          expect(card1.getGlobalProps()).toEqual({ theme: 'card-1' });
        }),
      };
      const app2: HostBTSApp = {
        _params: { appGUID: 'next-card', cardType: 'react_nodiff' },
      };
      if (sharedHost) {
        hostGlobal.multiApps = { 'card-1': app1, 'card-2': app2 };
        hostGlobal.currentAppId = 'card-1';
      } else {
        hostGlobal.lynx = { getApp: () => app1 };
      }
      const originalDestroy = app1.callDestroyLifetimeFun;
      const card1 = bindPage();
      let card2: ReturnType<typeof bindPage> | undefined;
      const capturedDestroy = app1.callDestroyLifetimeFun;
      const hostWrapper = () => capturedDestroy?.();
      if (wrapDestroy) {
        app1.callDestroyLifetimeFun = hostWrapper;
      }
      const seenThemes: unknown[] = [];
      bindPage().onDestroy(() => {
        seenThemes.push(card1.getGlobalProps()['theme']);
        expect(card1.getInitData()).toEqual({ initial: 'card-1' });
        expect(card1.getGlobalProps()).toEqual({ theme: 'card-1' });
        if (sharedHost) {
          expect(bindPage()).toBe(card2);
          expect(card1).not.toBe(card2);
        }
        throw new Error('destroy callback failed');
      });
      bindPage().onDestroy(() => {
        seenThemes.push(card1.getGlobalProps()['theme']);
      });

      if (sharedHost) {
        hostGlobal.currentAppId = 'card-2';
        card2 = bindPage();
        // Native may detach the dying card before delivering its final notification.
        delete hostGlobal.multiApps!['card-1'];
      }

      expect(() => app1.callDestroyLifetimeFun?.()).toThrow(
        'destroy callback failed',
      );
      expect(seenThemes).toEqual(['card-1', 'card-1']);
      if (wrapDestroy) {
        expect(app1.callDestroyLifetimeFun).toBe(hostWrapper);
      }
      if (originalDestroy) {
        expect(originalDestroy).not.toHaveBeenCalled();
      }
      if (sharedHost) {
        expect(bindPage()).toBe(card2);
      }
    },
  );
  it.each(['react', 'react_nodiff'])(
    'rejects all new registrations during and after %s card destruction without reviving host hooks',
    (cardType) => {
      const proxy = {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      };
      const app: HostBTSApp = {
        nativeAppId: 'last-card',
        _params: { appGUID: 'final-guid', cardType, initData: { seed: 1 } },
        lynx: {
          __globalProps: { theme: 'final' },
          getCoreContext: () => proxy,
        },
      };
      hostGlobal.tt = app;
      const card = bindPage();
      const reloadSpy = vi.fn();
      const stop = card.onReload(reloadSpy);
      const registrations = [
        () => card.onUpdateData(vi.fn()),
        () => card.onGlobalPropsChanged(vi.fn()),
        () => card.onReload(vi.fn()),
        () => card.onGlobalEvent('evt', vi.fn()),
        () => card.onDestroy(vi.fn()),
        () => card.setEventHandler(vi.fn()),
        () => bindPage().onDestroy(vi.fn()),
      ];
      const check = () => {
        for (const register of registrations) {
          expect(register).toThrow(/destroying or destroyed/);
        }
        expect(card.getInitData()).toEqual({ seed: 1 });
        expect(card.getGlobalProps()).toEqual({ theme: 'final' });
        stop();
        stop();
      };
      card.onDestroy(check);
      app.callDestroyLifetimeFun?.();
      delete app._params;
      app.lynx!.__globalProps = { theme: 'changed after destroy' };
      app.updateGlobalProps?.({ theme: 'ignored after destroy' });
      app.onAppReload?.({ seed: 2 });
      check();
      expect(reloadSpy).not.toHaveBeenCalled();
      expect(proxy.addEventListener).not.toHaveBeenCalled();
      expect(proxy.dispatchEvent).not.toHaveBeenCalled();
      expect(app.updateCardData).toBeUndefined();
    },
  );
});

describe('BTS host services', () => {
  it('reads host info through a bound card, retaining object identity', () => {
    hostGlobal.tt = { lynx: {} };
    const globalInfo = {
      platform: 'global',
      lynxSdkVersion: '3.1',
      deviceMode: 'tablet',
    };
    const lynxInfo = { platform: 'lynx' };
    hostGlobal.SystemInfo = globalInfo;
    hostGlobal.lynx = { SystemInfo: lynxInfo };
    expect(services.bindPage().getSystemInfo()).toBe(globalInfo);
    expect(services.bindPage().getSystemInfo()['deviceMode']).toBe(
      'tablet',
    );
    delete hostGlobal.SystemInfo;
    expect(services.bindPage().getSystemInfo()).toBe(lynxInfo);
    delete hostGlobal.lynx.SystemInfo;
    expect(services.bindPage().getSystemInfo()).toEqual({});
    expectTypeOf<import('../src/bts.js').LynxSystemInfo>().toEqualTypeOf<
      import('../src/index.js').LynxSystemInfo
    >();
    expectTypeOf<import('../src/bts.js').CreatePipelineOptions>().toEqualTypeOf<
      import('../src/index.js').CreatePipelineOptions
    >();
  });

  it('resolves card info before global and host info, falling back when absent', () => {
    const cardInfo = { platform: 'card' };
    const globalInfo = { platform: 'global' };
    const hostInfo = { platform: 'host' };
    const app: HostBTSApp = { lynx: { SystemInfo: cardInfo } };
    hostGlobal.tt = app;
    hostGlobal.SystemInfo = globalInfo;
    hostGlobal.lynx = { SystemInfo: hostInfo };
    const card = services.bindPage();
    expect(card.getSystemInfo()).toBe(cardInfo);
    expect(services.bindPage().getSystemInfo()).toBe(cardInfo);
    for (const absent of [undefined, null]) {
      app.lynx!.SystemInfo = absent as unknown as LynxSystemInfo;
      expect(card.getSystemInfo()).toBe(globalInfo);
      hostGlobal.SystemInfo = absent as unknown as LynxSystemInfo;
      expect(card.getSystemInfo()).toBe(hostInfo);
      hostGlobal.lynx.SystemInfo = absent as unknown as LynxSystemInfo;
      expect(card.getSystemInfo()).toEqual({});
      hostGlobal.SystemInfo = globalInfo;
      hostGlobal.lynx.SystemInfo = hostInfo;
    }
  });

  it('normalizes missing update data to an empty record on direct updates', () => {
    const app: HostBTSApp = {
      _params: { cardType: 'react' },
      lynx: { SystemInfo: { platform: 'web' } },
    };
    hostGlobal.tt = app;
    const listener = vi.fn();
    const reloadListener = vi.fn();
    const page = services.bindPage();
    page.onUpdateData(listener);
    page.onReload(reloadListener);
    (
      app.updateCardData as ((
        data?: Record<string, unknown>,
        options?: { type?: number; processorName?: string },
      ) => void)
    )?.(undefined, { type: 0, processorName: '' });
    expect(listener).toHaveBeenCalledExactlyOnceWith({}, {
      resetPageData: false,
      processorName: undefined,
    });
    (
      app.onAppReload as ((
        data?: Record<string, unknown>,
        options?: { processorName?: string },
      ) => void)
    )?.(undefined, { processorName: '' });
    expect(reloadListener).toHaveBeenCalledExactlyOnceWith({}, {
      processorName: undefined,
    });
  });

  it('supports non-configurable web-core lazy RPC accessors and overrides inherited prototype methods without invoking legacy host hooks', () => {
    const proto = {
      updateGlobalProps: vi.fn(),
      onAppReload: vi.fn(() => {
        throw new TypeError('legacy ReactApp.onAppReload requires appInstance');
      }),
      callDestroyLifetimeFun: vi.fn(() => {
        throw new TypeError('legacy ReactApp.callDestroyLifetimeFun');
      }),
    };
    const app = Object.create(proto) as HostBTSApp;
    const rpcSlots: Record<string, unknown> = {};
    for (
      const key of [
        'updateCardData',
        'updateGlobalProps',
        'callDestroyLifetimeFun',
      ] as const
    ) {
      let current: unknown = undefined;
      Object.defineProperty(app, key, {
        configurable: false,
        get() {
          return current;
        },
        set(value: unknown) {
          current = value;
          rpcSlots[key] = value;
        },
      });
    }
    hostGlobal.tt = app;
    const page = services.bindPage();

    // Inherited prototype methods (such as legacy ReactApp.prototype.onAppReload)
    // must NOT be chained when bindPage() owns the slot:
    const reloadSpy = vi.fn();
    const stopReload = page.onReload(reloadSpy);
    expect(() => app.onAppReload?.({ n: 1 })).not.toThrow();
    expect(proto.onAppReload).not.toHaveBeenCalled();
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    stopReload();
    expect(() => app.onAppReload?.({ n: 2 })).not.toThrow();
    expect(proto.onAppReload).not.toHaveBeenCalled();
    expect(reloadSpy).toHaveBeenCalledTimes(1);

    // Non-configurable web-core { get, set } accessor supports subscribe -> unsubscribe -> resubscribe -> destroy without TypeError:
    const update1 = vi.fn();
    const stopUpdate1 = page.onUpdateData(update1);
    const installedUpdateWrapper = rpcSlots['updateCardData'];
    expect(typeof installedUpdateWrapper).toBe('function');
    expect(() => stopUpdate1()).not.toThrow();
    // Slot wrapper remains installed once without re-triggering setter churn:
    expect(rpcSlots['updateCardData']).toBe(installedUpdateWrapper);

    const update2 = vi.fn();
    page.onUpdateData(update2);
    app.updateCardData?.({ n: 2 });
    expect(update1).not.toHaveBeenCalled();
    expect(update2).toHaveBeenCalledExactlyOnceWith({ n: 2 }, {
      resetPageData: false,
      processorName: undefined,
    });

    // Baseline sync completes before listener fail-fast exception propagation:
    const skippedAfterThrow = vi.fn();
    page.onGlobalPropsChanged(() => {
      throw new Error('props listener boom');
    });
    page.onGlobalPropsChanged(skippedAfterThrow);
    expect(() => app.updateGlobalProps?.({ theme: 'synced' })).toThrow(
      'props listener boom',
    );
    expect(page.getGlobalProps()).toEqual({ theme: 'synced' });
    expect(skippedAfterThrow).not.toHaveBeenCalled();

    page.onReload(() => {
      throw new Error('reload listener boom');
    });
    page.onReload(skippedAfterThrow);
    expect(() => app.onAppReload?.({ reloaded: 1 })).toThrow(
      'reload listener boom',
    );
    expect(page.getInitData()).toEqual({ reloaded: 1 });
    expect(skippedAfterThrow).not.toHaveBeenCalled();

    expect(() => app.callDestroyLifetimeFun?.()).not.toThrow();
    app.updateCardData?.({ n: 3 });
    expect(update2).toHaveBeenCalledTimes(1);
  });

  it.each(
    [
      ['2.14.1', false],
      ['3.0', false],
      ['3.0.9', false],
      ['3.1.0', true],
      ['4.0', true],
      [undefined, false],
    ] as const,
  )('uses SDK %s to select the BTS start signature', (version, modern) => {
    const pipeline = { pipelineID: 'bts', pipelineOrigin: 'host' };
    const start = vi.fn();
    hostGlobal.tt = {
      lynx: {
        SystemInfo: { lynxSdkVersion: version },
        performance: {
          _generatePipelineOptions: () => pipeline,
          _onPipelineStart: start,
        },
      },
    };
    // Card information is authoritative, even when it has no version field.
    hostGlobal.SystemInfo = { lynxSdkVersion: '9.0' };
    expect(services.bindPage().createPipeline()).toBe(pipeline);
    expect(start.mock.calls).toEqual(modern ? [['bts', pipeline]] : [['bts']]);
  });

  it('uses host version and performance for a lightweight bound card', () => {
    hostGlobal.tt = {};
    const pipeline = { pipelineID: 'lightweight' };
    const perf = {
      _generatePipelineOptions: vi.fn(() => pipeline),
      _onPipelineStart: vi.fn(),
      _markTiming: vi.fn(),
    };
    hostGlobal.lynx = {
      performance: perf,
      SystemInfo: { lynxSdkVersion: '3.1' },
    };
    expect(services.bindPage().createPipeline()).toBe(pipeline);
    expect(perf._onPipelineStart).toHaveBeenCalledExactlyOnceWith(
      'lightweight',
      pipeline,
    );
    services.bindPage().markTiming(pipeline, 'key');
    expect(perf._markTiming).toHaveBeenCalledExactlyOnceWith(
      'lightweight',
      'key',
    );
  });

  it('fills the original pipeline and prefers Id binding while preserving method this', () => {
    const pipeline = {
      pipelineID: 'bts',
      needTimestamps: true,
      metadata: 'host',
    };
    const perf = {
      _generatePipelineOptions: vi.fn(() => pipeline),
      _onPipelineStart: vi.fn(),
      _bindPipelineIdWithTimingFlag: vi.fn(),
      _bindPipelineIDWithTimingFlag: vi.fn(),
      _markTiming: vi.fn(),
    };
    hostGlobal.tt = {
      lynx: { performance: perf, SystemInfo: { lynxSdkVersion: '4.2' } },
    };
    const card = services.bindPage();
    expect(
      card.createPipeline(
        Object.freeze({
          pipelineOrigin: 'update',
          needTimestamps: false,
          timingFlag: 'flag',
          dsl: 'custom',
          stage: 'render',
        }),
      ),
    ).toBe(pipeline);
    expect(pipeline).toEqual({
      pipelineID: 'bts',
      pipelineOrigin: 'update',
      needTimestamps: false,
      dsl: 'custom',
      stage: 'render',
      metadata: 'host',
    });
    expect(perf._onPipelineStart).toHaveBeenCalledExactlyOnceWith(
      'bts',
      pipeline,
    );
    expect(perf._bindPipelineIdWithTimingFlag).toHaveBeenCalledExactlyOnceWith(
      'bts',
      'flag',
    );
    expect(perf._bindPipelineIDWithTimingFlag).not.toHaveBeenCalled();
    card.markTiming(pipeline, 'always');
    expect(perf._markTiming).toHaveBeenCalledExactlyOnceWith('bts', 'always');
    for (
      const method of [
        perf._generatePipelineOptions,
        perf._onPipelineStart,
        perf._bindPipelineIdWithTimingFlag,
        perf._markTiming,
      ]
    ) {
      expect(method.mock.contexts.every(context => context === perf)).toBe(
        true,
      );
    }
  });

  it('binds timing flags via _bindPipelineIdWithTimingFlag and ignores omitted or empty flags', () => {
    hostGlobal.tt = {};
    const bind = vi.fn();
    const pipeline = {
      pipelineID: 'bts',
      needTimestamps: true,
      pipelineOrigin: 'host',
      dsl: 'host',
      stage: 'host',
    };
    hostGlobal.lynx = {
      performance: {
        _generatePipelineOptions: () => pipeline,
        _bindPipelineIdWithTimingFlag: bind,
      },
    };
    services.bindPage().createPipeline();
    services.bindPage().createPipeline({ timingFlag: '' });
    expect(bind).not.toHaveBeenCalled();
    services.bindPage().createPipeline({
      timingFlag: 'fallback',
      pipelineOrigin: '',
      dsl: '',
      stage: '',
      needTimestamps: false,
    });
    expect(bind).toHaveBeenCalledExactlyOnceWith('bts', 'fallback');
    expect(pipeline).toEqual({
      pipelineID: 'bts',
      needTimestamps: false,
      pipelineOrigin: '',
      dsl: '',
      stage: '',
    });
  });

  it('isolates two bound cards and guards both handles during and after destruction', () => {
    const firstPerf = {
      _generatePipelineOptions: vi.fn(() => ({ pipelineID: 'same' })),
      _markTiming: vi.fn(),
    };
    const secondPerf = {
      _generatePipelineOptions: vi.fn(() => ({ pipelineID: 'same' })),
      _markTiming: vi.fn(),
    };
    const unrelatedPerf = {
      _generatePipelineOptions: vi.fn(),
      _markTiming: vi.fn(),
    };
    const first: HostBTSApp = {
      nativeAppId: 'first',
      lynx: { SystemInfo: { platform: 'first' }, performance: firstPerf },
    };
    const second: HostBTSApp = {
      nativeAppId: 'second',
      lynx: { SystemInfo: { platform: 'second' }, performance: secondPerf },
    };
    hostGlobal.multiApps = { first, second };
    hostGlobal.currentAppId = 'first';
    hostGlobal.lynx = { performance: unrelatedPerf };
    const firstCard = services.bindPage();
    hostGlobal.currentAppId = 'second';
    const secondCard = services.bindPage();
    firstCard.createPipeline();
    secondCard.createPipeline();
    firstCard.markTiming('same', 'first');
    secondCard.markTiming('same', 'second');
    expect(firstCard.getSystemInfo()).toBe(first.lynx!.SystemInfo);
    expect(secondCard.getSystemInfo()).toBe(second.lynx!.SystemInfo);
    expect(firstPerf._markTiming).toHaveBeenCalledExactlyOnceWith(
      'same',
      'first',
    );
    expect(secondPerf._markTiming).toHaveBeenCalledExactlyOnceWith(
      'same',
      'second',
    );
    firstCard.onDestroy(() => {
      expect(firstCard.isDestroyed()).toBe(true);
      expect(firstCard.createPipeline()).toBeUndefined();
      firstCard.markTiming('same', 'destroying');
    });
    first.callDestroyLifetimeFun?.();
    delete hostGlobal.multiApps['first'];
    services.bindPage().createPipeline();
    expect(secondPerf._generatePipelineOptions).toHaveBeenCalledTimes(2);
    firstCard.markTiming('same', 'destroyed');
    expect(firstCard.createPipeline()).toBeUndefined();
    expect(firstCard.getSystemInfo()).toBe(first.lynx!.SystemInfo);
    second.callDestroyLifetimeFun?.();
    delete hostGlobal.multiApps;
    delete hostGlobal.currentAppId;
    expect(() => services.bindPage()).toThrow(/Unable to resolve/);
    expect(secondCard.createPipeline()).toBeUndefined();
    secondCard.markTiming('same', 'detached');
    expect(unrelatedPerf._generatePipelineOptions).not.toHaveBeenCalled();
    expect(unrelatedPerf._markTiming).not.toHaveBeenCalled();
    expect(firstPerf._markTiming).toHaveBeenCalledTimes(1);
    expect(secondPerf._markTiming).toHaveBeenCalledTimes(1);
    hostGlobal.tt = { lynx: { performance: secondPerf } };
    services.bindPage().createPipeline();
    expect(secondPerf._generatePipelineOptions).toHaveBeenCalledTimes(3);
  });

  it('keeps card info readable after host detachment during destruction and never touches performance', () => {
    const info = { platform: 'card' };
    const perf = { _generatePipelineOptions: vi.fn(), _markTiming: vi.fn() };
    const app: HostBTSApp = { lynx: { SystemInfo: info, performance: perf } };
    hostGlobal.tt = app;
    const card = services.bindPage();
    const check = () => {
      expect(card.getSystemInfo()).toBe(info);
      expect(card.createPipeline()).toBeUndefined();
      card.markTiming('late', 'key');
    };
    card.onDestroy(() => {
      delete hostGlobal.tt;
      check();
    });
    app.callDestroyLifetimeFun?.();
    check();
    expect(perf._generatePipelineOptions).not.toHaveBeenCalled();
    expect(perf._markTiming).not.toHaveBeenCalled();
  });

  it('does not borrow unrelated global performance for a resolved card and tolerates missing capabilities', () => {
    const unrelated = vi.fn();
    hostGlobal.lynx = {
      performance: {
        _generatePipelineOptions: unrelated,
        _markTiming: unrelated,
      },
    };
    hostGlobal.tt = { lynx: {} };
    const card = services.bindPage();
    expect(card.createPipeline()).toBeUndefined();
    expect(card.markTiming('id', 'key')).toBeUndefined();
    expect(unrelated).not.toHaveBeenCalled();
  });

  it('ignores absent host pipelines, missing methods, missing IDs and empty keys', () => {
    hostGlobal.tt = {};
    expect(services.bindPage().createPipeline()).toBeUndefined();
    expect(services.bindPage().markTiming('id', 'key')).toBeUndefined();
    const perf: HostPerformanceObject = {
      _onPipelineStart: vi.fn(),
      _markTiming: vi.fn(),
    };
    hostGlobal.lynx = { performance: perf };
    expect(services.bindPage().createPipeline()).toBeUndefined();
    for (const result of [undefined, null, {}, { pipelineID: '' }]) {
      perf._generatePipelineOptions = () => result;
      expect(services.bindPage().createPipeline()).toBeUndefined();
    }
    expect(perf._onPipelineStart).not.toHaveBeenCalled();
    for (const pipeline of [undefined, {}, '', { pipelineID: '' }]) {
      services.bindPage().markTiming(pipeline, 'key');
    }
    services.bindPage().markTiming('valid', '');
    expect(perf._markTiming).not.toHaveBeenCalled();
    services.bindPage().markTiming('valid', 'always');
    expect(perf._markTiming).toHaveBeenCalledExactlyOnceWith('valid', 'always');
    hostGlobal.lynx.performance = {
      _generatePipelineOptions: () => ({ pipelineID: 'minimal' }),
    };
    expect(services.bindPage().createPipeline({ timingFlag: 'no-binder' }))
      .toEqual({
        pipelineID: 'minimal',
      });
    expect(services.bindPage().markTiming('minimal', 'key')).toBeUndefined();
  });
});

function createHostEventEmitter(
  callLynxSetModule?: (method: string, args: unknown[]) => void,
) {
  const events = new Map<
    string,
    Array<{ listener: (...args: unknown[]) => void; context?: unknown }>
  >();
  const addListenerSpy = vi.fn(
    (
      eventName: string,
      listener: (...args: unknown[]) => void,
      context?: unknown,
    ) => {
      if (eventName === 'keyboardstatuschanged') {
        callLynxSetModule?.('switchKeyBoardDetect', [true]);
      }
      const list = events.get(eventName);
      if (list) {
        list.push({ listener, context });
      } else {
        events.set(eventName, [{ listener, context }]);
      }
    },
  );
  const removeListenerSpy = vi.fn(
    (eventName: string, listener: (...args: unknown[]) => void) => {
      const list = events.get(eventName);
      if (list) {
        const index = list.findIndex((item) => item.listener === listener);
        if (index !== -1) list.splice(index, 1);
      }
      // Mirrors lynx-core EventEmitter's unconditional switchKeyBoardDetect(false).
      if (eventName === 'keyboardstatuschanged') {
        callLynxSetModule?.('switchKeyBoardDetect', [false]);
      }
    },
  );
  const emitter = {
    addListenerSpy,
    removeListenerSpy,
    addListener: addListenerSpy,
    removeListener: removeListenerSpy,
    emit(eventName: string, data: unknown[] = []): void {
      const list = events.get(eventName);
      // Mirrors lynx-core EventEmitter's live Array.forEach + emitter `this`.
      list?.forEach(({ listener, context }) => {
        listener.apply(context ?? emitter, data);
      });
    },
    trigger(eventName: string, params: unknown): void {
      const list = events.get(eventName);
      list?.forEach(({ listener, context }) => {
        listener.call(context ?? emitter, params);
      });
    },
    count(eventName: string): number {
      return events.get(eventName)?.length ?? 0;
    },
  } satisfies HostGlobalEventEmitter & Record<string, unknown>;
  return emitter;
}

describe('BTS global events', () => {
  it('lazily resolves GlobalEventEmitter from the bound page lynx.getJSModule and fails explicitly when unavailable', () => {
    const lynxModuleEmitter = createHostEventEmitter();
    const getLynxJSModule = vi.fn((name: string) =>
      name === 'GlobalEventEmitter' ? lynxModuleEmitter : undefined
    );
    const app: HostBTSApp = {
      lynx: { getJSModule: getLynxJSModule },
    };
    hostGlobal.tt = app;

    const page = bindPage();
    expect(getLynxJSModule).not.toHaveBeenCalled();

    const seen: unknown[] = [];
    let receiver: unknown = 'unset';
    const stop1 = page.onGlobalEvent(
      'host:event',
      function(this: void, ...args) {
        receiver = this;
        seen.push(args);
      },
    );
    expect(getLynxJSModule).toHaveBeenCalledExactlyOnceWith(
      'GlobalEventEmitter',
    );
    expect(lynxModuleEmitter.count('host:event')).toBe(1);

    lynxModuleEmitter.emit('host:event', ['alpha', 2, { ok: true }]);
    lynxModuleEmitter.emit('host:event', []);
    lynxModuleEmitter.trigger('host:event', { triggered: true });
    expect(receiver).toBeUndefined();
    expect(seen).toEqual([
      ['alpha', 2, { ok: true }],
      [],
      [{ triggered: true }],
    ]);
    stop1();
    expect(lynxModuleEmitter.count('host:event')).toBe(0);

    delete app.lynx!.getJSModule;
    expect(() => page.onGlobalEvent('missing', vi.fn())).toThrow(
      /GlobalEventEmitter/,
    );
  });

  it('shares one host listener per event name, deduplicates callbacks, and avoids premature keyboard detector teardown', () => {
    const setModule = vi.fn();
    const emitter = createHostEventEmitter(setModule);
    hostGlobal.tt = {
      lynx: {
        getJSModule: (name) =>
          name === 'GlobalEventEmitter' ? emitter : undefined,
      },
    };
    const page = bindPage();

    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = page.onGlobalEvent('keyboardstatuschanged', first);
    const stopDuplicate = page.onGlobalEvent('keyboardstatuschanged', first);
    const stopSecond = page.onGlobalEvent('keyboardstatuschanged', second);

    expect(stopDuplicate).toBe(stopFirst);
    expect(emitter.count('keyboardstatuschanged')).toBe(1);
    expect(setModule.mock.calls).toEqual([['switchKeyBoardDetect', [true]]]);

    emitter.emit('keyboardstatuschanged', ['on', 320, 320]);
    expect(first).toHaveBeenCalledExactlyOnceWith('on', 320, 320);
    expect(second).toHaveBeenCalledExactlyOnceWith('on', 320, 320);

    // Disposing the first subscriber while `second` remains active must NOT call host removeListener:
    stopFirst();
    const stopReadded = page.onGlobalEvent('keyboardstatuschanged', first);
    stopFirst();
    stopDuplicate();
    expect(emitter.count('keyboardstatuschanged')).toBe(1);
    expect(setModule).toHaveBeenCalledTimes(1);

    emitter.emit('keyboardstatuschanged', ['off', 0, 0]);
    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledTimes(2);

    stopReadded();
    expect(setModule).toHaveBeenCalledTimes(1);
    stopSecond();
    expect(emitter.count('keyboardstatuschanged')).toBe(0);
    expect(setModule.mock.calls).toEqual([
      ['switchKeyBoardDetect', [true]],
      ['switchKeyBoardDetect', [false]],
    ]);
  });

  it('protects dispatch snapshot mutations and fails fast when a listener throws', () => {
    const emitter = createHostEventEmitter();
    hostGlobal.tt = {
      lynx: {
        getJSModule: (name) =>
          name === 'GlobalEventEmitter' ? emitter : undefined,
      },
    };
    const page = bindPage();

    const order: string[] = [];
    const firstFailure = new Error('global listener failed');
    let stopMiddle: () => void = vi.fn();
    page.onGlobalEvent('mutate', () => {
      order.push('first');
      stopMiddle();
      page.onGlobalEvent('mutate', () => {
        order.push('late');
      });
    });
    stopMiddle = page.onGlobalEvent('mutate', () => {
      order.push('middle-removed');
    });
    page.onGlobalEvent('mutate', () => {
      order.push('third');
    });

    emitter.emit('mutate', [1]);
    expect(order).toEqual(['first', 'third']);

    emitter.emit('mutate', [2]);
    expect(order).toEqual(['first', 'third', 'first', 'third', 'late']);

    page.onGlobalEvent('fail', () => {
      order.push('before-fail');
      throw firstFailure;
    });
    page.onGlobalEvent('fail', () => {
      order.push('after-fail');
    });
    expect(() => emitter.emit('fail', [])).toThrow(firstFailure);
    expect(order.at(-1)).toBe('before-fail');
  });

  it('defers host listener removal during global-event dispatch so sibling host listeners are not skipped', async () => {
    const setModule = vi.fn();
    const emitter = createHostEventEmitter(setModule);
    hostGlobal.tt = {
      lynx: {
        getJSModule: (name) =>
          name === 'GlobalEventEmitter' ? emitter : undefined,
      },
    };
    const page = bindPage();

    const order: string[] = [];
    let stopLast: () => void = vi.fn();
    stopLast = page.onGlobalEvent('once', () => {
      order.push('runtime');
      stopLast();
      // Adding and removing again in the same dispatch shares one deferred removal.
      page.onGlobalEvent('once', () => undefined)();
    });
    emitter.addListener('once', () => {
      order.push('direct-sibling');
    });

    emitter.emit('once', []);
    expect(order).toEqual(['runtime', 'direct-sibling']);
    expect(emitter.count('once')).toBe(2);

    await Promise.resolve();
    expect(emitter.count('once')).toBe(1);

    // Re-subscribing inside the same dispatch cancels deferred host removal so shared host detectors stay active.
    let stopKeyboard: () => void = vi.fn();
    const nextKeyboard = vi.fn();
    stopKeyboard = page.onGlobalEvent('keyboardstatuschanged', () => {
      stopKeyboard();
      page.onGlobalEvent('keyboardstatuschanged', nextKeyboard);
    });
    emitter.emit('keyboardstatuschanged', ['on']);
    await Promise.resolve();
    expect(setModule.mock.calls).toEqual([['switchKeyBoardDetect', [true]]]);
    emitter.emit('keyboardstatuschanged', ['off']);
    expect(nextKeyboard).toHaveBeenCalledExactlyOnceWith('off');
  });

  it('keeps LynxGroup pages isolated across async subscriptions and unsubscribes all global events before onDestroy and app.destroy()', async () => {
    const emitterA = createHostEventEmitter();
    const emitterB = createHostEventEmitter();
    const appA: HostBTSApp = {
      nativeAppId: 'card-a',
      lynx: {
        getJSModule: (name) =>
          name === 'GlobalEventEmitter' ? emitterA : undefined,
      },
    };
    const appB: HostBTSApp = {
      nativeAppId: 'card-b',
      lynx: {
        getJSModule: (name) =>
          name === 'GlobalEventEmitter' ? emitterB : undefined,
      },
    };
    hostGlobal.multiApps = { 'card-a': appA };
    hostGlobal.currentAppId = 'card-a';
    hostGlobal.lynx = {
      getApp: () => hostGlobal.multiApps?.[hostGlobal.currentAppId ?? ''],
      getJSModule: (name) =>
        hostGlobal.lynx?.getApp?.()?.lynx?.getJSModule?.(name),
    };
    const pageA = bindPage();

    // Load card-b so hostGlobal.currentAppId and hostGlobal.lynx.getApp() now point to card-b:
    hostGlobal.multiApps['card-b'] = appB;
    hostGlobal.currentAppId = 'card-b';
    const pageB = bindPage();

    await Promise.resolve();

    const eventsA: string[] = [];
    const listenerB = vi.fn();
    const stopA = pageA.onGlobalEvent<[string]>('shared:event', (value) => {
      eventsA.push(`first:${value}`);
      if (value === 'destroy-now') {
        appA.callDestroyLifetimeFun?.();
        // Simulate lynx-core app.destroy() clearing modules after callDestroyLifetimeFun:
        delete appA.lynx!.getJSModule;
      }
    });
    pageA.onGlobalEvent<[string]>('shared:event', (value) => {
      eventsA.push(`second:${value}`);
    });
    pageB.onGlobalEvent<[string]>('shared:event', listenerB);

    pageA.onDestroy(() => {
      expect(emitterA.count('shared:event')).toBe(0);
      emitterA.emit('shared:event', ['during-destroy']);
      eventsA.push('onDestroy');
    });

    expect(emitterA.count('shared:event')).toBe(1);
    expect(emitterB.count('shared:event')).toBe(1);

    emitterA.emit('shared:event', ['alive']);
    emitterB.emit('shared:event', ['for-b']);
    expect(eventsA).toEqual(['first:alive', 'second:alive']);
    expect(listenerB).toHaveBeenCalledExactlyOnceWith('for-b');

    const capturedHostDispatch = emitterA.addListenerSpy.mock.calls[0]![1];
    emitterA.emit('shared:event', ['destroy-now']);
    // Second listener on pageA is cancelled immediately when destruction begins:
    expect(eventsA).toEqual([
      'first:alive',
      'second:alive',
      'first:destroy-now',
      'onDestroy',
    ]);
    expect(emitterA.count('shared:event')).toBe(0);
    expect(emitterB.count('shared:event')).toBe(1);

    // Captured host listener and disposer are inert after destruction:
    capturedHostDispatch('stale');
    stopA();
    stopA();
    expect(eventsA).toHaveLength(4);

    // Page B remains active and isolated; broken page without own emitter does not hijack Page B via shared host.lynx:
    emitterB.emit('shared:event', ['still-live']);
    expect(listenerB).toHaveBeenCalledTimes(2);

    const appC: HostBTSApp = { nativeAppId: 'card-c' };
    hostGlobal.multiApps['card-c'] = appC;
    hostGlobal.currentAppId = 'card-c';
    const pageC = bindPage();
    hostGlobal.currentAppId = 'card-b';
    expect(() => pageC.onGlobalEvent('shared:event', vi.fn())).toThrow(
      /GlobalEventEmitter/,
    );
    expect(emitterB.count('shared:event')).toBe(1);
  });

  it('shares BTSPageScope across duplicate /bts module copies in the same JS realm without overwriting host slots', async () => {
    const app: HostBTSApp = { nativeAppId: 'dup-bts-card' };
    hostGlobal.tt = app;

    vi.resetModules();
    const firstCopy = await import('../src/bts.js');
    const pageA = firstCopy.bindPage();
    const reloadSpy = vi.fn();
    const globalPropsSpy = vi.fn();
    const destroySpy = vi.fn();
    pageA.onReload(reloadSpy);
    pageA.onGlobalPropsChanged(globalPropsSpy);
    pageA.onDestroy(destroySpy);
    const installedReload = app.onAppReload;
    const installedGlobalProps = app.updateGlobalProps;
    const installedDestroy = app.callDestroyLifetimeFun;

    // Simulate a second bundled copy of @lynx-js/lynx-runtime/bts in the same realm:
    vi.resetModules();
    const secondCopy = await import('../src/bts.js');
    const pageB = secondCopy.bindPage();

    expect(pageB).toBe(pageA);
    expect(app.onAppReload).toBe(installedReload);
    expect(app.updateGlobalProps).toBe(installedGlobalProps);
    expect(app.callDestroyLifetimeFun).toBe(installedDestroy);

    app.onAppReload?.({ count: 1 });
    app.updateGlobalProps?.({ theme: 'dark' });
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(globalPropsSpy).toHaveBeenCalledWith({ theme: 'dark' });
    expect(pageB.getGlobalProps()).toEqual({ theme: 'dark' });

    app.callDestroyLifetimeFun?.();
    expect(destroySpy).toHaveBeenCalledTimes(1);
    expect(pageA.isDestroyed()).toBe(true);
    expect(pageB.isDestroyed()).toBe(true);
  });

  it('stores BTSPageScope as a non-enumerable own symbol on targetApp without a globalThis WeakMap and detaches host refs on destroy', () => {
    const scopeMapSymbol = Symbol.for('@lynx-js/lynx-runtime/bts:scopeMap');
    const scopeSymbol = Symbol.for('@lynx-js/lynx-runtime/bts:scope');
    const systemInfo = { platform: 'android', lynxSdkVersion: '3.4' };
    const globalProps = { theme: 'dark' };
    const app: HostBTSApp = {
      nativeAppId: 'primjs-leak-card',
      _params: { initData: { seed: 1 } },
      lynx: { SystemInfo: systemInfo, __globalProps: globalProps },
    };
    hostGlobal.tt = app;

    const page = bindPage();
    expect(
      Object.prototype.hasOwnProperty.call(globalThis, scopeMapSymbol),
    ).toBe(false);
    const descriptor = Object.getOwnPropertyDescriptor(app, scopeSymbol);
    expect(descriptor?.enumerable).toBe(false);
    expect(descriptor?.value).toBeDefined();
    expect(Object.getOwnPropertySymbols(Object.assign({}, app))).not.toContain(
      scopeSymbol,
    );

    // Prototype-inherited objects must not reuse a prototype's scope:
    const childApp = Object.create(app) as HostBTSApp;
    hostGlobal.tt = childApp;
    const childPage = bindPage();
    expect(childPage).not.toBe(page);

    // Destroying releases host back-references while preserving destroyed-handle queries:
    hostGlobal.tt = app;
    app.callDestroyLifetimeFun?.();
    const storedScope = descriptor?.value as {
      app?: unknown;
      lynx?: unknown;
      rawInitData?: unknown;
    };
    expect(storedScope.app).toBeUndefined();
    expect(storedScope.lynx).toBeUndefined();
    expect(storedScope.rawInitData).toBeUndefined();
    expect(bindPage()).toBe(page);
    expect(page.isDestroyed()).toBe(true);
    expect(page.getInitData()).toEqual({ seed: 1 });
    expect(page.getGlobalProps()).toBe(globalProps);
    expect(page.getSystemInfo()).toBe(systemInfo);
    expect(childPage.isDestroyed()).toBe(false);
  });

  it('detaches host references even when SystemInfo or host listener teardown throws, and rejects non-extensible apps before mutating slots', () => {
    const scopeSymbol = Symbol.for('@lynx-js/lynx-runtime/bts:scope');

    // Non-extensible App fails fast before replacing pre-existing lifecycle slots:
    const onAppReload = vi.fn();
    const updateGlobalProps = vi.fn();
    const callDestroyLifetimeFun = vi.fn();
    const sealedApp: HostBTSApp = Object.preventExtensions({
      onAppReload,
      updateGlobalProps,
      callDestroyLifetimeFun,
    });
    hostGlobal.tt = sealedApp;
    expect(() => bindPage()).toThrow(TypeError);
    expect(sealedApp.onAppReload).toBe(onAppReload);
    expect(sealedApp.updateGlobalProps).toBe(updateGlobalProps);
    expect(sealedApp.callDestroyLifetimeFun).toBe(callDestroyLifetimeFun);

    // Transient slot setter error does not cache an uninitialized scope on the App:
    let failOnce = true;
    let storedDestroy: (() => void) | undefined;
    const flakySlotApp: HostBTSApp = {};
    Object.defineProperty(flakySlotApp, 'callDestroyLifetimeFun', {
      configurable: true,
      get() {
        return storedDestroy;
      },
      set(fn: (() => void) | undefined) {
        if (failOnce) {
          failOnce = false;
          throw new Error('transient setter failure');
        }
        storedDestroy = fn;
      },
    });
    hostGlobal.tt = flakySlotApp;
    expect(() => bindPage()).toThrow('transient setter failure');
    expect(
      Object.prototype.hasOwnProperty.call(flakySlotApp, scopeSymbol),
    ).toBe(false);
    const retriedPage = bindPage();
    flakySlotApp.callDestroyLifetimeFun?.();
    expect(retriedPage.isDestroyed()).toBe(true);

    // Throwing SystemInfo getter still runs remaining host teardowns, clears raw events,
    // invokes destroy callbacks, and detaches scope host refs:
    const infoEventHandlers = new Map<string, (...args: unknown[]) => void>();
    const infoEmitter = {
      addListener: vi.fn((name: string, fn: (...args: unknown[]) => void) => {
        infoEventHandlers.set(name, fn);
      }),
      removeListener: vi.fn((name: string) => {
        infoEventHandlers.delete(name);
      }),
    };
    const infoLynx = Object.defineProperty(
      {
        getJSModule: (name: string) =>
          name === 'GlobalEventEmitter' ? infoEmitter : undefined,
      },
      'SystemInfo',
      {
        get() {
          throw new Error('SystemInfo getter failed');
        },
      },
    );
    const throwingInfoApp: HostBTSApp = {
      _params: { initData: { seed: 1 } },
      lynx: infoLynx,
    };
    hostGlobal.tt = throwingInfoApp;
    const infoPage = bindPage();
    const infoGlobalSpy = vi.fn();
    const infoRawSpy = vi.fn();
    const infoDestroySpy = vi.fn();
    infoPage.onGlobalEvent('evtA', infoGlobalSpy);
    infoPage.setEventHandler(infoRawSpy);
    infoPage.onDestroy(infoDestroySpy);
    expect(() => throwingInfoApp.callDestroyLifetimeFun?.()).toThrow(
      'SystemInfo getter failed',
    );
    expect(infoPage.isDestroyed()).toBe(true);
    expect(infoEmitter.removeListener).toHaveBeenCalledTimes(1);
    expect(infoDestroySpy).toHaveBeenCalledTimes(1);
    throwingInfoApp.publishEvent?.('tap', {});
    expect(infoRawSpy).not.toHaveBeenCalled();
    const infoScope = (
      throwingInfoApp as Record<symbol, {
        app?: unknown;
        lynx?: unknown;
        rawInitData?: unknown;
        globalEvents?: unknown;
      }>
    )[scopeSymbol];
    expect(infoScope?.app).toBeUndefined();
    expect(infoScope?.lynx).toBeUndefined();
    expect(infoScope?.rawInitData).toBeUndefined();
    expect(infoScope?.globalEvents).toBeUndefined();

    // Throwing on first GlobalEventEmitter.removeListener still tears down sibling events,
    // messages, raw events, destroy callbacks, and detaches refs:
    const failingEmitter = {
      addListener: vi.fn(),
      removeListener: vi.fn((name: string) => {
        if (name === 'evt1') {
          throw new Error('removeListener failed');
        }
      }),
    };
    const failingCoreProxy = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    };
    const failingEmitterApp: HostBTSApp = {
      _params: { initData: { seed: 2 } },
      lynx: {
        getJSModule: (name: string) =>
          name === 'GlobalEventEmitter' ? failingEmitter : undefined,
        getCoreContext: () => failingCoreProxy,
      },
    };
    hostGlobal.tt = failingEmitterApp;
    const emitterPage = bindPage();
    const emitterDestroySpy = vi.fn();
    const emitterRawSpy = vi.fn();
    emitterPage.onGlobalEvent('evt1', vi.fn());
    emitterPage.onGlobalEvent('evt2', vi.fn());
    emitterPage.onMessage('msg1', vi.fn());
    emitterPage.setEventHandler(emitterRawSpy);
    emitterPage.onDestroy(emitterDestroySpy);
    expect(() => failingEmitterApp.callDestroyLifetimeFun?.()).toThrow(
      'removeListener failed',
    );
    expect(emitterPage.isDestroyed()).toBe(true);
    expect(failingEmitter.removeListener).toHaveBeenCalledTimes(2);
    expect(failingCoreProxy.removeEventListener).toHaveBeenCalledTimes(1);
    expect(emitterDestroySpy).toHaveBeenCalledTimes(1);
    failingEmitterApp.publishEvent?.('tap', {});
    expect(emitterRawSpy).not.toHaveBeenCalled();
    const emitterScope = (
      failingEmitterApp as Record<symbol, {
        app?: unknown;
        lynx?: unknown;
        rawInitData?: unknown;
        globalEvents?: unknown;
        messages?: unknown;
      }>
    )[scopeSymbol];
    expect(emitterScope?.app).toBeUndefined();
    expect(emitterScope?.lynx).toBeUndefined();
    expect(emitterScope?.rawInitData).toBeUndefined();
    expect(emitterScope?.globalEvents).toBeUndefined();
    expect(emitterScope?.messages).toBeUndefined();
  });
});
