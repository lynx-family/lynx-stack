// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import '@testing-library/jest-dom';
import { createRoot, useState } from '@lynx-js/react';
import { afterEach, expect, test, vi } from 'vitest';

import { act, fireEvent, render } from '..';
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
        const index = packets.findIndex(packet => selector === undefined || packet.data.selector === selector);
        if (index < 0) return;
        if (++count > 100) throw new Error('Root messages did not settle');
        packets.splice(index, 1)[0].deliver();
      }
    });
}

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
