// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/** Build LynXML Island entries with Rslib. @packageDocumentation */

import { fileURLToPath } from 'node:url';

import type { RsbuildPlugin } from '@rsbuild/core';

/**
 * Provide `registerIsland(factory)` in main-thread LynXML external bundle entries.
 * The build defines `__ISLAND__` as `true` in both main-thread and background scripts.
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
export function pluginIslands(): RsbuildPlugin {
  return {
    name: 'lynx:islands',
    setup(api) {
      if (api.context.callerName !== 'rslib') return;
      api.modifyEnvironmentConfig((config, { mergeEnvironmentConfig }) =>
        mergeEnvironmentConfig(config, {
          source: { define: { __ISLAND__: 'true' } },
        })
      );
      const loader = fileURLToPath(
        new URL('./register-loader.js', import.meta.url),
      );
      // Rslib has already split the logical entries by thread. An inline loader
      // decorates these modules without introducing a binding in their dependencies.
      api.modifyRspackConfig({
        order: 'post',
        handler(config) {
          const main =
            api.useExposed<{ MAIN_THREAD: string }>(Symbol.for('LAYERS'))
              ?.MAIN_THREAD
              ?? 'lynx:main-thread';
          if (!config.entry || typeof config.entry !== 'object') return;
          for (const entry of Object.values(config.entry)) {
            if (
              typeof entry !== 'object' || !('import' in entry) || !entry.import
              || entry.layer !== main
            ) continue;
            const imports = typeof entry.import === 'string'
              ? [entry.import]
              : entry.import;
            entry.import = imports.map(request =>
              /\.lynxml(?:[?#].*)?$/.test(request)
                ? `${loader}!${request}`
                : request
            );
          }
        },
      });
    },
  };
}
