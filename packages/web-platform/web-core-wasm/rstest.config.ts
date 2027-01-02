// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { defineConfig } from '@rstest/core';

export default defineConfig({
  name: 'web-platform/web-core-wasm',
  include: [
    'tests/{cdp,client,engine,engine-realm,engine-worker,runtime,scroll}/*.test.ts',
  ],
});
