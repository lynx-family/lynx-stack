// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The moves `ts/runtime/scroll-input.ts` gives the scroll machine for one
// `pointermove`: each one the event stands for, or the event itself. The view
// and the document are event targets, one element stands for the container, and
// the machine is a real one that the test calls as `ts/scroll/driver.ts` does.
// Real input is in `scripts/scroll-check.ts`.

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
