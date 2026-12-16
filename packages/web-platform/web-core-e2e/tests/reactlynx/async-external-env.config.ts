// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import path from 'node:path';

import { mergeRspeedyConfig, type Config } from '@lynx-js/rspeedy';
import { pluginExternalBundle } from '@lynx-js/external-bundle-rsbuild-plugin';

import { commonConfig } from './commonConfig.js';

const port = process.env['PORT'] ?? 3080;

const config: Config = mergeRspeedyConfig(commonConfig(), {
  plugins: [
    pluginExternalBundle({
      externalsPresets: { reactlynx: { async: true } },
      externals: {
        'counter-lib': {
          url:
            `http://localhost:${port}/resources/external-bundle/greeting.web.bundle`,
          libraryName: 'Counter',
          background: { sectionPath: 'counter' },
          mainThread: { sectionPath: 'counter__main-thread' },
          async: true,
        },
      },
      globalObject: 'globalThis',
    }),
  ],
  source: {
    entry: {
      'external-empty-first-screen': {
        import: path.join(import.meta.dirname, 'external-bundle', 'empty.jsx'),
        publicPath: '/dist/',
      },
      'async-external-env': {
        import: path.join(
          import.meta.dirname,
          'async-external-env',
          'index.jsx',
        ),
        publicPath: '/dist/',
      },
    },
  },
});

export default config;
