// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Gives the pointer and the wheel of a view to its scroll machine
// (`ts/scroll/driver.ts`), inside the listener: what an event scrolls is on the
// elements before the listener returns, and no event waits for a Worker.
//
// The view is listened on for `pointerdown` and `wheel` while the engine asks
// for them (`SCROLL_INPUT`). A press the machine follows can go on anywhere, so
// it is heard on `document` until it ends. Only the primary pointer presses, and
// a mouse only with its primary button. A page that is held up gets the moves of
// a flick as one `pointermove`, and the release needs the time of each for its
// velocity, so the machine is given every move the event stands for.
//
// The listeners are the host's and not the shadow root's: Chrome makes a `wheel`
// cancelable only over the box of a node with a listener that is not passive,
// and a shadow root has no box.
//
// The browser's own are, with no call into the machine: a press on a
// `<textarea>`, a `<video>` or an `<iframe>`, which scroll or are operated by it,
// and one of a mouse on an `<input>`, which selects there; the `wheel` with the
// control key, a zoom, and one over a `<textarea>` that has something to scroll.
// Any other `wheel` is taken from the page around the view exactly when the
// machine says that a container around the target claims it, moved or not.
//
// A finger and a pen drag unless the page prevented the `pointerdown`. A mouse
// drags only with `mouseDragScroll`, and not from text it can select, by the rule
// the engine has for a touch: the target is, or draws a part of, an element
// with text of its own, and its used `user-select` is not `none`. The parts of
// a text (`l-text`, `l-line`, `l-run`, `l-inline`, `l-break`, `l-hang`) and the
// loose form (`l-loose`) are those of `engine-layout.ts`. A box inside a text is
// none of them, so it drags.
//
// A frame draws a view inside the view, and an event in it passes both. The
// listeners are of the bubble phase, so the inner view hears it first, and an
// event over a container of its own is kept in `taken` for the outer one to
// leave. Any other is the outer view's, at the frame's node.
//
// A press that scrolled something, or stopped it, makes no `tap` and no
// `longpress`, in the view it was in and in every one around that. Those are
// dispatched in the engine's Worker, which is told of the press once, by a
// number that the messages of the two events name as well. A press is over for
// this at the next primary `pointerdown` anywhere, also one no view is told of.

import {
  LINE_BREAK_ATTRIBUTE,
  LINE_HANG_ATTRIBUTE,
  LOOSE_TEXT_ATTRIBUTE,
  SCROLLS_ATTRIBUTE,
  TEXT_INLINE_ATTRIBUTE,
  TEXT_LAYER_ATTRIBUTE,
  TEXT_LINE_ATTRIBUTE,
  TEXT_RUN_ATTRIBUTE,
} from '../engine-layout.ts';
import type { ScrollDriver } from '../scroll/driver.ts';
import type { PointerAnswer } from '../scroll/machine/data.ts';

/** `WheelEvent.deltaMode`, by its number. */
const WHEEL_UNITS = ['pixel', 'line', 'page'] as const;

const TEXT_PART = [
  TEXT_LAYER_ATTRIBUTE,
  TEXT_LINE_ATTRIBUTE,
  TEXT_RUN_ATTRIBUTE,
  TEXT_INLINE_ATTRIBUTE,
  LINE_BREAK_ATTRIBUTE,
  LINE_HANG_ATTRIBUTE,
].map((name) => `[${name}]`).join();
const DRAWS_TEXT =
  `[${LOOSE_TEXT_ATTRIBUTE}], :has(> [${TEXT_LAYER_ATTRIBUTE}])`;

const DURING = ['pointermove', 'pointerup', 'pointercancel'] as const;
const CAPTURE = { capture: true, passive: true };

const taken = new WeakSet<Event>();
let press = 1;

function nextPress(event: PointerEvent): void {
  if (!event.isPrimary) return;
  press += 1;
  document.removeEventListener('pointerdown', nextPress, CAPTURE);
}

/** The number of the last press, for one the machine follows; the next press gets another. */
function scrollingPress(): number {
  document.addEventListener('pointerdown', nextPress, CAPTURE);
  return press;
}

/** The number of the last press. Only a press the machine follows surely has one of its own; the others may share theirs. */
export function lastPress(): number {
  return press;
}

/** The moves `event` stands for, the oldest first; not every browser and context tells them. */
function movesOf(event: PointerEvent): PointerEvent[] {
  const moves = typeof event.getCoalescedEvents === 'function'
    ? event.getCoalescedEvents()
    : [];
  return moves.length === 0 ? [event] : moves;
}

/** Whether the press `event` begins is the browser's own. */
function pressesControl(event: PointerEvent): boolean {
  const [target] = event.composedPath();
  return target instanceof HTMLTextAreaElement
    || target instanceof HTMLVideoElement
    || target instanceof HTMLIFrameElement
    || (target instanceof HTMLInputElement && event.pointerType === 'mouse');
}

/** Whether a mouse selects text where `event` is. */
function onSelectableText(event: Event): boolean {
  const [target] = event.composedPath();
  if (!(target instanceof Element)) return false;
  if (target.closest(`:not(${TEXT_PART})`)?.matches(DRAWS_TEXT) !== true) {
    return false;
  }
  const style = getComputedStyle(target);
  const selects = style.getPropertyValue('user-select')
    || style.getPropertyValue('-webkit-user-select');
  return selects !== 'none';
}

/** Whether a control the browser runs has something of its own to scroll at `event`. */
function overScrollingControl(event: Event): boolean {
  const [target] = event.composedPath();
  return target instanceof HTMLTextAreaElement
    && (target.scrollHeight > target.clientHeight
      || target.scrollWidth > target.clientWidth);
}

/** The axes the machine takes input for at `element`, as `l-scrolls` names them; empty for none. */
function claimedAxes(element: HTMLElement | null | undefined): string {
  for (let at = element; at; at = at.parentElement) {
    const axes = at.getAttribute(SCROLLS_ATTRIBUTE);
    if (axes !== null) return axes;
    if (at.style.position === 'fixed') return '';
  }
  return '';
}

export class ScrollInput {
  /** Whether a drag of the mouse scrolls as a finger's does. */
  mouseDragScroll: boolean;
  readonly #view: Element;
  readonly #targetOf: (event: Event) => HTMLElement | undefined;
  readonly #scroll: ScrollDriver;
  readonly #scrolled: (press: number, pointer: number) => void;
  #listening = false;
  /** The press the machine follows. */
  #press: { pointer: number; number: number; told: boolean } | undefined;

  /** `scrolled` is called once for a press that moved something or stopped it. */
  constructor(
    view: Element,
    mouseDragScroll: boolean,
    targetOf: (event: Event) => HTMLElement | undefined,
    scroll: ScrollDriver,
    scrolled: (press: number, pointer: number) => void,
  ) {
    this.#view = view;
    this.mouseDragScroll = mouseDragScroll;
    this.#targetOf = targetOf;
    this.#scroll = scroll;
    this.#scrolled = scrolled;
  }

  /** Follows whether the engine asks for the input. A press that has begun goes on. */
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
    this.#press = undefined;
    for (const name of DURING) {
      document.removeEventListener(name, this.#during, CAPTURE);
    }
  }

  #answered({ consumed, stopped }: PointerAnswer): void {
    const press = this.#press;
    if (press === undefined || press.told) return;
    if (!consumed && !stopped) return;
    press.told = true;
    this.#scrolled(press.number, press.pointer);
  }

  #end(pointer: number, seconds: number, cancelled: boolean): void {
    this.#answered(this.#scroll.drive((machine) =>
      cancelled
        ? machine.pointerCancel(pointer, seconds)
        : machine.pointerUp(pointer, seconds)
    ));
    this.#scroll.postReports();
    this.#leave();
  }

  #drags(event: PointerEvent): boolean {
    if (event.defaultPrevented) return false;
    return event.pointerType !== 'mouse'
      || (this.mouseDragScroll && !onSelectableText(event));
  }

  readonly #down = (event: PointerEvent): void => {
    if (!event.isPrimary || event.button !== 0 || taken.has(event)) return;
    const { pointerId: pointer, clientX, clientY } = event;
    const seconds = event.timeStamp / 1000;
    if (this.#press !== undefined) {
      this.#end(this.#press.pointer, seconds, true);
    }
    const target = this.#targetOf(event);
    if (target === undefined) return;
    if (claimedAxes(target) !== '') taken.add(event);
    if (pressesControl(event)) return;
    const chain = this.#scroll.chainOf(target);
    const drags = this.#drags(event);
    const answer = this.#scroll.drive((machine) =>
      machine.pointerDown(
        chain,
        pointer,
        { x: clientX, y: clientY },
        seconds,
        drags,
      )
    );
    if (!answer.tracked) return;
    this.#press = { pointer, number: scrollingPress(), told: false };
    for (const name of DURING) {
      document.addEventListener(name, this.#during, CAPTURE);
    }
    this.#answered(answer);
  };

  readonly #during = (event: PointerEvent): void => {
    const { pointerId: pointer, defaultPrevented } = event;
    if (pointer !== this.#press?.pointer) return;
    // A mouse whose button came up where no event told of it, under a menu for one.
    const lost = event.type === 'pointermove' && event.pointerType === 'mouse'
      && (event.buttons & 1) === 0;
    if (event.type !== 'pointermove' || lost) {
      this.#end(pointer, event.timeStamp / 1000, event.type !== 'pointerup');
      return;
    }
    this.#answered(
      this.#scroll.drive((machine) =>
        movesOf(event).map(({ clientX, clientY, timeStamp }) =>
          machine.pointerMove(
            pointer,
            { x: clientX, y: clientY },
            timeStamp / 1000,
            defaultPrevented,
          )
        ).at(-1)!
      ),
    );
  };

  readonly #wheel = (event: WheelEvent): void => {
    if (event.ctrlKey || taken.has(event) || overScrollingControl(event)) {
      return;
    }
    const { deltaX, deltaY, deltaMode } = event;
    if (event.defaultPrevented || (deltaX === 0 && deltaY === 0)) return;
    const target = this.#targetOf(event);
    if (target === undefined) return;
    const chain = this.#scroll.chainOf(target);
    const answer = this.#scroll.drive((machine) =>
      machine.wheel(
        chain,
        { x: deltaX, y: deltaY },
        WHEEL_UNITS[deltaMode] ?? 'pixel',
        event.timeStamp / 1000,
      )
    );
    if (answer === 'no-container') return;
    taken.add(event);
    event.preventDefault();
  };
}
