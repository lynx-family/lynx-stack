// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { RsbuildPlugin, RsbuildPlugins, Rspack } from '@rsbuild/core';

import type { LynxTemplatePlugin } from '@lynx-js/template-webpack-plugin';

/**
 * Enable LynXML entry version inference for an external bundle config factory.
 *
 * @remarks
 * An explicit `engineVersion` takes precedence over the version declared by
 * LynXML entries. With no explicit target, the bundle uses their shared
 * version when available and otherwise defaults to `'3.5'`.
 *
 * @example
 * ```js
 * import { withLynxmlEngineVersion } from '@lynx-js/islands/rsbuild'
 * import { defineExternalBundleRslibConfig } from '@lynx-js/lynx-bundle-rslib-config'
 * import { pluginLynx } from '@lynx-js/rsbuild-plugin'
 *
 * const defineBundle = withLynxmlEngineVersion(defineExternalBundleRslibConfig)
 * export default defineBundle({
 *   id: 'card',
 *   source: { entry: { card: './card.lynxml' } },
 *   plugins: [pluginLynx()],
 * })
 * ```
 *
 * @public
 */
export function withLynxmlEngineVersion<
  Lib extends { id?: string },
  Encode extends { engineVersion?: string; target?: 'lynx' | 'web' },
  Config extends { plugins?: RsbuildPlugins },
>(
  defineConfig: (lib: Lib, options?: Encode) => Config,
): (lib: Lib, options?: Encode) => Config {
  return (lib, options) => {
    const config = defineConfig(lib, options);
    if (options?.engineVersion === undefined) {
      const filename = `${lib.id ?? 'index'}.${
        options?.target ?? 'lynx'
      }.bundle`;
      config.plugins ??= [];
      config.plugins.push(inferLynxmlEngineVersion(filename));
    }
    return config;
  };
}

function inferLynxmlEngineVersion(
  filename: string,
): RsbuildPlugin {
  const name = 'lynx:external-bundle:lynxml-engine-version';
  return {
    name,
    setup(api) {
      api.processAssets({ stage: 'additional' }, ({ compilation }) => {
        const getDocument = api.useExposed<
          (
            compilation: Rspack.Compilation,
            file: string,
          ) => Promise<{ engineVersion: string }>
        >(Symbol.for('@lynx-js/rsbuild-plugin:get-lynxml-document'));
        const template = api.useExposed<
          { LynxTemplatePlugin: typeof LynxTemplatePlugin }
        >(
          Symbol.for('LynxTemplatePlugin'),
        );
        if (!getDocument || !template) return;
        const hooks = template.LynxTemplatePlugin.getLynxTemplatePluginHooks(
          compilation,
        );
        hooks.beforeEncode.tapPromise(
          { name, stage: -1 },
          async args => {
            if (args.filenameTemplate !== filename) return args;
            const versions = new Set<string>();
            for (
              const file of getLynxmlEntryFiles(compilation, args.chunkGroups)
            ) {
              const { engineVersion } = await getDocument(compilation, file);
              versions.add(engineVersion);
            }
            const [version] = versions;
            const options = args.encodeData.compilerOptions;
            if (versions.size > 1) {
              compilation.warnings.push(
                new compilation.compiler.webpack.WebpackError(
                  `${filename}: LynXML entries declare different engine versions (${
                    [...versions].sort().join(', ')
                  }). Using "${options.targetSdkVersion}". Set engineVersion to choose a target for this bundle.`,
                ),
              );
            } else if (version !== undefined) {
              options.targetSdkVersion = version;
            }
            return args;
          },
        );
      });
    },
  };
}

// Inline resources inherit the host version. Only direct entry modules
// contribute to this template's target.
function getLynxmlEntryFiles(
  compilation: Rspack.Compilation,
  groups: Rspack.ChunkGroup[],
): Set<string> {
  const files = new Set<string>();
  for (const group of groups) {
    if (!group.isInitial() || group.name == null) continue;
    const entry = compilation.entries.get(group.name);
    for (const dep of entry?.dependencies ?? []) {
      const module = compilation.moduleGraph.getResolvedModule(dep);
      if (module instanceof compilation.compiler.webpack.NormalModule) {
        const file = module.resourceResolveData?.path;
        if (file?.endsWith('.lynxml')) files.add(file);
      }
    }
  }
  return files;
}
