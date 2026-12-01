// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { URL as NodeURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { runOnMainThread, useEffect, useState } from '@lynx-js/react';
import { act, fireEvent, render } from '@lynx-js/react/testing-library';
import type { IntrinsicElements, MainThread } from '@lynx-js/types';

import {
  applyMotionTarget,
  createMotionRuntimeState,
  resolveRestingValues,
  runInteractionAnimation,
  stopMotionRuntime,
} from '../src/declarative/runtime.js';
import {
  collectMotionValues,
  encodeWorkletTransition,
  motionDefinitionKey,
  resolveInitialStyle,
  resolveInitialValues,
  resolveMotionDefinition,
  resolveStyleValue,
  splitMotionTarget,
} from '../src/declarative/style.js';
import type { MotionVariants } from '../src/declarative/types.js';
import { motion, useMotionValue } from '../src/index.js';
import { motionValue as createRawMotionValue } from '../src/upstream/full.js';

const require = createRequire(import.meta.url);

function createMockMainThreadElement(
  initialStyles: Record<string, string> = {},
): {
  element: MainThread.Element;
  styles: Record<string, string>;
} {
  const styles: Record<string, string> = { ...initialStyles };
  const element = {
    element: { id: 'mock-mt-el' },
    setStyleProperty(name: string, value: string) {
      styles[name] = value;
    },
    setStyleProperties(next: Record<string, string>) {
      Object.assign(styles, next);
    },
  } as unknown as MainThread.Element;
  return { element, styles };
}

describe('Declarative style and definition helpers', () => {
  test('resolves scalars, MotionValue handles, and keyframe arrays', () => {
    let capturedHandle: unknown;
    const Probe = () => {
      capturedHandle = useMotionValue(24);
      return <view />;
    };
    render(<Probe />, {
      enableMainThread: true,
      enableBackgroundThread: true,
    });

    expect(resolveStyleValue(12)).toBe(12);
    expect(resolveStyleValue(capturedHandle)).toBe(24);
    expect(resolveStyleValue([null, undefined, 10, 40], false)).toBe(10);
    expect(resolveStyleValue([10, 40, null], true)).toBe(40);
    expect(resolveStyleValue([null, undefined], true)).toBeUndefined();
  });

  test('resolves first-frame styles including transforms, custom properties, and initial={false}', () => {
    expect(resolveInitialStyle('width: 40px;', { opacity: 0 })).toBe(
      'width: 40px;',
    );
    expect(resolveInitialStyle(undefined, undefined)).toBeUndefined();

    const styleWithInitial = resolveInitialStyle(
      {
        width: '100px',
        transform: 'translateZ(2px)',
        x: 16,
        scale: 0.9,
        rotate: 45,
        skewX: '5deg',
        '--accent': '#112233',
        opacity: undefined,
      },
      {
        y: 8,
        opacity: [null as unknown as number, 0.4, 1],
      },
    );
    expect(styleWithInitial).toEqual({
      width: '100px',
      '--accent': '#112233',
      opacity: 0.4,
      transform:
        'translateZ(2px) translateX(16px) scale(0.9) rotate(45deg) skewX(5deg) translateY(8px)',
    });

    const skippedInitialStyle = resolveInitialStyle(
      { opacity: 0.2, x: 4 },
      false,
      { opacity: [0.2, 0.85], x: [4, 32] },
      { display: 'flex', y: 12 },
    );
    expect(skippedInitialStyle).toEqual({
      opacity: 0.85,
      display: 'flex',
      transform: 'translateX(32px) translateY(12px)',
    });
  });

  test('resolves initial values and collects MotionValue style entries', () => {
    let xHandle: unknown;
    let colorHandle: unknown;
    const Probe = () => {
      xHandle = useMotionValue(18);
      colorHandle = useMotionValue('#abcdef');
      return <view />;
    };
    render(<Probe />, {
      enableMainThread: true,
      enableBackgroundThread: true,
    });

    expect(
      resolveInitialValues(
        { x: xHandle as number, opacity: 0.2 },
        { y: 10 },
      ),
    ).toEqual({ x: 18, opacity: 0.2, y: 10 });

    expect(
      resolveInitialValues(
        { opacity: 0.1 },
        false,
        { opacity: [0.1, 0.9] },
        { visibility: 'visible' },
      ),
    ).toEqual({ opacity: 0.9, visibility: 'visible' });

    expect(collectMotionValues(undefined)).toEqual({});
    expect(collectMotionValues('width: 10px;')).toEqual({});
    expect(
      collectMotionValues({
        x: xHandle as number,
        color: colorHandle as string,
        opacity: 1,
      }),
    ).toEqual({
      x: xHandle,
      color: colorHandle,
    });
  });

  test('encodes non-JSON transition fields and resolves variants with custom data', () => {
    expect(motionDefinitionKey(undefined)).toBe('');
    const infKey = motionDefinitionKey({ repeat: Number.POSITIVE_INFINITY });
    const negInfKey = motionDefinitionKey({ repeat: Number.NEGATIVE_INFINITY });
    const nanKey = motionDefinitionKey({ delay: Number.NaN });
    const nullKey = motionDefinitionKey({ repeat: null });
    expect(infKey).not.toBe(nullKey);
    expect(negInfKey).not.toBe(nullKey);
    expect(nanKey).not.toBe(motionDefinitionKey({ delay: null }));

    expect(encodeWorkletTransition(undefined)).toBeUndefined();
    const finite = { duration: 0.2 };
    expect(encodeWorkletTransition(finite)).toBe(finite);
    expect(
      encodeWorkletTransition({
        duration: 0.2,
        repeat: Number.POSITIVE_INFINITY,
        opacity: { duration: 0.1, repeat: Number.POSITIVE_INFINITY },
      }),
    ).toEqual({
      duration: 0.2,
      repeat: -1,
      opacity: { duration: 0.1, repeat: -1 },
    });

    const variants: MotionVariants = {
      base: { opacity: 0.5, x: 10 },
      shifted: custom => ({
        x: Number(custom) * 20,
        transition: { duration: 0.05 },
        transitionEnd: { zIndex: 3 },
      }),
    };
    expect(resolveMotionDefinition(false, variants, 2)).toBe(false);
    expect(resolveMotionDefinition(undefined, variants, 2)).toBeUndefined();
    expect(resolveMotionDefinition({ opacity: 1 }, variants, 2)).toEqual({
      opacity: 1,
    });
    expect(
      resolveMotionDefinition(['base', 'missing', 'shifted'], variants, 2),
    ).toEqual({
      opacity: 0.5,
      x: 40,
      transition: { duration: 0.05 },
      transitionEnd: { zIndex: 3 },
    });

    const fallback = { duration: 0.3 };
    expect(splitMotionTarget(false, fallback)).toEqual({
      target: undefined,
      transition: fallback,
      transitionEnd: undefined,
    });
    expect(
      splitMotionTarget(
        {
          opacity: 1,
          transition: { duration: 0.1 },
          transitionEnd: { display: 'none' },
        },
        fallback,
      ),
    ).toEqual({
      target: { opacity: 1 },
      transition: { duration: 0.1 },
      transitionEnd: { display: 'none' },
    });
  });
});

describe('Declarative runtime state machine', () => {
  test('handles null elements, transitionEnd-only targets, repeat decoding, and key removal', async () => {
    (globalThis as Record<string, unknown>).__GetComputedStyleByKey = (
      _el: unknown,
      key: string,
    ) => (key === 'opacity' ? '1' : '');

    try {
      const state = createMotionRuntimeState();
      applyMotionTarget({
        state,
        element: null,
        motionValues: {},
        target: { opacity: 0.5 },
        tapTarget: undefined,
        hoverTarget: undefined,
        transitionEnd: undefined,
        transition: undefined,
        startingValues: {},
        shouldAnimate: true,
        hasAnimateDefinition: true,
      });
      expect(state.boundElement).toBeNull();

      const { element, styles } = createMockMainThreadElement();
      const onStart = vi.fn();
      const onComplete = vi.fn();

      // transitionEnd-only animate target applies immediately and notifies start/complete
      applyMotionTarget({
        state,
        element,
        motionValues: {},
        target: {},
        tapTarget: undefined,
        hoverTarget: undefined,
        transitionEnd: { display: 'flex' },
        transition: undefined,
        startingValues: {},
        shouldAnimate: true,
        hasAnimateDefinition: true,
        onStart,
        onComplete,
      });
      await new Promise(resolve => setTimeout(resolve, 25));
      expect(styles['display']).toBe('flex');
      expect(onStart).toHaveBeenCalledTimes(1);
      expect(onComplete).toHaveBeenCalledTimes(1);

      // Animate x (no starting value -> retained snapshot when removed) and opacity (has starting value -> restored when removed)
      applyMotionTarget({
        state,
        element,
        motionValues: {},
        target: { x: 30, opacity: 0.4 },
        tapTarget: undefined,
        hoverTarget: undefined,
        transitionEnd: { visibility: 'visible' },
        transition: { duration: 0.01 },
        startingValues: { opacity: 1 },
        shouldAnimate: true,
        hasAnimateDefinition: true,
      });
      await new Promise(resolve => setTimeout(resolve, 45));
      expect(Number(styles['opacity'])).toBeCloseTo(0.4, 2);
      expect(styles['visibility']).toBe('visible');

      // Remove both keys from animate: opacity animates back to 1, x retains its snapshot
      applyMotionTarget({
        state,
        element,
        motionValues: {},
        target: {},
        tapTarget: undefined,
        hoverTarget: undefined,
        transitionEnd: undefined,
        transition: {
          duration: 0.01,
          opacity: { duration: 0.01, repeat: 0 },
        },
        startingValues: { opacity: 1 },
        shouldAnimate: true,
        hasAnimateDefinition: true,
      });
      await new Promise(resolve => setTimeout(resolve, 45));
      expect(Number(styles['opacity'])).toBeCloseTo(1, 2);
      expect(state.generatedValues['x']?.get()).toBeCloseTo(30, 1);

      // Repeat -1 decodes to Infinity without crashing and stops cleanly via stopMotionRuntime
      applyMotionTarget({
        state,
        element,
        motionValues: {},
        target: { rotate: 90 },
        tapTarget: undefined,
        hoverTarget: undefined,
        transitionEnd: undefined,
        transition: {
          duration: 0.05,
          repeat: -1,
          rotate: { duration: 0.05, repeat: -1 },
        },
        startingValues: {},
        shouldAnimate: true,
        hasAnimateDefinition: true,
      });

      // Interaction edge cases: null element & transitionEnd-only interaction
      runInteractionAnimation({
        state,
        element: null,
        motionValues: {},
        startingValues: {},
        targetValues: { scale: 0.9 },
        transition: { duration: 0.01 },
      });
      const interactionComplete = vi.fn();
      runInteractionAnimation({
        state,
        element,
        motionValues: {},
        startingValues: {},
        targetValues: {},
        transitionEnd: { zIndex: 9 },
        transition: { duration: 0.01 },
        onComplete: interactionComplete,
      });
      expect(interactionComplete).toHaveBeenCalledTimes(1);

      expect(
        resolveRestingValues(
          { scale: 0.9, opacity: 0.5, x: 20, rotate: 45, customNum: 10 },
          { skewX: 10 },
          undefined,
          {},
        ),
      ).toEqual({
        scale: 1,
        opacity: 1,
        x: 0,
        rotate: 0,
        customNum: 0,
        skewX: 0,
      });

      const externalValue = createRawMotionValue(5);
      stopMotionRuntime(state, { x: externalValue });
      stopMotionRuntime(null, {});
    } finally {
      delete (globalThis as Record<string, unknown>).__GetComputedStyleByKey;
    }
  });
});

describe('Declarative ReactLynx motion components', () => {
  let previousResetHook: (() => void) | undefined;

  beforeEach(() => {
    const globals = globalThis as Record<string, unknown>;
    previousResetHook = globals['onResetLynxTestingEnv'] as
      | (() => void)
      | undefined;

    const requestFrame = (callback: FrameRequestCallback) =>
      setTimeout(() => {
        const env = globals['lynxTestingEnv'] as {
          switchToMainThread: () => void;
          switchToBackgroundThread: () => void;
        };
        const wasBackground = !globals['__MAIN_THREAD__'];
        if (wasBackground) {
          env.switchToMainThread();
        }
        callback(performance.now());
        if (wasBackground) {
          setTimeout(() => {
            env.switchToBackgroundThread();
          }, 0);
        }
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

  test('renders motion.view, motion.text, motion.image, and motion.create without leaking Motion props', () => {
    const Card = (
      props: IntrinsicElements['view'] & { badge?: string },
    ) => {
      const { badge, ...rest } = props;
      return <view data-badge={badge} {...rest} />;
    };
    const MotionCard = motion.create(Card);

    const App = () => (
      <view>
        <motion.view
          id='m-view'
          initial={{ opacity: 0.25, x: 12 }}
          animate={{ opacity: 1, x: 0 }}
          whileTap={{ scale: 0.95 }}
          transition={{ duration: 0.01 }}
          style={{ width: '80px', height: '40px' }}
        >
          <motion.text id='m-text' initial={{ opacity: 0.5 }}>
            Hello
          </motion.text>
          <motion.image
            id='m-image'
            src='https://example.com/a.png'
            initial={{ scale: 0.8 }}
          />
        </motion.view>
        <MotionCard
          id='m-card'
          badge='featured'
          initial={{ y: 20 }}
          animate={{ y: 0 }}
        />
      </view>
    );

    const { container } = render(<App />, {
      enableMainThread: true,
      enableBackgroundThread: true,
    });

    const viewEl = container.querySelector('#m-view') as HTMLElement;
    const textEl = container.querySelector('#m-text') as HTMLElement;
    const imageEl = container.querySelector('#m-image') as HTMLElement;
    const cardEl = container.querySelector('#m-card') as HTMLElement;

    expect(viewEl).toBeTruthy();
    expect(viewEl.style.opacity).toBe('0.25');
    expect(viewEl.style.transform).toContain('translateX(12px)');
    expect(viewEl.getAttribute('initial')).toBeNull();
    expect(viewEl.getAttribute('animate')).toBeNull();
    expect(viewEl.getAttribute('whileTap')).toBeNull();
    expect(textEl.tagName.toLowerCase()).toBe('text');
    expect(imageEl.tagName.toLowerCase()).toBe('image');
    expect(cardEl.getAttribute('data-badge')).toBe('featured');
    expect(cardEl.style.transform).toContain('translateY(20px)');
  });

  test('animates variants, reacts to animate updates, applies transitionEnd, and binds live MotionValues', async () => {
    const started: unknown[] = [];
    const completed: unknown[] = [];
    let setActiveState: ((next: boolean) => void) | undefined;

    const App = () => {
      const [active, setActive] = useState(false);
      setActiveState = setActive;
      const liveX = useMotionValue(6);

      useEffect(() => {
        void runOnMainThread(() => {
          'main thread';
          liveX.set(42);
        })();
      }, []);

      return (
        <motion.view
          id='box'
          custom={2}
          variants={{
            idle: { opacity: 0.3 },
            open: factor => ({
              opacity: 0.9,
              scale: Number(factor) * 0.5 + 0.2,
              transition: { duration: 0.01 },
              transitionEnd: { '--accent': '#ff5500' },
            }),
          }}
          initial={{ opacity: 0.1 }}
          animate={active ? 'open' : 'idle'}
          transition={{ duration: 0.01 }}
          onAnimationStart={def => started.push(def)}
          onAnimationComplete={def => completed.push(def)}
          style={{ x: liveX }}
        />
      );
    };

    const { container, unmount } = render(<App />, {
      enableMainThread: true,
      enableBackgroundThread: true,
    });

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 90));
    });

    const box = container.querySelector('#box') as HTMLElement;
    expect(Number(box.style.opacity)).toBeCloseTo(0.3, 1);
    expect(box.style.transform).toContain('translateX(42px)');
    expect(started).toContain('idle');
    expect(completed).toContain('idle');

    act(() => {
      setActiveState?.(true);
    });

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 90));
    });

    expect(Number(box.style.opacity)).toBeCloseTo(0.9, 1);
    expect(box.style.transform).toContain('scale(1.2)');
    expect((box.style as unknown as Record<string, string>)['--accent']).toBe(
      '#ff5500',
    );
    expect(completed).toContain('open');

    unmount();
  });

  test('supports initial={false} without mount animation while animating subsequent updates', async () => {
    const started: unknown[] = [];
    const completed: unknown[] = [];
    let setStepState: ((next: number) => void) | undefined;

    const App = () => {
      const [step, setStep] = useState(0);
      setStepState = setStep;

      return (
        <motion.view
          id='skip-initial'
          initial={false}
          animate={step === 0
            ? { opacity: 0.75, x: 24, transitionEnd: { zIndex: 2 } }
            : { opacity: 0.25, x: 8 }}
          transition={{ duration: 0.01 }}
          onAnimationStart={def => started.push(def)}
          onAnimationComplete={def => completed.push(def)}
        />
      );
    };

    const { container } = render(<App />, {
      enableMainThread: true,
      enableBackgroundThread: true,
    });

    const el = container.querySelector('#skip-initial') as HTMLElement;
    expect(el.style.opacity).toBe('0.75');
    expect(el.style.transform).toContain('translateX(24px)');

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 40));
    });

    // Mount with initial={false} jumps directly without firing animation lifecycle callbacks
    expect(started).toHaveLength(0);
    expect(completed).toHaveLength(0);

    act(() => {
      setStepState?.(1);
    });

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 100));
    });

    expect(Number(el.style.opacity)).toBeCloseTo(0.25, 1);
    expect(started).toHaveLength(1);
    expect(completed).toHaveLength(1);
  });

  test('handles whileTap and whileHover interactions, external handlers, and hover restoration', async () => {
    const events: string[] = [];
    const tapPoints: Array<{ x: number; y: number }> = [];

    const App = () => (
      <motion.view
        id='interactive'
        initial={{ opacity: 0.8, scale: 1 }}
        animate={{ opacity: 1, scale: 1 }}
        whileHover={{ scale: 1.1, transition: { duration: 0.01 } }}
        whileTap={{ scale: 0.9, transition: { duration: 0.01 } }}
        transition={{ duration: 0.01 }}
        onTapStart={(_e, info) => {
          events.push('tapStart');
          tapPoints.push(info.point);
        }}
        onTap={(_e, info) => {
          events.push('tap');
          tapPoints.push(info.point);
        }}
        onTapCancel={() => events.push('tapCancel')}
        onHoverStart={() => events.push('hoverStart')}
        onHoverEnd={() => events.push('hoverEnd')}
        bindtouchstart={() => events.push('extTouchStart')}
        bindtouchend={() => events.push('extTouchEnd')}
        bindtouchcancel={() => events.push('extTouchCancel')}
        bindlayoutchange={() => events.push('extLayout')}
        global-bindmousemove={() => events.push('extMouseMove')}
      />
    );

    const { container } = render(<App />, {
      enableMainThread: true,
      enableBackgroundThread: true,
    });

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 45));
    });

    const node = container.querySelector('#interactive') as HTMLElement & {
      eventMap?: Record<string, (event: unknown) => void>;
    };

    // Measure bounds via bindlayoutchange
    fireEvent.layoutchange(node, {
      detail: { left: 10, right: 110, top: 20, bottom: 80 },
    });
    expect(events).toContain('extLayout');

    const dispatchGlobalMouseMove = (x: number, y: number) => {
      const ev = Object.assign(new Event('global-bindEvent:mousemove'), {
        x,
        y,
      });
      node.dispatchEvent(ev);
    };

    // Hover inside bounds -> triggers hoverStart and animates to scale(1.1)
    dispatchGlobalMouseMove(50, 40);
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 45));
    });
    expect(events).toContain('extMouseMove');
    expect(events).toContain('hoverStart');
    expect(node.style.transform).toContain('scale(1.1)');

    // Press while hovered -> animates to scale(0.9), release restores to hover scale(1.1)
    fireEvent.touchstart(node, { detail: { x: 32, y: 48 } });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 45));
    });
    expect(node.style.transform).toContain('scale(0.9)');

    fireEvent.touchend(node, { touches: [{ clientX: 33, clientY: 49 }] });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 45));
    });
    expect(node.style.transform).toContain('scale(1.1)');

    // Move outside bounds -> triggers hoverEnd and restores to scale(1)
    dispatchGlobalMouseMove(200, 200);
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 45));
    });
    expect(events).toContain('hoverEnd');
    expect(node.style.transform).toContain('scale(1)');

    // Touch cancel path
    fireEvent.touchstart(node, {});
    fireEvent.touchcancel(node, {});
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 45));
    });

    expect(events).toEqual(
      expect.arrayContaining([
        'extTouchStart',
        'tapStart',
        'extTouchEnd',
        'tap',
        'extTouchCancel',
        'tapCancel',
      ]),
    );
    expect(tapPoints[0]).toEqual({ x: 32, y: 48 });
    expect(tapPoints[1]).toEqual({ x: 33, y: 49 });
  });

  test('suppresses stale onAnimationComplete when interrupted or unmounted mid-flight', async () => {
    const completed: unknown[] = [];
    let setTarget: ((next: number) => void) | undefined;

    const App = () => {
      const [opacity, updateOpacity] = useState(0.5);
      setTarget = updateOpacity;

      return (
        <motion.view
          initial={{ opacity: 0 }}
          animate={{ opacity }}
          transition={{ duration: 0.25 }}
          onAnimationComplete={def => completed.push(def)}
        />
      );
    };

    const { unmount } = render(<App />, {
      enableMainThread: true,
      enableBackgroundThread: true,
    });

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
    });

    // Interrupt first animation with a new target before 250ms finishes
    act(() => {
      setTarget?.(0.9);
    });

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
    });

    // Unmount before second animation finishes
    unmount();

    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 300));
    });

    expect(completed).toEqual([]);
  });

  test('dispatches tap callbacks on background thread when whileTap is omitted', () => {
    const events: string[] = [];

    const App = () => (
      <motion.view
        id='tap-only'
        onTapStart={() => events.push('start')}
        onTap={() => events.push('end')}
        onTapCancel={() => events.push('cancel')}
      />
    );

    const { container } = render(<App />, {
      enableMainThread: true,
      enableBackgroundThread: true,
    });

    const node = container.querySelector('#tap-only') as HTMLElement;
    fireEvent.touchstart(node, { detail: { x: 1, y: 2 } });
    fireEvent.touchend(node, { detail: { x: 1, y: 2 } });
    fireEvent.touchcancel(node, {});

    expect(events).toEqual(['start', 'end', 'cancel']);
  });

  test('built dist/declarative/motion.js compiles cleanly in both Snapshot and Element Template modes', () => {
    const { transformReactLynxSync } = require(
      '@lynx-js/react/transform',
    ) as typeof import('@lynx-js/react/transform');
    const source = readFileSync(
      new NodeURL('../dist/declarative/motion.js', import.meta.url),
      'utf8',
    );
    expect(source).toContain('<view {...hostProps}>{children}</view>');
    expect(source).toContain('<text {...hostProps}>{children}</text>');
    expect(source).toContain('<image {...hostProps}/>');

    const baseOptions = {
      mode: 'production' as const,
      filename: 'motion.js',
      pluginName: 'test',
      sourcemap: false,
      cssScope: false as const,
      directiveDCE: false as const,
      defineDCE: false as const,
      shake: false as const,
      compat: false as const,
      refresh: false as const,
      dynamicImport: false as const,
      syntaxConfig: JSON.stringify({ syntax: 'ecmascript', jsx: true }),
    };

    const snapshotBuild = transformReactLynxSync(source, {
      ...baseOptions,
      snapshot: {
        preserveJsx: false,
        runtimePkg: '@lynx-js/react/internal',
        jsxImportSource: '@lynx-js/react/lepus',
        filename: 'motion.js',
        target: 'LEPUS',
      },
      elementTemplate: false,
      worklet: {
        filename: 'motion.js',
        runtimePkg: '@lynx-js/react/internal',
        target: 'LEPUS',
      },
    });
    expect(snapshotBuild.errors).toEqual([]);
    expect(snapshotBuild.warnings).toEqual([]);
    expect(snapshotBuild.code).toContain('ReactLynx.createSnapshot');

    const elementTemplateBuild = transformReactLynxSync(source, {
      ...baseOptions,
      snapshot: false,
      elementTemplate: {
        preserveJsx: false,
        runtimePkg: '@lynx-js/react/element-template',
        jsxImportSource: '@lynx-js/react/element-template',
        filename: 'motion.js',
        target: 'LEPUS',
      },
      worklet: {
        filename: 'motion.js',
        runtimePkg: '@lynx-js/react/element-template/internal',
        target: 'LEPUS',
      },
    });
    expect(elementTemplateBuild.errors).toEqual([]);
    expect(elementTemplateBuild.warnings).toEqual([]);
    expect(elementTemplateBuild.elementTemplates?.length)
      .toBeGreaterThanOrEqual(
        3,
      );
  });
});
