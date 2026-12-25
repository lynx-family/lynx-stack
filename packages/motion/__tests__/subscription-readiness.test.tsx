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
  createMotionValue,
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
  let initializer: { worklet: unknown; params: unknown[] } | undefined;
  let applyInitialization: (() => void) | undefined;
  const spy = vi.spyOn(nativeApp, 'callLepusMethod').mockImplementation(
    (...args) => {
      const tasks = args[0] === 'rLynxChange'
        ? JSON.parse(args[1].data).delayedRunOnMainThreadData
        : undefined;
      if (tasks?.length) {
        initializer = tasks[0];
        applyInitialization = () => callLepusMethod.apply(nativeApp, args);
        return;
      }
      callLepusMethod.apply(nativeApp, args);
    },
  );

  try {
    await act(() => page.rerender(<Page mounted onValue={onValue} />));
    expect(applyInitialization).toBeTypeOf('function');
    // The runtime may keep the worklet after dropping its invocation arguments.
    expect(initializer?.params).toEqual([
      0,
      expect.objectContaining({ _wvid: expect.any(Number) }),
    ]);
    expect(JSON.stringify(initializer?.worklet)).not.toContain('"_wvid"');

    await act(async () => {
      applyInitialization?.();
      await new Promise<void>(resolve => setTimeout(resolve, 40));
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

test('recovers when ref registration is delayed past useEffect', async () => {
  const onValue = vi.fn();
  const page = render(<Page mounted={false} onValue={onValue} />);
  const nativeApp = lynxTestingEnv.backgroundThread.lynx.getNativeApp();
  const callLepusMethod = nativeApp.callLepusMethod;
  const heldCommitCalls: (() => void)[] = [];
  const prevDev = lynxTestingEnv.mainThread.globalThis.__DEV__;
  // Production runtimes return undefined from getFromWorkletRefMap instead of throwing.
  lynxTestingEnv.mainThread.globalThis.__DEV__ = false;
  const spy = vi.spyOn(nativeApp, 'callLepusMethod').mockImplementation(
    (...args) => {
      if (
        args[0] === 'rLynxChangeRefInitValue'
        || args[0] === 'rLynxChange'
      ) {
        heldCommitCalls.push(() => callLepusMethod.apply(nativeApp, args));
        return;
      }
      callLepusMethod.apply(nativeApp, args);
    },
  );

  try {
    await act(() => page.rerender(<Page mounted onValue={onValue} />));
    expect(heldCommitCalls.length).toBeGreaterThan(0);

    await act(async () => {
      for (const applyCall of heldCommitCalls) {
        applyCall();
      }
      await new Promise<void>(resolve => setTimeout(resolve, 40));
    });
    await act(async () => {
      fireEvent.tap(page.getByTestId('motion-value'));
    });

    expect(onValue.mock.calls).toEqual([[1]]);
  } finally {
    lynxTestingEnv.mainThread.globalThis.__DEV__ = prevDev;
    spy.mockRestore();
  }
});

function delayMainThreadInitialization() {
  const nativeApp = lynxTestingEnv.backgroundThread.lynx.getNativeApp();
  const callLepusMethod = nativeApp.callLepusMethod;
  let applyInitialization: (() => void) | undefined;
  const spy = vi.spyOn(nativeApp, 'callLepusMethod').mockImplementation(
    (...args) => {
      if (args[0] === 'rLynxChange') {
        const payload = JSON.parse(args[1].data) as {
          patchList: Record<string, unknown>[];
          delayedRunOnMainThreadData?: unknown[];
        };
        if (payload.delayedRunOnMainThreadData?.length) {
          const delayedOnly = {
            ...payload,
            patchList: payload.patchList.map((patch) => {
              const { snapshotPatch: _, ...rest } = patch;
              return rest;
            }),
          };
          applyInitialization = () =>
            callLepusMethod.call(nativeApp, 'rLynxChange', {
              ...args[1],
              data: JSON.stringify(delayedOnly),
            });
          const patchOnly = { ...payload };
          delete patchOnly.delayedRunOnMainThreadData;
          callLepusMethod.call(nativeApp, 'rLynxChange', {
            ...args[1],
            data: JSON.stringify(patchOnly),
          });
          return;
        }
      }
      callLepusMethod.apply(nativeApp, args);
    },
  );
  return {
    apply: () => applyInitialization?.(),
    hasPending: () => typeof applyInitialization === 'function',
    restore: () => spy.mockRestore(),
  };
}

test('replaces a pending subscription without letting the superseded callback fire', async () => {
  const onFirst = vi.fn();
  const onSecond = vi.fn();
  const page = render(<Page mounted={false} onValue={onFirst} />);
  const delayed = delayMainThreadInitialization();

  try {
    await act(() => page.rerender(<Page mounted onValue={onFirst} />));
    await act(() => page.rerender(<Page mounted onValue={onSecond} />));
    expect(delayed.hasPending()).toBe(true);

    await act(async () => {
      delayed.apply();
      await new Promise<void>(resolve => setTimeout(resolve, 40));
    });
    await act(async () => {
      fireEvent.tap(page.getByTestId('motion-value'));
    });

    expect(onFirst).not.toHaveBeenCalled();
    expect(onSecond.mock.calls).toEqual([[1]]);
  } finally {
    delayed.restore();
  }
});

test('does not subscribe after unmount while delayed initialization is pending', async () => {
  const onValue = vi.fn();
  const page = render(<Page mounted={false} onValue={onValue} />);
  const delayed = delayMainThreadInitialization();

  try {
    await act(() => page.rerender(<Page mounted onValue={onValue} />));
    await act(() => page.rerender(<Page mounted={false} onValue={onValue} />));

    await act(async () => {
      delayed.apply();
      await new Promise<void>(resolve => setTimeout(resolve, 40));
    });

    expect(onValue).not.toHaveBeenCalled();
  } finally {
    delayed.restore();
  }
});

test('subscribes to an external ref populated shortly after mount', async () => {
  const onValue = vi.fn();

  function App() {
    const valueRef = useMainThreadRef<MotionValue<number> | null>(null);
    useMotionValueRefEvent(valueRef, 'change', (value) => {
      'main thread';
      runOnBackground(onValue)(value);
    });
    useEffect(() => {
      const timer = setTimeout(() => {
        void runOnMainThread(() => {
          'main thread';
          const mv = createMotionValue(0);
          valueRef.current = mv;
        })();
      }, 20);
      return () => clearTimeout(timer);
    }, []);
    return (
      <view
        data-testid='external-motion-value'
        main-thread:bindtap={() => {
          'main thread';
          valueRef.current?.set(2);
        }}
      />
    );
  }

  const page = render(<App />);
  await act(async () => {
    await new Promise<void>(resolve => setTimeout(resolve, 60));
  });
  await act(async () => {
    fireEvent.tap(page.getByTestId('external-motion-value'));
  });

  expect(onValue.mock.calls).toEqual([[2]]);
});
