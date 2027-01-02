// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The production bundle of the client, `dist/client_prod`: the page's module
// `static/js/client.js` with the exports of `ts/client/index.ts`, and beside it
// what the sources name by `import()`, `new Worker(new URL(…))` and
// `new URL(…)`: the runtime, the engine and background Workers, the inspector's
// half in the engine's Worker, the lazy Lynx XML compiler chunk, the glue of
// the engine and the WebAssembly files.
//
// The modules in `dist/` and the declarations are those of the root TypeScript
// build (`tsconfig.json`).

import { defineConfig } from '@rsbuild/core';

export default defineConfig({
  source: {
    entry: {
      client: './ts/client/index.ts',
    },
  },
  output: {
    sourceMap: {
      js: 'source-map',
    },
    distPath: {
      root: './dist/client_prod',
    },
    filename: {
      js: '[name].js',
    },
    assetPrefix: 'auto',
    module: true,
    minify: {
      jsOptions: {
        minimizerOptions: {
          // A card can read the `name` of a function or a class it is given.
          compress: { keep_classnames: true, keep_fnames: true },
          mangle: { keep_classnames: true, keep_fnames: true },
        },
      },
    },
  },
  splitChunks: false,
  tools: {
    htmlPlugin: false,
    rspack: {
      // Keeps the exports of the entry.
      output: { library: { type: 'module' } },
    },
  },
});
