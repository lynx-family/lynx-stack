// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import './jsdom.js';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  rstest,
  test,
} from '@rstest/core';
import { registerDisposeHandler } from '../ts/client/background/background-apis/crossThreadHandlers/registerDisposeHandler.js';
import { createBackgroundLynx } from '../ts/client/background/background-apis/createBackgroundLynx.js';
import { disposeEndpoint } from '../ts/client/endpoints.js';
import type { NativeApp } from '../ts/types/index.js';
import type { Rpc } from '@lynx-js/web-worker-rpc';

/**
 * `registerDisposeHandler` is the background-thread side of `lynx-view`
 * teardown. It bridges to two lynx-core entry points:
 *
 * - `callDestroyLifetimeFun(id)` forwards to `tt.callDestroyLifetimeFun`, an
 *   *optional* hook that only the ReactLynx background runtime installs;
 * - `destroyCard(id)` is mandatory — it destroys the app and removes it from
 *   `nativeGlobal.multiApps`.
 *
 * Buildless (vanilla / Lynx XML markup) cards ship their own background script
 * and never install the ReactLynx hook, so lynx-core throws a `TypeError` for
 * them. These tests pin down that the optional hook cannot take the mandatory
 * teardown down with it.
 */
describe('registerDisposeHandler', () => {
  let handler: () => void;
  let rpc: Rpc;
  let nativeApp: NativeApp;
  let nativeLynx: ReturnType<typeof createBackgroundLynx>;
  let consoleError: ReturnType<typeof rstest.spyOn>;

  beforeEach(() => {
    handler = () => {
      throw new Error('dispose handler was never registered');
    };
    rpc = {
      createCall: () => rstest.fn(),
      registerHandler: (endpoint: { name: string }, fn: () => void) => {
        expect(endpoint.name).toBe(disposeEndpoint.name);
        handler = fn;
      },
    } as unknown as Rpc;
    nativeApp = { id: '0' } as unknown as NativeApp;
    nativeLynx = createBackgroundLynx({}, {}, nativeApp, rpc);
    // Spy rather than assign, so real error output is restored for other specs
    // that may share this worker.
    consoleError = rstest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  test('dispatches the BTS engine event before the lifetime hook and card teardown', () => {
    const calls: string[] = [];
    const engine = nativeLynx.getEngine();
    const cleanup = rstest.fn((event) => {
      expect(event.type).toBe('__DestroyLifetime');
      expect(event.data).toBeUndefined();
      expect(nativeLynx.getNativeApp()).toBe(nativeApp);
      calls.push('engine');
    });
    engine.addEventListener('__DestroyLifetime', cleanup);
    registerDisposeHandler(
      rpc,
      nativeApp,
      () => calls.push('destroyCard'),
      () => calls.push('lifetimeHook'),
      engine,
    );

    handler();

    expect(calls).toStrictEqual(['engine', 'lifetimeHook', 'destroyCard']);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(engine.hasEventListener('__DestroyLifetime')).toBe(false);
    engine.dispatchEvent({ type: '__DestroyLifetime', data: undefined });
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  test('isolates engine listeners between cards in a shared worker', () => {
    const engine = nativeLynx.getEngine();
    const otherEngine = createBackgroundLynx(
      {},
      {},
      { id: '1' } as NativeApp,
      rpc,
    ).getEngine();
    const otherCleanup = rstest.fn();
    const removedCleanup = rstest.fn();
    otherEngine.addEventListener('__DestroyLifetime', otherCleanup);
    engine.addEventListener('__DestroyLifetime', removedCleanup);
    engine.removeEventListener('__DestroyLifetime', removedCleanup);
    registerDisposeHandler(rpc, nativeApp, () => {}, () => {}, engine);

    handler();

    expect(nativeLynx.getEngine()).toBe(engine);
    expect(engine).not.toBe(nativeLynx.getCoreContext());
    expect(otherCleanup).not.toHaveBeenCalled();
    expect(removedCleanup).not.toHaveBeenCalled();
    otherEngine.dispatchEvent({ type: '__DestroyLifetime', data: undefined });
    expect(otherCleanup).toHaveBeenCalledTimes(1);
    otherEngine.dispose();
  });

  test('a throwing engine listener does not skip other listeners or card teardown', () => {
    const engine = nativeLynx.getEngine();
    const cleanup = rstest.fn();
    const destroy = rstest.fn();
    const lifetimeHook = rstest.fn();
    engine.addEventListener('__DestroyLifetime', () => {
      throw new Error('engine cleanup failed');
    });
    engine.addEventListener('__DestroyLifetime', cleanup);
    registerDisposeHandler(rpc, nativeApp, destroy, lifetimeHook, engine);

    expect(() => handler()).not.toThrow();

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(lifetimeHook).toHaveBeenCalledWith('0');
    expect(destroy).toHaveBeenCalledWith('0');
    expect(engine.hasEventListener('__DestroyLifetime')).toBe(false);
    expect(consoleError).toHaveBeenCalledTimes(1);
  });

  test('calls the lifetime hook before destroying the card', () => {
    const calls: string[] = [];
    registerDisposeHandler(
      rpc,
      nativeApp,
      (id) => calls.push(`destroyCard:${id}`),
      (id) => calls.push(`callDestroyLifetimeFun:${id}`),
      nativeLynx.getEngine(),
    );

    handler();

    expect(calls).toStrictEqual([
      'callDestroyLifetimeFun:0',
      'destroyCard:0',
    ]);
    expect(consoleError).not.toHaveBeenCalled();
  });

  test('still destroys the card when the card has no lifetime hook', () => {
    const calls: string[] = [];
    registerDisposeHandler(
      rpc,
      nativeApp,
      (id) => calls.push(`destroyCard:${id}`),
      () => {
        // The shape lynx-core throws for a card that never ran ReactLynx's
        // `injectTt`, i.e. every Lynx XML markup card.
        throw new TypeError(
          'nativeGlobal.multiApps[id].callDestroyLifetimeFun is not a function',
        );
      },
      nativeLynx.getEngine(),
    );

    expect(() => handler()).not.toThrow();

    expect(calls).toStrictEqual(['destroyCard:0']);
    // A card simply not having the optional hook is not an error worth logging.
    expect(consoleError).not.toHaveBeenCalled();
  });

  test('reports a failing lifetime callback but still destroys the card', () => {
    const calls: string[] = [];
    const failure = new Error('framework cleanup blew up');
    registerDisposeHandler(
      rpc,
      nativeApp,
      (id) => calls.push(`destroyCard:${id}`),
      () => {
        throw failure;
      },
      nativeLynx.getEngine(),
    );

    expect(() => handler()).not.toThrow();

    expect(calls).toStrictEqual(['destroyCard:0']);
    // Unlike a missing hook, a hook that exists and throws is a real defect and
    // must stay visible.
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(consoleError.mock.calls[0]?.[1]).toBe(failure);
  });

  test.each([
    ['succeeds', () => {}],
    ['throws', () => {
      throw new Error('destroyCard failed');
    }],
  ])(
    'releases the NAPI loader after destroying the card %s',
    (_, destroy) => {
      const loaders = globalThis as Record<string, unknown>;
      loaders['napiLoaderOnRT0'] = {};
      loaders['napiLoaderOnRT1'] = {};
      try {
        registerDisposeHandler(
          rpc,
          nativeApp,
          () => {
            // The card may still use its loader while it is destroyed.
            expect(loaders).toHaveProperty('napiLoaderOnRT0');
            destroy();
          },
          () => {},
          nativeLynx.getEngine(),
        );

        try {
          handler();
        } catch (error) {
          expect((error as Error).message).toBe('destroyCard failed');
        }

        expect(loaders).not.toHaveProperty('napiLoaderOnRT0');
        // Other cards in the group keep theirs.
        expect(loaders).toHaveProperty('napiLoaderOnRT1');
      } finally {
        delete loaders['napiLoaderOnRT0'];
        delete loaders['napiLoaderOnRT1'];
      }
    },
  );
});
