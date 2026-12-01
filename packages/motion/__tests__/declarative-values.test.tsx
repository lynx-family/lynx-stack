// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  runOnMainThread,
  useEffect,
  useMainThreadRef,
  useState,
} from '@lynx-js/react';
import { act, render } from '@lynx-js/react/testing-library';

import { readInitialMotionInput } from '../src/hooks/useDerivedMotionValue.js';
import { motionValueType } from '../src/hooks/useMotionValue.js';
import {
  useMotionTemplate,
  useMotionValue,
  useScroll,
  useSpring,
  useTransform,
} from '../src/index.js';
import type { MainThreadScrollEvent } from '../src/index.js';

describe('Declarative derived MotionValue and scroll hooks', () => {
  let previousResetHook: (() => void) | undefined;

  beforeEach(() => {
    const globals = globalThis as Record<string, unknown>;
    previousResetHook = globals['onResetLynxTestingEnv'] as
      | (() => void)
      | undefined;

    const requestFrame = (callback: FrameRequestCallback) =>
      setTimeout(() => {
        callback(Date.now());
      }, 4);
    const cancelFrame = (id: number) => {
      clearTimeout(id);
    };

    const applyRaf = () => {
      const env = globals['lynxTestingEnv'] as {
        mainThread: { globalThis: Record<string, unknown> };
        backgroundThread: { globalThis: Record<string, unknown> };
      };
      env.mainThread.globalThis['requestAnimationFrame'] = requestFrame;
      env.mainThread.globalThis['cancelAnimationFrame'] = cancelFrame;
      env.backgroundThread.globalThis['requestAnimationFrame'] = requestFrame;
      env.backgroundThread.globalThis['cancelAnimationFrame'] = cancelFrame;
      globals['requestAnimationFrame'] = requestFrame;
      globals['cancelAnimationFrame'] = cancelFrame;
    };

    applyRaf();
    globals['onResetLynxTestingEnv'] = () => {
      previousResetHook?.();
      applyRaf();
    };
  });

  afterEach(() => {
    const globals = globalThis as Record<string, unknown>;
    if (previousResetHook === undefined) {
      delete globals['onResetLynxTestingEnv'];
    } else {
      globals['onResetLynxTestingEnv'] = previousResetHook;
    }
  });

  test('readInitialMotionInput rejects objects that are not ReactLynx MotionValue handles', () => {
    expect(readInitialMotionInput(42)).toBe(42);
    expect(readInitialMotionInput('16px')).toBe('16px');
    expect(() => readInitialMotionInput({ get: () => 0 } as never)).toThrow(
      'Expected a MotionValue from a ReactLynx Motion hook.',
    );
  });

  test('useTransform and useMotionTemplate preserve first-frame values, support clamping/unclamping, and react to range updates', async () => {
    let updateSourceTo: ((next: number) => Promise<void>) | undefined;
    let readValues:
      | (() => Promise<{
        clamped: number;
        unclamped: number;
        template: string;
        color: string;
      }>)
      | undefined;
    let setMaxOutput: ((next: number) => void) | undefined;
    let initialTemplate: unknown;
    let initialClamped: unknown;
    let initialUnclamped: unknown;

    function App() {
      const [maxOut, updateMaxOut] = useState(100);
      setMaxOutput = updateMaxOut;
      const source = useMotionValue(15);
      const clamped = useTransform(source, [0, 10], [0, maxOut]);
      const unclamped = useTransform(source, [0, 10], [0, maxOut], {
        clamp: false,
      });
      const color = useTransform(source, [0, 10], ['#000000', '#ffffff']);
      const template = useMotionTemplate`translate(${clamped}px, ${0}px)`;

      initialTemplate = motionValueType.downcast(template)?.creationPayload;
      initialClamped = motionValueType.downcast(clamped)?.creationPayload;
      initialUnclamped = motionValueType.downcast(unclamped)?.creationPayload;

      useEffect(() => {
        updateSourceTo = runOnMainThread((next: number) => {
          'main thread';
          source.set(next);
        });
        readValues = runOnMainThread(() => {
          'main thread';
          return {
            clamped: clamped.get(),
            unclamped: unclamped.get(),
            template: template.get(),
            color: color.get(),
          };
        });
      }, [clamped, color, source, template, unclamped]);

      return <view />;
    }

    const { unmount } = render(<App />, {
      enableMainThread: true,
      enableBackgroundThread: true,
    });

    expect(initialClamped).toBe(100);
    expect(initialUnclamped).toBe(150);
    expect(initialTemplate).toBe('translate(100px, 0px)');

    await act(async () => {
      await updateSourceTo!(8);
    });
    await vi.waitFor(async () => {
      const current = await readValues!();
      expect(current.clamped).toBe(80);
      expect(current.unclamped).toBe(80);
      expect(current.template).toBe('translate(80px, 0px)');
      expect(current.color).not.toBe('#000000');
    });

    // Update output range and verify useDerivedMotionValue re-installs cleanly
    act(() => {
      setMaxOutput!(200);
    });
    await vi.waitFor(async () => {
      const current = await readValues!();
      expect(current.clamped).toBe(160);
      expect(current.template).toBe('translate(160px, 0px)');
    });

    unmount();
  });

  test('useSpring follows both MotionValue and scalar sources on the main thread', async () => {
    let setSourceValue: ((next: number) => Promise<void>) | undefined;
    let readSprings:
      | (() => Promise<{ fromMv: number; fromScalar: number }>)
      | undefined;
    let setScalarTarget: ((next: number) => void) | undefined;

    function App() {
      const [scalarTarget, updateScalarTarget] = useState(0);
      setScalarTarget = updateScalarTarget;
      const source = useMotionValue(0);
      const fromMv = useSpring(source, { stiffness: 900, damping: 60 });
      const fromScalar = useSpring(scalarTarget, {
        stiffness: 900,
        damping: 60,
      });

      useEffect(() => {
        setSourceValue = runOnMainThread((next: number) => {
          'main thread';
          source.set(next);
        });
        readSprings = runOnMainThread(() => {
          'main thread';
          return {
            fromMv: fromMv.get(),
            fromScalar: fromScalar.get(),
          };
        });
      }, [fromMv, fromScalar, source]);

      return <view />;
    }

    const { unmount } = render(<App />, {
      enableMainThread: true,
      enableBackgroundThread: true,
    });

    await act(async () => {
      await setSourceValue!(100);
      setScalarTarget!(50);
    });

    await vi.waitFor(
      async () => {
        const snapshot = await readSprings!();
        expect(snapshot.fromMv).toBeGreaterThan(80);
        expect(snapshot.fromScalar).toBeGreaterThan(40);
      },
      { timeout: 1000 },
    );

    unmount();
  });

  test('useScroll updates raw offsets, clamped progress, boundingClientRect fallback, and error recovery', async () => {
    let triggerLayout:
      | ((width: number, height: number) => Promise<void>)
      | undefined;
    let triggerScroll:
      | ((
        scrollLeft: number,
        scrollTop: number,
        scrollWidth: number,
        scrollHeight: number,
        mode: 'resolve' | 'reject',
      ) => Promise<void>)
      | undefined;
    let readScroll:
      | (() => Promise<{
        x: number;
        y: number;
        xProgress: number;
        yProgress: number;
        invokes: number;
      }>)
      | undefined;

    function App() {
      const invokesRef = useMainThreadRef(0);
      const {
        scrollX,
        scrollY,
        scrollXProgress,
        scrollYProgress,
        onScroll,
        onLayoutChange,
      } = useScroll();

      useEffect(() => {
        triggerLayout = runOnMainThread((width: number, height: number) => {
          'main thread';
          onLayoutChange({
            detail: { width, height } as never,
          });
        });

        triggerScroll = runOnMainThread(
          (
            scrollLeft: number,
            scrollTop: number,
            scrollWidth: number,
            scrollHeight: number,
            mode: 'resolve' | 'reject',
          ) => {
            'main thread';
            const event: MainThreadScrollEvent = {
              detail: { scrollLeft, scrollTop, scrollWidth, scrollHeight },
              currentTarget: {
                invoke: () => {
                  invokesRef.current += 1;
                  return mode === 'reject'
                    ? Promise.reject(new Error('not ready'))
                    : Promise.resolve({ width: 100, height: 200 });
                },
              },
            };
            onScroll(event);
          },
        );

        readScroll = runOnMainThread(() => {
          'main thread';
          return {
            x: scrollX.get(),
            y: scrollY.get(),
            xProgress: scrollXProgress.get(),
            yProgress: scrollYProgress.get(),
            invokes: invokesRef.current,
          };
        });
      }, [
        invokesRef,
        onLayoutChange,
        onScroll,
        scrollX,
        scrollXProgress,
        scrollY,
        scrollYProgress,
      ]);

      return <view />;
    }

    render(<App />, {
      enableMainThread: true,
      enableBackgroundThread: true,
    });

    // First scroll before layout with failing invoke -> retries on next scroll
    await act(async () => {
      await triggerScroll!(50, 100, 300, 600, 'reject');
      await new Promise(resolve => setTimeout(resolve, 15));
    });
    expect(await readScroll!()).toEqual({
      x: 50,
      y: 100,
      xProgress: 0,
      yProgress: 0,
      invokes: 1,
    });

    // Second scroll resolves boundingClientRect({ width: 100, height: 200 }) -> ranges are 200 & 400
    await act(async () => {
      await triggerScroll!(100, 200, 300, 600, 'resolve');
      await new Promise(resolve => setTimeout(resolve, 15));
    });
    expect(await readScroll!()).toEqual({
      x: 100,
      y: 200,
      xProgress: 0.5,
      yProgress: 0.5,
      invokes: 2,
    });

    // Negative rubber-band overscroll preserves raw scrollX/scrollY while clamping progress to [0, 1]
    await act(async () => {
      await triggerScroll!(-24, 500, 300, 600, 'resolve');
    });
    expect(await readScroll!()).toEqual({
      x: -24,
      y: 500,
      xProgress: 0,
      yProgress: 1,
      invokes: 2,
    });

    // Explicit layout update recalculates progress immediately
    await act(async () => {
      await triggerLayout!(200, 100);
    });
    expect(await readScroll!()).toEqual({
      x: -24,
      y: 500,
      xProgress: 0,
      yProgress: 1,
      invokes: 2,
    });
  });
});
