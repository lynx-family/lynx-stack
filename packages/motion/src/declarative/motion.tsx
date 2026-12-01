// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { ComponentType, FunctionComponent } from '@lynx-js/react';
import {
  runOnBackground,
  runOnMainThread,
  useEffect,
  useMainThreadRef,
  useMemo,
  useRef,
} from '@lynx-js/react';
import type { IntrinsicElements, MainThread } from '@lynx-js/types';

import {
  applyMotionTarget,
  createMotionRuntimeState,
  resolveRestingValues,
  runInteractionAnimation,
  stopMotionRuntime,
} from './runtime.js' with { runtime: 'shared' };
import type { MotionRuntimeState } from './runtime.js';
import {
  collectMotionValues,
  encodeWorkletTransition,
  motionDefinitionKey,
  resolveInitialStyle,
  resolveInitialValues,
  resolveMotionDefinition,
  splitMotionTarget,
} from './style.js';
import type {
  MotionComponentProps,
  MotionDefinition,
  MotionFactory,
  MotionImageProps,
  MotionProps,
  MotionTarget,
  MotionTextProps,
  MotionTransition,
  MotionTransitionEnd,
  MotionViewProps,
} from './types.js';

type PreparedHostProps = Record<string, unknown> & {
  style?: MotionProps['style'];
  'main-thread:ref': ReturnType<
    typeof useMainThreadRef<MainThread.Element | null>
  >;
};

type BackgroundTouchHandler = (event: unknown) => void;

function tapInfo(event: unknown) {
  const touchEvent = event as {
    detail?: { x?: unknown; y?: unknown };
    touches?: Array<{ clientX?: unknown; clientY?: unknown }>;
  };
  const touch = touchEvent.touches?.[0];
  const x = touchEvent.detail?.x ?? touch?.clientX;
  const y = touchEvent.detail?.y ?? touch?.clientY;
  return {
    point: {
      x: typeof x === 'number' ? x : 0,
      y: typeof y === 'number' ? y : 0,
    },
  };
}

function hasTargetEntries(
  target: MotionTarget | undefined,
  transitionEnd: MotionTransitionEnd | undefined,
): boolean {
  const hasTarget = target !== undefined && Object.keys(target).length > 0;
  const hasTransitionEnd = transitionEnd !== undefined
    && Object.keys(transitionEnd).length > 0;
  return hasTarget || hasTransitionEnd;
}

function useMotionHostProps<Props extends MotionProps>(
  props: Props,
): PreparedHostProps {
  const {
    animate,
    initial,
    style,
    transition,
    whileTap,
    whileHover,
    variants,
    custom,
    onTapStart,
    onTap,
    onTapCancel,
    onHoverStart,
    onHoverEnd,
    onAnimationStart,
    onAnimationComplete,
    bindtouchstart: externalTouchStart,
    bindtouchend: externalTouchEnd,
    bindtouchcancel: externalTouchCancel,
    bindlayoutchange: externalLayoutChange,
    'global-bindmousemove': externalGlobalMouseMove,
    'main-thread:ref': _externalMainThreadRef,
    ...hostProps
  } = props as Props & {
    bindtouchstart?: BackgroundTouchHandler;
    bindtouchend?: BackgroundTouchHandler;
    bindtouchcancel?: BackgroundTouchHandler;
    bindlayoutchange?: BackgroundTouchHandler;
    'global-bindmousemove'?: BackgroundTouchHandler;
    'main-thread:ref'?: unknown;
  };

  const elementRef = useMainThreadRef<MainThread.Element | null>(null);
  const runtimeRef = useMainThreadRef<MotionRuntimeState | null>(null);
  const hoverLayoutRef = useRef<
    { left: number; right: number; top: number; bottom: number } | null
  >(null);
  const hoverActiveBackgroundRef = useRef(false);
  const hasMountedAnimationRef = useRef(false);
  const hadAnimateTargetRef = useRef(false);
  const backgroundGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const mountSkippedInitialRef = useRef<
    {
      target: MotionTarget | undefined;
      transitionEnd: MotionTransitionEnd | undefined;
    } | null
  >(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const resolvedInitial = resolveMotionDefinition(initial, variants, custom);
  const resolvedAnimateDefinition = resolveMotionDefinition(
    animate,
    variants,
    custom,
  );
  const resolvedTapDefinition = resolveMotionDefinition(
    whileTap,
    variants,
    custom,
  );
  const resolvedHoverDefinition = resolveMotionDefinition(
    whileHover,
    variants,
    custom,
  );

  const resolvedInitialTarget = resolvedInitial === false
    ? false
    : splitMotionTarget(resolvedInitial, undefined).target;
  const resolvedAnimate = splitMotionTarget(
    resolvedAnimateDefinition,
    transition,
  );
  const resolvedTap = splitMotionTarget(resolvedTapDefinition, transition);
  const resolvedHover = splitMotionTarget(
    resolvedHoverDefinition,
    transition,
  );

  if (
    resolvedInitialTarget === false
    && mountSkippedInitialRef.current === null
  ) {
    mountSkippedInitialRef.current = {
      target: resolvedAnimate.target,
      transitionEnd: resolvedAnimate.transitionEnd,
    };
  } else if (resolvedInitialTarget !== false) {
    mountSkippedInitialRef.current = null;
  }
  const skippedInitialSnapshot = mountSkippedInitialRef.current;

  const animationKey = motionDefinitionKey({
    animate: resolvedAnimate,
    whileTap: resolvedTap,
    whileHover: resolvedHover,
  });
  const styleKey = motionDefinitionKey(style);

  const initialStyle = useMemo(
    () =>
      resolveInitialStyle(
        style,
        resolvedInitialTarget,
        skippedInitialSnapshot?.target,
        skippedInitialSnapshot?.transitionEnd,
      ),
    [
      resolvedInitialTarget,
      skippedInitialSnapshot?.target,
      skippedInitialSnapshot?.transitionEnd,
      style,
    ],
  );
  const initialValues = useMemo(
    () =>
      resolveInitialValues(
        style,
        resolvedInitialTarget,
        skippedInitialSnapshot?.target,
        skippedInitialSnapshot?.transitionEnd,
      ),
    [
      resolvedInitialTarget,
      skippedInitialSnapshot?.target,
      skippedInitialSnapshot?.transitionEnd,
      style,
    ],
  );

  const workletAnimateTransition = useMemo(
    () => encodeWorkletTransition(resolvedAnimate.transition),
    [resolvedAnimate.transition],
  );
  const workletTapTransition = useMemo(
    () => encodeWorkletTransition(resolvedTap.transition),
    [resolvedTap.transition],
  );
  const workletHoverTransition = useMemo(
    () => encodeWorkletTransition(resolvedHover.transition),
    [resolvedHover.transition],
  );
  const motionValues = useMemo(
    () => collectMotionValues(style),
    [styleKey],
  );

  const hasStartCallback = Boolean(onAnimationStart);
  const hasCompleteCallback = Boolean(onAnimationComplete);

  function reportStartOnBackground(definition: MotionDefinition) {
    if (mountedRef.current && onAnimationStart) {
      onAnimationStart(definition);
    }
  }

  function reportCompleteOnBackground(
    expectedBgGeneration: number,
    definition: MotionDefinition,
  ) {
    if (
      mountedRef.current
      && (expectedBgGeneration === -1
        || backgroundGenerationRef.current === expectedBgGeneration)
      && onAnimationComplete
    ) {
      onAnimationComplete(definition);
    }
  }

  const hasTapTarget = hasTargetEntries(
    resolvedTap.target,
    resolvedTap.transitionEnd,
  );
  const hasHoverTarget = hasTargetEntries(
    resolvedHover.target,
    resolvedHover.transitionEnd,
  );
  const hasHoverInteraction = hasHoverTarget
    || Boolean(onHoverStart ?? onHoverEnd);

  const hasBackgroundTouchStart = Boolean(onTapStart ?? externalTouchStart);
  const hasBackgroundTouchEnd = Boolean(onTap ?? externalTouchEnd);
  const hasBackgroundTouchCancel = Boolean(onTapCancel ?? externalTouchCancel);

  function forwardTouchStartOnBackground(event: unknown) {
    externalTouchStart?.(event);
    onTapStart?.(event, tapInfo(event));
  }

  function forwardTouchEndOnBackground(event: unknown) {
    externalTouchEnd?.(event);
    onTap?.(event, tapInfo(event));
  }

  function forwardTouchCancelOnBackground(event: unknown) {
    externalTouchCancel?.(event);
    onTapCancel?.(event, tapInfo(event));
  }

  const bindTouchStart = !hasTapTarget && hasBackgroundTouchStart
    ? forwardTouchStartOnBackground
    : undefined;
  const bindTouchEnd = !hasTapTarget && hasBackgroundTouchEnd
    ? forwardTouchEndOnBackground
    : undefined;
  const bindTouchCancel = !hasTapTarget && hasBackgroundTouchCancel
    ? forwardTouchCancelOnBackground
    : undefined;

  const bindLayoutChange = hasHoverInteraction || externalLayoutChange
    ? (event: unknown) => {
      externalLayoutChange?.(event);
      if (!hasHoverInteraction) {
        return;
      }
      const detail = (event as {
        detail?: Record<string, unknown>;
      }).detail;
      if (
        typeof detail?.['left'] === 'number'
        && typeof detail['right'] === 'number'
        && typeof detail['top'] === 'number'
        && typeof detail['bottom'] === 'number'
      ) {
        hoverLayoutRef.current = {
          left: detail['left'],
          right: detail['right'],
          top: detail['top'],
          bottom: detail['bottom'],
        };
      }
    }
    : undefined;

  const bindGlobalMouseMove = hasHoverInteraction || externalGlobalMouseMove
    ? (event: unknown) => {
      externalGlobalMouseMove?.(event);
      const layout = hoverLayoutRef.current;
      if (!hasHoverInteraction || !layout) {
        return;
      }
      const mouseEvent = event as { x?: unknown; y?: unknown };
      const isInside = typeof mouseEvent.x === 'number'
        && typeof mouseEvent.y === 'number'
        && mouseEvent.x >= layout.left
        && mouseEvent.x <= layout.right
        && mouseEvent.y >= layout.top
        && mouseEvent.y <= layout.bottom;
      if (isInside === hoverActiveBackgroundRef.current) {
        return;
      }
      hoverActiveBackgroundRef.current = isInside;
      if (isInside) {
        onHoverStart?.(event);
        if (hasHoverTarget) {
          void runOnMainThread(startHoverAnimation)();
        }
      } else {
        onHoverEnd?.(event);
        if (hasHoverTarget) {
          void runOnMainThread(endHoverAnimation)();
        }
      }
    }
    : undefined;

  useEffect(() => {
    const bgGeneration = backgroundGenerationRef.current + 1;
    backgroundGenerationRef.current = bgGeneration;
    const hadAnimateTarget = hadAnimateTargetRef.current;
    const hasCurrentAnimate = hasTargetEntries(
      resolvedAnimate.target,
      resolvedAnimate.transitionEnd,
    );
    hadAnimateTargetRef.current = hasCurrentAnimate;

    if (
      !hasCurrentAnimate
      && !hasTapTarget
      && !hasHoverTarget
      && Object.keys(motionValues).length === 0
      && !hadAnimateTarget
    ) {
      return;
    }

    // Worklet hydration replaces MainThreadObject handles in captured objects.
    // Capture a fresh record so Lynx for Web doesn't mutate the memoized source.
    const motionValueBindings = { ...motionValues };
    const shouldAnimateTarget = resolvedInitialTarget !== false
      || hasMountedAnimationRef.current;
    hasMountedAnimationRef.current = true;
    const animateDefinition = animate;
    const hasAnimateDefinition = animateDefinition !== undefined;

    function updateMotionStyles(
      target: MotionTarget | undefined,
      tapTarget: MotionTarget | undefined,
      hoverTarget: MotionTarget | undefined,
      transitionEnd: MotionTransitionEnd | undefined,
      options: MotionTransition | undefined,
      startingValues: Record<string, unknown>,
      shouldAnimate: boolean,
    ) {
      'main thread';

      const notifyStart = hasStartCallback && animateDefinition !== undefined
        ? runOnBackground(reportStartOnBackground)
        : undefined;
      const notifyComplete =
        hasCompleteCallback && animateDefinition !== undefined
          ? runOnBackground(reportCompleteOnBackground)
          : undefined;

      const state = runtimeRef.current ??= createMotionRuntimeState();
      applyMotionTarget({
        state,
        element: elementRef.current,
        motionValues: motionValueBindings,
        target,
        tapTarget,
        hoverTarget,
        transitionEnd,
        transition: options,
        startingValues,
        shouldAnimate,
        hasAnimateDefinition,
        ...(notifyStart && animateDefinition !== undefined
          ? {
            onStart: () => {
              void notifyStart(animateDefinition);
            },
          }
          : {}),
        ...(notifyComplete && animateDefinition !== undefined
          ? {
            onComplete: () => {
              void notifyComplete(bgGeneration, animateDefinition);
            },
          }
          : {}),
      });
    }

    void runOnMainThread(updateMotionStyles)(
      resolvedAnimate.target,
      resolvedTap.target,
      resolvedHover.target,
      resolvedAnimate.transitionEnd,
      workletAnimateTransition,
      initialValues,
      shouldAnimateTarget,
    );

    function stopMotionStyles() {
      'main thread';
      stopMotionRuntime(runtimeRef.current, motionValueBindings);
    }

    return () => {
      backgroundGenerationRef.current += 1;
      void runOnMainThread(stopMotionStyles)();
    };
  }, [animationKey, styleKey]);

  const tapMotionValues = { ...motionValues };

  function serializeMainThreadTouchEvent(
    event: MainThread.TouchEvent,
  ): Record<string, unknown> {
    'main thread';
    const raw = event as unknown as Record<string, unknown>;
    return {
      type: raw['type'],
      timestamp: raw['timestamp'],
      detail: raw['detail'],
      touches: raw['touches'],
      changedTouches: raw['changedTouches'],
    };
  }

  function startTapAnimation(event: MainThread.TouchEvent) {
    'main thread';
    if (hasBackgroundTouchStart) {
      void runOnBackground(forwardTouchStartOnBackground)(
        serializeMainThreadTouchEvent(event),
      );
    }
    if (!hasTapTarget || whileTap === undefined) {
      return;
    }
    const notifyStart = hasStartCallback
      ? runOnBackground(reportStartOnBackground)
      : undefined;
    const notifyComplete = hasCompleteCallback
      ? runOnBackground(reportCompleteOnBackground)
      : undefined;

    const state = runtimeRef.current ??= createMotionRuntimeState();
    state.tapActive = true;
    const targetElement = elementRef.current ?? event.currentTarget;
    runInteractionAnimation({
      state,
      element: targetElement,
      motionValues: tapMotionValues,
      startingValues: initialValues,
      targetValues: (resolvedTap.target ?? {}) as Record<string, unknown>,
      ...(resolvedTap.transitionEnd
        ? { transitionEnd: resolvedTap.transitionEnd }
        : {}),
      transition: workletTapTransition,
      ...(notifyStart
        ? {
          onStart: () => {
            void notifyStart(whileTap);
          },
        }
        : {}),
      ...(notifyComplete
        ? {
          onComplete: () => {
            void notifyComplete(-1, whileTap);
          },
        }
        : {}),
    });
  }

  function finishTapAnimation(event: MainThread.TouchEvent) {
    'main thread';
    const state = runtimeRef.current;
    if (!hasTapTarget || !state?.tapActive) {
      return;
    }
    const notifyStart = hasStartCallback
      ? runOnBackground(reportStartOnBackground)
      : undefined;
    const notifyComplete = hasCompleteCallback
      ? runOnBackground(reportCompleteOnBackground)
      : undefined;

    state.tapActive = false;
    const restoreToHover = state.hoverActive && hasHoverTarget;
    const restingTarget = restoreToHover
      ? resolvedHover.target
      : resolvedAnimate.target;
    const restingTransition = restoreToHover
      ? workletHoverTransition
      : workletTapTransition;
    const restingTransitionEnd = restoreToHover
      ? resolvedHover.transitionEnd
      : resolvedAnimate.transitionEnd;
    const restingValues = resolveRestingValues(
      (resolvedTap.target ?? {}) as Record<string, unknown>,
      resolvedTap.transitionEnd,
      restingTarget,
      initialValues,
    );
    const restingDefinition: MotionDefinition =
      restoreToHover && whileHover !== undefined
        ? whileHover
        : (animate ?? (restingValues as MotionTarget));
    const targetElement = elementRef.current ?? event.currentTarget;

    runInteractionAnimation({
      state,
      element: targetElement,
      motionValues: tapMotionValues,
      startingValues: initialValues,
      targetValues: restingValues,
      ...(restingTransitionEnd ? { transitionEnd: restingTransitionEnd } : {}),
      transition: restingTransition,
      ...(notifyStart
        ? {
          onStart: () => {
            void notifyStart(restingDefinition);
          },
        }
        : {}),
      ...(notifyComplete
        ? {
          onComplete: () => {
            void notifyComplete(-1, restingDefinition);
          },
        }
        : {}),
    });
  }

  function endTapAnimation(event: MainThread.TouchEvent) {
    'main thread';
    if (hasBackgroundTouchEnd) {
      void runOnBackground(forwardTouchEndOnBackground)(
        serializeMainThreadTouchEvent(event),
      );
    }
    finishTapAnimation(event);
  }

  function cancelTapAnimation(event: MainThread.TouchEvent) {
    'main thread';
    if (hasBackgroundTouchCancel) {
      void runOnBackground(forwardTouchCancelOnBackground)(
        serializeMainThreadTouchEvent(event),
      );
    }
    finishTapAnimation(event);
  }

  function startHoverAnimation() {
    'main thread';
    if (!hasHoverTarget || !elementRef.current || whileHover === undefined) {
      return;
    }
    const notifyStart = hasStartCallback
      ? runOnBackground(reportStartOnBackground)
      : undefined;
    const notifyComplete = hasCompleteCallback
      ? runOnBackground(reportCompleteOnBackground)
      : undefined;

    const state = runtimeRef.current ??= createMotionRuntimeState();
    state.hoverActive = true;
    if (state.tapActive) {
      return;
    }

    runInteractionAnimation({
      state,
      element: elementRef.current,
      motionValues: tapMotionValues,
      startingValues: initialValues,
      targetValues: (resolvedHover.target ?? {}) as Record<string, unknown>,
      ...(resolvedHover.transitionEnd
        ? { transitionEnd: resolvedHover.transitionEnd }
        : {}),
      transition: workletHoverTransition,
      ...(notifyStart
        ? {
          onStart: () => {
            void notifyStart(whileHover);
          },
        }
        : {}),
      ...(notifyComplete
        ? {
          onComplete: () => {
            void notifyComplete(-1, whileHover);
          },
        }
        : {}),
    });
  }

  function endHoverAnimation() {
    'main thread';
    const state = runtimeRef.current;
    if (!hasHoverTarget || !elementRef.current || !state?.hoverActive) {
      return;
    }
    const notifyStart = hasStartCallback
      ? runOnBackground(reportStartOnBackground)
      : undefined;
    const notifyComplete = hasCompleteCallback
      ? runOnBackground(reportCompleteOnBackground)
      : undefined;

    state.hoverActive = false;
    if (state.tapActive) {
      return;
    }

    const restingValues = resolveRestingValues(
      (resolvedHover.target ?? {}) as Record<string, unknown>,
      resolvedHover.transitionEnd,
      resolvedAnimate.target,
      initialValues,
    );
    const restingDefinition: MotionDefinition = animate
      ?? (restingValues as MotionTarget);

    runInteractionAnimation({
      state,
      element: elementRef.current,
      motionValues: tapMotionValues,
      startingValues: initialValues,
      targetValues: restingValues,
      ...(resolvedAnimate.transitionEnd
        ? { transitionEnd: resolvedAnimate.transitionEnd }
        : {}),
      transition: workletHoverTransition,
      ...(notifyStart
        ? {
          onStart: () => {
            void notifyStart(restingDefinition);
          },
        }
        : {}),
      ...(notifyComplete
        ? {
          onComplete: () => {
            void notifyComplete(-1, restingDefinition);
          },
        }
        : {}),
    });
  }

  return {
    ...hostProps,
    style: initialStyle,
    'main-thread:ref': elementRef,
    ...(bindTouchStart ? { bindtouchstart: bindTouchStart } : {}),
    ...(bindTouchEnd ? { bindtouchend: bindTouchEnd } : {}),
    ...(bindTouchCancel ? { bindtouchcancel: bindTouchCancel } : {}),
    ...(bindLayoutChange ? { bindlayoutchange: bindLayoutChange } : {}),
    ...(bindGlobalMouseMove
      ? { 'global-bindmousemove': bindGlobalMouseMove }
      : {}),
    ...(hasTapTarget
      ? {
        'main-thread:bindtouchstart': startTapAnimation,
        'main-thread:bindtouchend': endTapAnimation,
        'main-thread:bindtouchcancel': cancelTapAnimation,
      }
      : {}),
  };
}

const MotionView: FunctionComponent<MotionViewProps> = ({
  children,
  ...props
}) => {
  const hostProps = useMotionHostProps(props);
  return <view {...(hostProps as IntrinsicElements['view'])}>{children}</view>;
};

const MotionText: FunctionComponent<MotionTextProps> = ({
  children,
  ...props
}) => {
  const hostProps = useMotionHostProps(props);
  return <text {...(hostProps as IntrinsicElements['text'])}>{children}</text>;
};

const MotionImage: FunctionComponent<MotionImageProps> = (props) => {
  const hostProps = useMotionHostProps(props);
  return <image {...(hostProps as IntrinsicElements['image'])} />;
};

function createMotionComponent<Props extends { style?: unknown }>(
  Component: ComponentType<Props>,
): FunctionComponent<MotionComponentProps<Props>> {
  const MotionComponent: FunctionComponent<MotionComponentProps<Props>> = (
    props,
  ) => {
    const hostProps = useMotionHostProps(props);
    return <Component {...(hostProps as Props)} />;
  };
  return MotionComponent;
}

/**
 * Declarative ReactLynx Motion components backed by main-thread `MotionValue` bindings.
 *
 * @public
 */
export const motion: MotionFactory = {
  view: MotionView,
  text: MotionText,
  image: MotionImage,
  create: createMotionComponent,
};
