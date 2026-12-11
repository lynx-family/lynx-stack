// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  runOnBackground,
  runOnMainThread,
  useEffect,
  useMainThreadRef,
} from '@lynx-js/react';
import { act, fireEvent, render } from '@lynx-js/react/testing-library';
import { expect, test, vi } from 'vitest';

import {
  type MotionValue,
  useMotionValueRef,
  useMotionValueRefEvent,
} from '../src/mini/index.js';

function MotionChild({ onValue }: { onValue: (value: number) => void }) {
  const valueRef = useMotionValueRef(0);
  useMotionValueRefEvent(valueRef, 'change', (value) => {
    'main thread';
    runOnBackground(onValue)(value);
  });
  return (
    <view
      data-testid='motion-value'
      main-thread:bindtap={() => {
        'main thread';
        valueRef.current.set(1);
      }}
    />
  );
}

function Page({ mounted, onValue }: {
  mounted: boolean;
  onValue: (value: number) => void;
}) {
  return <view>{mounted ? <MotionChild onValue={onValue} /> : null}</view>;
}

test('subscribes to a late-mounted value after its delayed initialization', async () => {
  const onValue = vi.fn();
  const page = render(<Page mounted={false} onValue={onValue} />);
  const nativeApp = lynxTestingEnv.backgroundThread.lynx.getNativeApp();
  const callLepusMethod = nativeApp.callLepusMethod;
  let applyInitialization: (() => void) | undefined;
  const spy = vi.spyOn(nativeApp, 'callLepusMethod').mockImplementation(
    (...args) => {
      if (
        args[0] === 'rLynxChange'
        && JSON.parse(args[1].data).delayedRunOnMainThreadData?.length
      ) {
        applyInitialization = () => callLepusMethod.apply(nativeApp, args);
        return;
      }
      callLepusMethod.apply(nativeApp, args);
    },
  );

  try {
    await act(() => page.rerender(<Page mounted onValue={onValue} />));
    expect(applyInitialization).toBeTypeOf('function');

    await act(async () => {
      applyInitialization?.();
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    });
    await act(async () => {
      fireEvent.tap(page.getByTestId('motion-value'));
    });

    expect(onValue.mock.calls).toEqual([[1]]);
  } finally {
    spy.mockRestore();
  }
});

test('accepts an empty external ref during subscription and cleanup', async () => {
  function App() {
    const valueRef = useMainThreadRef<MotionValue<number> | null>(null);
    useMotionValueRefEvent(valueRef, 'change', () => {
      'main thread';
    });
    return <view />;
  }

  const page = render(<App />);
  await act(() => {});
  await act(() => page.unmount());
});

test('receives the first change from a following effect when the value is ready', async () => {
  const onValue = vi.fn();

  function App() {
    const valueRef = useMotionValueRef(0);
    useMotionValueRefEvent(valueRef, 'change', (value) => {
      'main thread';
      runOnBackground(onValue)(value);
    });
    useEffect(() => {
      void runOnMainThread(() => {
        'main thread';
        valueRef.current.set(1);
      })();
    }, []);
    return <view />;
  }

  render(<App />);
  await act(() => {});
  expect(onValue.mock.calls).toEqual([[1]]);
});
