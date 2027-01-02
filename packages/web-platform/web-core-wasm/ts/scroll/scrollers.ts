// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The scroll containers of one view, as real scroll containers of the browser.
// The scroll machine decides their offsets (`driver.ts`); this module writes them
// to the elements and says which moves the browser made itself.
//
// - An offset is read back as it is written. What the browser then holds is
//   `#held`. One that is written already is not written again: the write would
//   end a scroll of the browser's own.
// - A `scroll` event at `#held` is the page's own write. At any other offset
//   the browser moved the container: for a key, a focused box it brought into
//   view, an assistive tool, a script. That offset is the container's from then
//   on, so it is told at once (`moved`), and once more when it is at rest: at
//   `scrollend`, or where the browser has none after SETTLE_MS without a
//   `scroll`. Where it has one, a move with no end (a clamp by a layout) rests
//   after BACKSTOP_MS. A write in between does not take the end away.
// - At rest the offset told is the last exact one, unless the browser moved on:
//   the one read back may be rounded, and would then be a move of its own.
// - An element that is taken out of the document or put elsewhere in it loses
//   its offset, and so does every scroller inside it. Nobody is told: the offset
//   is the machine's, and is written back after the flush.
// - `l-scrolls` names the axes the machine takes input for at a container or at one
//   above it, `x`, `y` or `xy`. `engine-layout.ts` leaves the others to the
//   browser's own panning, which scrolls the page around the view.

import { SCROLLS_ATTRIBUTE } from '../engine-layout.js';
import { CircularTrack, type CircularAxis } from './circular.js';
import {
  keepsFractions,
  type WrittenAxis,
  writtenOffset,
} from './written-offset.js';

export interface Offset {
  left: number;
  top: number;
}

/** The browser moved container `id` to `offset`; `atRest` when that move is over. */
type Moved = (id: number, offset: Offset, atRest: boolean) => void;

const SETTLE_MS = 100;
const BACKSTOP_MS = 500;

class Scroller {
  readonly #element: HTMLElement;
  readonly #container: ParentNode;
  readonly #moved: (offset: Offset, atRest: boolean) => void;
  #circular: CircularTrack | undefined;
  #wrap: CircularAxis | undefined;
  #left: WrittenAxis;
  #top: WrittenAxis;
  /** The offset the browser holds since the last write or `scroll`. */
  #held: Offset;
  /** Whether the machine is still moving it, which decides the rounding. */
  #moves = false;
  #lost = false;
  #moving = false;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    element: HTMLElement,
    container: ParentNode,
    moved: (offset: Offset, atRest: boolean) => void,
  ) {
    this.#element = element;
    this.#container = container;
    this.#moved = moved;
    this.#held = this.#live();
    [this.#left, this.#top] = this.#heldAxes();
    element.addEventListener('scroll', this.#scrolled, { passive: true });
    element.addEventListener('scrollend', this.#ended, { passive: true });
  }

  /** Leaves the element as it is and listens to it no longer. */
  stop(): void {
    this.#element.removeEventListener('scroll', this.#scrolled);
    this.#element.removeEventListener('scrollend', this.#ended);
    clearTimeout(this.#timer);
  }

  dispose(): void {
    this.stop();
    this.#element.removeAttribute(SCROLLS_ATTRIBUTE);
    this.#circular?.dispose();
  }

  get element(): HTMLElement {
    return this.#element;
  }

  claim(axes: string): void {
    if (axes === '') this.#element.removeAttribute(SCROLLS_ATTRIBUTE);
    else this.#element.setAttribute(SCROLLS_ATTRIBUTE, axes);
  }

  /** The element is about to lose its offset. */
  lose(): void {
    this.#lost = true;
  }

  wrap(axis: CircularAxis | undefined): void {
    this.#wrap = axis;
  }

  write({ left, top }: Offset, moves = this.#moves): void {
    const fractions = keepsFractions(this.#container);
    const wrap = this.#wrap;
    const to = {
      left: writtenOffset(
        left,
        this.#left,
        moves,
        fractions,
        wrap?.horizontal === true ? wrap.period : undefined,
      ),
      top: writtenOffset(
        top,
        this.#top,
        moves,
        fractions,
        wrap?.horizontal === false ? wrap.period : undefined,
      ),
    };
    const written = to.left === this.#left.written
      && to.top === this.#top.written;
    this.#left = { offset: left, written: to.left };
    this.#top = { offset: top, written: to.top };
    this.#moves = moves;
    if (written && !this.#lost) return;
    this.#lost = false;
    // The items of a circular container and the offset in one step (`circular.ts`).
    this.#circular?.place(to);
    this.#element.scrollTo({ ...to, behavior: 'instant' });
    this.#held = this.#live();
  }

  /** Whether the container is circular. One that is no longer gives up its track. */
  layCircular(): boolean {
    const wrap = this.#wrap;
    const track = this.#circular;
    if (
      track !== undefined && track.horizontal === wrap?.horizontal
      && track.period === wrap.period
    ) {
      track.read();
      track.place(this.#live());
      return true;
    }
    track?.dispose();
    this.#circular = wrap && new CircularTrack(this.#element, wrap);
    this.#circular?.place(this.#live());
    return wrap !== undefined;
  }

  #live(): Offset {
    return { left: this.#element.scrollLeft, top: this.#element.scrollTop };
  }

  /** Takes over where the browser put the element; whether that is another place. */
  #adopt(): boolean {
    const live = this.#live();
    if (live.left === this.#held.left && live.top === this.#held.top) {
      return false;
    }
    this.#circular?.place(live);
    this.#held = live;
    [this.#left, this.#top] = this.#heldAxes();
    return true;
  }

  /** `#held` as the machine has it once it was told. */
  #heldAxes(): [WrittenAxis, WrittenAxis] {
    const { left, top } = this.#held;
    return [{ offset: left, written: left }, { offset: top, written: top }];
  }

  readonly #scrolled = (event: Event): void => {
    if (event.target !== this.#element || !this.#adopt()) return;
    this.#moving = true;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(
      this.#rest,
      'onscrollend' in window ? BACKSTOP_MS : SETTLE_MS,
    );
    this.#moved(this.#held, false);
  };

  readonly #ended = (event: Event): void => {
    if (event.target === this.#element) this.#rest();
  };

  readonly #rest = (): void => {
    if (!this.#moving) return;
    clearTimeout(this.#timer);
    this.#moving = false;
    this.#adopt();
    this.#moved({ left: this.#left.offset, top: this.#top.offset }, true);
  };
}

export class Scrollers {
  readonly #container: ParentNode;
  readonly #moved: Moved;
  readonly #scrollers = new Map<number, Scroller>();
  readonly #ids = new WeakMap<Element, number>();
  readonly #lost = new Set<number>();
  /** Those with a period, whose items any flush can have moved, and those that had one until this flush. */
  readonly #circular = new Set<number>();

  constructor(container: ParentNode, moved: Moved) {
    this.#container = container;
    this.#moved = moved;
  }

  /** Node `id` is a scroll container; `axes` is the value of `l-scrolls`. */
  track(id: number, element: HTMLElement, axes: string): void {
    let scroller = this.#scrollers.get(id);
    if (scroller?.element !== element) {
      this.untrack(id);
      scroller = new Scroller(element, this.#container, (offset, atRest) => {
        this.#moved(id, offset, atRest);
      });
      this.#scrollers.set(id, scroller);
      this.#ids.set(element, id);
    }
    scroller.claim(axes);
  }

  moving(element: HTMLElement): void {
    if (this.#scrollers.size === 0) return;
    const parent = element.parentElement;
    for (const [id, scroller] of this.#scrollers) {
      if (scroller.element === parent || !element.contains(scroller.element)) {
        continue;
      }
      scroller.lose();
      this.#lost.add(id);
    }
  }

  /** Whether `id` was a scroll container. */
  untrack(id: number): boolean {
    const scroller = this.#scrollers.get(id);
    if (scroller === undefined) return false;
    scroller.dispose();
    this.#ids.delete(scroller.element);
    this.#lost.delete(id);
    this.#circular.delete(id);
    return this.#scrollers.delete(id);
  }

  /** The period of each axis of `id`; 0 for one that is not circular. */
  wrap(id: number, x: number, y: number): void {
    const scroller = this.#scrollers.get(id);
    if (scroller === undefined) return;
    const horizontal = x !== 0;
    if (horizontal || y !== 0) {
      scroller.wrap({ horizontal, period: horizontal ? x : y });
      this.#circular.add(id);
    } else {
      scroller.wrap(undefined);
    }
  }

  /** Lays the circular containers out and writes the offsets of `moved` and of those that lost theirs. */
  afterFlush(moved: Iterable<number>, offsetOf: (id: number) => Offset): void {
    for (const id of this.#circular) {
      if (this.#scrollers.get(id)?.layCircular() !== true) {
        this.#circular.delete(id);
      }
    }
    for (const id of new Set([...moved, ...this.#lost])) {
      this.#scrollers.get(id)?.write(offsetOf(id));
    }
    this.#lost.clear();
  }

  write(id: number, offset: Offset, moves: boolean): void {
    this.#scrollers.get(id)?.write(offset, moves);
  }

  /** The ids of the containers `element` is in, the nearest first. The engine follows containing blocks, and that of an element drawn `position: fixed` is the viewport. */
  chainOf(element: HTMLElement): number[] {
    const chain: number[] = [];
    for (
      let at: HTMLElement | null = element;
      at !== null;
      at = at.style.position === 'fixed' ? null : at.parentElement
    ) {
      const id = this.#ids.get(at);
      if (id !== undefined) chain.push(id);
    }
    return chain;
  }

  dispose(): void {
    for (const scroller of this.#scrollers.values()) scroller.stop();
    this.#scrollers.clear();
    this.#circular.clear();
  }
}
