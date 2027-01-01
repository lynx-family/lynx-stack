// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Derived from `packages/web-platform/web-core`,
// `ts/constants.ts` lines 60-73 and
// `ts/client/mainthread/elementAPIs/WASMJSBinding.ts` line 30.
//
// The DOM events the main thread hears for the engine, in one table, so a later
// event is added here and nowhere else.
//
// An event a component makes (a scroller's `scroll`, a swiper's `change`, a
// text's `layout`) comes from the shared components in the engine. What only
// the browser knows is where input lands, so the input events are heard here
// and reported with the node they were at. The instance attaches one listener
// per name while some node, or the components of the view, listen for it: on
// the view's shadow root, which holds the page root and the overlays, or on
// `document` for the document-level names.
//
// A frame's view (`LynxViewElement`) fires `load` and `error` itself, as it does
// for a page, and they are the frame's events in the card.
//
// `:active` and `:hover` are names the engine listens for on the view while a
// rule of the card selects on them. No event has these names: each stands for
// the pointer events the state follows (`STATE_EVENTS`). A press that began in
// the view can end anywhere, so its release is heard on `document` too.
//
// `:scroll` is such a name too, asked for while a container of the card can
// scroll. Its events are heard by `scroll-input.ts`, which scrolls by them at the
// event.
//
// A name is the same in both, but for `click`, which a card hears as `tap`. No
// DOM event is a `longpress`: `long-press.ts` makes it.

const INPUT_EVENTS: ReadonlySet<string> = new Set([
  'click',
  'dblclick',
  'auxclick',
  'contextmenu',
  'mousedown',
  'mousemove',
  'mouseup',
  'mouseenter',
  'mouseleave',
  'mouseover',
  'mouseout',
  'pointerdown',
  'pointermove',
  'pointerup',
  'pointercancel',
  'pointerenter',
  'pointerleave',
  'pointerover',
  'pointerout',
  'gotpointercapture',
  'lostpointercapture',
  'touchstart',
  'touchmove',
  'touchend',
  'touchcancel',
  'wheel',
  'keydown',
  'keyup',
]);

/** The events a `LynxViewElement` that draws a frame dispatches on itself. */
const FRAME_EVENTS: ReadonlySet<string> = new Set(['load', 'error']);

/** The DOM name a Lynx event is heard under, `undefined` when the main thread hears it nowhere. */
export function domEventName(lynxName: string): string | undefined {
  const name = lynxName === 'tap' ? 'click' : lynxName;
  return lynxName !== 'click'
      && (INPUT_EVENTS.has(name) || FRAME_EVENTS.has(name))
    ? name
    : undefined;
}

/** The Lynx name a DOM event is reported under. */
export function lynxEventName(domName: string): string {
  return domName === 'click' ? 'tap' : domName;
}

/** The Lynx event `long-press.ts` makes. */
export const LONG_PRESS_EVENT = 'longpress';

/** The name the engine asks for the card's `:active` under. */
export const ACTIVE_STATE = ':active';
/** The name the engine asks for the card's `:hover` under. */
export const HOVER_STATE = ':hover';

/** The name the engine asks for the scrolling by pointer and wheel under. */
export const SCROLL_INPUT = ':scroll';

/** The DOM events that end a press, heard on `document` too while the engine follows `:active`. */
export const RELEASE_EVENTS = ['pointerup', 'pointercancel'] as const;

/** The DOM events each state follows. */
export const STATE_EVENTS: ReadonlyMap<string, readonly string[]> = new Map([
  [ACTIVE_STATE, ['pointerdown', ...RELEASE_EVENTS]],
  [HOVER_STATE, ['pointerover', 'pointerout']],
]);

/** DOM events heard on `document` rather than on the page root, as web-core's `DOCUMENT_LEVEL_EVENTS`. */
export const DOCUMENT_LEVEL_EVENTS: ReadonlySet<string> = new Set([
  'keydown',
  'keyup',
]);
