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
      entry='https://example.com/cards.lynx.bundle'
      name='card'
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
      entry='https://example.com/cards.lynx.bundle'
      name='card'
      props={{ title: 'Hi' }}
    />,
  );
  expect(container.firstChild).toBe(root);
  expect(root.id).toBe('updated');
  expect(root.getAttribute('accessibility-label')).toBeNull();
});

test('the component loads its resource, updates its renderer and releases it on unmount', async () => {
  const url = 'https://example.com/live.lynx.bundle';
  const renderer = {
    render: rstest.fn(),
    update: rstest.fn(),
    dispose: rstest.fn(),
  };
  const main = globalThis.lynxTestingEnv.mainThread;
  const background = globalThis.lynxTestingEnv.backgroundThread.lynx;
  background.fetchBundle = rstest.fn(() => ({
    then(resolve) {
      resolve({ url, code: 0 });
    },
  }));
  background.loadScript = rstest.fn();
  main.lynx.loadScript = rstest.fn(() => ({ create: () => renderer }));
  main.globalThis.__LoadStyleSheet = () => null;

  const { rerender, unmount } = render(
    <Island id='live' entry={url} name='live' props={{ count: 1 }} />,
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

  rerender(<Island id='live' entry={url} name='live' props={{ count: 2 }} />);
  await waitSchedule();
  expect(renderer.update).toHaveBeenCalledWith({ count: 2 });
  expect(renderer.render).toHaveBeenCalledTimes(1);
  expect(renderer.dispose).not.toHaveBeenCalled();
  unmount();
  await waitSchedule();
  expect(renderer.dispose).toHaveBeenCalledTimes(1);
});
