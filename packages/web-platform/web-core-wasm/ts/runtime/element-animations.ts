// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The animations a card starts with `Element.animate()`, run by the browser's
// Web Animations API on the element the main thread draws.
//
// The engine owns the ids and has already refused what the standard
// refuses, so what arrives here is a call to make and later operations on
// what it made. The engine's own animation driver never hears of these: an
// animation's values override the inline styles the engine sends. They
// override its CSS animations and transitions too, which run on the same
// element (`exported-animations.ts`); the browser orders all of them by their
// creation, so `raise` makes an element's animations again, after a set that
// has just been replaced: the same effect, at the same time, in the same state.
//
// An `Animation` keeps its element alive, and a card may never let go of its
// id. So after each flush an animation whose element has left the page is
// cancelled and dropped, as the engine's document drops the animations of a
// node that is gone.

import type { AnimateMessage, ControlAnimationMessage } from './protocol.ts';

export class ElementAnimations {
  readonly #running = new Map<
    number,
    { element: HTMLElement; animation: Animation }
  >();
  /** Every animation a script started, also one whose id was let go: it may still fill. */
  readonly #started = new WeakSet<Animation>();
  /** Every element of those: on any other, `getAnimations()` would compute styles to find none of them. */
  readonly #animated = new WeakSet<Element>();

  animate(
    element: HTMLElement | undefined,
    { id, keyframes, timing }: AnimateMessage,
  ): void {
    if (element === undefined) return;
    const animation = element.animate(
      keyframes,
      timing as KeyframeAnimationOptions,
    );
    this.#started.add(animation);
    this.#animated.add(element);
    this.#running.set(id, { element, animation });
  }

  control({ id, operation }: ControlAnimationMessage): void {
    const animation = this.#running.get(id)?.animation;
    if (operation === 'cancel' || operation === 'release') {
      this.#running.delete(id);
    }
    if (operation !== 'release') animation?.[operation]();
  }

  /** Creates the script's animations of `element` again, so that they come after every other in its effect stack. */
  raise(element: Element): void {
    if (!this.#animated.has(element)) return;
    for (const animation of element.getAnimations()) {
      if (!this.#started.has(animation)) continue;
      const { effect, startTime, currentTime, playState, timeline } = animation;
      const raised = new Animation(null, timeline);
      raised.effect = effect;
      if (playState !== 'paused' && startTime !== null) {
        raised.startTime = startTime;
      } else raised.currentTime = currentTime;
      if (playState === 'running' && startTime === null) raised.play();
      this.#started.add(raised);
      for (const running of this.#running.values()) {
        if (running.animation === animation) running.animation = raised;
      }
    }
  }

  afterFlush(): void {
    for (const [id, { element, animation }] of this.#running) {
      if (element.isConnected) continue;
      animation.cancel();
      this.#running.delete(id);
    }
  }

  dispose(): void {
    for (const { animation } of this.#running.values()) animation.cancel();
    this.#running.clear();
  }
}
