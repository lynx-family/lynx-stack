// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What `ts/runtime/scroll-input.ts` gives the scroll machine: for a
// `pointermove` each move the event stands for, or the event itself, and which
// `pointerdown` and `wheel` it leaves to the page. The view and the document are
// event targets, one element stands for the container, and the machine is a real
// one that the test calls as `ts/scroll/driver.ts` does. Real input is in
// `tests/web-core-wasm/scroll.spec.ts` of `web-core-e2e`.

import { beforeEach, expect, rstest, test } from '@rstest/core';

import { ScrollInput } from '../../ts/runtime/scroll-input.ts';
import type { ScrollDriver } from '../../ts/scroll/driver.ts';
import type { ScrollArea } from '../../ts/scroll/machine/area.ts';
import { ScrollMachine } from '../../ts/scroll/machine/scroll-machine.ts';

const CONTAINER = 1;
const BEGAN = 1000;
const SLOP = 8;

const AREA: ScrollArea = {
  scrollport: { width: 100, height: 100 },
  scrollSize: { width: 5000, height: 100 },
  userScrollable: { x: true, y: false },
  chains: { x: true, y: true },
  circular: { x: false, y: false },
  capture: { x: 'auto', y: 'auto' },
};

let page: EventTarget;
let view: EventTarget;
let machine: ScrollMachine;
let drives: number;

beforeEach(() => {
  page = new EventTarget();
  view = new EventTarget();
  rstest.stubGlobal('document', page);
  // The controls a press is the browser's own on; no target here is one.
  for (const name of ['TextArea', 'Video', 'IFrame', 'Input']) {
    rstest.stubGlobal(`HTML${name}Element`, class {});
  }

  machine = new ScrollMachine(1);
  machine.stageContainer({
    id: CONTAINER,
    data: { area: AREA, x: undefined, y: undefined },
    offset: { x: 0, y: 0 },
  });
  machine.commit();
  drives = 0;
  const driver = {
    drive<Answer>(call: (machine: ScrollMachine) => Answer): Answer {
      drives += 1;
      return call(machine);
    },
    chainOf: () => [CONTAINER],
    postReports: () => undefined,
  };
  const element = {
    getAttribute: () => 'x',
    parentElement: null,
    style: { position: '' },
  };
  const input = new ScrollInput(
    view as Element,
    false,
    () => element as unknown as HTMLElement,
    driver as unknown as ScrollDriver,
    () => undefined,
  );
  input.listen(true);
});

/** A pointer event at `x`, `ms` after the press. */
function pointer(
  type: string,
  x: number,
  ms: number,
  members: object = {},
): Event {
  const event = Object.assign(new Event(type), {
    pointerId: 1,
    pointerType: 'touch',
    isPrimary: true,
    button: 0,
    buttons: 1,
    clientX: x,
    clientY: 50,
    ...members,
  });
  Object.defineProperty(event, 'timeStamp', { value: BEGAN + ms });
  return event;
}

function press(): void {
  view.dispatchEvent(pointer('pointerdown', 270, 0));
}

function release(x: number, ms: number): void {
  page.dispatchEvent(pointer('pointerup', x, ms, { buttons: 0 }));
}

const offset = (): number => machine.offset(CONTAINER).x;

test('a flick that comes as one event flings', () => {
  press();
  // From 258 to 150 over 72 ms, the last one where the event is.
  const moves = Array.from(
    { length: 8 },
    (_, index) =>
      pointer(
        'pointermove',
        258 - (108 * index) / 7,
        10 + (72 * index) / 7,
      ),
  );
  drives = 0;
  page.dispatchEvent(
    pointer('pointermove', 150, 82, { getCoalescedEvents: () => moves }),
  );
  expect(drives).toBe(1);
  const dragged = offset();
  expect(dragged).toBeCloseTo(270 - 150 - SLOP, 6);

  release(150, 83);
  expect(machine.moves()).toBe(true);
  machine.advance((BEGAN + 183) / 1000);
  expect(offset()).toBeGreaterThan(dragged + 50);
});

test('an event with no list of its moves is the one move', () => {
  for (const members of [{}, { getCoalescedEvents: () => [] }]) {
    const before = offset();
    press();
    page.dispatchEvent(pointer('pointermove', 200, 10, members));
    expect(offset() - before).toBeCloseTo(270 - 200 - SLOP, 6);
    release(200, 500);
    expect(machine.moves()).toBe(false);
  }
});

test('a press whose pointerdown the page prevented drags nothing, and the next one drags', () => {
  const down = pointer('pointerdown', 270, 0);
  Object.defineProperty(down, 'defaultPrevented', { value: true });
  view.dispatchEvent(down);
  page.dispatchEvent(pointer('pointermove', 210, 10));
  expect(offset()).toBe(0);
  page.dispatchEvent(pointer('pointercancel', 210, 10));

  press();
  page.dispatchEvent(pointer('pointermove', 210, 10));
  expect(offset()).toBe(60 - SLOP);
});

/** A turn of the wheel over the container, which scrolls sideways; whether it was taken from the page. */
function wheel(members: Partial<WheelEvent>, prevented = false): boolean {
  const event = Object.assign(new Event('wheel', { cancelable: true }), {
    ctrlKey: false,
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    ...members,
  });
  if (prevented) event.preventDefault();
  const before = drives;
  view.dispatchEvent(event);
  // One the page had prevented tells nothing by its flag.
  return prevented ? drives > before : event.defaultPrevented;
}

test('a wheel along the container is taken and one across it is not', () => {
  expect(wheel({ deltaX: 30 })).toBe(true);
  expect(offset()).toBe(30);
  expect(wheel({ deltaY: 30 })).toBe(false);
  expect(offset()).toBe(30);
});

test('a wheel in lines counts 16 px each', () => {
  expect(wheel({ deltaX: 2, deltaMode: 1 })).toBe(true);
  expect(offset()).toBe(32);
});

test('a wheel of no turn, with the control key or prevented by the page is left alone', () => {
  expect(wheel({})).toBe(false);
  expect(wheel({ deltaX: 30, ctrlKey: true })).toBe(false);
  expect(wheel({ deltaX: 30 }, true)).toBe(false);
  expect(offset()).toBe(0);
});
