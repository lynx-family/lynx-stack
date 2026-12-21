// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import '@testing-library/jest-dom';
import { useState } from '@lynx-js/react';
import { afterEach, expect, test } from 'vitest';

import { act, render } from '..';
import { renderSnapshotRoot } from './helpers/snapshot-root.js';

const roots = [];
afterEach(() => {
  roots.splice(0).forEach(root => root.unmount());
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
