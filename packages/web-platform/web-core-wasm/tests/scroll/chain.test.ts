// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The order of a scroll chain and how far it reaches (`ts/scroll/machine/chain.ts`),
// first on its own, then for wheel events over two nested containers. The boxes
// are those of `web-core-engine/src/scroll/chain.rs`: an inner one of 100 by 100
// with a range of 200 and 300 in an outer one of 200 by 200 with a range of 800
// down, and of 400 across where the inner one does not shrink.

import { expect, test } from '@rstest/core';

import type {
  ScrollArea,
  ScrollCapture,
  Vector,
} from '../../ts/scroll/machine/area.ts';
import {
  chainOrder,
  claimedAxes,
  defers,
  driveChain,
} from '../../ts/scroll/machine/chain.ts';
import {
  at,
  box,
  type BoxNumbers,
  glide,
  mandatory,
  place,
  Played,
  point,
} from './played.ts';

function link(capture: ScrollCapture, chains: 'x' | 'xy' = 'xy'): ScrollArea {
  return box({
    port: [0, 0],
    size: [0, 0],
    chains,
    capture: { x: capture, y: capture },
  }).area;
}

function orderY(captures: ScrollCapture[], step: number): number[] {
  return chainOrder(captures.map((capture) => link(capture)), 'y', step);
}

test('a capture defers the directions it names', () => {
  const steps = (capture: ScrollCapture): boolean[] =>
    [1, -1, 0].map((step) => defers(capture, step));
  expect(steps('auto')).toStrictEqual([false, false, false]);
  expect(steps('nearest')).toStrictEqual([true, true, false]);
  expect(steps('nearest-forward')).toStrictEqual([true, false, false]);
  expect(steps('nearest-backward')).toStrictEqual([false, true, false]);
});

test('a capturing link is visited right after the one above it', () => {
  expect(orderY(['auto', 'auto', 'auto'], 1)).toStrictEqual([0, 1, 2]);
  expect(orderY(['nearest', 'auto', 'auto'], 1)).toStrictEqual([1, 0, 2]);
  expect(orderY(['nearest', 'nearest', 'auto'], 1)).toStrictEqual([2, 1, 0]);
  expect(orderY(['nearest', 'auto', 'nearest', 'auto'], 1))
    .toStrictEqual([1, 0, 3, 2]);
  // The outermost has nothing to defer to.
  expect(orderY(['auto', 'nearest'], 1)).toStrictEqual([0, 1]);
  expect(orderY(['nearest'], 1)).toStrictEqual([0]);
  expect(orderY([], 1)).toStrictEqual([]);
});

test('nested nearest-forward goes outermost first, forward only', () => {
  const captures: ScrollCapture[] = [
    'nearest-forward',
    'nearest-forward',
    'auto',
  ];
  expect(orderY(captures, 1)).toStrictEqual([2, 1, 0]);
  expect(orderY(captures, -1)).toStrictEqual([0, 1, 2]);
  expect(orderY(captures, 0)).toStrictEqual([0, 1, 2]);
});

test('containment fences the links above it whatever the order', () => {
  const visited: [number, Vector][] = [];
  const consumed = driveChain(
    [link('nearest', 'x'), link('auto')],
    at(10, 10),
    (index, admitted) => {
      visited.push([index, admitted]);
      return admitted;
    },
  );
  expect(visited).toStrictEqual([[1, at(10, 0)], [0, at(0, 10)]]);
  expect(consumed).toStrictEqual(at(10, 10));
});

test('differing axis orders walk each axis on its own', () => {
  const visited: [number, Vector][] = [];
  const consumed = driveChain(
    [link('nearest-forward'), link('auto')],
    at(-10, 10),
    (index, admitted) => {
      visited.push([index, admitted]);
      return at(admitted.x / 2, admitted.y / 2);
    },
  );
  expect(visited).toStrictEqual([
    [0, at(-10, 0)],
    [1, at(-5, 0)],
    [1, at(0, 10)],
    [0, at(0, 5)],
  ]);
  expect(consumed).toStrictEqual(at(-7.5, 7.5));
});

const INNER = 1;
const OUTER = 2;

/** `wide`: the inner container does not shrink beside a wide neighbour. */
function nested(
  inner: Partial<BoxNumbers> = {},
  { wide = false, ...outer }: Partial<BoxNumbers> & { wide?: boolean } = {},
): Played {
  return new Played(
    box({ size: [300, 400], ...inner }),
    box({ port: [200, 200], size: [wide ? 600 : 200, 1000], ...outer }),
  );
}

test('chaining hands the remainder to the next scroller out', () => {
  const page = nested();
  expect(page.wheel(0, 400)).toBe('moved');
  expect(page.offset(INNER)).toStrictEqual(at(0, 300));
  expect(page.offset(OUTER)).toStrictEqual(at(0, 100));
  page.command(place(800), OUTER);
  expect(page.wheel(0, 50)).toBe('at-rest');
});

test('a slotted scroller chains into the shadow scroller around its slot', () => {
  const page = new Played(
    box({ size: [100, 400] }),
    box({ port: [100, 200], size: [100, 400] }),
  );
  expect(page.wheel(0, 350)).toBe('moved');
  expect(page.offset(INNER)).toStrictEqual(at(0, 300));
  expect(page.offset(OUTER)).toStrictEqual(at(0, 50));
});

test('overscroll contain stops the chain at the container', () => {
  const page = nested({ chains: '' });
  expect(page.wheel(0, 400)).toBe('moved');
  expect(page.offset(INNER)).toStrictEqual(at(0, 300));
  expect(page.wheel(0, 50)).toBe('at-rest');
  expect(page.offset(OUTER)).toStrictEqual(at(0, 0));
});

test('none and contain-bounce fence and clamp like contain on their axis alone', () => {
  const page = nested({ chains: 'x' }, { wide: true });
  expect(page.wheel(250, 400)).toBe('moved');
  expect(page.offset(INNER)).toStrictEqual(at(200, 300));
  expect(page.offset(OUTER)).toStrictEqual(at(50, 0));
});

test('a circular axis takes the whole step and never chains out', () => {
  const page = nested({ chains: 'x', circular: 'y' }, { wide: true });
  expect(page.wheel(250, 350)).toBe('moved');
  expect(page.offset(INNER)).toStrictEqual(at(200, 350));
  expect(page.offset(OUTER)).toStrictEqual(at(50, 0));
  expect(page.wheel(0, 100)).toBe('moved');
  expect(page.offset(INNER)).toStrictEqual(at(200, 50));
  expect(page.offset(OUTER)).toStrictEqual(at(50, 0));
});

test('a hidden container with contain fences the chain through it', () => {
  const page = nested({ user: '', chains: '' });
  expect(page.wheel(0, 50)).toBe('at-rest');
  expect(page.offset(OUTER)).toStrictEqual(at(0, 0));
  page.layout(box({ size: [300, 400], user: '' }));
  expect(page.wheel(0, 50)).toBe('moved');
  expect(page.offset(OUTER)).toStrictEqual(at(0, 50));
  expect(page.offset(INNER)).toStrictEqual(at(0, 0));
});

test('nearest scrolls the ancestor first both ways', () => {
  const page = nested({ capture: { x: 'nearest', y: 'nearest' } });
  page.wheel(0, 850);
  expect(page.offset(OUTER)).toStrictEqual(at(0, 800));
  expect(page.offset(INNER)).toStrictEqual(at(0, 50));
  page.wheel(0, -20);
  expect(page.offset(OUTER)).toStrictEqual(at(0, 780));
  expect(page.offset(INNER)).toStrictEqual(at(0, 50));
});

test('nearest beside contain keeps the scroll inside the container', () => {
  const page = nested({
    capture: { x: 'nearest', y: 'nearest' },
    chains: '',
  });
  page.wheel(0, 50);
  expect(page.offset(INNER)).toStrictEqual(at(0, 50));
  expect(page.offset(OUTER)).toStrictEqual(at(0, 0));
});

test('nearest-forward and nearest-backward each defer one direction', () => {
  const offsets = (page: Played): number[] => [
    page.offset(OUTER).y,
    page.offset(INNER).y,
  ];
  const forward = nested({
    capture: { x: 'nearest-forward', y: 'nearest-forward' },
  });
  forward.wheel(0, 50);
  expect(offsets(forward)).toStrictEqual([50, 0]);
  forward.command(place(100));
  forward.wheel(0, -120);
  expect(offsets(forward)).toStrictEqual([30, 0]);

  const backward = nested({
    capture: { x: 'nearest-backward', y: 'nearest-backward' },
  });
  backward.wheel(0, 50);
  expect(offsets(backward)).toStrictEqual([0, 50]);
  backward.command(place(100), OUTER);
  backward.wheel(0, -20);
  expect(offsets(backward)).toStrictEqual([80, 50]);
});

test('a hidden ancestor is admitted nothing', () => {
  const page = nested(
    { capture: { x: 'nearest-forward', y: 'nearest-forward' } },
    { user: 'x' },
  );
  page.wheel(0, 50);
  expect(page.offset(OUTER)).toStrictEqual(at(0, 0));
  expect(page.offset(INNER)).toStrictEqual(at(0, 50));
});

test('a longhand captures one axis', () => {
  const page = nested({ capture: { y: 'nearest-forward' } });
  page.wheel(50, 50);
  expect(page.offset(INNER)).toStrictEqual(at(50, 0));
  expect(page.offset(OUTER)).toStrictEqual(at(0, 50));
});

test('an axis is claimed by a range or by the end of the chain', () => {
  const claimed = (...boxes: BoxNumbers[]): string => {
    const { x, y } = claimedAxes(
      boxes.map((numbers, index) => ({ index, area: box(numbers).area })),
    );
    return `${x ? 'x' : ''}${y ? 'y' : ''}`;
  };
  const inner: BoxNumbers = { size: [300, 400] };
  const outer: BoxNumbers = { port: [200, 200], size: [200, 1000] };
  expect(claimed()).toBe('');
  expect(claimed(outer)).toBe('y');
  expect(claimed(inner, outer)).toBe('xy');
  const across: BoxNumbers = { ...inner, user: 'x' };
  const hidden: BoxNumbers = { ...outer, size: [600, 1000], user: '' };
  expect(claimed(hidden)).toBe('');
  expect(claimed(across, hidden)).toBe('x');
  const contained: BoxNumbers = { ...hidden, chains: 'x' };
  expect(claimed(contained)).toBe('y');
  expect(claimed(across, contained)).toBe('xy');
});

test('a wheel is taken by its larger axis alone', () => {
  const page = nested({ user: 'x' }, { user: '', wide: true });
  const turn = (x: number, y: number): [string, number] => [
    page.wheel(x, y),
    page.offset().x,
  ];
  expect(turn(10, 20)).toStrictEqual(['no-container', 0]);
  // A tie.
  expect(turn(20, 20)).toStrictEqual(['no-container', 0]);
  expect(turn(20, 10)).toStrictEqual(['moved', 20]);
  expect(turn(-90, 0)).toStrictEqual(['moved', 0]);
  expect(turn(-90, 0)).toStrictEqual(['at-rest', 0]);
});

test('a wheel counts in lines and in scrollports too', () => {
  const page = nested();
  page.wheel(0, 3, 'line');
  expect(page.offset()).toStrictEqual(at(0, 48));
  page.wheel(0, 1, 'page');
  expect(page.offset()).toStrictEqual(at(0, 148));
});

// The elements of `web-core-engine/src/lynx/` that are nested containers.

/** The content of a slot over its coordinator, whose header is 200 px high. */
function coordinator(scrolls = true): Played {
  return new Played(
    box({
      port: [400, 600],
      size: [400, 3000],
      user: 'y',
      capture: { y: 'nearest-forward' },
    }),
    box({
      port: [400, 600],
      size: [400, 800],
      user: scrolls ? 'y' : '',
      chains: 'x',
    }),
  );
}

test('a scroll in the slot folds the header first and unfolds it last', () => {
  const page = coordinator();
  for (
    const [step, folded, scrolled] of [
      [150, 150, 0],
      [150, 200, 100],
      [-50, 200, 50],
      [-150, 100, 0],
    ] as const
  ) {
    page.wheel(0, step);
    expect(page.offset(OUTER).y).toBeCloseTo(folded, 2);
    expect(page.offset(INNER).y).toBeCloseTo(scrolled, 2);
  }
});

test('a fling folds the header and goes on into the content', () => {
  const page = coordinator();
  page.press(500);
  for (let step = 1; step <= 5; step += 1) page.dragTo(500 - 30 * step);
  expect(page.offset(OUTER).y).toBeCloseTo(142, 2);
  page.release();
  page.run();
  expect(page.offset(OUTER).y).toBeCloseTo(200, 2);
  expect(page.offset(INNER).y).toBeGreaterThan(200);
});

test('a coordinator that is not user scrollable never folds', () => {
  const page = coordinator(false);
  page.wheel(0, 150);
  expect(page.offset(OUTER).y).toBe(0);
  expect(page.offset(INNER).y).toBe(150);
});

/** A scroll view over the container of a refresh view, which stands at its content, 170 px down: the placeholder of 120 px and the header of 50 px are above it. The timelines of the header decide in the engine whether it is a snap area, so `points` say so here. */
function refreshView(...points: number[]): Played {
  const page = new Played(
    box({ port: [200, 400], size: [200, 1000], user: 'y' }),
    box({
      port: [200, 400],
      size: [200, 740],
      user: 'y',
      chains: '',
      y: mandatory(...points.map((at) => point(at))),
    }),
  );
  page.command(place(170), OUTER);
  return page;
}

test('a pull on a refresh view rests on the header only when it is shown far enough', () => {
  for (
    const [pull, points, rest] of [
      [50, [120, 170], 120],
      [20, [170], 170],
    ] as const
  ) {
    const page = refreshView(...points);
    page.down(at(100, 200));
    page.moveTo(at(100, 208 + pull));
    expect(page.offset(OUTER).y).toBeCloseTo(170 - pull, 2);
    page.restThenRelease();
    page.run();
    expect(page.offset(OUTER).y).toBeCloseTo(rest, 2);
  }
});

test('a started refresh rests on the header and a finished one glides back', () => {
  const page = refreshView(120, 170);
  page.command(glide(at(0, 120)), OUTER);
  page.run();
  expect(page.offset(OUTER).y).toBeCloseTo(120, 2);
  page.command(glide(at(0, 170)), OUTER);
  expect(page.machine.moves()).toBe(true);
  page.run();
  expect(page.offset(OUTER).y).toBeCloseTo(170, 2);
});
