// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Derived from `packages/web-platform/web-core`,
// `ts/client/mainthread/elementAPIs/createCrossThreadEvent.ts` lines 26-151.
//
// The facts of one DOM event that the engine needs to build the
// Lynx event (`protocol.ts`, `EventFacts`). web-core builds the whole Lynx
// event object here, on the main thread; in this runtime the engine builds
// it with the shared built-ins (`element-papi.ts`),
// so this module only reads the DOM event: an input event as the primitives
// of its kind, and the `detail` of an event a frame's view fired as the value
// itself.
//
// Coordinates are relative to the `LynxViewElement`'s border box, whose
// viewport position the caller reads (`lynxViewClientLeft`/`Top` in
// web-core).

import type { EventFacts, PressFacts } from './protocol.ts';

/** The `LynxViewElement`'s border-box origin in viewport CSS pixels. */
export interface ViewOrigin {
  left: number;
  top: number;
}

const TOUCH_ACTIVE = 1;
const TOUCH_TARGET = 2;
const TOUCH_CHANGED = 4;

function touchPoints(event: TouchEvent, origin: ViewOrigin): number[] {
  const flags = new Map<number, [Touch, number]>();
  const add = (list: TouchList, flag: number): void => {
    for (const touch of list) {
      const known = flags.get(touch.identifier);
      flags.set(touch.identifier, [touch, (known?.[1] ?? 0) | flag]);
    }
  };
  add(event.touches, TOUCH_ACTIVE);
  add(event.targetTouches, TOUCH_TARGET);
  add(event.changedTouches, TOUCH_CHANGED);
  const points: number[] = [];
  for (const [identifier, [touch, flag]] of flags) {
    points.push(
      identifier,
      touch.clientX - origin.left,
      touch.clientY - origin.top,
      flag,
    );
  }
  return points;
}

/** The facts of a `click`, and of the `pointerdown` a long press began with. */
export function pressFacts(event: MouseEvent, origin: ViewOrigin): PressFacts {
  const { clientX, clientY, pageX, pageY } = event;
  return {
    kind: 'press',
    x: clientX - origin.left,
    y: clientY - origin.top,
    clientX,
    clientY,
    pageX,
    pageY,
  };
}

/** What the engine is told of `event`, by its kind; `null` for an event that is neither input nor a frame's. */
export function eventFacts(
  event: Event,
  origin: ViewOrigin,
): EventFacts | null {
  if (event instanceof KeyboardEvent) {
    return {
      kind: 'key',
      key: event.key,
      code: event.code,
      repeat: event.repeat,
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
    };
  }
  if (typeof TouchEvent !== 'undefined' && event instanceof TouchEvent) {
    const first = event.touches[0] ?? event.changedTouches[0];
    return {
      kind: 'touch',
      x: first === undefined ? 0 : first.clientX - origin.left,
      y: first === undefined ? 0 : first.clientY - origin.top,
      points: touchPoints(event, origin),
    };
  }
  if (event instanceof WheelEvent) {
    return {
      kind: 'wheel',
      x: event.clientX - origin.left,
      y: event.clientY - origin.top,
      deltaX: event.deltaX,
      deltaY: event.deltaY,
    };
  }
  if (event instanceof MouseEvent) {
    if (event.type === 'click') return pressFacts(event, origin);
    const x = event.clientX - origin.left;
    const y = event.clientY - origin.top;
    const pointer = event instanceof PointerEvent ? event : undefined;
    return {
      kind: 'pointer',
      x,
      y,
      button: event.button,
      buttons: event.buttons,
      pointerId: pointer?.pointerId ?? 1,
      pointerType: pointer?.pointerType ?? 'mouse',
    };
  }
  return event instanceof CustomEvent
    ? { kind: 'cloned', detail: event.detail as unknown }
    : null;
}
