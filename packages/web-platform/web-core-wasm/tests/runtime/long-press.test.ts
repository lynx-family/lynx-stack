// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The long presses of `ts/runtime/long-press.ts` with a fake timer, over event
// targets that stand in for a view's shadow root and the document. A
// `pointerdown` in the view is heard by the document first, as a browser's
// capture phase has it. Real input is in `web-core-wasm/gesture.spec.ts` of
// `web-core-e2e`.

import { beforeEach, describe, expect, it, rstest } from '@rstest/core';

import { LongPress } from '../../ts/runtime/long-press.ts';

/** Counts its listeners by name. */
class Target extends EventTarget {
  readonly heard = new Set<string>();

  override addEventListener(
    ...[name, ...rest]: Parameters<EventTarget['addEventListener']>
  ): void {
    this.heard.add(name);
    super.addEventListener(name, ...rest);
  }

  override removeEventListener(
    ...[name, ...rest]: Parameters<EventTarget['removeEventListener']>
  ): void {
    this.heard.delete(name);
    super.removeEventListener(name, ...rest);
  }
}

let view: Target;
let page: Target;

beforeEach(() => {
  view = new Target();
  page = new Target();
  rstest.stubGlobal('document', page);
  rstest.useFakeTimers();
  return () => {
    rstest.useRealTimers();
    rstest.unstubAllGlobals();
  };
});

const event = (type: string, members: object): Event =>
  Object.assign(new Event(type), members);

function pointer(type: string, members: object = {}): void {
  const made = {
    pointerId: 1,
    isPrimary: true,
    button: 0,
    clientX: 20,
    clientY: 30,
    ...members,
  };
  page.dispatchEvent(event(type, made));
  if (type === 'pointerdown') view.dispatchEvent(event(type, made));
}

function open(listening = true) {
  const reported: string[] = [];
  const longPress = new LongPress<string>(
    view,
    ({ clientX, clientY }) =>
      clientX < 0 ? undefined : `${String(clientX)},${String(clientY)}`,
    (press) => {
      reported.push(press);
    },
  );
  longPress.listen(listening);
  return { longPress, reported };
}

const wait = (milliseconds: number): void => {
  rstest.advanceTimersByTime(milliseconds);
};

describe('a long press', () => {
  it('is reported once, 500 ms after the pointer went down, as it was described then', () => {
    const { reported } = open();
    pointer('pointerdown');
    pointer('pointermove', { clientX: 25 });
    wait(499);
    expect(reported).toEqual([]);
    wait(1);
    expect(reported).toEqual(['20,30']);
    wait(5000);
    pointer('pointerup');
    expect(reported).toEqual(['20,30']);
  });

  it('takes the time of the card when that is greater than 0', () => {
    for (
      const [duration, expected] of [
        ['200', 200],
        ['0', 500],
        ['-1', 500],
        ['undefined', 500],
        [undefined, 500],
      ] as const
    ) {
      const { longPress, reported } = open();
      longPress.configure(duration);
      pointer('pointerdown');
      wait(expected - 1);
      expect(reported, String(duration)).toEqual([]);
      wait(1);
      expect(reported, String(duration)).toHaveLength(1);
      longPress.dispose();
    }
  });

  it('is none after a release, a cancel, or another pointer going down', () => {
    for (
      const [type, members] of [
        ['pointerup', {}],
        ['pointercancel', {}],
        ['pointerdown', { pointerId: 2, isPrimary: false }],
      ] as const
    ) {
      const { longPress, reported } = open();
      pointer('pointerdown');
      wait(100);
      pointer(type, members);
      wait(1000);
      expect(reported, type).toEqual([]);
      expect(page.heard.size, type).toBe(0);
      longPress.dispose();
    }
  });

  it('allows a move of 8 px from where the pointer went down, in any direction', () => {
    const moved = (...points: [x: number, y: number][]): number => {
      const { longPress, reported } = open();
      pointer('pointerdown');
      for (const [x, y] of points) {
        pointer('pointermove', { clientX: 20 + x, clientY: 30 + y });
      }
      wait(500);
      longPress.dispose();
      return reported.length;
    };
    expect(moved([8, 0])).toBe(1);
    expect(moved([-8, 0], [8, 0])).toBe(1);
    expect(moved([9, 0])).toBe(0);
    expect(moved([6, 6])).toBe(0);
    expect(moved([9, 0], [0, 0])).toBe(0);
  });

  it('is of the primary pointer and its primary button, on an element of the card', () => {
    const { reported } = open();
    for (
      const members of [
        { isPrimary: false },
        { button: 2 },
        { clientX: -1 },
      ]
    ) {
      pointer('pointerdown', members);
      wait(1000);
    }
    expect(reported).toEqual([]);
  });

  it('is not ended by what another pointer that is up does', () => {
    const { reported } = open();
    pointer('pointerdown');
    pointer('pointermove', { pointerId: 2, clientX: 300 });
    pointer('pointercancel', { pointerId: 2 });
    wait(500);
    expect(reported).toHaveLength(1);
  });
});

describe('the listeners of a long press', () => {
  it('are none while no node listens', () => {
    const { longPress, reported } = open(false);
    pointer('pointerdown');
    wait(1000);
    expect([view.heard.size, page.heard.size]).toEqual([0, 0]);
    longPress.listen(true);
    expect([[...view.heard], page.heard.size]).toEqual([['pointerdown'], 0]);
    pointer('pointerdown');
    expect(page.heard.has('pointermove')).toBe(true);
    longPress.listen(false);
    wait(1000);
    expect([view.heard.size, page.heard.size]).toEqual([0, 0]);
    expect(reported).toEqual([]);
  });

  it('are on the document from the press to its report', () => {
    open();
    pointer('pointerdown');
    expect(page.heard.size).toBe(4);
    wait(500);
    expect(page.heard.size).toBe(0);
  });

  it('are none once disposed', () => {
    const { longPress, reported } = open();
    pointer('pointerdown');
    longPress.dispose();
    wait(1000);
    expect([view.heard.size, page.heard.size]).toEqual([0, 0]);
    expect(reported).toEqual([]);
  });
});

describe('the click that ends a long press', () => {
  const click = (detail: number): Event => event('click', { detail });

  it('is one a pointer made before the next press', () => {
    const { longPress } = open();
    expect(longPress.endsWith(click(1))).toBe(false);
    pointer('pointerdown');
    wait(499);
    expect(longPress.endsWith(click(1))).toBe(false);
    wait(1);
    pointer('pointerup');
    expect(longPress.endsWith(click(1))).toBe(true);
    expect(longPress.endsWith(click(0))).toBe(false);
    pointer('pointerdown');
    expect(longPress.endsWith(click(1))).toBe(false);
  });

  it('is still told when the card stopped listening meanwhile', () => {
    const { longPress } = open();
    pointer('pointerdown');
    wait(500);
    longPress.listen(false);
    pointer('pointerup');
    expect(longPress.endsWith(click(1))).toBe(true);
    pointer('pointerdown');
    expect(longPress.endsWith(click(1))).toBe(false);
    expect([view.heard.size, page.heard.size]).toEqual([0, 0]);
  });
});
