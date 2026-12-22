// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { afterEach, expect, rstest, test } from '@rstest/core';

import { createInstance } from '@lynx-js/islands';
import * as mts from '@lynx-js/lynx-runtime/mts';

afterEach(() => rstest.unstubAllGlobals());

test('runs the same render code on a page and two independent subtrees', async () => {
  const host = globalThis;
  expect(mts).not.toHaveProperty('createInstance');
  const getEngine = rstest.fn();
  const getNative = rstest.fn();
  const page = { id: 7 };
  rstest.stubGlobal('lynx', { getEngine, getNative });
  rstest.stubGlobal('__GetPageElement', () => page);
  rstest.stubGlobal('__GetElementUniqueID', node => node.id);
  const renderPage = rstest.fn();
  rstest.stubGlobal('renderPage', renderPage);
  const nativeFlush = rstest.fn();
  rstest.stubGlobal('__FlushElementTree', nativeFlush);
  const a = createInstance({ root: { id: 41 }, pageId: 7 });
  const b = createInstance({ root: { id: 42 }, pageId: 7 });
  const calls = [];
  function setup(runtime) {
    runtime.onRenderPage(data => {
      const { root, pageId } = runtime.getRenderContext();
      calls.push([root.id, pageId, data.count]);
    });
    runtime.onUpdateData(data => {
      calls.push([runtime.getRenderContext().root.id, data.count]);
    });
  }
  setup(a);
  setup(b);
  a.flushElementTree();
  expect(nativeFlush).toHaveBeenCalledExactlyOnceWith();
  expect(getEngine).not.toHaveBeenCalled();
  expect(getNative).not.toHaveBeenCalled();
  expect(host.renderPage).toBe(renderPage);
  setup(mts);
  host.renderPage({ count: 0 });
  a.renderPage({ count: 1 });
  const later = Promise.resolve().then(() => a.updatePage({ count: 3 }));
  b.renderPage({ count: 2 });
  await later;
  expect(calls).toEqual([[7, 7, 0], [41, 7, 1], [42, 7, 2], [41, 3]]);
  expect(a.getInitData()).toEqual({ count: 1 });
  expect(b.getInitData()).toEqual({ count: 2 });
  expect(mts.getInitData()).toEqual({ count: 0 });
  a.destroy();
  a.updatePage({ count: 4 });
  b.updatePage({ count: 5 });
  expect(calls.slice(4)).toEqual([[42, 5]]);
  expect(mts.isDestroyed()).toBe(false);
});

test('keeps the initial input detached and respects subscription changes during delivery', () => {
  const instance = createInstance({ root: {}, pageId: 7 });
  const input = { rows: [{ id: 1 }] };
  instance.renderPage(input);
  input.rows[0].id = 2;
  instance.getInitData().rows[0].id = 3;
  expect(instance.getInitData()).toEqual({ rows: [{ id: 1 }] });

  const listener = rstest.fn();
  const removeFirst = instance.onUpdateData(() => {
    removeSecond();
    instance.onUpdateData(listener);
  });
  const removeSecond = instance.onUpdateData(listener);
  instance.updatePage({});
  expect(listener).not.toHaveBeenCalled();
  removeFirst();
  removeSecond();
  instance.updatePage({});
  expect(listener).toHaveBeenCalledTimes(1);
  instance.destroy();
});

test('routes reload, global props and flush options to the owning instance', () => {
  const flush = rstest.fn();
  const nativeFlush = rstest.fn();
  rstest.stubGlobal('__FlushElementTree', nativeFlush);
  const a = createInstance({
    root: {},
    pageId: 0,
    flushElementTree: flush,
  });
  const b = createInstance({ root: {}, pageId: 0 });
  const update = rstest.fn();
  b.onUpdateData(update);
  b.updatePage({ count: 1 });
  expect(update).toHaveBeenCalledWith({ count: 1 }, { resetPageData: true });
  update.mockClear();
  a.onUpdateData(update);
  a.onReload((_data, options) => a.flushElementTree(options));
  const options = { reloadTemplate: true, nativeUpdateDataOrder: 4 };
  a.updatePage({ title: 'new' }, options);
  expect(a.getInitData()).toEqual({ title: 'new' });
  expect(update).not.toHaveBeenCalled();
  expect(flush).toHaveBeenCalledExactlyOnceWith(options);
  expect(nativeFlush).not.toHaveBeenCalled();
  b.flushElementTree({ timingFlag: 'tap' });
  expect(nativeFlush).toHaveBeenCalledWith(undefined, {
    timingFlag: 'tap',
    __lynx_timing_flag: 'tap',
  });
  const props = rstest.fn();
  a.onGlobalPropsChanged(props);
  b.updateGlobalProps({ color: 'blue' });
  a.updateGlobalProps({ color: 'red' });
  expect(props).toHaveBeenCalledExactlyOnceWith({ color: 'red' }, undefined);
  expect(a.getGlobalProps()).toEqual({ color: 'red' });
  expect(b.getGlobalProps()).toEqual({ color: 'blue' });
});

test('cancels only its own frame and completes cleanup even if a listener throws', () => {
  const frames = [];
  const cancel = rstest.fn();
  rstest.stubGlobal(
    'requestAnimationFrame',
    fn => frames.push(fn) - 1,
  );
  rstest.stubGlobal('cancelAnimationFrame', cancel);
  const flush = rstest.fn();
  const a = createInstance({
    root: {},
    pageId: 7,
    flushElementTree: flush,
  });
  const b = createInstance({
    root: {},
    pageId: 7,
    flushElementTree: flush,
  });
  a.requestNextFlush();
  a.requestNextFlush();
  b.requestNextFlush();
  expect(frames).toHaveLength(2);
  const cleanup = rstest.fn();
  a.onDestroy(() => {
    throw new Error('cleanup');
  });
  a.onDestroy(() => {
    cleanup(a.isDestroyed());
  });
  expect(() => a.destroy()).toThrow('cleanup');
  a.destroy();
  expect(cleanup).toHaveBeenCalledExactlyOnceWith(true);
  expect(cancel).toHaveBeenCalledExactlyOnceWith(0);
  frames[0]();
  expect(flush).not.toHaveBeenCalled();
  frames[1]();
  expect(flush).toHaveBeenCalledExactlyOnceWith();
  expect(() => a.getRenderContext()).toThrow(/destroyed/);
  expect(() => a.onUpdateData(rstest.fn())).toThrow(/destroyed/);
  expect(() => a.flushElementTree()).toThrow(/destroyed/);
});
