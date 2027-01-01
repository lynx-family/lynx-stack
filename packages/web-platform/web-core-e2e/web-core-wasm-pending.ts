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
// - `not ruled`: this runtime differs from web-core, and it is not decided which
//   of the two is right. The second string says what differs. It is skipped.

export interface Pending {
  reason: 'not ruled';
  observed?: string;
}

/** The key of a test: its file, its describe titles and its title. */
export const pendingKey = (titlePath: readonly string[]): string =>
  titlePath.join(' › ').replace(/^tests\//, '');

const NOT_RULED: readonly (readonly [key: string, observed: string])[] = [
  [
    'reactlynx.spec.ts › reactlynx3 tests › apis › api-SelectorQuery',
    'The tag selector `text` finds the element here and not in web-core, so 5295 pixels of the image differ.',
  ],
];

/** Every entry as it is listed, so that a key listed twice is here twice. */
export const PENDING_ENTRIES: readonly (readonly [string, Pending])[] = [
  ...NOT_RULED.map(([key, observed]) =>
    [key, { reason: 'not ruled', observed }] as const
  ),
];

export const WEB_CORE_WASM_PENDING: ReadonlyMap<string, Pending> = new Map(
  PENDING_ENTRIES,
);
