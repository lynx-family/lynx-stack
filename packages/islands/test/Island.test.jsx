// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { expect, rstest, test } from '@rstest/core';

import { Island } from '@lynx-js/islands/react';
import {
  fireEvent,
  render,
  waitSchedule,
} from '@lynx-js/react/testing-library';

test('native view attributes and events reach the same island container', () => {
  // Keep the resource pending while testing the host view itself.
  globalThis.lynxTestingEnv.backgroundThread.lynx.fetchBundle = () => ({
    then: rstest.fn(),
  });
  const rootRef = { current: null };
  const tap = rstest.fn();
  const { container, rerender } = render(
    <Island
      ref={rootRef}
      main-thread:ref={element => {
        'main thread';
        element?.setStyleProperty('width', '30px');
      }}
      id='card'
      entry={{ url: 'https://example.com/cards.lynx.bundle', name: 'card' }}
      props={{ title: 'Hello' }}
      className='large'
      style={{ height: '40px' }}
      accessibility-label='Greeting'
      data-testid='slot'
      bindtap={tap}
    />,
  );
  const root = container.firstChild;
  expect(rootRef.current).toBeTruthy();
  expect(root.style.width).toBe('30px');
  expect(root.id).toBe('card');
  expect(root.getAttribute('data-testid')).toBe('slot');
  expect(root.getAttribute('class')).toBe('large');
  expect(root.getAttribute('accessibility-label')).toBe('Greeting');
  expect(root.style.height).toBe('40px');
  fireEvent.tap(root);
  expect(tap).toHaveBeenCalledTimes(1);
  rerender(
    <Island
      id='updated'
      entry={{ url: 'https://example.com/cards.lynx.bundle', name: 'card' }}
      props={{ title: 'Hi' }}
    />,
  );
  expect(container.firstChild).toBe(root);
  expect(root.id).toBe('updated');
  expect(root.getAttribute('accessibility-label')).toBeNull();
});

test('the component loads its resource, updates its renderer and releases it on unmount', async () => {
  const url = 'https://example.com/live.lynx.bundle';
  const lifecycle = [];
  const renderer = {
    render: rstest.fn(),
    update: rstest.fn(),
    dispose: rstest.fn(),
    onBackgroundReady: () => lifecycle.push('ready'),
  };
  const main = globalThis.lynxTestingEnv.mainThread;
  const background = globalThis.lynxTestingEnv.backgroundThread.lynx;
  background.fetchBundle = rstest.fn(() => ({
    then(resolve) {
      resolve({ url, code: 0 });
    },
  }));
  background.loadScript = rstest.fn(() => lifecycle.push('initialized'));
  main.lynx.loadScript = rstest.fn(() => ({ create: () => renderer }));
  main.globalThis.__LoadStyleSheet = () => null;

  const { rerender, unmount } = render(
    <Island id='live' entry={{ url, name: 'live' }} props={{ count: 1 }} />,
  );
  await waitSchedule();
  expect(background.fetchBundle).toHaveBeenCalledTimes(1);
  expect(background.loadScript).toHaveBeenCalledWith('live', {
    bundleName: url,
  });
  expect(main.lynx.loadScript).toHaveBeenCalledWith('live__main-thread', {
    bundleName: url,
  });
  expect(renderer.render).toHaveBeenCalledWith('#live', { count: 1 });
  expect(lifecycle).toEqual(['initialized', 'ready']);

  rerender(
    <Island id='live' entry={{ url, name: 'live' }} props={{ count: 2 }} />,
  );
  await waitSchedule();
  expect(renderer.update).toHaveBeenCalledWith({ count: 2 });
  expect(renderer.render).toHaveBeenCalledTimes(1);
  expect(renderer.dispose).not.toHaveBeenCalled();
  unmount();
  await waitSchedule();
  expect(renderer.dispose).toHaveBeenCalledTimes(1);
});

test('a pending fetch reports failure to the latest error handler', async () => {
  const background = globalThis.lynxTestingEnv.backgroundThread.lynx;
  let finish;
  background.fetchBundle = rstest.fn(() => ({
    then(resolve) {
      finish = resolve;
    },
  }));
  const first = rstest.fn();
  const next = rstest.fn();
  const island = onError => (
    <Island
      entry={{ url: 'pending-error', name: 'card' }}
      props={{}}
      onError={onError}
    />
  );
  const { rerender } = render(island(first));
  rerender(island(next));
  await waitSchedule();
  expect(background.fetchBundle).toHaveBeenCalledTimes(1);
  finish({ code: 1, error_msg: 'offline' });
  await waitSchedule();
  expect(first).not.toHaveBeenCalled();
  expect(next).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('offline'),
  );
});

test('switching the bundle URL or logical name replaces only the renderer and ignores a superseded fetch', async () => {
  const main = globalThis.lynxTestingEnv.mainThread;
  const background = globalThis.lynxTestingEnv.backgroundThread.lynx;
  const pending = new Map();
  const lifecycle = [];
  background.fetchBundle = entry => ({
    then(resolve) {
      pending.set(entry, () => resolve({ code: 0, url: entry }));
    },
  });
  background.loadScript = (name, { bundleName }) => {
    lifecycle.push(['initialize', bundleName, name]);
  };
  main.globalThis.__LoadStyleSheet = () => null;
  main.lynx.loadScript = (section, { bundleName }) => ({
    create() {
      const name = section.replace('__main-thread', '');
      return {
        render: () => lifecycle.push(['render', bundleName, name]),
        update: () => lifecycle.push(['update', bundleName, name]),
        onBackgroundReady: () => lifecycle.push(['ready', bundleName, name]),
        dispose: () => lifecycle.push(['dispose', bundleName, name]),
      };
    },
  });
  const island = (entry, name) => (
    <Island entry={{ url: entry, name }} props={{}} />
  );
  const { container, rerender, unmount } = render(island('first', 'one'));
  const root = container.firstChild;
  pending.get('first')();
  await waitSchedule();
  expect(lifecycle.splice(0)).toEqual([
    ['initialize', 'first', 'one'],
    ['render', 'first', 'one'],
    ['ready', 'first', 'one'],
  ]);

  rerender(island('pending', 'one'));
  await waitSchedule();
  expect(lifecycle.splice(0)).toEqual([['dispose', 'first', 'one']]);
  rerender(island('last', 'one'));
  await waitSchedule();
  pending.get('pending')();
  pending.get('last')();
  await waitSchedule();
  expect(
    lifecycle.filter(event => event[0] === 'render' || event[0] === 'ready'),
  ).toEqual([
    ['render', 'last', 'one'],
    ['ready', 'last', 'one'],
  ]);

  lifecycle.length = 0;
  rerender(island('last', 'two'));
  await waitSchedule();
  expect(container.firstChild).toBe(root);
  expect(lifecycle.filter(event => event[0] !== 'initialize')).toEqual([
    ['dispose', 'last', 'one'],
    ['render', 'last', 'two'],
    ['ready', 'last', 'two'],
  ]);
  expect(
    lifecycle.filter(([event]) => event === 'initialize' || event === 'ready'),
  ).toEqual([
    ['initialize', 'last', 'two'],
    ['ready', 'last', 'two'],
  ]);
  unmount();
  await waitSchedule();
  expect(lifecycle.pop()).toEqual(['dispose', 'last', 'two']);
});

function setupFirstScreen(entry, then) {
  const main = globalThis.lynxTestingEnv.mainThread;
  const background = globalThis.lynxTestingEnv.backgroundThread.lynx;
  const tree = main.elementTree;
  let finish;
  background.fetchBundle = rstest.fn(() => ({
    then(resolve) {
      finish = resolve;
    },
  }));
  background.loadScript = rstest.fn();
  main.lynx.fetchBundle = rstest.fn(() => ({ then }));
  main.globalThis.__LoadStyleSheet = rstest.fn(() => 'sheet');
  main.globalThis.__AdoptStyleSheet = rstest.fn();
  let text;
  const renderer = {
    render: rstest.fn((selector, { title }) => {
      const root = tree.__QuerySelector(tree.root, selector, {});
      text = tree.__CreateElement('text', 0);
      tree.__SetAttribute(text, 'text', title);
      tree.__AppendElement(root, text);
    }),
    update: rstest.fn(({ title }) => tree.__SetAttribute(text, 'text', title)),
    onBackgroundReady: rstest.fn(),
    dispose: rstest.fn(),
  };
  const create = rstest.fn(() => renderer);
  main.lynx.loadScript = rstest.fn(() => ({ create }));
  const island = title => (
    <Island
      entry={{ url: entry, name: 'card' }}
      props={{ title }}
    />
  );
  return {
    main,
    background,
    renderer,
    create,
    island,
    finish: info => finish(info),
  };
}

test('native content and CSS appear on the first frame and the same instance survives hydration', async () => {
  const entry = 'https://example.com/first-frame';
  const resolved = entry + '.bundle';
  const ready = resolve => resolve({ code: 0, url: resolved });
  const { island, main, background, create, renderer, finish } =
    setupFirstScreen(entry, ready);
  const { container } = render(island('First'), {
    enableMainThread: true,
    enableBackgroundThread: false,
  });
  const text = container.querySelector('text');
  expect(text?.textContent).toBe('First');
  expect(main.lynx.fetchBundle).toHaveBeenCalledWith(entry, {});
  expect(main.globalThis.__LoadStyleSheet).toHaveBeenCalledWith(
    'card:CSS',
    resolved,
  );
  expect(main.globalThis.__AdoptStyleSheet).toHaveBeenCalledWith('sheet');
  expect(background.fetchBundle).not.toHaveBeenCalled();
  expect(renderer.onBackgroundReady).not.toHaveBeenCalled();

  const { rerender, unmount } = render(island('First'), { isRerender: true });
  await waitSchedule();
  expect(container.querySelector('text')).toBe(text);
  expect(renderer.update).not.toHaveBeenCalled();
  rerender(island('Latest'));
  await waitSchedule();
  expect(text.textContent).toBe('Latest');
  finish({ code: 0, url: resolved });
  await waitSchedule();
  expect(background.loadScript).toHaveBeenCalledWith('card', {
    bundleName: resolved,
  });
  expect(renderer.onBackgroundReady).toHaveBeenCalledExactlyOnceWith({
    title: 'Latest',
  });
  expect(create).toHaveBeenCalledTimes(1);
  expect(renderer.render).toHaveBeenCalledTimes(1);
  expect(main.lynx.fetchBundle).toHaveBeenCalledTimes(1);
  expect(container.querySelector('text')).toBe(text);
  expect(renderer.dispose).not.toHaveBeenCalled();
  unmount();
  await waitSchedule();
  expect(renderer.dispose).toHaveBeenCalledTimes(1);
});

test('an inline entry renders from the host card before background initialization', async () => {
  const { main, background, create, renderer } = setupFirstScreen();
  const island = (
    <Island
      entry={{ name: 'card' }}
      props={{ title: 'Inline' }}
    />
  );
  const { container } = render(island, {
    enableMainThread: true,
    enableBackgroundThread: false,
  });
  const text = container.querySelector('text');
  expect(text?.textContent).toBe('Inline');
  expect(main.lynx.loadScript).toHaveBeenCalledWith('card__main-thread', {
    bundleName: '__Card__',
  });
  expect(main.globalThis.__LoadStyleSheet).toHaveBeenCalledWith(
    'card:CSS',
    '__Card__',
  );
  expect(renderer.onBackgroundReady).not.toHaveBeenCalled();

  render(island, { isRerender: true });
  await waitSchedule();
  expect(background.loadScript).toHaveBeenCalledWith('card', {
    bundleName: '__Card__',
  });
  expect(renderer.onBackgroundReady).toHaveBeenCalledExactlyOnceWith({
    title: 'Inline',
  });
  expect(container.querySelector('text')).toBe(text);
  expect(create).toHaveBeenCalledTimes(1);
  expect(main.lynx.fetchBundle).not.toHaveBeenCalled();
  expect(background.fetchBundle).not.toHaveBeenCalled();
});

test.each([
  [
    'pending',
    resolve => queueMicrotask(() => resolve({ code: 0, url: 'late' })),
  ],
  ['failed', resolve => resolve({ code: 1 })],
  ['unavailable', undefined],
])(
  '%s resource mounts asynchronously with the latest props',
  async (kind, then) => {
    const entry = 'https://example.com/' + kind;
    const { island, main, renderer, finish } = setupFirstScreen(entry, then);
    const { container, rerender } = render(island('First'), {
      enableMainThread: true,
    });
    expect(container.querySelector('text')).toBeNull();
    expect(main.lynx.fetchBundle).toHaveBeenCalledTimes(1);
    rerender(island('Latest'));
    await waitSchedule();
    expect(renderer.render).not.toHaveBeenCalled();
    finish({ code: 0, url: entry });
    await waitSchedule();
    expect(container.querySelector('text')?.textContent).toBe('Latest');
    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(renderer.onBackgroundReady).toHaveBeenCalledExactlyOnceWith({
      title: 'Latest',
    });
  },
);

test('unmounting a first-frame island cancels its pending background handoff', async () => {
  const entry = 'https://example.com/unmounted';
  const { island, renderer, finish } = setupFirstScreen(
    entry,
    resolve => resolve({ code: 0, url: entry }),
  );
  const { container, unmount } = render(island('Visible'), {
    enableMainThread: true,
  });
  expect(container.querySelector('text')?.textContent).toBe('Visible');
  unmount();
  finish({ code: 0, url: entry });
  await waitSchedule();
  expect(renderer.onBackgroundReady).not.toHaveBeenCalled();
  expect(renderer.dispose).toHaveBeenCalledTimes(1);
});

test('changing only a host attribute leaves the mounted renderer alone', async () => {
  const entry = 'https://example.com/container-attributes';
  const { renderer, finish } = setupFirstScreen(
    entry,
    resolve => resolve({ code: 0, url: entry }),
  );
  const props = { title: 'Visible' };
  const island = label => (
    <Island
      entry={{ url: entry, name: 'card' }}
      props={props}
      accessibility-label={label}
    />
  );
  const { container, rerender } = render(island('First'), {
    enableMainThread: true,
  });
  finish({ code: 0, url: entry });
  await waitSchedule();
  const text = container.querySelector('text');
  expect(text?.textContent).toBe('Visible');
  rerender(island('Second'));
  await waitSchedule();
  expect(container.firstChild.getAttribute('accessibility-label')).toBe(
    'Second',
  );
  expect(container.querySelector('text')).toBe(text);
  expect(renderer.render).toHaveBeenCalledTimes(1);
  expect(renderer.update).not.toHaveBeenCalled();
  expect(renderer.onBackgroundReady).toHaveBeenCalledTimes(1);
});
