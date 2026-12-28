// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Where a node is, in the coordinates of the protocol: CSS pixels from the
// content box of the `LynxViewElement`.
//
// The browser scrolls and transforms what the engine laid out, so the border
// box of a node is the rectangle its element has on the page. The other three
// boxes cannot be read from the page, whose element need not have the margin
// and the padding of its node, so they are the border box moved by the edge
// widths of the engine's. A node that is not drawn has the engine's answer
// alone.

import type { InspectedCard } from '../shared/inspected-card.ts';
import { fail } from './params.ts';
import type { BoxModel, Quad } from './types.ts';

export interface Edges {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The content box of `view` in the browser's viewport. */
export function contentBox(view: HTMLElement): Edges {
  const rect = view.getBoundingClientRect();
  const style = getComputedStyle(view);
  const inset = (border: string, padding: string): number =>
    (Number.parseFloat(border) || 0) + (Number.parseFloat(padding) || 0);
  return {
    left: rect.left + inset(style.borderLeftWidth, style.paddingLeft),
    top: rect.top + inset(style.borderTopWidth, style.paddingTop),
    right: rect.right - inset(style.borderRightWidth, style.paddingRight),
    bottom: rect.bottom - inset(style.borderBottomWidth, style.paddingBottom),
  };
}

function edgesAt(numbers: ArrayLike<number>, at: number): Edges {
  return {
    left: numbers[at]!,
    top: numbers[at + 1]!,
    right: numbers[at + 4]!,
    bottom: numbers[at + 5]!,
  };
}

function quad({ left, top, right, bottom }: Edges): Quad {
  return [left, top, right, top, right, bottom, left, bottom];
}

/** The box model of a node drawn at `drawn`, or else where the engine has it; `numbers` is the engine's `boxModel`. */
function boxModelAt(
  numbers: ArrayLike<number>,
  drawn: Edges | undefined,
): BoxModel {
  const own = edgesAt(numbers, 16);
  const border = drawn ?? own;
  const around = (at: number): Quad => {
    const box = edgesAt(numbers, at);
    if (drawn === undefined) return quad(box);
    const left = border.left + (box.left - own.left);
    const top = border.top + (box.top - own.top);
    // A box drawn smaller than its own edges has an empty inside.
    return quad({
      left,
      top,
      right: Math.max(left, border.right + (box.right - own.right)),
      bottom: Math.max(top, border.bottom + (box.bottom - own.bottom)),
    });
  };
  return {
    content: around(0),
    padding: around(8),
    border: quad(border),
    margin: around(24),
    width: Math.round(border.right - border.left),
    height: Math.round(border.bottom - border.top),
  };
}

export function boxModelOf(
  { engine, elementOf }: InspectedCard,
  node: number,
  view: HTMLElement,
): BoxModel {
  let numbers: Float64Array;
  try {
    numbers = engine.boxModel(node);
  } catch (error) {
    return fail((error as Error).message);
  }
  const wire = engine.wireId(node);
  const drawn = wire === undefined ? undefined : elementOf(wire);
  if (drawn === undefined) return boxModelAt(numbers, undefined);
  const rect = drawn.getBoundingClientRect();
  const { left, top } = contentBox(view);
  return boxModelAt(numbers, {
    left: rect.left - left,
    top: rect.top - top,
    right: rect.right - left,
    bottom: rect.bottom - top,
  });
}
