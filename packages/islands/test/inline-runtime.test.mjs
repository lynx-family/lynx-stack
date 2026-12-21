// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { expect, rstest, test } from '@rstest/core';

test('inline registration is lazy, evaluates once and preserves an initialization error for retry', async () => {
  rstest.resetModules();
  const { registerInlineIsland, loadInlineIsland } = await import(
    '../lib/inline.js'
  );
  const load = rstest.fn()
    .mockImplementationOnce(() => {
      throw Error('failed');
    })
    .mockReturnValue({ create: () => undefined });
  expect(registerInlineIsland('entry', load)).toEqual({ name: 'entry' });
  expect(load).not.toHaveBeenCalled();
  expect(() => loadInlineIsland('entry')).toThrow('failed');
  const module = loadInlineIsland('entry');
  expect(loadInlineIsland('entry')).toBe(module);
  expect(load).toHaveBeenCalledTimes(2);
  expect(() => loadInlineIsland('missing')).toThrow('not registered');
});
