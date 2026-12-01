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
import type { ExternalValue } from '../src/index.js';

const layers = ['main-thread', 'background'] as const;
const tempDirs: string[] = [];

const section = (name: string) => ({
  background: { sectionPath: name },
  mainThread: { sectionPath: `${name}__main-thread` },
});

const externals: Record<string, ExternalValue> = {
  'pkg-sync': {
    libraryName: 'Sync',
    bundlePath: '/sync.bundle',
    async: false,
    timeout: 3000,
    retries: 2,
    ...section('Sync'),
  },
  'pkg-async': {
    libraryName: 'Async',
    url: 'https://cdn-a.example/async.bundle',
    async: ({ systemInfo }) => systemInfo['platform'] !== 'iOS',
    ...section('Shared'),
  },
  // Shares the bundle and section of `pkg-async`.
  'pkg-twin': {
    libraryName: 'Twin',
    url: 'https://cdn-a.example/async.bundle',
    async: true,
    ...section('Shared'),
  },
};

async function compile(
  loader: string | undefined,
  mode: 'development' | 'production' = 'development',
) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lynx-custom-loader-'));
  tempDirs.push(dir);
  await new Promise<void>((resolve, reject) => {
    const compiler = rspack({
      mode,
      context: path.join(__dirname, 'fixtures', 'custom-loader'),
      entry: {
        'main-thread': { import: './entry.js', layer: 'main-thread' },
        background: { import: './entry.js', layer: 'background' },
      },
      output: {
        path: dir,
        filename: '[name].js',
        publicPath: 'https://cdn-a.example/',
      },
      optimization: { concatenateModules: false },
      plugins: [
        new ExternalsLoadingPlugin({
          mainThreadLayer: 'main-thread',
          backgroundLayer: 'background',
          externals,
          ...(loader ? { loader } : {}),
        }),
      ],
    });
    compiler.run((error, stats) =>
      compiler.close((closeError) => {
        if (error) reject(error);
        else if (closeError) reject(closeError);
        else if (stats?.hasErrors()) reject(new Error(stats.toString()));
        else resolve();
      })
    );
  });
  return {
    'main-thread': await fs.readFile(path.join(dir, 'main-thread.js'), 'utf8'),
    background: await fs.readFile(path.join(dir, 'background.js'), 'utf8'),
  };
}

function run(code: string, timesOut = (_url: string) => false) {
  const response = (url: string) => ({ code: timesOut(url) ? -2 : 0, url });
  const fetchBundle = rstest.fn((url: string) => ({
    wait: () => response(url),
    then: (callback: (response: object) => void) =>
      queueMicrotask(() => callback(response(url))),
  }));
  const loadScript = rstest.fn((
    sectionPath: string,
    { bundleName }: { bundleName: string },
  ) => ({ sectionPath, bundleName }));
  const sandbox: Record<string, unknown> = {
    __requests: [],
    SystemInfo: { platform: 'iOS' },
    lynx: {
      fetchBundle,
      getCustomSectionSync: () => undefined,
      loadScript,
    },
    __LoadStyleSheet: () => null,
  };
  runInNewContext(code, sandbox);
  const load = (name: string) =>
    (sandbox[name] as () => Promise<{ default: unknown }>)().then((m) =>
      m.default
    );
  return { sandbox, fetchBundle, loadScript, load };
}

describe('custom loader', () => {
  afterAll(async () => {
    await Promise.all(
      tempDirs.map((dir) => fs.rm(dir, { recursive: true, force: true })),
    );
  });

  it.each([
    ['./record-loader.js', 'cdn-sg'],
    ['./record-loader.cjs', 'cdn-b'],
  ])('fetches the URL returned by %s', async (loader, host) => {
    const code = await compile(loader);
    for (const layer of layers) {
      const env = run(code[layer]);
      const suffix = layer === 'background' ? '' : '__main-thread';
      const extra = loader.endsWith('.cjs') ? {} : { region: 'sg' };

      expect(env.sandbox['__sync']).toEqual({
        sectionPath: `Sync${suffix}`,
        bundleName: `https://${host}.example/sync.bundle`,
      });
      expect(env.sandbox['__requests']).toEqual([
        { url: 'https://cdn-a.example/sync.bundle', ...extra },
      ]);

      await env.load('__async');
      await env.load('__twin');
      // Externals sharing a bundle share one fetch.
      expect(env.sandbox['__requests']).toEqual([
        { url: 'https://cdn-a.example/sync.bundle', ...extra },
        { url: 'https://cdn-a.example/async.bundle', ...extra },
      ]);
      expect(env.fetchBundle.mock.calls.map(([url]) => url)).toEqual([
        `https://${host}.example/sync.bundle`,
        `https://${host}.example/async.bundle`,
      ]);
      expect(env.loadScript).toHaveBeenCalledTimes(3);
    }
  });

  it('calls the loader again for every retry', async () => {
    // A production build keeps the default export of the loader.
    const code = await compile('./rewrite-loader.js', 'production');
    for (const layer of layers) {
      const env = run(code[layer], (url) => url.includes('cdn-a'));
      expect(env.fetchBundle.mock.calls.map(([url]) => url)).toEqual([
        'https://cdn-a.example/sync.bundle',
        'https://cdn-b.example/sync.bundle',
      ]);
      expect(env.sandbox['__sync']).toMatchObject({
        bundleName: 'https://cdn-b.example/sync.bundle',
      });
      // Without retries, the first timeout is final.
      await expect(env.load('__twin')).rejects.toThrow(
        'Failed to fetch external source https://cdn-a.example/async.bundle',
      );
    }
  });

  it('fetches a Promise URL for asynchronous externals', async () => {
    const code = await compile('./async-promise-loader.js');
    for (const layer of layers) {
      const env = run(code[layer]);
      await expect(env.load('__twin')).resolves.toMatchObject({
        bundleName: 'https://cdn-b.example/async.bundle',
      });
      expect(env.fetchBundle.mock.calls.map(([url]) => url)).toEqual([
        'https://cdn-b.example/sync.bundle',
        'https://cdn-b.example/async.bundle',
      ]);
    }
  });

  it('rejects a Promise URL for synchronous externals', async () => {
    const code = await compile('./sync-promise-loader.js');
    for (const layer of layers) {
      expect(() => run(code[layer])).toThrow(
        'Synchronous external loading requires a synchronous URL resolver',
      );
    }
  });

  it('does not change the output without a loader', async () => {
    const code = await compile(undefined);
    for (const layer of layers) {
      expect(code[layer]).not.toContain('fetchWithLoader');
      expect(code[layer]).not.toContain('__lynx_external_loader__');
    }
  });
});
