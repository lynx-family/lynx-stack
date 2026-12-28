// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `overscroll-behavior: circular` on a scroll container.
//
// The engine lays the items out once, over one period (`wrap_period`), and its
// offsets are in `[0, period)`. At the end of that range the scrollport shows
// the first items again, so the container gets an invisible box that makes it
// one scrollport longer than the period. Each item stands in the copy of the
// period nearest the middle of the scrollport, moved there by a margin: the
// engine gives an absolutely placed box none, and unlike a transform a margin
// moves what a view timeline reads.
//
// When the engine's offset passes the end of the period, the offset and the
// items go back by one period. `Scroller.#scrollTo` places the items and writes
// the offset in one step of applying the flush, and nothing between the two
// yields: no frame can show one without the other, which is what makes the wrap
// invisible. One period and one scrollport of room are enough, because no
// scroll of the browser's own is running that the write could end and that
// would need more room to run on in.
//
// An item stands in one place at a time. Where the period exceeds the
// scrollport by less than an item's length, the far side of the seam stays
// empty for a while.

import { SCROLL_EXTENT_ATTRIBUTE } from '../engine-layout.ts';
import type { Offset } from './scrollers.ts';

export interface CircularAxis {
  horizontal: boolean;
  period: number;
}

export class CircularTrack {
  readonly horizontal: boolean;
  readonly period: number;
  readonly #scroller: HTMLElement;
  readonly #room: HTMLElement;
  #items: { element: HTMLElement; middle: number; margin: number }[] = [];

  constructor(scroller: HTMLElement, { horizontal, period }: CircularAxis) {
    this.horizontal = horizontal;
    this.period = period;
    this.#scroller = scroller;
    this.#room = scroller.ownerDocument.createElement('div');
    this.#room.style.cssText =
      'position:absolute;left:0;top:0;width:1px;height:1px;visibility:hidden;pointer-events:none';
    scroller.append(this.#room);
    this.read();
  }

  dispose(): void {
    this.#room.remove();
    for (const { element } of this.#items) {
      element.style.removeProperty(this.#margin);
    }
  }

  /** Reads the items and their places, which a flush can have changed. */
  read(): void {
    this.#room.style[this.horizontal ? 'width' : 'height'] = `${
      String(this.period + this.#port)
    }px`;
    const margins = new Map(
      this.#items.map(({ element, margin }) => [element, margin]),
    );
    this.#items = [];
    for (const element of this.#scroller.children) {
      if (
        !(element instanceof HTMLElement) || element === this.#room
        || element.hasAttribute(SCROLL_EXTENT_ATTRIBUTE)
      ) continue;
      const margin = margins.get(element) ?? 0;
      margins.delete(element);
      const middle = this.horizontal
        ? element.offsetLeft + element.offsetWidth / 2
        : element.offsetTop + element.offsetHeight / 2;
      this.#items.push({ element, middle: middle - margin, margin });
    }
    // What left the scroller is placed by the engine alone again.
    for (const element of margins.keys()) {
      element.style.removeProperty(this.#margin);
    }
  }

  place(at: Offset): void {
    const middle = at[this.horizontal ? 'left' : 'top'] + this.#port / 2;
    for (const item of this.#items) {
      const margin = Math.round((middle - item.middle) / this.period)
        * this.period;
      if (margin === item.margin) continue;
      item.margin = margin;
      item.element.style.setProperty(this.#margin, `${String(margin)}px`);
    }
  }

  get #port(): number {
    return this.horizontal
      ? this.#scroller.clientWidth
      : this.#scroller.clientHeight;
  }

  get #margin(): 'margin-left' | 'margin-top' {
    return this.horizontal ? 'margin-left' : 'margin-top';
  }
}
