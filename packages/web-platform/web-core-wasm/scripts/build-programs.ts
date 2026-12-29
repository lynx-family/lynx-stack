// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Bundles the package's programs with esbuild: the engine's Worker
// (`ts/engine-worker/index.ts` to `dist/engine-worker/`); the background-thread
// Worker's (`ts/background/index.ts` to `dist/background/`); the decode worker
// (`ts/decode-worker/`), with the page module that speaks to it; and the
// inspector (`ts/cdp/index.ts` to `dist/cdp/`), a module of the page.
//
// The engine's Worker runs the program of a card (`ts/engine-realm/index.ts`)
// once per card. That program is bundled first, as one function whose
// parameters are the names `globalThis` and `cardHost`
// (`ts/engine-realm/card-host.ts`), and is the Worker's module
// `web-core-wasm:card`. So a call evaluates every module of it anew, over the
// card's scope, and the Worker is one request. The half of the inspector that is
// next to the engine (`ts/engine-worker/inspector.ts`) is a program beside it,
// which the Worker imports when a card is first inspected. It is not a chunk of
// a split build, for which esbuild also moves a helper out of the Worker's file.
//
// The program of a card carries the built-ins of `ts/builtins`: each engine
// name (`web-core-wasm:runtime`) resolves to the source file the directory's
// `tsconfig.json` maps it to, so this script holds no second list. Which
// modules it carries, and in which order they evaluate, is `bundles.json`'s.
// The script writes that list as one module, `web-core-wasm:builtins`, which
// imports each module in that order and names its namespace.
//
// The host module the built-ins import (`web-core-wasm-internal:host`) resolves
// to `ts/engine-realm/host/host.ts`. A built-in whose behaviour here is the
// browser's own rather than the shared module's is replaced the same way, by its
// engine name; the replacement importing that name gets the shared module. The
// wasm-bindgen glue is no part of a program: the engine's Worker loads it as a
// file of its own (`ts/engine-worker/instance.ts`).
//
// A card's program imports its realm dynamically, after the startup data has
// arrived. Its output is not split into chunks, so the realm is a part of
// the one text, which esbuild evaluates at that import: the built-ins are
// evaluated when the card needs them.
//
// The card the engine's Worker runs as a sample (`ts/engine-worker/warm-up.ts`)
// is Lynx XML that `@lynx-js/web-core/encode` makes a bundle.
//
// The background-thread Worker is `@lynx-js/web-core`'s and carries
// `@lynx-js/lynx-core`, which web-core imports dynamically and which stays in a
// file of its own. The decode worker is web-core's too. Its compiler of Lynx XML
// stays in files of its own, imported when such a card comes, and the compiler's
// wasm is instantiated by the module `wasmModule` writes, as esbuild has no
// loader for a wasm import. web-core's client Wasm (`dist/client/wasm.js`),
// which the worker uses only for loads this package never makes, is left out:
// esbuild does not follow the URLs the module names its files by.

import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { encodeLynxXML } from '@lynx-js/web-core/encode';
import { build, type BuildOptions, type Plugin } from 'esbuild';
import ts from 'typescript';

import type { BundleSections } from '../ts/runtime/protocol.ts';
import { bundleSections } from './bundle-sections.ts';

const crate = fileURLToPath(new URL('..', import.meta.url));
const sources = path.join(crate, 'ts/builtins');

/** The modules of each bundle, by the bundle's engine name. */
const layout = JSON.parse(
  readFileSync(path.join(sources, 'bundles.json'), 'utf8'),
) as Record<string, string[]>;

/** The `paths` of the built-ins' `tsconfig.json`. */
function sourcePaths(): Map<string, string> {
  const file = path.join(sources, 'tsconfig.json');
  const { config } = ts.readConfigFile(
    file,
    (name) => ts.sys.readFile(name),
  ) as {
    config: { compilerOptions: { paths: Record<string, string[]> } };
  };
  const paths = new Map<string, string>();
  for (const [name, [target]] of Object.entries(config.compilerOptions.paths)) {
    if (target !== undefined) paths.set(name, path.join(sources, target));
  }
  return paths;
}

const builtinPaths = sourcePaths();

interface Program {
  /** One module, or one that keeps its dynamic imports in files of their own. */
  as: 'module' | 'split';
  entry: string;
  /** The output, from the crate's directory. */
  outfile: string;
  /** The bundles of built-ins it carries. */
  bundles?: string[];
  /** What this package has in place of a built-in or a host module, by engine name. */
  hosts?: Record<string, string>;
  /** The other programs it imports when it needs them: the output, from its own, by the specifier. */
  imports?: Record<string, string>;
}

function builtinsModule(program: Program): string {
  const bundles: Record<string, string[]> = {};
  for (const name of program.bundles ?? []) {
    const members = layout[name];
    if (members === undefined) {
      throw new Error(`bundles.json has no bundle ${name}`);
    }
    bundles[name] = members;
  }
  const names = Object.values(bundles).flat();
  const imports = names.map((name, index) =>
    `import * as m${String(index)} from ${JSON.stringify(name)};`
  );
  const entries = names.map((name, index) =>
    `  ${JSON.stringify(name)}: m${String(index)},`
  );
  return [
    ...imports,
    `export const modules = {\n${entries.join('\n')}\n};`,
    `export const bundles = ${JSON.stringify(bundles)};`,
    '',
  ].join('\n');
}

function sectionsModule(sections: BundleSections): string {
  const members = Object.entries(sections).map(([name, value]) =>
    `${name}: ${
      typeof value === 'string'
        ? JSON.stringify(value)
        : `Uint8Array.from(atob('${
          Buffer.from(value as Uint8Array).toString('base64')
        }'), (byte) => byte.charCodeAt(0))`
    }`
  );
  return `export default { ${members.join(', ')} };`;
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
    name: 'web-core-wasm-builtins',
    setup(setup) {
      setup.onResolve(
        { filter: /^web-core-wasm:builtins$/ },
        () => ({ path: 'builtins', namespace: 'web-core-wasm' }),
      );
      for (const [name, file] of Object.entries(program.imports ?? {})) {
        setup.onResolve(
          { filter: /^\.\// },
          (args) => args.path === name ? { path: file, external: true } : null,
        );
      }
      setup.onResolve(
        { filter: /^web-core-wasm:card$/ },
        () => ({ path: 'card', namespace: 'web-core-wasm' }),
      );
      setup.onLoad(
        { filter: /^card$/, namespace: 'web-core-wasm' },
        async () => ({
          contents: await cardModule(),
          loader: 'js',
        }),
      );
      setup.onLoad(
        { filter: /^builtins$/, namespace: 'web-core-wasm' },
        () => ({
          contents: builtinsModule(program),
          loader: 'js',
          resolveDir: crate,
        }),
      );
      setup.onResolve(
        { filter: /^web-core-wasm(-internal)?(:.*)?$/ },
        (args) => {
          const host = program.hosts?.[args.path];
          if (
            host !== undefined && path.join(crate, host) !== args.importer
          ) return { path: path.join(crate, host) };
          const builtin = builtinPaths.get(args.path);
          if (builtin !== undefined) return { path: builtin };
          return {
            errors: [{
              text:
                `${args.path} is neither a built-in nor a host module of this program`,
            }],
          };
        },
      );
      setup.onLoad({ filter: /\.xml$/ }, ({ path: file }) => {
        const encoded = encodeLynxXML(readFileSync(file, 'utf8'));
        if (!encoded.success) throw new Error(`${file}: ${encoded.message}`);
        return {
          contents: sectionsModule(bundleSections(encoded.buffer)),
          loader: 'js',
        };
      });
      setup.onLoad(
        { filter: /web-core\/dist\/client\/wasm\.js$/ },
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

const card: Program = {
  entry: 'ts/engine-realm/index.ts',
  as: 'module',
  outfile: 'dist/engine-realm/index.js',
  bundles: ['web-core-wasm:core', 'web-core-wasm:main-thread'],
  hosts: {
    'web-core-wasm:diagnostics': 'ts/shared/diagnostics.ts',
    'web-core-wasm:frame': 'ts/engine-realm/frame.ts',
    'web-core-wasm-internal:host': 'ts/engine-realm/host/host.ts',
  },
};

const common: BuildOptions = {
  absWorkingDir: crate,
  bundle: true,
  platform: 'browser',
  target: 'chrome135',
  define: { LAYOUT_OUTPUT: 'true' },
  logLevel: 'warning',
  loader: { '.ttf': 'binary' },
};

/** The program of one card as a module that exports it as a function (`ts/engine-worker/card.d.ts`). */
async function cardModule(): Promise<string> {
  const { outputFiles } = await build({
    ...common,
    entryPoints: [card.entry],
    write: false,
    format: 'iife',
    globalName: 'program',
    keepNames: true,
    banner: { js: 'export function createCard(globalThis, cardHost) {' },
    footer: { js: 'return program.card;\n}' },
    plugins: [resolver(card)],
  });
  return outputFiles[0]!.text;
}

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
    entry: 'ts/background/index.ts',
    as: 'split',
    outfile: 'dist/background/index.js',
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
    // The card's program has its names already; the Worker's own need none.
    keepNames: program.entry !== 'ts/engine-worker/index.ts',
    metafile: true,
    plugins: [resolver(program)],
  });
  console.log(
    `${program.outfile}: ${
      String(result.metafile.outputs[program.outfile]?.bytes)
    } bytes of JavaScript`,
  );
}

// The font of the engine Worker's sample, whose licence asks for its text beside a
// copy.
copyFileSync(
  path.resolve(crate, '../web-core-engine/tests/fixtures/Ahem.LICENSE.md'),
  path.join(crate, 'dist/engine-worker/Ahem.LICENSE.md'),
);
