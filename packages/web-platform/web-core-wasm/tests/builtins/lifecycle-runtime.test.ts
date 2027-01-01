// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  rstest,
} from '@rstest/core';
import type { ElementPapi } from '../../ts/builtins/element-papi.ts';
import {
  createMainThreadRuntime,
  type MainThreadRuntime,
  type Startup,
} from '../../ts/builtins/main-thread-runtime.ts';
import type { WebCoreWasmNative } from '../../ts/builtins/native.ts';
import type { BackgroundCalls } from '../../ts/builtins/background-calls.ts';

const switchExposure = rstest.fn();
// One PAPI member, which the main-thread runtime puts on the realm's global.
const flushElementTree = rstest.fn();
const papi = {
  __FlushElementTree: flushElementTree,
} as unknown as ElementPapi;

const requestAnimationFrame = rstest.fn(() => 7);
const cancelAnimationFrame = rstest.fn();
// Every stylesheet is held unless a test says otherwise.
const hasStyleSheet = rstest.fn((_url: string) => true);
const adoptStyleSheet = rstest.fn();
const replaceStyleSheet = rstest.fn();
const reportedErrors = rstest.fn();
const setSourceMapRelease = rstest.fn();
/** What the realm told its background thread, in order: the function's name and its arguments, as a Worker would get them. */
const sent: [name: keyof BackgroundCalls, ...values: unknown[]][] = [];
const recorded = (name: keyof BackgroundCalls) => (...values: unknown[]) => {
  sent.push([name, ...values.map((value) => structuredClone(value))]);
};
const taken = Promise.resolve();
const backgroundCalls: BackgroundCalls = {
  start: recorded('start'),
  publishEvent: recorded('publishEvent'),
  publicComponentEvent: recorded('publicComponentEvent'),
  dispatchContextEvent: recorded('dispatchContextEvent'),
  sendGlobalEvent: recorded('sendGlobalEvent'),
  updateData(...values) {
    recorded('updateData')(...values);
    return taken;
  },
  updateGlobalProps: recorded('updateGlobalProps'),
  dispatchI18nResource: recorded('dispatchI18nResource'),
  dispatchIntersectionObserverEvent: recorded(
    'dispatchIntersectionObserverEvent',
  ),
};
let customSections: ReturnType<WebCoreWasmNative['customSections']>;
const fetchResource = rstest.fn((_url: string): true | Promise<void> => true);
const native = {
  requestAnimationFrame,
  cancelAnimationFrame,
  setTimeout,
  setInterval,
  clearTimeout,
  clearInterval,
  reportScriptError: reportedErrors,
  setSourceMapRelease,
  hasStyleSheet,
  adoptStyleSheet,
  replaceStyleSheet,
  switchExposure,
  customSections: () => customSections,
  background: () => backgroundCalls,
  // The member every synchronous load is written over, stood in for by
  // `new Function` for the wrapper the engine compiles a body in.
  loadModuleSync: (url: string, parameters: string) =>
    loadModuleSync(url, parameters),
  // Every container is held: nothing here is fetched or waited for.
  fetchResource: (url: string) => fetchResource(url),
} as unknown as WebCoreWasmNative;

/** What each runtime of this suite is made over. */
const parts = {
  host: native,
  papi,
};

/** The names a runtime assigns on the scope. */
interface CardNames {
  __Card__: string;
  _ReportError(error?: unknown, options?: { level?: string }): void;
  _SetSourceMapRelease(errInfo?: { release?: string }): void;
  __AdoptStyleSheet(handle: { url: string }): null;
  __LoadLepusChunk(
    path: string,
    options?: { dynamicComponentEntry?: string },
  ): boolean;
  __LoadStyleSheet(key: string, bundleName: string): { url: string } | null;
  __OnLifecycleEvent(data: unknown): void;
  __QueryComponent(url: string, callback?: unknown): null;
}

/** The runtime made last writes its names here: Node's `globalThis`, the realm's global. */
const card = globalThis as unknown as CardNames;

const SCREEN = { pixelRatio: 3, pixelWidth: 1179, pixelHeight: 2556 };

function createRuntime(values: Partial<Startup> = {}): MainThreadRuntime {
  return createMainThreadRuntime(
    globalThis as unknown as Record<string, unknown>,
    {
      ...parts,
      startup: {
        cardUrl: 'https://example.test/page/main.js?version=2#entry',
        initData: {},
        globalProps: {},
        initialProcessor: '',
        screen: SCREEN,
        enableJSDataProcessor: false,
        ...values,
      },
    },
  );
}

/** The entry of the card `createRuntime` makes. */
const ENTRY = 'https://example.test/page/main.js/root.js?version=2#entry';
/** What the mock host serves a load from, by the URL it is asked for. */
const hostFiles = new Map<string, string>();
/** Every load, as the URL and the parameter list it was asked for. */
const moduleLoads: [string, string][] = [];

function loadModuleSync(url: string, parameters: string) {
  moduleLoads.push([url, parameters]);
  const text = hostFiles.get(url);
  return text && new Function(...parameters.split(', '), text);
}

/** What this suite installs on Node's `globalThis`, the realm's global. */
interface TestScope {
  processData: ((data: unknown, processor: string) => unknown) | undefined;
  processEvalResult: ((result: unknown, name: string) => unknown) | undefined;
  renderPage: ((data: unknown, options: unknown) => unknown) | undefined;
  updatePage: ((data: unknown, options: unknown) => unknown) | undefined;
  updateGlobalProps: unknown;
  /** What a loaded Lepus chunk calls with the bindings it was given. */
  __webCoreWasmChunkRan?: (...bindings: unknown[]) => void;
  lepusMethod?: ((data: unknown) => unknown) | undefined;
}

const scope = globalThis as unknown as TestScope;
let mts: MainThreadRuntime;

beforeAll(() => {
  mts = createRuntime();
});

beforeEach(() => {
  sent.length = 0;
});

describe('main-thread lifecycle runtime', () => {
  it('assigns the Element PAPI and the Lynx names to the main-thread realm\'s global', () => {
    const global = globalThis as unknown as Record<string, unknown>;
    const names = {
      __FlushElementTree: flushElementTree,
      lynx: mts.lynx,
      NativeModules: undefined,
      _ReportError: mts.lynx.reportError,
    };
    for (const [name, value] of Object.entries(names)) {
      expect(global[name], name).toBe(value);
    }
    for (
      const name of [
        '_AddEventListener',
        '_SetSourceMapRelease',
        '__OnLifecycleEvent',
        '__LoadLepusChunk',
        '__LoadStyleSheet',
        '__AdoptStyleSheet',
        '__QueryComponent',
      ]
    ) {
      expect(global[name], name).toBeTypeOf('function');
    }
    // The runtime's own entry points stay bindings.
    expect('__WebCoreWasmBackgroundRequests' in globalThis).toBe(false);
  });

  it('resolves the card alias to stylesheet URLs and keeps opaque handles', () => {
    expect(card.__Card__).toBe(
      'https://example.test/page/main.js?version=2#entry',
    );
    // Held, so each is a handle rather than `null`.
    const first = card.__LoadStyleSheet('CSS', '__Card__')!;
    const second = card.__LoadStyleSheet('CSS', card.__Card__)!;
    expect(first).not.toBe(second);
    expect(card.__AdoptStyleSheet(first)).toBeNull();
    expect(card.__AdoptStyleSheet(first)).toBeNull();
    expect(adoptStyleSheet.mock.calls).toEqual([
      ['https://example.test/page/main.js/custom_section/CSS.css?version=2#entry'],
      ['https://example.test/page/main.js/custom_section/CSS.css?version=2#entry'],
    ]);
    // The handle is only as good as the URL it names: no realm state stands
    // behind it any more.
    expect(first).toEqual({
      url:
        'https://example.test/page/main.js/custom_section/CSS.css?version=2#entry',
    });
  });

  it('passes external and escaped stylesheet URLs to the same loader', () => {
    hasStyleSheet.mockClear();
    card.__LoadStyleSheet('CSS', 'https://cdn.test/component.bundle?rev=3');
    card.__LoadStyleSheet('A &/中', './component.bundle#entry');
    expect(hasStyleSheet.mock.calls).toEqual([
      ['https://cdn.test/component.bundle/custom_section/CSS.css?rev=3'],
      ['./component.bundle/custom_section/A%20%26%2F%E4%B8%AD.css#entry'],
    ]);
  });

  it('answers null for a section the fetcher does not hold', () => {
    adoptStyleSheet.mockClear();
    hasStyleSheet.mockClear();
    hasStyleSheet.mockImplementationOnce(() => false);
    expect(card.__LoadStyleSheet('CSS', 'https://cdn.test/no-css.bundle'))
      .toBeNull();
    // The probe is asked about the composed URL, and nothing is requested.
    expect(hasStyleSheet.mock.calls).toEqual([
      ['https://cdn.test/no-css.bundle/custom_section/CSS.css'],
    ]);
    expect(adoptStyleSheet).not.toHaveBeenCalled();
    // A held one is still the handle naming its URL.
    expect(card.__LoadStyleSheet('CSS', 'https://cdn.test/css.bundle'))
      .toEqual({ url: 'https://cdn.test/css.bundle/custom_section/CSS.css' });
  });

  it('throws a load failure from adopt in the same call', () => {
    const handle = card.__LoadStyleSheet('CSS', '__Card__')!;
    adoptStyleSheet.mockImplementationOnce(() => {
      throw Error('CSS unavailable');
    });
    expect(() => card.__AdoptStyleSheet(handle)).toThrow('CSS unavailable');
  });

  it('hands a CSS hot update to the page as the plugin gives it', () => {
    const devtool = mts.lynx.getDevtool();
    expect(devtool.replaceStyleSheetByIdWithBase64(3, 'Ynl0ZXM=', 'lazy'))
      .toBeUndefined();
    devtool.replaceStyleSheetByIdWithBase64(0, 'Ynl0ZXM=');
    expect(replaceStyleSheet.mock.calls).toEqual([
      ['Ynl0ZXM=', 'lazy'],
      ['Ynl0ZXM=', undefined],
    ]);
  });

  it('loads a named Lepus chunk through the host and runs it on every call', () => {
    moduleLoads.length = 0;
    reportedErrors.mockClear();
    // The chunk URL is `PageSource`'s own `named_chunk_url`: the entry path,
    // the percent-encoded name as a `.js` file, the `?#` suffix kept.
    const worklet =
      'https://example.test/page/main.js/worklet.js?version=2#entry';
    const escaped =
      'https://example.test/page/main.js/A%20%26%2F%E4%B8%AD.js?version=2#entry';
    const ran: unknown[][] = [];
    scope.__webCoreWasmChunkRan = (...bindings: unknown[]) => {
      ran.push(bindings);
    };
    // What a chunk names is a global of the realm, and its `var` is local to
    // the call.
    hostFiles.set(
      worklet,
      '__webCoreWasmChunkRan(__Card__, lynx, __LoadStyleSheet, __FlushElementTree);'
        + ' var chunkLocal = 1;',
    );
    hostFiles.set(escaped, '__webCoreWasmChunkRan();');

    expect(card.__LoadLepusChunk('worklet', {})).toBe(true);
    expect(
      card.__LoadLepusChunk('worklet', { dynamicComponentEntry: '__Card__' }),
    ).toBe(true);
    expect(
      card.__LoadLepusChunk('A &/中', { dynamicComponentEntry: card.__Card__ }),
    ).toBe(true);
    // One load and one run per call: nothing caches a chunk.
    expect(moduleLoads.map(([url]) => url)).toEqual([
      worklet,
      worklet,
      escaped,
    ]);
    expect(ran).toHaveLength(3);
    expect(ran[0]).toEqual([
      card.__Card__,
      mts.lynx,
      card.__LoadStyleSheet,
      flushElementTree,
    ]);
    expect('chunkLocal' in scope).toBe(false);
    expect(moduleLoads.map(([, parameters]) => parameters)).toEqual([
      '',
      '',
      '',
    ]);
    expect(reportedErrors).not.toHaveBeenCalled();

    // Without options it is a chunk of this page.
    moduleLoads.length = 0;
    expect(card.__LoadLepusChunk('worklet')).toBe(true);
    expect(card.__LoadLepusChunk('worklet', null)).toBe(true);
    expect(card.__LoadLepusChunk('worklet', { dynamicComponentEntry: '' }))
      .toBe(true);
    expect(moduleLoads.map(([url]) => url)).toEqual([
      worklet,
      worklet,
      worklet,
    ]);
    expect(ran).toHaveLength(6);

    // The container of another component has chunks of its own.
    const other = { dynamicComponentEntry: 'https://cdn.test/other.bundle' };
    expect(card.__LoadLepusChunk('worklet', other)).toBe(false);
    hostFiles.set(
      'https://cdn.test/other.bundle/worklet.js',
      '__webCoreWasmChunkRan("other");',
    );
    expect(card.__LoadLepusChunk('worklet', other)).toBe(true);
    expect(ran.slice(6)).toEqual([['other']]);
  });

  it('answers a chunk the host cannot load with false, and a chunk that fails with true', () => {
    moduleLoads.length = 0;
    reportedErrors.mockClear();
    // No such chunk: the host answers none, and nothing is
    // reported — this page simply does not carry that name.
    expect(card.__LoadLepusChunk('missing', {})).toBe(false);
    expect(moduleLoads.map(([url]) => url))
      .toEqual([
        'https://example.test/page/main.js/missing.js?version=2#entry',
      ]);
    expect(reportedErrors).not.toHaveBeenCalled();

    // Found, and its body threw: native answers true for a chunk it found,
    // and the exception is reported.
    hostFiles.set(
      'https://example.test/page/main.js/throws.js?version=2#entry',
      'throw Error(\'chunk failed\');',
    );
    expect(card.__LoadLepusChunk('throws', {})).toBe(true);
    expect(reportedErrors).toHaveBeenCalledTimes(1);
    expect(reportedErrors.mock.calls[0]![1])
      .toMatchObject({ message: 'chunk failed' });

    // Found, and it does not compile, which is a chunk that exists too.
    reportedErrors.mockClear();
    hostFiles.set(
      'https://example.test/page/main.js/broken.js?version=2#entry',
      '(',
    );
    expect(card.__LoadLepusChunk('broken', {})).toBe(true);
    expect(reportedErrors).toHaveBeenCalledTimes(1);
    expect(reportedErrors.mock.calls[0]![0]).toBe('error');
  });

  it('has the host\'s frame and timer functions on lynx and by their bare names', () => {
    const functions = {
      requestAnimationFrame,
      cancelAnimationFrame,
      setTimeout,
      setInterval,
      clearTimeout,
      clearInterval,
    };
    expect(card).toMatchObject(functions);
    expect(mts.lynx).toMatchObject(functions);
  });

  it('tells the background thread each Context event at the call, in order', () => {
    const contextEvent = { type: 'custom', data: 0, extra: true };
    mts.lynx.getJSContext().dispatchEvent(contextEvent);
    contextEvent.data = 2;
    card.__OnLifecycleEvent(['first-screen']);
    expect(sent).toEqual([
      ['dispatchContextEvent', { type: 'custom', data: 0 }],
      ['dispatchContextEvent', {
        type: '__OnLifecycleEvent',
        data: ['first-screen'],
      }],
    ]);
  });
});

describe('runtime events and diagnostics', () => {
  it('reports an error of an engine listener and runs the listeners after it', async () => {
    const mts = createRuntime();
    const engine = mts.lynx.getEngine();
    const order: string[] = [];
    const first = rstest.fn((_event: unknown) => {
      order.push('first');
      Promise.resolve().then(() => {
        order.push('job');
      });
      throw Error('engine listener failed');
    });
    const second = rstest.fn((_event: unknown) => {
      order.push('second');
    });
    reportedErrors.mockClear();
    engine.addEventListener('__UpdatePage', first);
    engine.addEventListener('__UpdatePage', second);
    void mts.__WebCoreWasmUpdateData({ seed: 1 }, '');
    expect(order).toEqual(['first', 'second']);
    const event = {
      type: '__UpdatePage',
      data: [{ seed: 1 }, { processorName: '' }],
      origin: 'ENGINECONTEXT',
    };
    expect(first).toHaveBeenCalledExactlyOnceWith(event);
    expect(second).toHaveBeenCalledExactlyOnceWith(event);
    expect(reportedErrors).toHaveBeenCalledExactlyOnceWith(
      'error',
      expect.objectContaining({ message: 'engine listener failed' }),
    );
    engine.removeEventListener('__UpdatePage', first);
    engine.removeEventListener('__UpdatePage', second);
    void mts.__WebCoreWasmUpdateData({ seed: 2 }, '');
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(order).toEqual(['first', 'second', 'job']);
    reportedErrors.mockClear();
  });

  it('gives a card the listener methods of the engine and native contexts alone', () => {
    const { lynx } = createRuntime();
    for (const context of [lynx.getEngine(), lynx.getNative()]) {
      expect(Object.keys(context))
        .toEqual(['addEventListener', 'removeEventListener']);
    }
    expect(lynx.getEngine()).toBe(lynx.getEngine());
    expect(lynx.getNative()).toBe(lynx.getNative());
    expect(lynx.getNative()).not.toBe(lynx.getEngine());
  });

  it('runs the listeners of the core context for what the card dispatches on it', () => {
    const mts = createRuntime();
    const core = mts.lynx.getCoreContext();
    const custom = rstest.fn();
    const message = rstest.fn();
    core.addEventListener('custom', custom);
    core.addEventListener('message', message);
    expect(core.dispatchEvent({ type: 'custom', data: { a: 1 } })).toBe(0);
    expect(custom).toHaveBeenCalledExactlyOnceWith({
      type: 'custom',
      data: { a: 1 },
      origin: 'CoreContext',
    });
    expect(core.postMessage('hello')).toBeUndefined();
    expect(message).toHaveBeenCalledExactlyOnceWith({
      type: 'message',
      data: 'hello',
      origin: 'CoreContext',
    });
    expect(sent).toEqual([]);

    mts.__WebCoreWasmDispose();
    expect(core.dispatchEvent({ type: 'custom' })).toBe(0);
    expect(custom).toHaveBeenCalledTimes(1);
  });

  it('answers the content of a custom section, undefined for none', () => {
    const content = { theme: 'dark' };
    const { lynx } = createRuntime();
    expect(lynx.getCustomSectionSync('config')).toBeUndefined();
    customSections = { config: { content } };
    expect(lynx.getCustomSectionSync('config')).toBe(content);
    expect(lynx.getCustomSectionSync('other')).toBeUndefined();
  });

  it('uses merged host props, current MTS hooks and native engine-event precedence', () => {
    const old = scope.updateGlobalProps;
    const mts = createRuntime({
      globalProps: { keep: 1, nested: { value: 2 } },
    });
    const before = mts.lynx.__globalProps;
    (before['nested'] as { value: number }).value = 99;
    const apply = (data: Record<string, unknown>) =>
      mts.__WebCoreWasmUpdateGlobalProps(data);
    const listener = rstest.fn(event => {
      expect(event).toEqual({
        type: '__UpdateGlobalProps',
        data: [mts.lynx.__globalProps],
        origin: 'ENGINECONTEXT',
      });
      expect(sent).toEqual([]);
      throw Error('global props hook failed');
    });
    const hook = rstest.fn();
    try {
      scope.updateGlobalProps = hook;
      mts.lynx.getEngine().addEventListener('__UpdateGlobalProps', listener);
      apply(JSON.parse('{"seed":3,"__proto__":{"own":true},"a.b":4}'));
      expect(hook).not.toHaveBeenCalled();
      expect(listener).toHaveBeenCalledTimes(1);
      expect(reportedErrors).toHaveBeenLastCalledWith(
        'error',
        expect.objectContaining({ message: 'global props hook failed' }),
      );
      // What the card changed stays, as in web-core.
      expect(mts.lynx.__globalProps['nested']).toEqual({ value: 99 });
      expect(before).toEqual({ keep: 1, nested: { value: 99 } });
      expect(Object.hasOwn(mts.lynx.__globalProps, '__proto__')).toBe(true);
      expect(Object.getPrototypeOf(mts.lynx.__globalProps)).toBe(
        Object.prototype,
      );
      expect(mts.lynx.__globalProps['a.b']).toBe(4);
      // The background thread is given the merged props, after this realm's hook.
      expect(sent.splice(0)).toEqual([
        ['updateGlobalProps', mts.lynx.__globalProps],
      ]);
      mts.lynx.getEngine().removeEventListener('__UpdateGlobalProps', listener);
      apply({ keep: null });
      expect(hook).toHaveBeenCalledWith(mts.lynx.__globalProps);
      expect(mts.lynx.__globalProps).toMatchObject({ seed: 3, keep: null });
      expect(sent.splice(0)).toEqual([
        ['updateGlobalProps', mts.lynx.__globalProps],
      ]);
      scope.updateGlobalProps = 3;
      expect(() => apply({ seed: 4 })).not.toThrow();
    } finally {
      scope.updateGlobalProps = old;
    }
  });

  it('gives the background thread the processed data after updatePage, whatever either hook does', async () => {
    const oldProcess = scope.processData, oldUpdate = scope.updatePage;
    const update = rstest.fn(() => {
      expect(sent).toEqual([]);
    });
    const engine = mts.lynx.getEngine();
    engine.addEventListener('__UpdatePage', update);
    try {
      scope.updatePage = () => {
        throw Error('engine listener must take precedence');
      };
      const processed = { count: 42, missing: undefined, nan: NaN };
      const process = rstest.fn(() => processed);
      scope.processData = process;
      const answer = mts.__WebCoreWasmUpdateData({ raw: 7 }, '');
      expect(answer).toBe(taken);
      expect(process).toHaveBeenLastCalledWith({ raw: 7 }, '');
      expect(update).toHaveBeenLastCalledWith({
        type: '__UpdatePage',
        data: [processed, { processorName: '' }],
        origin: 'ENGINECONTEXT',
      });
      expect(sent.splice(0)).toEqual([['updateData', processed, '']]);
      engine.removeEventListener('__UpdatePage', update);
      scope.updatePage = rstest.fn();
      // What the processor answers is the data, whatever it is.
      for (const value of [undefined, null, [], 7]) {
        scope.processData = () => value;
        void mts.__WebCoreWasmUpdateData({ raw: 8 }, '');
        expect(scope.updatePage).toHaveBeenLastCalledWith(value, {
          processorName: '',
        });
        expect(sent.splice(0)).toEqual([['updateData', value, '']]);
      }
      scope.processData = () => {
        throw Error('update processor failed');
      };
      scope.updatePage = () => {
        throw Error('update renderer failed');
      };
      const errors = reportedErrors.mock.calls.length;
      void mts.__WebCoreWasmUpdateData({ raw: 9 }, '');
      expect(sent).toEqual([['updateData', { raw: 9 }, '']]);
      expect(reportedErrors.mock.calls.slice(errors).map(call => call[1]))
        .toEqual([
          expect.objectContaining({ message: 'update processor failed' }),
          expect.objectContaining({ message: 'update renderer failed' }),
        ]);
    } finally {
      engine.removeEventListener('__UpdatePage', update);
      scope.processData = oldProcess;
      scope.updatePage = oldUpdate;
    }
  });

  it('selects named MTS processors and preserves raw data/name only in JS processor mode', async () => {
    const oldProcess = scope.processData,
      oldRender = scope.renderPage,
      oldUpdate = scope.updatePage;
    hostFiles.set(ENTRY, ';');
    try {
      for (const onJS of [false, true]) {
        const mts = createRuntime({
          initData: { raw: 3 },
          initialProcessor: 'initial',
          enableJSDataProcessor: onJS,
        });
        const render = rstest.fn();
        mts.lynx.getEngine().addEventListener('__RenderPage', render);
        const process = rstest.fn((data, name) => ({
          value: data.raw + 1,
          name,
        }));
        scope.processData = process;
        scope.renderPage = () => {
          throw Error('legacy renderer must not run beside engine listener');
        };
        scope.updatePage = rstest.fn();
        await mts.__WebCoreWasmBoot();
        const data = onJS ? { raw: 3 } : { value: 4, name: 'initial' };
        expect(sent.splice(0)).toEqual([
          ['start', data, mts.lynx.SystemInfo],
        ]);
        expect(render).toHaveBeenCalledExactlyOnceWith({
          type: '__RenderPage',
          data: [data],
          origin: 'ENGINECONTEXT',
        });
        void mts.__WebCoreWasmUpdateData(
          { raw: 5 },
          'next',
        );
        const updated = onJS ? { raw: 5 } : { value: 6, name: 'next' };
        expect(scope.updatePage).toHaveBeenLastCalledWith(updated, {
          processorName: 'next',
        });
        expect(sent.splice(0)).toEqual([['updateData', updated, 'next']]);
        expect(process.mock.calls.map(call => call[1])).toEqual(
          onJS ? [] : ['initial', 'next'],
        );
      }
    } finally {
      hostFiles.delete(ENTRY);
      scope.processData = oldProcess;
      scope.renderPage = oldRender;
      scope.updatePage = oldUpdate;
    }
  });

  it('switches exposure, with web-core\'s sendEvent default', () => {
    switchExposure.mockClear();
    mts.lynx.stopExposure();
    mts.lynx.stopExposure({ sendEvent: false });
    mts.lynx.stopExposure({});
    mts.lynx.resumeExposure();
    // `on`, then `sendEvent`, which a resume does not read.
    expect(switchExposure.mock.calls).toEqual([
      [false, true],
      [false, false],
      [false, true],
      [true, false],
    ]);
  });

  it('gives the host the release the card names', () => {
    setSourceMapRelease.mockClear();
    card._SetSourceMapRelease({ release: '1' });
    card._SetSourceMapRelease({});
    card._SetSourceMapRelease();
    expect(setSourceMapRelease.mock.calls).toEqual([
      ['1'],
      [undefined],
      [undefined],
    ]);
  });

  it('reports diagnostics to the host, with severity and the values themselves', () => {
    reportedErrors.mockClear();
    const error = new Error('render failed');
    card._ReportError(error, { level: 'warning' });
    expect(reportedErrors.mock.lastCall?.[0]).toBe('warn');
    expect(reportedErrors.mock.lastCall?.[1]).toBe(error);
    mts.lynx.reportError('still running', { level: 'error' });
    expect(reportedErrors).toHaveBeenLastCalledWith('error', 'still running');
    expect(sent).toEqual([]);
  });
});

describe('boot', () => {
  const steps: string[] = [];
  const step = (name: string) => () => {
    steps.push(name);
  };
  const global = globalThis as unknown as Record<string, unknown>;

  beforeEach(() => {
    steps.length = 0;
    reportedErrors.mockClear();
    flushElementTree.mockImplementation(step('flush'));
    global['bootStep'] = (name: string) => steps.push(name);
    scope.processData = (data) => {
      steps.push(`processor after ${sent.length} calls`);
      return { processed: data };
    };
    scope.renderPage = (data) => {
      steps.push(`render after ${String(sent[0]?.[0])}`);
      Promise.resolve().then(step('job of the render'));
      return data;
    };
  });

  afterEach(() => {
    flushElementTree.mockReset();
    hostFiles.delete(ENTRY);
    delete global['bootStep'];
    scope.processData = undefined;
    scope.renderPage = undefined;
  });

  it('runs the entry and its jobs, the processor, the background thread, the render and the flush', async () => {
    hostFiles.set(
      ENTRY,
      `bootStep('entry');
      Promise.resolve().then(() => bootStep('job of the entry'));`,
    );
    const mts = createRuntime({ initData: { seed: 1 } });
    await mts.__WebCoreWasmBoot();
    expect(steps).toEqual([
      'entry',
      'job of the entry',
      'processor after 0 calls',
      'render after start',
      'job of the render',
      'flush',
    ]);
    expect(moduleLoads.at(-1)).toEqual([ENTRY, '']);
    expect(sent).toEqual([
      ['start', { processed: { seed: 1 } }, mts.lynx.SystemInfo],
    ]);
    expect(reportedErrors).not.toHaveBeenCalled();
  });

  it('goes on past an entry that throws or does not compile, which is reported', async () => {
    for (
      const [text, error] of [
        [`throw Error('entry failed')`, { message: 'entry failed' }],
        ['(', { name: 'SyntaxError' }],
      ] as const
    ) {
      steps.length = 0;
      sent.length = 0;
      reportedErrors.mockClear();
      hostFiles.set(ENTRY, text);
      await createRuntime().__WebCoreWasmBoot();
      expect(reportedErrors).toHaveBeenCalledExactlyOnceWith(
        'error',
        expect.objectContaining(error),
      );
      expect(steps).toEqual([
        'processor after 0 calls',
        'render after start',
        'job of the render',
        'flush',
      ]);
    }
  });

  it('rejects for a bundle without an entry, and nothing of the card runs', async () => {
    await expect(createRuntime().__WebCoreWasmBoot()).rejects.toThrow(
      'has no main-thread entry (`root`)',
    );
    expect(steps).toEqual([]);
    expect(sent).toEqual([]);
    expect(reportedErrors).not.toHaveBeenCalled();
  });

  it('renders the init data of the page when the entry clears lynx.__initData', async () => {
    hostFiles.set(ENTRY, 'lynx.__initData = undefined;');
    const render = rstest.fn();
    scope.processData = undefined;
    scope.renderPage = render;
    const mts = createRuntime({ initData: { seed: 1 } });
    await mts.__WebCoreWasmBoot();
    expect(mts.lynx.__initData).toBeUndefined();
    expect(render).toHaveBeenCalledExactlyOnceWith({ seed: 1 });
    expect(sent[0]?.[1]).toEqual({ seed: 1 });
  });
});

it('tells the background thread nothing once the card is being disposed of', () => {
  const mts = createRuntime();
  mts.__WebCoreWasmDispose();
  card.__OnLifecycleEvent(['late']);
  expect(mts.__WebCoreWasmUpdateData({}, '')).toBeUndefined();
  mts.__WebCoreWasmUpdateGlobalProps({ late: true });
  expect(sent).toEqual([]);
});

it('dispatches __DestroyLifetime on the native context, whose listener can still tell the background thread', () => {
  const mts = createRuntime();
  const onEngine = rstest.fn();
  const onNative = rstest.fn(() => {
    mts.lynx.getJSContext().dispatchEvent({ type: 'bye' });
    throw Error('cleanup failed');
  });
  mts.lynx.getEngine().addEventListener('__DestroyLifetime', onEngine);
  mts.lynx.getNative().addEventListener('__DestroyLifetime', onNative);
  reportedErrors.mockClear();
  mts.__WebCoreWasmDispose();
  expect(onNative).toHaveBeenCalledExactlyOnceWith({
    type: '__DestroyLifetime',
    data: undefined,
    origin: 'NATIVECONTEXT',
  });
  expect(onEngine).not.toHaveBeenCalled();
  expect(reportedErrors).toHaveBeenCalledTimes(1);
  expect(sent).toEqual([
    ['dispatchContextEvent', { type: 'bye', data: undefined }],
  ]);
  mts.lynx.getJSContext().dispatchEvent({ type: 'late' });
  expect(sent).toHaveLength(1);
});

describe('the names a card reads', () => {
  let runtime: MainThreadRuntime;
  const global = globalThis as unknown as Record<string, unknown>;
  const cardUrl = 'app:///function/card.web.bundle';
  const updateProps = (props: Record<string, unknown>) => {
    runtime.__WebCoreWasmUpdateGlobalProps(props);
  };

  beforeAll(() => {
    runtime = createRuntime({ cardUrl, globalProps: { theme: 'light' } });
  });

  it('are there before the entry runs', () => {
    expect(global['SystemInfo']).toBe(runtime.lynx.SystemInfo);
    expect(global['SystemInfo'])
      .toEqual({ platform: 'web', lynxSdkVersion: '4.1.0', ...SCREEN });
    expect(Object.isFrozen(global['SystemInfo'])).toBe(true);
    expect(global['__globalProps']).toBe(runtime.lynx.__globalProps);
    expect(global['__Card__']).toBe(cardUrl);
  });

  it('are read again by code that already ran: new global props, and a function the card replaced', async () => {
    const url = `${cardUrl}/root.js`;
    hostFiles.set(
      url,
      `globalThis.cardReads = () => [__Card__, __globalProps, SystemInfo];
      globalThis.cardFlushes = () => __FlushElementTree();`,
    );
    await runtime.__WebCoreWasmBoot();
    expect(moduleLoads.at(-1)).toEqual([url, '']);
    const reads = global['cardReads'] as () => unknown[];
    expect(reads()).toEqual([
      cardUrl,
      { theme: 'light' },
      runtime.lynx.SystemInfo,
    ]);
    updateProps({ theme: 'dark' });
    expect(reads()[1]).toBe(runtime.lynx.__globalProps);
    expect(reads()[1]).toEqual({ theme: 'dark' });

    const replacement = rstest.fn();
    global['__FlushElementTree'] = replacement;
    try {
      (global['cardFlushes'] as () => void)();
      expect(replacement).toHaveBeenCalledTimes(1);
    } finally {
      global['__FlushElementTree'] = flushElementTree;
      delete global['cardReads'];
      delete global['cardFlushes'];
    }
  });

  it('evaluates a section at each call, with module and exports', () => {
    const url = `${cardUrl}/main-thread.js`;
    hostFiles.set(
      url,
      `module.exports = { runs: globalThis.sectionRuns = (globalThis.sectionRuns ?? 0) + 1 };`,
    );
    const { loadScript } = runtime.lynx;
    expect(loadScript('main-thread', {})).toEqual({ runs: 1 });
    expect(loadScript('/main-thread', { bundleName: cardUrl }))
      .toEqual({ runs: 2 });
    expect(moduleLoads.at(-1)).toEqual([url, 'module, exports']);
    expect(() => loadScript('none', { bundleName: cardUrl })).toThrow(
      `lynx.loadScript: section "none" not found in bundle ${cardUrl}`,
    );
    delete global['sectionRuns'];
  });

  it('fetchBundle answers a promise of a record, and wait what is known at the call', async () => {
    const url = 'https://cdn.test/external.bundle';
    const loaded = { url, code: 0, errorMsg: '' };
    const { fetchBundle } = runtime.lynx;
    const held = fetchBundle(url);
    expect(held.wait(5)).toEqual(loaded);
    await expect(held.then(({ code }) => code)).resolves.toBe(0);

    const timeout = {
      url,
      code: -2,
      errorMsg:
        `ResponsePromise wait timeout after 0.5 seconds for url: ${url}`,
    };
    fetchResource.mockReturnValueOnce(Promise.resolve());
    const pending = fetchBundle(url);
    expect(pending.wait(0.5)).toEqual(timeout);
    expect(await pending).toEqual(loaded);
    expect(pending.wait(0.5)).toEqual(loaded);

    fetchResource.mockReturnValueOnce(Promise.reject(new Error('gone')));
    const failed = fetchBundle(url);
    expect(failed.wait(0.5)).toEqual(timeout);
    const record = { url, code: -1, errorMsg: 'gone' };
    expect(await failed).toEqual(record);
    expect(failed.wait(0.5)).toEqual(record);
  });

  it('__QueryComponent answers null, and the component\'s value in a later job, evaluated once', async () => {
    const url = 'https://cdn.test/component.bundle';
    hostFiles.set(
      `${url}/root.js`,
      'module.exports = { runs: globalThis.componentRuns = (globalThis.componentRuns ?? 0) + 1 };',
    );
    const callback = rstest.fn();
    const process = rstest.fn((value: unknown, name: string) => ({
      value,
      name,
    }));
    global['processEvalResult'] = process;
    try {
      expect(card.__QueryComponent(url, callback)).toBeNull();
      expect(callback).not.toHaveBeenCalled();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const evalResult = { value: { runs: 1 }, name: url };
      expect(callback).toHaveBeenCalledExactlyOnceWith({
        code: 0,
        data: { url, evalResult },
      });
      card.__QueryComponent(url, callback);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(callback.mock.calls[1]).toEqual(callback.mock.calls[0]);
      expect(process).toHaveBeenCalledTimes(1);
      callback.mockClear();

      reportedErrors.mockClear();
      card.__QueryComponent('https://cdn.test/no-root.bundle', callback);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(callback).not.toHaveBeenCalled();
      expect(reportedErrors).toHaveBeenCalledTimes(1);

      const gone = new Error('gone');
      fetchResource.mockReturnValueOnce(Promise.reject(gone));
      card.__QueryComponent('https://cdn.test/gone.bundle', callback);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(callback).not.toHaveBeenCalled();
      expect(reportedErrors).toHaveBeenLastCalledWith('error', gone);
    } finally {
      delete global['processEvalResult'];
      delete global['componentRuns'];
    }
  });

  it('evaluates a component once for both scripts', async () => {
    const url = 'https://cdn.test/shared.bundle';
    hostFiles.set(`${url}/root.js`, 'module.exports = "component";');
    const loads = moduleLoads.length;
    const requests = createRuntime().__WebCoreWasmBackgroundRequests;
    requests.evaluateComponent(url);
    card.__QueryComponent(url);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(moduleLoads).toHaveLength(loads + 1);
    expect(() => requests.evaluateComponent('no-root.bundle')).toThrow(
      'section "root" not found',
    );
  });

  it('__QueryComponent evaluates a component without a callback', async () => {
    const url = 'https://cdn.test/no-callback.bundle';
    hostFiles.set(`${url}/root.js`, 'module.exports = "component";');
    const process = rstest.fn();
    global['processEvalResult'] = process;
    try {
      expect(card.__QueryComponent(url)).toBeNull();
      expect(process).not.toHaveBeenCalled();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(moduleLoads.at(-1)).toEqual([
        `${url}/root.js`,
        'module, exports',
      ]);
      expect(process).toHaveBeenCalledExactlyOnceWith('component', url);
    } finally {
      delete global['processEvalResult'];
    }
  });
});

describe('what the background script asks', () => {
  const requests = () => mts.__WebCoreWasmBackgroundRequests;

  it('calls a global function with its data and answers or throws as it does', () => {
    const promise = Promise.resolve(7);
    scope.lepusMethod = function(this: unknown, data) {
      expect(this).toBe(scope);
      return data;
    };
    for (const data of [undefined, null, 42, promise]) {
      expect(requests().callLepusMethod('lepusMethod', data)).toBe(data);
    }
    scope.lepusMethod = () => {
      throw new TypeError('method failed');
    };
    expect(() => requests().callLepusMethod('lepusMethod', {}))
      .toThrow('method failed');
    delete scope.lepusMethod;
  });

  it('logs a call of a function the card does not have', () => {
    const error = rstest.spyOn(console, 'error').mockImplementation(() => {});
    expect(requests().callLepusMethod('absent', {})).toBeUndefined();
    expect(error).toHaveBeenCalledExactlyOnceWith(
      'Method absent not found on mainThreadGlobalThis',
    );
    error.mockRestore();
  });

  it('hands an event of its core context to the listeners of the JS context', () => {
    const listener = rstest.fn();
    const jsContext = mts.lynx.getJSContext();
    jsContext.addEventListener('asked', listener);
    requests().receiveContextEvent({ type: 'asked', data: 1 });
    requests().receiveContextEvent({ type: 'asked' });
    jsContext.removeEventListener('asked', listener);
    expect(listener.mock.calls).toEqual([
      [{ type: 'asked', data: 1, origin: 'JSContext' }],
      [{ type: 'asked', data: {}, origin: 'JSContext' }],
    ]);
  });
});
