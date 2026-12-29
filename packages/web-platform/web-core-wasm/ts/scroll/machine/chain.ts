// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Which of the nested scroll containers takes a scroll, and in which order.
//
// A scroll starts at a container and what that one cannot take goes to the next
// one. The machine cannot walk a tree, so the caller names the containers over
// the target, nearest first, when a press or a wheel event starts. The list
// stays with the press and with the fling it leaves. What each listed container
// can take is read again at every step, and one that is no scroll container any
// more is skipped.
//
// css-overscroll-1 decides first how far the chain reaches: a container whose
// `overscroll-behavior` is anything but `auto` on an axis is the last one on it,
// `none` as well as `contain`, because there is no boundary effect to tell them
// apart. `scroll-capture`, the engine's own extension, then only changes the
// order within that reach: `nearest` puts a container right after the one above
// it, which moves a folding header before the list under it. The order is read
// per axis and per step, from the sign of the step, and an axis whose order
// differs from the other's is walked on its own.
//
// A container that the user cannot scroll (`overflow: hidden`) still ends the
// chain where its `overscroll-behavior` says so, but takes nothing. So a chain
// starts at the first container over the target that either takes a scroll or
// ends the chain on an axis.
//
// A container claims an axis when the user can scroll it there and it has a
// range, or when its `overscroll-behavior` ends the chain there. What no
// container over a target claims is the page's around the view, for a wheel as
// for a finger, whose axes the runtime tells the browser.

import {
  type Axis,
  minus,
  plus,
  same,
  type ScrollArea,
  type ScrollAxes,
  type ScrollCapture,
  takesScroll,
  type Vector,
  ZERO,
} from './area.ts';

/** A listed container that still is one: its place in the list and its box. */
export interface Link {
  readonly index: number;
  readonly area: ScrollArea;
}

/** Whether a container with `capture` lets the one above it take `step` first. */
export function defers(capture: ScrollCapture, step: number): boolean {
  switch (capture) {
    case 'auto':
      return false;
    case 'nearest':
      return step !== 0;
    case 'nearest-forward':
      return step > 0;
    case 'nearest-backward':
      return step < 0;
  }
}

/** The places of `links` in the order in which they take `step`. */
export function chainOrder(
  links: readonly ScrollArea[],
  axis: Axis,
  step: number,
): number[] {
  const order: number[] = [];
  for (let index = links.length - 1; index >= 0; index -= 1) {
    const above = index + 1;
    const capture = links[index]!.capture[axis];
    const at = above < links.length && defers(capture, step)
      ? order.indexOf(above) + 1
      : 0;
    order.splice(at, 0, index);
  }
  return order;
}

/** How many of `links` a scroll along `axis` can come to. */
function chainReach(links: readonly ScrollArea[], axis: Axis): number {
  const last = links.findIndex(({ chains }) => !chains[axis]);
  return last === -1 ? links.length : last + 1;
}

/** Offers `delta` to `links` in turn; `scroll` answers what one took of its part. The answer is what they took in all. */
export function driveChain(
  links: readonly ScrollArea[],
  delta: Vector,
  scroll: (index: number, admitted: Vector) => Vector,
): Vector {
  const reachX = chainReach(links, 'x');
  const reachY = chainReach(links, 'y');
  let consumed = ZERO;
  const walk = (order: readonly number[], step: Vector): void => {
    let remaining = step;
    for (const index of order) {
      const { userScrollable } = links[index]!;
      const admitted = {
        x: userScrollable.x && index < reachX ? remaining.x : 0,
        y: userScrollable.y && index < reachY ? remaining.y : 0,
      };
      if (same(admitted, ZERO)) continue;
      const absorbed = scroll(index, admitted);
      consumed = plus(consumed, absorbed);
      remaining = minus(remaining, absorbed);
      if (same(remaining, ZERO)) break;
    }
  };
  const orderX = chainOrder(links, 'x', delta.x);
  const orderY = chainOrder(links, 'y', delta.y);
  if (orderX.every((index, at) => index === orderY[at])) {
    walk(orderX, delta);
  } else {
    walk(orderX, { x: delta.x, y: 0 });
    walk(orderY, { x: 0, y: delta.y });
  }
  return consumed;
}

export function claimedAxes(links: readonly Link[]): ScrollAxes {
  const claims = (axis: Axis): boolean =>
    links.some(({ area }) => takesScroll(area)[axis] || !area.chains[axis]);
  return { x: claims('x'), y: claims('y') };
}

/** The place in the list at which a scroll along `axes` starts. */
export function chainStart(
  links: readonly Link[],
  axes: ScrollAxes,
): number | undefined {
  let open = axes;
  let start: number | undefined;
  for (const { index, area: { userScrollable, chains } } of links) {
    if ((userScrollable.x && open.x) || (userScrollable.y && open.y)) {
      return start ?? index;
    }
    if (!chains.x || !chains.y) {
      start ??= index;
      open = { x: open.x && chains.x, y: open.y && chains.y };
    }
  }
  return undefined;
}

/** The place of the first container that can move along `axis`. */
export function chainTaker(
  links: readonly Link[],
  axis: Axis,
): number | undefined {
  for (const { index, area } of links) {
    if (takesScroll(area)[axis]) return index;
    if (!area.chains[axis]) return undefined;
  }
  return undefined;
}
