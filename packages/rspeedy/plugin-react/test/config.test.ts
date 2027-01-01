// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createRsbuild } from '@rsbuild/core'
import type { RsbuildInstance, RsbuildPlugin, Rspack } from '@rsbuild/core'
import { afterAll, describe, expect, rstest, test } from '@rstest/core'

import { LAYERS } from '@lynx-js/react-webpack-plugin'
import type {
  ReactWebpackPlugin,
  ReactWebpackPluginOptions,
} from '@lynx-js/react-webpack-plugin'
import type { RuntimeConfigWebpackPlugin } from '@lynx-js/runtime-config-webpack-plugin'
import type {
  LynxEncodePlugin,
  LynxTemplatePlugin,
} from '@lynx-js/template-webpack-plugin'

import { createStubRspeedy as createRspeedy } from './createRspeedy.js'
import { pluginStubRspeedyAPI } from './stub-rspeedy-api.plugin.js'

const tempDirs: string[] = []

afterAll(async () => {
  await Promise.all(tempDirs.map(async (dir) => {
    await rm(dir, { recursive: true, force: true })
  }))
})

async function createRspeedyWithTempDistRoot(
  options: Parameters<typeof createRspeedy>[0],
): Promise<Awaited<ReturnType<typeof createRspeedy>>> {
  const root = await mkdtemp(path.join(tmpdir(), 'rspeedy-react-config-'))
  tempDirs.push(root)

  return await createRspeedy({
    ...options,
    rspeedyConfig: {
      ...options.rspeedyConfig,
      output: {
        ...options.rspeedyConfig?.output,
        // These cases assert on emitted files, so they need isolated build
        // output without changing cwd-based module resolution.
        distPath: {
          ...options.rspeedyConfig?.output?.distPath,
          root,
        },
      },
    },
  })
}

describe('Config', () => {
  test('alias with development', async () => {
    rstest.stubEnv('NODE_ENV', 'development')
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        plugins: [
          pluginReactLynx(),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    if (!config?.resolve?.alias) {
      expect.fail('should have config.resolve.alias')
    }

    expect(config.resolve.alias).not.toHaveProperty(
      '@lynx-js/react',
    )

    expect(config.resolve.alias).not.toHaveProperty(
      '@lynx-js/react/internal',
    )

    expect(config.resolve.alias).toHaveProperty(
      '@lynx-js/react$',
      expect.stringContaining(
        '/packages/react/runtime/lib/index.js'.replaceAll('/', path.sep),
      ),
    )

    expect(config.resolve.alias).toHaveProperty(
      '@lynx-js/react/internal$',
      expect.stringContaining(
        '/packages/react/runtime/lib/internal.js'.replaceAll('/', path.sep),
      ),
    )

    expect(config.resolve.alias).not.toHaveProperty(
      '@lynx-js/react-refresh',
    )

    expect(config.resolve.alias).not.toHaveProperty(
      '@lynx-js/react-refresh$',
    )

    expect(config.resolve.alias).not.toHaveProperty(
      '@lynx-js/react/refresh',
    )

    expect(config.resolve.alias).toHaveProperty(
      '@lynx-js/react/refresh$',
      expect.stringContaining(
        '/packages/react/refresh/dist/index.js'.replaceAll('/', path.sep),
      ),
    )

    expect(config.resolve.alias).not.toHaveProperty(
      'preact/hooks$',
    )

    const preactAlias = Object.fromEntries(
      Object.entries(config.resolve.alias)
        .filter(([key]) => key.startsWith('preact'))
        .map(([key, value]) => [
          key,
          typeof value === 'string'
            ? value.replaceAll(path.sep, '/').replace(/.*(preact\/.*)/, '$1')
            : value,
        ]),
    )

    expect(preactAlias).toMatchInlineSnapshot(`
      {
        "preact$": "preact/dist/preact.mjs",
        "preact/compat$": "preact/compat/dist/compat.mjs",
        "preact/compat/client$": "preact/compat/client.mjs",
        "preact/compat/jsx-dev-runtime$": "preact/compat/jsx-dev-runtime.mjs",
        "preact/compat/jsx-runtime$": "preact/compat/jsx-runtime.mjs",
        "preact/compat/scheduler$": "preact/compat/scheduler.mjs",
        "preact/compat/server$": "preact/compat/server.mjs",
        "preact/debug$": "preact/debug/dist/debug.mjs",
        "preact/devtools$": "preact/devtools/dist/devtools.mjs",
        "preact/jsx-dev-runtime$": "preact/jsx-runtime/dist/jsxRuntime.mjs",
        "preact/jsx-runtime$": "preact/jsx-runtime/dist/jsxRuntime.mjs",
        "preact/test-utils$": "preact/test-utils/dist/testUtils.mjs",
      }
    `)
    expect(config.resolve.alias).toHaveProperty(
      'use-sync-external-store$',
      expect.stringContaining(
        '/use-sync-external-store/index.js'.replaceAll('/', path.sep),
      ),
    )
    expect(config.resolve.alias).toHaveProperty(
      'use-sync-external-store/with-selector$',
      expect.stringContaining(
        '/use-sync-external-store/with-selector.js'.replaceAll('/', path.sep),
      ),
    )
    expect(config.resolve.alias).toHaveProperty(
      'use-sync-external-store/with-selector.js$',
      expect.stringContaining(
        '/use-sync-external-store/with-selector.js'.replaceAll('/', path.sep),
      ),
    )
    expect(config.resolve.alias).toHaveProperty(
      'use-sync-external-store/shim$',
      expect.stringContaining(
        '/use-sync-external-store/index.js'.replaceAll('/', path.sep),
      ),
    )
    expect(config.resolve.alias).toHaveProperty(
      'use-sync-external-store/shim/with-selector$',
      expect.stringContaining(
        '/use-sync-external-store/with-selector.js'.replaceAll('/', path.sep),
      ),
    )
    expect(config.resolve.alias).toHaveProperty(
      'use-sync-external-store/shim/with-selector.js$',
      expect.stringContaining(
        '/use-sync-external-store/with-selector.js'.replaceAll('/', path.sep),
      ),
    )
  })

  test('alias with production', async () => {
    rstest.stubEnv('NODE_ENV', 'production')
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        plugins: [
          pluginReactLynx(),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    if (!config?.resolve?.alias) {
      expect.fail('should have config.resolve.alias')
    }

    expect(config.resolve.alias).not.toHaveProperty(
      '@lynx-js/react',
    )

    expect(config.resolve.alias).not.toHaveProperty(
      '@lynx-js/react/internal',
    )

    expect(config.resolve.alias).toHaveProperty(
      '@lynx-js/react$',
      expect.stringContaining(
        '/packages/react/runtime/lib/index.js'.replaceAll('/', path.sep),
      ),
    )

    expect(config.resolve.alias).toHaveProperty(
      '@lynx-js/react/internal$',
      expect.stringContaining(
        '/packages/react/runtime/lib/internal.js'.replaceAll('/', path.sep),
      ),
    )

    expect(config.resolve.alias).not.toHaveProperty(
      '@lynx-js/react-refresh',
    )

    expect(config.resolve.alias).not.toHaveProperty(
      '@lynx-js/react-refresh$',
    )

    expect(config.resolve.alias).not.toHaveProperty(
      '@lynx-js/react/refresh',
    )

    expect(config.resolve.alias).not.toHaveProperty(
      '@lynx-js/react/refresh$',
    )

    expect(config.resolve.alias).toHaveProperty(
      'use-sync-external-store$',
      expect.stringContaining(
        '/use-sync-external-store/index.js'.replaceAll('/', path.sep),
      ),
    )
    expect(config.resolve.alias).toHaveProperty(
      'use-sync-external-store/with-selector$',
      expect.stringContaining(
        '/use-sync-external-store/with-selector.js'.replaceAll('/', path.sep),
      ),
    )
    expect(config.resolve.alias).toHaveProperty(
      'use-sync-external-store/shim$',
      expect.stringContaining(
        '/use-sync-external-store/index.js'.replaceAll('/', path.sep),
      ),
    )
    expect(config.resolve.alias).toHaveProperty(
      'use-sync-external-store/shim/with-selector$',
      expect.stringContaining(
        '/use-sync-external-store/with-selector.js'.replaceAll('/', path.sep),
      ),
    )
  })

  test('user customized `react$` alias should work', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        resolve: {
          alias: {
            react$: 'foo',
          },
        },
        plugins: [
          pluginReactLynx(),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    if (!config?.resolve?.alias) {
      expect.fail('should have config.resolve.alias')
    }

    expect(config.resolve?.alias).toHaveProperty('react$', 'foo')
  })

  test('extensionAlias with tsConfig', async () => {
    rstest.stubEnv('NODE_ENV', 'production')
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        plugins: [
          pluginReactLynx(),
          pluginStubRspeedyAPI(),
        ],
        source: {
          tsconfigPath: './tsconfig.json',
        },
      },
    })

    const [config] = await rsbuild.initConfigs()

    expect(config).not.toBeUndefined()
    expect(config?.resolve?.extensionAlias).toHaveProperty(
      '.js',
      ['.js', '.ts', '.tsx'],
    )
  })

  test('extensionAlias without tsConfig', async () => {
    rstest.stubEnv('NODE_ENV', 'production')
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        plugins: [
          pluginReactLynx(),
          pluginStubRspeedyAPI(),
        ],
        source: {
          tsconfigPath: '',
        },
      },
    })

    const [config] = await rsbuild.initConfigs()

    expect(config).not.toBeUndefined()
    expect(config?.resolve?.extensionAlias).toHaveProperty(
      '.js',
      ['.js', '.ts', '.tsx'],
    )
  })

  const getBackgroundLayerOptions = async (rsbuild: RsbuildInstance) => {
    const [config] = await rsbuild.initConfigs()

    type RuleSetRuleItem =
      | Rspack.RuleSetRule
      | '...'
      | false
      | 0
      | ''
      | null
      | undefined

    const findBackgroundLayerOptions = (
      rule: RuleSetRuleItem,
    ): object | undefined => {
      if (!rule || rule === '...' || typeof rule !== 'object') {
        return undefined
      }

      if (Array.isArray(rule.use)) {
        for (const use of rule.use) {
          if (
            typeof use === 'object' && use?.options
            && typeof use.options === 'object'
            && Object.hasOwn(use.options, 'enableRemoveCSSScope')
          ) {
            return use.options
          }
        }
      }

      for (const nestedRule of rule.oneOf ?? []) {
        const options = findBackgroundLayerOptions(nestedRule)
        if (options) {
          return options
        }
      }

      return undefined
    }

    for (const rule of config?.module?.rules ?? []) {
      if (typeof rule === 'object') {
        const options = findBackgroundLayerOptions(rule)
        if (options) {
          return options
        }
      }
    }

    return undefined
  }

  test('enableRemoveCSSScope defaults to true', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        plugins: [
          pluginReactLynx({}),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    expect(
      await getBackgroundLayerOptions(rsbuild),
    ).toMatchInlineSnapshot(`
      {
        "compat": undefined,
        "defineDCE": undefined,
        "enableRemoveCSSScope": true,
        "engineVersion": "3.2",
        "experimental_transformBuiltinAttributeNames": false,
        "experimental_useElementTemplate": false,
        "inlineSourcesContent": true,
        "isDynamicComponent": false,
      }
    `)
  })

  test('builtin attribute-name rules are shared by compile and runtime', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')
    const transformConfig = {
      mode: 'dash-case' as const,
      preserve: ['tailColorConvert'],
      rename: {
        textMaxline: 'custom-maxline',
      },
    }

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        plugins: [
          pluginReactLynx({
            experimental_transformBuiltinAttributeNames: transformConfig,
            globalPropsMode: 'event',
          }),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    expect(
      await getBackgroundLayerOptions(rsbuild),
    ).toHaveProperty(
      'experimental_transformBuiltinAttributeNames',
      transformConfig,
    )

    const [config] = await rsbuild.initConfigs()
    const reactWebpackPlugin = config?.plugins?.find((
      plugin,
    ): plugin is ReactWebpackPlugin =>
      plugin?.constructor.name === 'ReactWebpackPlugin'
    )

    expect(reactWebpackPlugin).toBeDefined()
    expect(
      (
        reactWebpackPlugin as unknown as {
          options?: ReactWebpackPluginOptions
        }
      ).options,
    ).not.toHaveProperty('experimental_transformBuiltinAttributeNames')

    const runtimeConfigWebpackPlugin = config?.plugins?.find(
      (plugin): plugin is RuntimeConfigWebpackPlugin =>
        plugin?.constructor.name === 'RuntimeConfigWebpackPlugin',
    )

    expect(runtimeConfigWebpackPlugin).toBeDefined()
    expect(
      (
        runtimeConfigWebpackPlugin as unknown as {
          options?: unknown
        }
      ).options,
    ).toEqual({
      transformBuiltinAttributeNames: transformConfig,
      globalPropsMode: 'event',
    })
  })

  test.each([
    {
      name: 'host bundle',
      callerName: 'rspeedy',
      pluginOptions: {
        experimental_transformBuiltinAttributeNames: true,
        globalPropsMode: 'event' as const,
      },
      expectedRuntimeConfig: {
        transformBuiltinAttributeNames: true,
        globalPropsMode: 'event',
      },
    },
    {
      name: 'lazy bundle',
      callerName: 'rspeedy',
      pluginOptions: {
        experimental_isLazyBundle: true,
        experimental_transformBuiltinAttributeNames: true,
        globalPropsMode: 'event' as const,
      },
      expectedRuntimeConfig: undefined,
    },
    {
      name: 'external bundle',
      callerName: 'rslib',
      pluginOptions: {
        experimental_transformBuiltinAttributeNames: true,
        globalPropsMode: 'event' as const,
      },
      expectedRuntimeConfig: undefined,
    },
  ])('only injects runtime config into the host: $name', async ({
    callerName,
    expectedRuntimeConfig,
    pluginOptions,
  }) => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      callerName,
      rspeedyConfig: {
        plugins: [
          pluginReactLynx(pluginOptions),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    const runtimeConfigWebpackPlugin = config?.plugins?.find(
      (plugin): plugin is RuntimeConfigWebpackPlugin =>
        plugin?.constructor.name === 'RuntimeConfigWebpackPlugin',
    )

    if (expectedRuntimeConfig === undefined) {
      expect(runtimeConfigWebpackPlugin).toBeUndefined()
      return
    }

    expect(runtimeConfigWebpackPlugin).toBeDefined()
    expect(
      (
        runtimeConfigWebpackPlugin as unknown as {
          options?: unknown
        }
      ).options,
    ).toEqual(expectedRuntimeConfig)
  })

  test('injects the reactive default without disabled attribute-name settings', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        plugins: [
          pluginReactLynx({
            experimental_transformBuiltinAttributeNames: false,
          }),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    const runtimePlugin = config?.plugins?.find(
      plugin => plugin?.constructor.name === 'RuntimeConfigWebpackPlugin',
    )
    expect(runtimePlugin).toBeDefined()
    expect((runtimePlugin as unknown as { options: unknown }).options).toEqual({
      globalPropsMode: 'reactive',
    })
    const reactPlugin = config?.plugins?.find(
      plugin => plugin?.constructor.name === 'ReactWebpackPlugin',
    )
    expect((reactPlugin as unknown as { options: unknown }).options)
      .toHaveProperty('globalPropsMode', 'reactive')
  })

  test('experimental_useElementTemplate wires aliases and loader/plugin options', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        plugins: [
          pluginReactLynx({
            experimental_useElementTemplate: true,
          }),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    expect(config?.resolve?.alias).toHaveProperty(
      '@lynx-js/react$',
      expect.stringContaining(
        '/packages/react/runtime/lib/element-template/index.js'
          .replaceAll('/', path.sep),
      ),
    )
    expect(config?.resolve?.alias).toHaveProperty(
      '@lynx-js/react/internal$',
      expect.stringContaining(
        '/packages/react/runtime/lib/element-template/internal.js'
          .replaceAll('/', path.sep),
      ),
    )
    expect(config?.resolve?.alias).toHaveProperty(
      '@lynx-js/react/element-template$',
      expect.stringContaining(
        '/packages/react/runtime/lib/element-template/index.js'
          .replaceAll('/', path.sep),
      ),
    )
    expect(config?.resolve?.alias).toHaveProperty(
      '@lynx-js/react/element-template/internal$',
      expect.stringContaining(
        '/packages/react/runtime/lib/element-template/internal.js'
          .replaceAll('/', path.sep),
      ),
    )
    expect(config?.resolve?.alias).toHaveProperty(
      '@lynx-js/react/element-template/experimental/lazy/import$',
      expect.stringContaining(
        '/packages/react/runtime/lazy/element-template-import.js'
          .replaceAll('/', path.sep),
      ),
    )
    expect(config?.resolve?.alias).toHaveProperty(
      '@lynx-js/react/element-template/jsx-runtime$',
      expect.stringContaining(
        '/packages/react/runtime/jsx-runtime/index.js'.replaceAll(
          '/',
          path.sep,
        ),
      ),
    )
    expect(config?.resolve?.alias).toHaveProperty(
      '@lynx-js/react/element-template/jsx-dev-runtime$',
      expect.stringContaining(
        '/packages/react/runtime/jsx-dev-runtime/index.js'.replaceAll(
          '/',
          path.sep,
        ),
      ),
    )
    expect(config?.resolve?.alias).toHaveProperty(
      '@lynx-js/react/jsx-runtime',
      expect.stringContaining(
        '/packages/react/runtime/jsx-runtime/index.js'.replaceAll(
          '/',
          path.sep,
        ),
      ),
    )
    expect(config?.resolve?.alias).toHaveProperty(
      '@lynx-js/react/jsx-dev-runtime',
      expect.stringContaining(
        '/packages/react/runtime/jsx-dev-runtime/index.js'.replaceAll(
          '/',
          path.sep,
        ),
      ),
    )
    const mainThreadRule = config?.module?.rules?.find(
      rule =>
        rule
        && typeof rule === 'object'
        && rule.issuerLayer === LAYERS.MAIN_THREAD
        && !!rule.resolve?.alias,
    )
    const mainThreadAlias = mainThreadRule && typeof mainThreadRule === 'object'
      ? mainThreadRule.resolve?.alias
      : undefined
    expect(mainThreadAlias).toHaveProperty(
      '@lynx-js/react/lepus$',
      expect.stringContaining(
        '/packages/react/runtime/lib/element-template/index.js'.replaceAll(
          '/',
          path.sep,
        ),
      ),
    )
    expect(mainThreadAlias).toHaveProperty(
      '@lynx-js/react/element-template/jsx-runtime$',
      expect.stringContaining(
        '/packages/react/runtime/lib/element-template/jsx-runtime/index.js'
          .replaceAll('/', path.sep),
      ),
    )
    expect(mainThreadAlias).toHaveProperty(
      '@lynx-js/react/element-template/jsx-dev-runtime$',
      expect.stringContaining(
        '/packages/react/runtime/lib/element-template/jsx-dev-runtime/index.js'
          .replaceAll('/', path.sep),
      ),
    )

    expect(
      await getBackgroundLayerOptions(rsbuild),
    ).toHaveProperty('experimental_useElementTemplate', true)

    const ReactWebpackPlugin = config?.plugins?.find((
      p,
    ): p is ReactWebpackPlugin => p?.constructor.name === 'ReactWebpackPlugin')

    expect(ReactWebpackPlugin).toBeDefined()
    expect(
      (
        ReactWebpackPlugin as unknown as {
          options?: { experimental_useElementTemplate?: boolean }
        }
      ).options?.experimental_useElementTemplate,
    )
      .toBe(true)
  })

  test('enableRemoveCSSScope can be set to undefined explicitly', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        plugins: [
          pluginReactLynx({
            enableRemoveCSSScope: undefined,
          }),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    expect(
      await getBackgroundLayerOptions(rsbuild),
    ).toMatchInlineSnapshot(`
      {
        "compat": undefined,
        "defineDCE": undefined,
        "enableRemoveCSSScope": undefined,
        "engineVersion": "3.2",
        "experimental_transformBuiltinAttributeNames": false,
        "experimental_useElementTemplate": false,
        "inlineSourcesContent": true,
        "isDynamicComponent": false,
      }
    `)

    const [config] = await rsbuild.initConfigs()

    expect(
      config?.module?.rules?.find(rule =>
        rule
        && typeof rule === 'object'
        && rule.sideEffects === false
        && (rule.test as RegExp).toString() === (/\.css$/).toString()
      ),
    ).toMatchInlineSnapshot(`
      {
        "resourceQuery": {
          "and": [
            /cssId/,
          ],
        },
        "sideEffects": false,
        "test": /\\\\\\.css\\$/,
      }
    `)
  })
  test('not sideEffects: false when enableRemoveCSSScope: false', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        plugins: [
          pluginReactLynx({
            enableRemoveCSSScope: false,
          }),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    expect(
      config?.module?.rules?.find(rule =>
        rule
        && typeof rule === 'object'
        && rule.sideEffects === false
        && (rule.test as RegExp).toString() === (/\.css$/).toString()
      ),
    ).toBeUndefined()
  })

  test('not sideEffects: false when enableRemoveCSSScope: true', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        plugins: [
          pluginReactLynx({
            enableRemoveCSSScope: true,
          }),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    expect(
      config?.module?.rules?.find(rule =>
        rule
        && typeof rule === 'object'
        && rule.sideEffects === false
        && (rule.test as RegExp).toString() === (/\.css$/).toString()
      ),
    ).toBeUndefined()
  })

  test('merged rsbuild config', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        plugins: [
          pluginReactLynx(),
          pluginStubRspeedyAPI(),
        ],
        tools: {
          rspack: {
            plugins: [
              new class TestPlugin {
                apply() {
                  // Empty test plugin
                }
              }(),
            ],
          },
        },
      },
    })

    const [config] = await rsbuild.initConfigs()

    expect(config).not.toBeUndefined()
    expect(
      config?.plugins?.filter(plugin =>
        plugin && plugin.constructor.name === 'TestPlugin'
      ),
    ).toHaveLength(1)
  })

  describe('Output inlineScripts', () => {
    test('defaults', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      const encodePlugin = config?.plugins?.find(p =>
        p && p.constructor.name === 'LynxEncodePlugin'
      )

      expect(encodePlugin).toHaveProperty('options', { inlineScripts: true })
    })

    test('output.inlineScripts: false', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          output: {
            inlineScripts: false,
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      const encodePlugin = config?.plugins?.find(p =>
        p && p.constructor.name === 'LynxEncodePlugin'
      )

      expect(encodePlugin).toHaveProperty('options', { inlineScripts: false })
    })

    test('output.inlineScripts: function', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          output: {
            inlineScripts: ({ name, size }) => {
              return name.includes('background') && size > 1000
            },
          },
          source: {
            entry: {
              foo: {
                import: ['./foo/index.jsx', './common.js'],
              },
              bar: './bar/index.jsx',
            },
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      const LynxEncodePlugin = config?.plugins?.find((
        p,
      ): p is LynxEncodePlugin => p?.constructor.name === 'LynxEncodePlugin')

      expect(LynxEncodePlugin).toBeDefined()

      // @ts-expect-error private field
      const { inlineScripts } = LynxEncodePlugin?.options ?? {}

      expect(typeof inlineScripts).toBe('function')
      // eslint-disable-next-line @typescript-eslint/no-base-to-string
      expect(inlineScripts?.toString()).toMatchInlineSnapshot(`
        "({ name, size })=>{
                                    return name.includes('background') && size > 1000;
                                }"
      `)

      const ReactWebpackPlugin = config?.plugins?.find((
        p,
      ): p is ReactWebpackPlugin =>
        p?.constructor.name === 'ReactWebpackPlugin'
      )

      expect(ReactWebpackPlugin).toBeDefined()

      // @ts-expect-error private field
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
      const { firstScreenSyncTiming } = ReactWebpackPlugin?.options ?? {}
      expect(firstScreenSyncTiming).toBe('immediately')
    })

    test('globalPropsMode uses runtime configuration for event mode', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx({ globalPropsMode: 'event' }),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()
      const runtimePlugin = config?.plugins?.find(
        plugin => plugin?.constructor.name === 'RuntimeConfigWebpackPlugin',
      )
      expect(runtimePlugin).toBeDefined()
      expect((runtimePlugin as unknown as { options: unknown }).options)
        .toEqual({
          globalPropsMode: 'event',
        })
      const reactPlugin = config?.plugins?.find(
        plugin => plugin?.constructor.name === 'ReactWebpackPlugin',
      )
      expect((reactPlugin as unknown as { options: unknown }).options)
        .toHaveProperty('globalPropsMode', 'event')
    })

    test('environments.lynx.output.inlineScripts: false', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          environments: {
            lynx: {
              output: {
                inlineScripts: false,
              },
            },
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      const encodePlugin = config?.plugins?.find(p =>
        p && p.constructor.name === 'LynxEncodePlugin'
      )

      expect(encodePlugin).toHaveProperty('options', { inlineScripts: false })
    })

    test('legacy Rspeedy version (with `output.inlineScripts` defaults to `false`)', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
          environments: {
            lynx: {},
          },
        },
      })

      const [config] = await rsbuild.initConfigs()

      const encodePlugin = config?.plugins?.find(p =>
        p && p.constructor.name === 'LynxEncodePlugin'
      )

      expect(encodePlugin).toHaveProperty('options', { inlineScripts: true })
    })

    test('output.inlineScripts defaults to `true`, when chunkSplit strategy is `all-in-one`', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
          environments: {
            lynx: {},
          },
          performance: {
            chunkSplit: {
              strategy: 'all-in-one',
            },
          },
        },
      })

      const [config] = await rsbuild.initConfigs()

      const encodePlugin = config?.plugins?.find(p =>
        p && p.constructor.name === 'LynxEncodePlugin'
      )

      expect(encodePlugin).toHaveProperty('options', { inlineScripts: true })
    })

    test('output.inlineScripts defaults to `false`, when chunkSplit strategy is not `all-in-one`', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
          environments: {
            lynx: {},
          },
          performance: {
            chunkSplit: {
              strategy: 'split-by-size',
            },
          },
        },
      })

      const [config] = await rsbuild.initConfigs()

      const encodePlugin = config?.plugins?.find(p =>
        p && p.constructor.name === 'LynxEncodePlugin'
      )

      expect(encodePlugin).toHaveProperty('options', { inlineScripts: false })
    })

    test('output.inlineScripts: function, when chunkSplit strategy is not `all-in-one`', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          output: {
            inlineScripts: ({ name, size }) => {
              return name.includes('background') && size > 1000
            },
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
          environments: {
            lynx: {},
          },
          performance: {
            chunkSplit: {
              strategy: 'split-by-size',
            },
          },
        },
      })

      const [config] = await rsbuild.initConfigs()

      const LynxEncodePlugin = config?.plugins?.find((
        p,
      ): p is LynxEncodePlugin => p?.constructor.name === 'LynxEncodePlugin')

      expect(LynxEncodePlugin).toBeDefined()

      // @ts-expect-error private field
      const { inlineScripts } = LynxEncodePlugin?.options ?? {}

      expect(typeof inlineScripts).toBe('function')
      // eslint-disable-next-line @typescript-eslint/no-base-to-string
      expect(inlineScripts?.toString()).toMatchInlineSnapshot(`
        "({ name, size })=>{
                                    return name.includes('background') && size > 1000;
                                }"
      `)
    })
  })

  describe('Output Filename', () => {
    test('Defaults in production', async () => {
      rstest.stubEnv('NODE_ENV', 'production')
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedyWithTempDistRoot({
        rspeedyConfig: {
          source: {
            entry: {
              main: './fixtures/basic.tsx',
            },
          },
          environments: {
            lynx: {},
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      expect(config?.entry).toMatchInlineSnapshot(`
        {
          "main": {
            "filename": ".lynx/main/background.[contenthash:8].js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:background",
          },
          "main__main-thread": {
            "filename": ".lynx/main/main-thread.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:main-thread",
          },
        }
      `)
    })

    test('Multiple entries', async () => {
      rstest.stubEnv('NODE_ENV', 'production')
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedyWithTempDistRoot({
        rspeedyConfig: {
          source: {
            entry: {
              foo: './fixtures/basic.tsx',
              bar: './fixtures/basic.tsx',
            },
          },
          environments: {
            lynx: {},
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      expect(config?.entry).toMatchInlineSnapshot(`
        {
          "bar": {
            "filename": ".lynx/bar/background.[contenthash:8].js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:background",
          },
          "bar__main-thread": {
            "filename": ".lynx/bar/main-thread.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:main-thread",
          },
          "foo": {
            "filename": ".lynx/foo/background.[contenthash:8].js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:background",
          },
          "foo__main-thread": {
            "filename": ".lynx/foo/main-thread.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:main-thread",
          },
        }
      `)
    })

    test('Nested entries', async () => {
      rstest.stubEnv('NODE_ENV', 'production')
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          source: {
            entry: {
              'foo/bar': './fixtures/basic.tsx',
              'foo/baz': './fixtures/basic.tsx',
            },
          },
          environments: {
            lynx: {},
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      expect(config?.entry).toMatchInlineSnapshot(`
        {
          "foo/bar": {
            "filename": ".lynx/foo/bar/background.[contenthash:8].js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:background",
          },
          "foo/bar__main-thread": {
            "filename": ".lynx/foo/bar/main-thread.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:main-thread",
          },
          "foo/baz": {
            "filename": ".lynx/foo/baz/background.[contenthash:8].js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:background",
          },
          "foo/baz__main-thread": {
            "filename": ".lynx/foo/baz/main-thread.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:main-thread",
          },
        }
      `)
    })

    test('with output.filename.js: "[name].js"', async () => {
      rstest.stubEnv('NODE_ENV', 'production')
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          source: {
            entry: {
              foo: './fixtures/basic.tsx',
              bar: './fixtures/basic.tsx',
              'foo/baz': './fixtures/basic.tsx',
            },
          },
          output: {
            filename: {
              js: '[name].js',
            },
          },
          environments: {
            lynx: {},
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      expect(config?.entry).toMatchInlineSnapshot(`
        {
          "bar": {
            "filename": ".lynx/bar/background.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:background",
          },
          "bar__main-thread": {
            "filename": ".lynx/bar/main-thread.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:main-thread",
          },
          "foo": {
            "filename": ".lynx/foo/background.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:background",
          },
          "foo/baz": {
            "filename": ".lynx/foo/baz/background.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:background",
          },
          "foo/baz__main-thread": {
            "filename": ".lynx/foo/baz/main-thread.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:main-thread",
          },
          "foo__main-thread": {
            "filename": ".lynx/foo/main-thread.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:main-thread",
          },
        }
      `)
    })

    test('with output.filename.js: "[name]/[name].js"', async () => {
      rstest.stubEnv('NODE_ENV', 'production')
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          source: {
            entry: {
              main: './fixtures/basic.tsx',
            },
          },
          output: {
            filename: {
              js: '[name]/[name].js',
            },
          },
          environments: {
            lynx: {},
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      expect(config?.entry).toMatchInlineSnapshot(`
        {
          "main": {
            "filename": ".lynx/main/main/background.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:background",
          },
          "main__main-thread": {
            "filename": ".lynx/main/main-thread.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:main-thread",
          },
        }
      `)
    })

    test('with output.filename.js and output.filenameHash', async () => {
      rstest.stubEnv('NODE_ENV', 'production')
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          source: {
            entry: {
              foo: './fixtures/basic.tsx',
              bar: './fixtures/basic.tsx',
              'foo/baz': './fixtures/basic.tsx',
            },
          },
          output: {
            filename: {
              js: '[name].js',
            },
            filenameHash: true,
          },
          environments: {
            lynx: {},
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      expect(config?.entry).toMatchInlineSnapshot(`
        {
          "bar": {
            "filename": ".lynx/bar/background.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:background",
          },
          "bar__main-thread": {
            "filename": ".lynx/bar/main-thread.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:main-thread",
          },
          "foo": {
            "filename": ".lynx/foo/background.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:background",
          },
          "foo/baz": {
            "filename": ".lynx/foo/baz/background.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:background",
          },
          "foo/baz__main-thread": {
            "filename": ".lynx/foo/baz/main-thread.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:main-thread",
          },
          "foo__main-thread": {
            "filename": ".lynx/foo/main-thread.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:main-thread",
          },
        }
      `)
    })

    test('with output.filenameHash: false', async () => {
      rstest.stubEnv('NODE_ENV', 'production')
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          source: {
            entry: {
              main: './fixtures/basic.tsx',
            },
          },
          output: {
            filenameHash: false,
          },
          environments: {
            lynx: {},
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      expect(config?.entry).toMatchInlineSnapshot(`
        {
          "main": {
            "filename": ".lynx/main/background.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:background",
          },
          "main__main-thread": {
            "filename": ".lynx/main/main-thread.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:main-thread",
          },
        }
      `)
    })

    test('with environment["lynx"].output.filenameHash: false', async () => {
      rstest.stubEnv('NODE_ENV', 'production')
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          source: {
            entry: {
              main: './fixtures/basic.tsx',
            },
          },
          environments: {
            lynx: {
              output: {
                filenameHash: false,
              },
            },
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      expect(config?.entry).toMatchInlineSnapshot(`
        {
          "main": {
            "filename": ".lynx/main/background.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:background",
          },
          "main__main-thread": {
            "filename": ".lynx/main/main-thread.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:main-thread",
          },
        }
      `)
    })

    test('with output.filenameHash: "contenthash"', async () => {
      rstest.stubEnv('NODE_ENV', 'production')
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          source: {
            entry: {
              main: './fixtures/basic.tsx',
            },
          },
          output: {
            filenameHash: 'contenthash',
          },
          environments: {
            lynx: {},
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      expect(config?.entry).toMatchInlineSnapshot(`
        {
          "main": {
            "filename": ".lynx/main/background.[contenthash].js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:background",
          },
          "main__main-thread": {
            "filename": ".lynx/main/main-thread.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:main-thread",
          },
        }
      `)
    })

    test('with output.filenameHash: ""', async () => {
      rstest.stubEnv('NODE_ENV', 'production')
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          source: {
            entry: {
              main: './fixtures/basic.tsx',
            },
          },
          output: {
            filenameHash: '',
          },
          environments: {
            lynx: {},
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      expect(config?.entry).toMatchInlineSnapshot(`
        {
          "main": {
            "filename": ".lynx/main/background.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:background",
          },
          "main__main-thread": {
            "filename": ".lynx/main/main-thread.js",
            "import": [
              "./fixtures/basic.tsx",
            ],
            "layer": "react:main-thread",
          },
        }
      `)
    })

    test('Defaults in development', async () => {
      rstest.stubEnv('NODE_ENV', 'development')
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          source: {
            entry: {
              main: './fixtures/basic.tsx',
            },
          },
          environments: {
            lynx: {},
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      expect(config?.entry).toMatchInlineSnapshot(`
        {
          "main": {
            "filename": ".lynx/main/background.js",
            "import": [
              "@lynx-js/webpack-dev-transport/client",
              "@lynx-js/react/refresh",
              "@rspack/core/hot/dev-server",
              "./fixtures/basic.tsx",
            ],
            "layer": "react:background",
          },
          "main__main-thread": {
            "filename": ".lynx/main/main-thread.js",
            "import": [
              "<ROOT>/packages/webpack/css-extract-webpack-plugin/runtime/hotModuleReplacement.lepus.cjs",
              "./fixtures/basic.tsx",
            ],
            "layer": "react:main-thread",
          },
        }
      `)
    })

    test('with output.filenameHash: "contenthash" in development', async () => {
      rstest.stubEnv('NODE_ENV', 'development')
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          source: {
            entry: {
              main: './fixtures/basic.tsx',
            },
          },
          output: {
            filenameHash: 'contenthash',
          },
          environments: {
            lynx: {},
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      expect(config?.entry).toMatchInlineSnapshot(`
        {
          "main": {
            "filename": ".lynx/main/background.[contenthash].js",
            "import": [
              "@lynx-js/webpack-dev-transport/client",
              "@lynx-js/react/refresh",
              "@rspack/core/hot/dev-server",
              "./fixtures/basic.tsx",
            ],
            "layer": "react:background",
          },
          "main__main-thread": {
            "filename": ".lynx/main/main-thread.js",
            "import": [
              "<ROOT>/packages/webpack/css-extract-webpack-plugin/runtime/hotModuleReplacement.lepus.cjs",
              "./fixtures/basic.tsx",
            ],
            "layer": "react:main-thread",
          },
        }
      `)
    })
  })

  describe('Output SourceMap', () => {
    test('default', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const backgroundConfig = await getBackgroundLayerOptions(rsbuild)

      expect(backgroundConfig).toHaveProperty('inlineSourcesContent', true)
    })

    test('with output.sourceMap: true', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          output: {
            sourceMap: true,
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const backgroundConfig = await getBackgroundLayerOptions(rsbuild)

      expect(backgroundConfig).toHaveProperty('inlineSourcesContent', true)
    })

    test('with output.sourceMap: false', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          output: {
            sourceMap: false,
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const backgroundConfig = await getBackgroundLayerOptions(rsbuild)

      expect(backgroundConfig).toHaveProperty('inlineSourcesContent', false)
    })

    test('with output.sourceMap.js: "nosources"', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          output: {
            sourceMap: {
              js: 'nosources-source-map',
            },
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const backgroundConfig = await getBackgroundLayerOptions(rsbuild)

      expect(backgroundConfig).toHaveProperty('inlineSourcesContent', false)
    })

    test('with output.sourceMap.js: "nosources" set on an environment', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          environments: {
            lynx: {
              output: {
                sourceMap: {
                  js: 'nosources-source-map',
                },
              },
            },
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const backgroundConfig = await getBackgroundLayerOptions(rsbuild)

      expect(backgroundConfig).toHaveProperty('inlineSourcesContent', false)
    })
  })

  describe('Output IIFE', () => {
    test('defaults', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')
      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
          ],
        },
      })

      const [config] = await rspeedy.initConfigs()

      expect(config?.output?.iife).toBe(false)
    })

    test('with output.iife: false', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')
      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          tools: {
            rspack: {
              output: {
                iife: false,
              },
            },
          },
          plugins: [
            pluginReactLynx(),
          ],
        },
      })

      const [config] = await rspeedy.initConfigs()

      expect(config?.output?.iife).toBe(false)
    })
    test('with output.iife: true', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')
      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          tools: {
            rspack: {
              output: {
                iife: true,
              },
            },
          },
          plugins: [
            pluginReactLynx(),
          ],
        },
      })

      const [config] = await rspeedy.initConfigs()

      expect(config?.output?.iife).toBe(true)
    })
  })

  describe('Bundle Splitting', () => {
    const defaults = [{}, { engineVersion: '3.6' }]
    test.each(defaults)('default for %j', async options => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(options),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      expect(config?.optimization?.splitChunks).toBe(false)
    })

    test('performance.chunkSplit.strategy: "all-in-one"', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
          performance: {
            chunkSplit: {
              strategy: 'all-in-one',
            },
          },
        },
      })

      const [config] = await rsbuild.initConfigs()

      expect(config?.optimization?.splitChunks).toBe(false)
    })

    test('performance.chunkSplit.strategy: "split-by-size"', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
          performance: {
            chunkSplit: {
              strategy: 'split-by-size',
            },
          },
        },
      })

      const [config] = await rsbuild.initConfigs()

      if (config?.optimization?.splitChunks === undefined) {
        expect.fail('should have config.optimization.splitChunks')
      }

      expect(config.optimization.splitChunks).not.toBe(false)

      if (config.optimization.splitChunks === false) {
        expect.unreachable('splitChunks is not false')
      }
      expect(config.optimization.splitChunks.cacheGroups).toStrictEqual({})
      expect(config.optimization.splitChunks).toHaveProperty('maxSize')
      expect(config.optimization.splitChunks).toHaveProperty('minSize')
    })

    test('performance.chunkSplit.strategy: "split-by-experience"', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
          performance: {
            chunkSplit: {
              strategy: 'split-by-experience',
            },
          },
        },
      })

      const [config] = await rsbuild.initConfigs()

      if (config?.optimization?.splitChunks === undefined) {
        expect.fail('should have config.optimization.splitChunks')
      }

      expect(config.optimization.splitChunks).not.toBe(false)
      expect(config.optimization.splitChunks).toHaveProperty('cacheGroups')

      if (config.optimization.splitChunks === false) {
        expect.unreachable('splitChunks is not false')
      }

      expect(config.optimization.splitChunks.cacheGroups).toHaveProperty(
        'preact',
      )
      expect(config.optimization.splitChunks.cacheGroups?.['preact'])
        .toMatchInlineSnapshot(`
          {
            "name": "lib-preact",
            "priority": 0,
            "test": /node_modules\\[\\\\\\\\/\\]\\(\\.\\*\\?\\[\\\\\\\\/\\]\\)\\?\\(\\?:\\(\\?:internal-\\)\\?preact\\|\\(\\?:internal-\\)\\?preact\\[\\\\\\\\/\\]compat\\|\\(\\?:internal-\\)\\?preact\\[\\\\\\\\/\\]hooks\\|\\(\\?:internal-\\)\\?preact\\[\\\\\\\\/\\]jsx-runtime\\)\\[\\\\\\\\/\\]/,
          }
        `)
    })

    test('splitChunks excludes chunks by runtime', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
          splitChunks: {
            preset: 'default',
          },
        },
      })

      const [config] = await rsbuild.initConfigs()

      if (config?.optimization?.splitChunks === undefined) {
        expect.fail('should have config.optimization.splitChunks')
      }
      if (config.optimization.splitChunks === false) {
        expect.unreachable('splitChunks is not false')
      }
      if (typeof config.optimization.splitChunks.chunks !== 'function') {
        expect.fail('splitChunks.chunks should be a function')
      }

      const chunks = config.optimization.splitChunks.chunks
      const createChunk = (runtime: string[]) =>
        ({ runtime: new Set(runtime) }) as unknown as Parameters<
          typeof chunks
        >[0]

      expect(chunks(createChunk(['main__main-thread']))).toBe(false)
      expect(chunks(createChunk(['lazy-main-thread']))).toBe(true)
      expect(chunks(createChunk(['main']))).toBe(true)
      expect(chunks(createChunk(['main__main-thread', 'main']))).toBe(true)
    })

    test.each([
      { options: { targetSdkVersion: '3.6' }, both: true },
      { options: { engineVersion: '3.10' }, both: true },
      {
        options: { engineVersion: '3.5.9', targetSdkVersion: '3.6' },
        both: false,
      },
      {
        options: { engineVersion: '3.9', experimental_isLazyBundle: true },
        both: false,
      },
    ])(
      'gates main-thread splitting for $options',
      async ({ options, both }) => {
        const { pluginReactLynx } = await import('../src/pluginReactLynx.js')
        const rsbuild = await createRspeedy({
          rspeedyConfig: {
            plugins: [pluginReactLynx(options), pluginStubRspeedyAPI()],
            splitChunks: { chunks: 'all' },
            environments: { 'lynx-app': {}, web: {} },
          },
        })
        const [config, web] = await rsbuild.initConfigs()
        const split = config?.optimization?.splitChunks
        if (!split) expect.fail('expected splitting to be enabled')
        expect(split.chunks).toEqual(both ? 'all' : expect.any(Function))
        expect(web?.optimization?.splitChunks).toHaveProperty(
          'chunks',
          expect.any(Function),
        )
      },
    )

    test('keeps named split groups separate for each thread', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx({ engineVersion: '3.6' }),
            pluginStubRspeedyAPI(),
          ],
          splitChunks: {
            chunks: 'async',
            name: 'main',
            cacheGroups: {
              shared: { name: (_module, _chunks, key) => key },
              unnamed: { name: false },
              defaultVendors: false,
            },
          },
          tools: {
            rspack: {
              optimization: {
                splitChunks: { cacheGroups: { vendors: { name: 'vendor' } } },
              },
            },
          },
        },
      })
      const [config] = await rsbuild.initConfigs()
      const split = config?.optimization?.splitChunks
      if (!split) expect.fail('expected splitting to be enabled')
      expect(split.chunks).toBe('async')
      expect(split.cacheGroups?.['defaultVendors']).toBe(false)
      expect(split.cacheGroups?.['unnamed']).toEqual({ name: false })

      for (
        const [group, name] of [
          [split, 'main'],
          [split.cacheGroups?.['shared'], 'shared'],
          [split.cacheGroups?.['vendors'], 'vendor'],
        ] as const
      ) {
        if (!group || typeof group.name !== 'function') {
          expect.fail('expected a per-thread name function')
        }
        const background = { layer: LAYERS.BACKGROUND } as Rspack.Module
        const mainThread = { layer: LAYERS.MAIN_THREAD } as Rspack.Module
        expect(group.name(background, [], 'shared')).toBe(name)
        expect(group.name(mainThread, [], 'shared')).toBe(
          `${name}__main-thread`,
        )
      }
    })

    test('splitChunks.preset: "default"', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
          splitChunks: {
            preset: 'default',
          },
        },
      })

      const [config] = await rsbuild.initConfigs()

      if (config?.optimization?.splitChunks === undefined) {
        expect.fail('should have config.optimization.splitChunks')
      }

      expect(config.optimization.splitChunks).not.toBe(false)

      if (config.optimization.splitChunks === false) {
        expect.unreachable('splitChunks is not false')
      }

      expect(config.optimization.splitChunks.cacheGroups).toHaveProperty(
        'preact',
      )
    })

    test('splitChunks.preset: "default" set on an environment', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          environments: {
            lynx: {
              splitChunks: {
                preset: 'default',
              },
            },
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      if (config?.optimization?.splitChunks === undefined) {
        expect.fail('should have config.optimization.splitChunks')
      }
      expect(config.optimization.splitChunks).not.toBe(false)
      if (config.optimization.splitChunks === false) {
        expect.unreachable('splitChunks is not false')
      }
      expect(config.optimization.splitChunks.cacheGroups).toHaveProperty(
        'preact',
      )
    })

    test('performance.chunkSplit.strategy set on an environment overrides the root', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')
      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          performance: {
            chunkSplit: {
              strategy: 'split-by-experience',
            },
          },
          environments: {
            lynx: {
              performance: {
                chunkSplit: {
                  strategy: 'all-in-one',
                },
              },
            },
          },
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()
      expect(config?.optimization?.splitChunks).toBe(false)
    })

    test('splitChunks overrides performance.chunkSplit', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
          splitChunks: false,
          performance: {
            chunkSplit: {
              strategy: 'split-by-experience',
            },
          },
        },
      })

      const [config] = await rsbuild.initConfigs()

      expect(config?.optimization?.splitChunks).toBe(false)
    })

    test('performance.chunkSplit.strategy: "split-by-experience" along with extractStr: true', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      let config, ReactLynxWebpackPlugin

      let rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx({
              extractStr: true,
            }),
            pluginStubRspeedyAPI(),
          ],
          performance: {
            chunkSplit: {
              strategy: 'split-by-experience',
            },
          },
        },
      })
      ;[config] = await rsbuild.initConfigs()

      ReactLynxWebpackPlugin = config?.plugins?.find((
        p,
      ): p is ReactWebpackPlugin =>
        p?.constructor.name === 'ReactWebpackPlugin'
      )

      // @ts-expect-error private field
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      expect(ReactLynxWebpackPlugin?.options.extractStr).toBe(false)
      // expect(config).toMatchInlineSnapshot()

      rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx({
              extractStr: true,
            }),
            pluginStubRspeedyAPI(),
          ],
        },
      })
      ;[config] = await rsbuild.initConfigs()

      ReactLynxWebpackPlugin = config?.plugins?.find((
        p,
      ): p is ReactWebpackPlugin =>
        p?.constructor.name === 'ReactWebpackPlugin'
      )

      // @ts-expect-error private field
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      expect(ReactLynxWebpackPlugin?.options.extractStr).toBe(true)
      // expect(config).toMatchInlineSnapshot()

      rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx({
              extractStr: true,
            }),
            pluginStubRspeedyAPI(),
          ],
          performance: {
            chunkSplit: {
              strategy: 'all-in-one',
            },
          },
        },
      })
      ;[config] = await rsbuild.initConfigs()

      ReactLynxWebpackPlugin = config?.plugins?.find((
        p,
      ): p is ReactWebpackPlugin =>
        p?.constructor.name === 'ReactWebpackPlugin'
      )

      // @ts-expect-error private field
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      expect(ReactLynxWebpackPlugin?.options.extractStr).toBe(true)
      // expect(config).toMatchInlineSnapshot()
    })

    test('tools.rspack.optimization.splitChunks: false', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
          environments: {
            lynx: {},
          },
          tools: {
            rspack: {
              optimization: {
                splitChunks: false,
              },
            },
          },
        },
      })

      const [config] = await rsbuild.initConfigs()

      expect(config?.optimization?.splitChunks).toBe(false)
    })

    test('tools.rspack.optimization.splitChunks: {}', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
          environments: {
            lynx: {},
          },
          performance: {
            chunkSplit: {
              strategy: 'split-by-experience',
            },
          },
          tools: {
            rspack: {
              optimization: {
                splitChunks: {},
              },
            },
          },
        },
      })

      const [config] = await rsbuild.initConfigs()

      expect(config?.optimization?.splitChunks).toHaveProperty(
        'chunks',
        expect.any(Function),
      )
    })

    test('tools.rspack.optimization.splitChunks: {} without environment: "lynx"', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
          performance: {
            chunkSplit: {
              strategy: 'split-by-experience',
            },
          },
          environments: {},
          tools: {
            rspack: {
              optimization: {
                splitChunks: {},
              },
            },
          },
        },
      })

      const [config] = await rsbuild.initConfigs()

      expect(config?.optimization?.splitChunks).toHaveProperty(
        'chunks',
        expect.any(Function),
      )
    })

    test('tools.rspack.optimization.splitChunks: { chunks: "async" }', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
            pluginStubRspeedyAPI(),
          ],
          environments: {
            lynx: {},
          },
          tools: {
            rspack: {
              optimization: {
                splitChunks: {
                  chunks: 'async',
                },
              },
            },
          },
        },
      })

      const [config] = await rsbuild.initConfigs()

      expect(config?.optimization?.splitChunks).toHaveProperty(
        'chunks',
        'async',
      )
    })
  })

  describe('transform configs', () => {
    test('defineDCE should do DCE before bundle', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedyWithTempDistRoot({
        rspeedyConfig: {
          source: {
            entry: {
              main: fileURLToPath(
                new URL('./fixtures/defineDCE/basic.js', import.meta.url),
              ),
            },
          },
          environments: {
            lynx: {},
          },
          plugins: [
            pluginReactLynx({
              defineDCE: { define: { __SOME_MACRO__: 'false' } },
            }),
          ],
        },
      })

      try {
        await rsbuild.build()
      } catch (_error) {
        expect.fail('build should succeed')
      }
    })

    test('defineDCE should correctly eliminate dead code for compilation macros', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      // Production build with typical macro definitions
      rstest.stubEnv('NODE_ENV', 'production')

      const entryName = 'defineDCE'
      const rsbuild = await createRspeedyWithTempDistRoot({
        rspeedyConfig: {
          source: {
            entry: {
              [entryName]: fileURLToPath(
                new URL('./fixtures/defineDCE/macros.js', import.meta.url),
              ),
            },
          },
          output: {
            cleanDistPath: false,
          },
          environments: {
            lynx: {},
          },
          plugins: [
            pluginReactLynx({
              defineDCE: {
                define: {
                  __PROFILE__: 'false',
                },
              },
            }),
          ],
        },
      })

      try {
        await rsbuild.build()
      } catch (_error) {
        expect.fail('build should succeed')
      }

      const candidateOutputPaths = [
        path.join(
          rsbuild.context.distPath,
          '.lynx',
          entryName,
          'main-thread.js',
        ),
        path.join(rsbuild.context.distPath, `${entryName}.lynx.bundle`),
      ]
      const builtOutputPath = candidateOutputPaths.find(
        outputPath => existsSync(outputPath),
      )

      if (!builtOutputPath) {
        expect.fail(
          `Build output should exist in one of: ${
            candidateOutputPaths.join(', ')
          }`,
        )
      }

      const builtCode = readFileSync(builtOutputPath, 'utf8')
      expect(builtCode).not.toContain('profileStart(\'test\')')
      expect(builtCode).toContain('Config is: profile-off-mode')
    })

    test('minify should remove thread-specific pure funcs from built outputs', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      rstest.stubEnv('NODE_ENV', 'production')

      const entryName = 'pure-funcs'
      const rsbuild = await createRspeedyWithTempDistRoot({
        rspeedyConfig: {
          source: {
            entry: {
              [entryName]: fileURLToPath(
                new URL('./fixtures/pure-funcs/basic.js', import.meta.url),
              ),
            },
          },
          output: {
            filenameHash: false,
            cleanDistPath: false,
            minify: {
              js: true,
              jsOptions: {
                minimizerOptions: {
                  compress: {
                    pure_funcs: ['console.info'],
                  },
                },
              },
              mainThreadOptions: {
                minimizerOptions: {
                  compress: {
                    pure_funcs: ['NativeModules.call'],
                  },
                },
              },
              backgroundOptions: {
                minimizerOptions: {
                  compress: {
                    pure_funcs: ['lynx.registerDataProcessors'],
                  },
                },
              },
            },
          },
          environments: {
            lynx: {},
          },
          plugins: [pluginReactLynx()],
        },
      })

      try {
        await rsbuild.build()
      } catch (_error) {
        expect.fail('build should succeed')
      }

      const mainThreadPath = path.join(
        rsbuild.context.distPath,
        '.lynx',
        entryName,
        'main-thread.js',
      )
      const backgroundPath = path.join(
        rsbuild.context.distPath,
        '.lynx',
        entryName,
        'background.js',
      )

      if (!existsSync(mainThreadPath) || !existsSync(backgroundPath)) {
        expect.fail('expected main-thread and background outputs to exist')
      }

      const mainThreadCode = readFileSync(mainThreadPath, 'utf8')
      const backgroundCode = readFileSync(backgroundPath, 'utf8')

      expect(mainThreadCode).not.toContain('background-only')
      expect(mainThreadCode).toContain('main-thread-only')
      expect(mainThreadCode).not.toContain('default console.info')
      expect(mainThreadCode).toContain('default console.warn')

      expect(backgroundCode).toContain('background-only')
      expect(backgroundCode).not.toContain('main-thread-only')
      expect(backgroundCode).not.toContain('default console.info')
      expect(backgroundCode).toContain('default console.warn')
    })
  })

  test('default LynxTemplatePlugin options', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        plugins: [
          pluginReactLynx(),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    const templatePlugin = config?.plugins?.find((
      p,
    ): p is LynxTemplatePlugin => p?.constructor.name === 'LynxTemplatePlugin')

    expect(templatePlugin).toBeDefined()
    // @ts-expect-error private field
    expect(templatePlugin?.options).toMatchInlineSnapshot(`
      {
        "chunks": [
          "main__main-thread",
          "main",
        ],
        "cssPlugins": [],
        "customCSSInheritanceList": undefined,
        "debugInfoOutside": true,
        "defaultDisplayLinear": true,
        "dsl": "react_nodiff",
        "enableA11y": true,
        "enableAccessibilityElement": false,
        "enableCSSInheritance": false,
        "enableCSSInvalidation": true,
        "enableCSSSelector": true,
        "enableNewGesture": false,
        "enableRemoveCSSScope": true,
        "experimental_isLazyBundle": false,
        "filename": "main.lynx.bundle",
        "intermediate": ".lynx/main",
        "lazyBundleFetcher": "QueryComponent",
        "removeDescendantSelectorScope": true,
        "targetSdkVersion": "3.2",
      }
    `)
  })

  test.each([
    { callerName: 'rspeedy', expectedEntrySupport: true },
    { callerName: 'rslib', expectedEntrySupport: false },
  ])(
    'marks re-evaluation entry support only for applications: $callerName',
    async ({
      callerName,
      expectedEntrySupport,
    }) => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')
      const rsbuild = await createRspeedy({
        callerName,
        rspeedyConfig: {
          plugins: [
            pluginReactLynx({ experimental_reEvalJSOnReload: true }),
            pluginStubRspeedyAPI(),
          ],
        },
      })
      const [config] = await rsbuild.initConfigs()
      const wrapper = config?.plugins?.find(plugin =>
        plugin?.constructor.name === 'RuntimeWrapperWebpackPlugin'
      ) as unknown as { options: { experimental_reEvalJSOnReload: boolean } }
      const react = config?.plugins?.find(plugin =>
        plugin?.constructor.name === 'ReactWebpackPlugin'
      ) as unknown as { options: { experimental_reEvalJSOnReload: boolean } }

      expect(wrapper.options.experimental_reEvalJSOnReload).toBe(
        expectedEntrySupport,
      )
      expect(react.options.experimental_reEvalJSOnReload).toBe(true)
    },
  )

  test('targetSdkVersion', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        plugins: [
          pluginReactLynx({
            targetSdkVersion: '3.3',
          }),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    const templatePlugin = config?.plugins?.find((
      p,
    ): p is LynxTemplatePlugin => p?.constructor.name === 'LynxTemplatePlugin')

    expect(templatePlugin).toBeDefined()
    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(templatePlugin?.options.targetSdkVersion).toBe('3.3')
  })

  test('engineVersion', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        plugins: [
          pluginReactLynx({
            engineVersion: '3.3',
          }),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    const templatePlugin = config?.plugins?.find((
      p,
    ): p is LynxTemplatePlugin => p?.constructor.name === 'LynxTemplatePlugin')

    expect(templatePlugin).toBeDefined()
    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(templatePlugin?.options.targetSdkVersion).toBe('3.3')
  })

  test('targetSdkVersion and engineVersion', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        plugins: [
          pluginReactLynx({
            targetSdkVersion: '3.3',
            engineVersion: '3.4',
          }),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    const templatePlugin = config?.plugins?.find((
      p,
    ): p is LynxTemplatePlugin => p?.constructor.name === 'LynxTemplatePlugin')

    expect(templatePlugin).toBeDefined()
    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(templatePlugin?.options.targetSdkVersion).toBe('3.4')
  })

  test('element-template lazy bundle wires transformed lazy import to the ET lazy entry', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        plugins: [
          pluginReactLynx({
            experimental_isLazyBundle: true,
            experimental_useElementTemplate: true,
          }),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    expect(config?.resolve?.alias).toHaveProperty(
      '@lynx-js/react/experimental/lazy/import$',
      expect.stringContaining(
        '/packages/react/runtime/lazy/element-template-import.js'
          .replaceAll('/', path.sep),
      ),
    )
    expect(config?.resolve?.alias).toHaveProperty(
      '@lynx-js/react/element-template/experimental/lazy/import$',
      expect.stringContaining(
        '/packages/react/runtime/lazy/element-template-import.js'
          .replaceAll('/', path.sep),
      ),
    )
  })

  test.each([
    [false, true, '/packages/react/runtime/lib/element-template/index.js'],
    [true, false, '/packages/react/runtime/lib/index.js'],
  ])(
    'keeps pluginReactAlias synced when lynx.config overrides experimental_useElementTemplate (%s -> %s)',
    async (direct, late, expectedEntry) => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx({
              experimental_useElementTemplate: direct,
            }),
            {
              name: 'lynx:config',
              setup(api) {
                api.expose(Symbol.for('lynx.config'), {
                  config: {
                    experimental_useElementTemplate: late,
                  },
                })
              },
            } satisfies RsbuildPlugin,
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()

      expect(config?.resolve?.alias).toHaveProperty(
        '@lynx-js/react$',
        expect.stringContaining(expectedEntry.replaceAll('/', path.sep)),
      )
    },
  )
  ;['development', 'production'].forEach(mode => {
    test(`lazyBundle on ${mode} mode`, async () => {
      rstest.stubEnv('NODE_ENV', mode)

      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx({
              experimental_isLazyBundle: true,
            }),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      const [config] = await rsbuild.initConfigs()
      if (mode === 'development') {
        expect(config?.entry).toMatchInlineSnapshot(`
          {
            "main": {
              "filename": ".lynx/main/background.[contenthash:8].js",
              "import": [
                "@lynx-js/webpack-dev-transport/client",
                "@lynx-js/react/refresh",
                "@rspack/core/hot/dev-server",
                "./src/index.js",
              ],
              "layer": "react:background",
            },
            "main__main-thread": {
              "filename": ".lynx/main/main-thread.js",
              "import": [
                "<ROOT>/packages/webpack/css-extract-webpack-plugin/runtime/hotModuleReplacement.lepus.cjs",
                "./src/index.js",
              ],
              "layer": "react:main-thread",
            },
          }
        `)
      } else {
        expect(config?.entry).toMatchInlineSnapshot(`
          {
            "main": {
              "filename": ".lynx/main/background.[contenthash:8].js",
              "import": [
                "./src/index.js",
              ],
              "layer": "react:background",
            },
            "main__main-thread": {
              "filename": ".lynx/main/main-thread.js",
              "import": [
                "./src/index.js",
              ],
              "layer": "react:main-thread",
            },
          }
        `)
      }

      rstest.unstubAllEnvs()
    })
  })

  describe('Profile', () => {
    test('default', async () => {
      rstest.stubEnv('DEBUG', '')

      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
          ],
        },
      })

      const [config] = await rspeedy.initConfigs()

      const ReactLynxWebpackPlugin = config?.plugins?.find((
        p,
      ): p is ReactWebpackPlugin =>
        p?.constructor.name === 'ReactWebpackPlugin'
      )

      // @ts-expect-error private field
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      expect(ReactLynxWebpackPlugin?.options.profile).toBe(undefined)
    })

    test('with mode=development', async () => {
      rstest.stubEnv('DEBUG', '')

      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
          ],
          mode: 'development',
        },
      })

      const [config] = await rspeedy.initConfigs()

      const ReactLynxWebpackPlugin = config?.plugins?.find((
        p,
      ): p is ReactWebpackPlugin =>
        p?.constructor.name === 'ReactWebpackPlugin'
      )

      // @ts-expect-error private field
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      expect(ReactLynxWebpackPlugin?.options.profile).toBe(undefined)

      rstest.unstubAllEnvs()
    })

    test('with DEBUG', async () => {
      rstest.stubEnv('DEBUG', 'rspeedy')

      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
          ],
        },
      })

      const [config] = await rspeedy.initConfigs()

      const ReactLynxWebpackPlugin = config?.plugins?.find((
        p,
      ): p is ReactWebpackPlugin =>
        p?.constructor.name === 'ReactWebpackPlugin'
      )

      // @ts-expect-error private field
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      expect(ReactLynxWebpackPlugin?.options.profile).toBe(true)
    })

    test('with performance.profile: true', async () => {
      rstest.stubEnv('DEBUG', '')

      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          performance: {
            profile: true,
          },
          plugins: [
            pluginReactLynx(),
          ],
        },
      })

      const [config] = await rspeedy.initConfigs()

      const ReactLynxWebpackPlugin = config?.plugins?.find((
        p,
      ): p is ReactWebpackPlugin =>
        p?.constructor.name === 'ReactWebpackPlugin'
      )

      // @ts-expect-error private field
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      expect(ReactLynxWebpackPlugin?.options.profile).toBe(true)
    })

    test('with performance.profile: false', async () => {
      rstest.stubEnv('DEBUG', '')

      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          performance: {
            profile: false,
          },
          plugins: [
            pluginReactLynx(),
          ],
        },
      })

      const [config] = await rspeedy.initConfigs()

      const ReactLynxWebpackPlugin = config?.plugins?.find((
        p,
      ): p is ReactWebpackPlugin =>
        p?.constructor.name === 'ReactWebpackPlugin'
      )

      // @ts-expect-error private field
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      expect(ReactLynxWebpackPlugin?.options.profile).toBe(false)
    })

    test('with environments.lynx.performance.profile: true', async () => {
      rstest.stubEnv('DEBUG', 'rspeedy')

      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
          ],
          performance: {
            profile: true,
          },
        },
      })

      const [config] = await rspeedy.initConfigs()

      const ReactLynxWebpackPlugin = config?.plugins?.find((
        p,
      ): p is ReactWebpackPlugin =>
        p?.constructor.name === 'ReactWebpackPlugin'
      )
      // @ts-expect-error private field
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      expect(ReactLynxWebpackPlugin?.options?.profile).toBe(true)
    })

    test('with environments.lynx.performance.profile: false', async () => {
      rstest.stubEnv('DEBUG', 'rspeedy')

      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          plugins: [
            pluginReactLynx(),
          ],
          performance: {
            profile: false,
          },
        },
      })

      const [config] = await rspeedy.initConfigs()

      const ReactLynxWebpackPlugin = config?.plugins?.find((
        p,
      ): p is ReactWebpackPlugin =>
        p?.constructor.name === 'ReactWebpackPlugin'
      )

      // @ts-expect-error private field
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      expect(ReactLynxWebpackPlugin?.options?.profile).toBe(false)
    })
  })

  test('worklet runtime bindings resolve to the runtime-owned build output', () => {
    const require = createRequire(import.meta.url)

    expect(
      require.resolve('@lynx-js/react/worklet-runtime/bindings'),
    ).toContain(
      '/packages/react/runtime/lib/worklet-runtime/bindings/index.js'
        .replaceAll(
          '/',
          path.sep,
        ),
    )
  })

  describe('environment', () => {
    test('lynx environment', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          environments: { lynx: {} },
          plugins: [
            pluginReactLynx(),
          ],
        },
      })

      const configs = await rspeedy.initConfigs()

      expect(configs.length).toBe(1)

      expect(configs[0]!.name).toBe('lynx')
    })

    test('lynx variant environment', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          environments: {
            lynx: {},
            'lynx-foo': { output: { distPath: 'dist/foo' } },
          },
          plugins: [
            pluginReactLynx(),
          ],
        },
      })

      const configs = await rspeedy.initConfigs()

      expect(configs.length).toBe(2)

      expect(configs[0]!.name).toBe('lynx')
      expect(configs[1]!.name).toBe('lynx-foo')
      // only lynx output will be emitted to `.lynx`
      expect(
        (configs[1]?.entry as Record<string, Rspack.EntryDescription>)?.['main']
          ?.filename,
      ).toBe('.lynx/main/background.js')
    })

    test('web environment', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          environments: { web: {} },
          plugins: [
            pluginReactLynx(),
          ],
        },
      })

      const configs = await rspeedy.initConfigs()

      expect(configs.length).toBe(1)

      expect(configs[0]!.name).toBe('web')
    })

    test('web variant environment', async () => {
      const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

      const rspeedy = await createRspeedy({
        rspeedyConfig: {
          environments: {
            web: {},
            'web-foo': { output: { distPath: 'dist/foo' } },
          },
          plugins: [
            pluginReactLynx(),
          ],
        },
      })

      const configs = await rspeedy.initConfigs()

      expect(configs.length).toBe(2)

      expect(configs[0]!.name).toBe('web')
      expect(configs[1]!.name).toBe('web-foo')

      expect(
        (configs[0]?.entry as Record<string, Rspack.EntryDescription>)?.['main']
          ?.filename,
      ).toBe('main/background.js')
      expect(
        (configs[1]?.entry as Record<string, Rspack.EntryDescription>)?.['main']
          ?.filename,
      ).toBe('main/background.js')
    })
  })

  describe('callerName: rstest', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRsbuild({
      cwd: path.dirname(fileURLToPath(import.meta.url)),
      rsbuildConfig: {
        plugins: [
          pluginReactLynx(),
        ],
      },
      callerName: 'rstest',
    })
    const [config] = await rsbuild.initConfigs()
    interface Rule {
      test?: RegExp
      use?: Array<{ loader: string }>
      oneOf?: Rule[]
      [key: string]: unknown
    }

    const rules = config?.module?.rules as Rule[] | undefined
    const getLoaderBranches = (rule: Rule): string[][] => {
      const loaderBranch = rule.use?.map((u: { loader: string }) => u.loader)
        ?? []
      const oneOfBranches = rule.oneOf?.flatMap(rule => getLoaderBranches(rule))
        ?? []

      return oneOfBranches.length > 0
        ? [
          ...loaderBranch.length > 0 ? [loaderBranch] : [],
          ...oneOfBranches,
        ]
        : [loaderBranch]
    }

    test('css rules should be rsbuild default', () => {
      expect(
        rules?.filter((rule: Rule) =>
          rule
          && typeof rule === 'object'
          && rule.test
          && rule.test.toString() === (/\.css$/).toString()
        ).flatMap(rule => getLoaderBranches(rule)).filter(branch =>
          branch.length > 0
        ),
      ).toMatchInlineSnapshot(`
        [
          [
            "<PNPM_INNER>/@rsbuild/core/dist/cssUrlLoader.mjs",
            "<PNPM_INNER>/@rsbuild/core/compiled/css-loader/index.js",
            "builtin:lightningcss-loader",
          ],
          [
            "<PNPM_INNER>/@rsbuild/core/compiled/css-loader/index.js",
            "builtin:lightningcss-loader",
          ],
          [
            "<PNPM_INNER>/@rspack/core/dist/cssExtractLoader.js",
            "<PNPM_INNER>/@rsbuild/core/compiled/css-loader/index.js",
            "builtin:lightningcss-loader",
          ],
        ]
      `)
    })
    test('js loaders should be testing loaders', () => {
      expect(
        rules?.filter((rule: Rule) =>
          rule
          && typeof rule === 'object'
          && rule.test
          && rule.test.toString()
            === (/\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$/).toString()
        ).flatMap(rule => getLoaderBranches(rule)).filter(branch =>
          branch.length > 0
        ),
      ).toMatchInlineSnapshot(`
        [
          [
            "<PNPM_INNER>/@rsbuild/core/dist/workerLoader.mjs",
          ],
          [
            "builtin:swc-loader",
            "<ROOT>/packages/webpack/react-webpack-plugin/lib/loaders/testing.js",
          ],
        ]
      `)
    })
  })
})

describe('MPA Config', () => {
  test('entries', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        environments: { lynx: {} },
        source: {
          entry: {
            foo: './foo/index.js',
            bar: './bar/index.jsx',
          },
        },
        plugins: [
          pluginReactLynx(),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    const templatePlugins = config?.plugins?.filter((
      p,
    ): p is LynxTemplatePlugin => p?.constructor.name === 'LynxTemplatePlugin')

    expect(templatePlugins).toHaveLength(2)
    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access
    expect(templatePlugins.map(i => i.options.filename)).toMatchInlineSnapshot(`
      [
        "foo.lynx.bundle",
        "bar.lynx.bundle",
      ]
    `)

    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access
    expect(templatePlugins.map(i => i.options.chunks)).toMatchInlineSnapshot(`
      [
        [
          "foo__main-thread",
          "foo",
        ],
        [
          "bar__main-thread",
          "bar",
        ],
      ]
    `)

    const reactWebpackPlugin = config?.plugins?.find((
      p,
    ): p is ReactWebpackPlugin => p?.constructor.name === 'ReactWebpackPlugin')

    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(reactWebpackPlugin.options.mainThreadChunks).toMatchInlineSnapshot(`
      [
        ".lynx/foo/main-thread.js",
        ".lynx/bar/main-thread.js",
      ]
    `)
  })

  test('entry[]', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        environments: { lynx: {} },
        source: {
          entry: {
            foo: {
              import: './foo/index.jsx',
            },
            bar: ['./bar/index.jsx', './common.js'],
          },
        },
        plugins: [
          pluginReactLynx(),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    const templatePlugins = config?.plugins?.filter((
      p,
    ): p is LynxTemplatePlugin => p?.constructor.name === 'LynxTemplatePlugin')

    expect(templatePlugins).toHaveLength(2)
    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access
    expect(templatePlugins.map(i => i.options.filename)).toMatchInlineSnapshot(`
      [
        "foo.lynx.bundle",
        "bar.lynx.bundle",
      ]
    `)

    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access
    expect(templatePlugins.map(i => i.options.chunks)).toMatchInlineSnapshot(`
      [
        [
          "foo__main-thread",
          "foo",
        ],
        [
          "bar__main-thread",
          "bar",
        ],
      ]
    `)

    const reactWebpackPlugin = config?.plugins?.find((
      p,
    ): p is ReactWebpackPlugin => p?.constructor.name === 'ReactWebpackPlugin')

    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(reactWebpackPlugin.options.mainThreadChunks).toMatchInlineSnapshot(`
      [
        ".lynx/foo/main-thread.js",
        ".lynx/bar/main-thread.js",
      ]
    `)
  })

  test('entry[] with environment.web', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        environments: { web: {} },
        source: {
          entry: {
            foo: {
              import: './foo/index.jsx',
            },
            bar: ['./bar/index.jsx', './common.js'],
          },
        },
        plugins: [
          pluginReactLynx(),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    const templatePlugins = config?.plugins?.filter((
      p,
    ): p is LynxTemplatePlugin => p?.constructor.name === 'LynxTemplatePlugin')

    expect(templatePlugins).toHaveLength(2)

    const reactWebpackPlugin = config?.plugins?.find((
      p,
    ): p is ReactWebpackPlugin => p?.constructor.name === 'ReactWebpackPlugin')

    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(reactWebpackPlugin.options.mainThreadChunks).toMatchInlineSnapshot(`
      [
        "foo/main-thread.js",
        "bar/main-thread.js",
      ]
    `)
  })

  test('entry.import', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        environments: { lynx: {} },
        source: {
          entry: {
            foo: {
              import: './foo/index.jsx',
            },
            bar: './bar/index.jsx',
          },
        },
        plugins: [
          pluginReactLynx(),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    const templatePlugins = config?.plugins?.filter((
      p,
    ): p is LynxTemplatePlugin => p?.constructor.name === 'LynxTemplatePlugin')

    expect(templatePlugins).toHaveLength(2)
    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access
    expect(templatePlugins.map(i => i.options.filename)).toMatchInlineSnapshot(`
      [
        "foo.lynx.bundle",
        "bar.lynx.bundle",
      ]
    `)

    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access
    expect(templatePlugins.map(i => i.options.chunks)).toMatchInlineSnapshot(`
      [
        [
          "foo__main-thread",
          "foo",
        ],
        [
          "bar__main-thread",
          "bar",
        ],
      ]
    `)

    const reactWebpackPlugin = config?.plugins?.find((
      p,
    ): p is ReactWebpackPlugin => p?.constructor.name === 'ReactWebpackPlugin')

    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(reactWebpackPlugin.options.mainThreadChunks).toMatchInlineSnapshot(`
      [
        ".lynx/foo/main-thread.js",
        ".lynx/bar/main-thread.js",
      ]
    `)
  })

  test('entry.import[]', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        environments: { lynx: {} },
        source: {
          entry: {
            foo: {
              import: ['./foo/index.jsx', './common.js'],
            },
            bar: './bar/index.jsx',
          },
        },
        plugins: [
          pluginReactLynx(),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    const templatePlugins = config?.plugins?.filter((
      p,
    ): p is LynxTemplatePlugin => p?.constructor.name === 'LynxTemplatePlugin')

    expect(templatePlugins).toHaveLength(2)
    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access
    expect(templatePlugins.map(i => i.options.filename)).toMatchInlineSnapshot(`
      [
        "foo.lynx.bundle",
        "bar.lynx.bundle",
      ]
    `)

    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access
    expect(templatePlugins.map(i => i.options.chunks)).toMatchInlineSnapshot(`
      [
        [
          "foo__main-thread",
          "foo",
        ],
        [
          "bar__main-thread",
          "bar",
        ],
      ]
    `)

    const reactWebpackPlugin = config?.plugins?.find((
      p,
    ): p is ReactWebpackPlugin => p?.constructor.name === 'ReactWebpackPlugin')

    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(reactWebpackPlugin.options.mainThreadChunks).toMatchInlineSnapshot(`
      [
        ".lynx/foo/main-thread.js",
        ".lynx/bar/main-thread.js",
      ]
    `)
  })

  test('entry.dependsOn', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        environments: { lynx: {} },
        source: {
          entry: {
            foo: {
              import: './foo/index.jsx',
              dependOn: 'bar',
            },
            bar: './bar/index.jsx',
          },
        },
        plugins: [
          pluginReactLynx(),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    const templatePlugins = config?.plugins?.filter((
      p,
    ): p is LynxTemplatePlugin => p?.constructor.name === 'LynxTemplatePlugin')

    expect(templatePlugins).toHaveLength(2)
    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access
    expect(templatePlugins.map(i => i.options.filename)).toMatchInlineSnapshot(`
      [
        "foo.lynx.bundle",
        "bar.lynx.bundle",
      ]
    `)

    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access
    expect(templatePlugins.map(i => i.options.chunks)).toMatchInlineSnapshot(`
      [
        [
          "foo__main-thread",
          "foo",
        ],
        [
          "bar__main-thread",
          "bar",
        ],
      ]
    `)

    const reactWebpackPlugin = config?.plugins?.find((
      p,
    ): p is ReactWebpackPlugin => p?.constructor.name === 'ReactWebpackPlugin')

    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(reactWebpackPlugin.options.mainThreadChunks).toMatchInlineSnapshot(`
      [
        ".lynx/foo/main-thread.js",
        ".lynx/bar/main-thread.js",
      ]
    `)
  })

  test('entry.dependsOn[]', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        environments: { lynx: {} },
        source: {
          entry: {
            foo: {
              import: './foo/index.jsx',
              dependOn: ['baz', 'bar'],
            },
            bar: './bar/index.jsx',
            baz: './baz/index.jsx',
          },
        },
        plugins: [
          pluginReactLynx(),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    const templatePlugins = config?.plugins?.filter((
      p,
    ): p is LynxTemplatePlugin => p?.constructor.name === 'LynxTemplatePlugin')

    expect(templatePlugins).toHaveLength(3)
    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access
    expect(templatePlugins.map(i => i.options.filename)).toMatchInlineSnapshot(`
      [
        "foo.lynx.bundle",
        "bar.lynx.bundle",
        "baz.lynx.bundle",
      ]
    `)

    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access
    expect(templatePlugins.map(i => i.options.chunks)).toMatchInlineSnapshot(`
      [
        [
          "foo__main-thread",
          "foo",
        ],
        [
          "bar__main-thread",
          "bar",
        ],
        [
          "baz__main-thread",
          "baz",
        ],
      ]
    `)

    const reactWebpackPlugin = config?.plugins?.find((
      p,
    ): p is ReactWebpackPlugin => p?.constructor.name === 'ReactWebpackPlugin')

    // @ts-expect-error private field
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(reactWebpackPlugin.options.mainThreadChunks).toMatchInlineSnapshot(`
      [
        ".lynx/foo/main-thread.js",
        ".lynx/bar/main-thread.js",
        ".lynx/baz/main-thread.js",
      ]
    `)
  })

  test('default value of resolve.dedupe', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rspeedy = await createRspeedy({
      rspeedyConfig: {
        plugins: [
          pluginReactLynx(),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    await rspeedy.initConfigs()
    const rsbuildConfig = rspeedy.getNormalizedConfig()

    expect(rsbuildConfig.resolve?.dedupe).toMatchInlineSnapshot(`
      [
        "react-compiler-runtime",
      ]
    `)
  })
})
