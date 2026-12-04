// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { afterEach, expect, it, vi } from 'vitest';

const key = Symbol.for('__LYNX_MAIN_THREAD_RELOAD_COMPLETER__');
const previous = lynx[key];
afterEach(() => {
  if (previous === undefined) delete lynx[key];
  else lynx[key] = previous;
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([true, false, undefined])('registers the Snapshot reload completer only on MTS (%s)', async main => {
  vi.resetModules();
  vi.stubGlobal('__MAIN_THREAD__', main);
  vi.stubGlobal('__EXPERIMENTAL_RE_EVAL_JS_ON_RELOAD__', true);
  const sentinel = vi.fn();
  lynx[key] = sentinel;
  const { completeMainThreadReload } = await import('../../../src/snapshot/lifecycle/reload');
  expect(lynx[key]).toBe(main ? completeMainThreadReload : sentinel);
});
