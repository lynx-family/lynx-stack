// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from '@rstest/core';

export default defineConfig({
  name: 'lynxml-external',
  root: dirname(fileURLToPath(import.meta.url)),
  include: ['test/**/*.test.js'],
  testTimeout: 60_000,
  env: { NODE_ENV: 'test' },
  output: { externals: [/^@lynx-js\//, /^@rslib\//] },
});
