// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The scroll containers of one view. The engine scrolls them; this module writes
// its offsets to the elements and tells it of the moves the browser made.
//
// - Offsets are written after a whole flush was applied, when every box is in
//   place, and read back at once. What the browser then holds is `#held`.
// - A `scroll` event at `#held` is the page's own write. At any other offset
//   the browser moved the container: for a key, a focused box it brought into
//   view, an assistive tool, a script. That is reported, at most once a frame
//   for the view, and once more when it is at rest: at `scrollend`, or
//   where the browser has none after SETTLE_MS without a `scroll`. Where it has
//   one, a move with no end (a clamp by a layout) rests after BACKSTOP_MS.
// - An element that is taken out of the document or put elsewhere in it loses
//   its offset, and so does every scroller inside it. The engine does not know
//   that and need not: where each was is read before the move and written
//   back after the flush.
// - `l-scrolls` names the axes the engine scrolls at a container or at one
//   above it, `x`, `y` or `xy`. `engine-layout.ts` leaves the others to the
//   browser's own panning, which scrolls the page around the view.

import { SCROLLS_ATTRIBUTE } from '../engine-layout.ts';
import type { ScrollReport } from '../runtime/protocol.ts';
import { CircularTrack, type CircularAxis } from './circular.ts';
import {
  keepsFractions,
  type WrittenAxis,
  writtenOffset,
} from './written-offset.ts';

export interface Offset {
  left: number;
  top: number;
}

const SETTLE_MS = 100;
const BACKSTOP_MS = 500;

class Scroller {
  readonly #id: number;
  readonly #element: HTMLElement;
  readonly #container: ParentNode;
  readonly #changed: () => void;
  #circular: CircularTrack | undefined;
  #wrap: CircularAxis | undefined;
  #left: WrittenAxis;
  #top: WrittenAxis;
  /** The offset the browser holds since the last write or report. */
  #held: Offset;
  #owed: { offset: Offset; moving: boolean } | undefined;
  #lost: Offset | undefined;
  #moving = false;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    id: number,
    element: HTMLElement,
    container: ParentNode,
    changed: () => void,
  ) {
    this.#id = id;
    this.#element = element;
    this.#container = container;
    this.#changed = changed;
    this.#held = this.#live();
    const { left, top } = this.#held;
    this.#left = { offset: left, written: left };
    this.#top = { offset: top, written: top };
    element.addEventListener('scroll', this.#scrolled, { passive: true });
    element.addEventListener('scrollend', this.#ended, { passive: true });
  }

  dispose(): void {
    this.#element.removeEventListener('scroll', this.#scrolled);
    this.#element.removeEventListener('scrollend', this.#ended);
    this.#element.removeAttribute(SCROLLS_ATTRIBUTE);
    clearTimeout(this.#timer);
    this.#circular?.dispose();
  }

  get element(): HTMLElement {
    return this.#element;
  }

  claim(axes: string): void {
    if (axes === '') this.#element.removeAttribute(SCROLLS_ATTRIBUTE);
    else this.#element.setAttribute(SCROLLS_ATTRIBUTE, axes);
  }

  offset(offset: Offset, moving: boolean): void {
    this.#owed = { offset, moving };
  }

  /** The element is about to lose its offset. */
  moving(): void {
    this.#lost ??= this.#live();
  }

  circular(wrap: CircularAxis | undefined): void {
    this.#wrap = wrap;
  }

  afterFlush(): void {
    this.#layCircular();
    const owed = this.#owed;
    const lost = this.#lost;
    this.#owed = undefined;
    this.#lost = undefined;
    if (owed !== undefined) this.#write(owed.offset, owed.moving);
    else if (lost !== undefined) this.#scrollTo(lost);
  }

  /** What to tell the engine of the browser's move. */
  report(): ScrollReport {
    this.#held = this.#live();
    const { left, top } = this.#held;
    this.#left = { offset: left, written: left };
    this.#top = { offset: top, written: top };
    return { id: this.#id, left, top, atRest: !this.#moving };
  }

  #live(): Offset {
    return { left: this.#element.scrollLeft, top: this.#element.scrollTop };
  }

  /** The items of a circular container and the offset in one step (`circular.ts`). */
  #scrollTo(to: Offset): void {
    this.#circular?.place(to);
    this.#element.scrollTo({ ...to, behavior: 'instant' });
  }

  #write({ left, top }: Offset, moving: boolean): void {
    const fractions = keepsFractions(this.#container);
    const wrap = this.#wrap;
    const to = {
      left: writtenOffset(
        left,
        this.#left,
        moving,
        fractions,
        wrap?.horizontal === true ? wrap.period : undefined,
      ),
      top: writtenOffset(
        top,
        this.#top,
        moving,
        fractions,
        wrap?.horizontal === false ? wrap.period : undefined,
      ),
    };
    this.#left = { offset: left, written: to.left };
    this.#top = { offset: top, written: to.top };
    this.#scrollTo(to);
    this.#held = this.#live();
    this.#moving = false;
    clearTimeout(this.#timer);
  }

  #layCircular(): void {
    const wrap = this.#wrap;
    const track = this.#circular;
    if (
      track !== undefined && track.horizontal === wrap?.horizontal
      && track.period === wrap.period
    ) {
      track.read();
      track.place(this.#live());
      return;
    }
    if (track === undefined && wrap === undefined) return;
    track?.dispose();
    this.#circular = wrap && new CircularTrack(this.#element, wrap);
    this.#circular?.place(this.#live());
  }

  readonly #scrolled = (event: Event): void => {
    if (event.target !== this.#element) return;
    const live = this.#live();
    if (live.left === this.#held.left && live.top === this.#held.top) return;
    this.#circular?.place(live);
    this.#moving = true;
    this.#changed();
    clearTimeout(this.#timer);
    this.#timer = setTimeout(
      this.#rest,
      'onscrollend' in window ? BACKSTOP_MS : SETTLE_MS,
    );
  };

  readonly #ended = (event: Event): void => {
    if (event.target === this.#element) this.#rest();
  };

  readonly #rest = (): void => {
    if (!this.#moving) return;
    clearTimeout(this.#timer);
    this.#moving = false;
    this.#changed();
  };
}

export class Scrollers {
  readonly #container: ParentNode;
  readonly #post: (reports: ScrollReport[]) => void;
  readonly #scrollers = new Map<number, Scroller>();
  readonly #changed = new Set<number>();
  /** Those a flush has something for, and those whose items it can have moved. */
  readonly #flushed = new Set<number>();
  readonly #circular = new Set<number>();
  #frame: number | undefined;

  constructor(
    container: ParentNode,
    post: (reports: ScrollReport[]) => void,
  ) {
    this.#container = container;
    this.#post = post;
  }

  /** Node `id` is a scroll container; `axes` is the value of `l-scrolls`. */
  track(id: number, element: HTMLElement, axes: string): void {
    let scroller = this.#scrollers.get(id);
    if (scroller?.element !== element) {
      this.untrack(id);
      scroller = new Scroller(id, element, this.#container, () => {
        this.#changed.add(id);
        this.#wake();
      });
      this.#scrollers.set(id, scroller);
    }
    scroller.claim(axes);
  }

  moving(element: HTMLElement): void {
    for (const [id, scroller] of this.#scrollers) {
      if (!element.contains(scroller.element)) continue;
      scroller.moving();
      this.#flushed.add(id);
    }
  }

  untrack(id: number): void {
    this.#scrollers.get(id)?.dispose();
    this.#scrollers.delete(id);
    this.#changed.delete(id);
    this.#circular.delete(id);
  }

  offset(id: number, offset: Offset, moving: boolean): void {
    this.#flushed.add(id);
    this.#scrollers.get(id)?.offset(offset, moving);
  }

  circular(id: number, wrap: CircularAxis | undefined): void {
    this.#flushed.add(id);
    if (wrap === undefined) this.#circular.delete(id);
    else this.#circular.add(id);
    this.#scrollers.get(id)?.circular(wrap);
  }

  afterFlush(): void {
    for (const id of this.#circular) this.#flushed.add(id);
    for (const id of this.#flushed) this.#scrollers.get(id)?.afterFlush();
    this.#flushed.clear();
  }

  dispose(): void {
    for (const id of [...this.#scrollers.keys()]) this.untrack(id);
    if (this.#frame !== undefined) cancelAnimationFrame(this.#frame);
    this.#frame = undefined;
  }

  #wake(): void {
    this.#frame ??= requestAnimationFrame(() => {
      this.#frame = undefined;
      const reports: ScrollReport[] = [];
      for (const id of this.#changed) {
        const scroller = this.#scrollers.get(id);
        if (scroller !== undefined) reports.push(scroller.report());
      }
      this.#changed.clear();
      if (reports.length > 0) this.#post(reports);
    });
  }
}
