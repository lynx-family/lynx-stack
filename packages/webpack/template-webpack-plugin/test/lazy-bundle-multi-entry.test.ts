// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

import { rspack } from '@rspack/core';
import type { Compiler, Configuration, Stats } from '@rspack/core';
import { describe, expect, onTestFinished, test } from '@rstest/core';

import { RuntimeGlobals } from '@lynx-js/webpack-runtime-globals';

import { LynxEncodePlugin, LynxTemplatePlugin } from '../src/index.js';

// Based on the multi-entry regression cases in lynx-family/lynx-stack#4510.
const context = dirname(fileURLToPath(import.meta.url));

const entries = ['main', 'second'];

async function build(
  fixture:
    | 'lazy-bundle-multi-entry/main'
    | 'lazy-bundle-multi-entry/collision-main'
    | 'lazy-bundle-multi-entry/named-main'
    | 'lazy-bundle-multi-entry/requests-main'
    | 'lazy-bundle-multi-entry-importer/path-main'
    | 'lazy-bundle-multi-entry-importer/inline-main'
    | 'lazy-bundle-multi-entry-importer/query-main'
    | 'lazy-bundle-multi-entry/same-main'
    | 'lazy-bundle-multi-entry-importer/one-main'
    | 'lazy-bundle-multi-entry-importer/both-main',
  mode: 'development' | 'production',
  backgroundFilename: string,
  layers:
    | 'background'
    | 'both'
    | 'shared-main-thread'
    | 'shared-background'
    | 'none' = 'background',
  lazyBundleFilename = LynxTemplatePlugin.defaultOptions.lazyBundleFilename,
  module: Configuration['module'] = {},
) {
  const output = mkdtempSync(join(tmpdir(), 'tmpl-multi-entry-'));
  onTestFinished(() => rmSync(output, { recursive: true, force: true }));
  // The content of the JS files of every lazy bundle, by template filename.
  const templates = new Map<string, string[]>();
  // The same for their main-thread code.
  const mainThreadTemplates = new Map<string, string[]>();
  const routes = layers === 'shared-background'
    ? [...entries, 'third']
    : entries;
  const compiler = rspack({
    context,
    module,
    mode,
    devtool: false,
    entry: Object.fromEntries(routes.flatMap(entry => {
      const file = `./fixtures/${fixture.replace(/main$/, entry)}.js`;
      return [
        [entry, {
          import: layers === 'shared-main-thread' && entry === 'main'
            ? ['./fixtures/lazy-bundle-multi-entry/util.js', file]
            : file,
          ...(layers === 'none' ? {} : { layer: 'test:background' }),
          filename: `.lynx/${entry}/${backgroundFilename}`,
        }],
        ...(layers === 'both' || layers === 'shared-main-thread'
            || (layers === 'shared-background' && entry !== 'third')
          ? [[`${entry}__main-thread`, {
            import: layers === 'shared-background' && entry === 'main'
              ? ['./fixtures/lazy-bundle-multi-entry/util.js', file]
              : file,
            layer: 'test:main-thread',
            filename: `.lynx/${entry}/main-thread.js`,
          }]]
          : []),
      ];
    })) as Record<
      string,
      { import: string | string[]; layer?: string; filename: string }
    >,
    output: {
      iife: false,
      path: output,
      chunkFilename: 'async/[name].js',
    },
    optimization: { chunkIds: 'named', minimize: false, splitChunks: false },
    plugins: [
      ...routes.map(entry =>
        new LynxTemplatePlugin({
          ...LynxTemplatePlugin.defaultOptions,
          chunks: [entry, `${entry}__main-thread`],
          filename: `${entry}.bundle`,
          lazyBundleFilename,
          intermediate: `.lynx/${entry}`,
        })
      ),
      new LynxEncodePlugin(),
      (compiler: Compiler) => {
        compiler.hooks.thisCompilation.tap('test', compilation => {
          compilation.hooks.runtimeRequirementInTree.for(
            compiler.webpack.RuntimeGlobals.ensureChunkHandlers,
          ).tap('test', (_, requirements) => {
            requirements.add(RuntimeGlobals.lynxAsyncChunkIds);
          });
          // The plugin encodes the assets with this mark as main-thread code.
          compilation.hooks.processAssets.tap(
            {
              name: 'test',
              stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_DERIVED,
            },
            assets => {
              for (const name of Object.keys(assets)) {
                if (!name.includes('main-thread')) continue;
                const asset = compilation.getAsset(name)!;
                compilation.updateAsset(asset.name, asset.source, {
                  ...asset.info,
                  'lynx:main-thread': true,
                });
              }
            },
          );
          LynxTemplatePlugin.getLynxTemplatePluginHooks(compilation)
            .beforeEncode.tap('test', data => {
              const { root, chunks } = data.encodeData.lepusCode;
              mainThreadTemplates.set(
                data.filenameTemplate,
                [...(root ? [root] : []), ...chunks].map(asset =>
                  asset.source.source().toString()
                ),
              );
              templates.set(
                data.filenameTemplate,
                Object.keys(data.encodeData.manifest).map(file =>
                  compilation.getAsset(file.replace(/^\//, ''))!.source
                    .source().toString()
                ),
              );
              return data;
            });
        });
      },
    ],
  });
  const stats = await new Promise<Stats>(
    (resolve, reject) => {
      compiler.run((error, stats) => {
        compiler.close(closeError => {
          if (error) return reject(error);
          if (closeError) return reject(closeError);
          if (!stats || stats.hasErrors()) {
            return reject(
              new Error(stats?.toString({ all: false, errors: true })),
            );
          }
          resolve(stats);
        });
      });
    },
  );

  const { assets } = stats.toJson({ all: false, assets: true });
  // The lazy bundle URLs that the runtime of an entry loads.
  const lazyBundlesOf = (
    entry: string,
    thread: 'background' | 'main-thread' = 'background',
  ): string[] => {
    const file =
      assets!.find(asset => asset.name.startsWith(`.lynx/${entry}/${thread}.`))!
        .name;
    const mapping = /__webpack_require__\.lynx_aci = (\{[^}]*\})/.exec(
      readFileSync(join(output, file), 'utf8'),
    );
    expect(mapping).not.toBeNull();
    const urls = Object.values(
      runInNewContext(`(${mapping![1]!})`, {
        __webpack_require__: { h: () => stats.hash },
      }) as Record<string, string>,
    );
    for (const url of urls) {
      expect(stats.compilation.getAsset(url)).toBeDefined();
    }
    return urls;
  };
  const lazyOnly = (templates: Map<string, string[]>) =>
    new Map(
      [...templates]
        .filter(([name]) => name.startsWith('lazy-bundle/'))
        .map(([name, files]) => [
          name.replace('[fullhash]', stats.hash!),
          files,
        ]),
    );
  const lazyTemplates = lazyOnly(templates);
  const lazyMainThreadTemplates = lazyOnly(mainThreadTemplates);

  return { stats, lazyBundlesOf, lazyTemplates, lazyMainThreadTemplates };
}

describe('lazy bundle imported by several entries', () => {
  test('keeps the named route when its background chunk is in both variants', async () => {
    const { lazyBundlesOf, lazyTemplates, lazyMainThreadTemplates } =
      await build(
        'lazy-bundle-multi-entry/same-main',
        'production',
        'background.js',
        'shared-background',
      );
    const variants = entries.map(entry => {
      const urls = lazyBundlesOf(entry);
      expect(urls).toHaveLength(1);
      expect(lazyBundlesOf(entry, 'main-thread')).toStrictEqual(urls);
      expect(lazyTemplates.get(urls[0]!)![0]).toContain('UTIL_MODULE_BODY');
      const scripts = lazyMainThreadTemplates.get(urls[0]!)!;
      expect(scripts).toHaveLength(1);
      expect(scripts[0]!.includes('UTIL_MODULE_BODY')).toBe(entry === 'second');
      return urls[0]!;
    });
    expect(new Set(variants).size).toBe(2);
    const named = lazyBundlesOf('third');
    expect(named).toHaveLength(1);
    expect(variants).toContain(named[0]);
    expect(lazyTemplates.get(named[0]!)![0]).toContain('SHARED_MODULE_BODY');
  });

  test('distinguishes requests from the same importer', async () => {
    const { lazyBundlesOf, lazyTemplates, lazyMainThreadTemplates } =
      await build(
        'lazy-bundle-multi-entry/requests-main',
        'production',
        'background.js',
        'both',
      );
    const urls = entries.flatMap(entry => {
      const background = lazyBundlesOf(entry).sort();
      expect(background).toHaveLength(entry === 'main' ? 2 : 1);
      expect(lazyBundlesOf(entry, 'main-thread').sort()).toStrictEqual(
        background,
      );
      for (const url of background) {
        for (const templates of [lazyTemplates, lazyMainThreadTemplates]) {
          expect(templates.get(url)).toHaveLength(1);
          expect(templates.get(url)![0]).toContain('SHARED_MODULE_BODY');
          expect(templates.get(url)![0]).toContain('UTIL_MODULE_BODY');
        }
      }
      return background;
    });
    expect(new Set(urls).size).toBe(3);
  });

  test('keeps a fixed filename when both entries share one bundle', async () => {
    const filename = 'lazy-bundle/fixed.bundle';
    const { lazyBundlesOf, lazyTemplates } = await build(
      'lazy-bundle-multi-entry/same-main',
      'production',
      'background.js',
      'background',
      filename,
    );
    for (const entry of entries) {
      expect(lazyBundlesOf(entry)).toStrictEqual([filename]);
    }
    expect(lazyTemplates.get(filename)).toHaveLength(1);
    expect(lazyTemplates.get(filename)![0]).toContain('SHARED_MODULE_BODY');
  });

  test('rejects a fixed filename when different bundles would overwrite it', async () => {
    await expect(build(
      'lazy-bundle-multi-entry/main',
      'production',
      'background.js',
      'background',
      'lazy-bundle/fixed.bundle',
    )).rejects.toThrow(/lazyBundleFilename.*fixed.bundle.*\[name\]/);
  });

  test('pairs an importer whose type differs between layers', async () => {
    const { lazyBundlesOf, lazyTemplates, lazyMainThreadTemplates } =
      await build(
        'lazy-bundle-multi-entry-importer/query-main',
        'production',
        'background.js',
        'both',
        undefined,
        {
          rules: [{
            test: /loader\.js$/,
            issuerLayer: 'test:background',
            type: 'javascript/auto',
          }],
        },
      );
    expect(lazyTemplates.size).toBe(2);
    for (const entry of entries) {
      const urls = lazyBundlesOf(entry);
      expect(urls).toHaveLength(1);
      expect(lazyBundlesOf(entry, 'main-thread')).toStrictEqual(urls);
      for (const templates of [lazyTemplates, lazyMainThreadTemplates]) {
        expect(templates.get(urls[0]!)).toHaveLength(1);
        expect(templates.get(urls[0]!)![0]!.includes('UTIL_MODULE_BODY')).toBe(
          entry === 'second',
        );
      }
    }
  });

  test.each(['query-main', 'path-main', 'inline-main', 'one-main'] as const)(
    'pairs layers by importer request (%s)',
    async fixture => {
      const { lazyBundlesOf, lazyTemplates, lazyMainThreadTemplates } =
        await build(
          `lazy-bundle-multi-entry-importer/${fixture}`,
          'production',
          'background.js',
          'both',
          undefined,
          // The same loader.js is a distinct module per issuer even though
          // libIdent() returns the same request within each thread.
          fixture === 'one-main'
            ? {
              rules: [{
                test: /loader\.js$/,
                issuer: /one-main\.js$/,
                type: 'javascript/auto',
              }],
            }
            : undefined,
        );
      const [main, second] = entries.map(entry => {
        const urls = lazyBundlesOf(entry);
        expect(urls).toHaveLength(1);
        expect(lazyBundlesOf(entry, 'main-thread')).toStrictEqual(urls);
        return urls[0]!;
      });
      expect(main).not.toBe(second);
      for (const templates of [lazyTemplates, lazyMainThreadTemplates]) {
        expect(templates.get(main!)).toHaveLength(1);
        expect(templates.get(second!)).toHaveLength(1);
        expect(templates.get(main!)![0]).not.toContain('UTIL_MODULE_BODY');
        expect(templates.get(second!)![0]).toContain('UTIL_MODULE_BODY');
      }
    },
  );

  test.each(
    [
      ['collision-main', 'fixtures_lazy-bundle-multi-entry_shared.js-085de8f0'],
      ['named-main', 'fixtures_lazy-bundle-multi-entry_shared.js'],
    ] as const,
  )(
    'reserves explicit names before assigning variant names (%s)',
    async (fixture, name) => {
      const { stats, lazyBundlesOf, lazyTemplates } = await build(
        `lazy-bundle-multi-entry/${fixture}`,
        'production',
        'background.js',
      );
      const named = `lazy-bundle/${name}.${stats.hash}.bundle`;
      const main = lazyBundlesOf('main');
      expect(main).toContain(named);
      const second = lazyBundlesOf('second');
      expect(second).toHaveLength(1);
      expect(main).not.toContain(second[0]);
      expect(lazyTemplates.get(second[0]!)![0]).toContain('UTIL_MODULE_BODY');
      expect(lazyTemplates.get(second[0]!)![0]).toContain('SHARED_MODULE_BODY');
      expect(new Set(main).size).toBe(2);
      expect(lazyTemplates.size).toBe(3);
      expect(lazyTemplates.get(named)![0]).not.toContain('SHARED_MODULE_BODY');
      expect(lazyTemplates.get(main.find(url => url !== named)!)![0]).toContain(
        'SHARED_MODULE_BODY',
      );
    },
  );

  test.each(['development', 'production'] as const)(
    'pairs a shared main-thread chunk with each background without common chunks (%s)',
    async mode => {
      const { stats, lazyBundlesOf, lazyTemplates, lazyMainThreadTemplates } =
        await build(
          'lazy-bundle-multi-entry/same-main',
          mode,
          mode === 'production'
            ? 'background.[contenthash:8].js'
            : 'background.js',
          'shared-main-thread',
        );

      const urls = entries.map(entry => {
        const background = lazyBundlesOf(entry);
        expect(background).toHaveLength(1);
        expect(lazyBundlesOf(entry, 'main-thread')).toStrictEqual(background);
        const [url] = background;
        expect(lazyMainThreadTemplates.get(url!)).toHaveLength(1);
        expect(lazyTemplates.get(url!)).toHaveLength(1);
        return url!;
      });
      const [main, second] = urls;
      expect(main).not.toBe(second);
      expect(lazyMainThreadTemplates.get(main!)).toStrictEqual(
        lazyMainThreadTemplates.get(second!),
      );
      expect(lazyTemplates.get(main!)![0]).not.toContain('UTIL_MODULE_BODY');
      expect(lazyTemplates.get(second!)![0]).toContain('UTIL_MODULE_BODY');
      expect(
        stats.compilation.getAssets().filter(asset =>
          asset.name.startsWith('async/')
        ),
      ).toHaveLength(0);
    },
  );

  test.each(
    [
      ['development', 'background.js'],
      ['production', 'background.js'],
      // A content hash keeps the chunks from conflicting on their filename.
      ['production', 'background.[contenthash:8].js'],
    ] as const,
  )(
    'gets one lazy bundle per entry when their chunks differ (%s, %s)',
    async (mode, backgroundFilename) => {
      const { lazyBundlesOf, lazyTemplates } = await build(
        'lazy-bundle-multi-entry/main',
        mode,
        backgroundFilename,
      );

      const [main, second] = entries.map(entry => lazyBundlesOf(entry));
      expect(main).toHaveLength(1);
      expect(second).toHaveLength(1);
      expect(main![0]).not.toBe(second![0]);
      expect([...lazyTemplates.keys()].sort()).toStrictEqual(
        [main![0]!, second![0]!].sort(),
      );
      for (const filename of lazyTemplates.keys()) {
        expect(filename).toMatch(
          /^lazy-bundle\/fixtures_lazy-bundle-multi-entry_shared\.js-[\da-f]{8}\./,
        );
      }

      // Every lazy bundle holds the one chunk of its entry.
      const mainFiles = lazyTemplates.get(main![0]!)!;
      const secondFiles = lazyTemplates.get(second![0]!)!;
      expect(mainFiles).toHaveLength(1);
      expect(secondFiles).toHaveLength(1);
      expect(mainFiles[0]).toContain('SHARED_MODULE_BODY');
      expect(mainFiles[0]).not.toContain('UTIL_MODULE_BODY');
      expect(secondFiles[0]).toContain('SHARED_MODULE_BODY');
      expect(secondFiles[0]).toContain('UTIL_MODULE_BODY');
    },
  );

  test.each(['development', 'production'] as const)(
    'gets one lazy bundle per entry in a build without layers (%s)',
    async mode => {
      const { lazyBundlesOf, lazyTemplates } = await build(
        'lazy-bundle-multi-entry/main',
        mode,
        'background.js',
        'none',
      );

      const [main, second] = entries.map(entry => lazyBundlesOf(entry));
      expect(main).toHaveLength(1);
      expect(second).toHaveLength(1);
      expect(main![0]).not.toBe(second![0]);
      expect([...lazyTemplates.keys()].sort()).toStrictEqual(
        [main![0]!, second![0]!].sort(),
      );
      expect(lazyTemplates.get(main![0]!)).toHaveLength(1);
      expect(lazyTemplates.get(second![0]!)).toHaveLength(1);
      expect(lazyTemplates.get(main![0]!)![0]).not.toContain(
        'UTIL_MODULE_BODY',
      );
      expect(lazyTemplates.get(second![0]!)![0]).toContain('UTIL_MODULE_BODY');
    },
  );

  test.each(['development', 'production'] as const)(
    'pairs the chunks of the two layers of an entry (%s)',
    async mode => {
      const { lazyBundlesOf, lazyTemplates, lazyMainThreadTemplates } =
        await build(
          'lazy-bundle-multi-entry/main',
          mode,
          'background.js',
          'both',
        );

      const [main, second] = entries.map(entry => lazyBundlesOf(entry));
      expect(main).toHaveLength(1);
      expect(second).toHaveLength(1);
      expect(main![0]).not.toBe(second![0]);
      // The main thread of an entry loads the lazy bundle of its background.
      expect(lazyBundlesOf('main', 'main-thread')).toStrictEqual(main);
      expect(lazyBundlesOf('second', 'main-thread')).toStrictEqual(second);
      expect([...lazyTemplates.keys()].sort()).toStrictEqual(
        [main![0]!, second![0]!].sort(),
      );

      // Every lazy bundle holds one chunk per layer, both of its entry.
      for (const templates of [lazyTemplates, lazyMainThreadTemplates]) {
        expect(templates.get(main![0]!)).toHaveLength(1);
        expect(templates.get(second![0]!)).toHaveLength(1);
      }
      const mainFiles = [lazyTemplates, lazyMainThreadTemplates].map(
        templates => templates.get(main![0]!)![0]!,
      );
      const secondFiles = [lazyTemplates, lazyMainThreadTemplates].map(
        templates => templates.get(second![0]!)![0]!,
      );
      for (const file of mainFiles) {
        expect(file).toContain('SHARED_MODULE_BODY');
        expect(file).not.toContain('UTIL_MODULE_BODY');
      }
      for (const file of secondFiles) {
        expect(file).toContain('SHARED_MODULE_BODY');
        expect(file).toContain('UTIL_MODULE_BODY');
      }
    },
  );

  test.each(['development', 'production'] as const)(
    'keeps one lazy bundle when the entries share its chunk (%s)',
    async mode => {
      const { stats, lazyBundlesOf, lazyTemplates } = await build(
        'lazy-bundle-multi-entry/same-main',
        mode,
        'background.js',
      );

      const filename =
        `lazy-bundle/fixtures_lazy-bundle-multi-entry_shared.js.${stats.hash}.bundle`;
      expect(lazyBundlesOf('main')).toStrictEqual([filename]);
      expect(lazyBundlesOf('second')).toStrictEqual([filename]);
      expect([...lazyTemplates.keys()]).toStrictEqual([filename]);
      expect(lazyTemplates.get(filename)).toHaveLength(1);
    },
  );

  test.each(['development', 'production'] as const)(
    'keeps one lazy bundle when one module imports it for the entries (%s)',
    async mode => {
      const { stats, lazyBundlesOf, lazyTemplates } = await build(
        'lazy-bundle-multi-entry-importer/one-main',
        mode,
        'background.js',
      );

      // One `import()` is one chunk group, whatever the entries contain.
      const filename =
        `lazy-bundle/fixtures_lazy-bundle-multi-entry-importer_shared.js.${stats.hash}.bundle`;
      expect(lazyBundlesOf('main')).toStrictEqual([filename]);
      expect(lazyBundlesOf('second')).toStrictEqual([filename]);
      expect([...lazyTemplates.keys()]).toStrictEqual([filename]);

      // `second` does not contain `util.js`, so the chunk has to.
      const files = lazyTemplates.get(filename)!;
      expect(files).toHaveLength(1);
      expect(files[0]).toContain('SHARED_MODULE_BODY');
      expect(files[0]).toContain('UTIL_MODULE_BODY');
    },
  );

  test.each(['development', 'production'] as const)(
    'loads the lazy bundle of each import in an entry that has several (%s)',
    async mode => {
      const { lazyBundlesOf, lazyTemplates } = await build(
        'lazy-bundle-multi-entry-importer/both-main',
        mode,
        'background.js',
      );

      // `main` imports through `loader.js`, `second` through `loader.js` and
      // `loader-b.js`, and the chunks of the two differ.
      const main = lazyBundlesOf('main');
      const second = lazyBundlesOf('second');
      expect(main).toHaveLength(1);
      expect(second).toHaveLength(2);
      expect(new Set(second).size).toBe(2);
      expect(second).toContain(main[0]);
      expect([...lazyTemplates.keys()].sort()).toStrictEqual(
        [...second].sort(),
      );
      for (const filename of second) {
        expect(lazyTemplates.get(filename)).toHaveLength(1);
      }

      // The lazy bundle of `loader.js` is shared with `main`, which does not
      // contain `util.js`.
      const [ofLoader] = lazyTemplates.get(main[0]!)!;
      const [ofLoaderB] = lazyTemplates.get(
        second.find(filename => filename !== main[0])!,
      )!;
      expect(ofLoader).toContain('SHARED_MODULE_BODY');
      expect(ofLoader).toContain('UTIL_MODULE_BODY');
      expect(ofLoaderB).toContain('SHARED_MODULE_BODY');
      expect(ofLoaderB).not.toContain('UTIL_MODULE_BODY');
    },
  );
});
