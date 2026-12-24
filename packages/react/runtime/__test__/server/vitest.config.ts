// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { createRequire } from 'node:module';
import * as path from 'node:path';

import type { UserConfigExport } from 'vitest/config';
import { defineConfig } from 'vitest/config';

const require = createRequire(import.meta.url);
const internalPreactRoot = path.dirname(require.resolve('preact/package.json'));

const config: UserConfigExport = defineConfig({
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'preact',
  },
  resolve: {
    dedupe: ['preact'],
    alias: [
      { find: /^preact$/, replacement: path.join(internalPreactRoot, 'dist/preact.mjs') },
      { find: /^preact\/compat$/, replacement: path.join(internalPreactRoot, 'compat/dist/compat.mjs') },
      { find: /^preact\/hooks$/, replacement: path.join(internalPreactRoot, 'hooks/dist/hooks.mjs') },
      {
        find: /^preact\/jsx-dev-runtime$/,
        replacement: path.join(internalPreactRoot, 'jsx-runtime/dist/jsxRuntime.mjs'),
      },
      { find: /^preact\/jsx-runtime$/, replacement: path.join(internalPreactRoot, 'jsx-runtime/dist/jsxRuntime.mjs') },
      { find: /^@lynx-js\/react\/server$/, replacement: path.resolve(__dirname, '../../src/server/index.ts') },
      { find: /^@lynx-js\/react\/hooks$/, replacement: path.resolve(__dirname, '../../src/server/hooks.ts') },
      {
        find: /^@lynx-js\/react\/server\/runtime$/,
        replacement: path.resolve(__dirname, '../../src/server/runtime.ts'),
      },
      {
        find: /^@lynx-js\/react\/server\/jsx-runtime$/,
        replacement: path.resolve(__dirname, '../../src/server/jsx-runtime.ts'),
      },
      {
        find: /^@lynx-js\/react\/server\/jsx-dev-runtime$/,
        replacement: path.resolve(__dirname, '../../src/server/jsx-dev-runtime.ts'),
      },
      { find: /^@lynx-js\/react$/, replacement: path.resolve(__dirname, '../../src/server/runtime.ts') },
    ],
  },
  test: {
    name: 'react/runtime-server',
    root: path.resolve(__dirname, '../..'),
    include: ['**/__test__/server/**/*.{test,spec}.{js,ts,jsx,tsx}'],
    server: {
      deps: {
        inline: [
          /\/node_modules\/(?:@lynx-js\/internal-preact|preact|preact-render-to-string)\//,
        ],
      },
    },
    coverage: {
      reportsDirectory: 'coverage/server',
      include: ['src/server/**'],
      exclude: ['src/server/**/*.d.ts'],
      thresholds: {
        lines: 100,
        functions: 100,
        branches: 100,
        statements: 100,
      },
    },
  },
});

export default config;
