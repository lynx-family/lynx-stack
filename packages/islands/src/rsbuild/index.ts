// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/** Build inline and external LynXML Island entries. @packageDocumentation */

import { fileURLToPath } from 'node:url';

import type { RsbuildPlugin } from '@rsbuild/core';

import { configureInlineIslands } from './inline.js';
import { transformIslandPage } from './page.js';
import {
  islandRuntimes,
  transformIslandResources,
  transformIslandScript,
} from './runtime-scripts.js';

/** Options for building Island resources. @public */
export interface PluginIslandsOptions {
  /**
   * LynXML resources to compile into every entry of the current bundle, keyed by ID.
   * Paths resolve relative to the build root. XML is read as a build resource;
   * generated main scripts, background scripts and CSS join the current output,
   * including external bundles built with Rslib. Resource lookup stays local to
   * that bundle's Island runtime on each thread.
   * @example
   * ```ts
   * pluginIslands({ inline: { label: './xml/label.lynxml' } })
   * ```
   */
  inline?: Record<string, string>;
}

/**
 * Compile inline LynXML resources and register external Rslib entries.
 * Both forms provide `registerIsland(factory)` and define `__ISLAND__` as `true`
 * in the producer's scripts. Reference a resource bundled with the calling
 * Island runtime by name with an omitted URL or `url: 'default'`;
 * application code does not import the XML file.
 *
 * @example
 * ```ts
 * import { pluginIslands } from '@lynx-js/islands/rsbuild'
 * import { defineExternalBundleRslibConfig } from '@lynx-js/lynx-bundle-rslib-config'
 * import { pluginLynx } from '@lynx-js/rsbuild-plugin'
 *
 * export default defineExternalBundleRslibConfig({
 *   source: { entry: { label: './label.lynxml' } },
 *   plugins: [pluginLynx(), pluginIslands()],
 * })
 * ```
 * @public
 */
export function pluginIslands(
  options: PluginIslandsOptions = {},
): RsbuildPlugin {
  return {
    name: 'lynx:islands',
    setup(api) {
      const factories = Object.values(islandRuntimes);
      api.modifyEnvironmentConfig((config, { mergeEnvironmentConfig }) =>
        mergeEnvironmentConfig(config, {
          source: { define: { __ISLAND__: 'true' }, exclude: factories },
        })
      );
      const loader = fileURLToPath(
        new URL('./register-loader.js', import.meta.url),
      );
      api.modifyRspackConfig(config => {
        // The prebuilt factories write to top-level `this` (module.exports).
        config.module ??= {};
        config.module.rules ??= [];
        config.module.rules.push({
          include: factories,
          type: 'javascript/dynamic',
        });
        config.loader ??= {};
        config.loader['lynxmlPage'] = {
          loader,
          transformResources: transformIslandResources,
          transformScript: transformIslandScript,
          transform: transformIslandPage,
        };
      });
      if (api.context.callerName === 'rslib') {
        // Decorate the original entries before inline registration is prepended.
        api.modifyRspackConfig({
          order: 'post',
          handler(config) {
            const layers = api.useExposed<
              { MAIN_THREAD: string; BACKGROUND: string }
            >(
              Symbol.for('LAYERS'),
            );
            const main = layers?.MAIN_THREAD ?? 'lynx:main-thread';
            const background = layers?.BACKGROUND ?? 'lynx:background';
            if (!config.entry || typeof config.entry !== 'object') return;
            for (const entry of Object.values(config.entry)) {
              if (
                typeof entry !== 'object' || !('import' in entry)
                || !entry.import
                || (entry.layer !== main && entry.layer !== background)
              ) continue;
              const registration = entry.layer === main
                ? loader
                : loader + '?background';
              const imports = typeof entry.import === 'string'
                ? [entry.import]
                : entry.import;
              entry.import = imports.map(request =>
                /\.lynxml(?:[?#].*)?$/.test(request)
                  ? `${registration}!${request}`
                  : request
              );
            }
          },
        });
      }
      configureInlineIslands(api, options.inline, loader);
    },
  };
}
