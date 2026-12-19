// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import path from 'node:path'
import { fileURLToPath } from 'node:url'

import type { CSSLoaderOptions, RsbuildPluginAPI, Rspack } from '@rsbuild/core'

import type {
  CssExtractRspackPluginOptions,
} from '@lynx-js/css-extract-webpack-plugin'
import { LAYERS } from '@lynx-js/react-webpack-plugin'

import type { CachedPreprocessorLoaderOptions } from './loaders/cached-preprocessor-loader.js'
import type { PluginReactLynxOptions } from './pluginReactLynx.js'

const CSS_PREPROCESSOR_LOADER_REGEX =
  /(?:^|[\\/])(?:sass|less|stylus)-loader(?:[\\/]|$)/

export function applyCSS(
  api: RsbuildPluginAPI,
  options: Required<PluginReactLynxOptions>,
): void {
  const {
    enableRemoveCSSScope,
    enableCSSSelector,
    enableCSSInvalidation,
    targetSdkVersion,
  } = options

  api.modifyRsbuildConfig((config, { mergeRsbuildConfig }) => {
    return mergeRsbuildConfig(config, {
      // This has following effects:
      // - disables `style-loader`
      // - enables CssExtractRspackPlugin
      // - disables `experiment.css`(which is all we need)
      // See: https://rsbuild.rs/config/output/inject-styles
      output: { injectStyles: false },
    })
  })

  const __dirname = path.dirname(fileURLToPath(import.meta.url))

  api.modifyBundlerChain(async (chain, { CHAIN_ID }) => {
    const { CssExtractRspackPlugin } = await import(
      '@lynx-js/css-extract-webpack-plugin'
    )
    // A sheet import exports its binary section key on both threads.
    // Keep it out of the normal document-wide CSS extraction path.
    const sheetQuery = /^\?sheet$/
    chain.module.rule('lynx-page-sheet')
      .test(/\.css$/i)
      .resourceQuery(sheetQuery)
      .type('asset/resource')
      .set('generator', {
        filename: '[contenthash].lynx-sheet',
        publicPath: '',
      })

    const cssRules = [
      CHAIN_ID.RULE.CSS,
      CHAIN_ID.RULE.SASS,
      CHAIN_ID.RULE.LESS,
      CHAIN_ID.RULE.STYLUS,
    ] as const

    cssRules
      // Rsbuild 0.7.0 removed sass and less from builtin plugins
      .filter(rule => chain.module.rules.has(rule))
      .forEach(ruleName => {
        const rule = chain.module.rule(ruleName)
        const mainRuleName = ruleName === CHAIN_ID.RULE.CSS
          ? CHAIN_ID.ONE_OF.CSS_MAIN
          : ruleName
        const mainRule = rule.oneOf(mainRuleName)
        const parentRuleEntries = rule.entries() as Rspack.RuleSetRule

        removeLightningCSS(mainRule)

        // Replace the CssExtractRspackPlugin.loader with ours.
        // This is for scoped CSS.
        mainRule
          .issuerLayer(LAYERS.BACKGROUND)
          .use(CHAIN_ID.USE.MINI_CSS_EXTRACT)
          .loader(CssExtractRspackPlugin.loader)
          .end()

        // The Rsbuild default loaders
        //   - CssExtractRspackPlugin.loader
        //   - css-loader
        //   - resolve-url-loader(for sass/less)
        //   - sass-loader/less-loader(for sass/less)
        const uses = mainRule.uses.entries() ?? {}
        const ruleEntries = mainRule.entries() as Record<string, unknown>

        const cssLoader = uses[CHAIN_ID.USE.CSS]
        if (!cssLoader) {
          return
        }
        const cssLoaderRule = cssLoader.entries() as Rspack.RuleSetRule

        // We add an additional rule for background layer.
        // With only the following loaders:
        //   - ignore-css-loader
        //   - css-loader
        //   - resolve-url-loader(for sass/less)
        //   - sass-loader/less-loader(for sass/less)
        // dprint-ignore
        const mainThreadLayerRule = chain
            .module
              .rule(`${ruleName}:${LAYERS.MAIN_THREAD}`)
              .test(parentRuleEntries.test!)
              .merge(ruleEntries)
              .issuerLayer(LAYERS.MAIN_THREAD)

        if (ruleName === CHAIN_ID.RULE.CSS) {
          for (const cssRule of [rule, mainThreadLayerRule]) {
            const query = cssRule.get('resourceQuery')
            cssRule.resourceQuery({
              not: [sheetQuery],
              ...(query ? { and: [query] } : {}),
            })
          }
        }
        if (parentRuleEntries.dependency !== undefined) {
          mainThreadLayerRule.merge({
            dependency: parentRuleEntries.dependency,
          })
        }
        // dprint-ignore
        mainThreadLayerRule
            .use(CHAIN_ID.USE.IGNORE_CSS)
              .loader(path.resolve(__dirname, './loaders/ignore-css-loader'))
              .end()
            .uses
              .merge(uses)
              .delete(CHAIN_ID.USE.MINI_CSS_EXTRACT)
              .delete(CHAIN_ID.USE.LIGHTNINGCSS)
              .delete(CHAIN_ID.USE.CSS)
              .end()
            // We replace the css-loader rules with the normalized one
            // to force setting `exportOnlyLocals: true`.
            .use(CHAIN_ID.USE.CSS)
              .after(CHAIN_ID.USE.IGNORE_CSS)
              .merge(cssLoaderRule)
              .options(
                normalizeCssLoaderOptions(
                  cssLoaderRule.options as CSSLoaderOptions,
                  true,
                ),
              )
              .end()
      })

    cssRules
      // Rsbuild 0.7.0 removed sass and less from builtin plugins
      .filter(rule => rule && chain.module.rules.has(rule))
      .forEach(ruleName => {
        const inlineRuleName = ruleName === CHAIN_ID.RULE.CSS
          ? CHAIN_ID.ONE_OF.CSS_INLINE
          : `${ruleName}-inline`
        const inlineRule = chain.module
          .rule(ruleName)
          .oneOf(inlineRuleName)
        removeLightningCSS(inlineRule)
      })

    function removeLightningCSS(rule: {
      uses: {
        has: (id: string) => boolean
        delete: (id: string) => unknown
      }
    }) {
      if (
        // Webpack does not have lightningcss-loader
        rule.uses.has(CHAIN_ID.USE.LIGHTNINGCSS)
      ) {
        rule.uses.delete(CHAIN_ID.USE.LIGHTNINGCSS)
      }
    }

    chain
      .plugin(CHAIN_ID.PLUGIN.MINI_CSS_EXTRACT)
      .tap(([options]) => {
        return [
          {
            ...options,
            enableRemoveCSSScope: enableRemoveCSSScope ?? true,
            enableCSSSelector,
            enableCSSInvalidation,
            targetSdkVersion,
            cssPlugins: [],
          } as CssExtractRspackPluginOptions,
        ]
      })
      .init((_, args: unknown[]) => {
        return new CssExtractRspackPlugin(
          ...args as [
            options: CssExtractRspackPluginOptions,
          ],
        )
      })
      .end()
      .end()

    // We add `sideEffects: false` to all Scoped CSS Modules.
    // Since there is no need to emit scoped CSS when the CSS Modules is not used.
    chain
      .module
      .when(
        // - enableRemoveCSSScope === undefined: we will add `?cssId=<hash>` to all CSS Modules
        //   E.g.: `import styles from './foo.modules.css'`
        enableRemoveCSSScope === undefined,
        module =>
          module
            .rule('lynx.css.scoped')
            .test(/\.css$/)
            .resourceQuery({
              and: [
                /cssId/,
                // TODO: support ?common
                // { not: /common/ },
              ],
            })
            .sideEffects(false),
      )
  })

  const cachedPreprocessorLoaderPath = path.resolve(
    __dirname,
    import.meta.url.endsWith('.ts')
      ? './loaders/cached-preprocessor-loader.ts'
      : './loaders/cached-preprocessor-loader.js',
  )

  api.modifyRspackConfig({
    order: 'post',
    handler(config) {
      if (config.module?.rules) {
        wrapPreprocessorLoaders(
          config.module.rules,
          cachedPreprocessorLoaderPath,
        )
      }
    },
  })
}

function isWrappablePreprocessorLoader(loader: string): boolean {
  return (
    path.isAbsolute(loader)
    && !loader.includes('?')
    && CSS_PREPROCESSOR_LOADER_REGEX.test(loader)
  )
}

function wrapPreprocessorLoaders(
  rules: Rspack.RuleSetRules,
  cachedLoader: string,
): void {
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object') {
      continue
    }

    if (Array.isArray(rule.use)) {
      rule.use = rule.use.map((item) => {
        if (typeof item === 'string') {
          return isWrappablePreprocessorLoader(item)
            ? { loader: cachedLoader, options: { loader: item } }
            : item
        }
        if (
          !item
          || typeof item !== 'object'
          || ('parallel' in item && item.parallel)
          || typeof item.loader !== 'string'
          || !isWrappablePreprocessorLoader(item.loader)
          || typeof item.options === 'string'
        ) {
          return item
        }
        return {
          ...item,
          loader: cachedLoader,
          options: {
            loader: item.loader,
            options: item.options,
          } satisfies CachedPreprocessorLoaderOptions,
        }
      })
    }

    if (Array.isArray(rule.oneOf)) {
      wrapPreprocessorLoaders(rule.oneOf, cachedLoader)
    }
    if (Array.isArray(rule.rules)) {
      wrapPreprocessorLoaders(rule.rules, cachedLoader)
    }
  }
}

// This is copied from https://github.com/web-infra-dev/rsbuild/blob/9f8be2d71ffeb7da969cda36fd9755db2cadaff5/packages/core/src/plugins/css.ts#L42
//
// If the target is not `web` and the modules option of css-loader is enabled,
// we must enable exportOnlyLocals to only exports the modules identifier mappings.
// Otherwise, the compiled CSS code may contain invalid code, such as `new URL`.
// https://github.com/webpack-contrib/css-loader#exportonlylocals
export const normalizeCssLoaderOptions = (
  options: CSSLoaderOptions,
  exportOnlyLocals: boolean,
): CSSLoaderOptions => {
  if (options.modules && exportOnlyLocals) {
    let { modules } = options
    if (modules === true) {
      modules = { exportOnlyLocals: true }
    } else if (typeof modules === 'string') {
      modules = {
        // @ts-expect-error Type 'string' is not assignable to type 'CSSLoaderModulesMode | undefined'.
        mode: modules,
        exportOnlyLocals: true,
      }
    } else {
      // create a new object to avoid modifying the original options
      modules = {
        ...modules,
        exportOnlyLocals: true,
      }
    }

    return {
      ...options,
      modules,
    }
  }

  return options
}
