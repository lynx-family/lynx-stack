// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { RsbuildPluginAPI, Rspack } from '@rsbuild/core';

export function configureInlineIslands(
  api: RsbuildPluginAPI,
  inline: Record<string, string> | undefined,
): void {
  const resources = Object.entries(inline ?? {}).map(([id, file]) => {
    if (!id) throw new Error('Inline island IDs must not be empty');
    return { id, file: path.resolve(api.context.rootPath, file) };
  });
  if (resources.length === 0) return;
  const entries = {
    main: path.join(api.context.rootPath, '.lynx-islands.__island_main'),
    background: path.join(
      api.context.rootPath,
      '.lynx-islands.__island_background',
    ),
  };
  api.modifyRspackConfig({
    order: 'post',
    handler(config) {
      const layers = api.useExposed<{
        MAIN_THREAD: string;
        BACKGROUND: string;
      }>(Symbol.for('LAYERS')) ?? (api.context.callerName === 'rslib'
        ? { MAIN_THREAD: 'lynx:main-thread', BACKGROUND: 'lynx:background' }
        : undefined);
      const xmlLoader = api.useExposed<string>(
        Symbol.for('@lynx-js/rsbuild-plugin:lynxml-loader'),
      );
      if (!layers || !xmlLoader) {
        throw new Error(
          'pluginIslands inline resources require pluginLynx and Lynx thread layers',
        );
      }
      if (!config.entry || typeof config.entry !== 'object') {
        throw new Error(
          'pluginIslands inline resources require statically configured entries',
        );
      }
      let registered = false;
      for (const entry of Object.values(config.entry)) {
        if (
          typeof entry !== 'object' || !('import' in entry) || !entry.import
        ) continue;
        let registration: string | undefined;
        if (entry.layer === layers.MAIN_THREAD) registration = entries.main;
        if (entry.layer === layers.BACKGROUND) {
          registration = entries.background;
        }
        if (!registration) continue;
        entry.import = [
          registration,
          ...typeof entry.import === 'string' ? [entry.import] : entry.import,
        ];
        registered = true;
      }
      if (!registered) {
        throw new Error(
          'pluginIslands inline resources require entries assigned to Lynx thread layers',
        );
      }
      config.module ??= {};
      config.module.rules ??= [];
      config.module.rules.push({
        test: /\.__island_(?:main|background)$/,
        type: 'javascript/auto',
        sideEffects: true,
      });
      config.plugins ??= [];
      config.plugins.push({
        apply(compiler: Rspack.Compiler) {
          new compiler.webpack.experiments.VirtualModulesPlugin(
            createInlineEntries(resources, entries, xmlLoader),
          ).apply(compiler);
        },
      });
    },
  });
}

// Generated registration runs before each entry, preserving its exports. The shared
// LynXML loader owns extraction, CSS collection and resource watch dependencies.
function createInlineEntries(
  resources: { id: string; file: string }[],
  entries: { main: string; background: string },
  xmlLoader: string,
): Record<string, string> {
  const runtime = fileURLToPath(new URL('../inline.js', import.meta.url));
  const registerLoader = fileURLToPath(
    new URL('./register-loader.js', import.meta.url),
  );
  const backgroundLoader = fileURLToPath(
    new URL('./background-loader.js', import.meta.url),
  );
  const imports = {
    main: [`import { registerInlineIsland } from ${JSON.stringify(runtime)};`],
    background: [
      `import { registerInlineIsland } from ${JSON.stringify(runtime)};`,
    ],
  };
  for (const { id, file } of resources) {
    for (const thread of ['main', 'background'] as const) {
      // matchResource selects the plain script rule; !! excludes the host's
      // React transforms from the producer's ordinary Element PAPI script.
      const helperLoader = thread === 'main'
        ? registerLoader
        : backgroundLoader;
      const request =
        `${file}.__island_${thread}!=!!!${helperLoader}!${xmlLoader}?${
          JSON.stringify({
            section: thread,
            includeStyle: thread === 'background',
          })
        }!${file}`;
      imports[thread].push(
        `registerInlineIsland(${JSON.stringify(id)}, () => require(${
          JSON.stringify(request)
        }));`,
      );
    }
  }
  return {
    [entries.main]: imports.main.join('\n'),
    [entries.background]: imports.background.join('\n'),
  };
}
