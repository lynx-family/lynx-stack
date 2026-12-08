// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import assert from 'node:assert/strict';

import { afterEach, beforeEach, rstest, test } from '@rstest/core';

let allocateIslandInstanceId;
let emitIslandEvent;
let initializeIslandBackground;
let mountIsland;
let registerIslandEventListener;
let requestIslandBundle;

function loadRuntime() {
  rstest.resetModules();
  return import('@lynx-js/islands');
}

const restorers = [];
afterEach(() => {
  for (const restore of restorers.splice(0).reverse()) restore();
});

function globals(values) {
  for (const [key, value] of Object.entries(values)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    restorers.push(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
}

beforeEach(async () => {
  ({
    allocateIslandInstanceId,
    emitIslandEvent,
    initializeIslandBackground,
    mountIsland,
    registerIslandEventListener,
    requestIslandBundle,
  } = await loadRuntime());
  const page = { id: 0 };
  globals({
    __GetPageElement: () => page,
    __GetElementUniqueID: element => element.id,
    __QuerySelector: assert.fail,
  });
});

test.each([undefined, 'async'])(
  '%s loading never waits for a pending bundle',
  mode => {
    const wait = rstest.fn(() => ({ code: 0, url: 'ready' }));
    globals({
      lynx: {
        fetchBundle: () => ({ then: () => undefined, wait }),
      },
    });
    assert.equal(requestIslandBundle('pending', mode), undefined);
    assert.equal(wait.mock.calls.length, 0);
  },
);

test.each([undefined, 'default'])(
  '%s host resources are immediately available and never use fetch or wait',
  url => {
    const fetchBundle = rstest.fn();
    globals({ lynx: { fetchBundle } });
    assert.equal(requestIslandBundle(url, 'async'), 'default');
    assert.equal(requestIslandBundle(url, 'sync'), 'default');
    assert.equal(fetchBundle.mock.calls.length, 0);
  },
);

test('sync loading returns the wait result and caches it for both modes', async () => {
  let finish;
  const response = {
    then(resolve) {
      finish = resolve;
    },
    wait: rstest.fn(function(timeout) {
      assert.equal(this, response);
      assert.equal(timeout, 5);
      return { code: 0, url: 'resolved' };
    }),
  };
  const fetchBundle = rstest.fn(() => response);
  const loadScript = rstest.fn();
  globals({ lynx: { fetchBundle, loadScript } });

  assert.equal(requestIslandBundle('source', 'sync'), 'resolved');
  assert.equal(requestIslandBundle('source'), 'resolved');
  assert.equal(requestIslandBundle('source', 'sync'), 'resolved');
  assert.equal(await initializeIslandBackground('source', 'card'), 'resolved');
  // A delayed callback must not replace the already resolved wait result.
  finish({ code: 1, error_msg: 'late callback' });
  assert.equal(requestIslandBundle('source', 'sync'), 'resolved');
  assert.equal(fetchBundle.mock.calls.length, 1);
  assert.equal(response.wait.mock.calls.length, 1);
  assert.deepEqual(loadScript.mock.calls, [['card', {
    bundleName: 'resolved',
  }]]);
});

test('a sync consumer can wait on an existing async request and resolve its subscribers', async () => {
  const wait = rstest.fn(() => ({ code: 0, url: 'shared' }));
  const fetchBundle = rstest.fn(() => ({ then: () => undefined, wait }));
  const loadScript = rstest.fn();
  globals({ lynx: { fetchBundle, loadScript } });
  assert.equal(requestIslandBundle('source'), undefined);
  const first = initializeIslandBackground('source', 'card');
  const second = initializeIslandBackground('source', 'card');

  assert.equal(requestIslandBundle('source', 'sync'), 'shared');
  assert.deepEqual(await Promise.all([first, second]), ['shared', 'shared']);
  assert.equal(fetchBundle.mock.calls.length, 1);
  assert.equal(wait.mock.calls.length, 1);
  assert.equal(loadScript.mock.calls.length, 1);
});

test('sync loading skips wait when the native callback completes immediately', () => {
  const wait = rstest.fn();
  globals({
    lynx: {
      fetchBundle: () => ({
        then(resolve) {
          resolve({ code: 0, url: 'cached' });
        },
        wait,
      }),
    },
  });
  assert.equal(requestIslandBundle('cached', 'sync'), 'cached');
  assert.equal(wait.mock.calls.length, 0);
});

test('the explicit mode controls waiting and leaves URL queries unchanged', () => {
  const wait = rstest.fn(() => ({ code: 0, url: 'ready' }));
  const fetchBundle = rstest.fn(() => ({ then: () => undefined, wait }));
  globals({ lynx: { fetchBundle } });

  assert.equal(requestIslandBundle('bundle?sync=true', 'async'), undefined);
  assert.equal(wait.mock.calls.length, 0);
  assert.equal(requestIslandBundle('bundle?sync=false', 'sync'), 'ready');
  assert.equal(wait.mock.calls.length, 1);
  assert.deepEqual(fetchBundle.mock.calls, [
    ['bundle?sync=true', {}],
    ['bundle?sync=false', {}],
  ]);
});

test('a native callback fired during wait resolves shared consumers only once', async () => {
  let finish;
  const fetchBundle = rstest.fn(() => ({
    then(resolve) {
      finish = resolve;
    },
    wait() {
      const info = { code: 0, url: 'ready-during-wait' };
      finish(info);
      return info;
    },
  }));
  const loadScript = rstest.fn();
  globals({ lynx: { fetchBundle, loadScript } });
  const background = initializeIslandBackground('pending', 'card');
  assert.equal(requestIslandBundle('pending', 'sync'), 'ready-during-wait');
  assert.equal(await background, 'ready-during-wait');
  assert.equal(fetchBundle.mock.calls.length, 1);
  assert.equal(loadScript.mock.calls.length, 1);
});

test.each([
  ['timeout', () => ({ code: 1, error_msg: 'timeout' })],
  ['missing result', () => undefined],
  ['missing URL', () => ({ code: 0 })],
  ['exception', () => {
    throw Error('wait failed');
  }],
])(
  'a sync %s keeps the async request pending without repeated blocking',
  async (_kind, result) => {
    let finish;
    const wait = rstest.fn(result);
    const fetchBundle = rstest.fn(() => ({
      then(resolve) {
        finish = resolve;
      },
      wait,
    }));
    globals({ lynx: { fetchBundle, loadScript: () => undefined } });
    assert.equal(requestIslandBundle('pending', 'sync'), undefined);
    const initialized = initializeIslandBackground('pending', 'card');
    assert.equal(requestIslandBundle('pending', 'sync'), undefined);
    assert.equal(requestIslandBundle('pending'), undefined);
    assert.equal(wait.mock.calls.length, 1);
    assert.equal(fetchBundle.mock.calls.length, 1);

    finish({ code: 0, url: 'eventually-ready' });
    assert.equal(await initialized, 'eventually-ready');
    assert.equal(requestIslandBundle('pending', 'sync'), 'eventually-ready');
  },
);

test('an async failure after a sync timeout reaches subscribers and remains cached', async () => {
  let finish;
  const wait = rstest.fn(() => ({ code: 1, error_msg: 'timeout' }));
  const fetchBundle = rstest.fn(() => ({
    then(resolve) {
      finish = resolve;
    },
    wait,
  }));
  globals({ lynx: { fetchBundle } });
  requestIslandBundle('failed', 'sync');
  const failed = initializeIslandBackground('failed', 'card');
  const rejection = assert.rejects(failed, /offline/);
  finish({ code: 1, error_msg: 'offline' });
  await rejection;
  assert.equal(requestIslandBundle('failed', 'sync'), undefined);
  await assert.rejects(initializeIslandBackground('failed', 'card'), /offline/);
  assert.equal(fetchBundle.mock.calls.length, 1);
  assert.equal(wait.mock.calls.length, 1);
});

test('sync loading on Web falls back to its Promise without a wait method', async () => {
  const fetchBundle = rstest.fn(() =>
    Promise.resolve({ code: 0, url: 'web-ready' })
  );
  globals({
    lynx: { fetchBundle, loadScript: () => undefined },
    SystemInfo: { platform: 'web' },
  });
  assert.equal(requestIslandBundle('web', 'sync'), undefined);
  assert.equal(await initializeIslandBackground('web', 'card'), 'web-ready');
  assert.equal(requestIslandBundle('web', 'sync'), 'web-ready');
  assert.equal(fetchBundle.mock.calls.length, 1);
});

test('a first-frame request keeps a failed download cached', () => {
  let finish;
  let fetches = 0;
  globals({
    lynx: {
      fetchBundle() {
        fetches++;
        return {
          then(resolve) {
            finish = resolve;
          },
        };
      },
    },
  });
  assert.equal(requestIslandBundle('first-frame'), undefined);
  assert.equal(requestIslandBundle('first-frame'), undefined);
  assert.equal(fetches, 1);
  finish({ code: 1, error_msg: 'offline' });
  assert.equal(requestIslandBundle('first-frame'), undefined);
  assert.equal(fetches, 1);
});

test('concurrent consumers share the fetch and evaluate each resolved background section once', async () => {
  const fetches = [];
  const sections = [];
  let finish;
  globals({
    lynx: {
      fetchBundle(entry) {
        fetches.push(entry);
        return {
          then(resolve) {
            finish = resolve;
          },
        };
      },
      getCustomSectionSync(key, bundle) {
        assert.deepEqual([key, bundle], ['__sectionMap', 'resolved']);
        return { math: 'math.123' };
      },
      loadScript(name, { bundleName }) {
        sections.push([name, bundleName]);
        return { name };
      },
    },
  });
  assert.equal(requestIslandBundle('requested'), undefined);
  let active = true;
  const superseded = initializeIslandBackground(
    'requested',
    'old',
    () => active,
  );
  const first = initializeIslandBackground('requested', 'math');
  const second = initializeIslandBackground('requested', 'math');
  const third = initializeIslandBackground('requested', 'card');
  active = false;
  finish({ code: 0, url: 'resolved' });
  assert.equal(await superseded, undefined);
  assert.equal(await first, await second);
  assert.equal(await third, 'resolved');
  assert.deepEqual(fetches, ['requested']);
  assert.deepEqual(sections, [['math.123', 'resolved'], ['card', 'resolved']]);
});

test('a failed URL stays failed while a new URL initializes independently', async () => {
  let fetches = 0;
  let loads = 0;
  globals({
    lynx: {
      fetchBundle() {
        return {
          then(resolve) {
            resolve(
              ++fetches === 1
                ? { code: 1, error_msg: 'offline' }
                : { code: 0, url: 'retried' },
            );
          },
        };
      },
      loadScript() {
        if (++loads === 1) throw Error('script failed');
        return 42;
      },
    },
  });
  await assert.rejects(initializeIslandBackground('retry', 'math'), /offline/);
  await assert.rejects(initializeIslandBackground('retry', 'math'), /offline/);
  await assert.rejects(
    initializeIslandBackground('other', 'math'),
    /script failed/,
  );
  assert.equal(await initializeIslandBackground('other', 'math'), 'retried');
  assert.equal(fetches, 2);
  assert.equal(loads, 2);
});

test('two mounts share script and CSS and own independent renderers', () => {
  const calls = [];
  let count = 0;
  globals({
    lynx: {
      loadScript: (name, { bundleName }) => {
        calls.push([name, bundleName]);
        return {
          create() {
            const id = ++count;
            return {
              render({ container }, props) {
                calls.push([id, container, props]);
              },
              update(props) {
                calls.push([id, props]);
              },
              dispose() {
                calls.push([id, 'dispose']);
              },
            };
          },
        };
      },
    },
    __LoadStyleSheet(name, url) {
      calls.push([name, url]);
      return 0;
    },
    __AdoptStyleSheet(sheet) {
      calls.push(['adopt', sheet]);
    },
  });
  const one = { id: 1 };
  const two = { id: 2 };
  const first = mountIsland('resource', 'math', one, 'A');
  const second = mountIsland('resource', 'math', two, 'B');
  first.update('C');
  first.dispose();
  second.update('D');
  assert.deepEqual(calls, [
    ['math__main-thread', 'resource'],
    ['math:CSS', 'resource'],
    ['adopt', 0],
    [1, one, 'A'],
    [2, two, 'B'],
    [1, 'C'],
    [1, 'dispose'],
    [2, 'D'],
  ]);
});

test('an island without CSS can mount, and a partially mounted renderer is disposed on error', () => {
  let disposed = false;
  globals({
    lynx: {
      loadScript: () => ({
        create: () => ({
          render() {
            throw Error('render failed');
          },
          dispose() {
            disposed = true;
          },
        }),
      }),
    },
    __LoadStyleSheet: () => null,
    __AdoptStyleSheet: assert.fail,
  });
  assert.throws(
    () => mountIsland('no-css', 'card', {}, {}),
    /render failed/,
  );
  assert.equal(disposed, true);
});

test.each(['async', 'sync'])(
  'a rejected Web %s fetch reaches pending and later callers with the original error',
  async mode => {
    let attempts = 0;
    const failure = new Error('RPC disconnected');
    globals({
      lynx: {
        fetchBundle() {
          attempts++;
          if (attempts === 1) return Promise.reject(failure);
          if (attempts === 2) {
            return Promise.resolve({ code: -1, errorMsg: 'Web timeout' });
          }
          return Promise.resolve({ code: 0, url: 'ready' });
        },
        loadScript: () => undefined,
      },
    });
    requestIslandBundle('web', mode);
    await Promise.all([
      assert.rejects(initializeIslandBackground('web', 'one'), failure),
      assert.rejects(initializeIslandBackground('web', 'two'), failure),
    ]);
    await assert.rejects(initializeIslandBackground('web', 'two'), failure);
    await assert.rejects(
      initializeIslandBackground('timeout', 'two'),
      /Web timeout/,
    );
    await assert.rejects(
      initializeIslandBackground('timeout', 'two'),
      /Web timeout/,
    );
    assert.equal(await initializeIslandBackground('fresh', 'two'), 'ready');
    assert.equal(attempts, 3);
  },
);

test('re-evaluating the modules resets bundle, section and stylesheet caches', async () => {
  for (let i = 0; i < 2; i++) {
    const runtime = await loadRuntime();
    const fetches = [];
    const loads = [];
    globals({
      lynx: {
        fetchBundle: url => {
          fetches.push(url);
          return Promise.resolve({ code: 0, url });
        },
        loadScript(name, { bundleName }) {
          loads.push([bundleName, name]);
          return { create: () => ({ render: () => undefined }) };
        },
      },
      __LoadStyleSheet: (name, url) => [url, name],
      __AdoptStyleSheet: sheet => loads.push(sheet),
    });
    for (const [url, name] of [['x:y', 'z'], ['x', 'y:z'], ['x:y', 'z']]) {
      await runtime.initializeIslandBackground(url, name);
      runtime.mountIsland(url, name, {}, {});
    }
    assert.deepEqual(fetches, ['x:y', 'x']);
    assert.deepEqual(loads, [
      ['x:y', 'z'],
      ['x:y', 'z__main-thread'],
      ['x:y', 'z:CSS'],
      ['x', 'y:z'],
      ['x', 'y:z__main-thread'],
      ['x', 'y:z:CSS'],
    ]);
  }
});

test('without stylesheet APIs a renderer can mount and rollback preserves its original error', () => {
  const errors = [];
  globals({
    lynx: {
      loadScript: () => ({
        create: () => ({
          render(_context, fail) {
            if (fail) throw Error('render failed');
          },
          dispose() {
            throw Error('cleanup failed');
          },
        }),
      }),
      reportError: error => errors.push(String(error)),
    },
    __LoadStyleSheet: undefined,
    __AdoptStyleSheet: undefined,
  });
  mountIsland('web-card', 'card', {}, false);
  assert.throws(
    () => mountIsland('web-card', 'card', {}, true),
    /render failed/,
  );
  assert.deepEqual(errors, ['Error: cleanup failed']);
});

test('mount context uses the current page and each resolved container without caching handles', () => {
  const firstPage = { id: 0 };
  const nextPage = { id: 9 };
  const firstContainer = { owner: 'first' };
  const nextContainer = { owner: 'next' };
  let page = firstPage;
  let loads = 0;
  const contexts = [];
  globals({
    lynx: {
      loadScript() {
        loads++;
        return {
          create: () => ({
            render(...args) {
              contexts.push(args);
            },
          }),
        };
      },
    },
    __GetPageElement: () => page,
    __GetElementUniqueID: element => element.id,
    __LoadStyleSheet: undefined,
    __AdoptStyleSheet: undefined,
  });
  mountIsland('context', 'card', firstContainer, { title: 'First' });
  page = nextPage;
  mountIsland('context', 'card', nextContainer, { title: 'Next' });
  assert.deepEqual(contexts, [
    [{
      page: firstPage,
      pageId: 0,
      container: firstContainer,
    }, { title: 'First' }],
    [{
      page: nextPage,
      pageId: 9,
      container: nextContainer,
    }, { title: 'Next' }],
  ]);
  assert.equal(loads, 1);
});

test('a missing mount page or container disposes the renderer before its render method runs', () => {
  for (const missing of ['page', 'container']) {
    let renders = 0;
    let disposals = 0;
    const page = { id: 0 };
    globals({
      lynx: {
        loadScript: () => ({
          create: () => ({
            render() {
              renders++;
            },
            dispose() {
              disposals++;
            },
          }),
        }),
      },
      __GetPageElement: () => missing === 'page' ? undefined : page,
      __LoadStyleSheet: undefined,
      __AdoptStyleSheet: undefined,
    });
    assert.throws(
      () =>
        mountIsland(
          'missing-' + missing,
          'card',
          missing === 'container' ? null : {},
          {},
        ),
      missing === 'page'
        ? /without a host page/
        : /without a container/,
    );
    assert.equal(renders, 0);
    assert.equal(disposals, 1);
  }
});

test('empty mount IDs neither subscribe nor emit, including the injected LynXML helper', async () => {
  const { emitIslandEvent: emitFromLynXML } = await import(
    '../lib/emit-island-event.js'
  );
  globals({ lynx: { getJSModule: assert.fail } });
  const cleanup = registerIslandEventListener('', assert.fail);
  emitIslandEvent('', { type: 'tick' });
  emitFromLynXML('', { type: 'tick' });
  cleanup();
});

const islandEventName = '@lynx-js/islands:event';

function installEventEmitter() {
  const listeners = new Map();
  const emitter = {
    addListener(name, fn) {
      const list = listeners.get(name) ?? [];
      list.push(fn);
      listeners.set(name, list);
    },
    removeListener(name, fn) {
      const list = listeners.get(name);
      if (!list) return;
      const index = list.indexOf(fn);
      if (index !== -1) list.splice(index, 1);
    },
    emit(name, args) {
      listeners.get(name)?.forEach(fn => fn(...args));
    },
  };
  const host = Object.freeze({
    getJSModule(name) {
      return name === 'GlobalEventEmitter' ? emitter : undefined;
    },
  });
  globals({ lynx: host });
  return { listeners, emitter };
}

test('background events route through GlobalEventEmitter by instanceId without mutating lynx', async () => {
  installEventEmitter();
  const nested = await loadRuntime();
  const mountA = allocateIslandInstanceId();
  const mountB = nested.allocateIslandInstanceId();
  assert.ok(mountA && mountB);
  assert.notEqual(mountA, allocateIslandInstanceId());
  assert.notEqual(mountA, mountB);
  const receivedA = [];
  const receivedB = [];
  const cleanupA = registerIslandEventListener(mountA, event => {
    receivedA.push(event);
  });
  const cleanupB = nested.registerIslandEventListener(mountB, event => {
    receivedB.push(event);
  });

  nested.emitIslandEvent(mountA, { type: 'tick', value: 1 });
  emitIslandEvent(mountB, { type: 'tick', value: 2 });
  emitIslandEvent('unknown', { type: 'tick', value: 3 });
  assert.deepEqual(receivedA, [{ type: 'tick', value: 1 }]);
  assert.deepEqual(receivedB, [{ type: 'tick', value: 2 }]);

  // Cleaning up an earlier listener leaves another listener on the same ID intact.
  const second = [];
  const cleanupSecond = registerIslandEventListener(mountA, event => {
    second.push(event);
  });
  cleanupA();
  emitIslandEvent(mountA, { type: 'tick', value: 4 });
  assert.deepEqual(receivedA, [{ type: 'tick', value: 1 }]);
  assert.deepEqual(second, [{ type: 'tick', value: 4 }]);

  cleanupSecond();
  cleanupB();
  emitIslandEvent(mountA, { type: 'tick', value: 5 });
  emitIslandEvent(mountB, { type: 'tick', value: 6 });
  assert.deepEqual(second, [{ type: 'tick', value: 4 }]);
  assert.deepEqual(receivedB, [{ type: 'tick', value: 2 }]);

  // Missing global lynx or getJSModule is a safe no-op for both register and emit.
  globals({ lynx: {} });
  const noopCleanup = registerIslandEventListener('mount-a', assert.fail);
  assert.equal(noopCleanup(), undefined);
  assert.equal(
    emitIslandEvent('mount-a', { type: 'tick', value: 7 }),
    undefined,
  );
  globals({ lynx: undefined });
  assert.equal(
    registerIslandEventListener('mount-a', assert.fail)(),
    undefined,
  );
  assert.equal(
    emitIslandEvent('mount-a', { type: 'tick', value: 8 }),
    undefined,
  );
});

test('mount churn leaves one host event key and detaches only after the last subscription', async () => {
  const { listeners } = installEventEmitter();
  emitIslandEvent('unknown', { type: 'ignored' });
  assert.equal(listeners.size, 0);
  for (let index = 0; index < 1000; index++) {
    registerIslandEventListener(`mount-${index}`, assert.fail)();
  }
  const active = rstest.fn();
  const cleanup = registerIslandEventListener('active', active);
  assert.deepEqual([...listeners.keys()], [islandEventName]);
  assert.equal(listeners.get(islandEventName).length, 1);
  await Promise.resolve();
  emitIslandEvent('mount-999', { type: 'ignored' });
  emitIslandEvent('active', { type: 'tick' });
  assert.deepEqual(active.mock.calls, [[{ type: 'tick' }]]);
  cleanup();
  await Promise.resolve();
  assert.deepEqual(listeners.get(islandEventName), []);
});

test('each registration of the same callback has an independent cleanup', () => {
  const { listeners } = installEventEmitter();
  const handler = rstest.fn();
  const first = registerIslandEventListener('id', handler);
  const second = registerIslandEventListener('id', handler);
  assert.equal(listeners.get(islandEventName).length, 1);
  const event = { type: 'tick' };
  emitIslandEvent('id', event);
  assert.equal(handler.mock.calls.length, 2);
  first();
  first();
  emitIslandEvent('id', event);
  assert.equal(handler.mock.calls.length, 3);
  second();
  emitIslandEvent('id', event);
  assert.equal(handler.mock.calls.length, 3);
});

test('nested dispatch sees new listeners while the outer dispatch respects cancellations', () => {
  installEventEmitter();
  const calls = [];
  const id = allocateIslandInstanceId();
  const self = registerIslandEventListener(id, () => {
    self();
    cancel();
    registerIslandEventListener(id, event => calls.push(`new:${event.type}`));
    emitIslandEvent(id, { type: 'nested' });
  });
  registerIslandEventListener(id, event => calls.push(`next:${event.type}`));
  const cancel = registerIslandEventListener(id, assert.fail);
  emitIslandEvent(id, { type: 'outer' });
  assert.deepEqual(calls, ['next:nested', 'new:nested', 'next:outer']);
});

test('cleanup from another bundle does not skip later host listeners', async () => {
  const { emitter, listeners } = installEventEmitter();
  const otherBundle = await loadRuntime();
  const cleanup = registerIslandEventListener('earlier', assert.fail);
  const cleanupOther = otherBundle.registerIslandEventListener('id', cleanup);
  const last = rstest.fn();
  emitter.addListener(islandEventName, last);
  const event = { type: 'tick' };
  emitIslandEvent('id', event);
  assert.deepEqual(last.mock.calls, [['id', event]]);
  cleanupOther();
  await Promise.resolve();
  assert.deepEqual(listeners.get(islandEventName), [last]);
});

test('a runtime isolates identical instance IDs on different page emitters', async () => {
  const first = installEventEmitter();
  const firstListener = rstest.fn();
  const cleanup = registerIslandEventListener('id', firstListener);
  installEventEmitter();
  const secondListener = rstest.fn();
  registerIslandEventListener('id', secondListener);
  emitIslandEvent('id', { type: 'second' });
  first.emitter.emit(islandEventName, ['id', { type: 'first' }]);
  assert.deepEqual(firstListener.mock.calls, [[{ type: 'first' }]]);
  assert.deepEqual(secondListener.mock.calls, [[{ type: 'second' }]]);
  cleanup();
  await Promise.resolve();
  assert.deepEqual(first.listeners.get(islandEventName), []);
});

test('background event callbacks reply once across bundles, preserve arity, and ignore calls after cleanup', async () => {
  installEventEmitter();
  const producer = await loadRuntime();
  const id = allocateIslandInstanceId();

  // Synchronous reply with value, once semantics, and undefined `this`.
  const syncResults = [];
  const syncThis = [];
  let secondReply;
  const cleanupFirst = registerIslandEventListener(id, (event, callback) => {
    assert.equal(event.type, 'confirm');
    assert.equal(typeof callback, 'function');
    callback({ accepted: true });
    callback({ accepted: false });
  });
  const cleanupSecond = registerIslandEventListener(id, (_event, callback) => {
    secondReply = callback;
  });
  producer.emitIslandEvent(id, { type: 'confirm' }, function(result) {
    syncThis.push(this);
    syncResults.push(result);
  });
  secondReply({ accepted: false });
  assert.deepEqual(syncResults, [{ accepted: true }]);
  assert.deepEqual(syncThis, [undefined]);
  cleanupFirst();
  cleanupSecond();

  // Async reply with 0 arguments preserves arity, and stale unsubscribed listeners
  // neither fire the callback nor consume the once guard for active listeners.
  let staleReply;
  let activeReply;
  const cleanupStale = registerIslandEventListener(id, (_event, callback) => {
    staleReply = callback;
  });
  const cleanupActive = registerIslandEventListener(id, (_event, callback) => {
    activeReply = callback;
  });
  const ack = rstest.fn();
  producer.emitIslandEvent(id, { type: 'ping' }, ack);
  cleanupStale();
  staleReply('stale');
  assert.equal(ack.mock.calls.length, 0);
  activeReply();
  activeReply('late');
  assert.deepEqual(ack.mock.calls, [[]]);
  cleanupActive();

  // Re-entrant reply inside the producer callback is ignored.
  let reentrantReply;
  const reentrantCalls = [];
  const cleanupReentrant = registerIslandEventListener(
    id,
    (_event, callback) => {
      reentrantReply = callback;
      callback('first');
    },
  );
  producer.emitIslandEvent(id, { type: 'reenter' }, value => {
    reentrantCalls.push(value);
    reentrantReply('nested');
  });
  assert.deepEqual(reentrantCalls, ['first']);
  cleanupReentrant();

  // Omitting callback passes a single argument; empty instanceId never invokes callback.
  const argCounts = [];
  const cleanupArity = registerIslandEventListener(id, function() {
    argCounts.push(arguments.length);
  });
  producer.emitIslandEvent(id, { type: 'notify' });
  producer.emitIslandEvent(id, { type: 'notify' }, undefined);
  assert.deepEqual(argCounts, [1, 1]);
  const neverCalled = rstest.fn();
  producer.emitIslandEvent('', { type: 'ignored' }, neverCalled);
  assert.equal(neverCalled.mock.calls.length, 0);
  cleanupArity();
});
