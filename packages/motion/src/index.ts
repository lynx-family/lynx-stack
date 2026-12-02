// Copyright 2025 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
export {
  animate,
  stagger,
  motionValue,
  spring,
  springValue,
  mix,
  progress,
  mapValue,
  clamp,
  transformValue,
  styleEffect,
  useMotionValueRefEvent,
} from './animation/index.js';

export { useMotionValueRef } from './hooks/useMotionValueRef.js';

export type { MotionValue } from 'motion-dom';

export { motion } from './declarative/motion.js';
export type {
  MotionComponentProps,
  MotionDefinition,
  MotionFactory,
  MotionImageProps,
  MotionProps,
  MotionStyle,
  MotionStyleValue,
  MotionTapInfo,
  MotionTarget,
  MotionTextProps,
  MotionTransition,
  MotionTransitionEnd,
  MotionVariants,
  MotionViewProps,
} from './declarative/types.js';
export { useMotionValue } from './hooks/useMotionValue.js';
export {
  useMotionTemplate,
  useSpring,
  useTransform,
} from './hooks/useMotionTransforms.js';
export type { MotionTransformOptions } from './hooks/useMotionTransforms.js';
export { useScroll } from './hooks/useScroll.js';
export type {
  MainThreadScrollEvent,
  ScrollMotionValues,
} from './hooks/useScroll.js';
