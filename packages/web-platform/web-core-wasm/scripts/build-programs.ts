// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Bundles the package's programs with esbuild: the engine's Worker
// (`ts/engine-worker/index.ts` to `dist/engine-worker/`); the decode worker
// (`ts/decode-worker/`), with the page module that speaks to it; and the
// inspector (`ts/cdp/index.ts` to `dist/cdp/`), a module of the page.
//
// The engine's Worker carries the program of a card (`ts/engine-realm/`), so
// it is one request. The half of the inspector that is next to the engine
// (`ts/engine-worker/inspector.ts`) is a program beside it, which the Worker
// imports when a card is first inspected. It is not a chunk of a split build,
// for which esbuild also moves a helper out of the Worker's file.
//
// The wasm-bindgen glue is no part of a program: the engine's Worker loads it as
// a file of its own (`ts/engine-worker/instance.ts`). A function of the Worker
// keeps its name in the output, since a card can read it.
//
// The decode worker is `@lynx-js/web-core`'s. Its compiler of Lynx XML
// stays in files of its own, imported when such a card comes, and the compiler's
// wasm is instantiated by the module `wasmModule` writes, as esbuild has no
// loader for a wasm import. web-core's client Wasm (`dist/client/wasm.js`),
// which the worker uses only for loads this package never makes, is left out:
// esbuild does not follow the URLs the module names its files by.

import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build, type BuildOptions, type Plugin } from 'esbuild';

const crate = fileURLToPath(new URL('..', import.meta.url));

interface Program {
  /** One module, or one that keeps its dynamic imports in files of their own. */
  as: 'module' | 'split';
  entry: string;
  /** The output, from the crate's directory. */
  outfile: string;
  /** The other programs it imports when it needs them: the output, from its own, by the specifier. */
  imports?: Record<string, string>;
}

/** The exports of the wasm file beside the output, instantiated with the modules it imports. */
function wasmModule(file: string): string {
  const module = new WebAssembly.Module(readFileSync(file));
  const imports = [
    ...new Set(WebAssembly.Module.imports(module).map((entry) => entry.module)),
  ].map((name) => JSON.stringify(name));
  const names = WebAssembly.Module.exports(module).map(({ name }) => name);
  return [
    ...imports.map((name, index) =>
      `import * as i${String(index)} from ${name};`
    ),
    `const { instance } = await WebAssembly.instantiateStreaming(`,
    `  fetch(new URL('./${path.basename(file)}', import.meta.url)),`,
    `  { ${
      imports.map((name, index) => `${name}: i${String(index)}`).join(', ')
    } },`,
    ');',
    `export const { ${names.join(', ')} } = instance.exports;`,
  ].join('\n');
}

function resolver(program: Program): Plugin {
  return {
    name: 'web-core-wasm-programs',
    setup(setup) {
      for (const [name, file] of Object.entries(program.imports ?? {})) {
        setup.onResolve(
          { filter: /^\.\// },
          (args) => args.path === name ? { path: file, external: true } : null,
        );
      }
      setup.onLoad(
        // Either separator: the path is the platform's.
        { filter: /web-core[\\/]dist[\\/]client[\\/]wasm\.js$/ },
        () => ({ contents: 'export const wasmInstance = undefined;' }),
      );
      setup.onLoad({ filter: /\.wasm$/ }, ({ path: file }) => {
        const out = path.join(crate, path.dirname(program.outfile));
        mkdirSync(out, { recursive: true });
        copyFileSync(file, path.join(out, path.basename(file)));
        return { contents: wasmModule(file), loader: 'js' };
      });
    },
  };
}

const common: BuildOptions = {
  absWorkingDir: crate,
  bundle: true,
  platform: 'browser',
  target: 'chrome135',
  keepNames: true,
  logLevel: 'warning',
};

const programs: Program[] = [
  {
    entry: 'ts/engine-worker/index.ts',
    as: 'module',
    outfile: 'dist/engine-worker/index.js',
    imports: { './inspector.ts': './inspector.js' },
  },
  {
    entry: 'ts/engine-worker/inspector.ts',
    as: 'module',
    outfile: 'dist/engine-worker/inspector.js',
  },
  {
    entry: 'ts/decode-worker/index.ts',
    as: 'split',
    outfile: 'dist/decode-worker/index.js',
  },
  {
    entry: 'ts/runtime/resource-loader.ts',
    as: 'module',
    outfile: 'dist/runtime/resource-loader.js',
  },
  {
    entry: 'ts/cdp/index.ts',
    as: 'module',
    outfile: 'dist/cdp/index.js',
  },
];

function output({ entry, outfile, as }: Program): BuildOptions {
  if (as === 'split') {
    return {
      entryPoints: [entry],
      outdir: path.dirname(outfile),
      chunkNames: '[name]-[hash]',
      splitting: true,
      format: 'esm',
    };
  }
  return {
    entryPoints: [entry],
    outfile,
    format: 'esm',
  };
}

for (const program of programs) {
  const result = await build({
    ...common,
    ...output(program),
    metafile: true,
    plugins: [resolver(program)],
  });
  console.log(
    `${program.outfile}: ${
      String(result.metafile.outputs[program.outfile]?.bytes)
    } bytes of JavaScript`,
  );
}
