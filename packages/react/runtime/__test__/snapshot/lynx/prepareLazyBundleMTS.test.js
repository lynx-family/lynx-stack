// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/* global lynx */

// `prepareLazyBundleMTS` is the MT-side handler registered for the
// `rLynxPrepareLazyBundleMTS` lifecycle. It runs after BG calls
// `callLepusMethod`, with the bundle already in native cache (so
// `lynx.fetchBundle(url, { isLazyBundle: true }).then(cb)` fires sync on lepus).

describe('prepareLazyBundleMTS handler', () => {
  const HOST = '__Card__';
  let fetchBundle;
  let thenMock;
  let loadScript;
  let loadStyleSheet;
  let adoptStyleSheet;
  let processEvalResult;
  let injectPrepareLazyBundleMTS;

  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllGlobals();

    thenMock = vi.fn();
    fetchBundle = vi.fn(() => ({ then: thenMock }));
    // The main-thread bundle is wrapped as `(globDynamicComponentEntry) => exports`;
    // `loadScript` returns that function and the handler invokes it with the url.
    loadScript = vi.fn(() => () => ({ chunk: 'x' }));
    loadStyleSheet = vi.fn();
    adoptStyleSheet = vi.fn();
    processEvalResult = vi.fn();

    vi
      .stubGlobal('lynx', { fetchBundle, loadScript })
      .stubGlobal('__LoadStyleSheet', loadStyleSheet)
      .stubGlobal('__AdoptStyleSheet', adoptStyleSheet)
      // Handlers are keyed by the loading host's entry, not a single global.
      .stubGlobal('processEvalResultByHost', { [HOST]: processEvalResult });

    ({ injectPrepareLazyBundleMTS } = await import(
      '../../../src/snapshot/lynx/prepareLazyBundleMTS'
    ));
    injectPrepareLazyBundleMTS();
  });

  afterEach(() => {
    delete globalThis.rLynxPrepareLazyBundleMTS;
    vi.unstubAllGlobals();
  });

  function invoke(url, host = HOST) {
    return globalThis.rLynxPrepareLazyBundleMTS({ url, host });
  }

  test('happy path: loadScript(main-thread) → evaluate(url) → host handler → CSS adopt', () => {
    thenMock.mockImplementationOnce((cb) => cb({ code: 0, url: 'u' }));
    const evaluate = vi.fn(() => ({ chunk: 'x' }));
    loadScript.mockReturnValueOnce(evaluate);
    loadStyleSheet.mockReturnValueOnce({ id: 'sheet' });

    expect(invoke('foo')).toEqual({ code: 0 });

    expect(fetchBundle).toHaveBeenCalledWith('foo', {
      isLazyBundle: true,
    });
    expect(loadScript).toHaveBeenCalledWith('main-thread', { bundleName: 'u' });
    // The bundle is evaluated with its own url as `globDynamicComponentEntry`.
    expect(evaluate).toHaveBeenCalledWith('foo');
    expect(processEvalResult).toHaveBeenCalledWith(expect.any(Function), 'foo');
    // The factory passed to the handler returns the loaded chunk.
    const factory = processEvalResult.mock.calls[0][0];
    expect(factory()).toEqual({ chunk: 'x' });
    expect(loadStyleSheet).toHaveBeenCalledWith('CSS', 'u');
    expect(adoptStyleSheet).toHaveBeenCalledWith({ id: 'sheet' });
  });

  test('routes to the loading host, not another host', () => {
    thenMock.mockImplementationOnce((cb) => cb({ code: 0, url: 'u' }));
    const other = vi.fn();
    vi.stubGlobal('processEvalResultByHost', {
      [HOST]: processEvalResult,
      B: other,
    });

    invoke('foo', HOST);

    expect(processEvalResult).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
  });

  test('no host → skip handler, still loadScript + CSS', () => {
    thenMock.mockImplementationOnce((cb) => cb({ code: 0, url: 'u' }));
    loadStyleSheet.mockReturnValueOnce({ id: 'sheet' });

    // A standalone component loaded directly carries no `host` in the payload.
    globalThis.rLynxPrepareLazyBundleMTS({ url: 'foo' });

    expect(loadScript).toHaveBeenCalled();
    expect(processEvalResult).not.toHaveBeenCalled();
    expect(adoptStyleSheet).toHaveBeenCalledWith({ id: 'sheet' });
  });

  test('host with no registered handler → skip, still loadScript + CSS', () => {
    thenMock.mockImplementationOnce((cb) => cb({ code: 0, url: 'u' }));
    loadStyleSheet.mockReturnValueOnce({ id: 'sheet' });

    invoke('foo', 'unknown-host');

    expect(loadScript).toHaveBeenCalled();
    expect(processEvalResult).not.toHaveBeenCalled();
    expect(adoptStyleSheet).toHaveBeenCalledWith({ id: 'sheet' });
  });

  test('missing stylesheet APIs → chunk still installs', () => {
    thenMock.mockImplementationOnce((cb) => cb({ code: 0, url: 'u' }));
    vi.stubGlobal('__LoadStyleSheet', undefined);
    vi.stubGlobal('__AdoptStyleSheet', undefined);

    expect(() => invoke('foo')).not.toThrow();
    expect(loadScript).toHaveBeenCalled();
    expect(processEvalResult).toHaveBeenCalled();
  });

  test('cache: second call with same url is a no-op', () => {
    thenMock.mockImplementation((cb) => cb({ code: 0, url: 'u' }));
    loadStyleSheet.mockReturnValue(null);

    invoke('foo');
    invoke('foo');

    expect(fetchBundle).toHaveBeenCalledTimes(1);
    expect(loadScript).toHaveBeenCalledTimes(1);
    expect(processEvalResult).toHaveBeenCalledTimes(1);
  });

  test('one evaluated bundle installs into each loading host', () => {
    thenMock.mockImplementation((cb) => cb({ code: 0, url: 'opaque-bundle-key' }));
    const exports = { chunk: 'shared' };
    const evaluate = vi.fn(() => exports);
    const other = vi.fn();
    loadScript.mockReturnValue(evaluate);
    loadStyleSheet.mockReturnValue({ id: 'shared-style' });
    vi.stubGlobal('processEvalResultByHost', { [HOST]: processEvalResult, B: other });

    invoke('shared.bundle');
    invoke('shared.bundle', 'B');
    invoke('shared.bundle');
    invoke('shared.bundle', 'B');

    expect(fetchBundle).toHaveBeenCalledTimes(1);
    expect(loadScript).toHaveBeenCalledExactlyOnceWith('main-thread', { bundleName: 'opaque-bundle-key' });
    expect(evaluate).toHaveBeenCalledExactlyOnceWith('shared.bundle');
    expect(processEvalResult).toHaveBeenCalledTimes(1);
    expect(other).toHaveBeenCalledTimes(1);
    expect(processEvalResult.mock.calls[0][0]()).toBe(exports);
    expect(other.mock.calls[0][0]()).toBe(exports);
    expect(loadStyleSheet).toHaveBeenCalledExactlyOnceWith('CSS', 'opaque-bundle-key');
    expect(adoptStyleSheet).toHaveBeenCalledExactlyOnceWith({ id: 'shared-style' });
  });

  test('standalone and absent handlers do not prevent later host installation', () => {
    thenMock.mockImplementation((cb) => cb({ code: 0, url: 'u' }));
    const evaluate = vi.fn(() => undefined);
    loadScript.mockReturnValue(evaluate);
    vi.stubGlobal('processEvalResultByHost', undefined);

    globalThis.rLynxPrepareLazyBundleMTS({ url: 'foo' });
    invoke('foo');
    vi.stubGlobal('processEvalResultByHost', { [HOST]: processEvalResult });
    invoke('foo');
    const replacement = vi.fn();
    globalThis.processEvalResultByHost[HOST] = replacement;
    invoke('foo');
    invoke('foo');

    expect(fetchBundle).toHaveBeenCalledTimes(1);
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(processEvalResult).toHaveBeenCalledTimes(1);
    expect(replacement).toHaveBeenCalledTimes(1);
    expect(replacement.mock.calls[0][0]()).toBeUndefined();
    expect(adoptStyleSheet).toHaveBeenCalledTimes(1);
  });

  test('concurrent hosts reuse the first completed evaluation', () => {
    const callbacks = [];
    thenMock.mockImplementation((cb) => callbacks.push(cb));
    const evaluate = vi.fn(() => ({ chunk: 'shared' }));
    const other = vi.fn();
    loadScript.mockReturnValue(evaluate);
    vi.stubGlobal('processEvalResultByHost', { [HOST]: processEvalResult, B: other });

    invoke('foo');
    invoke('foo', 'B');
    callbacks[1]({ code: 0, url: 'u' });
    callbacks[0]({ code: 0, url: 'u' });

    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(processEvalResult).toHaveBeenCalledTimes(1);
    expect(other).toHaveBeenCalledTimes(1);
    expect(processEvalResult.mock.calls[0][0]()).toBe(other.mock.calls[0][0]());
    expect(adoptStyleSheet).toHaveBeenCalledTimes(1);
  });

  test('a failed host installation retries without repeating evaluation', () => {
    thenMock.mockImplementation((cb) => cb({ code: 0, url: 'u' }));
    const exports = { chunk: 'shared' };
    const evaluate = vi.fn(() => exports);
    loadScript.mockReturnValue(evaluate);
    processEvalResult.mockImplementationOnce(() => {
      throw new Error('installation failed');
    });

    expect(invoke('foo')).toEqual({ code: -1, errorMsg: 'installation failed' });
    expect(adoptStyleSheet).not.toHaveBeenCalled();
    invoke('foo');
    invoke('foo');

    expect(fetchBundle).toHaveBeenCalledTimes(1);
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(processEvalResult).toHaveBeenCalledTimes(2);
    expect(processEvalResult.mock.calls[0][0]()).toBe(exports);
    expect(processEvalResult.mock.calls[1][0]()).toBe(exports);
    expect(adoptStyleSheet).toHaveBeenCalledTimes(1);
  });

  test('a reentrant host installation does not repeat its handler', () => {
    thenMock.mockImplementation((cb) => cb({ code: 0, url: 'u' }));
    processEvalResult.mockImplementation(() => invoke('foo'));

    invoke('foo');

    expect(loadScript).toHaveBeenCalledTimes(1);
    expect(processEvalResult).toHaveBeenCalledTimes(1);
    expect(adoptStyleSheet).toHaveBeenCalledTimes(1);
  });

  test('evaluation failure remains retryable instead of becoming a background-only success', () => {
    thenMock.mockImplementation((cb) => cb({ code: 0, url: 'u' }));
    const evaluate = vi.fn()
      .mockImplementationOnce(() => {
        throw new Error('evaluation failed');
      })
      .mockReturnValue({ chunk: 'shared' });
    loadScript.mockReturnValue(evaluate);

    expect(invoke('foo')).toEqual({ code: -1, errorMsg: 'evaluation failed' });
    expect(processEvalResult).not.toHaveBeenCalled();
    invoke('foo');

    expect(evaluate).toHaveBeenCalledTimes(2);
    expect(processEvalResult).toHaveBeenCalledTimes(1);
  });

  test('stylesheet failure retries adoption without repeating installation', () => {
    thenMock.mockImplementation((cb) => cb({ code: 0, url: 'u' }));
    loadStyleSheet.mockReturnValue({ id: 'sheet' });
    adoptStyleSheet.mockImplementationOnce(() => {
      throw new Error('adoption failed');
    });

    expect(invoke('foo')).toEqual({ code: -1, errorMsg: 'adoption failed' });
    invoke('foo');
    invoke('foo');

    expect(loadScript).toHaveBeenCalledTimes(1);
    expect(processEvalResult).toHaveBeenCalledTimes(1);
    expect(adoptStyleSheet).toHaveBeenCalledTimes(2);
  });

  test('cache: different urls are not deduped', () => {
    thenMock.mockImplementation((cb) => cb({ code: 0, url: 'u' }));
    loadStyleSheet.mockReturnValue(null);

    invoke('foo');
    invoke('bar');

    expect(fetchBundle).toHaveBeenCalledTimes(2);
    expect(fetchBundle).toHaveBeenNthCalledWith(1, 'foo', {
      isLazyBundle: true,
    });
    expect(fetchBundle).toHaveBeenNthCalledWith(2, 'bar', {
      isLazyBundle: true,
    });
  });

  test('fetchBundle throws sync → explicit failure, no side effects', () => {
    fetchBundle.mockImplementationOnce(() => {
      throw new Error('net');
    });

    expect(invoke('foo')).toEqual({ code: -1, errorMsg: 'net' });
    expect(loadScript).not.toHaveBeenCalled();
    expect(processEvalResult).not.toHaveBeenCalled();
    expect(loadStyleSheet).not.toHaveBeenCalled();
  });

  test('cache: a fetchBundle throw is not cached → next prepare retries', () => {
    fetchBundle.mockImplementationOnce(() => {
      throw new Error('net');
    });
    invoke('foo');

    // Second prepare for the same url must retry, not short-circuit.
    thenMock.mockImplementation((cb) => cb({ code: 0, url: 'u' }));
    loadStyleSheet.mockReturnValue(null);
    invoke('foo');

    expect(fetchBundle).toHaveBeenCalledTimes(2);
    expect(loadScript).toHaveBeenCalledTimes(1);
    expect(processEvalResult).toHaveBeenCalledTimes(1);
  });

  test('response.code !== 0 → explicit failure', () => {
    thenMock.mockImplementationOnce((cb) => cb({ code: 1, url: 'u' }));

    expect(invoke('foo')).toEqual({ code: -1, errorMsg: 'Lazy bundle preparation failed, schema: foo' });

    expect(loadScript).not.toHaveBeenCalled();
    expect(processEvalResult).not.toHaveBeenCalled();
    expect(loadStyleSheet).not.toHaveBeenCalled();
  });

  test('cache: a non-zero response is not cached → next prepare retries', () => {
    thenMock.mockImplementationOnce((cb) => cb({ code: 1, url: 'u' }));
    invoke('foo');
    expect(loadScript).not.toHaveBeenCalled();

    // The failed load left `foo` uncached, so a retry runs the full prepare.
    thenMock.mockImplementation((cb) => cb({ code: 0, url: 'u' }));
    loadStyleSheet.mockReturnValue(null);
    invoke('foo');

    expect(fetchBundle).toHaveBeenCalledTimes(2);
    expect(loadScript).toHaveBeenCalledTimes(1);
    expect(processEvalResult).toHaveBeenCalledTimes(1);
  });

  test('loadScript throws (BG-only bundle) → no handler, no CSS', () => {
    thenMock.mockImplementationOnce((cb) => cb({ code: 0, url: 'u' }));
    loadScript.mockImplementationOnce(() => {
      throw new Error('no MTS section');
    });

    expect(() => invoke('foo')).not.toThrow();
    expect(processEvalResult).not.toHaveBeenCalled();
    expect(loadStyleSheet).not.toHaveBeenCalled();
  });

  test('a missing main-thread evaluator skips host installation', () => {
    thenMock.mockImplementation((cb) => cb({ code: 0, url: 'u' }));
    loadScript.mockReturnValue(undefined);

    invoke('foo');

    expect(processEvalResult).not.toHaveBeenCalled();
    expect(adoptStyleSheet).not.toHaveBeenCalled();
  });

  test('an absent fetch response acknowledges a failure', () => {
    thenMock.mockImplementation(cb => cb(undefined));

    expect(invoke('foo')).toEqual({ code: -1, errorMsg: 'Lazy bundle preparation failed, schema: foo' });
    expect(processEvalResult).not.toHaveBeenCalled();
  });

  test('a callback-only asynchronous fetch acknowledges after installation', async () => {
    let callback;
    thenMock.mockImplementation(cb => {
      callback = cb;
    });
    const completed = vi.fn();
    const pending = invoke('foo');
    pending.then(completed);

    await Promise.resolve();
    expect(completed).not.toHaveBeenCalled();
    expect(processEvalResult).not.toHaveBeenCalled();
    callback({ code: 0, url: 'u' });

    await expect(pending).resolves.toEqual({ code: 0 });
    expect(processEvalResult).toHaveBeenCalledTimes(1);
  });

  test('a Web Promise fetch acknowledges installation failure and permits retry', async () => {
    let resolveFetch;
    fetchBundle.mockReturnValueOnce(
      new Promise(resolve => {
        resolveFetch = resolve;
      }),
    );
    const evaluate = vi.fn(() => ({ chunk: 'shared' }));
    loadScript.mockReturnValue(evaluate);
    processEvalResult.mockImplementationOnce(() => {
      throw new Error('host failed');
    });
    const completed = vi.fn();
    const pending = invoke('foo');
    pending.then(completed);

    await Promise.resolve();
    expect(completed).not.toHaveBeenCalled();
    resolveFetch({ code: 0, url: 'u' });
    await expect(pending).resolves.toEqual({ code: -1, errorMsg: 'host failed' });
    expect(processEvalResult).toHaveBeenCalledTimes(1);
    expect(invoke('foo')).toEqual({ code: 0 });
    expect(processEvalResult).toHaveBeenCalledTimes(2);
    expect(evaluate).toHaveBeenCalledTimes(1);
  });

  test('a Web Promise rejection becomes a cloneable failure acknowledgement', async () => {
    fetchBundle.mockRejectedValueOnce(new Error('network failed'));

    await expect(invoke('foo')).resolves.toEqual({ code: -1, errorMsg: 'network failed' });
    expect(loadScript).not.toHaveBeenCalled();
    fetchBundle.mockResolvedValueOnce({ code: 0, url: 'u' });
    await expect(invoke('foo')).resolves.toEqual({ code: 0 });
    expect(processEvalResult).toHaveBeenCalledTimes(1);
  });

  test('a non-Error failure remains serializable', () => {
    fetchBundle.mockImplementationOnce(() => {
      // eslint-disable-next-line no-throw-literal
      throw 'fetch failed';
    });

    expect(invoke('foo')).toEqual({ code: -1, errorMsg: 'fetch failed' });
  });

  test('null stylesheet → no AdoptStyleSheet call', () => {
    thenMock.mockImplementationOnce((cb) => cb({ code: 0, url: 'u' }));
    loadStyleSheet.mockReturnValueOnce(null);

    invoke('foo');

    expect(loadStyleSheet).toHaveBeenCalled();
    expect(adoptStyleSheet).not.toHaveBeenCalled();
  });
});
