// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { defineConfig } from '@rstest/core';

export default defineConfig({
  name: 'web-platform/web-core-wasm',
  include: [
    'tests/{builtins,cdp,client,engine,engine-worker,runtime,scroll}/*.test.ts',
  ],
  // `LAYOUT_OUTPUT` is false, as unless a program defines it; a test of the other build stubs the global.
  unstubGlobals: true,
  source: { define: { LAYOUT_OUTPUT: '(globalThis.LAYOUT_OUTPUT === true)' } },
  tools: {
    rspack(config) {
      // Resolve without the tsconfig solution. Its `paths` map each
      // `web-core-wasm:*` specifier to a source file for the type checker, and rstest bundles a
      // specifier it can resolve; one it cannot resolve becomes an external,
      // which is what each suite's `rstest.mockRequire` replaces.
      delete config.resolve?.tsConfig;
    },
  },
});
