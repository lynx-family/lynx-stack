// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Runs in the browser the `opacity` and `transform` animations the engine
// exports (`Document::composite_animations` of `web-core-engine`), as Web
// Animations on the elements the page draws: the ones on the engine's clock
// and the ones on a scroll or view progress timeline, as `SetAnimations`
// (`src/engine/animation.rs` has the choice).
//
// The contract. At start the page tells the engine `progressTimelines()`; an
// element with a progress timeline the browser lacks stays with the engine.
// So does one with a keyframe offset outside [0, 1] (a range keyframe
// outside its animation's range), which Web Animations has no form for.
//
// A flush carries one `NodeAnimations` for each node whose set changed: the
// whole set, in cascade order, times in the engine's milliseconds. An empty
// set says that the export ended. The applier calls `replace` for each entry
// after the other ops of the flush, in the same task, so no frame has neither
// or both. Nothing comes back: the engine keeps the model, fires the events,
// and wakes itself where an effect ends to send the next flush.
//
// What the ops must write for an exported node: with the set, `opacity` and
// `transform` as that flush computed them, and neither again until the next
// set; both as normal inline declarations, because an `!important` one wins
// over the animation and keeps it off the compositor; and on a box that is
// not a non-replaced inline, which has no transform. An element that
// replaces a node's element needs its set again.
//
// Time. The start times are on the clock of `document.timeline`, the page's
// `performance.now()`. Those in a flush are on the base of all times in
// messages, and `onPageClock` takes them to the page's.
// An animation gets an explicit start time and is never play-pending, so the
// first frame shows where it is by then, however late the message is.
// A flush that replaces a set mid-flight starts the new one at the engine's
// instant: what the screen showed in between is a step of twice the speed
// times that delay for a reversed linear transition.
//
// A finite effect is held after its end although the engine says otherwise,
// because the engine's inline value may be the animated one of the last
// flush; the flush after `expires_at` settles it.
//
// Each property of an effect is an animation of its own: they are composited
// apart, and creation order gives the cascade order. A script's animations
// (`element-animations.ts`) come after all of these in web-animations-1's
// composite order, so `onReplaced` lets them be created again after a set.

import { fromMessageTime } from '../shared/message-time.ts';

export interface ExportedKeyframe {
  offset: number;
  easing: string;
  value: string;
}

export interface ExportedTrack {
  property: 'opacity' | 'transform';
  keyframes: ExportedKeyframe[];
}

export interface ExportedTiming {
  duration: number | 'auto';
  delay: number;
  iterations: number;
  direction: PlaybackDirection;
  fill: Exclude<FillMode, 'auto'>;
  easing: string;
}

type Range = [start: string, end: string];

export type ExportedTimeline =
  | { type: 'running'; startTime: number }
  | { type: 'held'; localTime: number }
  | { type: 'scroll'; source: number; axis: 'x' | 'y'; range: Range }
  | {
    type: 'view';
    subject: number;
    axis: 'x' | 'y';
    inset: [start: number, end: number];
    range: Range;
  };

export interface ExportedEffect {
  timeline: ExportedTimeline;
  timing: ExportedTiming;
  tracks: ExportedTrack[];
}

export interface NodeAnimations {
  node: number;
  effects: ExportedEffect[];
}

/** A set as a flush has it, with its start times on the page's clock. */
export function onPageClock({ node, effects }: NodeAnimations): NodeAnimations {
  return {
    node,
    effects: effects.map((effect) => {
      const { timeline } = effect;
      return timeline.type === 'running'
        ? {
          ...effect,
          timeline: {
            type: 'running',
            startTime: fromMessageTime(timeline.startTime),
          },
        }
        : effect;
    }),
  };
}

export function progressTimelines(): { scroll: boolean; view: boolean } {
  return {
    scroll: 'ScrollTimeline' in globalThis,
    view: 'ViewTimeline' in globalThis,
  };
}

function heldAtEnd({ duration, iterations, fill }: ExportedTiming): FillMode {
  if (duration === 'auto' || duration * iterations === Infinity) return fill;
  return fill === 'none' || fill === 'forwards' ? 'forwards' : 'both';
}

export class ExportedAnimations {
  readonly #running = new Map<
    number,
    { element: Element; animations: Animation[] }
  >();
  readonly #elementOf: (node: number) => Element | undefined;
  readonly #onReplaced: ((element: Element) => void) | undefined;

  constructor(
    elementOf: (node: number) => Element | undefined,
    onReplaced?: (element: Element) => void,
  ) {
    this.#elementOf = elementOf;
    this.#onReplaced = onReplaced;
  }

  replace({ node, effects }: NodeAnimations): void {
    this.#cancel(node);
    const element = this.#elementOf(node);
    if (element === undefined || effects.length === 0) return;
    const animations = effects.flatMap((effect) =>
      effect.tracks.map(({ property, keyframes }) =>
        this.#start(
          element,
          keyframes.map(({ offset, easing, value }) => ({
            offset,
            easing,
            [property]: value,
          })),
          effect,
        )
      )
    );
    this.#running.set(node, { element, animations });
    this.#onReplaced?.(element);
  }

  afterFlush(): void {
    for (const [node, { element }] of this.#running) {
      if (!element.isConnected) this.#cancel(node);
    }
  }

  dispose(): void {
    for (const node of [...this.#running.keys()]) this.#cancel(node);
  }

  #cancel(node: number): void {
    for (const animation of this.#running.get(node)?.animations ?? []) {
      animation.cancel();
    }
    this.#running.delete(node);
  }

  #start(
    element: Element,
    keyframes: Keyframe[],
    { timeline, timing }: ExportedEffect,
  ): Animation {
    if (timeline.type === 'running' || timeline.type === 'held') {
      const running = timeline.type === 'running';
      const animation = new Animation(
        new KeyframeEffect(
          element,
          keyframes,
          running ? { ...timing, fill: heldAtEnd(timing) } : timing,
        ),
        document.timeline,
      );
      if (running) animation.startTime = timeline.startTime;
      else animation.currentTime = timeline.localTime;
      return animation;
    }
    const { axis, range } = timeline;
    const target = this.#elementOf(
      timeline.type === 'scroll' ? timeline.source : timeline.subject,
    );
    let progress: AnimationTimeline | null = null;
    if (target !== undefined) {
      progress = timeline.type === 'scroll'
        ? new ScrollTimeline({ source: target, axis })
        : new ViewTimeline({
          subject: target,
          axis,
          inset: timeline.inset.map((side) => CSS.px(side)),
        });
    }
    return element.animate(keyframes, {
      ...timing,
      timeline: progress,
      rangeStart: range[0],
      rangeEnd: range[1],
    });
  }
}
