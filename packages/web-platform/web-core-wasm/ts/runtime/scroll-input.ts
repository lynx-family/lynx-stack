// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Sends the pointer and the wheel of a view to its engine, which scrolls by
// them. What an event scrolls is the engine's to say, and it says so later, by
// a flush: no listener waits for the engine's Worker.
//
// The view is listened on for `pointerdown` and `wheel` while the engine asks
// for them (`SCROLL_INPUT`). What a press goes on with can happen anywhere, so
// it is heard on `document` until the press ends. Only the primary pointer
// presses, and a mouse only with its primary button. The listeners are the
// host's and not the shadow root's: Chrome makes a `wheel` cancelable only over
// the box of a node with a listener that is not passive, and a shadow root has
// no box.
//
// A `wheel` the engine takes must not scroll the page around the view, which is
// decided inside the listener, so here, by the engine's own rule. The engine
// scrolls along the larger axis, the vertical one of two equal ones, and takes
// the event when a container around the target claims that axis, moved or not.
// A flush writes the claimed axes on each container, those of the containers
// around it included (`l-scrolls`), so the nearest one answers. The engine
// follows containing blocks, and that of an element drawn `position: fixed` is
// the viewport, so the search ends there. The browser's own are the `wheel` with the
// control key, a zoom, and one over a `<textarea>` that has something to
// scroll.
//
// A frame draws a view inside the view, and an event in it passes both. The
// listeners are of the bubble phase, so the inner view hears it first, and an
// event over a container of its own is kept in `taken` for the outer one to
// leave. Any other is the outer view's, at the frame's node.
//
// A press that scrolled something, or stopped it, makes no `tap` and no
// `longpress`, in the view it was in and in every one around that. Only the
// engine's Worker knows which press did, so the presses have numbers, which
// the messages name. A press is over for this at the next primary `pointerdown`
// anywhere, also one no view is told of.

import { SCROLLS_ATTRIBUTE } from '../engine-layout.ts';
import { toMessageTime } from '../shared/message-time.ts';
import type {
  PointerDownMessage,
  PointerEndMessage,
  PointerMoveMessage,
  WheelMessage,
} from './protocol.ts';

type InputMessage =
  | PointerDownMessage
  | PointerMoveMessage
  | PointerEndMessage
  | WheelMessage;

const DURING = ['pointermove', 'pointerup', 'pointercancel'] as const;
const CAPTURE = { capture: true, passive: true };

const taken = new WeakSet<Event>();
let press = 1;

function nextPress(event: PointerEvent): void {
  if (!event.isPrimary) return;
  press += 1;
  document.removeEventListener('pointerdown', nextPress, CAPTURE);
}

/** The number of the last press, for a message the engine may scroll by; the next press gets another. */
function scrollingPress(): number {
  document.addEventListener('pointerdown', nextPress, CAPTURE);
  return press;
}

/** The number of the last press. Only a press the engine may scroll by surely has one of its own; the others may share theirs. */
export function lastPress(): number {
  return press;
}

/** Whether a control the browser runs has something of its own to scroll at `event`. */
function overScrollingControl(event: Event): boolean {
  const [target] = event.composedPath();
  return target instanceof HTMLTextAreaElement
    && (target.scrollHeight > target.clientHeight
      || target.scrollWidth > target.clientWidth);
}

/** The axes the engine scrolls at `element`, as `l-scrolls` names them; empty for none. */
function claimedAxes(element: HTMLElement | null | undefined): string {
  for (let at = element; at; at = at.parentElement) {
    const axes = at.getAttribute(SCROLLS_ATTRIBUTE);
    if (axes !== null) return axes;
    if (at.style.position === 'fixed') return '';
  }
  return '';
}

/** Whether a turn of the wheel over `element` scrolls, or would scroll were it not at its end. */
function takesWheel(
  { deltaX, deltaY, defaultPrevented }: WheelEvent,
  element: HTMLElement | undefined,
): boolean {
  if (defaultPrevented || (deltaX === 0 && deltaY === 0)) return false;
  const axis = Math.abs(deltaX) > Math.abs(deltaY) ? 'x' : 'y';
  return claimedAxes(element).includes(axis);
}

export class ScrollInput {
  readonly #view: Element;
  readonly #targetOf: (event: Event) => number | null;
  readonly #elementOf: (id: number) => HTMLElement | undefined;
  readonly #send: (message: InputMessage) => void;
  #listening = false;
  #pointer: number | undefined;

  constructor(
    view: Element,
    targetOf: (event: Event) => number | null,
    elementOf: (id: number) => HTMLElement | undefined,
    send: (message: InputMessage) => void,
  ) {
    this.#view = view;
    this.#targetOf = targetOf;
    this.#elementOf = elementOf;
    this.#send = send;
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
    this.#pointer = undefined;
    for (const name of DURING) {
      document.removeEventListener(name, this.#during, CAPTURE);
    }
  }

  #end(event: PointerEvent, pointer: number, cancelled: boolean): void {
    this.#leave();
    this.#send({
      type: 'pointerEnd',
      pointer,
      time: toMessageTime(event.timeStamp),
      cancelled,
    });
  }

  readonly #down = (event: PointerEvent): void => {
    if (!event.isPrimary || event.button !== 0 || taken.has(event)) return;
    if (this.#pointer !== undefined) this.#end(event, this.#pointer, true);
    const target = this.#targetOf(event);
    if (target === null) return;
    if (claimedAxes(this.#elementOf(target)) !== '') taken.add(event);
    this.#send({
      type: 'pointerDown',
      press: scrollingPress(),
      target,
      pointer: event.pointerId,
      pointerType: event.pointerType,
      x: event.clientX,
      y: event.clientY,
      time: toMessageTime(event.timeStamp),
      prevented: event.defaultPrevented,
    });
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
    this.#send({
      type: 'pointerMove',
      press: scrollingPress(),
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      time: toMessageTime(event.timeStamp),
      prevented: event.defaultPrevented,
    });
  };

  readonly #wheel = (event: WheelEvent): void => {
    if (event.ctrlKey || taken.has(event) || overScrollingControl(event)) {
      return;
    }
    const target = this.#targetOf(event);
    if (target === null || !takesWheel(event, this.#elementOf(target))) return;
    taken.add(event);
    event.preventDefault();
    this.#send({
      type: 'wheel',
      target,
      deltaX: event.deltaX,
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      time: toMessageTime(event.timeStamp),
    });
  };
}
