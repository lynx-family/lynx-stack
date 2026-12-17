// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type {
  EnvironmentConfig,
  RsbuildConfig,
  RsbuildPlugin,
  Rspack,
  RspackChain,
} from '@rsbuild/core'
import invariant from 'tiny-invariant'
import type { UndefinedOnPartialDeep } from 'type-fest'

import { getJavaScriptDevtool } from '../utils/devtool.js'
import { isLynx } from '../utils/is-lynx.js'
import { EvalSourceMapDevToolPlugin } from '../webpack/EvalSourceMapDevToolPlugin.js'
import { SourceMapDevToolPlugin } from '../webpack/SourceMapDevToolPlugin.js'

export function pluginSourcemap(): RsbuildPlugin {
  return {
    name: 'lynx:rsbuild:sourcemap',
    pre: ['lynx:rsbuild:dev'],
    setup(api) {
      api.modifyRsbuildConfig({
        handler: (config, { mergeRsbuildConfig }) => {
          if (hasCSSSourceMapConfigured(api.getRsbuildConfig('original'))) {
            return config
          }
          return mergeRsbuildConfig(config, {
            output: { sourceMap: { css: true } },
          })
        },
        order: 'pre',
      })

      api.modifyRsbuildConfig({
        handler: (config, { mergeRsbuildConfig }) => {
          const original = api.getRsbuildConfig('original')
          const environments: Record<string, EnvironmentConfig> = {}

          for (const name of Object.keys(config.environments ?? {})) {
            if (!isLynx(name) && !hasCSSSourceMapConfigured(original, name)) {
              environments[name] = { output: { sourceMap: { css: false } } }
            }
          }

          return mergeRsbuildConfig(config, { environments })
        },
        order: 'post',
      })

      api.modifyBundlerChain((chain, { isDev, environment }) => {
        const { dev, output } = environment.config
        const { server } = api.getRsbuildConfig('current')

        const publicPath = isDev ? dev?.assetPrefix : output?.assetPrefix

        if (publicPath === false) {
          // `dev.assetPrefix === false`
          // We do not modify the devtool option and keep the default
          // sibling `.map` files reachable from their `sourceMappingURL`
          // trailer.
          return
        }

        // If `dev.assetPrefix === true`, it should have been replaced by the `lynx:rsbuild:dev` plugin.
        invariant(
          typeof publicPath === 'string' || publicPath === undefined,
          `dev.assetPrefix should be normalized to string, got ${dev?.assetPrefix}`,
        )

        applySourceMapPlugin(
          chain,
          getDevtoolFromSourceMap(),
          publicPath?.replaceAll(
            '<port>',
            String(api.context.devServer?.port ?? server?.port),
          ),
        )

        if (isLynx(environment)) {
          applyDropSourceMapAssets(chain)
        }

        function getDevtoolFromSourceMap(): Rspack.DevTool {
          const DEFAULT_DEV_DEVTOOL = 'cheap-module-source-map'

          switch (typeof output?.sourceMap) {
            case 'boolean': {
              if (output.sourceMap) {
                return isDev ? DEFAULT_DEV_DEVTOOL : 'source-map'
              } else {
                return false
              }
            }
            case 'undefined':
            case 'object': {
              return output?.sourceMap?.js
                ?? (isDev
                  ? DEFAULT_DEV_DEVTOOL
                  : (isLynx(environment) ? 'source-map' : false))
            }
          }
        }
      })
    },
  }
}

function hasCSSSourceMapConfigured(
  config: RsbuildConfig,
  environment?: string,
): boolean {
  return [
    environment === undefined
      ? undefined
      : config.environments?.[environment]?.output?.sourceMap,
    config.output?.sourceMap,
  ].some(sourceMap =>
    typeof sourceMap === 'boolean' || sourceMap?.css !== undefined
  )
}

function applyDropSourceMapAssets(chain: RspackChain): void {
  chain
    .plugin('lynx:sourcemap-drop')
    .use(
      class DropSourceMapAssetsPlugin {
        apply(compiler: Rspack.Compiler): void {
          const { Compilation } = compiler.webpack
          compiler.hooks.compilation.tap(
            'LynxDropSourceMapAssetsPlugin',
            (compilation) => {
              compilation.hooks.processAssets.tap(
                {
                  name: 'LynxDropSourceMapAssetsPlugin',
                  stage: Compilation.PROCESS_ASSETS_STAGE_REPORT + 1,
                },
                () => {
                  for (const name of Object.keys(compilation.assets)) {
                    if (name.endsWith('.map')) {
                      compilation.deleteAsset(name)
                    }
                  }
                },
              )
            },
          )
        }
      },
      [],
    )
}

function applySourceMapPlugin(
  chain: RspackChain,
  configuredDevtool: Rspack.DevTool,
  publicPath: string | undefined,
): void {
  const devtool = getJavaScriptDevtool(configuredDevtool)
  if (!devtool) {
    return
  }

  const CHAIN_ID_DEV_SOURCEMAP = 'lynx:sourcemap'

  const output = chain.get('output') as Rspack.Output | undefined

  if (devtool.includes('source-map')) {
    const hidden = devtool.includes('hidden')
    const inline = devtool.includes('inline')
    const evalWrapped = devtool.includes('eval')
    const cheap = devtool.includes('cheap')
    const moduleMaps = devtool.includes('module')
    const noSources = devtool.includes('nosources')
    const debugIds = devtool.includes('debugids')

    const perAsset = Array.isArray(configuredDevtool)
    const options = {
      ...(perAsset && !evalWrapped ? { test: /^[^?]*\.[cm]?js(?:$|\?)/i } : {}),
      filename: inline
        ? null
        : (output?.sourceMapFilename ?? '[file].map[query]'),
      moduleFilenameTemplate: output?.devtoolModuleFilenameTemplate
        ?? 'file://[absolute-resource-path]',
      fallbackModuleFilenameTemplate: output
        ?.devtoolFallbackModuleFilenameTemplate
        ?? 'file://[absolute-resource-path]?[hash]',
      append: hidden ? false : undefined,
      module: moduleMaps ? true : !cheap,
      columns: !cheap,
      noSources,
      namespace: output?.devtoolNamespace,
      publicPath,
      debugIds,
    } satisfies UndefinedOnPartialDeep<Rspack.SourceMapDevToolPluginOptions>

    // Rspack still owns CSS maps when Lynx replaces the JavaScript plugin.
    // A final JavaScript entry overrides earlier `javascript` and `all` entries.
    const remainingDevtool = perAsset
      ? configuredDevtool.concat({
        type: 'javascript',
        use: false,
      }) as typeof configuredDevtool
      : false
    chain
      .devtool(remainingDevtool)
      .plugin(CHAIN_ID_DEV_SOURCEMAP)
      .when(
        evalWrapped,
        plugin =>
          plugin.use(EvalSourceMapDevToolPlugin, [
            options as Rspack.SourceMapDevToolPluginOptions,
          ]),
        plugin =>
          plugin.use(SourceMapDevToolPlugin, [
            options as Rspack.SourceMapDevToolPluginOptions,
          ]),
      )
  }
}
