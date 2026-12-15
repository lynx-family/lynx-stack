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

function define(id: string, code: string): Define {
  return { id, code };
}

it('intersects inherited definitions across cyclic paths and propagates shrunk sets to children', async () => {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(tmpdir(), 'defines-intersect-')),
  );
  const past = new Date(Date.now() - 5000);
  const importsSymbol = Symbol.for('lynx-test:defines-imports');
  const loaderPath = path.join(root, 'inject-loader.cjs');
  const writeFixture = async (file: string, content: string) => {
    const fullPath = path.join(root, file);
    await fs.writeFile(fullPath, content);
    await fs.utimes(fullPath, past, past);
  };
  await Promise.all([
    writeFixture(
      'inject-loader.cjs',
      `const sym = Symbol.for('lynx-test:defines-imports');
module.exports = function (source) {
  const imports = this._compiler[sym];
  const layer = (this._module && this._module.layer) || '';
  const req = imports && imports.get(layer + '|' + this.resourcePath);
  return req ? source + '\\nimport ' + JSON.stringify(req) + ';' : source;
};
`,
    ),
    writeFixture('internal-stub.js', 'export {};\n'),
    // Entry A defines `both-snap`, `a-only-snap`, and `a-only-worklet` on the
    // main thread and reaches `mid.js` in one hop, so `mid.js` is popped and
    // initializes `leaf.js` before Entry B's longer `hop.js -> mid.js` path
    // shrinks `mid.js`'s present set.
    writeFixture(
      'entry-a.js',
      `export const loadMid = () => import('./mid.js');\n`,
    ),
    writeFixture(
      'entry-b.js',
      `export const loadHop = () => import('./hop.js');\n`,
    ),
    writeFixture('hop-owner.js', 'export const hopOwner = 1;\n'),
    writeFixture(
      'hop.js',
      `import './hop-owner.js';\nexport const loadMid = () => import('./mid.js');\n`,
    ),
    writeFixture(
      'mid.js',
      `export const loadLeaf = () => import('./leaf.js');
export const loadHop = () => import('./hop.js');
`,
    ),
    writeFixture('leaf-owner.js', 'export const leafOwner = 1;\n'),
    writeFixture(
      'leaf.js',
      `import './leaf-owner.js';\nexport const leaf = 'ready';\n`,
    ),
  ]);

  const entryPairs = [
    { mainThread: 'a__main-thread', background: 'a' },
    { mainThread: 'b__main-thread', background: 'b' },
  ];
  let activeLeafDefines = true;
  let activeHopDefines = false;
  let pendingWrites = 0;
  let maxPendingWrites = 0;
  let rebuilds = 0;
  const overlappingReads: string[] = [];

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
        '@lynx-js/react/internal$': path.join(root, 'internal-stub.js'),
      },
    },
    module: {
      rules: [
        {
          test: /\.js$/,
          issuerLayer: LAYERS.MAIN_THREAD,
          loader: loaderPath,
        },
      ],
    },
    output: {
      path: path.join(root, 'dist'),
      filename: '[name].js',
      chunkFilename: 'async-[id].js',
    },
    plugins: [(compiler: Compiler) => {
      (compiler as unknown as Record<symbol, unknown>)[importsSymbol] =
        definesImportByBoundary(compiler);
      applyDefinesInjection(compiler, entryPairs, 'intersect-defines-test');
      compiler.hooks.thisCompilation.tap(
        'intersect-defines-test',
        compilation => {
          rebuilds = 0;
          maxPendingWrites = 0;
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
          const getOutgoingConnections = graph.getOutgoingConnections.bind(
            graph,
          );
          graph.getOutgoingConnections = module => {
            if (pendingWrites > 0) {
              overlappingReads.push('getOutgoingConnections');
            }
            return getOutgoingConnections(module);
          };

          compilation.hooks.succeedModule.tap(
            'intersect-defines-test',
            module => {
              const resource = (module as { resource?: string }).resource ?? '';
              const isMain = module.layer === LAYERS.MAIN_THREAD;
              const isBg = module.layer === LAYERS.BACKGROUND;
              if (!isMain && !isBg) {
                return;
              }
              if (resource.endsWith('entry-a.js')) {
                module.buildInfo![DEFINES_FOR_SNAPSHOT_BUILD_INFO] = [
                  define('both-snap', 'globalThis.bothSnap = true;'),
                  define('a-only-snap', 'globalThis.aOnlySnap = true;'),
                ];
                module.buildInfo![DEFINES_FOR_WORKLET_BUILD_INFO] = [{
                  ...define(
                    'a-only-worklet',
                    'globalThis.aOnlyWorklet = true;',
                  ),
                  runtimeRequirements: { mainThreadProgrammability: true },
                }];
              } else if (resource.endsWith('entry-b.js')) {
                module.buildInfo![DEFINES_FOR_SNAPSHOT_BUILD_INFO] = [
                  define('both-snap', 'globalThis.bothSnap = true;'),
                ];
              } else if (resource.endsWith('mid.js')) {
                module.buildInfo![DEFINES_FOR_SNAPSHOT_BUILD_INFO] = [
                  define('mid-local-snap', 'globalThis.midLocalSnap = true;'),
                ];
              } else if (isBg && resource.endsWith('hop-owner.js')) {
                module.buildInfo![DEFINES_FOR_SNAPSHOT_BUILD_INFO] =
                  activeHopDefines
                    ? [define('hop-bg-snap', 'globalThis.hopBgSnap = true;')]
                    : [];
              } else if (isBg && resource.endsWith('leaf-owner.js')) {
                module.buildInfo![DEFINES_FOR_SNAPSHOT_BUILD_INFO] =
                  activeLeafDefines
                    ? [
                      define('both-snap', 'globalThis.bothSnap = true;'),
                      define(
                        'mid-local-snap',
                        'globalThis.midLocalSnap = true;',
                      ),
                      define('a-only-snap', 'globalThis.aOnlySnap = true;'),
                    ]
                    : [];
                module.buildInfo![DEFINES_FOR_WORKLET_BUILD_INFO] =
                  activeLeafDefines
                    ? [{
                      ...define(
                        'a-only-worklet',
                        'globalThis.aOnlyWorklet = true;',
                      ),
                      runtimeRequirements: { mainThreadProgrammability: true },
                    }]
                    : [];
              }
            },
          );
        },
      );
    }],
  });

  try {
    const leafPath = path.join(root, 'leaf.js');
    const hopPath = path.join(root, 'hop.js');
    const midPath = path.join(root, 'mid.js');
    const hopOwnerPath = path.join(root, 'hop-owner.js');
    const leafOwnerPath = path.join(root, 'leaf-owner.js');

    await new Promise<void>((resolve, reject) => {
      let step = 0;
      const watcher = compiler.watch(
        { aggregateTimeout: 40 },
        (error, stats) => {
          void (async () => {
            if (error || stats?.hasErrors()) {
              throw error
                ?? new Error(stats!.toString({ all: false, errors: true }));
            }
            const imports = definesImportByBoundary(compiler);
            expect(pendingWrites).toBe(0);
            expect(overlappingReads).toEqual([]);
            expect(maxPendingWrites).toBe(1);

            if (step === 0) {
              expect(rebuilds).toBe(1);
              expect(
                imports.has(boundaryKey(LAYERS.MAIN_THREAD, midPath)),
              ).toBe(false);
              expect(
                imports.get(boundaryKey(LAYERS.MAIN_THREAD, leafPath)),
              ).toBe(`${leafPath}.__lynx-react-defines.js`);

              const distDir = path.join(root, 'dist');
              const distEntries = await fs.readdir(distDir);
              const asyncFiles = distEntries.filter(name =>
                name.startsWith('async-')
              );
              const asyncChunks = await Promise.all(
                asyncFiles.map(name =>
                  fs.readFile(path.join(distDir, name), 'utf-8')
                ),
              );
              const asyncContents = asyncChunks.join('\n');

              // Required on the Entry B -> hop -> mid -> leaf path:
              expect(asyncContents).toContain('globalThis.aOnlySnap = true;');
              expect(asyncContents).toContain(
                'globalThis.aOnlyWorklet = true;',
              );
              // Guaranteed by both entries or by `mid.js` on all paths to `leaf.js`:
              expect(asyncContents).not.toContain(
                'globalThis.bothSnap = true;',
              );
              expect(asyncContents).not.toContain(
                'globalThis.midLocalSnap = true;',
              );

              // Step 1 arms two async boundaries so Step 2 exercises serialized
              // cleanup when multiple former boundaries lose their definitions.
              step = 1;
              activeHopDefines = true;
              await fs.writeFile(
                hopOwnerPath,
                'export const hopOwner = 2;\n',
              );
            } else if (step === 1) {
              expect(
                imports.has(boundaryKey(LAYERS.MAIN_THREAD, hopPath)),
              ).toBe(true);
              expect(
                imports.has(boundaryKey(LAYERS.MAIN_THREAD, leafPath)),
              ).toBe(true);

              step = 2;
              activeHopDefines = false;
              activeLeafDefines = false;
              await Promise.all([
                fs.writeFile(hopOwnerPath, 'export const hopOwner = 3;\n'),
                fs.writeFile(leafOwnerPath, 'export const leafOwner = 3;\n'),
              ]);
            } else {
              expect(imports.size).toBe(0);
              expect(rebuilds).toBe(2);
              watcher.close(resolve);
            }
          })().catch(err => watcher.close(() => reject(err as Error)));
        },
      );
    });
  } finally {
    await new Promise<void>((resolve, reject) =>
      compiler.close(error => error ? reject(error) : resolve())
    );
    await fs.rm(root, { recursive: true, force: true });
  }
});

it('handles dense cyclic dynamic import graphs without enumerating simple paths', async () => {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(tmpdir(), 'defines-dense-cycle-')),
  );
  const nodeCount = 12;
  const writes: Promise<void>[] = [
    fs.writeFile(path.join(root, 'internal-stub.js'), 'export {};\n'),
    fs.writeFile(
      path.join(root, 'entry.js'),
      `export const start = () => import('./node-0.js');\n`,
    ),
  ];
  for (let i = 0; i < nodeCount; i++) {
    const edges: string[] = [];
    for (let j = 0; j < nodeCount; j++) {
      if (j !== i) {
        edges.push(`export const to${j} = () => import('./node-${j}.js');`);
      }
    }
    writes.push(
      fs.writeFile(path.join(root, `node-${i}.js`), `${edges.join('\n')}\n`),
    );
  }
  await Promise.all(writes);

  const entryPairs = [{ mainThread: 'main__main-thread', background: 'main' }];
  let rebuilds = 0;
  let pendingWrites = 0;
  let maxPendingWrites = 0;
  const overlappingReads: string[] = [];

  const compiler = rspack({
    context: root,
    mode: 'none',
    experiments: { layers: true },
    optimization: { innerGraph: false },
    entry: {
      'main__main-thread': { import: './entry.js', layer: LAYERS.MAIN_THREAD },
      main: { import: './entry.js', layer: LAYERS.BACKGROUND },
    },
    resolve: {
      alias: {
        '@lynx-js/react/internal$': path.join(root, 'internal-stub.js'),
      },
    },
    output: { path: path.join(root, 'dist'), filename: '[name].js' },
    plugins: [(compiler: Compiler) => {
      (compiler as unknown as Record<symbol, unknown>)[MAIN_THREAD_HMR] = true;
      applyDefinesInjection(compiler, entryPairs, 'dense-cycle-defines-test');
      compiler.hooks.thisCompilation.tap(
        'dense-cycle-defines-test',
        compilation => {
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
    expect(rebuilds).toBe(nodeCount);
    expect(pendingWrites).toBe(0);
    expect(overlappingReads).toEqual([]);
    expect(maxPendingWrites).toBe(1);
  } finally {
    await new Promise<void>((resolve, reject) =>
      compiler.close(error => error ? reject(error) : resolve())
    );
    await fs.rm(root, { recursive: true, force: true });
  }
});
