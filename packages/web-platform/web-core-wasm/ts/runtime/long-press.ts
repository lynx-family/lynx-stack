// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Finds the long presses of a view, which no DOM event reports: the primary
// pointer goes down with its primary button in the view and stays down for a
// time without moving. The Lynx event is of the element and the point the pointer
// went down at, so what is reported is described then and handed over when the
// time is up.
//
// The view is listened on for `pointerdown` alone, while a node of the card
// listens for `longpress`. What ends a press can happen anywhere, so it is heard
// on `document`, from the `pointerdown` until the press is over or reported.
//
// The `click` that ends a reported press makes no `tap` when the card heard the
// `longpress`, which only the engine knows. Here is only which `click` that is:
// one a pointer made (its `detail` counts the clicks, and is 0 for the keyboard
// and for `HTMLElement.click()`) before the next press begins. The listener stays
// until then, also when the card has stopped listening.

/** Native Lynx's time on its platforms that have a constant one, in ms. */
const DURATION_MS = 500;
/** How far the pointer may be from where it went down, in CSS px. */
const SLOP = 8;

/** Whether a pointer made `click`, and not the keyboard or `HTMLElement.click()`. */
export function madeByPointer(click: Event): boolean {
  return (click as UIEvent).detail > 0;
}

const DURING = [
  'pointermove',
  'pointerup',
  'pointercancel',
  'pointerdown',
] as const;
const OPTIONS = { capture: true, passive: true };

interface Press {
  pointerId: number;
  x: number;
  y: number;
  timer: ReturnType<typeof setTimeout>;
}

export class LongPress<T> {
  readonly #view: EventTarget;
  readonly #describe: (down: PointerEvent) => T | undefined;
  readonly #report: (press: T) => void;
  #duration = DURATION_MS;
  #listening = false;
  #press: Press | undefined;
  #reported = false;

  /** `describe` gives what `report` gets when the press becomes a long one, or nothing where the card has no element. */
  constructor(
    view: EventTarget,
    describe: (down: PointerEvent) => T | undefined,
    report: (press: T) => void,
  ) {
    this.#view = view;
    this.#describe = describe;
    this.#report = report;
  }

  /** Takes the card's `longPressDuration`, a number as text in a bundle, when it is greater than 0. */
  configure(duration: string | undefined): void {
    const milliseconds = Number(duration);
    if (milliseconds > 0) this.#duration = milliseconds;
  }

  /** Follows whether some node listens for `longpress`. */
  listen(listening: boolean): void {
    if (listening === this.#listening) return;
    this.#listening = listening;
    if (listening) {
      this.#view.addEventListener('pointerdown', this.#down, OPTIONS);
      return;
    }
    this.#end();
    if (!this.#reported) this.#detach();
  }

  /** Whether `click` ends the press last reported. */
  endsWith(click: Event): boolean {
    return this.#reported && madeByPointer(click);
  }

  dispose(): void {
    this.#listening = false;
    this.#reported = false;
    this.#end();
    this.#detach();
  }

  #detach(): void {
    this.#view.removeEventListener('pointerdown', this.#down, OPTIONS);
  }

  #end(): void {
    if (this.#press === undefined) return;
    clearTimeout(this.#press.timer);
    this.#press = undefined;
    for (const name of DURING) {
      document.removeEventListener(name, this.#during, OPTIONS);
    }
  }

  readonly #down = (event: Event): void => {
    const down = event as PointerEvent;
    if (!down.isPrimary) return;
    this.#end();
    this.#reported = false;
    if (!this.#listening) {
      this.#detach();
      return;
    }
    const described = down.button === 0 ? this.#describe(down) : undefined;
    if (described === undefined) return;
    this.#press = {
      pointerId: down.pointerId,
      x: down.clientX,
      y: down.clientY,
      timer: setTimeout(() => {
        this.#end();
        this.#reported = true;
        this.#report(described);
      }, this.#duration),
    };
    for (const name of DURING) {
      document.addEventListener(name, this.#during, OPTIONS);
    }
  };

  readonly #during = (event: Event): void => {
    const { type, pointerId, clientX, clientY } = event as PointerEvent;
    const press = this.#press;
    if (press === undefined) return;
    const ends = pointerId === press.pointerId
      ? type !== 'pointermove'
        || Math.hypot(clientX - press.x, clientY - press.y) > SLOP
      : type === 'pointerdown';
    if (ends) this.#end();
  };
}
