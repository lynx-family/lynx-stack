// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { options } from 'preact';
import { installDataOwner } from '../../src/core/data-owner.js';
import { RENDER } from '../../src/shared/render-constants.js';
import { expect, it } from 'vitest';
import { CommitContext } from '../../src/core/commit-context.js';

it('takes a stable commit without clearing reentrant work or a sibling', () => {
  const a = new CommitContext();
  const b = new CommitContext();
  a.flushOptions.triggerDataUpdated = true;
  b.flowIds = [1];
  b.flushOptions.__lynx_timing_flag = 'b';
  const first = b.take();
  expect(b.flowIds).toBeUndefined();
  expect(b.flushOptions).toEqual({});
  b.flowIds = [2];
  b.flushOptions.triggerDataUpdated = true;
  expect(first).toEqual({ flushOptions: { __lynx_timing_flag: 'b' }, flowIds: [1] });
  b.reset();
  expect(a.flushOptions.triggerDataUpdated).toBe(true);
  expect(b.flowIds).toBeUndefined();
  expect(b.flushOptions).toEqual({});
});

it('restores a missing render hook after uninstall', () => {
  const original = { ...options };
  try {
    delete options[RENDER];
    const uninstall = installDataOwner();
    expect(options[RENDER]).toBeTypeOf('function');
    uninstall();
    expect(options).not.toHaveProperty(RENDER);
  } finally {
    Object.assign(options, original);
  }
});
