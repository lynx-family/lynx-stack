// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The production bundle of the client, `dist/client_prod`: the page's module
// `static/js/client.js` with the exports of `ts/client/index.ts`, and beside it
// what the sources name by `import()`, `new Worker(new URL(…))` and
// `new URL(…)`: the runtime, the two Workers, the inspector's half in the
// engine's Worker, the glue of the engine and the WebAssembly files.
//
// The modules in `dist/` and the declarations are those of the root TypeScript
// build (`tsconfig.json`).

import { fileURLToPath } from 'node:url';

import { defineConfig } from '@rsbuild/core';

/**
 * web-core's client WebAssembly, which its decode worker imports to turn styles
 * into browser CSS. No load of this package asks for that
 * (`ts/runtime/resource-loader.ts`). The key is a file and not a pattern of a
 * request, so it has the separators of the platform.
 */
const webCoreClientWasm = fileURLToPath(
  new URL('../wasm.js', import.meta.resolve('@lynx-js/web-core/decode-worker')),
);

export default defineConfig({
  source: {
    entry: {
      client: './ts/client/index.ts',
    },
  },
  resolve: {
    alias: {
      // An empty module in its place.
      [webCoreClientWasm]: false,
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
          // A card can read the name of a function or a class it is given, and
          // `abort.ts` of `@lynx-js/web-core-wasm-builtins` defines two globals
          // of a card by the names of their classes.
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
