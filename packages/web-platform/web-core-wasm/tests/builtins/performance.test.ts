// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { describe, expect, it, rstest } from '@rstest/core';
import {
  createPipelineHooks,
  pipelineNumber,
} from '../../ts/builtins/performance.ts';

describe('pipeline hooks', () => {
  it('unpack ReactLynx\'s options into primitive host arguments', () => {
    const host = {
      generatePipelineId: rstest.fn(() => 41),
      onPipelineStart: rstest.fn(),
      markPipelineTiming: rstest.fn(),
      bindPipelineTimingFlag: rstest.fn(),
    };
    const hooks = createPipelineHooks(host);
    const options = hooks._generatePipelineOptions();
    expect(options).toEqual({ pipelineID: '41', needTimestamps: false });
    hooks._onPipelineStart('41', {
      ...options,
      needTimestamps: true,
      pipelineOrigin: 'updateTriggeredByBts',
      dsl: 'reactLynx',
      stage: 'update',
    });
    expect(host.onPipelineStart).toHaveBeenCalledWith(
      41,
      'updateTriggeredByBts',
      'reactLynx',
      'update',
      1,
    );
    // An SDK before 3.0 passes no options.
    hooks._onPipelineStart('41');
    expect(host.onPipelineStart).toHaveBeenLastCalledWith(41, '', '', '', 0);
    hooks._markTiming('41', 'diffVdomStart');
    expect(host.markPipelineTiming).toHaveBeenCalledWith(41, 'diffVdomStart');
    hooks._bindPipelineIdWithTimingFlag('41', 'flag');
    expect(host.bindPipelineTimingFlag).toHaveBeenCalledWith(41, 'flag');
  });

  it('names no pipeline for an id that is not one', () => {
    expect(pipelineNumber('7')).toBe(7);
    for (const id of [undefined, '', 'x', '1.5', -1, 0]) {
      expect(pipelineNumber(id)).toBe(0);
    }
  });
});
