// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The scroll offset the page writes for the scroll machine's.
//
// The machine's offsets have fractions. A browser that keeps whole pixels alone
// would round each write by itself, and a slow motion would then stand still
// for some frames and jump in others against its direction. So the value is
// rounded here: up while the offset grows, down while it shrinks, and to the
// nearest pixel at rest. The machine keeps the fraction.
//
// On a circular axis the offset goes back by the period at the seam. The
// direction is that of the shorter way there, so a step from just under the
// period to just over 0 is a growing offset.

/** One axis of a container: the machine's offset and what was written for it. */
export interface WrittenAxis {
  offset: number;
  written: number;
}

/** What to write for the machine's `offset`, `before` being the one last sent and `period` that of a circular axis. */
export function writtenOffset(
  offset: number,
  before: WrittenAxis,
  moving: boolean,
  fractions: boolean,
  period?: number,
): number {
  if (fractions) return offset;
  if (!moving) return Math.round(offset);
  let step = offset - before.offset;
  if (step === 0) return before.written;
  if (period !== undefined) step -= Math.round(step / period) * period;
  return step > 0 ? Math.ceil(offset) : Math.floor(offset);
}

let kept: boolean | undefined;

/** Whether this browser keeps the fraction of an offset, tried in `container` until a try has a box, and `false` before that. */
export function keepsFractions(container: ParentNode): boolean {
  if (kept !== undefined) return kept;
  const scroller = document.createElement('div');
  scroller.style.cssText =
    'position:absolute;overflow:scroll;width:9px;height:9px;visibility:hidden;contain:strict';
  const content = document.createElement('div');
  content.style.cssText = 'position:absolute;top:0;width:1px;height:99px';
  scroller.append(content);
  container.append(scroller);
  if (scroller.offsetHeight !== 0) {
    scroller.scrollTo({ left: 0, top: 0.5, behavior: 'instant' });
    kept = !Number.isInteger(scroller.scrollTop);
  }
  scroller.remove();
  return kept ?? false;
}
