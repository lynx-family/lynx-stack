// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/* global lynx */

const TIMEOUT_SECONDS = 5;

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals().stubGlobal('__LAZY_BUNDLE_FETCHER__', 'FetchBundle');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test('the public loader module is importable outside a Lynx runtime', async () => {
  vi.stubGlobal('lynx', undefined);
  await expect(
    import('../../../src/core/lynx/lazy-bundle'),
  ).resolves.toMatchObject({ loadLazyBundle: expect.any(Function) });
});

describe('loadLazyBundle (FetchBundle) — main thread sync', () => {
  let fetchBundle;
  let waitMock;
  let loadScript;
  let loadStyleSheet;
  let adoptStyleSheet;

  beforeEach(() => {
    waitMock = vi.fn();
    fetchBundle = vi.fn(() => ({ wait: waitMock }));
    loadScript = vi.fn();
    loadStyleSheet = vi.fn();
    adoptStyleSheet = vi.fn();
    vi
      .stubGlobal('__LEPUS__', true)
      .stubGlobal('__MAIN_THREAD__', true)
      .stubGlobal('lynx', { fetchBundle, loadScript })
      .stubGlobal('__LoadStyleSheet', loadStyleSheet)
      .stubGlobal('__AdoptStyleSheet', adoptStyleSheet);
  });

  test('happy path: .wait → loadScript(main-thread) → CSS adopt → sync then', async () => {
    waitMock.mockReturnValueOnce({ code: 0, url: 'cached-url' });
    // The main-thread bundle is wrapped as `(globDynamicComponentEntry) => exports`;
    // the loader invokes it with the bundle's own `source`.
    const mtEval = vi.fn(() => ({ default: 'MTChunk' }));
    loadScript.mockReturnValueOnce(mtEval);
    loadStyleSheet.mockReturnValueOnce({ id: 'sheet' });

    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    const promise = loadLazyBundle('foo', 'sync');

    expect(fetchBundle).toHaveBeenCalledWith('foo', {
      isLazyBundle: true,
    });
    expect(waitMock).toHaveBeenCalledWith(TIMEOUT_SECONDS);
    expect(loadScript).toHaveBeenCalledWith('main-thread', {
      bundleName: 'cached-url',
    });
    // Invoked with the bundle's own url so its `globDynamicComponentEntry` is `foo`.
    expect(mtEval).toHaveBeenCalledWith('foo');
    expect(loadStyleSheet).toHaveBeenCalledWith('CSS', 'cached-url');
    expect(adoptStyleSheet).toHaveBeenCalledWith({ id: 'sheet' });

    let thenCalled = false;
    promise.then((v) => {
      expect(v).toEqual({ default: 'MTChunk' });
      thenCalled = true;
    });
    expect(thenCalled).toBe(true);
  });

  test('async mode (mode !== sync) warms the cache via fetchBundle but renders nothing', async () => {
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    const promise = loadLazyBundle('foo', 'async');

    // The main thread fires fetchBundle (fire-and-forget) to warm the native
    // cache so the background async path waits less...
    expect(fetchBundle).toHaveBeenCalledWith('foo', {
      isLazyBundle: true,
    });
    // ...but does no rendering work here and never resolves.
    expect(loadScript).not.toHaveBeenCalled();
    promise.then(
      () => expect.fail('should not resolve'),
      () => expect.fail('should not reject'),
    );
    await Promise.resolve();
  });

  test('async mode: fetchBundle throw is swallowed → still never-resolving', async () => {
    fetchBundle.mockImplementationOnce(() => {
      throw new Error('fetchBundle unavailable');
    });

    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    const promise = loadLazyBundle('foo', 'async');

    // The warm-up fetch threw, but the error is swallowed and nothing renders.
    expect(fetchBundle).toHaveBeenCalledWith('foo', {
      isLazyBundle: true,
    });
    expect(loadScript).not.toHaveBeenCalled();
    promise.then(
      () => expect.fail('should not resolve'),
      () => expect.fail('should not reject'),
    );
    await Promise.resolve();
  });

  test('.wait throws → never-resolving', async () => {
    waitMock.mockImplementationOnce(() => {
      throw new Error('timeout');
    });
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    const promise = loadLazyBundle('foo', 'sync');

    expect(loadScript).not.toHaveBeenCalled();
    promise.then(
      () => expect.fail('should not resolve'),
      () => expect.fail('should not reject'),
    );
    await Promise.resolve();
  });

  test('response.code !== 0 → never-resolving', async () => {
    waitMock.mockReturnValueOnce({ code: 1, url: 'x' });
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    const promise = loadLazyBundle('foo', 'sync');

    expect(loadScript).not.toHaveBeenCalled();
    promise.then(
      () => expect.fail('should not resolve'),
      () => expect.fail('should not reject'),
    );
    await Promise.resolve();
  });

  test('loadScript throws → never-resolving', async () => {
    waitMock.mockReturnValueOnce({ code: 0, url: 'x' });
    loadScript.mockImplementationOnce(() => {
      throw new Error('no MTS section');
    });
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    const promise = loadLazyBundle('foo', 'sync');

    expect(adoptStyleSheet).not.toHaveBeenCalled();
    promise.then(
      () => expect.fail('should not resolve'),
      () => expect.fail('should not reject'),
    );
    await Promise.resolve();
  });

  test('null stylesheet → chunk still resolved, no AdoptStyleSheet', async () => {
    waitMock.mockReturnValueOnce({ code: 0, url: 'x' });
    loadScript.mockReturnValueOnce(() => ({ default: 'C' }));
    loadStyleSheet.mockReturnValueOnce(null);

    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    const promise = loadLazyBundle('foo', 'sync');

    expect(loadStyleSheet).toHaveBeenCalled();
    expect(adoptStyleSheet).not.toHaveBeenCalled();

    let resolved;
    promise.then((v) => {
      resolved = v;
    });
    expect(resolved).toEqual({ default: 'C' });
  });

  test('missing stylesheet APIs → chunk still resolves', async () => {
    waitMock.mockReturnValueOnce({ code: 0, url: 'x' });
    loadScript.mockReturnValueOnce(() => ({ default: 'C' }));
    vi.stubGlobal('__LoadStyleSheet', undefined);
    vi.stubGlobal('__AdoptStyleSheet', undefined);

    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    const promise = loadLazyBundle('foo', 'sync');
    let resolved;
    promise.then((value) => {
      resolved = value;
    });
    expect(resolved).toEqual({ default: 'C' });
  });
});

describe('loadLazyBundle (FetchBundle) — background sync', () => {
  let fetchBundle;
  let waitMock;
  let loadScript;
  let getCustomSectionSync;
  let callLepusMethod;
  let getNativeApp;

  beforeEach(() => {
    waitMock = vi.fn();
    fetchBundle = vi.fn(() => ({ wait: waitMock }));
    loadScript = vi.fn();
    getCustomSectionSync = vi.fn(() => ({ background: 'background' }));
    callLepusMethod = vi.fn();
    getNativeApp = vi.fn(() => ({ callLepusMethod }));
    vi
      .stubGlobal('__LEPUS__', false)
      .stubGlobal('__MAIN_THREAD__', false)
      .stubGlobal('__BACKGROUND__', true)
      .stubGlobal('__JS__', true)
      .stubGlobal('lynx', {
        fetchBundle,
        loadScript,
        getCustomSectionSync,
        getNativeApp,
      });
  });

  test('happy path: .wait → loadScript(background) → prepare MTS → sync then', async () => {
    waitMock.mockReturnValueOnce({ code: 0, url: 'u' });
    loadScript.mockReturnValueOnce({ default: 'BG' });

    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    const promise = loadLazyBundle('foo', 'sync');

    expect(fetchBundle).toHaveBeenCalledWith('foo', {
      isLazyBundle: true,
    });
    expect(loadScript).toHaveBeenCalledWith('background', { bundleName: 'u' });
    // A sync bundle loaded on the background thread still triggers the
    // main-thread prepare (createSnapshot side effect) so a non-first-screen
    // component's snapshot is registered.
    expect(callLepusMethod).toHaveBeenCalledWith(
      'rLynxPrepareLazyBundleMTS',
      { url: 'foo', host: undefined },
      expect.any(Function),
    );

    let thenCalled = false;
    promise.then((v) => {
      expect(v).toEqual({ default: 'BG' });
      thenCalled = true;
    });
    expect(thenCalled).toBe(true);
  });

  test('absent realm globals default to the JavaScript background path', async () => {
    delete globalThis.__MAIN_THREAD__;
    delete globalThis.__JS__;
    waitMock.mockReturnValueOnce({ code: 0, url: 'u' });
    loadScript.mockReturnValueOnce({ default: 'BG' });

    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    await expect(loadLazyBundle('web-background', 'sync')).resolves.toEqual({
      default: 'BG',
    });
    expect(loadScript).toHaveBeenCalledWith('background', { bundleName: 'u' });
  });

  test('a repeat sync load is served from the success cache (no re-fetch/prepare)', async () => {
    waitMock.mockReturnValueOnce({ code: 0, url: 'u' });
    loadScript.mockReturnValueOnce({ default: 'BG' });

    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    let first;
    loadLazyBundle('foo', 'sync').then((v) => {
      first = v;
    });
    expect(first).toEqual({ default: 'BG' });
    expect(fetchBundle).toHaveBeenCalledTimes(1);
    expect(callLepusMethod).toHaveBeenCalledTimes(1);

    let second;
    loadLazyBundle('foo', 'sync').then((v) => {
      second = v;
    });
    // Same exports, served synchronously, without re-fetching or re-preparing.
    expect(second).toEqual({ default: 'BG' });
    expect(fetchBundle).toHaveBeenCalledTimes(1);
    expect(callLepusMethod).toHaveBeenCalledTimes(1);
  });

  test.each([{ default: 'BG' }, undefined])(
    'sync hosts share one evaluation of %o while each prepares once',
    async (exports) => {
      waitMock.mockReturnValue({ code: 0, url: 'opaque-bundle-key' });
      loadScript.mockReturnValue(exports);
      const { loadLazyBundle } = await import('../../../src/core/lynx/lazy-bundle');
      const seen = [];

      for (const host of ['A', 'B', undefined, 'A', 'B', undefined]) {
        loadLazyBundle('shared.bundle', 'sync', host).then(value => seen.push(value));
      }

      expect(seen).toHaveLength(6);
      for (const value of seen) expect(value).toBe(exports);
      expect(fetchBundle).toHaveBeenCalledTimes(1);
      expect(loadScript).toHaveBeenCalledExactlyOnceWith('background', { bundleName: 'opaque-bundle-key' });
      expect(callLepusMethod.mock.calls.map(([, payload]) => payload)).toEqual([
        { url: 'shared.bundle', host: 'A' },
        { url: 'shared.bundle', host: 'B' },
        { url: 'shared.bundle' },
      ]);
    },
  );

  test('a failed load is not cached → next load retries', async () => {
    waitMock.mockImplementationOnce(() => {
      throw new Error('timeout');
    });
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    await expect(loadLazyBundle('foo', 'sync')).rejects.toThrow('timeout');

    // Second attempt: the earlier failure was not cached, so it re-fetches.
    waitMock.mockReturnValueOnce({ code: 0, url: 'u' });
    loadScript.mockReturnValueOnce({ default: 'BG' });
    let retried;
    loadLazyBundle('foo', 'sync').then((v) => {
      retried = v;
    });
    expect(retried).toEqual({ default: 'BG' });
    expect(fetchBundle).toHaveBeenCalledTimes(2);
  });

  test('prepare failure retries installation while retaining the evaluated exports', async () => {
    waitMock.mockReturnValueOnce({ code: 0, url: 'u' });
    const exports = { default: 'BG' };
    loadScript.mockReturnValueOnce(exports);
    callLepusMethod.mockImplementationOnce(() => {
      throw new Error('prepare boom');
    });
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    await expect(loadLazyBundle('foo', 'sync')).rejects.toThrow('prepare boom');

    // Retry the failed phase without evaluating the background code twice.
    let retried;
    loadLazyBundle('foo', 'sync').then((v) => {
      retried = v;
    });
    expect(retried).toBe(exports);
    expect(fetchBundle).toHaveBeenCalledTimes(1);
    expect(loadScript).toHaveBeenCalledTimes(1);
    expect(callLepusMethod).toHaveBeenCalledTimes(2);
  });

  test('sync native preparation rejects an explicit error acknowledgement and retries', async () => {
    waitMock.mockReturnValue({ code: 0, url: 'u' });
    const exports = { default: 'BG' };
    loadScript.mockReturnValue(exports);
    callLepusMethod.mockImplementationOnce((_name, _payload, cb) => cb({ code: -1, errorMsg: 'MTS failed' }))
      .mockImplementation((_name, _payload, cb) => cb({ code: 0 }));
    const { loadLazyBundle } = await import('../../../src/core/lynx/lazy-bundle');

    await expect(loadLazyBundle('foo', 'sync', 'A')).rejects.toThrow('MTS failed');
    const completed = vi.fn();
    loadLazyBundle('foo', 'sync', 'A').then(completed);

    expect(completed).toHaveBeenCalledExactlyOnceWith(exports);
    expect(fetchBundle).toHaveBeenCalledTimes(1);
    expect(loadScript).toHaveBeenCalledTimes(1);
    expect(callLepusMethod).toHaveBeenCalledTimes(2);
  });

  test.each([0, -1])(
    'a delayed native acknowledgement with code %s controls async followers of a sync load',
    async (code) => {
      waitMock.mockReturnValue({ code: 0, url: 'u' });
      const exports = { default: 'BG' };
      loadScript.mockReturnValue(exports);
      const callbacks = [];
      callLepusMethod.mockImplementation((_name, _payload, cb) => callbacks.push(cb));
      const { loadLazyBundle } = await import('../../../src/core/lynx/lazy-bundle');
      const synchronous = vi.fn();

      loadLazyBundle('foo', 'sync', 'A').then(synchronous);
      expect(synchronous).toHaveBeenCalledExactlyOnceWith(exports);
      const follower = loadLazyBundle('foo', 'async', 'A');
      const completed = vi.fn();
      follower.then(completed, completed);
      await Promise.resolve();
      expect(completed).not.toHaveBeenCalled();
      callbacks[0]({ code, errorMsg: 'MTS failed' });

      if (code === 0) {
        expect(await follower).toBe(exports);
        const cached = vi.fn();
        loadLazyBundle('foo', 'async', 'A').then(cached);
        expect(cached).toHaveBeenCalledExactlyOnceWith(exports);
        expect(callLepusMethod).toHaveBeenCalledTimes(1);
      } else {
        await expect(follower).rejects.toThrow('MTS failed');
        const retry = loadLazyBundle('foo', 'async', 'A');
        const retried = vi.fn();
        retry.then(retried);
        callbacks[0]({ code: 0 });
        await Promise.resolve();
        expect(retried).not.toHaveBeenCalled();
        callbacks[1]({ code: 0 });
        expect(await retry).toBe(exports);
        expect(callLepusMethod).toHaveBeenCalledTimes(2);
      }
      expect(fetchBundle).toHaveBeenCalledTimes(1);
      expect(loadScript).toHaveBeenCalledTimes(1);
    },
  );

  test('a delayed failure without async followers stays handled and retryable', async () => {
    waitMock.mockReturnValue({ code: 0, url: 'u' });
    const exports = { default: 'BG' };
    loadScript.mockReturnValue(exports);
    const callbacks = [];
    callLepusMethod.mockImplementation((_name, _payload, cb) => callbacks.push(cb));
    const { loadLazyBundle } = await import('../../../src/core/lynx/lazy-bundle');

    expect(await loadLazyBundle('foo', 'sync', 'A')).toBe(exports);
    callbacks[0]({ code: -1, errorMsg: 'MTS failed' });
    // Vitest also observes this turn for an unhandled Promise rejection.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(await loadLazyBundle('foo', 'sync', 'A')).toBe(exports);
    callbacks[1]({ code: 0 });

    expect(fetchBundle).toHaveBeenCalledTimes(1);
    expect(loadScript).toHaveBeenCalledTimes(1);
    expect(callLepusMethod).toHaveBeenCalledTimes(2);
  });

  test('prepare throws non-Error → wrapped reject', async () => {
    waitMock.mockReturnValueOnce({ code: 0, url: 'u' });
    loadScript.mockReturnValueOnce({ default: 'BG' });
    callLepusMethod.mockImplementationOnce(() => {
      // eslint-disable-next-line no-throw-literal
      throw 'prepare string err';
    });
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    await expect(
      loadLazyBundle('foo', 'sync'),
    ).rejects.toThrow('prepare string err');
  });

  test('.wait throws → reject', async () => {
    waitMock.mockImplementationOnce(() => {
      throw new Error('timeout');
    });
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    const promise = loadLazyBundle('foo', 'sync');
    await expect(promise).rejects.toThrow('timeout');
  });

  test('response.code !== 0 → reject with cause', async () => {
    waitMock.mockReturnValueOnce({ code: 2, url: 'u' });
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    const promise = loadLazyBundle('foo', 'sync');
    await expect(promise).rejects.toMatchObject({
      message: 'Lazy bundle load failed, schema: foo',
      cause: '{"code":2,"url":"u"}',
    });
  });

  test('loadScript throws → reject', async () => {
    waitMock.mockReturnValueOnce({ code: 0, url: 'u' });
    loadScript.mockImplementationOnce(() => {
      throw new Error('boom');
    });
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    const promise = loadLazyBundle('foo', 'sync');
    await expect(promise).rejects.toThrow('boom');
  });

  test('undefined response → reject (covers !response branch)', async () => {
    waitMock.mockReturnValueOnce(undefined);
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );
    await expect(
      loadLazyBundle('foo', 'sync'),
    ).rejects.toThrow('Lazy bundle load failed, schema: foo');
  });

  test('.wait throws non-Error → wrapped reject', async () => {
    waitMock.mockImplementationOnce(() => {
      // eslint-disable-next-line no-throw-literal
      throw 'string err';
    });
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );
    await expect(
      loadLazyBundle('foo', 'sync'),
    ).rejects.toThrow('string err');
  });

  test('resolves hashed background section via __sectionMap (sync)', async () => {
    getCustomSectionSync.mockReturnValueOnce({
      background: 'background.deadbeef',
    });
    waitMock.mockReturnValueOnce({ code: 0, url: 'u' });
    loadScript.mockReturnValueOnce({ default: 'BG' });

    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    let resolved;
    loadLazyBundle('foo', 'sync').then((v) => {
      resolved = v;
    });

    expect(getCustomSectionSync).toHaveBeenCalledWith('__sectionMap', 'u');
    expect(loadScript).toHaveBeenCalledWith('background.deadbeef', {
      bundleName: 'u',
    });
    expect(resolved).toEqual({ default: 'BG' });
  });

  test('loads the logical section when the bundle has no __sectionMap (sync)', async () => {
    getCustomSectionSync.mockReturnValueOnce(undefined);
    waitMock.mockReturnValueOnce({ code: 0, url: 'u' });
    loadScript.mockReturnValueOnce({ default: 'BG' });

    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    let resolved;
    loadLazyBundle('foo', 'sync').then((v) => {
      resolved = v;
    });
    expect(loadScript).toHaveBeenCalledWith('background', { bundleName: 'u' });
    expect(resolved).toEqual({ default: 'BG' });
  });

  test('rejects when getCustomSectionSync throws (sync)', async () => {
    getCustomSectionSync.mockImplementationOnce(() => {
      throw new TypeError('lookup failed');
    });
    waitMock.mockReturnValueOnce({ code: 0, url: 'u' });

    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    await expect(loadLazyBundle('foo', 'sync')).rejects.toThrow(
      'lookup failed',
    );
    expect(loadScript).not.toHaveBeenCalled();
  });

  test('loadScript throws non-Error → wrapped reject', async () => {
    waitMock.mockReturnValueOnce({ code: 0, url: 'u' });
    loadScript.mockImplementationOnce(() => {
      // eslint-disable-next-line no-throw-literal
      throw 'load boom';
    });
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );
    await expect(
      loadLazyBundle('foo', 'sync'),
    ).rejects.toThrow('load boom');
  });
});

describe('loadLazyBundle (FetchBundle) — unreachable', () => {
  test('throws when neither MT nor JS', async () => {
    vi.resetModules();
    vi.unstubAllGlobals()
      .stubGlobal('__LAZY_BUNDLE_FETCHER__', 'FetchBundle')
      .stubGlobal('__MAIN_THREAD__', false)
      .stubGlobal('__LEPUS__', false)
      .stubGlobal('__JS__', false)
      .stubGlobal('__BACKGROUND__', false);
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );
    expect(() => loadLazyBundle('foo')).toThrow('unreachable');
  });
});

describe('loadLazyBundle (FetchBundle) — background async (cb-as-readiness)', () => {
  let fetchBundle;
  let thenMock;
  let loadScript;
  let getCustomSectionSync;
  let callLepusMethod;
  let getNativeApp;

  beforeEach(() => {
    thenMock = vi.fn();
    fetchBundle = vi.fn(() => ({ then: thenMock }));
    loadScript = vi.fn();
    getCustomSectionSync = vi.fn(() => ({ background: 'background' }));
    callLepusMethod = vi.fn();
    getNativeApp = vi.fn(() => ({ callLepusMethod }));
    vi
      .stubGlobal('__LEPUS__', false)
      .stubGlobal('__MAIN_THREAD__', false)
      .stubGlobal('__BACKGROUND__', true)
      .stubGlobal('__JS__', true)
      .stubGlobal('lynx', {
        fetchBundle,
        loadScript,
        getCustomSectionSync,
        getNativeApp,
      });
  });

  test('happy path: .then → loadScript → callLepusMethod → cb resolves', async () => {
    thenMock.mockImplementationOnce((cb) => cb({ code: 0, url: 'u' }));
    loadScript.mockReturnValueOnce({ default: 'BG' });
    callLepusMethod.mockImplementationOnce((_name, _payload, cb) => cb());

    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    const promise = loadLazyBundle('foo');

    expect(callLepusMethod).toHaveBeenCalledWith(
      'rLynxPrepareLazyBundleMTS',
      { url: 'foo' },
      expect.any(Function),
    );
    await expect(promise).resolves.toEqual({ default: 'BG' });
  });

  test('threads the loading `host` into the prepare payload', async () => {
    thenMock.mockImplementationOnce((cb) => cb({ code: 0, url: 'u' }));
    loadScript.mockReturnValueOnce({ default: 'BG' });
    callLepusMethod.mockImplementationOnce((_n, _p, cb) => cb());

    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    await loadLazyBundle('foo', undefined, '__Card__');

    expect(callLepusMethod).toHaveBeenCalledWith(
      'rLynxPrepareLazyBundleMTS',
      { url: 'foo', host: '__Card__' },
      expect.any(Function),
    );
  });

  test('concurrent hosts share evaluation and wait for their own preparation', async () => {
    const fetchCallbacks = [];
    const prepareCallbacks = new Map();
    thenMock.mockImplementation(cb => fetchCallbacks.push(cb));
    const exports = { default: 'shared' };
    loadScript.mockReturnValue(exports);
    callLepusMethod.mockImplementation((_name, payload, cb) => prepareCallbacks.set(payload.host, cb));
    const { loadLazyBundle } = await import('../../../src/core/lynx/lazy-bundle');
    const first = loadLazyBundle('foo', 'async', 'A');
    const duplicate = loadLazyBundle('foo', 'async', 'A');
    const second = loadLazyBundle('foo', 'async', 'B');
    const seen = [];
    first.then(() => seen.push('A'));
    second.then(() => seen.push('B'));

    for (const cb of fetchCallbacks) cb({ code: 0, url: 'opaque-bundle-key' });
    expect(loadScript).toHaveBeenCalledTimes(1);
    expect(callLepusMethod.mock.calls.map(([, payload]) => payload.host)).toEqual(['A', 'B']);
    expect(seen).toEqual([]);
    prepareCallbacks.get('B')();
    await second;
    expect(seen).toEqual(['B']);
    prepareCallbacks.get('A')();
    expect(await first).toBe(exports);
    expect(await duplicate).toBe(exports);
    expect(seen).toEqual(['B', 'A']);
    const cached = vi.fn();
    loadLazyBundle('foo', 'async', 'B').then(cached);
    expect(cached).toHaveBeenCalledExactlyOnceWith(exports);
    expect(callLepusMethod).toHaveBeenCalledTimes(2);
  });

  test('an async prepare failure retries only its host and preserves shared exports', async () => {
    thenMock.mockImplementation(cb => cb({ code: 0, url: 'u' }));
    const exports = { default: 'shared' };
    loadScript.mockReturnValue(exports);
    callLepusMethod.mockImplementation((_name, _payload, cb) => cb());
    const { loadLazyBundle } = await import('../../../src/core/lynx/lazy-bundle');

    expect(await loadLazyBundle('foo', 'async', 'A')).toBe(exports);
    callLepusMethod.mockImplementationOnce(() => {
      throw new Error('host B failed');
    });
    await expect(loadLazyBundle('foo', 'async', 'B')).rejects.toThrow('host B failed');
    expect(await loadLazyBundle('foo', 'async', 'B')).toBe(exports);
    expect(await loadLazyBundle('foo', 'async', 'A')).toBe(exports);

    expect(fetchBundle).toHaveBeenCalledTimes(1);
    expect(loadScript).toHaveBeenCalledTimes(1);
    expect(callLepusMethod.mock.calls.map(([, payload]) => payload.host)).toEqual(['A', 'B', 'B']);
  });

  test.each(['MTS failed', undefined])(
    'an explicit async error acknowledgement rejects with %s and permits retry',
    async (errorMsg) => {
      thenMock.mockImplementation(cb => cb({ code: 0, url: 'u' }));
      const exports = { default: 'BG' };
      loadScript.mockReturnValue(exports);
      callLepusMethod.mockImplementationOnce((_name, _payload, cb) => cb({ code: -1, errorMsg }))
        .mockImplementation((_name, _payload, cb) => cb({ code: 0 }));
      const { loadLazyBundle } = await import('../../../src/core/lynx/lazy-bundle');

      await expect(loadLazyBundle('foo', 'async', 'A')).rejects.toThrow(errorMsg || 'Lazy bundle preparation failed');
      expect(await loadLazyBundle('foo', 'async', 'A')).toBe(exports);
      expect(fetchBundle).toHaveBeenCalledTimes(1);
      expect(loadScript).toHaveBeenCalledTimes(1);
      expect(callLepusMethod).toHaveBeenCalledTimes(2);
    },
  );

  test('the Web Promise preparation bridge waits for installation and delivers its failure', async () => {
    const exports = { default: 'BG' };
    const mtsExports = { chunk: 'shared' };
    const evaluate = vi.fn(() => mtsExports);
    loadScript.mockImplementation(section => section === 'background' ? exports : evaluate);
    let resolveMainThreadFetch;
    fetchBundle.mockResolvedValueOnce({ code: 0, url: 'u' })
      .mockReturnValueOnce(
        new Promise(resolve => {
          resolveMainThreadFetch = resolve;
        }),
      );
    const install = vi.fn().mockImplementationOnce(() => {
      throw new Error('host failed');
    });
    vi.stubGlobal('processEvalResultByHost', { A: install });
    const { injectPrepareLazyBundleMTS } = await import('../../../src/snapshot/lynx/prepareLazyBundleMTS');
    injectPrepareLazyBundleMTS();
    const prepare = globalThis.rLynxPrepareLazyBundleMTS;
    delete globalThis.rLynxPrepareLazyBundleMTS;
    let started;
    const preparationStarted = new Promise(resolve => {
      started = resolve;
    });
    callLepusMethod.mockImplementation((_name, payload, cb) => {
      const result = prepare(payload);
      started();
      // The Web RPC awaits the lifecycle handler's returned result and then
      // invokes the background callback with its cloned acknowledgement.
      Promise.resolve(result).then(value => cb(structuredClone(value)));
    });
    const { loadLazyBundle } = await import('../../../src/core/lynx/lazy-bundle');
    const pending = loadLazyBundle('foo', 'async', 'A');
    const completed = vi.fn();
    pending.then(completed, completed);

    await preparationStarted;
    expect(completed).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
    resolveMainThreadFetch({ code: 0, url: 'u' });
    await expect(pending).rejects.toThrow('host failed');
    expect(await loadLazyBundle('foo', 'async', 'A')).toBe(exports);

    expect(fetchBundle).toHaveBeenCalledTimes(2);
    expect(loadScript.mock.calls.map(([section]) => section)).toEqual(['background', 'main-thread']);
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(install).toHaveBeenCalledTimes(2);
    expect(install.mock.calls[0][0]()).toBe(mtsExports);
    expect(install.mock.calls[1][0]()).toBe(mtsExports);
  });

  test('a failed attempt callback cannot complete a pending retry', async () => {
    thenMock.mockImplementation(cb => cb({ code: 0, url: 'u' }));
    loadScript.mockReturnValue(undefined);
    const callbacks = [];
    callLepusMethod.mockImplementationOnce((_name, _payload, cb) => {
      callbacks.push(cb);
      throw new Error('prepare failed');
    }).mockImplementation((_name, _payload, cb) => callbacks.push(cb));
    const { loadLazyBundle } = await import('../../../src/core/lynx/lazy-bundle');

    await expect(loadLazyBundle('foo', 'async', 'A')).rejects.toThrow('prepare failed');
    const retried = loadLazyBundle('foo', 'async', 'A');
    const completed = vi.fn();
    retried.then(completed);
    callbacks[0]();
    await Promise.resolve();
    expect(completed).not.toHaveBeenCalled();
    callbacks[1]();
    await expect(retried).resolves.toBeUndefined();
    loadLazyBundle('foo', 'async', 'A').then(completed);
    expect(completed).toHaveBeenCalledTimes(2);
    expect(fetchBundle).toHaveBeenCalledTimes(1);
    expect(loadScript).toHaveBeenCalledTimes(1);
  });

  test('synchronous export delivery does not complete an earlier async waiter', async () => {
    thenMock.mockImplementation(cb => cb({ code: 0, url: 'u' }));
    const exports = { default: 'shared' };
    loadScript.mockReturnValue(exports);
    let staleCallback;
    callLepusMethod.mockImplementationOnce((_name, _payload, cb) => {
      staleCallback = cb;
    });
    const { loadLazyBundle } = await import('../../../src/core/lynx/lazy-bundle');

    const pending = loadLazyBundle('foo', 'async', 'A');
    const completed = vi.fn();
    pending.then(completed);
    const synchronous = vi.fn();
    loadLazyBundle('foo', 'sync', 'A').then(synchronous);
    expect(synchronous).toHaveBeenCalledExactlyOnceWith(exports);
    await Promise.resolve();
    expect(completed).not.toHaveBeenCalled();
    staleCallback({ code: 0 });
    expect(await pending).toBe(exports);
    expect(fetchBundle).toHaveBeenCalledTimes(1);
    expect(loadScript).toHaveBeenCalledTimes(1);
    expect(callLepusMethod).toHaveBeenCalledTimes(1);
  });

  test('sets globalThis.globDynamicComponentEntry to the url around bts loadScript', async () => {
    const before = globalThis.globDynamicComponentEntry;
    const seen = [];
    thenMock.mockImplementationOnce((cb) => cb({ code: 0, url: 'u' }));
    loadScript.mockImplementationOnce(() => {
      seen.push(globalThis.globDynamicComponentEntry);
      return { default: 'BG' };
    });
    callLepusMethod.mockImplementationOnce((_n, _p, cb) => cb());

    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    await loadLazyBundle('foo');

    // Set to the bundle's own url while evaluating, restored after.
    expect(seen).toEqual(['foo']);
    expect(globalThis.globDynamicComponentEntry).toBe(before);
  });

  test('cb only fires AFTER loadScript completes (sequencing)', async () => {
    const events = [];
    thenMock.mockImplementationOnce((cb) => {
      events.push('then-start');
      cb({ code: 0, url: 'u' });
      events.push('then-end');
    });
    loadScript.mockImplementationOnce(() => {
      events.push('loadScript');
      return { default: 'BG' };
    });
    callLepusMethod.mockImplementationOnce((_n, _p, cb) => {
      events.push('callLepusMethod-start');
      cb();
      events.push('callLepusMethod-cb');
    });

    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    await loadLazyBundle('foo');
    expect(events).toEqual([
      'then-start',
      'loadScript',
      'callLepusMethod-start',
      'callLepusMethod-cb',
      'then-end',
    ]);
  });

  test('fetchBundle throws sync → reject', async () => {
    fetchBundle.mockImplementationOnce(() => {
      throw new Error('net');
    });
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );
    await expect(loadLazyBundle('foo')).rejects.toThrow('net');
    expect(callLepusMethod).not.toHaveBeenCalled();
  });

  test('response.code !== 0 → reject with cause, no loadScript', async () => {
    thenMock.mockImplementationOnce((cb) => cb({ code: 1, url: 'u' }));
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );
    await expect(loadLazyBundle('foo')).rejects.toMatchObject({
      message: 'Lazy bundle load failed, schema: foo',
      cause: '{"code":1,"url":"u"}',
    });
    expect(loadScript).not.toHaveBeenCalled();
    expect(callLepusMethod).not.toHaveBeenCalled();
  });

  test('undefined response → reject (covers !response branch)', async () => {
    thenMock.mockImplementationOnce((cb) => cb(undefined));
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );
    await expect(loadLazyBundle('foo')).rejects.toThrow(
      'Lazy bundle load failed, schema: foo',
    );
  });

  test('fetchBundle throws non-Error sync → wrapped reject', async () => {
    fetchBundle.mockImplementationOnce(() => {
      // eslint-disable-next-line no-throw-literal
      throw 'string err';
    });
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );
    await expect(loadLazyBundle('foo')).rejects.toThrow('string err');
  });

  test('callLepusMethod throws non-Error → wrapped reject', async () => {
    thenMock.mockImplementationOnce((cb) => cb({ code: 0, url: 'u' }));
    loadScript.mockReturnValueOnce({ default: 'BG' });
    callLepusMethod.mockImplementationOnce(() => {
      // eslint-disable-next-line no-throw-literal
      throw 'lepus boom';
    });
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );
    await expect(loadLazyBundle('foo')).rejects.toThrow('lepus boom');
  });

  test('loadScript throws non-Error → wrapped reject', async () => {
    thenMock.mockImplementationOnce((cb) => cb({ code: 0, url: 'u' }));
    loadScript.mockImplementationOnce(() => {
      // eslint-disable-next-line no-throw-literal
      throw 'load boom';
    });
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );
    await expect(loadLazyBundle('foo')).rejects.toThrow('load boom');
  });

  test('loadScript throws → reject, no callLepusMethod', async () => {
    thenMock.mockImplementationOnce((cb) => cb({ code: 0, url: 'u' }));
    loadScript.mockImplementationOnce(() => {
      throw new Error('boom');
    });
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );
    await expect(loadLazyBundle('foo')).rejects.toThrow('boom');
    expect(callLepusMethod).not.toHaveBeenCalled();
  });

  test('resolves hashed background section via __sectionMap (async)', async () => {
    getCustomSectionSync.mockReturnValueOnce({
      background: 'background.cafebabe',
    });
    thenMock.mockImplementationOnce((cb) => cb({ code: 0, url: 'u' }));
    loadScript.mockReturnValueOnce({ default: 'BG' });
    callLepusMethod.mockImplementationOnce((_n, _p, cb) => cb());

    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    await expect(loadLazyBundle('foo')).resolves.toEqual({ default: 'BG' });
    expect(getCustomSectionSync).toHaveBeenCalledWith('__sectionMap', 'u');
    expect(loadScript).toHaveBeenCalledWith('background.cafebabe', {
      bundleName: 'u',
    });
  });

  test('loads the logical section when the bundle has no __sectionMap (async)', async () => {
    getCustomSectionSync.mockReturnValueOnce(undefined);
    thenMock.mockImplementationOnce((cb) => cb({ code: 0, url: 'u' }));
    loadScript.mockReturnValueOnce({ default: 'BG' });
    callLepusMethod.mockImplementationOnce((_n, _p, cb) => cb());

    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );

    await expect(loadLazyBundle('foo')).resolves.toEqual({ default: 'BG' });
    expect(loadScript).toHaveBeenCalledWith('background', { bundleName: 'u' });
  });

  test('callLepusMethod throws → reject', async () => {
    thenMock.mockImplementationOnce((cb) => cb({ code: 0, url: 'u' }));
    loadScript.mockReturnValueOnce({ default: 'BG' });
    callLepusMethod.mockImplementationOnce(() => {
      throw new Error('lepus down');
    });
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );
    await expect(loadLazyBundle('foo')).rejects.toThrow('lepus down');
  });
});

describe('mode + QueryComponent — dev throw', () => {
  beforeEach(() => {
    vi
      .stubGlobal('__LEPUS__', false)
      .stubGlobal('__MAIN_THREAD__', false)
      .stubGlobal('__BACKGROUND__', true)
      .stubGlobal('__JS__', true)
      .stubGlobal('__LAZY_BUNDLE_FETCHER__', 'QueryComponent')
      .stubGlobal('lynx', { QueryComponent: vi.fn(), getApp: () => ({ getDynamicComponentExports: vi.fn() }) });
  });

  test('__DEV__ + mode set → throws', async () => {
    vi.stubGlobal('__DEV__', true);
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );
    expect(() => loadLazyBundle('foo', 'sync')).toThrow(
      /requires FetchBundle/,
    );
  });

  test('prod (__DEV__: false) + mode set → no throw, falls through to QueryComponent', async () => {
    vi.stubGlobal('__DEV__', false);
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );
    // Doesn't throw; still calls QueryComponent (callback never fires here, so promise pends).
    expect(() => loadLazyBundle('foo', 'sync')).not.toThrow();
    expect(lynx.QueryComponent).toHaveBeenCalledWith('foo', expect.any(Function));
  });

  test('__DEV__ + no mode → no throw', async () => {
    vi.stubGlobal('__DEV__', true);
    const { loadLazyBundle } = await import(
      '../../../src/core/lynx/lazy-bundle'
    );
    expect(() => loadLazyBundle('foo')).not.toThrow();
  });
});
