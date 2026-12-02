// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { MotionValue } from 'motion-dom';

import type { MainThread } from '@lynx-js/types';

import type {
  MotionTarget,
  MotionTransition,
  MotionTransitionEnd,
} from './types.js';
import { ElementCompt } from '../polyfill/element.js';
import {
  animateMotionValue as createMotionValueAnimation,
  motionValue,
  styleEffect,
} from '../upstream/full.js';

interface StoppableAnimation {
  stop: () => void;
}

export interface MotionRuntimeState {
  animations: StoppableAnimation[];
  interactionAnimations: StoppableAnimation[];
  interactionValueKeys: Record<string, true>;
  animateTargetKeys: Record<string, true>;
  generatedValues: Record<string, MotionValue<string | number>>;
  styleCleanup: (() => void) | null;
  boundElement: MainThread.Element | null;
  hoverActive: boolean;
  tapActive: boolean;
  generation: number;
  interactionGeneration: number;
}

export function createMotionRuntimeState(): MotionRuntimeState {
  return {
    animations: [],
    interactionAnimations: [],
    interactionValueKeys: {},
    animateTargetKeys: {},
    generatedValues: {},
    styleCleanup: null,
    boundElement: null,
    hoverActive: false,
    tapActive: false,
    generation: 0,
    interactionGeneration: 0,
  };
}

function decodeWorkletTransition(
  transition: MotionTransition | undefined,
): MotionTransition {
  if (!transition) {
    return {};
  }

  let cloned: Record<string, unknown> | undefined;
  const source = transition as Record<string, unknown>;
  for (const key in source) {
    const entry = source[key];
    if (key === 'repeat' && entry === -1) {
      cloned ??= { ...source };
      cloned[key] = Number.POSITIVE_INFINITY;
    } else if (
      entry !== null
      && typeof entry === 'object'
      && !Array.isArray(entry)
      && (entry as Record<string, unknown>)['repeat'] === -1
    ) {
      cloned ??= { ...source };
      cloned[key] = {
        ...(entry as Record<string, unknown>),
        repeat: Number.POSITIVE_INFINITY,
      };
    }
  }

  return (cloned as MotionTransition | undefined) ?? transition;
}

function defaultInitialForKey(key: string): number | undefined {
  if (key.startsWith('scale') || key === 'opacity') {
    return 1;
  }
  if (
    key === 'x'
    || key === 'y'
    || key === 'z'
    || key.startsWith('translate')
    || key.startsWith('rotate')
    || key.startsWith('skew')
  ) {
    return 0;
  }
  return undefined;
}

function lastDefinedKeyframe(value: unknown): unknown {
  if (!Array.isArray(value)) {
    return value;
  }
  for (let index = value.length - 1; index >= 0; index--) {
    if (value[index] !== null && value[index] !== undefined) {
      return value[index];
    }
  }
  return undefined;
}

function markAnimationNonEnumerable(value: MotionValue<string | number>): void {
  if (
    value.animation
    && Object.prototype.propertyIsEnumerable.call(value, 'animation')
  ) {
    Object.defineProperty(value, 'animation', {
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }
}

function stopAnimations(
  state: MotionRuntimeState,
  motionValues: Record<string, MotionValue<string | number>>,
  includeMainAnimations: boolean,
): void {
  if (includeMainAnimations) {
    for (const animation of state.animations) {
      animation.stop();
    }
    state.animations = [];
  }
  for (const animation of state.interactionAnimations) {
    animation.stop();
  }
  state.interactionAnimations = [];
  for (const key in state.interactionValueKeys) {
    (state.generatedValues[key] ?? motionValues[key])?.stop();
  }
  state.interactionValueKeys = {};
}

function bindElementStyles(
  state: MotionRuntimeState,
  element: MainThread.Element,
  values: Record<string, MotionValue<string | number>>,
): void {
  state.styleCleanup?.();
  state.styleCleanup = null;
  state.boundElement = element;
  if (Object.keys(values).length > 0) {
    const domElement = new ElementCompt(element) as unknown as Element;
    state.styleCleanup = styleEffect(domElement, values);
  }
}

function ensureMotionValues(
  state: MotionRuntimeState,
  motionValues: Record<string, MotionValue<string | number>>,
  startingValues: Record<string, unknown>,
  definitions: Array<{
    values: Record<string, unknown> | undefined;
    isInteraction: boolean;
  }>,
): Record<string, MotionValue<string | number>> {
  const values: Record<string, MotionValue<string | number>> = {
    ...motionValues,
  };
  for (const key in state.generatedValues) {
    values[key] ??= state.generatedValues[key]!;
  }

  for (const definition of definitions) {
    const targetValues = definition.values;
    if (!targetValues) {
      continue;
    }
    for (const key in targetValues) {
      if (values[key]) {
        continue;
      }
      const targetValue = targetValues[key];
      const firstTarget = Array.isArray(targetValue)
        ? (targetValue as unknown[]).find(
          item => item !== null && item !== undefined,
        )
        : targetValue;
      let resolvedInitial = startingValues[key];
      if (
        resolvedInitial === undefined
        && !definition.isInteraction
        && Array.isArray(targetValue)
      ) {
        resolvedInitial = firstTarget;
      }
      if (resolvedInitial === undefined) {
        resolvedInitial = defaultInitialForKey(key) ?? firstTarget;
      }
      if (
        typeof resolvedInitial !== 'string'
        && typeof resolvedInitial !== 'number'
      ) {
        continue;
      }
      const created = motionValue(resolvedInitial);
      state.generatedValues[key] = created;
      values[key] = created;
    }
  }

  return values;
}

function applyTransitionEndValues(
  state: MotionRuntimeState,
  element: MainThread.Element,
  values: Record<string, MotionValue<string | number>>,
  transitionEnd: MotionTransitionEnd | undefined,
): void {
  if (!transitionEnd) {
    return;
  }

  let addedNewKey = false;
  for (const key in transitionEnd) {
    const finalValue = transitionEnd[key];
    if (finalValue === undefined) {
      continue;
    }
    const existing = values[key];
    if (existing) {
      existing.set(finalValue);
    } else {
      const created = motionValue<string | number>(finalValue);
      state.generatedValues[key] = created;
      values[key] = created;
      addedNewKey = true;
    }
  }

  if (addedNewKey) {
    bindElementStyles(state, element, values);
  }
}

export interface ApplyMotionTargetParams {
  state: MotionRuntimeState;
  element: MainThread.Element | null;
  motionValues: Record<string, MotionValue<string | number>>;
  target: MotionTarget | undefined;
  tapTarget: MotionTarget | undefined;
  hoverTarget: MotionTarget | undefined;
  transitionEnd: MotionTransitionEnd | undefined;
  transition: MotionTransition | undefined;
  startingValues: Record<string, unknown>;
  shouldAnimate: boolean;
  hasAnimateDefinition: boolean;
  onStart?: () => void;
  onComplete?: () => void;
}

export function applyMotionTarget(params: ApplyMotionTargetParams): void {
  const {
    state,
    element,
    motionValues,
    target,
    tapTarget,
    hoverTarget,
    transitionEnd,
    transition,
    startingValues,
    shouldAnimate,
    hasAnimateDefinition,
    onStart,
    onComplete,
  } = params;

  stopAnimations(state, motionValues, true);
  state.interactionGeneration += 1;
  const generation = state.generation + 1;
  state.generation = generation;

  if (!element) {
    state.styleCleanup?.();
    state.styleCleanup = null;
    state.boundElement = null;
    return;
  }

  const resolvedOptions = decodeWorkletTransition(transition);
  const targetValues = (target ?? {}) as Record<string, unknown>;
  const animationTargetValues: Record<string, unknown> = {};

  for (const key in state.animateTargetKeys) {
    if (!(key in targetValues)) {
      if (startingValues[key] === undefined) {
        const retained = state.generatedValues[key];
        if (retained) {
          retained.stop();
          const snapshot = motionValue(retained.get());
          state.generatedValues[key] = snapshot;
        }
      } else if (!(key in motionValues)) {
        animationTargetValues[key] = startingValues[key];
      }
    }
  }

  state.animateTargetKeys = {};
  for (const key in targetValues) {
    state.animateTargetKeys[key] = true;
    animationTargetValues[key] = targetValues[key];
  }

  const values = ensureMotionValues(state, motionValues, startingValues, [
    { values: animationTargetValues, isInteraction: false },
    {
      values: tapTarget as Record<string, unknown> | undefined,
      isInteraction: true,
    },
    {
      values: hoverTarget as Record<string, unknown> | undefined,
      isInteraction: true,
    },
  ]);

  bindElementStyles(state, element, values);

  if (!shouldAnimate) {
    for (const key in animationTargetValues) {
      const finalValue = lastDefinedKeyframe(animationTargetValues[key]);
      const value = values[key];
      if (
        value
        && (typeof finalValue === 'string' || typeof finalValue === 'number')
      ) {
        value.jump(finalValue);
      }
    }
    applyTransitionEndValues(state, element, values, transitionEnd);
    return;
  }

  const completionPromises: Promise<void>[] = [];
  for (const key in animationTargetValues) {
    const value = values[key];
    const targetValue = animationTargetValues[key];
    if (value && targetValue !== undefined) {
      completionPromises.push(
        value.start(
          createMotionValueAnimation(
            key,
            value,
            targetValue as never,
            resolvedOptions as never,
          ),
        ),
      );
      markAnimationNonEnumerable(value);
      if (value.animation) {
        state.animations.push(value.animation);
      }
    }
  }

  const hasTransitionEndOnly = completionPromises.length === 0
    && transitionEnd !== undefined
    && Object.keys(transitionEnd).length > 0;

  if (hasTransitionEndOnly) {
    applyTransitionEndValues(state, element, values, transitionEnd);
    if (hasAnimateDefinition) {
      onStart?.();
      onComplete?.();
    }
    return;
  }

  if (completionPromises.length > 0 && hasAnimateDefinition) {
    onStart?.();
    void Promise.all(completionPromises).then(() => {
      if (state.generation !== generation) {
        return;
      }
      applyTransitionEndValues(state, element, values, transitionEnd);
      onComplete?.();
    });
  }
}

export interface RunInteractionAnimationParams {
  state: MotionRuntimeState;
  element: MainThread.Element | null;
  motionValues: Record<string, MotionValue<string | number>>;
  startingValues: Record<string, unknown>;
  targetValues: Record<string, unknown>;
  transitionEnd?: MotionTransitionEnd;
  transition: MotionTransition | undefined;
  onStart?: () => void;
  onComplete?: () => void;
}

export function runInteractionAnimation(
  params: RunInteractionAnimationParams,
): void {
  const {
    state,
    element,
    motionValues,
    startingValues,
    targetValues,
    transitionEnd,
    transition,
    onStart,
    onComplete,
  } = params;

  if (!element) {
    return;
  }

  stopAnimations(state, motionValues, true);
  const interactionGeneration = state.interactionGeneration + 1;
  state.interactionGeneration = interactionGeneration;

  const resolvedOptions = decodeWorkletTransition(transition);
  const values = ensureMotionValues(state, motionValues, startingValues, [
    { values: targetValues, isInteraction: true },
  ]);

  if (!state.styleCleanup || state.boundElement !== element) {
    bindElementStyles(state, element, values);
  }

  const completionPromises: Promise<void>[] = [];
  for (const key in targetValues) {
    const value = values[key];
    const targetValue = targetValues[key];
    if (value && targetValue !== undefined) {
      completionPromises.push(
        value.start(
          createMotionValueAnimation(
            key,
            value,
            targetValue as never,
            resolvedOptions as never,
          ),
        ),
      );
      markAnimationNonEnumerable(value);
      if (value.animation) {
        state.interactionAnimations.push(value.animation);
      }
      state.interactionValueKeys[key] = true;
    }
  }

  const hasTransitionEndOnly = completionPromises.length === 0
    && transitionEnd !== undefined
    && Object.keys(transitionEnd).length > 0;

  if (hasTransitionEndOnly) {
    applyTransitionEndValues(state, element, values, transitionEnd);
    onStart?.();
    onComplete?.();
    return;
  }

  if (completionPromises.length > 0) {
    onStart?.();
    void Promise.all(completionPromises).then(() => {
      if (state.interactionGeneration !== interactionGeneration) {
        return;
      }
      applyTransitionEndValues(state, element, values, transitionEnd);
      onComplete?.();
    });
  }
}

export function resolveRestingValues(
  interactionKeysSource: Record<string, unknown>,
  interactionTransitionEnd: MotionTransitionEnd | undefined,
  restingTarget: MotionTarget | undefined,
  startingValues: Record<string, unknown>,
): Record<string, unknown> {
  const animateValues = restingTarget as Record<string, unknown> | undefined;
  const restingValues: Record<string, unknown> = {};
  const keys = new Set([
    ...Object.keys(interactionKeysSource),
    ...Object.keys(interactionTransitionEnd ?? {}),
  ]);

  for (const key of keys) {
    let restingValue = lastDefinedKeyframe(
      animateValues?.[key] ?? startingValues[key],
    );
    if (restingValue === undefined) {
      restingValue = defaultInitialForKey(key) ?? 0;
    }
    restingValues[key] = restingValue;
  }

  return restingValues;
}

export function stopMotionRuntime(
  state: MotionRuntimeState | null,
  motionValues: Record<string, MotionValue<string | number>>,
): void {
  if (!state) {
    return;
  }
  state.generation += 1;
  state.interactionGeneration += 1;
  stopAnimations(state, motionValues, true);
  for (const key in state.generatedValues) {
    state.generatedValues[key]?.stop();
  }
  state.styleCleanup?.();
  state.styleCleanup = null;
  state.boundElement = null;
}
