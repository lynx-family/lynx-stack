// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The snap positions of one axis, and which of them a scroll ends on
// (css-scroll-snap-1): functions over the numbers the document computed.
//
// Two ways to choose (§6.2): a scroll with an intended end position settles on
// the position nearest to that end, and one with an intended direction does too,
// except that it does not go back to where it started or behind it while a
// position lies further in its direction. Neither passes an area with
// `scroll-snap-stop: always`. The specification leaves the range of `proximity`
// to the user agent: a third of the scrollport, as in Blink.
//
// A scroll container of the page can hold an offset that differs from the
// position by less than a pixel, so a start that close to a position counts as
// standing on it.
//
// The direction of a scroll is the sign of the way from its start to its end. A
// sequence of steps that returns to its start leaves the rounding of its sums
// there, so a way shorter than a hundredth of a pixel is no direction, and the
// scroll settles on the nearest position.
//
// A circular axis's positions repeat every period, and are given within one. The
// choice moves the query into one period and searches it and its two neighbours,
// so its work does not depend on how far the offset is.

import { clamp } from './area.ts';

const PROXIMITY_RATIO = 1 / 3;

const SNAPPED_TOLERANCE = 0.5;

const DIRECTION_TOLERANCE = 0.01;

/** The offsets from `min` to `max` are snapped; `stop` for `scroll-snap-stop: always`. */
export interface SnapPoint {
  readonly min: number;
  readonly max: number;
  readonly stop: boolean;
}

export interface SnapTable {
  readonly points: readonly SnapPoint[];
  readonly period: number | undefined;
  readonly mandatory: boolean;
}

function distance({ min, max }: SnapPoint, offset: number): number {
  return Math.max(min - offset, offset - max, 0);
}

function nearest({ min, max }: SnapPoint, offset: number): number {
  return clamp(offset, min, max);
}

/** The points of the period `value` is in and of the two beside it. */
export function copiesAround(
  { points, period }: SnapTable,
  value: number,
): readonly SnapPoint[] {
  if (period === undefined || !Number.isFinite(period) || period <= 0) {
    return points;
  }
  const base = Math.floor(value / period) * period;
  return [-1, 0, 1].flatMap((k) => {
    const shift = base + k * period;
    return points.map(({ min, max, stop }) => ({
      min: min + shift,
      max: max + shift,
      stop,
    }));
  });
}

/** The first of `offsets` a scroll comes to that goes forward, or backward. */
function first(
  offsets: readonly number[],
  forward: boolean,
): number | undefined {
  let found: number | undefined;
  for (const at of offsets) {
    if (found === undefined || (forward ? at < found : at > found)) found = at;
  }
  return found;
}

/** The first position with `stop` strictly between `from` and `to`. */
export function stopBetween(
  table: SnapTable,
  from: number,
  to: number,
): number | undefined {
  const stops = copiesAround(table, from).filter(({ stop }) => stop);
  return to > from
    ? first(
      stops.map(({ min }) => min).filter((at) => at > from && at < to),
      true,
    )
    : first(
      stops.map(({ max }) => max).filter((at) => at < from && at > to),
      false,
    );
}

function nextAfter(
  table: SnapTable,
  from: number,
  forward: boolean,
): number | undefined {
  const copies = copiesAround(table, from);
  return forward
    ? first(copies.map(({ min }) => min).filter((at) => at > from), true)
    : first(copies.map(({ max }) => max).filter((at) => at < from), false);
}

/** `offset`, or the position it counts as standing on. */
function seated(table: SnapTable, offset: number): number {
  const on = copiesAround(table, offset).find((point) =>
    distance(point, offset) <= SNAPPED_TOLERANCE
  );
  return on === undefined ? offset : nearest(on, offset);
}

function admitPosition(
  { mandatory }: SnapTable,
  end: number,
  position: number,
  extent: number,
): number {
  return mandatory || Math.abs(position - end) <= extent * PROXIMITY_RATIO
    ? position
    : end;
}

/** Where a scroll from `start` with the intended end `end` comes to rest; `extent` is the scrollport's. */
export function settle(
  table: SnapTable,
  start: number,
  end: number,
  extent: number,
): number {
  const stop = stopBetween(table, seated(table, start), end);
  if (stop !== undefined) return stop;
  let chosen: SnapPoint | undefined;
  for (const point of copiesAround(table, end)) {
    if (chosen === undefined || distance(point, end) < distance(chosen, end)) {
      chosen = point;
    }
  }
  return chosen === undefined
    ? end
    : admitPosition(table, end, nearest(chosen, end), extent);
}

/** Where a scroll from `start` to `end` that only had a direction comes to rest. */
export function settleDirected(
  table: SnapTable,
  start: number,
  end: number,
  extent: number,
): number {
  const settled = settle(table, start, end, extent);
  const forward = end - start > DIRECTION_TOLERANCE;
  const backward = end - start < -DIRECTION_TOLERANCE;
  const from = seated(table, start);
  if (!((forward && settled <= from) || (backward && settled >= from))) {
    return settled;
  }
  const next = nextAfter(table, from, forward);
  return next === undefined ? settled : admitPosition(table, end, next, extent);
}
