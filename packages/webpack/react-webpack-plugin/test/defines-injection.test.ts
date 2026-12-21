// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { rspack } from '@rspack/core';
import type { Compiler, EntryDescription } from '@rspack/core';
import { expect, it } from '@rstest/core';

import {
  DEFINES_FOR_SNAPSHOT_BUILD_INFO,
  DEFINES_FOR_WORKLET_BUILD_INFO,
} from '../src/Defines.js';
import type { Define } from '../src/Defines.js';
import { applyDefinesInjection } from '../src/DefinesInjection.js';
import { MAIN_THREAD_HMR } from '../src/hmr/enabled.js';
import { LAYERS } from '../src/layer.js';
import {
  boundaryKey,
  definesImportByBoundary,
} from '../src/loaders/defines-import-by-boundary.js';

it.each(['empty.js', 'lazy-importer.js'])(
  'serializes writes and rebuilds shared async boundaries once with %s',
  async fixture => {
    const context = path.dirname(fileURLToPath(import.meta.url));
    const outputPath = await fs.mkdtemp(path.join(tmpdir(), 'defines-serial-'));
    const entryPairs = [
      { mainThread: 'a__main-thread', background: 'a' },
      { mainThread: 'b__main-thread', background: 'b' },
    ];
    const entry: Record<string, EntryDescription> = {};
    for (const pair of entryPairs) {
      entry[pair.mainThread] = {
        import: `./fixtures/${fixture}`,
        layer: LAYERS.MAIN_THREAD,
      };
      entry[pair.background] = {
        import: `./fixtures/${fixture}`,
        layer: LAYERS.BACKGROUND,
      };
    }
    let pendingWrites = 0;
    let maxPendingWrites = 0;
    let entryWrites = 0;
    let rebuilds = 0;
    const overlappingReads: string[] = [];
    const compiler = rspack({
      context,
      mode: 'none',
      entry,
      resolve: {
        alias: {
          '@lynx-js/react/internal$': path.join(
            context,
            'fixtures/internal-stub.js',
          ),
        },
      },
      output: { path: outputPath, filename: '[name].js' },
      plugins: [(compiler: Compiler) => {
        // HMR injects a definition module even when an entry has no definitions.
        (compiler as unknown as Record<symbol, unknown>)[MAIN_THREAD_HMR] =
          true;
        applyDefinesInjection(
          compiler,
          entryPairs,
          'serial-defines-test',
        );
        compiler.hooks.thisCompilation.tap(
          'serial-defines-test',
          compilation => {
            const addEntry = compilation.addEntry.bind(compilation);
            compilation.addEntry = (context, dependency, options, callback) => {
              entryWrites++;
              pendingWrites++;
              maxPendingWrites = Math.max(maxPendingWrites, pendingWrites);
              addEntry(context, dependency, options, (...args) => {
                pendingWrites--;
                callback(...args);
              });
            };
            const rebuildModule = compilation.rebuildModule.bind(compilation);
            compilation.rebuildModule = (module, callback) => {
              rebuilds++;
              pendingWrites++;
              maxPendingWrites = Math.max(maxPendingWrites, pendingWrites);
              rebuildModule(module, (...args) => {
                pendingWrites--;
                callback(...args);
              });
            };
            const graph = compilation.moduleGraph;
            const getModule = graph.getModule.bind(graph);
            graph.getModule = dependency => {
              if (pendingWrites > 0) overlappingReads.push('getModule');
              return getModule(dependency);
            };
            const getOutgoingConnections = graph.getOutgoingConnections.bind(
              graph,
            );
            graph.getOutgoingConnections = module => {
              if (pendingWrites > 0) {
                overlappingReads.push('getOutgoingConnections');
              }
              return getOutgoingConnections(module);
            };
          },
        );
      }],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        compiler.run((error, stats) => {
          if (error || stats?.hasErrors()) {
            reject(
              error ?? new Error(stats!.toString({ all: false, errors: true })),
            );
          } else {
            resolve();
          }
        });
      });
      expect(entryWrites).toBe(4);
      expect(rebuilds).toBe(fixture === 'lazy-importer.js' ? 1 : 0);
      expect(pendingWrites).toBe(0);
      expect(overlappingReads).toEqual([]);
      expect(maxPendingWrites).toBe(1);
    } finally {
      await new Promise<void>((resolve, reject) =>
        compiler.close(error => error ? reject(error) : resolve())
      );
      await fs.rm(outputPath, { recursive: true, force: true });
    }
  },
);

const testDefine = (id: string, code: string): Define => ({
  id,
  code,
  runtimeRequirements: { mainThreadProgrammability: true },
});

it('intersects definitions across cyclic async paths and propagates shrunk sets', async () => {
  const context = path.dirname(fileURLToPath(import.meta.url));
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(tmpdir(), 'defines-cyclic-')),
  );
  const importsSym = Symbol.for('lynx-test:defines-imports');
  const cliqueSize = 10;
  const files: Record<string, string> = {
    'loader.cjs': `const sym = Symbol.for('lynx-test:defines-imports');
module.exports = function (s) {
  const req = this._compiler[sym].get((this._module.layer || '') + '|' + this.resourcePath);
  return req ? s + '\\nimport ' + JSON.stringify(req) + ';' : s;
};\n`,
    'entry-a.js': `export const load = () => import('./mid.js');\n`,
    'entry-b.js': `export const load = () => import('./c0.js');\n`,
    'mid.js':
      `export const leaf = () => import('./leaf.js');\nexport const back = () => import('./c0.js');\n`,
    'leaf.js': `export const ready = true;\n`,
  };
  for (let i = 0; i < cliqueSize; i++) {
    const edges = Array.from(
      { length: cliqueSize },
      (_, j) =>
        j === i ? '' : `export const c${j} = () => import('./c${j}.js');`,
    ).filter(Boolean);
    if (i === cliqueSize - 1) {
      edges.push(`export const mid = () => import('./mid.js');`);
    }
    files[`c${i}.js`] = `${edges.join('\n')}\n`;
  }
  await Promise.all(
    Object.entries(files).map(([name, src]) =>
      fs.writeFile(path.join(root, name), src)
    ),
  );

  let rebuilds = 0;
  const compiler = rspack({
    context: root,
    mode: 'none',
    experiments: { layers: true },
    optimization: { innerGraph: false },
    entry: {
      'a__main-thread': { import: './entry-a.js', layer: LAYERS.MAIN_THREAD },
      a: { import: './entry-a.js', layer: LAYERS.BACKGROUND },
      'b__main-thread': { import: './entry-b.js', layer: LAYERS.MAIN_THREAD },
      b: { import: './entry-b.js', layer: LAYERS.BACKGROUND },
    },
    resolve: {
      alias: {
        '@lynx-js/react/internal$': path.join(
          context,
          'fixtures/internal-stub.js',
        ),
      },
    },
    module: {
      rules: [{
        test: /\.js$/,
        issuerLayer: LAYERS.MAIN_THREAD,
        loader: path.join(root, 'loader.cjs'),
      }],
    },
    output: {
      path: path.join(root, 'dist'),
      filename: '[name].js',
      chunkFilename: 'async-[id].js',
    },
    plugins: [(compiler: Compiler) => {
      (compiler as unknown as Record<symbol, unknown>)[importsSym] =
        definesImportByBoundary(compiler);
      applyDefinesInjection(compiler, [
        { mainThread: 'a__main-thread', background: 'a' },
        { mainThread: 'b__main-thread', background: 'b' },
      ], 'cyclic-intersect-test');
      compiler.hooks.thisCompilation.tap('cyclic-intersect-test', comp => {
        const orig = comp.rebuildModule.bind(comp);
        comp.rebuildModule = (mod, cb) => {
          rebuilds++;
          orig(mod, cb);
        };
        comp.hooks.succeedModule.tap('cyclic-intersect-test', mod => {
          const res = (mod as { resource?: string }).resource ?? '';
          if (!mod.layer) return;
          if (res.endsWith('entry-a.js')) {
            mod.buildInfo![DEFINES_FOR_SNAPSHOT_BUILD_INFO] = [
              testDefine('both-snap', 'globalThis.bothSnap = 1;'),
              testDefine('a-only-snap', 'globalThis.aOnlySnap = 1;'),
            ];
            mod.buildInfo![DEFINES_FOR_WORKLET_BUILD_INFO] = [
              testDefine('a-only-worklet', 'globalThis.aOnlyWorklet = 1;'),
            ];
          } else if (res.endsWith('entry-b.js')) {
            mod.buildInfo![DEFINES_FOR_SNAPSHOT_BUILD_INFO] = [
              testDefine('both-snap', 'globalThis.bothSnap = 1;'),
            ];
          } else if (res.endsWith('mid.js')) {
            mod.buildInfo![DEFINES_FOR_SNAPSHOT_BUILD_INFO] = [
              testDefine('mid-local', 'globalThis.midLocal = 1;'),
            ];
          } else if (
            mod.layer === LAYERS.BACKGROUND && res.endsWith('leaf.js')
          ) {
            mod.buildInfo![DEFINES_FOR_SNAPSHOT_BUILD_INFO] = [
              testDefine('both-snap', 'globalThis.bothSnap = 1;'),
              testDefine('mid-local', 'globalThis.midLocal = 1;'),
              testDefine('a-only-snap', 'globalThis.aOnlySnap = 1;'),
            ];
            mod.buildInfo![DEFINES_FOR_WORKLET_BUILD_INFO] = [
              testDefine('a-only-worklet', 'globalThis.aOnlyWorklet = 1;'),
            ];
          }
        });
      });
    }],
  });

  try {
    await new Promise<void>((resolve, reject) => {
      compiler.run((err, stats) =>
        err || stats?.hasErrors()
          ? reject(err ?? new Error(stats!.toString({ errors: true })))
          : resolve()
      );
    });
    expect(rebuilds).toBe(1);
    expect(
      definesImportByBoundary(compiler).has(
        boundaryKey(LAYERS.MAIN_THREAD, path.join(root, 'mid.js')),
      ),
    ).toBe(false);
    const distDir = path.join(root, 'dist');
    const distFiles = await fs.readdir(distDir);
    const chunks = await Promise.all(
      distFiles
        .filter(name => name.startsWith('async-'))
        .map(name => fs.readFile(path.join(distDir, name), 'utf-8')),
    );
    const asyncOut = chunks.join('\n');
    expect(asyncOut).toContain('globalThis.aOnlySnap = 1;');
    expect(asyncOut).toContain('globalThis.aOnlyWorklet = 1;');
    expect(asyncOut).not.toContain('globalThis.bothSnap = 1;');
    expect(asyncOut).not.toContain('globalThis.midLocal = 1;');
  } finally {
    await new Promise<void>((resolve, reject) =>
      compiler.close(err => err ? reject(err) : resolve())
    );
    await fs.rm(root, { recursive: true, force: true });
  }
});

it('keeps missing paired imports in their own scope across watch rebuilds', async () => {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(tmpdir(), 'defines-externals-')),
  );
  const boundary = path.join(root, 'boundary.js');
  const imports = Symbol.for('lynx-test:paired-imports');
  await fs.writeFile(
    path.join(root, 'main.js'),
    `import 'ui/main'; import('./boundary.js');`,
  );
  await fs.writeFile(boundary, `import 'widget';`);
  // Model the main-thread loader after it drops the background-only component.
  await fs.writeFile(
    path.join(root, 'loader.cjs'),
    `
    module.exports = function () {
      const map = this._compiler[Symbol.for('lynx-test:paired-imports')];
      const request = map.get(this._module.layer + '|' + this.resourcePath);
      return request ? 'import ' + JSON.stringify(request) + ';' : '';
    };
  `,
  );
  await fs.writeFile(
    path.join(root, 'background.js'),
    `
    import 'ui/background';
    import 'card';
    import 'background-only';
    export const load = () => import('lazy');
    import('./boundary.js');
  `,
  );
  const compiler = rspack({
    context: root,
    mode: 'none',
    entry: {
      main: { import: './main.js', layer: LAYERS.MAIN_THREAD },
      background: { import: './background.js', layer: LAYERS.BACKGROUND },
    },
    cache: true,
    module: {
      rules: [{
        test: /boundary\.js$/,
        issuerLayer: LAYERS.MAIN_THREAD,
        loader: path.join(root, 'loader.cjs'),
      }],
    },
    externals: {
      '@lynx-js/react/internal': 'var globalThis.ReactInternal',
      'ui/main': 'var globalThis.MainUI',
      'ui/background': 'var globalThis.BackgroundUI',
      'card': 'var globalThis.Card',
      'background-only': 'var globalThis.BackgroundOnly',
      'lazy': 'var globalThis.Lazy',
      'widget': 'var globalThis.Widget',
    },
    output: { path: root, filename: '[name].bundle.js' },
    plugins: [(compiler: Compiler) => {
      const key = Symbol.for('@lynx-js/externals-loading:paired-libraries');
      Object.assign(compiler, {
        [imports]: definesImportByBoundary(compiler),
        [key]: new Map([
          ['ui/main', 'UI'],
          ['ui/background', 'UI'],
          ['card', 'Card'],
          ['lazy', 'Lazy'],
          ['widget', 'Widget'],
        ]),
      });
      applyDefinesInjection(compiler, [
        { mainThread: 'main', background: 'background' },
      ], 'paired-externals-test');
    }],
  });
  try {
    await new Promise<void>((resolve, reject) => {
      let builds = 0;
      compiler.watch({ aggregateTimeout: 25 }, (err, stats) => {
        if (err || stats?.hasErrors()) {
          reject(err ?? new Error(stats!.toString({ errors: true })));
        } else if (
          !definesImportByBoundary(compiler).has(
            boundaryKey(LAYERS.MAIN_THREAD, boundary),
          )
        ) {
          reject(new Error('Missing external import on build ' + (builds + 1)));
        } else if (++builds === 1) {
          void fs.appendFile(path.join(root, 'main.js'), '\n// unrelated edit')
            .catch(reject);
        } else {
          resolve();
        }
      });
    });
    const main = await fs.readFile(path.join(root, 'main.bundle.js'), 'utf8');
    expect(main).toContain('globalThis.MainUI');
    expect(main).toContain('globalThis.Card');
    expect(main).not.toContain('globalThis.BackgroundUI');
    expect(main).not.toContain('globalThis.BackgroundOnly');
    expect(main).not.toContain('globalThis.Lazy');
  } finally {
    await new Promise<void>((resolve, reject) =>
      compiler.close(err => err ? reject(err) : resolve())
    );
    await fs.rm(root, { recursive: true, force: true });
  }
});
