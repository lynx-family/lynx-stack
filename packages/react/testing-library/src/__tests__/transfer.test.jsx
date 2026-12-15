// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import '@testing-library/jest-dom';
import { root, useState } from '@lynx-js/react';
import { TransferRegistry } from '@lynx-js/react/experimental/transfer';
import { afterEach, expect, test, vi } from 'vitest';

import { act, fireEvent, render } from '..';
import { createTransferHost } from './helpers/transfer-host.js';

let host;
afterEach(() => {
  host?.dispose();
  vi.restoreAllMocks();
});

test('registered components hydrate independently and ref operations wait for native insertion', () => {
  const page = render(<text>Ordinary page</text>);
  const setters = {};
  host = createTransferHost(() => {
    TransferRegistry.registerComponent('Counter', ({ transferId }) =>
      function Counter({ empty = false }) {
        const [count, setCount] = useState(0);
        if (__BACKGROUND__) setters[transferId] = setCount;
        if (empty && count === 0) return null;
        return (
          <text
            bindtap={() => setCount(value => value + 1)}
            ref={ref => ref?.setNativeProps({ 'data-owner': transferId }).exec()}
          >
            {`${transferId}: ${count}`}
          </text>
        );
      });
  });
  host.create('A', 'Counter', {});
  host.create('B', 'Counter', { empty: true });
  host.deliver('__CreateTransfer', 'A');
  fireEvent.tap(host.get('A').firstChild);
  host.flush('B');
  act(() => setters.B(1));
  expect(host.get('B')).toBeEmptyDOMElement();
  host.flush('B');
  expect(host.get('B')).toHaveTextContent('B: 1');
  expect(host.get('B').firstChild).toHaveAttribute('data-owner', 'B');
  expect(host.get('A')).toHaveTextContent('A: 0');
  host.flush('A');
  expect(host.get('A')).toHaveTextContent('A: 1');
  expect(page.getByText('Ordinary page')).toBeInTheDocument();
});

test('updating props preserves state while reload and destroy affect only their own instance', () => {
  render(<text>Page</text>);
  host = createTransferHost(() => {
    TransferRegistry.registerComponent('Counter', () =>
      function Counter({ label }) {
        const [count, setCount] = useState(0);
        return <text bindtap={() => setCount(value => value + 1)}>{`${label}: ${count}`}</text>;
      });
  });
  host.create('A', 'Counter', { label: 'A' });
  host.create('B', 'Counter', { label: 'B' });
  host.flush();
  fireEvent.tap(host.get('A').firstChild);
  host.flush();
  host.update('A', { label: 'Updated' });
  host.flush();
  expect(host.get('A')).toHaveTextContent('Updated: 1');
  host.reload('A', { label: 'Reloaded' });
  host.flush();
  expect(host.get('A')).toHaveTextContent('Reloaded: 0');
  expect(host.get('B')).toHaveTextContent('B: 0');
  host.destroy('A');
  host.flush();
  expect(host.get('A')).toBeNull();
  fireEvent.tap(host.get('B').firstChild);
  host.flush();
  expect(host.get('B')).toHaveTextContent('B: 1');
});

test('a failed native host setup does not prevent a sibling or a later instance from working', () => {
  const page = render(<text>Page</text>);
  const errors = vi.spyOn(lynxTestingEnv.mainThread.lynx, 'reportError').mockImplementation(() => {});
  host = createTransferHost(() => {
    TransferRegistry.registerComponent('Counter', () =>
      function Counter({ label }) {
        const [count, setCount] = useState(0);
        return <text bindtap={() => setCount(value => value + 1)}>{`${label}: ${count}`}</text>;
      });
  });
  host.create('B', 'Counter', { label: 'B' });
  host.flush();
  vi.spyOn(lynxTestingEnv.mainThread.globalThis, '__SetAttribute').mockImplementationOnce(() => {
    throw new Error('native host setup failed');
  });
  host.create('failed', 'Counter', { label: 'Failed' });
  host.flush();
  expect(host.get('failed')).toBeNull();
  expect(errors).toHaveBeenCalledExactlyOnceWith(new Error('native host setup failed'));
  host.create('A', 'Counter', { label: 'Recovered' });
  host.flush();
  fireEvent.tap(host.get('A').firstChild);
  fireEvent.tap(host.get('B').firstChild);
  host.flush();
  expect(host.get('A')).toHaveTextContent('Recovered: 1');
  expect(host.get('B')).toHaveTextContent('B: 1');
  expect(page.getByText('Page')).toBeInTheDocument();
});

test('queued instances observe reentrant updates and destruction while A is being created', () => {
  host = createTransferHost(() => {
    TransferRegistry.registerComponent('Counter', () =>
      function Counter({ label }) {
        const [count, setCount] = useState(0);
        return <text bindtap={() => setCount(value => value + 1)}>{`${label}: ${count}`}</text>;
      });
  });
  host.create('A', 'Counter', { label: 'A' });
  host.create('B', 'Counter', { label: 'Old B' });
  host.create('C', 'Counter', { label: 'C' });
  const api = lynxTestingEnv.mainThread.globalThis;
  const setAttribute = api.__SetAttribute;
  vi.spyOn(api, '__SetAttribute').mockImplementation((element, name, value) => {
    setAttribute(element, name, value);
    if (name === 'transfer-id' && value === 'A') {
      host.update('B', { label: 'Updated B' });
      host.destroy('C');
    }
  });
  lynxTestingEnv.switchToMainThread();
  root.render(<text>Page</text>);
  lynxTestingEnv.switchToBackgroundThread();
  root.render(<text>Page</text>);
  host.renderPage();
  host.flush();
  expect(host.get('B')).toHaveTextContent('Updated B: 0');
  expect(host.get('C')).toBeNull();
  fireEvent.tap(host.get('B').firstChild);
  host.flush();
  expect(host.get('B')).toHaveTextContent('Updated B: 1');
  expect(host.get('A')).toHaveTextContent('A: 0');
});

test('a shared main-thread handler stays live on A when hydrated B is destroyed', () => {
  render(<text>Page</text>);
  globalThis.sharedTransferCalls = 0;
  const onTap = () => {
    'main thread';
    globalThis.sharedTransferCalls++;
  };
  host = createTransferHost(() => {
    TransferRegistry.registerComponent('Shared', () =>
      function Shared({ label }) {
        return <text main-thread:bindtap={onTap}>{label}</text>;
      });
  });
  host.create('A', 'Shared', { label: 'A' });
  host.create('B', 'Shared', { label: 'B' });
  host.deliver('__CreateTransfer', 'A');
  host.flush('B');
  host.destroy('B');
  host.flush('B');
  fireEvent.tap(host.get('A').firstChild);
  expect(globalThis.sharedTransferCalls).toBe(1);
  host.flush('A');
  fireEvent.tap(host.get('A').firstChild);
  expect(globalThis.sharedTransferCalls).toBe(2);
  delete globalThis.sharedTransferCalls;
});

test.each(['create', 'reload'])(
  'a failed background %s can recover without breaking its sibling or the page',
  failure => {
    const page = render(<text>Page</text>);
    const errors = vi.spyOn(lynxTestingEnv.backgroundThread.lynx, 'reportError').mockImplementation(() => {});
    host = createTransferHost(() => {
      TransferRegistry.registerComponent('Counter', () =>
        function Counter({ label, fail = false }) {
          const [count, setCount] = useState(0);
          if (__BACKGROUND__ && fail) throw new Error('reload failed');
          return <text bindtap={() => setCount(value => value + 1)}>{`${label}: ${count}`}</text>;
        });
    });
    host.create('A', 'Counter', { label: 'A', fail: failure === 'create' });
    host.create('B', 'Counter', { label: 'B' });
    host.flush();
    if (failure === 'reload') host.reload('A', { label: 'Broken', fail: true });
    host.flush();
    expect(errors).toHaveBeenCalledExactlyOnceWith(new Error('reload failed'));
    host.reload('A', { label: 'Recovered' });
    host.flush();
    fireEvent.tap(host.get('A').firstChild);
    fireEvent.tap(host.get('B').firstChild);
    host.flush();
    expect(host.get('A')).toHaveTextContent('Recovered: 1');
    expect(host.get('B')).toHaveTextContent('B: 1');
    expect(page.getByText('Page')).toBeInTheDocument();
    expect(errors).toHaveBeenCalledTimes(1);
  },
);
