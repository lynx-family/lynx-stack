// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The box a scroll container scrolls in: its two sizes, what each axis lets a
// user do, and the arithmetic of its offsets.
//
// An offset is admitted into the range of a box: clamped, or taken into the
// period of a circular axis, which has no boundary. An offset outside of the
// range cannot be shown by a real scroll container, so there is no stretch.
//
// The document in the engine's Worker computes the same box from live layout and
// admits an offset by the same rules, in Rust and in 32-bit floats. The end of
// the range is its number, so `maxOffset` rounds to 32 bits: what the document sends,
// a request's target or a snap position, is clamped to that end, and an end
// that differs in the last digits would leave a container that stands at its end
// with a way to go. Nothing else here is rounded.

export type Axis = 'x' | 'y';

export const AXES: readonly Axis[] = ['x', 'y'];

/** A position, an offset, a distance or a velocity, in CSS px. No one changes one in place. */
export interface Vector {
  readonly x: number;
  readonly y: number;
}

export const ZERO: Vector = { x: 0, y: 0 };

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface ScrollAxes {
  readonly x: boolean;
  readonly y: boolean;
}

export const BOTH: ScrollAxes = { x: true, y: true };

/** `scroll-capture`: the steps on which a container lets the one above it go first. */
export type ScrollCapture =
  | 'auto'
  | 'nearest'
  | 'nearest-forward'
  | 'nearest-backward';

export interface ScrollArea {
  readonly scrollport: Size;
  readonly scrollSize: Size;
  readonly userScrollable: ScrollAxes;
  readonly chains: ScrollAxes;
  readonly circular: ScrollAxes;
  readonly capture: { readonly x: ScrollCapture; readonly y: ScrollCapture };
}

/** Where a move ends: the admitted offset, how far it was taken back over the seam, and the distance moved without that. */
interface Landing {
  offset: Vector;
  wrapped: Vector;
  travelled: Vector;
}

export function same(a: Vector, b: Vector): boolean {
  return a.x === b.x && a.y === b.y;
}

export function isFiniteVector(vector: Vector): boolean {
  return Number.isFinite(vector.x) && Number.isFinite(vector.y);
}

export function plus(a: Vector, b: Vector): Vector {
  return { x: a.x + b.x, y: a.y + b.y };
}

export function minus(a: Vector, b: Vector): Vector {
  return { x: a.x - b.x, y: a.y - b.y };
}

export function times(vector: Vector, factor: number): Vector {
  return { x: vector.x * factor, y: vector.y * factor };
}

/** `vector` with `value` on `axis`. */
export function withAxis(vector: Vector, axis: Axis, value: number): Vector {
  return axis === 'x' ? { x: value, y: vector.y } : { x: vector.x, y: value };
}

export function extent(size: Size, axis: Axis): number {
  return axis === 'x' ? size.width : size.height;
}

export function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  return value > max ? max : value;
}

export function maxOffset({ scrollSize, scrollport }: ScrollArea): Vector {
  return {
    x: Math.max(Math.fround(scrollSize.width - scrollport.width), 0),
    y: Math.max(Math.fround(scrollSize.height - scrollport.height), 0),
  };
}

/** The period of `axis`; none when it is not circular or has nothing to scroll. */
export function wrapPeriod(area: ScrollArea, axis: Axis): number | undefined {
  const max = maxOffset(area)[axis];
  return area.circular[axis] && max > 0
    ? max + extent(area.scrollport, axis)
    : undefined;
}

function wrapped(value: number, period: number): number {
  const rest = value % period;
  const within = rest < 0 ? rest + period : rest;
  return Number.isFinite(within) && within < period ? within : 0;
}

/** `offset` as a real scroll container can show it. */
export function admit(area: ScrollArea, offset: Vector): Vector {
  const max = maxOffset(area);
  const axis = (at: Axis): number => {
    const value = offset[at];
    const period = wrapPeriod(area, at);
    if (period !== undefined) return wrapped(value, period);
    return Number.isFinite(value) ? clamp(value, 0, max[at]) : 0;
  };
  return { x: axis('x'), y: axis('y') };
}

/** `offset` within the period of each circular axis; the other axes are left alone. */
export function wrap(area: ScrollArea, offset: Vector): Vector {
  const axis = (at: Axis): number => {
    const period = wrapPeriod(area, at);
    return period === undefined ? offset[at] : wrapped(offset[at], period);
  };
  return { x: axis('x'), y: axis('y') };
}

export function land(area: ScrollArea, from: Vector, to: Vector): Landing {
  const offset = admit(area, to);
  const axis = (at: Axis): number => {
    const period = wrapPeriod(area, at);
    return period === undefined
      ? 0
      : Math.round((offset[at] - to[at]) / period) * period;
  };
  const over = { x: axis('x'), y: axis('y') };
  return {
    offset,
    wrapped: over,
    travelled: minus(minus(offset, over), from),
  };
}

/** `target`, or on a circular axis the copy of it that is nearest to `offset`. */
export function nearestCopy(
  area: ScrollArea,
  offset: Vector,
  target: Vector,
): Vector {
  const axis = (at: Axis): number => {
    const period = wrapPeriod(area, at);
    if (period === undefined) return target[at];
    const way = target[at] - offset[at];
    if (way > period / 2) return target[at] - period;
    return way < -period / 2 ? target[at] + period : target[at];
  };
  return { x: axis('x'), y: axis('y') };
}

/** The axes on which the user can scroll the box and there is a range. */
export function takesScroll(area: ScrollArea): ScrollAxes {
  const range = maxOffset(area);
  return {
    x: area.userScrollable.x && range.x > 0,
    y: area.userScrollable.y && range.y > 0,
  };
}
