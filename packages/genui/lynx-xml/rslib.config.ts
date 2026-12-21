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

const lynxXmlExternals = [
  '@lynx-js/lynx-xml/parser',
  '@lynx-js/lynx-xml/transform',
];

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
        // Keep CommonJS eslint-scope external for server bundling and rely on
        // @lynx-js/genui's declared @lynx-js/lynx-xml dependency across entries.
        externals: ['eslint-scope', ...lynxXmlExternals],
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
        externals: lynxXmlExternals,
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
