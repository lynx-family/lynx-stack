// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import '@testing-library/jest-dom';
import { createRoot, root, useState } from '@lynx-js/react';
import { afterEach, expect, test, vi } from 'vitest';

import { act, fireEvent, render, within } from '..';
import { createTransferHost } from './helpers/transfer-host.js';

const roots = [];
const restoreRootChannels = [];
let nativeHost;
afterEach(() => {
  for (const [main, root] of roots.splice(0)) inThread(main, () => root.unmount());
  restoreRootChannels.splice(0).forEach(restore => restore());
  nativeHost?.dispose();
  vi.restoreAllMocks();
});

function inThread(main, callback) {
  const previous = __MAIN_THREAD__;
  if (main) lynxTestingEnv.switchToMainThread();
  else lynxTestingEnv.switchToBackgroundThread();
  try {
    return callback();
  } finally {
    if (previous) lynxTestingEnv.switchToMainThread();
    else lynxTestingEnv.switchToBackgroundThread();
  }
}

// Only delay actual runtime messages. This helper never creates or hydrates Snapshot nodes.
function holdRootMessages() {
  const packets = [];
  for (const main of [true, false]) {
    const channel = inThread(main, () => main ? lynx.getJSContext() : lynx.getCoreContext());
    const original = channel.dispatchEvent;
    // Rstest reuses an existing spy, which would replace the captured native-host implementation.
    channel.dispatchEvent = event => {
      if (event.type !== 'rLynxContainerRoot') return original(event);
      packets.push({ data: JSON.parse(event.data), deliver: () => inThread(main, () => original(event)) });
    };
    restoreRootChannels.push(() => {
      channel.dispatchEvent = original;
    });
  }
  return selector =>
    act(() => {
      let count = 0;
      for (;;) {
        const index = packets.findIndex(packet => selector === undefined || packet.data.rootId === selector);
        if (index < 0) return;
        if (++count > 100) throw new Error('Root messages did not settle');
        packets.splice(index, 1)[0].deliver();
      }
    });
}

test('page roots paint before background startup and B updates while A waits for hydration', () => {
  nativeHost = createTransferHost(() => {});
  const flush = holdRootMessages();
  const updates = {};
  function Counter({ name }) {
    const [count, setCount] = useState(0);
    if (__BACKGROUND__) updates[name] = setCount;
    return (
      <view>
        <text bindtap={() => setCount(count + 1)}>{`${name}: ${count}`}</text>
        {count > 0 && <text>{`${name} inserted`}</text>}
      </view>
    );
  }

  // The native engine supplies initial data; no default root.render or background render is needed.
  inThread(true, () => {
    const a = createRoot();
    const b = createRoot();
    roots.push([true, a], [true, b]);
    b.render(<Counter name='B' />);
    a.render(<Counter name='A' />);
    act(() => renderPage({}));
  });
  const container = lynxTestingEnv.mainThread.elementTree.root;
  const page = within(container);
  const [slotA, slotB] = container.children;
  expect(within(slotA).getByText('A: 0')).toBeInTheDocument();
  expect(within(slotB).getByText('B: 0')).toBeInTheDocument();
  expect(updates).toEqual({});

  let a;
  inThread(false, () => {
    a = createRoot();
    const b = createRoot();
    roots.push([false, a], [false, b]);
    act(() => b.render(<Counter name='B' />));
  });
  flush(1);
  fireEvent.tap(page.getByText('B: 0'));
  flush(1);
  expect(within(slotB).getByText('B inserted')).toBeInTheDocument();
  expect(within(slotB).getByText('B: 1')).toBeInTheDocument();
  expect(within(slotA).getByText('A: 0')).toBeInTheDocument();
  expect(updates.A).toBeUndefined();

  inThread(false, () => act(() => a.render(<Counter name='A' />)));
  flush(0);
  fireEvent.tap(page.getByText('A: 0'));
  flush(0);
  expect(within(slotA).getByText('A inserted')).toBeInTheDocument();
  inThread(false, () => act(() => a.unmount()));
  flush();
  expect(container.children).toHaveLength(1);
  expect(container.firstElementChild).toBe(slotB);
  fireEvent.tap(page.getByText('B: 1'));
  flush();
  expect(page.getByText('B: 2')).toBeInTheDocument();
});

test.each(['independent', 'default'])(
  'keeps page-root order when the %s root creates C during first-screen render',
  source => {
    nativeHost = createTransferHost(() => {});
    inThread(true, () => {
      const a = createRoot();
      const b = createRoot();
      roots.push([true, a], [true, b]);
      function Spawner() {
        const c = createRoot();
        roots.push([true, c]);
        c.render(<text>C</text>);
        return source === 'independent' ? <text>A</text> : null;
      }
      a.render(source === 'independent' ? <Spawner /> : <text>A</text>);
      b.render(<text>B</text>);
      if (source === 'default') root.render(<Spawner />);
      act(() => renderPage({}));
    });
    const container = lynxTestingEnv.mainThread.elementTree.root;
    expect([...container.children].map(slot => slot.textContent)).toEqual(['A', 'B', 'C']);
  },
);

test('two public createRoot calls render independently, including an initially empty B', () => {
  // Share the native lifecycle stub; do not install Transfer or replace root rendering.
  nativeHost = createTransferHost(() => {});
  const page = render(
    <view>
      <text>Page</text>
      <view id='A' />
      <view id='B' />
    </view>,
  );
  const flush = holdRootMessages();
  const updates = {};
  function Counter({ name, empty = false }) {
    const [count, setCount] = useState(0);
    if (__BACKGROUND__) updates[name] = setCount;
    if (empty && count === 0) return null;
    return <text bindtap={() => setCount(count + 1)}>{`${name}: ${count}`}</text>;
  }
  let a;
  let b;
  // Application entrypoints evaluate on each thread. The API owns all pairing and hydration.
  for (const main of [true, false]) {
    inThread(main, () =>
      act(() => {
        a = createRoot('#A');
        b = createRoot('#B');
        roots.push([main, a], [main, b]);
        a.render(<Counter name='A' />);
        b.render(<Counter name='B' empty />);
      }));
  }
  flush('#B');
  act(() => {
    updates.A(1);
    updates.B(1);
  });
  flush('#B');
  expect(page.container.querySelector('#B')).toHaveTextContent('B: 1');
  expect(page.container.querySelector('#A')).toHaveTextContent('A: 0');
  flush('#A');
  expect(page.getByText('A: 1')).toBeInTheDocument();

  act(() => a.unmount());
  flush();
  expect(page.container.querySelector('#A')).toBeEmptyDOMElement();
  fireEvent.tap(page.getByText('B: 1'));
  flush();
  expect(page.getByText('B: 2')).toBeInTheDocument();
  expect(page.getByText('Page')).toBeInTheDocument();
});

test('unmount flushes native removals after a ref cleanup throws and preserves the first error', () => {
  nativeHost = createTransferHost(() => {});
  const page = render(
    <view>
      <text>Page</text>
      <view id='A' />
      <view id='B' />
    </view>,
  );
  const flush = holdRootMessages();
  function Cleanup() {
    const ref = () => {
      'main thread';
      return () => {
        'main thread';
        throw new Error('compiled root cleanup');
      };
    };
    return (
      <view main-thread:ref={ref}>
        <text>A content</text>
      </view>
    );
  }
  function Counter() {
    const [count, setCount] = useState(0);
    return <text bindtap={() => setCount(count + 1)}>{`B: ${count}`}</text>;
  }
  let mainA;
  for (const main of [true, false]) {
    inThread(main, () =>
      act(() => {
        const a = createRoot('#A');
        const b = createRoot('#B');
        if (main) mainA = a;
        roots.push([main, a], [main, b]);
        a.render(<Cleanup />);
        b.render(<Counter />);
      }));
  }
  // Keep A's first screen pending so this exercises unmount cleanup, not ref replacement during hydration.
  flush('#B');
  expect(page.getByText('A content')).toBeInTheDocument();
  const globals = lynxTestingEnv.mainThread.globalThis;
  const originalFlush = globals.__FlushElementTree;
  const nativeFlush = vi.fn((...args) => {
    originalFlush(...args);
    throw new Error('native flush failed');
  });
  globals.__FlushElementTree = nativeFlush;
  try {
    expect(() => inThread(true, () => act(() => mainA.unmount()))).toThrow('compiled root cleanup');
    expect(nativeFlush).toHaveBeenCalledOnce();
    inThread(true, () => mainA.unmount());
    expect(nativeFlush).toHaveBeenCalledOnce();
  } finally {
    globals.__FlushElementTree = originalFlush;
  }
  flush();
  expect(page.container.querySelector('#A')).toBeEmptyDOMElement();
  fireEvent.tap(page.getByText('B: 0'));
  flush();
  expect(page.getByText('B: 1')).toBeInTheDocument();
  expect(page.getByText('Page')).toBeInTheDocument();
});
