// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Hands the pointer and the wheel of a view to its engine, which scrolls by
// them (`ScrollInputCalls`). What an event does is the engine's to say; this module
// only hears the events and carries out the answer.
//
// The view is listened on for `pointerdown` and `wheel` while the engine asks
// for them (`SCROLL_INPUT`). What a press goes on with can happen anywhere, so
// it is heard on `document`, while the engine follows the press. Only the
// primary pointer presses, and a mouse only with its primary button. A
// `wheel` the engine takes does not scroll the page around the view; one with
// the control key is the browser's zoom, and one over a `<textarea>` that
// has something to scroll is the control's. The listeners are the host's and
// not the shadow root's: Chrome makes a `wheel` cancelable only over the box of a
// node with a listener that is not passive, and a shadow root has no box.
//
// A frame draws a view inside the view, and an event in it passes both. The
// listeners are of the bubble phase, so the inner view hears it first, and an
// event its engine takes is kept in `taken` for the outer one to leave. One
// the inner engine does not take is the outer view's, at the frame's node.
//
// A press that scrolled something, or stopped it, makes no `tap` and no
// `longpress`, in the view it was in and in every one around that. So
// whether the last press did is one fact for the page, `scrolledPress`, until
// the next primary `pointerdown` anywhere.

import type { ScrollInputCalls } from './protocol.ts';

/** The bits of the engine's answer to a press (`src/binding/scroll.rs`). */
const TRACKED = 1;
const SCROLLED = 2;

const DURING = ['pointermove', 'pointerup', 'pointercancel'] as const;
const CAPTURE = { capture: true, passive: true };

const taken = new WeakSet<Event>();
let scrolledPress = false;

function nextPress(event: PointerEvent): void {
  if (!event.isPrimary) return;
  scrolledPress = false;
  document.removeEventListener('pointerdown', nextPress, CAPTURE);
}

/** Whether the last press scrolled something or stopped it. */
export function pressScrolled(): boolean {
  return scrolledPress;
}

/** Whether a control the browser runs has something of its own to scroll at `event`. */
function overScrollingControl(event: Event): boolean {
  const [target] = event.composedPath();
  return target instanceof HTMLTextAreaElement
    && (target.scrollHeight > target.clientHeight
      || target.scrollWidth > target.clientWidth);
}

export class ScrollInput {
  readonly #view: Element;
  readonly #targetOf: (event: Event) => number | null;
  readonly #calls: () => ScrollInputCalls | undefined;
  #listening = false;
  #pointer: number | undefined;

  constructor(
    view: Element,
    targetOf: (event: Event) => number | null,
    calls: () => ScrollInputCalls | undefined,
  ) {
    this.#view = view;
    this.#targetOf = targetOf;
    this.#calls = calls;
  }

  /** Follows whether the engine asks for the input. A press it follows goes on. */
  listen(listening: boolean): void {
    if (listening === this.#listening) return;
    this.#listening = listening;
    const change = listening
      ? this.#view.addEventListener
      : this.#view.removeEventListener;
    change.call(this.#view, 'pointerdown', this.#down as EventListener, {
      passive: true,
    });
    change.call(this.#view, 'wheel', this.#wheel as EventListener, {
      passive: false,
    });
  }

  dispose(): void {
    this.listen(false);
    this.#leave();
  }

  #leave(): void {
    this.#pointer = undefined;
    for (const name of DURING) {
      document.removeEventListener(name, this.#during, CAPTURE);
    }
  }

  #follow(answer: number | undefined): boolean {
    if (answer === undefined) return false;
    if ((answer & SCROLLED) !== 0 && !scrolledPress) {
      scrolledPress = true;
      document.addEventListener('pointerdown', nextPress, CAPTURE);
    }
    return (answer & TRACKED) !== 0;
  }

  #end(event: PointerEvent, pointer: number, cancelled: boolean): void {
    this.#leave();
    this.#calls()?.pointerEnd(pointer, event.timeStamp, cancelled);
  }

  readonly #down = (event: PointerEvent): void => {
    if (!event.isPrimary || event.button !== 0 || taken.has(event)) return;
    if (this.#pointer !== undefined) this.#end(event, this.#pointer, true);
    const target = this.#targetOf(event);
    if (target === null) return;
    const answer = this.#calls()?.pointerDown(
      target,
      event.pointerId,
      event.pointerType,
      event.clientX,
      event.clientY,
      event.timeStamp,
      event.defaultPrevented,
    );
    if (!this.#follow(answer)) return;
    taken.add(event);
    this.#pointer = event.pointerId;
    for (const name of DURING) {
      document.addEventListener(name, this.#during, CAPTURE);
    }
  };

  readonly #during = (event: PointerEvent): void => {
    if (event.pointerId !== this.#pointer) return;
    // A mouse whose button came up where no event told of it, under a menu for one.
    const lost = event.type === 'pointermove' && event.pointerType === 'mouse'
      && (event.buttons & 1) === 0;
    if (event.type !== 'pointermove' || lost) {
      this.#end(event, event.pointerId, event.type !== 'pointerup');
      return;
    }
    this.#follow(
      this.#calls()?.pointerMove(
        event.pointerId,
        event.clientX,
        event.clientY,
        event.timeStamp,
        event.defaultPrevented,
      ),
    );
  };

  readonly #wheel = (event: WheelEvent): void => {
    if (event.ctrlKey || taken.has(event) || overScrollingControl(event)) {
      return;
    }
    const target = this.#targetOf(event);
    if (
      target === null || this.#calls()?.wheel(
          target,
          event.deltaX,
          event.deltaY,
          event.deltaMode,
          event.timeStamp,
          event.defaultPrevented,
        ) !== true
    ) return;
    taken.add(event);
    event.preventDefault();
  };
}
