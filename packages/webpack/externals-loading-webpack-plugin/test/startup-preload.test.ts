// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { rspack } from '@rspack/core';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  rstest,
} from '@rstest/core';

import { LynxCacheEventsPlugin } from '@lynx-js/cache-events-webpack-plugin';

import { ExternalsLoadingPlugin } from '../src/index.js';

const predicate = ({ systemInfo }: { systemInfo: Record<string, unknown> }) =>
  systemInfo['platform'] === 'Harmony' || systemInfo['platform'] === 'web';

const external = (libraryName: string | string[]) => ({
  libraryName,
  url: 'component.bundle',
  startupPreload: true,
  async: predicate,
  mainThread: { sectionPath: 'component' },
  background: { sectionPath: 'component' },
});

describe('startup preload configuration', () => {
  it('rejects inconsistent settings across namespace subpaths', () => {
    expect(() =>
      new ExternalsLoadingPlugin({
        mainThreadLayer: 'main-thread',
        backgroundLayer: 'background',
        externals: {
          component: external('Component'),
          'component/subpath': {
            ...external(['Component', 'Nested']),
            startupPreload: false,
          },
        },
      })
    ).toThrow('Inconsistent startupPreload for namespace Component');
  });

  it('rejects async preload with an extracted runtime before compilation', () => {
    expect(() =>
      rspack({
        mode: 'development',
        optimization: { runtimeChunk: 'single' },
        plugins: [
          new ExternalsLoadingPlugin({
            mainThreadLayer: 'main-thread',
            backgroundLayer: 'background',
            externals: { component: external('Component') },
          }),
        ],
      })
    ).toThrow(
      'Async startupPreload requires optimization.runtimeChunk to be false',
    );
  });

  it('requires a static namespace to preload', () => {
    expect(() =>
      new ExternalsLoadingPlugin({
        mainThreadLayer: 'main-thread',
        backgroundLayer: 'background',
        externals: {
          component: {
            ...external('Component'),
            libraryName: { expr: 'select()' },
          },
        },
      })
    ).toThrow('startupPreload requires a static libraryName');
  });
});

describe('application startup preload', () => {
  let directory: string;
  let source: string;
  let background: string;

  async function compile(
    mode: 'platform' | 'sync' | 'background-async' | 'mixed',
  ) {
    const mixed = mode === 'mixed';
    const appExternal = (name: string | string[]) => ({
      ...external(name),
      async: mode === 'platform' ? predicate : false,
    });
    await new Promise<void>((resolve, reject) => {
      const compiler = rspack({
        mode: 'development',
        context: path.join(__dirname, 'fixtures', 'import-order'),
        entry: mixed
          ? {
            'mixed__main-thread': {
              import: 'data:text/javascript,import "first"; import "second";',
              layer: 'main-thread',
            },
          }
          : {
            background: { import: './runtime-index.js', layer: 'background' },
            'app__main-thread': {
              import: './runtime-index.js',
              layer: 'main-thread',
            },
          },
        output: {
          path: directory,
          filename: '[name].js',
          publicPath: '',
          chunkLoading: 'lynx',
          enabledChunkLoadingTypes: [],
          library: { type: 'commonjs2' },
        },
        plugins: [
          new LynxCacheEventsPlugin(),
          new ExternalsLoadingPlugin({
            mainThreadLayer: 'main-thread',
            backgroundLayer: 'background',
            externals: mixed
              ? {
                first: {
                  ...external('First'),
                  url: 'first.bundle',
                  async: true,
                },
                second: {
                  ...external('Second'),
                  url: 'second.bundle',
                  async: false,
                },
              }
              : {
                component: appExternal('Component'),
                'component-alias': appExternal('Alias'),
                'component/subpath': appExternal(['Component', 'Nested']),
                backgroundOnly: {
                  libraryName: 'BackgroundOnly',
                  background: { sectionPath: 'other' },
                  async: true,
                  startupPreload: mode === 'background-async',
                  url: 'background-only.bundle',
                },
                unused: {
                  ...external('Unused'),
                  startupPreload: false,
                  url: 'unused.bundle',
                },
              },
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
  }

  beforeAll(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'lynx-preload-'));
    await compile('platform');
    source = await fs.readFile(
      path.join(directory, 'app__main-thread.js'),
      'utf8',
    );
    background = await fs.readFile(
      path.join(directory, 'background.js'),
      'utf8',
    );
  });

  afterAll(async () => {
    if (directory) await fs.rm(directory, { recursive: true, force: true });
  });

  function start(
    platform: string,
    code = 0,
    bundle = source,
    requests: string[] = [],
  ) {
    const events: string[] = [];
    const component = { run: () => events.push('run') };
    const response = { code, url: 'component.bundle' };
    const wait = rstest.fn(() => response);
    const fetchBundle = rstest.fn((url: string) => {
      requests.push(url);
      return {
        wait,
        then: (cb: (r: object) => void) => queueMicrotask(() => cb(response)),
      };
    });
    const app = {};
    const context = {
      module: { exports: undefined as unknown },
      __externalOrder: { events },
      __LoadStyleSheet: () => null,
      renderPage: () => {
        events.push('render');
      },
      lynx: {
        SystemInfo: { platform },
        getApp: () => app,
        getCustomSectionSync: () => undefined,
        fetchBundle,
        loadScript: () => {
          events.push('load');
          context.renderPage = () => {
            events.push('registered');
          };
          if (platform === 'Harmony' && bundle === source) context.renderPage();
          return { ...component, Nested: component };
        },
      },
    };
    runInNewContext(bundle, context);
    return { context, events, fetchBundle, wait };
  }

  it('loads once and runs synchronous entries in the same tick', () => {
    expect(source).not.toContain('__webpack_require__.a(');
    const { events, wait, fetchBundle } = start('iOS');
    expect(events).toEqual(['load', 'init', 'run', 'run', 'run']);
    expect(wait).toHaveBeenCalledTimes(1);
    expect(fetchBundle).toHaveBeenCalledTimes(1);
  });

  it('preloads the background namespace before evaluating imports', async () => {
    const { context, events, fetchBundle } = start('Harmony', 0, background);
    expect(events).toEqual([]);
    await context.module.exports;
    expect(events).toEqual(['load', 'init', 'run', 'run', 'run']);
    expect(fetchBundle).toHaveBeenCalledTimes(1);
  });

  it('replays early calls in order after the entry runs', async () => {
    const { context, events, fetchBundle, wait } = start('Harmony');
    context.renderPage();
    expect(events).toEqual([]);
    await context.module.exports;
    expect(events).toEqual([
      'load',
      'init',
      'run',
      'run',
      'run',
      'registered',
      'registered',
    ]);
    expect(wait).not.toHaveBeenCalled();
    expect(fetchBundle).toHaveBeenCalledTimes(1);
  });

  it('omits the main-thread cache for synchronous preloads even with an async background external', async () => {
    await compile('background-async');
    const sync = await fs.readFile(
      path.join(directory, 'app__main-thread.js'),
      'utf8',
    );
    expect(sync).not.toContain('__webpack_require__.lynx_ce');
    expect(source).toContain('__webpack_require__.lynx_ce');
    const { events, wait } = start('Harmony', 0, sync);
    expect(events).toEqual(['load', 'init', 'run', 'run', 'run']);
    expect(wait).toHaveBeenCalledTimes(1);
    expect(() => start('Harmony', 1, sync)).toThrow('Failed to fetch');
  });

  it('preloads synchronous externals before both entries without injecting a cache', async () => {
    await compile('sync');
    for (const file of ['app__main-thread.js', 'background.js']) {
      const bundle = await fs.readFile(path.join(directory, file), 'utf8');
      expect(bundle).not.toContain('__webpack_require__.lynx_ce');
      expect(bundle).not.toContain('const startEntry =');
      expect(start('Harmony', 0, bundle).events).toEqual([
        'load',
        'init',
        'run',
        'run',
        'run',
      ]);
    }
  });

  it('propagates sync failure while observing earlier async rejections', async () => {
    await compile('mixed');
    const mixed = await fs.readFile(
      path.join(directory, 'mixed__main-thread.js'),
      'utf8',
    );
    expect(mixed).toContain('__webpack_require__.lynx_ce');
    const requests: string[] = [];
    expect(() => start('Harmony', 1, mixed, requests)).toThrow(
      'Failed to fetch',
    );
    expect(requests).toEqual(['first.bundle', 'second.bundle']);
    // Let the first request reject. The runner reports unhandled rejections.
    await new Promise<void>(resolve => setImmediate(resolve));
  });

  it('preserves callback replay and propagates fetch rejection', async () => {
    const { context, events } = start('Harmony', 1);
    context.renderPage();
    await expect(context.module.exports).rejects.toThrow('Failed to fetch');
    expect(events).toEqual(['render']);
    context.renderPage();
    expect(events).toEqual(['render', 'render']);
  });
});
