// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { defineConfig } from '@rstest/core';

import build from './rsbuild.config.js';

export default defineConfig({
  name: 'web-platform/web-core-wasm',
  include: [
    'tests/{builtins,cdp,client,engine,engine-worker,runtime,scroll}/*.test.ts',
  ],
  // The decode worker runs in Node as the production bundle has it: without
  // web-core's client WebAssembly, and with the compiler of Lynx XML, whose
  // import of a `.wasm` file a bundler resolves.
  resolve: build.resolve,
  output: { bundleDependencies: ['@lynx-js/web-core/decode-worker'] },
});
