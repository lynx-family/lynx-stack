// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { RsbuildPluginAPI, Rspack } from '@rsbuild/core';

import type { LynxTemplatePlugin } from '@lynx-js/template-webpack-plugin';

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
      const template = api.useExposed<
        { LynxTemplatePlugin: typeof LynxTemplatePlugin }
      >(
        Symbol.for('LynxTemplatePlugin'),
      );
      if (!layers || !xmlLoader || !template) {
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
          compiler.hooks.thisCompilation.tap(
            'InlineIslandEngineVersion',
            compilation => {
              const hooks = template.LynxTemplatePlugin
                .getLynxTemplatePluginHooks(compilation);
              hooks.beforeEmit.tap('InlineIslandEngineVersion', args => {
                const hostVersion =
                  args.finalEncodeOptions.compilerOptions['targetSdkVersion'];
                if (typeof hostVersion === 'string') {
                  warnOnVersionMismatch(
                    compilation,
                    args.chunkGroups,
                    entries,
                    hostVersion,
                    args.outputName,
                  );
                }
                return args;
              });
            },
          );
        },
      });
    },
  });
}

function warnOnVersionMismatch(
  compilation: Rspack.Compilation,
  chunkGroups: Rspack.ChunkGroup[],
  entries: { main: string; background: string },
  hostVersion: string,
  outputName: string,
): void {
  const { moduleGraph } = compilation;
  const { NormalModule, WebpackError } = compilation.compiler.webpack;
  const warned = new Set<string>();
  for (const { name } of chunkGroups) {
    if (name == null) continue;
    for (const dep of compilation.entries.get(name)?.dependencies ?? []) {
      if (dep.request !== entries.main && dep.request !== entries.background) {
        continue;
      }
      const registration = moduleGraph.getResolvedModule(dep);
      if (!registration) continue;
      for (
        const { resolvedModule } of moduleGraph.getOutgoingConnections(
          registration,
        )
      ) {
        if (!(resolvedModule instanceof NormalModule)) continue;
        const declared: unknown =
          resolvedModule.buildInfo['lynx:engineVersion'];
        if (
          typeof declared !== 'string' || declared === hostVersion
          || warned.has(resolvedModule.resource)
        ) continue;
        warned.add(resolvedModule.resource);
        compilation.warnings.push(
          new WebpackError(
            `[pluginIslands] Ignoring engine-version "${declared}" from inline LynXML ${resolvedModule.resource}; ${outputName} uses the host engineVersion "${hostVersion}".`,
          ),
        );
      }
    }
  }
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
      const registration = thread === 'main' ? `${registerLoader}!` : '';
      const request =
        `${file}.__island_${thread}!=!!!${registration}${xmlLoader}?${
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
