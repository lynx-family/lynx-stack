// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { rspack } from '@rspack/core';
import { describe, expect, it } from '@rstest/core';

import {
  DEFINES_FOR_SNAPSHOT_BUILD_INFO,
  DEFINES_FOR_WORKLET_BUILD_INFO,
  collectDefines,
  renderDefines,
  renderDefinesModule,
  selectMissingDefines,
} from '../src/Defines.js';
import type { Define } from '../src/Defines.js';
import { LAYERS, ReactWebpackPlugin } from '../src/index.js';

function define(id: string, code = `/* ${id} */`): Define {
  return { id, code };
}

interface TestModule {
  id: string;
  defines?: Define[];
  modules?: TestModule[];
}

function collect(modules: TestModule[]): Define[] {
  return collectDefines(
    modules,
    DEFINES_FOR_SNAPSHOT_BUILD_INFO,
    (module) => module.id,
  );
}

function asModule(module: TestModule): TestModule {
  return {
    ...module,
    ...(module.defines === undefined ? {} : {
      buildInfo: { [DEFINES_FOR_SNAPSHOT_BUILD_INFO]: module.defines },
    }),
    ...(module.modules
      ? { modules: module.modules.map((nested) => asModule(nested)) }
      : {}),
  } as TestModule;
}

describe('collectDefines', () => {
  it('collects the definitions in module order', () => {
    const defines = collect([
      asModule({ id: 'a', defines: [define('A')] }),
      asModule({ id: 'b' }),
      asModule({ id: 'c', defines: [define('C')] }),
    ]);

    expect(defines.map(({ id }) => id)).toEqual(['A', 'C']);
  });

  it('collects a module only once', () => {
    const shared = asModule({ id: 'shared', defines: [define('S')] });
    const defines = collect([
      shared,
      shared,
      asModule({ id: 'other', defines: [define('O')] }),
    ]);

    expect(defines.map(({ id }) => id)).toEqual(['S', 'O']);
  });

  it('registers a definition reached through several modules once', () => {
    const defines = collect([
      asModule({ id: 'a', defines: [define('shared'), define('a')] }),
      asModule({ id: 'b', defines: [define('shared')] }),
    ]);

    expect(defines.map(({ id }) => id)).toEqual(['shared', 'a']);
  });

  it.each([
    [false, false, false],
    [false, true, true],
    [true, false, true],
    [true, true, true],
  ])(
    'preserves semantic evidence when deduplicating %s and %s',
    (first, second, expected) => {
      const copies = [first, second].map(value => ({
        ...define('shared'),
        imports: [],
        runtimeRequirements: { mainThreadProgrammability: value },
      }));
      const [result] = collect(
        copies.map((copy, i) => asModule({ id: String(i), defines: [copy] })),
      );
      expect(result!.runtimeRequirements).toEqual(
        { mainThreadProgrammability: expected },
      );
      expect(
        copies.map(copy => copy.runtimeRequirements?.mainThreadProgrammability),
      ).toEqual([first, second]);
    },
  );

  it('fails the build when an id no longer identifies its content', () => {
    expect(() =>
      collect([
        asModule({ id: 'a', defines: [define('x', 'one')] }),
        asModule({ id: 'b', defines: [define('x', 'another')] }),
      ])
    ).toThrowError(/share the id x/);
  });

  it.each([
    undefined,
    [],
    [{
      source: 'other-runtime',
      imported: 'registerWorklet',
      local: 'register',
    }],
    [{ source: 'custom-runtime', imported: 'otherExport', local: 'register' }],
    [{
      source: 'custom-runtime',
      imported: 'registerWorklet',
      local: 'otherLocal',
    }],
  ])(
    'rejects definitions with the same code but different imports: %j',
    imports => {
      const code = 'register();';
      expect(() =>
        collect([
          asModule({
            id: 'a',
            defines: [{
              id: 'w',
              code,
              imports: [{
                source: 'custom-runtime',
                imported: 'registerWorklet',
                local: 'register',
              }],
            }],
          }),
          asModule({
            id: 'b',
            defines: [{ id: 'w', code, ...(imports ? { imports } : {}) }],
          }),
        ])
      ).toThrowError(/share the id w/);
    },
  );

  it('reads only the requested kind', () => {
    const defines = collectDefines(
      [
        {
          id: 'a',
          buildInfo: {
            [DEFINES_FOR_SNAPSHOT_BUILD_INFO]: [define('snapshot-only')],
            [DEFINES_FOR_WORKLET_BUILD_INFO]: [define('worklet-only')],
          },
        },
      ],
      DEFINES_FOR_WORKLET_BUILD_INFO,
      (module) => module.id,
    );

    expect(defines.map(({ id }) => id)).toEqual(['worklet-only']);
  });

  it('collects nothing when no module has definitions', () => {
    expect(collect([asModule({ id: 'a' })])).toEqual([]);
  });

  it('collects the definitions of concatenated inner modules', () => {
    const defines = collect([
      asModule({
        id: 'concatenated',
        defines: [define('OUTER')],
        modules: [{ id: 'inner', defines: [define('INNER')] }],
      }),
    ]);

    expect(defines.map(({ id }) => id)).toEqual(['OUTER', 'INNER']);
  });
});

describe('selectMissingDefines', () => {
  it('keeps only the definitions the other side lacks', () => {
    const missing = selectMissingDefines(
      [define('a'), define('b')],
      [define('b'), define('c')],
    );

    expect(missing.map(({ id }) => id)).toEqual(['a']);
  });
});

describe('renderDefinesModule', () => {
  it('renders default and namespace definition imports', () => {
    const code = renderDefinesModule([], [{
      id: 'imports',
      code: 'use(defaultValue, namespaceValue);',
      imports: [
        { source: './values.js', imported: 'default', local: 'defaultValue' },
        {
          source: './values.js',
          imported: '*',
          local: 'namespaceValue',
          namespace: true,
        },
      ],
    }]);
    expect(code).toContain('import { "default" as __lynxDefineImport0 }');
    expect(code).toContain('import * as __lynxDefineImport1');
    expect(code).toContain('const defaultValue = __lynxDefineImport0;');
    expect(code).toContain('const namespaceValue = __lynxDefineImport1;');
  });

  it('references the runtime through namespace member accesses', () => {
    const code = renderDefinesModule(
      [define('a', 'ReactLynx.createSnapshot(ReactLynx.__pageId);')],
      [],
    );

    expect(code).toContain(
      'import * as ReactLynx from \'@lynx-js/react/internal\';',
    );
    expect(code).toContain('ReactLynx.createSnapshot(ReactLynx.__pageId);');
    expect(code).not.toContain('var require');
    expect(code).not.toContain('loadWorkletRuntime');
  });

  it('transports named imports from their producer source and scopes each local binding', () => {
    const code = renderDefinesModule([], [
      {
        id: 'a',
        code: 'register("a");',
        imports: [{
          source: 'custom-runtime/init',
          imported: 'registerWorklet',
          local: 'register',
        }],
      },
      {
        id: 'b',
        code: '__lynxDefineImport0("b");',
        imports: [{
          source: 'custom-runtime/init',
          imported: 'registerWorklet',
          local: '__lynxDefineImport0',
        }],
      },
      {
        id: 'c',
        code: 'register("c");',
        imports: [{
          source: 'other-runtime/init',
          imported: 'registerWorklet',
          local: 'register',
        }],
      },
    ]);
    expect(code.match(/from "custom-runtime\/init"/g)).toHaveLength(1);
    expect(code).toContain(
      'import { "registerWorklet" as __lynxDefineImport1 } from "custom-runtime/init";',
    );
    expect(code).toContain(
      '// a\n{\nconst register = __lynxDefineImport1;\nregister("a");\n}',
    );
    expect(code).toContain(
      '// b\n{\nconst __lynxDefineImport0 = __lynxDefineImport1;',
    );
    expect(code).toContain('// c\n{\nconst register = __lynxDefineImport2;');
    expect(code).not.toContain('@lynx-js/react/worklet-runtime/init');
    expect(code).not.toContain('loadWorkletRuntime');
  });

  it('does not reconstruct executable dependencies from semantic requirements', () => {
    const code = renderDefinesModule([], [{
      id: 'w',
      code: 'doSomething();',
      imports: [],
      runtimeRequirements: { mainThreadProgrammability: true },
    }]);
    expect(code).not.toContain('worklet-runtime/init');
    expect(code).not.toContain('loadWorkletRuntime');
  });

  it('allows overriding the runtime internal package for ET defines modules', () => {
    const code = renderDefinesModule(
      [],
      [define('w', 'register("w");')],
      '@lynx-js/react/element-template/internal',
    );

    expect(code).toContain(
      'import * as ReactLynx from \'@lynx-js/react/element-template/internal\';',
    );
    expect(code).not.toContain('\'@lynx-js/react/internal\'');
  });

  it('emits the `require` fallback only for definitions that call it', () => {
    const code = renderDefinesModule(
      [define('a', 'require("@lynx-js/react/internal").createSnapshot;')],
      [],
    );

    expect(code).toContain('var require = function () { return ReactLynx; };');
  });
});

describe('renderDefines', () => {
  it('gives each definition its own block scope', () => {
    const code = renderDefines([
      define('a', 'const __workletRuntimeLoaded = 1;'),
      define('b', 'const __workletRuntimeLoaded = 1;'),
    ]);

    expect(code.match(/\{\nconst __workletRuntimeLoaded/g)).toHaveLength(2);
  });

  it('reaches for no bundler internal', () => {
    expect(renderDefines([])).not.toContain('__webpack_require__');
  });
});

describe('missing definitions injection', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const require = createRequire(import.meta.url);

  it('executes imported runOnBackground calls from background-only definitions', async () => {
    const fixture = path.join(__dirname, 'fixtures/worklet-imports');
    const outputPath = mkdtempSync(path.join(tmpdir(), 'worklet-imports-'));
    const compiler = rspack({
      context: fixture,
      mode: 'none',
      entry: {
        'main__main-thread': {
          import: './index.jsx',
          layer: LAYERS.MAIN_THREAD,
        },
        main: { import: './index.jsx', layer: LAYERS.BACKGROUND },
      },
      module: {
        rules: [
          {
            test: /\.jsx$/,
            issuerLayer: LAYERS.MAIN_THREAD,
            use: ReactWebpackPlugin.loaders.MAIN_THREAD,
          },
          {
            test: /\.jsx$/,
            issuerLayer: LAYERS.BACKGROUND,
            use: ReactWebpackPlugin.loaders.BACKGROUND,
          },
        ],
      },
      resolve: {
        alias: {
          '@lynx-js/react$': path.join(fixture, 'runtime.js'),
          '@lynx-js/react/internal$': path.join(fixture, 'runtime.js'),
          '@lynx-js/react/worklet-runtime/init$': path.join(
            fixture,
            'init-runtime.js',
          ),
        },
      },
      output: {
        path: outputPath,
        filename: '[name].cjs',
        library: { type: 'commonjs2' },
      },
      plugins: [
        new ReactWebpackPlugin({
          mainThreadChunks: ['main__main-thread.cjs'],
          entryPairs: [{ mainThread: 'main__main-thread', background: 'main' }],
        }),
      ],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        compiler.run((err, stats) => {
          if (err || stats?.hasErrors()) {
            reject(err ?? new Error(stats!.toString()));
          } else {
            resolve(undefined);
          }
        });
      });
      const exported = require(
        path.join(outputPath, 'main__main-thread.cjs'),
      ) as {
        components: unknown;
        worklets: Array<
          (this: { _jsFn: { _jsFn1: (value: string) => void } }) => void
        >;
      };
      expect(exported.components).toBeNull();
      expect(exported.worklets).toHaveLength(2);
      const calls: string[] = [];
      for (const worklet of exported.worklets) {
        worklet.call({ _jsFn: { _jsFn1: value => calls.push(value) } });
      }
      expect(calls.sort()).toEqual(['other', 'react']);
    } finally {
      await new Promise<void>((resolve, reject) =>
        compiler.close(err => err ? reject(err) : resolve())
      );
      await fs.rm(outputPath, { recursive: true, force: true });
    }
  });

  function compile(
    definesByResource: Record<
      string,
      { snapshot?: Define[]; worklet?: Define[] }
    >,
    entries: Record<string, { import: string; layer: string }>,
    entryPairs: Array<{ mainThread: string; background: string }>,
    options?: { mainThreadDefines?: boolean },
  ) {
    const compiler = rspack({
      context: __dirname,
      mode: 'none',
      entry: entries,
      experiments: { layers: true },
      output: {
        path: mkdtempSync(path.join(tmpdir(), 'defines-')),
        filename: '[name].js',
      },
      plugins: [
        new ReactWebpackPlugin({
          mainThreadChunks: entryPairs.map(({ mainThread }) =>
            `${mainThread}.js`
          ),
          entryPairs,
        }),
        (compiler: import('@rspack/core').Compiler) => {
          compiler.hooks.thisCompilation.tap('test', (compilation) => {
            compilation.hooks.succeedModule.tap('test', (module) => {
              if (
                module.layer !== LAYERS.BACKGROUND
                && !options?.mainThreadDefines
              ) {
                return;
              }
              for (
                const [resource, defines] of Object.entries(definesByResource)
              ) {
                if (module.identifier().includes(resource)) {
                  if (defines.snapshot) {
                    module
                      .buildInfo![DEFINES_FOR_SNAPSHOT_BUILD_INFO] =
                        defines.snapshot;
                  }
                  if (defines.worklet) {
                    module
                      .buildInfo![DEFINES_FOR_WORKLET_BUILD_INFO] =
                        defines.worklet;
                  }
                }
              }
            });
          });
        },
      ],
    });
    return new Promise<string>((resolve, reject) => {
      compiler.run((err, stats) => {
        if (err || stats?.hasErrors()) {
          reject(err ?? new Error(stats!.toString()));
          return;
        }
        resolve(compiler.options.output.path!);
      });
    });
  }

  it('renders the background definitions into the main-thread chunk', async () => {
    const outputPath = await compile(
      {
        'empty.js': {
          snapshot: [define('bg-only', 'registerBackgroundOnly;')],
          worklet: [{
            ...define('bg-worklet', 'registerBackgroundWorklet;'),
            imports: [],
            runtimeRequirements: { mainThreadProgrammability: true },
          }],
        },
      },
      {
        'main__main-thread': {
          import: './fixtures/empty.js',
          layer: LAYERS.MAIN_THREAD,
        },
        main: { import: './fixtures/empty.js', layer: LAYERS.BACKGROUND },
      },
      [{ mainThread: 'main__main-thread', background: 'main' }],
    );
    const content = await fs.readFile(
      path.join(outputPath, 'main__main-thread.js'),
      'utf-8',
    );

    expect(content).toContain('registerBackgroundOnly;');
    expect(content).toContain('registerBackgroundWorklet;');
  });

  it('renders nothing when the background has no extra definitions', async () => {
    const outputPath = await compile(
      {},
      {
        'main__main-thread': {
          import: './fixtures/empty.js',
          layer: LAYERS.MAIN_THREAD,
        },
        main: { import: './fixtures/empty.js', layer: LAYERS.BACKGROUND },
      },
      [{ mainThread: 'main__main-thread', background: 'main' }],
    );
    const content = await fs.readFile(
      path.join(outputPath, 'main__main-thread.js'),
      'utf-8',
    );

    expect(content).not.toContain('ReactLynx');
  });

  async function compileWithExports(imports: string[]): Promise<string> {
    const outputPath = mkdtempSync(
      path.join(tmpdir(), 'defines-exports-'),
    );
    const compiler = rspack({
      context: __dirname,
      mode: 'none',
      entry: {
        'main__main-thread': {
          import: imports,
          layer: LAYERS.MAIN_THREAD,
        },
        main: { import: './fixtures/empty.js', layer: LAYERS.BACKGROUND },
      },
      experiments: { layers: true },
      resolve: {
        alias: {
          '@lynx-js/react/internal': path.join(
            __dirname,
            'fixtures/internal-stub.js',
          ),
        },
      },
      output: {
        path: outputPath,
        filename: '[name].cjs',
        library: { type: 'commonjs2' },
      },
      plugins: [
        new ReactWebpackPlugin({
          mainThreadChunks: ['main__main-thread.cjs'],
          entryPairs: [{ mainThread: 'main__main-thread', background: 'main' }],
        }),
        (compiler: import('@rspack/core').Compiler) => {
          compiler.hooks.thisCompilation.tap('test', (compilation) => {
            compilation.hooks.succeedModule.tap('test', (module) => {
              if (
                module.layer === LAYERS.BACKGROUND
                && module.identifier().includes('empty.js')
              ) {
                module.buildInfo![DEFINES_FOR_SNAPSHOT_BUILD_INFO] = [
                  define(
                    'bg-only',
                    'globalThis.__definesRan = true;',
                  ),
                ];
              }
            });
          });
        },
      ],
    });
    await new Promise<void>((resolve, reject) => {
      compiler.run((err, stats) => {
        if (err || stats?.hasErrors()) {
          reject(err ?? new Error(stats!.toString()));
          return;
        }
        resolve();
      });
    });
    return path.join(outputPath, 'main__main-thread.cjs');
  }

  it('runs the definitions ahead of the entry without stealing its exports', async () => {
    delete (globalThis as Record<string, unknown>).__definesRan;
    const exported = require(
      await compileWithExports(['./fixtures/entry-exports.js']),
    ) as { marker?: string };

    expect(exported.marker).toBe('ENTRY_EXPORTS');
    expect((globalThis as Record<string, unknown>).__definesRan)
      .toBe(true);
    expect((globalThis as Record<string, unknown>).__entrySawDefines).toBe(
      true,
    );
  });

  it('runs the definitions ahead of every import of a multi-import entry', async () => {
    delete (globalThis as Record<string, unknown>).__definesRan;
    const exported = require(
      await compileWithExports([
        './fixtures/entry-bootstrap.js',
        './fixtures/entry-exports.js',
      ]),
    ) as { marker?: string; bootstrap?: boolean };

    expect(exported.marker).toBe('ENTRY_EXPORTS');
    expect(exported.bootstrap).toBeUndefined();
    expect((globalThis as Record<string, unknown>).__bootstrapSawDefines).toBe(
      true,
    );
    expect((globalThis as Record<string, unknown>).__entrySawDefines).toBe(
      true,
    );
  });

  it('fails the build when the main thread lacks an unmergeable worklet', async () => {
    await expect(compile(
      {
        'empty.js': {
          worklet: [{ id: 'shared-worklet', code: '', unmergeable: true }],
        },
      },
      {
        'main__main-thread': {
          import: './fixtures/empty2.js',
          layer: LAYERS.MAIN_THREAD,
        },
        main: { import: './fixtures/empty.js', layer: LAYERS.BACKGROUND },
      },
      [{ mainThread: 'main__main-thread', background: 'main' }],
    )).rejects.toThrowError(/cannot be merged/);
  });

  it('accepts an unmergeable worklet the main thread already has', async () => {
    const definesByResource = {
      'empty.js': {
        worklet: [{ id: 'shared-worklet', code: '', unmergeable: true }],
      },
    };
    const outputPath = await compile(
      definesByResource,
      {
        'main__main-thread': {
          import: './fixtures/empty.js',
          layer: LAYERS.MAIN_THREAD,
        },
        main: { import: './fixtures/empty.js', layer: LAYERS.BACKGROUND },
      },
      [{ mainThread: 'main__main-thread', background: 'main' }],
      { mainThreadDefines: true },
    );
    const content = await fs.readFile(
      path.join(outputPath, 'main__main-thread.js'),
      'utf-8',
    );

    expect(content).not.toContain('ReactLynx');
  });

  it('leaves the definitions of an async-only module out of the entry injection', async () => {
    const outputPath = await compile(
      {
        'empty2.js': { snapshot: [define('async-only', 'registerAsyncOnly;')] },
      },
      {
        'main__main-thread': {
          import: './fixtures/empty.js',
          layer: LAYERS.MAIN_THREAD,
        },
        main: {
          import: './fixtures/lazy-importer.js',
          layer: LAYERS.BACKGROUND,
        },
      },
      [{ mainThread: 'main__main-thread', background: 'main' }],
    );
    const content = await fs.readFile(
      path.join(outputPath, 'main__main-thread.js'),
      'utf-8',
    );

    expect(content).not.toContain('registerAsyncOnly;');
  });

  it('keeps the boundary import of one compiler out of the next', () => {
    // rsbuild compiles every environment in one process. A boundary recorded
    // while one compiler injected the lazy chunk's definitions must not make
    // the next compiler's loader import a virtual module it never wrote. The
    // build runs in plain Node so the plugin and its loaders share one module
    // instance, as they do outside the test runner.
    const result = spawnSync(
      process.execPath,
      [path.join(__dirname, 'fixtures/build-lazy-case-twice.mjs')],
      { encoding: 'utf-8' },
    );

    expect(result.stdout + result.stderr).toContain('build #2: ok');
    expect(result.status).toBe(0);
  });

  it('keeps the definitions of each entry apart', async () => {
    const outputPath = await compile(
      {
        'empty.js': { snapshot: [define('a-only', 'registerEntryA;')] },
        'empty2.js': { snapshot: [define('b-only', 'registerEntryB;')] },
      },
      {
        'a__main-thread': {
          import: './fixtures/empty.js',
          layer: LAYERS.MAIN_THREAD,
        },
        a: { import: './fixtures/empty.js', layer: LAYERS.BACKGROUND },
        'b__main-thread': {
          import: './fixtures/empty2.js',
          layer: LAYERS.MAIN_THREAD,
        },
        b: { import: './fixtures/empty2.js', layer: LAYERS.BACKGROUND },
      },
      [
        { mainThread: 'a__main-thread', background: 'a' },
        { mainThread: 'b__main-thread', background: 'b' },
      ],
    );

    const a = await fs.readFile(
      path.join(outputPath, 'a__main-thread.js'),
      'utf-8',
    );
    const b = await fs.readFile(
      path.join(outputPath, 'b__main-thread.js'),
      'utf-8',
    );

    expect(a).toContain('registerEntryA;');
    expect(a).not.toContain('registerEntryB;');
    expect(b).toContain('registerEntryB;');
    expect(b).not.toContain('registerEntryA;');
  });

  it('reuses shared subgraphs and handles cycles across multiple entries', async () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'defines-scc-')));
    try {
      await fs.writeFile(
        path.join(dir, 'cycle-a.js'),
        'import { b } from "./cycle-b.js"; export const a = b + 1;\n',
      );
      await fs.writeFile(
        path.join(dir, 'cycle-b.js'),
        'import { a } from "./cycle-a.js"; export const b = () => a;\n',
      );
      await fs.writeFile(
        path.join(dir, 'entry-1.js'),
        'import { a } from "./cycle-a.js"; export const e1 = a;\n',
      );
      await fs.writeFile(
        path.join(dir, 'entry-2.js'),
        'import { a } from "./cycle-a.js"; export const e2 = a;\n',
      );

      let getOutgoingConnectionsCalls = 0;
      const seenModules = new Set<unknown>();
      let duplicateModuleQueries = 0;

      const compiler = rspack({
        context: dir,
        mode: 'none',
        entry: {
          'e1__main-thread': {
            import: './entry-1.js',
            layer: LAYERS.MAIN_THREAD,
          },
          e1: { import: './entry-1.js', layer: LAYERS.BACKGROUND },
          'e2__main-thread': {
            import: './entry-2.js',
            layer: LAYERS.MAIN_THREAD,
          },
          e2: { import: './entry-2.js', layer: LAYERS.BACKGROUND },
        },
        experiments: { layers: true },
        resolve: {
          alias: {
            '@lynx-js/react/internal': path.join(
              __dirname,
              'fixtures/internal-stub.js',
            ),
          },
        },
        output: {
          path: path.join(dir, 'dist'),
          filename: '[name].js',
        },
        plugins: [
          (compiler: import('@rspack/core').Compiler) => {
            compiler.hooks.finishMake.tap('spy', (compilation) => {
              const orig = compilation.moduleGraph.getOutgoingConnections.bind(
                compilation.moduleGraph,
              );
              compilation.moduleGraph.getOutgoingConnections = (module) => {
                getOutgoingConnectionsCalls++;
                if (seenModules.has(module)) {
                  duplicateModuleQueries++;
                } else {
                  seenModules.add(module);
                }
                return orig(module);
              };
            });
          },
          new ReactWebpackPlugin({
            mainThreadChunks: ['e1__main-thread.js', 'e2__main-thread.js'],
            entryPairs: [
              { mainThread: 'e1__main-thread', background: 'e1' },
              { mainThread: 'e2__main-thread', background: 'e2' },
            ],
          }),
          (compiler: import('@rspack/core').Compiler) => {
            compiler.hooks.thisCompilation.tap('test', (compilation) => {
              compilation.hooks.succeedModule.tap('test', (module) => {
                if (module.layer !== LAYERS.BACKGROUND) {
                  return;
                }
                if (module.identifier().includes('cycle-b.js')) {
                  module.buildInfo![DEFINES_FOR_SNAPSHOT_BUILD_INFO] = [
                    define('shared-cycle', 'registerSharedCycle;'),
                  ];
                } else if (module.identifier().includes('entry-1.js')) {
                  module.buildInfo![DEFINES_FOR_SNAPSHOT_BUILD_INFO] = [
                    define('entry-1-only', 'registerEntry1Only;'),
                  ];
                } else if (module.identifier().includes('entry-2.js')) {
                  module.buildInfo![DEFINES_FOR_SNAPSHOT_BUILD_INFO] = [
                    define('entry-2-only', 'registerEntry2Only;'),
                  ];
                }
              });
            });
          },
        ],
      });

      try {
        await new Promise<void>((resolve, reject) => {
          compiler.run((err, stats) => {
            if (err || stats?.hasErrors()) {
              reject(err ?? new Error(stats!.toString()));
              return;
            }
            resolve();
          });
        });

        const e1 = await fs.readFile(
          path.join(dir, 'dist/e1__main-thread.js'),
          'utf-8',
        );
        const e2 = await fs.readFile(
          path.join(dir, 'dist/e2__main-thread.js'),
          'utf-8',
        );

        expect(e1).toContain('registerSharedCycle;');
        expect(e1).toContain('registerEntry1Only;');
        expect(e1).not.toContain('registerEntry2Only;');
        expect(e2).toContain('registerSharedCycle;');
        expect(e2).toContain('registerEntry2Only;');
        expect(e2).not.toContain('registerEntry1Only;');
        expect(getOutgoingConnectionsCalls).toBeGreaterThan(0);
        expect(duplicateModuleQueries).toBe(0);
      } finally {
        await new Promise<void>((resolve, reject) =>
          compiler.close(err => err ? reject(err) : resolve())
        );
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
