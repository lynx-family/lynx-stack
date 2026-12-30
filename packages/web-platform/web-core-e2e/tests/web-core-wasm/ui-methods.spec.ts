// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What a card's main-thread script is answered for a UI method of its nodes, in
// particular the rectangle of one. The page measures it: it is relative to the
// view, which here is not at the origin, and has the transforms of the ancestors.

import { expect } from '../../fixtures.js';
import { test } from './support/card-view.js';
import { desktop } from './support/input.js';

test.use(desktop);

const AT = { left: 20, top: 10 };

interface Answer {
  code: number;
  data?: Record<string, unknown>;
  /** Whether the call had returned when its callback ran. */
  returned: boolean;
}

test('a UI method is answered with a code, and boundingClientRect with a rectangle', async ({ card }) => {
  await card.show('basic-ref-main-invoke-ui-method');
  await card.view.evaluate((view, { left, top }) => {
    Object.assign(view.style, { left: `${left}px`, top: `${top}px` });
  }, AT);
  expect(
    await card.view.evaluate((view) => {
      const { left, top } = view.getBoundingClientRect();
      return { left, top };
    }),
  ).toEqual(AT);

  const answers = await card.run<Record<string, Answer>>(`(async () => {
    const page = __GetPageElement()
    const find = (selector) => __QuerySelector(page, selector, {})
    const call = (element, method, params) => new Promise((resolve) => {
      let returned = false
      __InvokeUIMethod(element, method, params, (result) => resolve({ ...result, returned }))
      returned = true
    })
    const target = find('#target')
    const before = await call(target, 'boundingClientRect', {})
    __AddInlineStyle(page, 'transform', 'translateX(30px)')
    const moved = await call(target, 'boundingClientRect', {})
    const scrolled = await call(find('#scroll-view'), 'scrollTo', { offset: 40, smooth: false })
    const indexed = await call(find('#scroll-view'), 'scrollTo', { index: 1, smooth: false })
    const unknown = await call(target, 'noSuchMethod', {})
    __AddInlineStyle(target, 'display', 'none')
    const boxless = await call(target, 'boundingClientRect', {})
    const boxlessMethod = await call(target, 'scrollTo', {})
    const never = __CreateView(0)
    __SetID(never, 'never')
    __AddInlineStyle(never, 'display', 'none')
    __AppendElement(page, never)
    const neverDrawn = await call(never, 'boundingClientRect', {})
    const detached = await call(__CreateView(0), 'boundingClientRect', {})
    __AddInlineStyle(target, 'display', 'linear')
    const back = await call(target, 'boundingClientRect', {})
    return { before, moved, scrolled, indexed, unknown, boxless, boxlessMethod, neverDrawn, detached, back }
  })()`);

  expect(
    Object.fromEntries(
      Object.entries(answers).map(([name, { code }]) => [name, code]),
    ),
  ).toEqual({
    before: 0,
    moved: 0,
    // The scroll-view has a `scrollTo` of its own.
    scrolled: 0,
    indexed: 0,
    unknown: 3,
    boxless: 0,
    // A method of a node with no box does nothing and succeeds.
    boxlessMethod: 0,
    neverDrawn: 0,
    detached: 2,
    back: 0,
  });
  expect(answers['before']!.returned).toBe(true);

  const left = (name: string) => Number(answers[name]!.data!['left']);
  expect(left('moved')).toBe(left('before') + 30);
  expect(left('moved')).toBe(
    await card.element('#target').evaluate(
      (target) => target.getBoundingClientRect().left,
    ) - AT.left,
  );
  expect(answers['moved']!.data).toHaveProperty('id', 'target');
  expect(answers['moved']!.data).not.toHaveProperty('dataset');

  // The rectangle a browser has for an element with no box is all zeros, and the
  // place of the view is taken from it.
  for (
    const [name, id] of [
      ['boxless', 'target'],
      ['neverDrawn', 'never'],
    ] as const
  ) {
    expect(answers[name]!.data, name).toEqual({
      id,
      left: -AT.left,
      right: -AT.left,
      top: -AT.top,
      bottom: -AT.top,
      width: 0,
      height: 0,
    });
  }
});
