// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { defineConfig } from '@rslib/core';

export default defineConfig({
  lib: [{
    format: 'iife',
    syntax: 'es2017',
    bundle: true,
    autoExtension: false,
    source: {
      entry: {
        mts: {
          import: './src/runtime/mts.ts',
          library: {
            type: 'this',
            name: 'LynxIslandRuntime',
            export: 'createIsland',
          },
        },
        bts: {
          import: './src/runtime/bts.ts',
          library: {
            type: 'this',
            name: 'LynxIslandRuntime',
            export: 'createBackgroundIsland',
          },
        },
      },
    },
    output: {
      target: 'web',
      autoExternal: false,
      minify: true,
      distPath: { root: './lib/iife' },
    },
  }],
});
