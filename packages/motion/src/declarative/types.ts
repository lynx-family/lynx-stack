// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type {
  AnimationOptions,
  DOMKeyframesDefinition,
  MotionValue,
} from 'motion-dom';

import type { ComponentType, FunctionComponent } from '@lynx-js/react';
import type { CSSProperties, IntrinsicElements } from '@lynx-js/types';

/**
 * Scalar or live `MotionValue` value accepted by declarative Motion styles.
 *
 * @public
 */
export type MotionStyleValue =
  | string
  | number
  | MotionValue<string>
  | MotionValue<number>
  | MotionValue<string | number>
  | null
  | undefined;

/**
 * Styles accepted by declarative Motion components, including CSS custom
 * properties, transform shorthands, and live `MotionValue` handles.
 *
 * @public
 */
export type MotionStyle =
  & {
    [Key in keyof CSSProperties]?:
      | CSSProperties[Key]
      | MotionValue<string>
      | MotionValue<number>
      | MotionValue<string | number>;
  }
  & Partial<Record<`--${string}`, MotionStyleValue>>
  & {
    transformPerspective?: MotionStyleValue;
    x?: MotionStyleValue;
    y?: MotionStyleValue;
    z?: MotionStyleValue;
    translateX?: MotionStyleValue;
    translateY?: MotionStyleValue;
    translateZ?: MotionStyleValue;
    scale?: MotionStyleValue;
    scaleX?: MotionStyleValue;
    scaleY?: MotionStyleValue;
    scaleZ?: MotionStyleValue;
    rotate?: MotionStyleValue;
    rotateX?: MotionStyleValue;
    rotateY?: MotionStyleValue;
    rotateZ?: MotionStyleValue;
    skew?: MotionStyleValue;
    skewX?: MotionStyleValue;
    skewY?: MotionStyleValue;
  };

/**
 * Transition options passed to Motion's animation engine.
 *
 * @public
 */
export type MotionTransition = AnimationOptions;

/**
 * Static style values applied immediately after a target animation finishes.
 *
 * @public
 */
export type MotionTransitionEnd = Record<string, string | number>;

/**
 * Animatable style target for a declarative Motion component.
 *
 * @public
 */
export type MotionTarget = DOMKeyframesDefinition & {
  /** Target-specific transition options overriding the component `transition` prop. */
  transition?: MotionTransition;
  /** Non-animated values applied once the target animation completes. */
  transitionEnd?: MotionTransitionEnd;
};

/**
 * A declarative target object, variant label, or list of variant labels merged left-to-right.
 *
 * @public
 */
export type MotionDefinition = MotionTarget | string | string[];

/**
 * Named target map referenced by `initial`, `animate`, `whileTap`, or `whileHover`.
 * Function variants are resolved on the background thread with `custom`.
 *
 * @public
 */
export type MotionVariants = Record<
  string,
  MotionTarget | ((custom: unknown) => MotionTarget)
>;

/**
 * Pointer coordinates reported to declarative tap callbacks.
 *
 * @public
 */
export interface MotionTapInfo {
  /** Coordinates of the touch or pointer event. */
  point: { x: number; y: number };
}

/**
 * Motion-specific props shared by all declarative Motion components.
 *
 * @public
 */
export interface MotionProps {
  /**
   * Values rendered before the first animation starts, or `false` to start
   * directly at `animate` without running a mount animation.
   */
  initial?: MotionDefinition | false;
  /** Values animated whenever this target changes. */
  animate?: MotionDefinition;
  /** Values animated while the element is being pressed. */
  whileTap?: MotionDefinition;
  /** Values animated while a mouse-capable client hovers the element. */
  whileHover?: MotionDefinition;
  /** Called when a press starts. */
  onTapStart?: (event: unknown, info: MotionTapInfo) => void;
  /** Called when a press ends successfully. */
  onTap?: (event: unknown, info: MotionTapInfo) => void;
  /** Called when a press is cancelled. */
  onTapCancel?: (event: unknown, info: MotionTapInfo) => void;
  /** Called when hover starts on a mouse-capable client. */
  onHoverStart?: (event: unknown) => void;
  /** Called when hover ends on a mouse-capable client. */
  onHoverEnd?: (event: unknown) => void;
  /** Called when a declarative target starts animating. */
  onAnimationStart?: (definition: MotionDefinition) => void;
  /** Called after a declarative target finishes animating without interruption. */
  onAnimationComplete?: (definition: MotionDefinition) => void;
  /** Named targets referenced by declarative definition props. */
  variants?: MotionVariants;
  /** Argument passed to function variants. */
  custom?: unknown;
  /** Default options used when animating targets on this component. */
  transition?: MotionTransition;
  /** Static styles and live `MotionValue` bindings. */
  style?: MotionStyle | string;
}

/**
 * Props of a host or custom component enhanced with declarative `MotionProps`.
 *
 * @public
 */
export type MotionComponentProps<Props> =
  & Omit<
    Props,
    keyof MotionProps | 'main-thread:ref'
  >
  & MotionProps;

/**
 * Props accepted by `motion.view`.
 *
 * @public
 */
export type MotionViewProps = MotionComponentProps<IntrinsicElements['view']>;

/**
 * Props accepted by `motion.text`.
 *
 * @public
 */
export type MotionTextProps = MotionComponentProps<IntrinsicElements['text']>;

/**
 * Props accepted by `motion.image`.
 *
 * @public
 */
export type MotionImageProps = MotionComponentProps<IntrinsicElements['image']>;

/**
 * Declarative ReactLynx Motion component namespace and custom component wrapper.
 *
 * @public
 */
export interface MotionFactory {
  /** Animated `<view>` component. */
  view: FunctionComponent<MotionViewProps>;
  /** Animated `<text>` component. */
  text: FunctionComponent<MotionTextProps>;
  /** Animated `<image>` component. */
  image: FunctionComponent<MotionImageProps>;
  /** Wrap a custom component that forwards host props and `main-thread:ref`. */
  create<Props extends { style?: unknown }>(
    Component: ComponentType<Props>,
  ): FunctionComponent<MotionComponentProps<Props>>;
}
