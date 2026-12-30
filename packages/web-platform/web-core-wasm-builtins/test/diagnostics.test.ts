// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { expect, it } from '@rstest/core';
import { createDiagnostics } from '../src/diagnostics.ts';

it('reports the value itself, a warning as warn and anything else as error', () => {
  const reported: [level: string, error: unknown][] = [];
  const { reportError } = createDiagnostics({
    reportScriptError: (level, error) => {
      reported.push([level, error]);
    },
  });
  const error = new Error('render failed');
  reportError(error);
  reportError('warned', { level: 'warning' });
  reportError('errored', { level: 'error' });
  expect(reported).toEqual([
    ['error', error],
    ['warn', 'warned'],
    ['error', 'errored'],
  ]);
  expect(reported[0]![1]).toBe(error);
});
