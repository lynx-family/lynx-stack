// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { expect, test } from '@rstest/core';

test.each(['current', 'legacy'])(
  'configured XML uses the shared loader and joins the %s host bundle',
  async host => {
    // Build tools run in Node, outside the ReactLynx component test transform.
    const { stdout } = await promisify(execFile)(process.execPath, [
      fileURLToPath(new URL('./fixtures/build-inline.mjs', import.meta.url)),
      host,
    ], { timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
    expect(stdout).toContain('inline-build-verified');
  },
  65000,
);
