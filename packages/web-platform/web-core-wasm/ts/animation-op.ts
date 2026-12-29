// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Reads the record of `SetAnimations` (`src/ops/animation.rs` writes it,
// `docs/ui-ops.md` "Animations" has the table): the effects of one node in
// cascade order, none where the export ended. A file of its own because it is
// the one op with a grammar; the other ops are read where they are named.

import type {
  ExportedEffect,
  ExportedTimeline,
  ExportedTrack,
} from './runtime/exported-animations.ts';

const RUNNING = 0;
const HELD = 1;
const SCROLL = 2;
const VIEW = 3;

const halves = new Uint32Array(2);
const whole = new Float64Array(halves.buffer);

/** The effects from word `at` on, or nothing where they run past `end` or name an unknown timeline. */
export function readAnimations(
  words: Uint32Array,
  at: number,
  end: number,
  string: (index: number) => string,
): ExportedEffect[] | undefined {
  let short = false;
  const word = (): number => {
    if (at >= end) short = true;
    at += 1;
    return short ? 0 : words[at - 1]!;
  };
  const text = (): string => {
    const index = word();
    return short ? '' : string(index);
  };
  const double = (): number => {
    halves[0] = word();
    halves[1] = word();
    return whole[0]!;
  };
  const list = <T>(item: () => T): T[] => {
    const items: T[] = [];
    for (let left = word(); left > 0 && !short; left -= 1) items.push(item());
    return items;
  };
  const timeline = (): ExportedTimeline | undefined => {
    switch (word()) {
      case RUNNING:
        return { type: 'running', startTime: double() };
      case HELD:
        return { type: 'held', localTime: double() };
      case SCROLL:
        return {
          type: 'scroll',
          source: word(),
          axis: text() as 'x' | 'y',
          range: [text(), text()],
        };
      case VIEW:
        return {
          type: 'view',
          subject: word(),
          axis: text() as 'x' | 'y',
          inset: [double(), double()],
          range: [text(), text()],
        };
      default:
        return undefined;
    }
  };
  const effects = list((): ExportedEffect | undefined => {
    const on = timeline();
    if (on === undefined) {
      short = true;
      return undefined;
    }
    const duration = double();
    return {
      timeline: on,
      timing: {
        duration: duration < 0 ? 'auto' : duration,
        delay: double(),
        iterations: double(),
        direction: text() as PlaybackDirection,
        fill: text() as Exclude<FillMode, 'auto'>,
        easing: text(),
      },
      tracks: list(() => ({
        property: text() as ExportedTrack['property'],
        keyframes: list(() => ({
          offset: double(),
          easing: text(),
          value: text(),
        })),
      })),
    };
  });
  return short ? undefined : effects.filter((effect) => effect !== undefined);
}
