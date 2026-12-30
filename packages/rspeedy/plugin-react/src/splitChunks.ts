// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { RsbuildConfig, RsbuildPluginAPI, Rspack } from '@rsbuild/core'

import { LAYERS } from '@lynx-js/react-webpack-plugin'

import type { PluginReactLynxOptions } from './pluginReactLynx.js'
import { meetsMinEngineVersion } from './resolveLazyBundleFetcher.js'

type CacheGroups = Rspack.Configuration extends {
  optimization?: {
    splitChunks?:
      | {
        cacheGroups?: infer P
      }
      | false
      | undefined
  } | undefined
} ? P
  : never

type SplitChunks = Rspack.Configuration extends {
  optimization?: {
    splitChunks?: infer P
  } | undefined
} ? P
  : never

const isPlainObject = (obj: unknown): obj is Record<string, unknown> =>
  obj !== null
  && typeof obj === 'object'
  && Object.prototype.toString.call(obj) === '[object Object]'

// A value set on the environment wins over the same value set at the root,
// which is how Rsbuild merges the two.
export function getUserSplitChunks(
  config: RsbuildConfig,
  environment: string,
): {
  splitChunks: RsbuildConfig['splitChunks']
  chunkSplitStrategy: string | undefined
} {
  const scoped = config.environments?.[environment]
  return {
    splitChunks: scoped?.splitChunks ?? config.splitChunks,
    chunkSplitStrategy: scoped?.performance?.chunkSplit?.strategy
      ?? config.performance?.chunkSplit?.strategy,
  }
}

function separateThreadNames(config: Rspack.Configuration): void {
  const splitChunks = config.optimization?.splitChunks
  if (!splitChunks) return

  // Unnamed groups are already separated by their disjoint sets of chunks.
  // An explicit name merges modules across layers, even though the two
  // runtimes need different wrappers. Mirror the entry naming convention
  // so e.g. name: 'main' still merges modules into the respective entries.
  for (
    const group of [
      splitChunks,
      ...Object.values(splitChunks.cacheGroups ?? {}),
    ]
  ) {
    if (!group) continue
    const { name } = group
    if (name === false || name === undefined) continue
    group.name = (module, chunks, key) => {
      const resolved = typeof name === 'function'
        ? name(module, chunks, key)
        : name
      return resolved !== undefined && module?.layer === LAYERS.MAIN_THREAD
        ? `${resolved}__main-thread`
        : resolved
    }
  }
}

export function applySplitChunksRule(
  api: RsbuildPluginAPI,
  options: PluginReactLynxOptions,
): void {
  // Common chunks only need fetchBundle and loadScript. The React lazy bundle
  // loader has its own version gate and can still use QueryComponent here.
  const supportsBothThreads = (name: string) =>
    (name === 'lynx' || name.startsWith('lynx-'))
    && api.context.callerName !== 'rslib'
    && api.context.callerName !== 'rstest'
    && !options.experimental_isLazyBundle
    && meetsMinEngineVersion(options.targetSdkVersion, '3.6')

  // Defaults to `all-in-one`.
  api.modifyEnvironmentConfig((config, { name, mergeEnvironmentConfig }) => {
    const { splitChunks, chunkSplitStrategy } = getUserSplitChunks(
      api.getRsbuildConfig('original'),
      name,
    )
    if (
      splitChunks === undefined
      && (chunkSplitStrategy === 'all-in-one' || !chunkSplitStrategy)
    ) {
      config = mergeEnvironmentConfig(config, {
        splitChunks: false,
      })
    }
    if (supportsBothThreads(name)) {
      // tools.rspack runs after modifyRspackConfig. Include any groups the
      // application adds there as well as Rsbuild presets.
      return mergeEnvironmentConfig(config, {
        tools: { rspack: separateThreadNames },
      })
    }
    return config
  })

  api.modifyBundlerChain((chain, { environment }) => {
    const { config } = environment
    const { splitChunks, chunkSplitStrategy } = getUserSplitChunks(
      api.getRsbuildConfig('original'),
      environment.name,
    )
    const isSplitByExperience = splitChunks === undefined
      ? chunkSplitStrategy === 'split-by-experience'
      : (isPlainObject(config.splitChunks)
        && config.splitChunks.preset === 'default')

    if (!isSplitByExperience) {
      return
    }

    const currentConfig = chain.optimization.splitChunks.values() as Exclude<
      SplitChunks,
      false
    >
    if (!isPlainObject(currentConfig)) {
      return
    }

    const extraGroups: CacheGroups = {}

    extraGroups['preact'] = {
      name: 'lib-preact',
      test:
        /node_modules[\\/](.*?[\\/])?(?:(?:internal-)?preact|(?:internal-)?preact[\\/]compat|(?:internal-)?preact[\\/]hooks|(?:internal-)?preact[\\/]jsx-runtime)[\\/]/,
      priority: 0,
    }

    chain.optimization.splitChunks({
      ...currentConfig,
      cacheGroups: {
        ...currentConfig.cacheGroups,
        ...extraGroups,
      },
    })
  })

  api.modifyRspackConfig((rspackConfig, { environment }) => {
    if (supportsBothThreads(environment.name)) return rspackConfig
    if (!rspackConfig.optimization) {
      return rspackConfig
    }

    if (!rspackConfig.optimization.splitChunks) {
      return rspackConfig
    }

    rspackConfig.optimization.splitChunks.chunks = function chunks(chunk) {
      // We don't want main thread to be split. Entry `main` with
      // `import('./PageA')` gives:
      //
      // | chunk                  | `chunk.name`        | `chunk.runtime`       |
      // | ---------------------- | ------------------- | --------------------- |
      // | entry background       | `main`              | `[main]`              |
      // | entry main-thread      | `main__main-thread` | `[main__main-thread]` |
      // | PageA background       | `undefined`         | `[main]`              |
      // | PageA main-thread      | `undefined`         | `[main__main-thread]` |
      return !Array.from(chunk.runtime).every(runtime =>
        runtime.endsWith('__main-thread')
      )
    }
    return rspackConfig
  })
}
