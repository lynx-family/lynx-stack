// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';

import { rspack } from '@rspack/core';
import { expect, it } from '@rstest/core';

import { ExternalsLoadingPlugin } from '../src/index.js';

const layers = {
  mainThreadLayer: 'main-thread',
  backgroundLayer: 'background',
};

function plugin(name: string, timeout: number, url = 'shared.bundle') {
  return new ExternalsLoadingPlugin({
    ...layers,
    timeout,
    externals: {
      [name]: {
        url,
        async: false,
        background: { sectionPath: name + '-bg' },
        mainThread: { sectionPath: name + '-mt' },
      },
    },
  });
}

async function compile(
  plugins: ExternalsLoadingPlugin[],
  entries: Record<string, { import: string; layer: string }>,
) {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'lynx-externals-'),
  );
  try {
    await new Promise<void>((resolve, reject) => {
      const compiler = rspack({
        mode: 'development',
        devtool: false,
        entry: entries,
        output: { path: directory, publicPath: '' },
        plugins,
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
    const sources = new Map<string, string>();
    for (const name of Object.keys(entries)) {
      sources.set(
        name,
        await fs.readFile(path.join(directory, name + '.js'), 'utf8'),
      );
    }
    return sources;
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

it.each(['ab', 'ba', 'shared'])(
  'loads both plugins on each layer: %s',
  async mode => {
    const shared = mode === 'shared';
    const entry = 'data:text/javascript,import "a"; import "b";';
    const plugins = [
      plugin('a', 1000),
      plugin('b', 2000, shared ? 'shared.bundle' : 'b.bundle'),
    ];
    if (mode === 'ba') plugins.reverse();
    const sources = await compile([
      plugin('a', 3000, 'overridden.bundle'),
      ...plugins,
    ], {
      bg: { import: entry, layer: layers.backgroundLayer },
      mt: { import: entry, layer: layers.mainThreadLayer },
    });
    for (const [layer, source] of sources) {
      const requests: string[] = [];
      const sections: string[] = [];
      const waits: number[] = [];
      runInNewContext(source, {
        __LoadStyleSheet() {
          return null;
        },
        lynx: {
          fetchBundle(url: string) {
            requests.push(url);
            return {
              wait(timeout: number) {
                waits.push(timeout);
                return { code: 0, url };
              },
            };
          },
          loadScript(section: string) {
            sections.push(section);
            return {};
          },
          getCustomSectionSync: () => undefined,
        },
      });
      expect(requests).toEqual(
        shared ? ['shared.bundle'] : ['shared.bundle', 'b.bundle'],
      );
      expect(sections).toEqual(['a-' + layer, 'b-' + layer]);
      expect(waits).toEqual(shared ? [1] : [1, 2]);
    }
  },
);

it.each([false, true])(
  'shares one loader across mounts and selects requests by layer (async preload: %s)',
  async preload => {
    const local = new ExternalsLoadingPlugin({
      ...layers,
      externals: {
        a: {
          libraryName: 'Same',
          url: 'shared.bundle',
          async: false,
          background: { sectionPath: 'local-bg' },
          mainThread: { sectionPath: 'local-mt' },
        },
      },
    });
    const other = new ExternalsLoadingPlugin({
      backgroundLayer: 'background',
      mainThreadLayer: 'custom',
      globalObject: 'globalThis',
      externals: {
        b: {
          libraryName: 'Same',
          url: 'shared.bundle',
          async: preload,
          startupPreload: preload,
          background: { sectionPath: 'other-bg' },
        },
        a: {
          url: 'other.bundle',
          async: false,
          mainThread: { sectionPath: 'other-mt' },
        },
      },
    });
    const sources = await compile([local, other], {
      bg: {
        import: 'data:text/javascript,import "a"; import "b";',
        layer: 'background',
      },
      mt: { import: 'data:text/javascript,import "a";', layer: 'main-thread' },
      custom: { import: 'data:text/javascript,import "a";', layer: 'custom' },
    });
    for (const [layer, source] of sources) {
      expect(source.match(/function createRetryingHandler\(/g)).toHaveLength(1);
      const requests: string[] = [];
      const sections: string[] = [];
      const key = Symbol.for('__LYNX_EXTERNAL_GLOBAL__');
      const context = {
        [key]: {} as Record<string, string>,
        __LoadStyleSheet: () => null,
        lynx: {
          [key]: {} as Record<string, string>,
          getCustomSectionSync: () => undefined,
          fetchBundle(url: string) {
            requests.push(url);
            const response = { code: 0, url };
            return {
              wait: () => response,
              then: (cb: (value: object) => void) =>
                queueMicrotask(() => cb(response)),
            };
          },
          loadScript(section: string) {
            sections.push(section);
            return section;
          },
        },
      };
      runInNewContext(source, context);
      await setImmediate();
      expect(requests).toEqual([
        layer === 'custom' ? 'other.bundle' : 'shared.bundle',
      ]);
      if (layer === 'bg') {
        expect(sections).toEqual(
          preload ? ['other-bg', 'local-bg'] : ['local-bg', 'other-bg'],
        );
        expect(context.lynx[key]['Same']).toBe('local-bg');
        expect(context[key]['Same']).toBe('other-bg');
      } else {
        expect(sections).toEqual([
          layer === 'custom' ? 'other-mt' : 'local-mt',
        ]);
      }
    }
  },
);

it.each([false, true])(
  'keeps a sync subpath usable alongside an async root (root first: %s)',
  async rootFirst => {
    const shared = { url: 'shop.bundle', background: { sectionPath: 'shop' } };
    const root = new ExternalsLoadingPlugin({
      ...layers,
      externals: { shop: { ...shared, libraryName: 'Shop', async: true } },
    });
    const subpath = new ExternalsLoadingPlugin({
      ...layers,
      externals: {
        'shop/cart': { ...shared, libraryName: ['Shop', 'cart'], async: false },
      },
    });
    const sources = await compile(
      rootFirst ? [root, subpath] : [subpath, root],
      {
        sync: {
          import:
            'data:text/javascript,import { count } from "shop/cart"; globalThis.count = count();',
          layer: 'background',
        },
        both: {
          import:
            'data:text/javascript,import { cart } from "shop"; import { count } from "shop/cart"; globalThis.count = cart.count() + count();',
          layer: 'background',
        },
      },
    );
    for (const [entry, source] of sources) {
      const context = {
        count: 0,
        lynx: {
          fetchBundle: (url: string) => {
            const response = { code: 0, url };
            return {
              wait: () => response,
              then: (cb: (value: object) => void) => cb(response),
            };
          },
          getCustomSectionSync: () => undefined,
          loadScript: () => ({ cart: { count: () => 1 } }),
        },
      };
      runInNewContext(source, context);
      if (entry === 'both') await setImmediate();
      expect(context.count).toBe(entry === 'both' ? 2 : 1);
    }
  },
);
