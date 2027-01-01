// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The Lynx elements that scroll, in compiled cards: where each opens and puts its
// parts, and where it comes to rest. The page is scrolled as a script does it, or
// by the element's own method, and by a finger where the background script of the
// card answers it. `scroll.spec.ts` has the wheel and the finger.

import { expect } from '../../fixtures.js';
import { type Part, test } from './support/card-view.js';
import { desktop } from './support/input.js';

test.use(desktop);

test.describe('the snap properties of a card', () => {
  const NAMES = [
    'scroll-snap-type',
    'scroll-padding-top',
    'overscroll-behavior-x',
    'overscroll-behavior-y',
  ];

  test('are kept from the browser, which gets the lengths and the overscroll', async ({ card }) => {
    await card.show('web-core-wasm-snap');
    expect(await card.styles('#snap', NAMES))
      .toEqual(['none', '10px', 'contain', 'none']);
    expect(
      await card.styles('#snap > .shifted', [
        'scroll-snap-align',
        'scroll-snap-stop',
        'scroll-margin-top',
      ]),
    ).toEqual(['none', 'normal', '5px']);
    expect(await card.styles('#pager', NAMES))
      .toEqual(['none', 'auto', 'auto', 'auto']);
  });

  test('end a scroll where an item meets the padding, less its margin', async ({ card }) => {
    await card.show('web-core-wasm-snap');
    await card.scroll('#snap', { top: 130 });
    await card.expectRest('snap', [0, 90]);
    await card.scroll('#snap', { top: 170 });
    await card.expectRest('snap', [0, 185]);
  });

  test('are not needed by a pager, which ends on a page', async ({ card }) => {
    await card.show('web-core-wasm-snap');
    // 0.7 of a page of 200 px.
    await card.scroll('#pager', { left: 140 });
    await card.expectRest('pager', [200, 0]);
  });

  test('that a card changes on a tap let the pager rest between two pages', async ({ card }) => {
    await card.show('web-core-wasm-snap');
    await card.element('#pager').click();
    // `contain-bounce` is the engine's own value.
    await expect.poll(() => card.styles('#pager', NAMES))
      .toEqual(['none', 'auto', 'contain', 'contain']);
    await card.scroll('#pager', { left: 140 });
    await card.expectRest('pager', [140, 0]);
  });
});

test('a scroll-view opens at the child initial-scroll-to-index names', async ({ card }) => {
  await card.show('basic-element-scroll-view-scroll-to-index');
  await card.expectOffset('#bounce-view', 0, 300);
});

for (
  const { type, ends } of [
    { type: 'scrolltolower', ends: [10_000, 0] },
    { type: 'scrolltoupper', ends: [0, 10_000] },
  ] as const
) {
  test(`a card hears ${type} once each time the end is reached`, async ({ page, card }) => {
    const heard: unknown[] = [];
    page.on('console', (message) => {
      // The card logs the event itself, which comes as an object.
      void message.args()[0]?.evaluate((event) => (event as Event).type)
        .then((type) => heard.push(type));
    });
    await card.show(`basic-element-scroll-view-event-${type}`);
    const [at, away] = ends;
    for (const times of [1, 2]) {
      await card.scroll('#bounce-view', { top: away });
      await card.expectOffset('#bounce-view', 0, Math.min(away, 300));
      await card.scroll('#bounce-view', { top: at });
      await expect.poll(() => heard).toEqual(Array(times).fill(type));
    }
  });
}

test('a pager has its pages in a row, and stays on the one it is scrolled to', async ({ card }) => {
  await card.show('basic-element-x-viewpager-ng-bindchange');
  const pages = (first: number): Part[] =>
    [0, 1, 2, 3].map((at) => [first + at, 0, 1, 1]);
  await card.expectParts('.viewpager-content', pages(0));
  await card.scroll('.viewpager-content', { left: 400 });
  await card.expectParts('.viewpager-content', pages(-1));
  await card.expectOffset('.viewpager-content', 400, 0);
});

test('a swiper opens at `current` and stays on the item it is scrolled to', async ({ card }) => {
  await card.show('basic-element-x-swiper-current');
  const SWIPER = '.page > *';
  await card.expectParts(
    SWIPER,
    [[-1, 0, 1, 1], [0, 0, 1, 1], [1, 0, 1, 1], [2, 0, 1, 1]],
  );
  // The card has two swipers side by side, so an item is 200 px wide.
  await card.scroll(SWIPER, { left: 400 });
  await card.expectOffset(SWIPER, 400, 0);
});

const MODES: [mode: string, items: Part[]][] = [
  [
    'flat-coverflow',
    [[0.2, 0, 0.6, 1], [0.8, 0, 0.6, 1], [1.4, 0, 0.6, 1], [2, 0, 0.6, 1]],
  ],
  [
    'carousel',
    [[0, 0, 0.8, 1], [0.8, 0, 0.8, 1], [1.6, 0, 0.8, 1], [2.4, 0, 0.8, 1]],
  ],
];
for (const [mode, items] of MODES) {
  test(`a swiper of the mode ${mode} has items narrower than itself`, async ({ card }) => {
    await card.show(`basic-element-x-swiper-mode-${mode}`);
    await card.expectParts('.page > *', items);
  });
}

test('a fold view folds its header up to the toolbar, which stays', async ({ card }) => {
  await card.show(
    'basic-element-x-foldview-ng-method-setFoldExpanded-overflow',
  );
  // 600 px tall: a toolbar of 200 px over a header of 400 px, and a slot of 400 px.
  await card.expectParts(
    '#foldview',
    [[0, 0, 0.7, 0.333], [0, 0, 0.8, 0.667], [0, 0.667, 0.9, 0.667]],
  );
  await card.invoke('#foldview', 'setFoldExpanded', {
    offset: 99_999,
    smooth: false,
  });
  await card.expectParts(
    '#foldview',
    [[0, 0, 0.7, 0.333], [0, -0.333, 0.8, 0.667], [0, 0.333, 0.9, 0.667]],
  );
  await card.expectOffset('#foldview', 0, 200);
});

test('a refresh view opens on its content, and its method pulls the header in', async ({ card }) => {
  await card.show('basic-element-x-refresh-view-demo');
  // 800 px tall, a header and a footer of 50 px, and past each a room of 30 %.
  await card.expectParts('.refresh-view', [
    [0, -0.362, 1, 0.3],
    [0, -0.062, 1, 0.063],
    [0, 0, 1, 1],
    [0, 1, 1, 0.063],
    [0, 1.063, 1, 0.3],
  ]);
  await card.invoke('.refresh-view', 'autoStartRefresh', {});
  await card.expectOffset('.refresh-view', 0, 240);
  await card.expectParts('.refresh-view', [
    [0, -0.3, 1, 0.3],
    [0, 0, 1, 0.063],
    [0, 0.063, 1, 1],
    [0, 1.063, 1, 0.063],
    [0, 1.125, 1, 0.3],
  ]);
});

test.describe('with fingers', () => {
  test.use({ hasTouch: true });

  test('a refresh view keeps the header or the footer a finger pulls in until the card ends it', async ({ card }) => {
    await card.show('basic-element-x-refresh-view-demo');
    const VIEW = '.refresh-view';
    const pull = async (by: number) => {
      const { x, y, width, height } = (await card.element(VIEW)
        .boundingBox())!;
      await card.drag({ x: x + width / 2, y: y + height / 4 }, 0, by);
    };
    // The content rests at 290 px, and the header and the footer are 50 px tall.
    await card.expectOffset(VIEW, 0, 290);
    await pull(90);
    await card.expectOffset(VIEW, 0, 240);
    await card.expectOffset(VIEW, 0, 290);

    await card.scroll('.scroll-view', { top: 10_000 });
    await pull(-90);
    await card.expectOffset(VIEW, 0, 340);
    await card.expectOffset(VIEW, 0, 290);
  });
});
