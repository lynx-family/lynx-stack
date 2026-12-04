// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createRoot, root, useEffect, useState } from '@lynx-js/react';
import { __root } from '../../../src/root';
import { retireContainerRoots } from '../../../src/snapshot/lifecycle/containerRoots';
import { removeCommitHookForTesting, replaceCommitHook } from '../../../src/snapshot/lifecycle/patch/commit';
import { clearPage, __page } from '../../../src/snapshot/snapshot/definition';
import { initWorklet } from '../../../src/worklet-runtime/workletRuntime';
import { globalEnvManager } from '../utils/envManager';
import { elementTree, waitSchedule } from '../utils/nativeMethod';
import { inThread, installTransferHost } from '../utils/transferHost';

let packets;
let updates;
let errors;
let nativeHost;
let sequence = 0;
const selector = name => `[id="${sequence}-${name}"]`;

function Counter({ name, empty = false }) {
  const [count, setCount] = useState(0);
  if (__BACKGROUND__) updates[name] = setCount;
  return empty && count === 0 ? null : <text id={`${name}-${count}`}>{`${name}: ${count}`}</text>;
}

function Page() {
  return (
    <view>
      <Counter name='page' />
      <view id={`${sequence}-A`} />
      <view id={`${sequence}-B`} />
    </view>
  );
}

function make(main, name, props = {}) {
  return inThread(main, () => {
    const instance = createRoot(selector(name));
    instance.render(<Counter name={name} {...props} />);
    return instance;
  });
}

function flush(name) {
  let count = 0;
  for (;;) {
    const index = packets.findIndex(packet => !name || packet.data.selector === selector(name));
    if (index < 0) return;
    if (++count > 100) throw new Error('Root messages did not settle');
    packets.splice(index, 1)[0].deliver();
  }
}

function find(id) {
  return __QuerySelector(__page, id === 'A' || id === 'B' ? selector(id) : `[id="${id}"]`, {});
}

beforeEach(() => {
  globalEnvManager.resetEnv();
  clearPage();
  sequence++;
  packets = [];
  updates = {};
  nativeHost = installTransferHost();
  errors = nativeHost.errors;
  replaceCommitHook();
  for (const channel of [lynx.getJSContext(), lynx.getCoreContext()]) {
    const original = channel.dispatchEvent;
    vi.spyOn(channel, 'dispatchEvent').mockImplementation(event => {
      if (event.type !== 'rLynxContainerRoot') return original(event);
      const main = __MAIN_THREAD__;
      packets.push({ data: JSON.parse(event.data), deliver: () => inThread(main, () => original(event)) });
    });
  }
});

afterEach(() => {
  nativeHost.native.fire('__DestroyLifetime', {});
  inThread(true, () => retireContainerRoots(true));
  inThread(false, () => retireContainerRoots(false));
  removeCommitHookForTesting();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  globalEnvManager.resetEnv();
  clearPage();
  elementTree.clear();
});

it('hydrates an empty B and inserts real B nodes while A and the ordinary page wait', async () => {
  root.render(<Page />);
  make(true, 'A');
  make(true, 'B', { empty: true });
  __OnLifecycleEvent.mockClear();
  renderPage();
  const [pageFrame] = __OnLifecycleEvent.mock.calls;
  const mainPage = __root;
  globalEnvManager.switchToBackground();
  const b = make(false, 'B', { empty: true });
  const a = make(false, 'A');
  root.render(<Page />);
  const backgroundPage = __root;
  const pageSend = lynx.getNativeApp().callLepusMethod;
  pageSend.mockClear();

  flush('B');
  updates.A(1);
  updates.B(1);
  updates.page(1);
  await waitSchedule();
  expect(find('B').children).toHaveLength(0);
  flush('B');
  expect(find('B').children).toContain(find('B-1'));
  expect(find('A-0')).toBeDefined();
  expect(find('A-1')).toBeUndefined();
  expect(find('page-0')).toBeDefined();
  expect(pageSend).not.toHaveBeenCalled();
  expect(__root).toBe(backgroundPage);
  inThread(true, () => expect(__root).toBe(mainPage));

  lynx.getApp().OnLifecycleEvent(...pageFrame);
  const [[method, payload, complete]] = pageSend.mock.calls;
  inThread(true, () => globalThis[method](payload));
  complete?.();
  expect(find('page-1')).toBeDefined();
  flush('A');
  expect(find('A-1')).toBeDefined();

  a.unmount();
  flush();
  expect(find('A').children).toHaveLength(0);
  expect(() => a.render(<text />)).toThrow('unmounted');
  b.render(<Counter name='B' />);
  flush();
  expect(find('B-1')).toBeDefined();
  expect(errors).not.toHaveBeenCalled();
});

it('requests a frame published before the background root exists and buffers it until render', () => {
  root.render(<Page />);
  renderPage();
  make(true, 'A');
  flush('A');
  globalEnvManager.switchToBackground();
  const a = createRoot(selector('A'));
  flush();
  expect(find('A-0')).toBeDefined();
  a.render(<Counter name='A' />);
  flush();
  a.render(<Counter name='updated' />);
  flush();
  expect(find('updated-0')).toBeDefined();
  expect(find('A-0')).toBeUndefined();
  expect(errors).not.toHaveBeenCalled();
});

it('ignores delayed messages after unmount and allows a fresh pair in the same container', () => {
  root.render(<Page />);
  renderPage();
  make(true, 'A');
  const oldFrame = packets.find(packet => packet.data.message.kind === 'first-screen');
  const a = make(false, 'A');
  flush();
  inThread(false, () => a.unmount());
  flush();
  make(true, 'A');
  const replacement = make(false, 'A');
  oldFrame.deliver();
  flush();
  inThread(false, () => replacement.render(<Counter name='replacement' />));
  flush();
  expect(find('replacement-0')).toBeDefined();
  expect(find('A').children).toHaveLength(1);
  expect(errors).not.toHaveBeenCalled();
});

it('rejects missing and duplicate containers without changing the default root', () => {
  expect(() => createRoot('')).toThrow('nonempty');
  expect(() => createRoot(null)).toThrow('nonempty');
  const a = createRoot(selector('A'));
  expect(() => createRoot(selector('A'))).toThrow('already owns');
  root.render(<Page />);
  renderPage();
  const missing = createRoot('[id="missing"]');
  expect(() => missing.render(<text />)).toThrow('not found');
  missing.unmount();
  a.render(<Counter name='A' />);
  a.render(<Counter name='main-update-is-background-owned' />);
  expect(find('page-0')).toBeDefined();
  expect(find('A-0')).toBeDefined();
  a.unmount();
  a.unmount();
});

it('unmounts before the page renders and ignores the retired pair when it arrives late', () => {
  const a = make(true, 'A');
  a.unmount();
  flush();
  const background = inThread(false, () => createRoot(selector('A')));
  flush();
  expect(() => background.render(null)).toThrow('unmounted');
  root.render(<Page />);
  renderPage();
  expect(find('A').children).toHaveLength(0);
});

it('reports a missing container without preventing a sibling or the default page from rendering', () => {
  const missing = createRoot('[id="does-not-exist"]');
  missing.render(<text>Missing</text>);
  make(true, 'B');
  root.render(<Page />);
  renderPage();
  expect(errors).toHaveBeenCalledExactlyOnceWith(new Error('createRoot container not found: [id="does-not-exist"]'));
  expect(find('B-0')).toBeDefined();
  expect(find('page-0')).toBeDefined();
  expect(() => missing.render(null)).toThrow('unmounted');
});

it('retires siblings even when background unmount cleanup throws', async () => {
  root.render(<Page />);
  renderPage();
  make(true, 'A');
  make(true, 'B');
  globalEnvManager.switchToBackground();
  function BrokenCleanup() {
    useEffect(() => () => {
      throw new Error('cleanup failed');
    }, []);
    return <text>Cleanup</text>;
  }
  const a = createRoot(selector('A'));
  a.render(<BrokenCleanup />);
  const b = make(false, 'B');
  await waitSchedule();
  flush();
  retireContainerRoots(false);
  expect(errors).toHaveBeenCalledExactlyOnceWith(new Error('cleanup failed'));
  expect(() => a.render(null)).toThrow('unmounted');
  expect(() => b.render(null)).toThrow('unmounted');
});

it('reports transported cleanup failures and still allows its sibling to update', async () => {
  root.render(<Page />);
  renderPage();
  const main = make(true, 'A');
  make(true, 'B');
  globalEnvManager.switchToBackground();
  const a = createRoot(selector('A'));
  function BrokenCleanup() {
    useEffect(() => () => {
      throw new Error('remote cleanup failed');
    }, []);
    return <text>Cleanup</text>;
  }
  a.render(<BrokenCleanup />);
  const b = make(false, 'B');
  await waitSchedule();
  flush();
  inThread(true, () => main.unmount());
  flush();
  expect(errors).toHaveBeenCalledExactlyOnceWith(new Error('remote cleanup failed'));
  b.render(<Counter name='live' />);
  flush();
  expect(find('live-0')).toBeDefined();
});

it.each([
  { failure: new Error('ref cleanup failed'), flushFails: false },
  { failure: undefined, flushFails: false },
  { failure: new Error('ref cleanup failed'), flushFails: true },
  { failure: undefined, flushFails: true },
])('flushes native removals after cleanup throws $failure (flush fails: $flushFails)', ({ failure, flushFails }) => {
  initWorklet();
  const cleanup = vi.fn(() => {
    throw failure;
  });
  registerWorklet('main-thread', 'throwing-container-ref', () => cleanup);
  root.render(<Page />);
  renderPage();
  const a = createRoot(selector('A'));
  a.render(<view main-thread:ref={{ _wkltId: 'throwing-container-ref' }} />);
  make(true, 'B');
  const b = make(false, 'B');
  flush('B');
  const nativeFlush = vi.spyOn(globalThis, '__FlushElementTree').mockImplementationOnce(() => {
    expect(cleanup).toHaveBeenCalledOnce();
    expect(find('A').children).toHaveLength(0);
    expect(find('B-0')).toBeDefined();
    if (flushFails) throw new Error('flush failed');
  });
  nativeFlush.mockClear();
  const caught = [];
  try {
    a.unmount();
  } catch (error) {
    caught.push(error);
  }
  expect(caught).toHaveLength(1);
  expect(caught[0]).toBe(failure);
  expect(nativeFlush).toHaveBeenCalledExactlyOnceWith(__page, {});
  a.unmount();
  expect(cleanup).toHaveBeenCalledOnce();
  expect(nativeFlush).toHaveBeenCalledOnce();
  expect(() => a.render(null)).toThrow('unmounted');
  nativeFlush.mockRestore();
  inThread(false, () => b.render(<Counter name='surviving' />));
  flush();
  expect(find('surviving-0')).toBeDefined();
  expect(find('page-0')).toBeDefined();
  expect(errors).not.toHaveBeenCalled();
});

it.each([new Error('flush failed'), undefined])('propagates a lone native flush failure: %s', failure => {
  root.render(<Page />);
  renderPage();
  const a = make(true, 'A');
  const nativeFlush = vi.spyOn(globalThis, '__FlushElementTree').mockImplementationOnce(() => {
    throw failure;
  });
  nativeFlush.mockClear();
  const caught = [];
  try {
    a.unmount();
  } catch (error) {
    caught.push(error);
  }
  expect(caught).toHaveLength(1);
  expect(caught[0]).toBe(failure);
  expect(nativeFlush).toHaveBeenCalledExactlyOnceWith(__page, {});
  expect(find('A').children).toHaveLength(0);
  a.unmount();
  expect(nativeFlush).toHaveBeenCalledOnce();
});

it('releases channel listeners and pending work on native lifetime destruction', () => {
  const host = nativeHost;
  root.render(<Page />);
  renderPage();
  let main;
  // Native may already have captured the root's destroy listener when another callback unmounts it.
  host.native.addEventListener('__DestroyLifetime', () => main.unmount());
  main = make(true, 'A');
  const background = make(false, 'A');
  flush();
  host.native.fire('__DestroyLifetime', {});
  expect(() => main.render(null)).toThrow('unmounted');
  expect(() => background.render(null)).toThrow('unmounted');
  expect(find('A').children).toHaveLength(0);
  make(true, 'B');
  make(false, 'B');
  flush();
  expect(find('B-0')).toBeDefined();
  host.native.fire('__DestroyLifetime', {});
});

it('accepts an early first screen after another background root registered the channel', () => {
  root.render(<Page />);
  renderPage();
  make(true, 'B');
  make(false, 'B');
  make(true, 'A');
  flush('A');
  const a = make(false, 'A');
  flush();
  inThread(false, () => a.render(<Counter name='early-frame' />));
  flush();
  expect(find('early-frame-0')).toBeDefined();
  expect(find('B-0')).toBeDefined();
});

it('allows background creation before its matching main root, independently of other selectors', () => {
  root.render(<Page />);
  renderPage();
  make(true, 'B');
  make(false, 'A');
  flush('A');
  make(true, 'A');
  make(false, 'B');
  flush();
  expect(find('A-0')).toBeDefined();
  expect(find('B-0')).toBeDefined();
  expect(errors).not.toHaveBeenCalled();
});

it('retires both threads before an ordinary page reload, without applying old commits', () => {
  root.render(<Page />);
  renderPage();
  const main = make(true, 'A');
  globalEnvManager.switchToBackground();
  root.render(<Page />);
  const background = make(false, 'A');
  flush();
  background.render(<Counter name='old-update' />);
  inThread(true, () => updatePage({}, { reloadTemplate: true }));
  lynx.getApp().onAppReload({});
  flush();
  expect(() => main.render(null)).toThrow('unmounted');
  expect(() => background.render(null)).toThrow('unmounted');
  expect(find('old-update-0')).toBeUndefined();
  expect(find('page-0')).toBeDefined();
  expect(errors).not.toHaveBeenCalled();
});
