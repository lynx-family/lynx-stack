// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import '@testing-library/jest-dom';
import { createPortal, createRef, useState } from '@lynx-js/react';
import { afterEach, expect, test, vi } from 'vitest';

import { act, render } from '..';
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
