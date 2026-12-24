// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { afterEach, expect, it, vi } from 'vitest';

import * as bts from '../src/bts.js';
import type {
  HostBTSApp,
  HostGlobalScope,
  HostMessageEvent,
} from '../src/common/host-types.js';
import * as mts from '../src/mts.js';
import {
  createBackgroundThreadScope,
  createMainThreadScope,
  onBackgroundPageDestroy,
} from '../src/scope.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

function render(
  props: Record<string, unknown> = {},
  setup?: (runtime: typeof mts) => void,
) {
  const scope = createMainThreadScope();
  setup?.(scope.runtime);
  scope.render(props);
  return scope;
}

it('uses the standard MTS API without replacing page callbacks or reading a peer channel', async () => {
  const host = globalThis as unknown as HostGlobalScope;
  const getNative = vi.fn();
  const getJSContext = vi.fn();
  vi.stubGlobal('lynx', { getNative, getJSContext });
  mts.getInitData();
  const { renderPage, getPageData, processData } = host;
  getNative.mockClear();
  const update = vi.fn();
  const a = render({ count: 1 }, runtime => {
    runtime.setDataProcessor<{ count: number }, { count: number }>(data => ({
      count: data.count + 1,
    }));
    runtime.setPageDataGetter(() => ({ count: 4 }));
    runtime.onUpdateData(update);
  });
  const b = render({ count: 3 });
  expect(Object.keys(a.runtime).sort()).toEqual(Object.keys(mts).sort());
  expect(getNative).not.toHaveBeenCalled();
  expect(getJSContext).not.toHaveBeenCalled();
  expect(host.renderPage).toBe(renderPage);
  expect(host.processData).toBe(processData);
  expect(host.getPageData).toBe(getPageData);
  renderPage!({ count: 0 });
  await Promise.resolve().then(() =>
    a.update({ count: 4 }, { resetPageData: true })
  );
  expect(update).toHaveBeenCalledExactlyOnceWith({ count: 5 }, {
    resetPageData: true,
  });
  expect(mts.getInitData()).toEqual({ count: 0 });
  expect(a.runtime.getInitData()).toEqual({ count: 2 });
  expect(b.runtime.getInitData()).toEqual({ count: 3 });
  a.destroy();
  a.update({ count: 5 });
  expect(update).toHaveBeenCalledOnce();
  expect(b.runtime.isDestroyed()).toBe(false);
  expect(mts.isDestroyed()).toBe(false);
  b.destroy();
});

it('keeps the initial input detached and respects listener changes during delivery', () => {
  const input = { rows: [{ id: 1 }] };
  const instance = render(input);
  input.rows[0]!.id = 2;
  instance.runtime.getInitData<typeof input>().rows[0]!.id = 3;
  expect(instance.runtime.getInitData()).toEqual({ rows: [{ id: 1 }] });
  const listener = vi.fn();
  const removeFirst = instance.runtime.onUpdateData(() => {
    removeSecond();
    instance.runtime.onUpdateData(listener);
  });
  const removeSecond = instance.runtime.onUpdateData(listener);
  instance.update({});
  expect(listener).not.toHaveBeenCalled();
  removeFirst();
  removeSecond();
  instance.update({});
  expect(listener).toHaveBeenCalledOnce();
  instance.destroy();
});

it('borrows host services and releases only the retiring mount’s listeners', () => {
  const proxy = {
    addEventListener: vi.fn<
      (type: string, handler: (event: HostMessageEvent) => void) => void
    >(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  };
  const mark = vi.fn();
  vi.stubGlobal('lynx', {
    getEngine: () => proxy,
    getJSContext: () => proxy,
    SystemInfo: { platform: 'android' },
    performance: {
      _generatePipelineOptions: () => ({ pipelineID: 'id' }),
      _markTiming: mark,
    },
  });
  const a = render();
  const b = render();
  const { createPipeline, markTiming, getSystemInfo, sendMessage, onMessage } =
    a.runtime;
  expect(getSystemInfo().platform).toBe('android');
  markTiming(createPipeline(), 'draw');
  expect(mark).toHaveBeenCalledWith('id', 'draw');
  sendMessage('ready', {});
  expect(proxy.dispatchEvent).toHaveBeenCalledWith({ type: 'ready', data: {} });
  onMessage('reply', vi.fn());
  const reply = vi.fn();
  b.runtime.onMessage('reply', reply);
  const calls = proxy.addEventListener.mock.calls;
  expect(calls.map(([type]) => type)).toEqual([
    '__UpdateGlobalProps',
    '__UpdateGlobalProps',
    'reply',
    'reply',
  ]);
  calls[0]![1]({ type: '__UpdateGlobalProps', data: [{ color: 'green' }] });
  expect(a.runtime.getGlobalProps()).toEqual({ color: 'green' });
  expect(b.runtime.getGlobalProps()).toEqual({});
  a.destroy();
  expect(proxy.removeEventListener).toHaveBeenCalledTimes(2);
  expect(proxy.removeEventListener).toHaveBeenCalledWith(...calls[0]!);
  expect(proxy.removeEventListener).toHaveBeenCalledWith(...calls[2]!);
  calls[3]![1]({ type: 'reply', data: 42 });
  expect(reply).toHaveBeenCalledWith(42);
  b.destroy();
  expect(proxy.removeEventListener).toHaveBeenCalledTimes(4);
});

it('cancels only its own frame and completes cleanup even when a listener throws', () => {
  const frames: (() => void)[] = [];
  const cancel = vi.fn();
  const flush = vi.fn();
  vi.stubGlobal(
    'requestAnimationFrame',
    (fn: () => void) => frames.push(fn) - 1,
  );
  vi.stubGlobal('cancelAnimationFrame', cancel);
  vi.stubGlobal('__FlushElementTree', flush);
  const a = render();
  const b = render();
  a.runtime.requestNextFlush();
  a.runtime.requestNextFlush();
  b.runtime.requestNextFlush();
  expect(frames).toHaveLength(2);
  const cleanup = vi.fn<(destroyed: boolean) => void>();
  a.runtime.onDestroy(() => {
    throw new Error('cleanup');
  });
  a.runtime.onDestroy(() => cleanup(a.runtime.isDestroyed()));
  expect(() => a.destroy()).toThrow('cleanup');
  a.destroy();
  expect(cleanup).toHaveBeenCalledExactlyOnceWith(true);
  expect(cancel).toHaveBeenCalledExactlyOnceWith(0);
  frames[0]!();
  expect(flush).not.toHaveBeenCalled();
  frames[1]!();
  expect(flush).toHaveBeenCalledExactlyOnceWith();
  expect(() => a.runtime.onUpdateData(vi.fn())).toThrow(/destroyed/);
  expect(() => a.runtime.flushElementTree()).toThrow(/destroyed/);
  b.destroy();
});

it('passes the initial root and processor name and ignores input after destruction', () => {
  const scope = createMainThreadScope();
  const processor = vi.fn((data: Record<string, unknown>, name?: string) => ({
    ...data,
    name,
  }));
  scope.runtime.setDataProcessor(processor);
  const draw = vi.fn();
  scope.runtime.onRenderPage(draw);
  const root = {};
  const options = { initPage: root, processorName: 'a' };
  scope.render({ n: 1 }, options);
  expect(draw).toHaveBeenCalledExactlyOnceWith({ n: 1, name: 'a' }, options);
  scope.updateGlobalProps({ theme: 'dark' });
  scope.destroy();
  scope.render({});
  scope.update({});
  scope.updateGlobalProps({});
  expect(processor).toHaveBeenCalledOnce();
  expect(scope.runtime.getGlobalProps()).toEqual({ theme: 'dark' });
});

it('isolates background handles, inputs and event ownership from the host App', () => {
  const app: HostBTSApp = { publishEvent: vi.fn() };
  vi.stubGlobal('lynx', { getApp: () => app });
  const original = app.publishEvent;
  const initData = { n: 1 };
  const a = createBackgroundThreadScope({ initData });
  initData.n = 2;
  const b = createBackgroundThreadScope({ initData });
  const page = a.runtime.bindPage();
  expect(Object.keys(a.runtime)).toEqual(Object.keys(bts));
  expect(a.runtime.bindPage()).toBe(page);
  expect(page.getInitData()).toEqual({ n: 1 });
  expect(b.runtime.bindPage().getInitData()).toEqual({ n: 2 });
  page.setEventHandler(vi.fn());
  expect(app.publishEvent).toBe(original);
  const update = vi.fn();
  page.onUpdateData(update);
  const options = { resetPageData: true, processorName: 'test' };
  a.update({ n: 3 }, options);
  a.updateGlobalProps({ theme: 'dark' });
  expect(page.getGlobalProps()).toEqual({ theme: 'dark' });
  expect(b.runtime.bindPage().getGlobalProps()).toEqual({});
  a.destroy();
  a.update({});
  expect(update).toHaveBeenCalledExactlyOnceWith({ n: 3 }, options);
  expect(page.isDestroyed()).toBe(true);
  expect(b.runtime.bindPage().isDestroyed()).toBe(false);
  expect(app.callDestroyLifetimeFun).toBeUndefined();
  b.destroy();
});

it.each(['multiApps', 'tt'])(
  'captures %s services without binding the host App',
  source => {
    const peer = {
      dispatchEvent: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    const app: HostBTSApp = {
      lynx: {
        __globalProps: { theme: 'dark' },
        SystemInfo: { platform: 'android' },
        getCoreContext: () => peer,
      },
    };
    vi.stubGlobal('lynx', undefined);
    if (source === 'multiApps') {
      vi.stubGlobal('multiApps', { first: app, second: {} });
      vi.stubGlobal('currentAppId', 'first');
    } else {
      vi.stubGlobal('tt', app);
    }
    const scope = createBackgroundThreadScope();
    vi.stubGlobal('currentAppId', 'second');
    vi.stubGlobal('tt', {});
    const page = scope.runtime.bindPage();
    expect(page.getGlobalProps()).toEqual({ theme: 'dark' });
    expect(page.getSystemInfo()).toBe(app.lynx!.SystemInfo);
    page.sendMessage('hello', 1);
    expect(peer.dispatchEvent).toHaveBeenCalledExactlyOnceWith({
      type: 'hello',
      data: 1,
    });
    scope.destroy();
    expect(Reflect.ownKeys(app)).toEqual(['lynx']);
  },
);

it('prefers App services and preserves an explicit background transport', () => {
  const app = {
    lynx: { __globalProps: { theme: 'dark' }, getCoreContext: vi.fn() },
  };
  vi.stubGlobal('lynx', {
    getApp: () => app,
    __globalProps: { theme: 'light' },
  });
  const context = {
    dispatchEvent: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  const scope = createBackgroundThreadScope({ context });
  const page = scope.runtime.bindPage();
  expect(page.getGlobalProps()).toEqual({ theme: 'dark' });
  page.sendMessage('hello');
  expect(context.dispatchEvent).toHaveBeenCalledOnce();
  expect(app.lynx.getCoreContext).not.toHaveBeenCalled();
  scope.destroy();
});

it('uses ambient services for a standalone background scope without an App', () => {
  vi.stubGlobal('lynx', { __globalProps: { theme: 'dark' } });
  const scope = createBackgroundThreadScope();
  expect(scope.runtime.bindPage().getGlobalProps()).toEqual({ theme: 'dark' });
  scope.destroy();
});

it('observes a bound background page without claiming its slots or binding a new one', () => {
  const app: HostBTSApp = {};
  vi.stubGlobal('lynx', { getApp: () => app });
  const destroy = vi.fn();
  expect(onBackgroundPageDestroy(destroy)).toBeUndefined();
  expect(app.callDestroyLifetimeFun).toBeUndefined();
  bts.bindPage();
  const remove = onBackgroundPageDestroy(destroy);
  remove?.();
  const cleanup = vi.fn();
  onBackgroundPageDestroy(cleanup);
  app.callDestroyLifetimeFun?.();
  expect(destroy).not.toHaveBeenCalled();
  expect(cleanup).toHaveBeenCalledOnce();
});

it('leaves nested updates to the host and restores submission after a throw', () => {
  const flush = vi.fn();
  const requestFrame = vi.fn();
  vi.stubGlobal('__FlushElementTree', flush);
  vi.stubGlobal('requestAnimationFrame', requestFrame);
  const scope = createMainThreadScope();
  expect(() =>
    scope.runHostUpdate(() => {
      scope.runHostUpdate(() => scope.runtime.flushElementTree());
      scope.runtime.requestNextFlush();
      throw new Error('draw');
    })
  ).toThrow('draw');
  expect(flush).not.toHaveBeenCalled();
  expect(requestFrame).not.toHaveBeenCalled();
  scope.runtime.flushElementTree({ timingFlag: 'local' });
  expect(flush).toHaveBeenCalledExactlyOnceWith(undefined, {
    timingFlag: 'local',
    __lynx_timing_flag: 'local',
  });
  scope.runtime.requestNextFlush();
  expect(requestFrame).toHaveBeenCalledOnce();
  scope.destroy();
});

it('keeps other scopes independent and reports destroyed scopes during host work', () => {
  const flush = vi.fn();
  vi.stubGlobal('__FlushElementTree', flush);
  const a = createMainThreadScope();
  const b = createMainThreadScope();
  a.runHostUpdate(() => {
    a.runtime.flushElementTree();
    b.runtime.flushElementTree();
    expect(flush).toHaveBeenCalledOnce();
    a.destroy();
    expect(() => a.runtime.flushElementTree()).toThrow(/destroyed/);
    expect(() => a.runtime.requestNextFlush()).toThrow(/destroyed/);
  });
  b.destroy();
});

it('only requests a fallback for GlobalProps work outside a host update', async () => {
  const host = globalThis as unknown as HostGlobalScope;
  const flush = vi.fn();
  vi.stubGlobal('lynx', {});
  vi.stubGlobal('__FlushElementTree', flush);
  mts.getInitData();
  const scope = createMainThreadScope();
  host.updateGlobalProps!({});
  await Promise.resolve();
  expect(flush).not.toHaveBeenCalled();

  scope.runtime.onGlobalPropsChanged(() => scope.runtime.requestNextFlush());
  scope.runHostUpdate(() => host.updateGlobalProps!({}));
  await Promise.resolve();
  expect(flush).not.toHaveBeenCalled();

  host.updateGlobalProps!({});
  await Promise.resolve();
  expect(flush).toHaveBeenCalledExactlyOnceWith();
  scope.destroy();
});

it('delivers native GlobalProps to live scopes before the page submits its original context', () => {
  const host = globalThis as unknown as HostGlobalScope;
  const flush = vi.fn();
  const requestFrame = vi.fn();
  const add = vi.fn();
  vi.stubGlobal('lynx', {
    getEngine: () => ({ addEventListener: add, removeEventListener: vi.fn() }),
  });
  vi.stubGlobal('__FlushElementTree', flush);
  vi.stubGlobal('requestAnimationFrame', requestFrame);
  const order: string[] = [];
  const off = mts.onGlobalPropsChanged((_, options) => {
    order.push('page');
    mts.flushElementTree(options);
  });
  const scopes = ['a', 'b', 'removed'].map(name => {
    const scope = createMainThreadScope();
    scope.runtime.onGlobalPropsChanged((props, options) => {
      order.push(name);
      expect(options).toBeUndefined();
      expect(scope.runtime.getGlobalProps()).toBe(props);
      scope.runtime.flushElementTree(options);
      scope.runtime.requestNextFlush();
    });
    return scope;
  });
  scopes[2]!.destroy();
  const options = {
    nativeUpdateDataOrder: 7,
    pipelineOptions: { pipelineID: 'page' },
  };
  const subscriptions = add.mock.calls.filter(([type]) =>
    type === '__UpdateGlobalProps'
  );
  expect(subscriptions).toHaveLength(1);
  host.updateGlobalProps!({ theme: 'dark' }, options);
  expect(order).toEqual(['a', 'b', 'page']);
  expect(flush).toHaveBeenCalledExactlyOnceWith(undefined, options);
  expect(requestFrame).not.toHaveBeenCalled();
  for (const scope of scopes) scope.destroy();
  off();
});

it('still runs sibling and page callbacks when a child throws and restores its flush policy', () => {
  const host = globalThis as unknown as HostGlobalScope;
  const flush = vi.fn();
  vi.stubGlobal('lynx', {});
  vi.stubGlobal('__FlushElementTree', flush);
  const off = mts.onGlobalPropsChanged(() => mts.flushElementTree());
  const a = createMainThreadScope();
  const b = createMainThreadScope();
  const draw = vi.fn();
  a.runtime.onGlobalPropsChanged(() => {
    throw new Error('child');
  });
  b.runtime.onGlobalPropsChanged(draw);
  expect(() => host.updateGlobalProps!({})).toThrow('child');
  expect(draw).toHaveBeenCalledOnce();
  expect(flush).toHaveBeenCalledOnce();
  a.runtime.flushElementTree();
  expect(flush).toHaveBeenCalledTimes(2);
  a.destroy();
  b.destroy();
  off();
});
