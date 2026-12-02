// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { rspack } from '@rspack/core';
import { afterAll, describe, expect, it, rstest } from '@rstest/core';

import { ExternalsLoadingPlugin } from '../src/index.js';
import type { ExternalsLoadingPluginOptions } from '../src/index.js';

const tempDirs: string[] = [];

async function compile(
  externals: ExternalsLoadingPluginOptions['externals'],
  entrySource: string,
) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lynx-runtime-libname-'));
  tempDirs.push(dir);
  await fs.writeFile(path.join(dir, 'entry.js'), entrySource);
  await new Promise<void>((resolve, reject) => {
    const compiler = rspack({
      mode: 'development',
      context: dir,
      entry: {
        background: { import: './entry.js', layer: 'background' },
        'main-thread': { import: './entry.js', layer: 'main-thread' },
      },
      output: {
        path: path.join(dir, 'dist'),
        filename: '[name].js',
        publicPath: 'https://cdn.example/',
      },
      optimization: { concatenateModules: true },
      plugins: [
        new ExternalsLoadingPlugin({
          mainThreadLayer: 'main-thread',
          backgroundLayer: 'background',
          externals,
        }),
      ],
    });
    compiler.run((error, stats) => {
      compiler.close(closeError => {
        if (error) reject(error);
        else if (closeError) reject(closeError);
        else if (stats?.hasErrors()) reject(new Error(stats.toString()));
        else resolve();
      });
    });
  });
  return {
    background: await fs.readFile(
      path.join(dir, 'dist', 'background.js'),
      'utf8',
    ),
    'main-thread': await fs.readFile(
      path.join(dir, 'dist', 'main-thread.js'),
      'utf8',
    ),
  };
}

function run(
  code: string,
  options: {
    globalProps?: Record<string, unknown>;
    systemInfo?: Record<string, unknown>;
    hostGlobals?: Record<string, unknown>;
  } = {},
) {
  const fetchBundle = rstest.fn((url: string) => {
    const response = { code: 0, url };
    return {
      wait: () => response,
      then: (cb: (r: object) => void) => Promise.resolve(response).then(cb),
    };
  });
  const loadScript = rstest.fn((
    sectionPath: string,
    { bundleName }: { bundleName: string },
  ) => ({
    sectionPath,
    bundleName,
    Split: { sectionPath, bundleName, sub: 'Split' },
  }));
  const sandbox: Record<string, unknown> = {
    lynx: {
      [Symbol.for('__LYNX_EXTERNAL_GLOBAL__')]: { ...options.hostGlobals },
      __globalProps: options.globalProps ?? {},
      SystemInfo: options.systemInfo ?? {},
      fetchBundle,
      getCustomSectionSync: () => undefined,
      loadScript,
    },
    __LoadStyleSheet: () => null,
  };
  runInNewContext(code, sandbox);
  return { sandbox, fetchBundle, loadScript };
}

describe('runtime libraryName expression', () => {
  afterAll(async () => {
    await Promise.all(
      tempDirs.map(dir => fs.rm(dir, { recursive: true, force: true })),
    );
  });

  it.each([false, true])(
    'picks legacy subpath or own bundle at runtime (async: %s)',
    async isAsync => {
      const code = await compile(
        {
          'pkg-split': {
            libraryName: {
              expr:
                'lynx.__globalProps.legacy ? [\'Legacy\', \'Split\'] : undefined',
            },
            ...(isAsync
              ? { bundlePath: 'split.bundle' }
              : { url: 'https://cdn.example/split.bundle' }),
            async: isAsync,
            background: { sectionPath: 'Split' },
            mainThread: { sectionPath: 'Split__main-thread' },
          },
          'pkg-legacy': {
            libraryName: 'Legacy',
            url: 'https://cdn.example/legacy.bundle',
            async: isAsync,
            background: { sectionPath: 'Legacy' },
            mainThread: { sectionPath: 'Legacy__main-thread' },
          },
        },
        isAsync
          ? 'globalThis.__load = () => import("pkg-split").then(m => m.default);'
          : 'import split from "pkg-split"; globalThis.__value = split;',
      );

      for (const layer of ['background', 'main-thread'] as const) {
        const legacyEnv = run(code[layer], {
          globalProps: { legacy: true },
        });
        const legacyValue = isAsync
          ? await (legacyEnv.sandbox['__load'] as () => Promise<unknown>)()
          : legacyEnv.sandbox['__value'];
        expect(legacyValue).toMatchObject({
          bundleName: 'https://cdn.example/legacy.bundle',
          sub: 'Split',
        });
        expect(legacyEnv.fetchBundle).toHaveBeenCalledExactlyOnceWith(
          'https://cdn.example/legacy.bundle',
          {},
        );

        const defaultEnv = run(code[layer], {
          globalProps: { legacy: false },
        });
        const defaultValue = isAsync
          ? await (defaultEnv.sandbox['__load'] as () => Promise<unknown>)()
          : defaultEnv.sandbox['__value'];
        expect(defaultValue).toMatchObject({
          bundleName: 'https://cdn.example/split.bundle',
        });
        expect(defaultEnv.fetchBundle).toHaveBeenCalledExactlyOnceWith(
          'https://cdn.example/split.bundle',
          {},
        );
      }
    },
  );

  it('supports virtual alias without url or bundlePath and async predicate', async () => {
    const code = await compile(
      {
        'pkg-virtual': {
          libraryName: {
            expr:
              '(() => lynx.__globalProps.useHost ? \'HostLib\' : [\'Fallback\', \'Split\'])()',
          },
          async: ({ systemInfo }) => Boolean(systemInfo['asyncMode']),
          background: { sectionPath: '' },
          mainThread: { sectionPath: '' },
        },
        'pkg-fallback': {
          libraryName: 'Fallback',
          url: 'https://cdn.example/fallback.bundle',
          async: ({ systemInfo }) => Boolean(systemInfo['asyncMode']),
          background: { sectionPath: 'Fallback' },
          mainThread: { sectionPath: 'Fallback__main-thread' },
        },
      },
      'globalThis.__load = () => import("pkg-virtual").then(m => m.default);',
    );

    for (const layer of ['background', 'main-thread'] as const) {
      const hostValue = { from: 'host' };
      const hostEnv = run(code[layer], {
        globalProps: { useHost: true },
        systemInfo: { asyncMode: false },
        hostGlobals: { HostLib: hostValue },
      });
      await expect(
        (hostEnv.sandbox['__load'] as () => Promise<unknown>)(),
      ).resolves.toBe(hostValue);
      expect(hostEnv.fetchBundle).not.toHaveBeenCalled();

      const fallbackEnv = run(code[layer], {
        globalProps: { useHost: false },
        systemInfo: { asyncMode: true },
      });
      await expect(
        (fallbackEnv.sandbox['__load'] as () => Promise<unknown>)(),
      ).resolves.toMatchObject({
        bundleName: 'https://cdn.example/fallback.bundle',
        sub: 'Split',
      });
      expect(fallbackEnv.fetchBundle).toHaveBeenCalledExactlyOnceWith(
        'https://cdn.example/fallback.bundle',
        {},
      );
    }
  });

  it.each(['lib', 'lib // selected library\n'])(
    'evaluates %j in the runtime scope',
    async expr => {
      const code = await compile({
        pkg: {
          libraryName: { expr },
          background: { sectionPath: '' },
          mainThread: { sectionPath: '' },
        },
      }, 'globalThis.__load = () => import("pkg").then(m => m.default);');
      for (const layer of Object.values(code)) {
        const env = run(layer, { hostGlobals: { Selected: 'host export' } });
        env.sandbox['lib'] = 'Selected';
        await expect((env.sandbox['__load'] as () => Promise<unknown>)())
          .resolves.toBe('host export');
      }
    },
  );

  it('uses the request key for a null selection and identifies missing libraries', async () => {
    const code = await compile({
      pkg: {
        libraryName: { expr: 'lynx.__globalProps.target' },
        background: { sectionPath: '' },
        mainThread: { sectionPath: '' },
      },
    }, 'globalThis.__load = () => import("pkg").then(m => m.default);');
    for (const layer of Object.values(code)) {
      const load = (target: unknown) => {
        const env = run(layer, {
          globalProps: { target },
          hostGlobals: { pkg: 'default' },
        });
        return (env.sandbox['__load'] as () => Promise<unknown>)();
      };
      await expect(load(null)).resolves.toBe('default');
      await expect(load(['Missing', 'Sub'])).rejects.toThrow(/Missing/);
    }
  });

  it.each(
    [
      [undefined, /non-empty `libraryName\.expr`/],
      [123, /non-empty `libraryName\.expr`/],
      ['   ', /non-empty `libraryName\.expr`/],
      ['if (true) {', SyntaxError],
      ['1); (2', SyntaxError],
    ] as const,
  )('rejects invalid libraryName.expr: %j', (expr, error) => {
    expect(() =>
      new ExternalsLoadingPlugin({
        mainThreadLayer: 'main-thread',
        backgroundLayer: 'background',
        externals: { pkg: { libraryName: { expr: expr as string } } },
      })
    ).toThrow(error);
  });
});
