// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PageRegistry } from '@lynx-js/react/experimental/page';
import { TransferRegistry } from '@lynx-js/react/experimental/transfer';
import { WorkletRootScope, withWorkletRoot } from '@lynx-js/react/worklet-runtime/bindings';
import { useState } from '../../../src/index';
import { createPageScope } from '../../../src/snapshot/experimental/page/scope';
import { resetBackgroundFunctionRuntime } from '../../../src/core/background-function/run-on-background';
import { resetFunctionCallReturnListener } from '../../../src/core/thread-function-call/return-value';
import { removeCommitHookForTesting } from '../../../src/snapshot/lifecycle/patch/commit';
import { clearPage, __page } from '../../../src/snapshot/snapshot/definition';
import { clearConfigCacheForTesting } from '../../../src/snapshot/worklet/functionality';
import { initWorklet } from '../../../src/worklet-runtime/workletRuntime';
import { globalEnvManager } from '../utils/envManager';
import { waitSchedule } from '../utils/nativeMethod';
import { inThread, installRootHost } from '../utils/rootHost';

let host;
let updates;
beforeEach(() => {
  globalEnvManager.resetEnv();
  clearPage();
  SystemInfo.lynxSdkVersion = '2.16';
  clearConfigCacheForTesting();
  initWorklet();
  host = installRootHost('pageId');
  vi.stubGlobal('__EnterPage', vi.fn(() => true));
  vi.stubGlobal('__LeavePage', vi.fn(() => true));
  vi.stubGlobal('__ReleasePage', vi.fn(() => true));
  updates = new Map();
});
afterEach(() => {
  host.native.fire('__DestroyLifetime', {});
  globalEnvManager.switchToBackground();
  resetBackgroundFunctionRuntime();
  resetFunctionCallReturnListener();
  removeCommitHookForTesting();
  vi.restoreAllMocks();
  host.restore();
  vi.unstubAllGlobals();
  globalEnvManager.resetEnv();
  clearPage();
});

function start() {
  for (const main of [true, false]) {
    inThread(
      main,
      () =>
        PageRegistry.registerComponent('Counter', ({ pageId }) =>
          function Counter({ label = pageId }) {
            const [count, setCount] = useState(0);
            if (__BACKGROUND__) updates.set(pageId, setCount);
            return <view id={label + '-' + count} />;
          }),
    );
  }
}

it.each([false, true])('mounts independent native pages with a default document: %s', async withDocument => {
  start();
  if (withDocument) inThread(true, () => globalThis.renderPage({}));
  const document = __page;
  const initialChildren = document && [...document.children];
  const createPage = vi.spyOn(globalThis, '__CreatePage').mockImplementation((id, cssId, options) => {
    expect(id).toBe('surface:' + options.lynxSurfaceId);
    return __CreateElement('view', cssId);
  });
  const flush = vi.spyOn(globalThis, '__FlushElementTree');
  const viewport = { width: 300, height: 160, widthMode: 1, heightMode: 1 };
  for (const pageId of ['A', 'B']) {
    host.native.fire('__PageCreate', { pageId, componentName: 'Counter', initialProps: {}, viewport });
  }
  host.drain();
  expect(createPage).toHaveBeenCalledTimes(2);
  const [a, b] = createPage.mock.results.map(result => result.value);
  expect(flush).toHaveBeenCalledWith(a, { lynxViewport: viewport });
  expect(flush).toHaveBeenCalledWith(b, { lynxViewport: viewport });
  expect(__page).toBe(document);
  expect(document?.children).toEqual(initialChildren);
  flush.mockClear();
  globalEnvManager.switchToBackground();
  updates.get('A')(1);
  await waitSchedule();
  host.drain();
  expect(flush).toHaveBeenCalledTimes(1);
  expect(flush.mock.calls[0][0]).toBe(a);
  const resized = { ...viewport, width: 480, widthMode: 2, measuredWidth: 350, measuredHeight: 160 };
  host.native.fire('__PageResize', { pageId: 'B', viewport: resized });
  expect(flush).toHaveBeenLastCalledWith(b, { lynxViewport: resized });
  vi.stubGlobal('__ReplaceStyleSheets', vi.fn());
  host.native.fire('__PageReload', { pageId: 'B', props: {} });
  expect(flush).toHaveBeenLastCalledWith(b, {});
  host.drain();
  host.native.fire('__PageDestroy', { pageId: 'A' });
  host.drain();
  expect(a.children).toHaveLength(0);
  expect(b.children).toHaveLength(1);
  expect(__page).toBe(document);
  expect(document?.children).toEqual(initialChildren);
  expect(flush.mock.calls.every(([target]) => target === a || target === b)).toBe(true);
});

it('shares decoded CSS but adopts a separate ordered list per native page lifetime', async () => {
  const { lazyStyleHooks } = await import('../../../src/core/lynx/lazyStyles');
  const load = vi.fn(key => ({ key }));
  const replace = vi.fn(() => true);
  const adopt = vi.fn();
  const viewport = { width: 320, height: 160, widthMode: 1, heightMode: 1 };
  for (const main of [true, false]) {
    inThread(main, () => {
      for (const id of ['A', 'B']) {
        PageRegistry.registerComponent(id, () =>
          function Card() {
            if (__MAIN_THREAD__) lazyStyleHooks.sync('first', { key: id });
            else expect(lazyStyleHooks.request().id).toBe(id);
            return <view />;
          }, { styleSheets: ['common', id] });
      }
    });
  }
  inThread(true, () => globalThis.renderPage({}));
  vi.stubGlobal('__LoadStyleSheet', load);
  vi.stubGlobal('__ReplaceStyleSheets', replace);
  vi.stubGlobal('__AdoptStyleSheet', adopt);
  const createPage = vi.spyOn(globalThis, '__CreatePage').mockImplementation(() => __CreateElement('view', 0));
  for (const id of ['A', 'B']) {
    host.native.fire('__PageCreate', { pageId: id, componentName: id, initialProps: {}, viewport });
  }
  host.drain();
  const [a, b] = createPage.mock.results.map(result => result.value);
  expect(load.mock.calls).toEqual(['common', 'A', 'B'].map(key => [key, '__Card__']));
  expect(replace).toHaveBeenCalledWith(a, [{ key: 'common' }, { key: 'A' }, { key: 'A' }]);
  expect(replace).toHaveBeenCalledWith(b, [{ key: 'common' }, { key: 'B' }, { key: 'B' }]);
  expect(replace.mock.calls[0][1][0]).toBe(replace.mock.calls[1][1][0]);
  const lazy = { key: 'lazy' };
  lazyStyleHooks.adopt({ id: 'A', version: 0 }, 'lazy', lazy);
  lazyStyleHooks.adopt({ id: 'A', version: 0 }, 'lazy', lazy);
  host.native.fire('__PageReload', { pageId: 'A', props: {} });
  host.drain();
  lazyStyleHooks.adopt({ id: 'A', version: 0 }, 'stale', lazy);
  host.native.fire('__PageDestroy', { pageId: 'A' });
  host.drain();
  lazyStyleHooks.adopt({ id: 'A', version: 1 }, 'retired', lazy);
  lazyStyleHooks.adopt({ id: 'B', version: 0 }, 'lazy', lazy);
  expect(adopt.mock.calls).toEqual([[a, lazy], [b, lazy]]);
  expect(host.errors).not.toHaveBeenCalled();
});

const viewport = { width: 320, height: 160, widthMode: 1, heightMode: 1 };
function create(pageId) {
  host.native.fire('__PageCreate', { pageId, componentName: 'Counter', initialProps: {}, viewport });
}

it('discards stale patches, props and first screens after reload or destruction', async () => {
  start();
  const createPage = vi.spyOn(globalThis, '__CreatePage').mockImplementation(() => __CreateElement('view', 0));
  vi.stubGlobal('__ReplaceStyleSheets', vi.fn());
  create('a');
  const frame = host.take('__PageFrame', 'a');
  frame.deliver();
  host.drain();
  globalEnvManager.switchToBackground();
  updates.get('a')(1);
  await waitSchedule();
  const oldPatch = host.take('__PagePatch', 'a');
  host.native.fire('__PageUpdate', { pageId: 'a', props: { label: 'stale' } });
  const oldUpdate = host.take('__PageUpdate', 'a');
  host.native.fire('__PageReload', { pageId: 'a', props: { label: 'fresh' } });
  host.drain();
  const page = createPage.mock.results[0].value;
  const flush = vi.spyOn(globalThis, '__FlushElementTree');
  frame.deliver();
  oldUpdate.deliver();
  oldPatch.deliver();
  host.drain();
  expect(flush).not.toHaveBeenCalled();
  expect(__QuerySelector(page, '[id="fresh-0"]', {})).toBeTruthy();
  host.native.fire('__PageDestroy', { pageId: 'a' });
  host.drain();
  frame.deliver();
  create('a');
  host.drain();
  expect(page.children).toHaveLength(0);
  expect(createPage).toHaveBeenCalledTimes(1);
  expect(host.errors).not.toHaveBeenCalled();
  expect(host.sent.every(packet => packet.type.startsWith('__Page') && packet.data.pageId === 'a')).toBe(true);
});

it('does not share registrations, ids or lifetimes with a coexisting Transfer host', async () => {
  start();
  for (const main of [true, false]) {
    inThread(main, () =>
      TransferRegistry.registerComponent('Counter', ({ transferId }) =>
        function Legacy() {
          return <view id={'legacy-' + transferId} />;
        }));
  }
  inThread(true, () => globalThis.renderPage({}));
  const createPage = vi.spyOn(globalThis, '__CreatePage').mockImplementation(() => __CreateElement('view', 0));
  host.native.fire('__CreateTransfer', { transferId: 'a', componentName: 'Counter', initialProps: {} });
  create('a');
  host.drain();
  const page = createPage.mock.results[0].value;
  expect(__QuerySelector(__page, '[id="legacy-a"]', {})).toBeTruthy();
  expect(__QuerySelector(page, '[id="a-0"]', {})).toBeTruthy();
  host.native.fire('__DestroyTransfer', { transferId: 'a' });
  host.native.fire('__PageUpdate', { pageId: 'a', props: { label: 'alive' } });
  host.drain();
  await waitSchedule();
  host.drain();
  expect(__page.children).toHaveLength(0);
  expect(__QuerySelector(page, '[id="alive-0"]', {})).toBeTruthy();
  expect(host.errors).not.toHaveBeenCalled();
});

it.each(['__EnterPage', '__LeavePage', '__ReleasePage'])(
  'keeps ordinary roots and Transfer usable without %s',
  missing => {
    vi.stubGlobal(missing, undefined);
    start();
    for (const main of [true, false]) {
      inThread(main, () =>
        TransferRegistry.registerComponent('Legacy', () =>
          function Legacy() {
            return <view id='legacy' />;
          }));
    }
    inThread(true, () => globalThis.renderPage({}));
    const document = __page;
    const createPage = vi.spyOn(globalThis, '__CreatePage');
    withWorkletRoot(new WorkletRootScope(), () => withWorkletRoot(new WorkletRootScope(), () => {}));
    host.native.fire('__CreateTransfer', { transferId: 'a', componentName: 'Legacy', initialProps: {} });
    host.drain();
    expect(host.errors).not.toHaveBeenCalled();
    expect(__QuerySelector(document, '[id="legacy"]', {})).toBeTruthy();
    create('a');
    expect(host.errors).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      message: expect.stringContaining('independent page support'),
    }));
    expect(createPage).not.toHaveBeenCalled();
    expect(__page).toBe(document);
    host.native.fire('__DestroyTransfer', { transferId: 'a' });
    host.drain();
    expect(document.children).toHaveLength(0);
    expect(host.errors).toHaveBeenCalledTimes(1);
  },
);

it('restores the outer page after nested rendering throws', () => {
  const outer = createPageScope('a');
  const inner = createPageScope('b');
  const calls = [];
  __EnterPage.mockImplementation(id => !!calls.push('+' + id));
  __LeavePage.mockImplementation(id => !!calls.push('-' + id));
  withWorkletRoot(outer, () => {
    expect(() =>
      withWorkletRoot(inner, () => {
        throw new Error('inner');
      })
    ).toThrow('inner');
    withWorkletRoot(outer, () => calls.push('outer'));
  });
  expect(calls).toEqual(['+a', '+b', '-b', 'outer', '-a']);
});

it('preserves the render error if the document was retired during unwinding', () => {
  const scope = createPageScope('a');
  __LeavePage.mockReturnValue(false);
  expect(() =>
    withWorkletRoot(scope, () => {
      throw new Error('render failed');
    })
  ).toThrow('render failed');
  expect(__LeavePage).toHaveBeenCalledExactlyOnceWith('a');
  expect(() => withWorkletRoot(scope, () => 1)).toThrow('Unbalanced native page scope');
});

it('keeps one native document across reload and releases it once', () => {
  start();
  vi.spyOn(globalThis, '__CreatePage').mockImplementation(() => __CreateElement('view', 0));
  vi.stubGlobal('__ReplaceStyleSheets', vi.fn(() => true));
  const active = [];
  __EnterPage.mockImplementation(id => !!active.push(id));
  __LeavePage.mockImplementation(id => active.pop() === id);
  const flush = vi.spyOn(globalThis, '__FlushElementTree');
  const pages = [];
  flush.mockImplementation(() => pages.push(active.at(-1)));
  for (const pageId of ['a', 'b']) {
    host.native.fire('__PageCreate', { pageId, componentName: 'Counter', initialProps: {} });
  }
  host.native.fire('__PageReload', { pageId: 'a', props: {} });
  expect(__ReleasePage).not.toHaveBeenCalled();
  host.native.fire('__PageDestroy', { pageId: 'a' });
  host.native.fire('__PageDestroy', { pageId: 'a' });
  expect(__ReleasePage).toHaveBeenCalledExactlyOnceWith('a');
  expect(pages).toEqual(['a', 'b', 'a', 'a']);
  expect(active).toEqual([]);
  expect(host.errors).not.toHaveBeenCalled();
});
