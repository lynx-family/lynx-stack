// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import '@testing-library/jest-dom';
import {
  createPortal,
  createRef,
  runOnBackground,
  runOnMainThread,
  useEffect,
  useMainThreadRef,
  useState,
} from '@lynx-js/react';
import { afterEach, expect, test, vi } from 'vitest';

import { act, fireEvent, render } from '..';
import { renderSnapshotRoot } from './helpers/snapshot-root.js';

const roots = [];
afterEach(() => {
  roots.splice(0).forEach(root => root.unmount());
  vi.restoreAllMocks();
});

test('unmounting a hydrated root removes Portal content from an external host', () => {
  const page = render(
    <view>
      <view data-testid='root' />
      <view data-testid='portal-host' />
    </view>,
  );
  const target = lynx.createSelectorQuery().select('[data-testid="portal-host"]');
  function App() {
    return (
      <view>
        <text>ordinary child</text>
        {createPortal(<text>portal child</text>, target)}
      </view>
    );
  }
  const root = renderSnapshotRoot(<App />, page.getByTestId('root'));
  roots.push(root);
  root.hydrate();
  expect(page.getByText('portal child')).toBeInTheDocument();

  root.unmount();
  expect(root.container).toBeEmptyDOMElement();
  expect(page.getByTestId('portal-host')).toBeEmptyDOMElement();
});

test('destroying A drops its queued ref query while B can hydrate and keep updating', () => {
  const ref = createRef();
  function A() {
    return <text ref={ref}>A</text>;
  }
  let setCount;
  function B() {
    const [count, update] = useState(0);
    setCount = update;
    return <text>{`B: ${count}`}</text>;
  }
  const page = render(
    <view>
      <view data-testid='A' />
      <view data-testid='B' />
    </view>,
  );
  const a = renderSnapshotRoot(<A />, page.getByTestId('A'));
  const b = renderSnapshotRoot(<B />, page.getByTestId('B'));
  roots.push(a, b);
  const retiredRef = ref.current;
  const query = vi.spyOn(lynx, 'createSelectorQuery');
  retiredRef.fields({ size: true }).exec();

  a.unmount();
  b.hydrate();
  retiredRef.fields({ size: true }).exec();
  act(() => setCount(1));
  expect(query).not.toHaveBeenCalled();
  expect(a.container).toBeEmptyDOMElement();
  expect(ref.current).toBeNull();
  expect(b.getByText('B: 1')).toBeInTheDocument();
});

test('B hydrates and inserts new content while A is still waiting for its first screen', () => {
  const updates = {};
  function Counter({ name, initiallyEmpty = false }) {
    const [count, setCount] = useState(0);
    if (__BACKGROUND__) updates[name] = setCount;
    if (initiallyEmpty && count === 0) return null;
    return <text>{`${name}: ${count}`}</text>;
  }

  const page = render(
    <view>
      <view data-testid='A' />
      <view data-testid='B' />
    </view>,
  );
  const a = renderSnapshotRoot(<Counter name='A' />, page.getByTestId('A'));
  const b = renderSnapshotRoot(<Counter name='B' initiallyEmpty />, page.getByTestId('B'));
  roots.push(a, b);
  expect(a.getByText('A: 0')).toBeInTheDocument();
  expect(b.container).toBeEmptyDOMElement();

  b.hydrate();
  act(() => {
    updates.A(1);
    updates.B(1);
  });
  expect(b.getByText('B: 1')).toBeInTheDocument();
  expect(a.getByText('A: 0')).toBeInTheDocument();
  expect(a.queryByText('A: 1')).not.toBeInTheDocument();

  a.hydrate();
  expect(a.getByText('A: 1')).toBeInTheDocument();
  expect(b.getByText('B: 1')).toBeInTheDocument();
});

test('B completes a main-thread call while A still waits, and destroyed A never runs it', async () => {
  const completed = [];
  function App({ name }) {
    useEffect(() => {
      const getName = runOnMainThread(() => {
        'main thread';
        return name;
      });
      void getName().then(value => completed.push(value));
    }, []);
    return <text>{name}</text>;
  }
  const page = render(
    <view>
      <view data-testid='A' />
      <view data-testid='B' />
    </view>,
  );
  const a = renderSnapshotRoot(<App name='A' />, page.getByTestId('A'));
  const b = renderSnapshotRoot(<App name='B' />, page.getByTestId('B'));
  roots.push(a, b);
  expect(completed).toEqual([]);
  await act(async () => b.hydrate());
  expect(completed).toEqual(['B']);
  a.unmount();
  await act(async () => a.hydrate());
  expect(completed).toEqual(['B']);
});

test('each root keeps its main-thread counter when B hydrates first and A is destroyed', async () => {
  function Counter({ name }) {
    const [count, setCount] = useState(0);
    const taps = useMainThreadRef(0);
    const onTap = () => {
      'main thread';
      taps.current++;
      void runOnBackground(setCount)(taps.current);
    };
    return <text main-thread:bindtap={onTap}>{`${name}: ${count}`}</text>;
  }
  const page = render(
    <view>
      <view data-testid='A' />
      <view data-testid='B' />
    </view>,
  );
  const a = renderSnapshotRoot(<Counter name='A' />, page.getByTestId('A'));
  const b = renderSnapshotRoot(<Counter name='B' />, page.getByTestId('B'));
  roots.push(a, b);
  fireEvent.tap(a.getByText('A: 0'));
  fireEvent.tap(b.getByText('B: 0'));
  await act(async () => b.hydrate());
  expect(b.getByText('B: 1')).toBeInTheDocument();
  expect(a.getByText('A: 0')).toBeInTheDocument();
  a.unmount();
  await act(async () => fireEvent.tap(b.getByText('B: 1')));
  expect(b.getByText('B: 2')).toBeInTheDocument();
  expect(a.container).toBeEmptyDOMElement();
});

test('B inserts a node before its ref operation executes over a delayed event transport', async () => {
  let show;
  function B() {
    const [visible, setVisible] = useState(false);
    if (__BACKGROUND__) show = setVisible;
    return visible
      ? <text ref={ref => ref?.setNativeProps({ 'data-measured': 'B' }).exec()}>New B node</text>
      : null;
  }
  const page = render(
    <view>
      <view data-testid='A' />
      <view data-testid='B' />
    </view>,
  );
  const transport = { ordered: true, deferCommits: true };
  const a = renderSnapshotRoot(<text>A is waiting</text>, page.getByTestId('A'), transport);
  const b = renderSnapshotRoot(<B />, page.getByTestId('B'), transport);
  roots.push(a, b);
  b.hydrate();
  b.flush();
  const query = vi.spyOn(lynx, 'createSelectorQuery');
  act(() => show(true));
  expect(b.container).toBeEmptyDOMElement();
  expect(query).not.toHaveBeenCalled();
  await act(async () => b.flush());
  expect(b.getByText('New B node')).toHaveAttribute('data-measured', 'B');
  expect(query).toHaveBeenCalledTimes(1);
  expect(a.getByText('A is waiting')).toBeInTheDocument();
});

test('unmounting A removes its portal inside B without removing B content or state', () => {
  const page = render(
    <view>
      <view data-testid='A' />
      <view data-testid='B' />
    </view>,
  );
  const target = lynx.createSelectorQuery().select('[data-testid="B"]');
  const portalTap = vi.fn();
  function A() {
    return (
      <view>
        <text>A</text>
        {createPortal(<text bindtap={portalTap}>A portal</text>, target)}
      </view>
    );
  }
  let update;
  function B() {
    const [count, setCount] = useState(0);
    if (__BACKGROUND__) update = setCount;
    return <text>{`B: ${count}`}</text>;
  }
  const a = renderSnapshotRoot(<A />, page.getByTestId('A'));
  const b = renderSnapshotRoot(<B />, page.getByTestId('B'));
  roots.push(a, b);
  b.hydrate();
  a.hydrate();
  expect(b.getByText('A portal')).toBeInTheDocument();
  const portalElement = b.getByText('A portal');
  fireEvent.tap(portalElement);
  expect(portalTap).toHaveBeenCalledTimes(1);
  a.unmount();
  fireEvent.tap(portalElement);
  expect(portalTap).toHaveBeenCalledTimes(1);
  expect(b.queryByText('A portal')).not.toBeInTheDocument();
  act(() => update(1));
  expect(b.getByText('B: 1')).toBeInTheDocument();
});
