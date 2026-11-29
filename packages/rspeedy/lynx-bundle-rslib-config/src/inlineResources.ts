// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { createRslib } from '@rslib/core'
import type { RsbuildPlugin, Rspack } from '@rslib/core'

import type { LynxConfig } from '@lynx-js/rsbuild-plugin'
import type { LynxTemplatePlugin } from '@lynx-js/template-webpack-plugin'

import { defineExternalBundleRslibConfig } from './externalBundleRslibConfig.js'
import type { ExternalBundleLibConfig } from './externalBundleRslibConfig.js'

const PLUGIN_NAME = 'lynx:inline-resources'

/**
 * Compile resource entries with their producer plugins and inline their named
 * sections in the specified native Lynx host entries.
 *
 * @param resources - Map from host entry name to logical resource names and source paths.
 * @param plugins - The producer's Rsbuild plugins, as used in its Rslib config.
 * @example
 * ```ts
 * pluginInlineResources({ host: { math: './math.lynxml' } }, [pluginLynx()])
 * ```
 * @public
 */
export function pluginInlineResources(
  resources: Record<string, Record<string, string>>,
  plugins: NonNullable<ExternalBundleLibConfig['plugins']>,
): RsbuildPlugin {
  return {
    name: PLUGIN_NAME,
    enforce: 'post',
    setup(api) {
      api.modifyBundlerChain((chain, { environment, isDev }) => {
        const platform = environment.name
        if (platform !== 'lynx' && !platform.startsWith('lynx-')) return
        // biome-ignore lint/correctness/useHookAtTopLevel: useExposed reads the Rsbuild plugin registry.
        const config = api.useExposed<LynxConfig>(
          Symbol.for('@lynx-js/rsbuild-plugin:config'),
        )
        // biome-ignore lint/correctness/useHookAtTopLevel: useExposed reads the Rsbuild plugin registry.
        const exposed = api.useExposed<
          { LynxTemplatePlugin: typeof LynxTemplatePlugin }
        >(
          Symbol.for('LynxTemplatePlugin'),
        )
        if (!config || !exposed) {
          throw new Error('Inline resources require a Lynx host plugin.')
        }
        for (const [host, entries] of Object.entries(resources)) {
          if (!Object.hasOwn(environment.config.source.entry ?? {}, host)) {
            throw new Error(
              `Unknown inline resource host entry "${host}" in ${platform}.`,
            )
          }
          const names = new Set<string>()
          for (const name of Object.keys(entries)) {
            for (
              const section of [name, name + '__main-thread', name + ':CSS']
            ) {
              if (
                names.has(section) || section === '__sectionMap'
                || section === '__proto__'
              ) {
                throw new Error(
                  `Conflicting inline section "${section}" in host "${host}".`,
                )
              }
              names.add(section)
            }
          }
          if (names.size === 0) continue
          const filename = config.resolveBundleFilename({
            entryName: host,
            platform,
          })
          chain.plugin(`${PLUGIN_NAME}:${host}`).use(
            inlineSections(
              host,
              filename,
              exposed.LynxTemplatePlugin,
              compilation =>
                compileSections(
                  compilation,
                  exposed.LynxTemplatePlugin,
                  entries,
                  plugins,
                  isDev,
                ),
            ),
          )
        }
      })
    },
  }
}

type Sections = Record<string, {
  encoding?: 'CSS' | 'JsBytecode'
  type?: 'lazy'
  content: string | Record<string, unknown>
}>

function inlineSections(
  host: string,
  filename: string,
  template: typeof LynxTemplatePlugin,
  compile: (compilation: Rspack.Compilation) => Promise<Sections>,
): Rspack.RspackPluginInstance {
  return {
    apply(compiler) {
      compiler.hooks.make.tapPromise(PLUGIN_NAME, async compilation => {
        const sections = await compile(compilation)
        const hooks = template.getLynxTemplatePluginHooks(compilation)
        hooks.beforeEncode.tap({
          name: PLUGIN_NAME,
          stage: Number.POSITIVE_INFINITY,
        }, args => {
          if (args.filenameTemplate !== filename) return args
          for (const [name, section] of Object.entries(sections)) {
            if (Object.hasOwn(args.encodeData.customSections, name)) {
              throw new Error(`Duplicate section "${name}" in host "${host}".`)
            }
            args.encodeData.customSections[name] = section
            if (section.encoding === 'CSS') {
              // Adopted sheets attach to the host's root CSS fragment, even when it has no rules.
              args.encodeData.css.cssMap[0] ??= []
              args.encodeData.css.cssSource[0] ??= '/cssId/0.css'
              args.encodeData.compilerOptions['enableCSSInvalidation'] = true
            }
          }
          return args
        })
      })
    },
  }
}

async function compileSections(
  host: Rspack.Compilation,
  template: typeof LynxTemplatePlugin,
  entries: Record<string, string>,
  plugins: NonNullable<ExternalBundleLibConfig['plugins']>,
  isDev: boolean,
): Promise<Sections> {
  let sections: Sections | undefined
  const collect: Rspack.RspackPluginInstance = {
    apply(compiler) {
      // The producer's encoder returns a section manifest in memory. Only the host writes a bundle.
      compiler.hooks.shouldEmit.tap(PLUGIN_NAME, () => false)
      compiler.hooks.thisCompilation.tap(PLUGIN_NAME, compilation => {
        template.getLynxTemplatePluginHooks(compilation).encode.tap(
          { name: PLUGIN_NAME, stage: Number.NEGATIVE_INFINITY },
          ({ encodeOptions }) => ({
            buffer: Buffer.from(JSON.stringify(encodeOptions.customSections)),
            debugInfo: '',
          }),
        )
      })
      compiler.hooks.done.tap(PLUGIN_NAME, ({ compilation }) => {
        for (
          const key of [
            'fileDependencies',
            'contextDependencies',
            'missingDependencies',
          ] as const
        ) {
          host[key].addAll(compilation[key])
        }
        host.warnings.push(...compilation.warnings)
        if (compilation.errors.length > 0) {
          host.errors.push(...compilation.errors)
          return
        }
        for (const asset of compilation.getAssets()) {
          if (asset.info.sourceFilename) {
            host.emitAsset(asset.name, asset.source, asset.info)
          }
        }
        const manifest = compilation.getAsset('resources.lynx.bundle')
        if (manifest) {
          sections = JSON.parse(manifest.source.source().toString()) as Sections
        }
      })
    },
  }
  const config = defineExternalBundleRslibConfig({
    id: 'resources',
    source: { entry: entries },
    plugins,
    output: { cleanDistPath: false },
    performance: { buildCache: false },
    tools: {
      rspack: {
        plugins: [collect],
        // loadScript evaluates an independent section with its own module runtime.
        output: { asyncChunks: false },
        optimization: { splitChunks: false, runtimeChunk: false },
      },
    },
  }, { enableJsBytecode: !isDev })
  const producer = await createRslib({
    cwd: host.compiler.context,
    config: { ...config, logLevel: 'silent' },
    loadEnv: false,
  })
  try {
    const result = await producer.build()
    await result.close()
  } catch (error) {
    if (host.errors.length === 0) host.errors.push(error as Error)
    return {}
  }
  if (!sections) throw new Error('Missing compiled inline resource sections.')
  return sections
}
