// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isRegExp } from 'node:util/types'

import type {
  CSSLoaderOptions,
  PostCSSLoaderOptions,
  RsbuildPluginAPI,
  Rspack,
} from '@rsbuild/core'
import { describe, expect, rstest, test } from '@rstest/core'

import { CssExtractRspackPlugin } from '@lynx-js/css-extract-webpack-plugin'
import { LAYERS } from '@lynx-js/react-webpack-plugin'

import { createStubRspeedy as createRspeedy } from './createRspeedy.js'
import { getLoaderOptions } from './getLoaderOptions.js'
import { pluginStubRspeedyAPI } from './stub-rspeedy-api.plugin.js'
import type { CachedPreprocessorLoaderOptions } from '../src/loaders/cached-preprocessor-loader.js'
import { pluginReactLynx } from '../src/pluginReactLynx.js'

const CSS_REGEXP = /\.css$/.toString()
const SASS_REGEXP = /\.s(?:a|c)ss$/.toString()

function expectWrappedSassLoader(rule: Rspack.RuleSetRule | undefined): void {
  expect({ module: { rules: [rule] } }).toHaveLoader(
    /cached-preprocessor-loader/,
  )
  expect(
    getLoaderOptions<CachedPreprocessorLoaderOptions>(
      { module: { rules: [rule] } },
      /cached-preprocessor-loader/,
    )?.loader,
  ).toMatch(/sass-loader/)
}

function findRule(
  config: Rspack.Configuration | undefined,
  predicate: (
    rule: Rspack.RuleSetRule,
    inheritedTest: string | undefined,
  ) => boolean,
): Rspack.RuleSetRule | undefined {
  const visit = (
    rules: Rspack.RuleSetRules | undefined,
    inheritedTest?: string,
  ): Rspack.RuleSetRule | undefined => {
    for (const rule of rules ?? []) {
      if (!rule || rule === '...' || typeof rule !== 'object') {
        continue
      }

      const test = (rule.test as RegExp | undefined)?.toString()
        ?? inheritedTest

      if (predicate(rule, test)) {
        return rule
      }

      const result = visit(rule.oneOf, test)
      if (result) {
        return result
      }
    }

    return undefined
  }

  return visit(config?.module?.rules)
}

function findLayerRule(
  config: Rspack.Configuration | undefined,
  test: string,
  issuerLayer: string,
) {
  return findRule(config, (rule, inheritedTest) => {
    return inheritedTest === test && rule.issuerLayer === issuerLayer
  })
}

function findInlineRule(
  config: Rspack.Configuration | undefined,
  test: string,
) {
  return findRule(config, (rule, inheritedTest) => {
    return inheritedTest === test
      && isRegExp(rule.resourceQuery)
      && rule.resourceQuery.test('?inline')
  })
}

function expectCssTransformRulesNotToHaveLightningCSS(
  config: Rspack.Configuration | undefined,
) {
  for (
    const rule of [
      findLayerRule(config, CSS_REGEXP, LAYERS.BACKGROUND),
      findLayerRule(config, CSS_REGEXP, LAYERS.MAIN_THREAD),
      findInlineRule(config, CSS_REGEXP),
    ]
  ) {
    expect(rule).not.toBeUndefined()
    expect({ module: { rules: [rule] } }).not.toHaveLoader(
      'builtin:lightningcss-loader',
    )
  }
}

describe('Plugins - CSS', () => {
  test('Use css-loader and CssExtractRspackPlugin.loader', async () => {
    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        plugins: [pluginReactLynx(), pluginStubRspeedyAPI()],
      },
    })

    const [config] = await rsbuild.initConfigs()

    // Disable `experiments.css`
    expect(config?.experiments?.css).toBe(undefined)

    // Has `CssExtractRspackPlugin.loader`
    expect(config).toHaveLoader(CssExtractRspackPlugin.loader)

    // Has `css-loader`
    expect(config).toHaveLoader(/css-loader/)
  })

  test('Add custom postcss plugins', async () => {
    const rsbuild = await createRspeedy(
      {
        cwd: path.resolve(
          path.dirname(fileURLToPath(import.meta.url)),
          'fixtures/postcss',
        ),
        rspeedyConfig: {
          plugins: [pluginReactLynx(), pluginStubRspeedyAPI()],
        },
      },
    )
    const [config] = await rsbuild.initConfigs()

    expect(config).toHaveLoader(/postcss-loader/)

    const postCSSLoaderOptions = getLoaderOptions<PostCSSLoaderOptions>(
      config!,
      /postcss-loader/,
    )

    expect(postCSSLoaderOptions?.postcssOptions).toHaveProperty('plugins')

    if (typeof postCSSLoaderOptions?.postcssOptions === 'function') {
      expect.fail('postcssOptions should not be function')
    }
    expect(postCSSLoaderOptions?.postcssOptions?.plugins).toHaveLength(1)
    expect(postCSSLoaderOptions?.postcssOptions?.plugins?.[0]).toHaveProperty(
      'postcssPlugin',
      'tailwindcss',
    )
  })

  test('Remove lightningcss-loader', async () => {
    expect.hasAssertions()

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        environments: { lynx: {} },
        plugins: [pluginReactLynx(), pluginStubRspeedyAPI()],
      },
    })

    const [config] = await rsbuild.initConfigs()

    // Not has `lightningcss-loader` in CSS transform branches
    expectCssTransformRulesNotToHaveLightningCSS(config)
  })

  test('Remove lightningcss-loader when using web', async () => {
    expect.hasAssertions()

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        environments: {
          web: {},
        },
        plugins: [pluginReactLynx(), pluginStubRspeedyAPI()],
      },
    })

    const [config] = await rsbuild.initConfigs()

    // Not has `lightningcss-loader` in CSS transform branches
    expectCssTransformRulesNotToHaveLightningCSS(config)
  })

  test('Not removing lightningcss-loader when using web and lynx', async () => {
    expect.hasAssertions()

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        environments: {
          lynx: {},
          web: {
            output: {
              overrideBrowserslist: [
                'iOS >= 9',
                'Android >= 4.4',
                'last 2 versions',
                '> 0.2%',
                'not dead',
              ],
            },
          },
        },
        plugins: [pluginReactLynx(), pluginStubRspeedyAPI()],
      },
    })

    const [lynxConfig, webConfig] = await rsbuild.initConfigs()

    // Lynx not has `lightningcss-loader` in CSS transform branches
    expectCssTransformRulesNotToHaveLightningCSS(lynxConfig)
    // Web not has `lightningcss-loader` in CSS transform branches
    expectCssTransformRulesNotToHaveLightningCSS(webConfig)
  })

  describe('Layers', () => {
    test('Use ignore-css-loader for background layer', async () => {
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [pluginReactLynx(), pluginStubRspeedyAPI()],
        },
      })

      const [config] = await rsbuild.initConfigs()

      const backgroundRule = findLayerRule(
        config,
        CSS_REGEXP,
        LAYERS.BACKGROUND,
      )
      expect(backgroundRule).not.toBeUndefined()

      expect(backgroundRule?.use).not.toBeUndefined()

      expect(backgroundRule).not.toBeUndefined()

      expect({ module: { rules: [backgroundRule] } }).not.toHaveLoader(
        /ignore-css-loader/,
      )
      expect({ module: { rules: [backgroundRule] } }).toHaveLoader(
        CssExtractRspackPlugin.loader,
      )
    })

    test('Use sass-loader for background layer', async () => {
      const { pluginSass } = await import('@rsbuild/plugin-sass')
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
            pluginSass(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      const backgroundRule = findLayerRule(
        config,
        SASS_REGEXP,
        LAYERS.BACKGROUND,
      )

      expect(backgroundRule).not.toBeUndefined()
      expect({ module: { rules: [backgroundRule] } }).not.toHaveLoader(
        /ignore-css-loader/,
      )
      expectWrappedSassLoader(backgroundRule)
    })

    test('Use css-loader for main-thread layer', async () => {
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [pluginReactLynx(), pluginStubRspeedyAPI()],
        },
      })

      const [config] = await rsbuild.initConfigs()

      const mainThreadRule = findLayerRule(
        config,
        CSS_REGEXP,
        LAYERS.MAIN_THREAD,
      )

      expect(mainThreadRule).not.toBeUndefined()
      expect({ module: { rules: [mainThreadRule] } }).toHaveLoader(
        /[\\/]css-loader[\\/]/,
      )
      expect({ module: { rules: [mainThreadRule] } }).not.toHaveLoader(
        CssExtractRspackPlugin.loader,
      )

      const cssLoaderOptions = getLoaderOptions<CSSLoaderOptions>({
        module: { rules: [mainThreadRule] },
      }, /[\\/]css-loader[\\/]/)

      expect(cssLoaderOptions).not.toBeUndefined()
      expect(cssLoaderOptions?.modules).toHaveProperty(
        'exportOnlyLocals',
        true,
      )
    })

    test('Use css-loader for main-thread layer with cssModule: true', async () => {
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          tools: {
            cssLoader: {
              modules: true,
            },
          },
          plugins: [pluginReactLynx(), pluginStubRspeedyAPI()],
        },
      })

      const [config] = await rsbuild.initConfigs()

      const mainThreadRule = findLayerRule(
        config,
        CSS_REGEXP,
        LAYERS.MAIN_THREAD,
      )

      expect(mainThreadRule).not.toBeUndefined()
      expect({ module: { rules: [mainThreadRule] } }).toHaveLoader(
        /[\\/]css-loader[\\/]/,
      )
      expect({ module: { rules: [mainThreadRule] } }).not.toHaveLoader(
        CssExtractRspackPlugin.loader,
      )

      const cssLoaderOptions = getLoaderOptions<CSSLoaderOptions>({
        module: { rules: [mainThreadRule] },
      }, /[\\/]css-loader[\\/]/)

      expect(cssLoaderOptions).not.toBeUndefined()
      expect(cssLoaderOptions?.modules).toStrictEqual({
        exportOnlyLocals: true,
      })
    })

    test('Use css-loader for main-thread layer with cssModule: "local"', async () => {
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          tools: {
            cssLoader: {
              modules: 'local',
            },
          },
          plugins: [pluginReactLynx(), pluginStubRspeedyAPI()],
        },
      })

      const [config] = await rsbuild.initConfigs()

      const mainThreadRule = findLayerRule(
        config,
        CSS_REGEXP,
        LAYERS.MAIN_THREAD,
      )

      expect(mainThreadRule).not.toBeUndefined()
      expect({ module: { rules: [mainThreadRule] } }).toHaveLoader(
        /[\\/]css-loader[\\/]/,
      )
      expect({ module: { rules: [mainThreadRule] } }).not.toHaveLoader(
        CssExtractRspackPlugin.loader,
      )

      const cssLoaderOptions = getLoaderOptions<CSSLoaderOptions>({
        module: { rules: [mainThreadRule] },
      }, /[\\/]css-loader[\\/]/)

      expect(cssLoaderOptions).not.toBeUndefined()
      expect(cssLoaderOptions?.modules).toHaveProperty(
        'exportOnlyLocals',
        true,
      )
      expect(cssLoaderOptions?.modules).toHaveProperty(
        'mode',
        'local',
      )
    })

    test('Not use lightningcss-loader for background layer', async () => {
      const { pluginSass } = await import('@rsbuild/plugin-sass')
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          environments: { lynx: {} },
          plugins: [
            pluginReactLynx(),
            pluginSass(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      const backgroundRule = findLayerRule(
        config,
        CSS_REGEXP,
        LAYERS.BACKGROUND,
      )
      expect(backgroundRule).not.toBeUndefined()
      expect({ module: { rules: [backgroundRule] } }).not.toHaveLoader(
        /ignore-css-loader/,
      )
      expect({ module: { rules: [backgroundRule] } }).not.toHaveLoader(
        'builtin:lightningcss-loader',
      )
    })

    test('Not use type-css-module-loader for background layer', async () => {
      const { pluginSass } = await import('@rsbuild/plugin-sass')
      const { pluginTypedCSSModules } = await import(
        '@rsbuild/plugin-typed-css-modules'
      )
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginTypedCSSModules(),
            pluginReactLynx(),
            pluginSass(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      const backgroundRule = findLayerRule(
        config,
        CSS_REGEXP,
        LAYERS.BACKGROUND,
      )
      expect(backgroundRule).not.toBeUndefined()
      expect({ module: { rules: [backgroundRule] } }).not.toHaveLoader(
        /ignore-css-loader/,
      )
      expect({ module: { rules: [backgroundRule] } }).toHaveLoader(
        /plugin-typed-css-modules/,
      )
    })

    test('Use CssExtractRspackPlugin.loader for main-thread layer', async () => {
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [pluginReactLynx(), pluginStubRspeedyAPI()],
        },
      })

      const [config] = await rsbuild.initConfigs()

      const mainThreadRule = findLayerRule(
        config,
        CSS_REGEXP,
        LAYERS.MAIN_THREAD,
      )

      expect(mainThreadRule).not.toBeUndefined()
      expect({ module: { rules: [mainThreadRule] } }).toHaveLoader(
        /ignore-css-loader/,
      )
      expect({ module: { rules: [mainThreadRule] } }).not.toHaveLoader(
        CssExtractRspackPlugin.loader,
      )
    })

    test('Use sass-loader for main-thread layer', async () => {
      const { pluginSass } = await import('@rsbuild/plugin-sass')
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
            pluginSass(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      const mainThreadRule = findLayerRule(
        config,
        SASS_REGEXP,
        LAYERS.MAIN_THREAD,
      )

      expect(mainThreadRule).not.toBeUndefined()
      expect({ module: { rules: [mainThreadRule] } }).toHaveLoader(
        /ignore-css-loader/,
      )
      expectWrappedSassLoader(mainThreadRule)
    })

    test('Use type-css-module-loader for main-thread layer', async () => {
      const { pluginSass } = await import('@rsbuild/plugin-sass')
      const { pluginTypedCSSModules } = await import(
        '@rsbuild/plugin-typed-css-modules'
      )
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          environments: { lynx: {} },
          plugins: [
            pluginReactLynx(),
            pluginSass(),
            pluginStubRspeedyAPI(),
            pluginTypedCSSModules(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      const mainThreadRule = findLayerRule(
        config,
        SASS_REGEXP,
        LAYERS.MAIN_THREAD,
      )

      expect(mainThreadRule).not.toBeUndefined()

      expectWrappedSassLoader(mainThreadRule)
      expect({ module: { rules: [mainThreadRule] } }).not.toHaveLoader(
        /plugin-typed-css-modules/,
      )
    })

    test('Not use lightningcss-loader for main-thread layer', async () => {
      const { pluginSass } = await import('@rsbuild/plugin-sass')
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          environments: { lynx: {} },
          plugins: [
            pluginReactLynx(),
            pluginSass(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      const mainThreadRule = findLayerRule(
        config,
        SASS_REGEXP,
        LAYERS.MAIN_THREAD,
      )

      expect(mainThreadRule).not.toBeUndefined()
      expect({ module: { rules: [mainThreadRule] } }).toHaveLoader(
        /ignore-css-loader/,
      )
      expect({ module: { rules: [mainThreadRule] } }).not.toHaveLoader(
        'builtin:lightningcss-loader',
      )
    })
  })

  describe('Inline CSS', () => {
    test('Use css-loader only', async () => {
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [pluginReactLynx(), pluginStubRspeedyAPI()],
        },
      })

      const [config] = await rsbuild.initConfigs()

      const mainThreadRule = findInlineRule(
        config,
        CSS_REGEXP,
      )

      expect(mainThreadRule).not.toBeUndefined()

      expect({ module: { rules: [mainThreadRule] } }).toHaveLoader(
        /[\\/]css-loader[\\/]/,
      )
      expect({ module: { rules: [mainThreadRule] } }).not.toHaveLoader(
        /ignore-css-loader/,
      )
      expect({ module: { rules: [mainThreadRule] } }).not.toHaveLoader(
        CssExtractRspackPlugin.loader,
      )
    })

    test('Use sass-loader and css-loader only', async () => {
      const { pluginSass } = await import('@rsbuild/plugin-sass')
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [pluginReactLynx(), pluginSass(), pluginStubRspeedyAPI()],
        },
      })

      const [config] = await rsbuild.initConfigs()

      const mainThreadRule = findInlineRule(
        config,
        SASS_REGEXP,
      )

      expect(mainThreadRule).not.toBeUndefined()

      expectWrappedSassLoader(mainThreadRule)
      expect({ module: { rules: [mainThreadRule] } }).toHaveLoader(
        /[\\/]css-loader[\\/]/,
      )
      expect({ module: { rules: [mainThreadRule] } }).not.toHaveLoader(
        /ignore-css-loader/,
      )
      expect({ module: { rules: [mainThreadRule] } }).not.toHaveLoader(
        CssExtractRspackPlugin.loader,
      )
    })
  })

  describe('minification', () => {
    test('default', async () => {
      rstest.stubEnv('NODE_ENV', 'production')
      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          plugins: [pluginReactLynx(), pluginStubRspeedyAPI()],
        },
      })

      const [config] = await rspeedy.initConfigs()

      expect(
        config?.optimization?.minimizer?.find(minimizer =>
          minimizer && minimizer !== '...'
          && minimizer.constructor.name === 'CssMinimizerPlugin'
        ),
      ).toBeDefined()
    })

    test('with enableRemoveCSSScope: false', async () => {
      rstest.stubEnv('NODE_ENV', 'production')
      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx({
              enableRemoveCSSScope: false,
            }),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rspeedy.initConfigs()

      expect(
        config?.optimization?.minimizer?.find(minimizer =>
          minimizer && minimizer !== '...'
          && minimizer.constructor.name === 'CssMinimizerPlugin'
        ),
      ).toBeUndefined()
    })

    test('with enableRemoveCSSScope: false and output.minify: false', async () => {
      rstest.stubEnv('NODE_ENV', 'production')
      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          output: {
            minify: false,
          },
          plugins: [
            pluginReactLynx({
              enableRemoveCSSScope: false,
            }),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rspeedy.initConfigs()

      expect(config?.optimization?.minimize).toBe(false)
    })

    test('with output.minify: false overridden by an environment', async () => {
      rstest.stubEnv('NODE_ENV', 'production')
      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          output: {
            minify: false,
          },
          environments: {
            lynx: {
              output: {
                minify: {
                  js: true,
                },
              },
            },
          },
          plugins: [
            pluginReactLynx({
              enableRemoveCSSScope: false,
            }),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rspeedy.initConfigs()

      expect(
        config?.optimization?.minimizer?.find(minimizer =>
          minimizer && minimizer !== '...'
          && minimizer.constructor.name === 'CssMinimizerPlugin'
        ),
      ).toBeUndefined()
    })

    test('with an environment output.minify: true override', async () => {
      rstest.stubEnv('NODE_ENV', 'production')
      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          environments: {
            lynx: {
              output: {
                minify: true,
              },
            },
          },
          plugins: [
            pluginReactLynx({
              enableRemoveCSSScope: false,
            }),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rspeedy.initConfigs()

      expect(
        config?.optimization?.minimizer?.find(minimizer =>
          minimizer && minimizer !== '...'
          && minimizer.constructor.name === 'CssMinimizerPlugin'
        ),
      ).toBeDefined()
    })

    test.each([true, 'always'] as const)(
      'with an environment output.minify.css: %s override',
      async (css) => {
        rstest.stubEnv('NODE_ENV', 'production')
        const rspeedy = await createRspeedy({
          rspeedyConfig: {
            environments: {
              lynx: {
                output: {
                  minify: {
                    css,
                  },
                },
              },
            },
            plugins: [
              pluginReactLynx({
                enableRemoveCSSScope: false,
              }),
              pluginStubRspeedyAPI(),
            ],
          },
        })

        const [config] = await rspeedy.initConfigs()

        expect(
          config?.optimization?.minimizer?.find(minimizer =>
            minimizer && minimizer !== '...'
            && minimizer.constructor.name === 'CssMinimizerPlugin'
          ),
        ).toBeDefined()
      },
    )

    test('with an environment override set by another plugin', async () => {
      rstest.stubEnv('NODE_ENV', 'production')
      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            {
              name: 'test:environment-minify',
              setup(api: RsbuildPluginAPI) {
                api.modifyRsbuildConfig((config, { mergeRsbuildConfig }) =>
                  mergeRsbuildConfig(config, {
                    environments: {
                      lynx: {
                        output: {
                          minify: true,
                        },
                      },
                    },
                  })
                )
              },
            },
            pluginReactLynx({
              enableRemoveCSSScope: false,
            }),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rspeedy.initConfigs()

      expect(
        config?.optimization?.minimizer?.find(minimizer =>
          minimizer && minimizer !== '...'
          && minimizer.constructor.name === 'CssMinimizerPlugin'
        ),
      ).toBeDefined()
    })

    test('with CSS minification enabled by a later environment hook', async () => {
      rstest.stubEnv('NODE_ENV', 'production')
      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            {
              name: 'test:environment-css-minify',
              setup(api: RsbuildPluginAPI) {
                api.modifyEnvironmentConfig({
                  order: 'pre',
                  handler(config, { mergeEnvironmentConfig }) {
                    return mergeEnvironmentConfig(config, {
                      output: {
                        minify: {
                          css: true,
                        },
                      },
                    })
                  },
                })
              },
            },
            pluginReactLynx({
              enableRemoveCSSScope: false,
            }),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rspeedy.initConfigs()

      expect(
        config?.optimization?.minimizer?.find(minimizer =>
          minimizer && minimizer !== '...'
          && minimizer.constructor.name === 'CssMinimizerPlugin'
        ),
      ).toBeDefined()
    })

    test('with enableRemoveCSSScope: true', async () => {
      rstest.stubEnv('NODE_ENV', 'production')
      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx({
              enableRemoveCSSScope: true,
            }),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rspeedy.initConfigs()

      expect(
        config?.optimization?.minimizer?.find(minimizer =>
          minimizer && minimizer !== '...'
          && minimizer.constructor.name === 'CssMinimizerPlugin'
        ),
      ).toBeDefined()
    })
  })
})
