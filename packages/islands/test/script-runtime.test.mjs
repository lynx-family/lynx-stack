// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import fs from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

import { afterEach, expect, it, rstest } from '@rstest/core';

import * as islands from '@lynx-js/islands/runtime';
import { bindPage } from '@lynx-js/lynx-runtime/bts';

afterEach(() => {
  rstest.unstubAllGlobals();
});

it('exports thread factories and runs one setup with a fresh runtime per mount', () => {
  expect(Object.keys(islands).sort()).toEqual([
    'createBackgroundIsland',
    'createIsland',
  ]);
  const calls = [];
  const runtimes = [];
  const create = islands.createIsland(runtime => {
    runtimes.push(runtime);
    runtime.onRenderPage((props, options) =>
      calls.push([props, options.initPage])
    );
    runtime.onDestroy(() => calls.push('disposed'));
    runtime.onUpdateData((props, options) => calls.push([props, options]));
  });
  const left = create();
  const right = create();
  expect(runtimes).toHaveLength(0);
  left.render({ container: 'a' }, { count: 1 });
  right.render({ container: 'b' }, { count: 2 });
  expect(runtimes).toHaveLength(2);
  expect(runtimes[0]).not.toBe(runtimes[1]);
  left.dispose();
  left.dispose();
  left.update({ count: 3 });
  right.update({ count: 4 });
  right.dispose();
  expect(calls).toEqual([
    [{ count: 1 }, 'a'],
    [{ count: 2 }, 'b'],
    'disposed',
    [{ count: 4 }, { resetPageData: true }],
    'disposed',
  ]);
});

it('can dispose a partially mounted renderer after a script throws', () => {
  const cleanup = rstest.fn();
  const create = islands.createIsland(runtime => {
    runtime.onDestroy(cleanup);
    throw new Error('setup failed');
  });
  const renderer = create();
  expect(() => renderer.render({ container: {} }, {})).toThrow('setup failed');
  renderer.dispose();
  expect(cleanup).toHaveBeenCalledOnce();
});

it('buffers only live mounts, routes both directions, and detaches on page teardown', () => {
  const listeners = new Map();
  const peer = {
    addEventListener(type, listener) {
      const handlers = listeners.get(type) ?? new Set();
      handlers.add(listener);
      listeners.set(type, handlers);
    },
    removeEventListener(type, listener) {
      const handlers = listeners.get(type);
      handlers?.delete(listener);
      if (handlers?.size === 0) listeners.delete(type);
    },
    dispatchEvent(event) {
      expect(event.data).toBeDefined();
      listeners.get(event.type)?.forEach(listener => listener(event));
    },
  };
  const app = { publishEvent: rstest.fn() };
  rstest.stubGlobal('lynx', {
    getApp: () => app,
    getCoreContext: () => peer,
    getJSContext: () => peer,
    getEngine: () => peer,
  });
  bindPage();
  const original = app.publishEvent;
  const started = rstest.fn();
  const stopped = rstest.fn();
  const props = rstest.fn();
  const update = rstest.fn();
  rstest.stubGlobal('__GetElementUniqueID', (root) => root.id);
  const connect = () =>
    islands.createBackgroundIsland(runtime => {
      const page = runtime.bindPage();
      expect(runtime.bindPage()).toBe(page);
      started(page.getInitData());
      page.setEventHandler(rstest.fn());
      page.onGlobalPropsChanged(props);
      page.onUpdateData(update);
      page.onMessage(
        'ask',
        () => page.sendMessage('reply', page.getInitData()),
      );
      page.onDestroy(stopped);
    }, 'card');
  const reply = rstest.fn();
  const create = islands.createIsland(runtime => {
    runtime.onMessage('reply', reply);
    runtime.onRenderPage(() => runtime.sendMessage('ask'));
  }, 'card');
  const context = { container: { id: 1 } };
  const retired = create();
  retired.render(context, { name: 'retired' });
  retired.dispose();
  retired.onBackgroundReady?.({});
  expect(listeners.size).toBe(0);
  const mounted = create();
  const data = { name: 'live' };
  mounted.render(context, data);
  const next = { rows: [{ id: 1 }] };
  mounted.update(next);
  next.rows[0].id = 2;
  data.name = 'mutated';
  const disconnect = connect();
  expect(started).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  mounted.onBackgroundReady?.(data);
  mounted.onBackgroundReady?.(data);
  expect(started).toHaveBeenCalledExactlyOnceWith({ name: 'live' });
  expect(reply).toHaveBeenCalledExactlyOnceWith({ name: 'live' });
  expect(update).toHaveBeenCalledExactlyOnceWith(
    { rows: [{ id: 1 }] },
    { resetPageData: true, processorName: undefined },
  );
  peer.dispatchEvent({
    type: '__UpdateGlobalProps',
    data: [{ theme: 'dark' }],
  });
  expect(props).toHaveBeenCalledExactlyOnceWith({ theme: 'dark' });
  expect(app.publishEvent).toBe(original);

  // A JS producer can mount twice in the same host container.
  const other = create();
  other.render(context, { name: 'second' });
  other.onBackgroundReady?.({ name: 'second' });
  expect(started).toHaveBeenCalledTimes(2);
  expect(reply).toHaveBeenCalledTimes(2);
  expect(reply).toHaveBeenLastCalledWith({ name: 'second' });
  other.dispose();
  expect(stopped).toHaveBeenCalledOnce();
  app.callDestroyLifetimeFun();
  expect(stopped).toHaveBeenCalledTimes(2);
  disconnect();
  mounted.dispose();
  expect(stopped).toHaveBeenCalledTimes(2);
  expect(listeners.size).toBe(0);
});

it.each(['mts', 'bts'])(
  'exposes only the %s Island factory on the script receiver',
  thread => {
    const file = createRequire(import.meta.url).resolve(
      `../lib/iife/${thread}.js`,
    );
    const code = fs.readFileSync(file, 'utf8');
    expect(code).not.toMatch(
      /<\/script|\b(?:import|export|require|window|document)\b|\?\.|\?\?/i,
    );
    expect(code).not.toContain(
      thread === 'mts' ? 'updateCardData' : '__FlushElementTree',
    );
    const runtime = {};
    const host = { LynxRuntime: runtime };
    const target = {};
    vm.runInNewContext(`(function() { ${code} }).call(target)`, {
      ...host,
      target,
    });
    expect(Object.keys(target)).toEqual(['LynxIslandRuntime']);
    expect(target['LynxIslandRuntime']).toBeTypeOf('function');
    vm.runInNewContext(code, host);
    expect(host['LynxRuntime']).toBe(runtime);
    expect(host['LynxIslandRuntime']).toBeTypeOf('function');
  },
);
