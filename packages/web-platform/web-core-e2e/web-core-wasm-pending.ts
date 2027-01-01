// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The tests of the project `web-core-wasm` that cannot pass yet, by reason.
// `fixtures.ts` reads the list. A test is taken off it when it can pass; the test
// is not edited for it. A key that names no test, or that is listed twice, fails
// `tests/web-core-wasm-pending.spec.ts`.
//
// The reasons:
//
// - `expected image not committed`: the test passes without its images. One of
//   them is listed in `accepted-differences.ts`, and the image of this runtime
//   has to be written on Linux and is not committed yet. It is skipped.
// - `not ruled`: this runtime differs from web-core, and it is not decided which
//   of the two is right. The second string says what differs. It is skipped.

export interface Pending {
  reason:
    | 'expected image not committed'
    | 'not ruled';
  observed?: string;
}

/** The key of a test: its file, its describe titles and its title. */
export const pendingKey = (titlePath: readonly string[]): string =>
  titlePath.join(' › ').replace(/^tests\//, '');

const EXPECTED_IMAGE_NOT_COMMITTED: readonly string[] = [
  'reactlynx.spec.ts › reactlynx3 tests › CSS inheritance › config-css-inheritance-default',
  'reactlynx.spec.ts › reactlynx3 tests › CSS inheritance › config-css-inheritance-false',
  'reactlynx.spec.ts › reactlynx3 tests › CSS inheritance › config-css-inheritance-true',
  'reactlynx.spec.ts › reactlynx3 tests › elements › text › basic-element-text-dynamic-text-style-update',
  'reactlynx.spec.ts › reactlynx3 tests › elements › text › basic-element-text-maxline-with-setData',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-overlay-ng › basic-element-x-overlay-ng-counter-test2-could-show-all',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-overlay-ng › basic-element-x-overlay-ng-playground-test-1',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-overlay-ng › basic-element-x-overlay-ng-playground-test-2',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-overlay-ng › basic-element-x-overlay-ng-playground-test-4-has-backdrop',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-refresh-view › basic-element-x-refresh-view-demo',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-circular-carousel',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-circular-coverflow',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-circular-flat-coverflow',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-current',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-method-scroll-to',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-mode-coverflow',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-page-margin',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-swiper-dynamic',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-vertical',
  'reactlynx.spec.ts › reactlynx3 tests › elements › x-viewpager-ng › basic-element-x-viewpager-ng-exposure',
];

const NOT_RULED: readonly (readonly [key: string, observed: string])[] = [
  [
    'reactlynx.spec.ts › reactlynx3 tests › apis › api-SelectorQuery',
    'The tag selector `text` finds the element here and not in web-core, so 5295 pixels of the image differ.',
  ],
  [
    'reactlynx.spec.ts › reactlynx3 tests › elements › x-swiper › basic-element-x-swiper-bindchange',
    'The swipe of the test, 100px in one burst, is a fling that passes the second item and ends on the third, so the last `change` has `current` 2. In web-core the browser ends it on the second.',
  ],
];

/** Every entry as it is listed, so that a key listed twice is here twice. */
export const PENDING_ENTRIES: readonly (readonly [string, Pending])[] = [
  ...EXPECTED_IMAGE_NOT_COMMITTED.map((key) =>
    [key, { reason: 'expected image not committed' }] as const
  ),
  ...NOT_RULED.map(([key, observed]) =>
    [key, { reason: 'not ruled', observed }] as const
  ),
];

export const WEB_CORE_WASM_PENDING: ReadonlyMap<string, Pending> = new Map(
  PENDING_ENTRIES,
);
