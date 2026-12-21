// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { fileURLToPath } from 'node:url';

import type { RslibConfig } from '@rslib/core';
import { defineConfig } from '@rslib/core';

const dts = {
  bundle: true,
  typescriptPath: fileURLToPath(
    import.meta.resolve('@typescript/native'),
  ),
};

const config: RslibConfig = defineConfig({
  lib: [
    {
      id: 'index',
      format: 'esm',
      syntax: 'es2022',
      source: {
        entry: {
          index: './src/index.ts',
        },
        tsconfigPath: './tsconfig.build.json',
      },
      output: {
        autoExternal: false,
        // Bundle CommonJS dependencies only in the consuming server executable.
        externals: ['eslint-scope'],
      },
      dts,
    },
    {
      id: 'output',
      format: 'esm',
      syntax: 'es2022',
      source: {
        entry: {
          output: './src/output.ts',
        },
        tsconfigPath: './tsconfig.build.json',
      },
      output: {
        autoExternal: false,
      },
      dts,
    },
  ],
  tools: {
    rspack: {
      module: {
        rules: [
          {
            test: /\.(?:md|js)$/,
            resourceQuery: /raw/,
            type: 'asset/source',
          },
        ],
      },
    },
  },
});

export default config;
