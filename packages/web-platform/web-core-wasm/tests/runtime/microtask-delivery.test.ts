// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The delivery rule between a view and its engine
// (`ts/runtime/microtask-delivery.ts`), without a browser.

import { expect, test } from '@rstest/core';

import { deliverInMicrotasks } from '../../ts/runtime/microtask-delivery.ts';

test('messages arrive in order, not inside the call that posts them, and before the next task', async () => {
  const log: string[] = [];
  let inside = 0;
  const handling = (what: string, run: () => void): void => {
    expect(inside, `${what} is handled inside another`).toBe(0);
    inside += 1;
    log.push(what);
    run();
    inside -= 1;
  };
  const toMain = deliverInMicrotasks((message: string) => {
    handling(`main ${message}`, () => {
      if (message === 'a') toEngine('answer');
    });
  });
  const toEngine = deliverInMicrotasks((message: string) => {
    handling(`engine ${message}`, () => {
      if (message === 'one') {
        toMain('a');
        toMain('b');
      }
    });
  });
  setTimeout(() => log.push('next task'), 0);
  toEngine('one');
  toEngine('two');
  log.push('posted');
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(log).toStrictEqual([
    'posted',
    'engine one',
    'engine two',
    'main a',
    'main b',
    'engine answer',
    'next task',
  ]);
});
