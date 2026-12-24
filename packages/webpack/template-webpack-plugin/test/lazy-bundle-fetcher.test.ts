// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

// Output-shape tests live in `test/cases/lazy-bundle-fetcher/{fetchbundle,
// querycomponent}/`. This file is a separate runner because the bytecode
// gating is driven by env vars (`process.env.DEBUG`) that need to be
// flipped per test — `cases.test.ts` runs all cases in the same process,
// so env mutations would leak.

import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, test } from '@rstest/core';
import webpack from 'webpack';

import {
  LynxEncodePlugin,
  LynxTemplatePlugin,
  WebEncodePlugin,
} from '../src/index.js';
import { routeSections } from '../src/WebEncodePlugin.js';

const FIXTURE_ENTRY = './fixtures/lazy-bundle-fetcher/entry.js';
const BG_ONLY_FIXTURE_ENTRY = './fixtures/lazy-bundle-fetcher/bg-only.js';
const CONTEXT = dirname(fileURLToPath(import.meta.url));

interface CapturedEncode {
  outputName: string;
  lazyBundleFetcher: unknown;
  pageConfig: Record<string, unknown> | undefined;
  customSections: Record<string, { content: unknown; encoding?: string }>;
  tasmSections: Record<string, unknown>;
}

function captureBeforeEmit() {
  const captured: CapturedEncode[] = [];
  const plugin = (compiler: webpack.Compiler) => {
    compiler.hooks.thisCompilation.tap('cap', (compilation) => {
      const hooks = LynxTemplatePlugin.getLynxTemplatePluginHooks(compilation);
      hooks.beforeEmit.tapPromise('cap', (args) => {
        const tasmSections: Record<string, unknown> = {};
        for (const asset of compilation.getAssets()) {
          if (asset.info['lynx:tasm-section']) {
            tasmSections[asset.name] = asset.info['lynx:tasm-section'];
          }
        }
        captured.push({
          outputName: args.outputName,
          lazyBundleFetcher: args.finalEncodeOptions['lazyBundleFetcher'],
          pageConfig: args.finalEncodeOptions['pageConfig'] as
            | Record<string, unknown>
            | undefined,
          customSections: args.finalEncodeOptions.customSections as Record<
            string,
            { content: unknown; encoding?: string }
          >,
          tasmSections,
        });
        return Promise.resolve(args);
      });
    });
  };
  return { captured, plugin };
}

function buildConfig(
  capturePlugin: (compiler: webpack.Compiler) => void,
  mode: 'development' | 'production',
  entry = FIXTURE_ENTRY,
  normalizeWebManifest = false,
  lazyBundleFetcher: 'FetchBundle' | 'QueryComponent' = 'FetchBundle',
): webpack.Configuration {
  // Each build gets its own temp output dir so parallel/serial test runs
  // don't clobber each other (or the package's `dist/`).
  const dist = mkdtempSync(join(tmpdir(), 'tmpl-fetchbundle-'));
  return {
    context: CONTEXT,
    mode,
    devtool: false,
    entry,
    output: { iife: false, path: dist },
    plugins: [
      capturePlugin,
      new LynxTemplatePlugin({
        ...LynxTemplatePlugin.defaultOptions,
        lazyBundleFetcher,
        intermediate: '.rspeedy/main',
      }),
      normalizeWebManifest
        ? new WebEncodePlugin()
        : new LynxEncodePlugin(),
      (compiler) => {
        compiler.hooks.thisCompilation.tap('strip', (compilation) => {
          const hooks = LynxTemplatePlugin.getLynxTemplatePluginHooks(
            compilation,
          );
          hooks.asyncChunkName.tap(
            'strip',
            (chunkName) =>
              chunkName.replace(':main-thread', '').replace(':background', ''),
          );
        });
      },
      (compiler) => {
        compiler.hooks.thisCompilation.tap('mark-mt', (compilation) => {
          compilation.hooks.processAssets.tap(
            {
              name: 'mark-mt',
              stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_DERIVED,
            },
            (assets) => {
              for (const name of Object.keys(assets)) {
                if (!name.includes(':main-thread')) continue;
                const asset = compilation.getAsset(name);
                if (!asset) continue;
                compilation.updateAsset(asset.name, asset.source, {
                  ...asset.info,
                  'lynx:main-thread': true,
                });
              }
            },
          );
        });
      },
    ],
  };
}

function runWebpack(config: webpack.Configuration): Promise<webpack.Stats> {
  const compiler = webpack(config);
  return new Promise((resolve, reject) => {
    compiler.run((err, stats) => {
      if (err) return reject(err);
      if (!stats) return reject(new Error('webpack returned empty stats'));
      resolve(stats);
      compiler.close(() => void 0);
    });
  });
}

async function runAndGetMtEncoding(
  mode: 'development' | 'production',
): Promise<string | undefined> {
  const { captured, plugin } = captureBeforeEmit();
  await runWebpack(buildConfig(plugin, mode));
  const lazy = captured.find((c) => c.outputName.startsWith('lazy-bundle/'));
  return lazy?.customSections['main-thread']?.encoding;
}

describe('LynxTemplatePlugin: FetchBundle main-thread bytecode encoding', () => {
  const originalDebug = process.env['DEBUG'];
  void beforeEach(() => {
    // The vitest/rstest harness sets DEBUG=rspeedy by default, which
    // would force bytecode off in every test below. Clear it so each
    // test opts into a specific value.
    delete process.env['DEBUG'];
  });
  void afterEach(() => {
    if (originalDebug === undefined) delete process.env['DEBUG'];
    else process.env['DEBUG'] = originalDebug;
  });

  test('production → encoding: JsBytecode', async () => {
    expect(await runAndGetMtEncoding('production')).toBe('JsBytecode');
  });

  test('development → no JsBytecode encoding', async () => {
    expect(await runAndGetMtEncoding('development')).toBeUndefined();
  });

  test('DEBUG=rspeedy → no JsBytecode encoding even in production', async () => {
    process.env['DEBUG'] = 'rspeedy';
    expect(await runAndGetMtEncoding('production')).toBeUndefined();
  });

  test('DEBUG=other → JsBytecode encoding still on', async () => {
    process.env['DEBUG'] = 'unrelated';
    expect(await runAndGetMtEncoding('production')).toBe('JsBytecode');
  });

  test.each(['FetchBundle', 'QueryComponent'] as const)(
    'web encodes the selected %s CSS mode',
    async lazyBundleFetcher => {
      const { captured, plugin } = captureBeforeEmit();
      await runWebpack(
        buildConfig(
          plugin,
          'production',
          FIXTURE_ENTRY,
          true,
          lazyBundleFetcher,
        ),
      );
      const lazy = captured.find(entry =>
        entry.outputName.startsWith('lazy-bundle/')
      );
      expect(lazy?.pageConfig?.lazyBundleFetcher).toBe(lazyBundleFetcher);
      expect(lazy?.lazyBundleFetcher).toBeUndefined();
    },
  );

  test('web-normalized lazy entry remains the background section', async () => {
    const { captured, plugin } = captureBeforeEmit();
    await runWebpack(buildConfig(plugin, 'production', FIXTURE_ENTRY, true));
    const lazy = captured.find((entry) =>
      entry.outputName.startsWith('lazy-bundle/')
    );

    expect(
      Object.keys(routeSections(lazy!.customSections as never).manifest),
    ).toStrictEqual(['/background']);
  });

  test('native lazy background contains the executable chunk, not app-service', async () => {
    const { captured, plugin } = captureBeforeEmit();
    await runWebpack(buildConfig(plugin, 'production'));
    const lazy = captured.find((entry) =>
      entry.outputName.startsWith('lazy-bundle/')
    );
    const { background: sectionName } = lazy?.customSections['__sectionMap']
      ?.content as Record<string, string>;
    const background = lazy?.customSections[sectionName!]?.content;

    expect(lazy?.lazyBundleFetcher).toBeUndefined();
    expect(lazy?.pageConfig).toBeUndefined();
    expect(background).toEqual(expect.any(String));
    expect(background).toContain('"background"');
    expect(background).not.toContain('tt.define(\'/app-service.js\'');
  });

  test('background-only lazy bundle emits no-op main-thread section in production', async () => {
    const { captured, plugin } = captureBeforeEmit();
    await runWebpack(buildConfig(plugin, 'production', BG_ONLY_FIXTURE_ENTRY));
    const lazy = captured.find((c) => c.outputName.startsWith('lazy-bundle/'));
    const hashedName = (
      lazy?.customSections['__sectionMap']?.content as Record<string, string>
    )?.['background'];
    expect(hashedName).toMatch(/^background\.[0-9a-f]{8}$/);
    expect(lazy?.customSections[hashedName!]).toBeDefined();
    expect(lazy?.customSections['background']).toBeUndefined();
    expect(lazy?.customSections['main-thread']).toEqual({
      encoding: 'JsBytecode',
      content: '(function () {})',
    });
  });

  test('background-only lazy bundle emits plain no-op main-thread section in development', async () => {
    const { captured, plugin } = captureBeforeEmit();
    await runWebpack(buildConfig(plugin, 'development', BG_ONLY_FIXTURE_ENTRY));
    const lazy = captured.find((c) => c.outputName.startsWith('lazy-bundle/'));
    const hashedName = (
      lazy?.customSections['__sectionMap']?.content as Record<string, string>
    )?.['background'];
    expect(hashedName).toMatch(/^background\.[0-9a-f]{8}$/);
    expect(lazy?.customSections[hashedName!]).toBeDefined();
    expect(lazy?.customSections['background']).toBeUndefined();
    expect(lazy?.customSections['main-thread']).toEqual({
      content: '(function () {})',
    });
  });

  test('hashes background section, emits __sectionMap, and restamps tasm-section', async () => {
    const { captured, plugin } = captureBeforeEmit();
    await runWebpack(buildConfig(plugin, 'production', FIXTURE_ENTRY));
    const lazy = captured.find((c) => c.outputName.startsWith('lazy-bundle/'));
    expect(lazy).toBeDefined();

    const sectionMap = lazy!.customSections['__sectionMap']?.content as
      | Record<string, string>
      | undefined;
    expect(sectionMap?.['background']).toMatch(/^background\.[0-9a-f]{8}$/);

    const hashedName = sectionMap!['background']!;
    const bgContent = lazy!.customSections[hashedName]?.content;
    expect(typeof bgContent).toBe('string');
    expect(lazy!.customSections['background']).toBeUndefined();

    const expectedHash = createHash('sha256')
      .update(bgContent as string)
      .digest('hex')
      .slice(0, 8);
    expect(hashedName).toBe(`background.${expectedHash}`);

    const bgTasmSections = Object.values(lazy!.tasmSections).filter(
      (v) =>
        Array.isArray(v) && v[0] === 'customSections' && v[1] === hashedName,
    );
    expect(bgTasmSections.length).toBe(1);
  });

  test('produces different hashed background section names when background content changes', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'tmpl-bg-hash-'));
    const entryA = join(tmp, 'entry-a.js');
    const entryB = join(tmp, 'entry-b.js');
    const chunkA = join(tmp, 'chunk-a.js');
    const chunkB = join(tmp, 'chunk-b.js');
    writeFileSync(chunkA, 'export const version = "v1";\n');
    writeFileSync(chunkB, 'export const version = "v2";\n');
    writeFileSync(
      entryA,
      `void import(/* webpackChunkName: 'foo:background' */ ${
        JSON.stringify(chunkA)
      });\n`,
    );
    writeFileSync(
      entryB,
      `void import(/* webpackChunkName: 'foo:background' */ ${
        JSON.stringify(chunkB)
      });\n`,
    );

    const capA = captureBeforeEmit();
    await runWebpack(buildConfig(capA.plugin, 'production', entryA));
    const capB = captureBeforeEmit();
    await runWebpack(buildConfig(capB.plugin, 'production', entryB));

    const lazyA = capA.captured.find((c) =>
      c.outputName.startsWith('lazy-bundle/')
    );
    const lazyB = capB.captured.find((c) =>
      c.outputName.startsWith('lazy-bundle/')
    );
    const hashA = (
      lazyA?.customSections['__sectionMap']?.content as Record<string, string>
    )?.['background'];
    const hashB = (
      lazyB?.customSections['__sectionMap']?.content as Record<string, string>
    )?.['background'];

    expect(hashA).toMatch(/^background\.[0-9a-f]{8}$/);
    expect(hashB).toMatch(/^background\.[0-9a-f]{8}$/);
    expect(hashA).not.toBe(hashB);
  });
});
