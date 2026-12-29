// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { mkdtemp, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, rstest, test } from '@rstest/core'

import { pluginLynx } from '@lynx-js/rsbuild-plugin'
import { WebEncodePlugin } from '@lynx-js/template-webpack-plugin'
import type { LynxTemplatePlugin } from '@lynx-js/template-webpack-plugin'

import { createStubRspeedy as createRspeedy } from './createRspeedy.js'
import { pluginStubRspeedyAPI } from './stub-rspeedy-api.plugin.js'

/** Reads the lepus code section of a web bundle. */
function readLepusCode(bundle: Buffer): Record<string, string> {
  const LEPUS_CODE = 3
  // The sections follow the 8 bytes of the magic header and the version.
  let offset = 12
  while (bundle.readUInt32LE(offset) !== LEPUS_CODE) {
    offset += 8 + bundle.readUInt32LE(offset + 4)
  }
  offset += 8
  const readString = () => {
    const start = offset + 4
    offset = start + bundle.readUInt32LE(offset)
    return bundle.toString('utf-8', start, offset)
  }
  const chunks: Record<string, string> = {}
  let count = bundle.readUInt32LE(offset)
  offset += 4
  for (; count > 0; count--) {
    const name = readString()
    chunks[name] = readString()
  }
  return chunks
}

describe('Web', () => {
  test('should not have template plugin for web', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        environments: {
          web: {},
        },
        plugins: [
          pluginReactLynx(),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    expect(config).not.toBe(undefined)

    expect(
      config?.plugins?.some(p => p?.constructor.name === 'LynxEncodePlugin'),
    ).toBeFalsy()
  })

  test('should not have runtime wrapper plugin for web', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        environments: {
          web: {},
        },
        plugins: [
          pluginReactLynx(),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [config] = await rsbuild.initConfigs()

    expect(config).not.toBe(undefined)

    expect(
      config?.plugins?.some(p =>
        p?.constructor.name === 'RuntimeWrapperWebpackPlugin'
      ),
    ).toBeFalsy()
  })

  test('should have template plugin for lynx but not for web', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        environments: {
          lynx: {
            source: {
              entry: { main: 'index.js' },
            },
          },
          web: {},
        },
        plugins: [
          pluginReactLynx(),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [lynxConfig, webConfig] = await rsbuild.initConfigs()

    expect(lynxConfig).not.toBe(undefined)
    expect(webConfig).not.toBe(undefined)

    expect(
      lynxConfig?.plugins?.some(p =>
        p?.constructor.name === 'LynxTemplatePlugin'
      ),
    ).toBeTruthy()

    expect(
      webConfig?.plugins?.some(p =>
        p?.constructor.name === 'LynxTemplatePlugin'
      ),
    ).toBeTruthy()

    expect(
      lynxConfig?.plugins?.some(p =>
        p?.constructor.name === 'LynxEncodePlugin'
      ),
    ).toBeTruthy()

    expect(
      webConfig?.plugins?.some(p => p?.constructor.name === 'LynxEncodePlugin'),
    ).toBeFalsy()
  })

  test('should have web plugin for web but not for lynx and others', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        environments: {
          lynx: {
            source: {
              entry: { main: 'index.js' },
            },
          },
          web: {},
          prefetch: {},
        },
        plugins: [
          pluginReactLynx(),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    const [lynxConfig, webConfig, prefetchConfig] = await rsbuild.initConfigs()

    expect(lynxConfig).not.toBe(undefined)
    expect(webConfig).not.toBe(undefined)

    expect(
      lynxConfig?.plugins?.some(p =>
        p?.constructor.name === WebEncodePlugin.name
      ),
    ).toBeFalsy()

    expect(
      webConfig?.plugins?.some(p =>
        p?.constructor.name === WebEncodePlugin.name
      ),
    ).toBeTruthy()

    expect(
      prefetchConfig?.plugins?.some(p =>
        p?.constructor.name === WebEncodePlugin.name
      ),
    ).toBeFalsy()
  })

  test('all-in-one-public-path-not-auto', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const tmp = await mkdtemp(path.join(tmpdir(), 'rspeedy-react-test-web-'))

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        source: {
          entry: {
            main: fileURLToPath(
              new URL('./fixtures/basic.tsx', import.meta.url),
            ),
          },
        },
        output: {
          // Isolate the dist root so this build cannot race other tests in
          // this package writing to the default `test/dist/` directory.
          distPath: { root: tmp },
        },
        tools: {
          swc(config) {
            delete config.env
            return config
          },
        },
        environments: {
          web: {},
        },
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
    await rsbuild.build()
    const { web: config } = rsbuild.getNormalizedConfig().environments
    expect(
      typeof config?.tools.rspack === 'object'
        && !Array.isArray(config?.tools.rspack)
        ? config.tools.rspack.output?.publicPath
        : undefined,
    ).not.toBe('auto')
  })

  test.each(['development', 'production'] as const)(
    'lazy bundle for `lynx.fetchBundle` carries its main thread code as lepus code (%s)',
    async (mode) => {
      rstest.stubEnv('NODE_ENV', mode)
      const { pluginReactLynx } = await import('@lynx-js/react-rsbuild-plugin')

      const tmp = await mkdtemp(path.join(tmpdir(), 'rspeedy-react-test-web-'))

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          mode,
          source: {
            entry: {
              main: fileURLToPath(
                new URL(
                  './fixtures/lazy-shared-entry/index.tsx',
                  import.meta.url,
                ),
              ),
            },
          },
          output: { distPath: { root: tmp } },
          environments: { web: {} },
          plugins: [pluginReactLynx({ engineVersion: '3.9' })],
        },
      })
      const result = await rsbuild.build()
      await result.close()
      rstest.unstubAllEnvs()

      const root = path.join(tmp, 'lazy-bundle')
      const files = await readdir(root)
      const bundles = files.filter(file => file.endsWith('.bundle'))
      expect(bundles.length).toBeGreaterThan(0)
      for (const bundle of bundles) {
        const lepusCode = readLepusCode(await readFile(path.join(root, bundle)))
        expect(Object.keys(lepusCode)).toStrictEqual(['main-thread'])
        // `@lynx-js/web-core` recognizes the section by this start.
        expect(lepusCode['main-thread']).toMatch(
          /^\(function \(globDynamicComponentEntry\) \{/,
        )
      }
    },
  )

  test('should have two bundle for lynx and web', async () => {
    const { pluginReactLynx } = await import('../src/pluginReactLynx.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        source: {
          entry: {
            main: fileURLToPath(
              new URL('./fixtures/basic.tsx', import.meta.url),
            ),
          },
        },
        tools: {
          swc(config) {
            delete config.env
            return config
          },
        },
        environments: {
          web: {},
          lynx: {},
        },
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

    const [webConfig, lynxConfig] = await rsbuild.initConfigs()

    expect(
      webConfig?.plugins?.find((
        p,
      ): p is LynxTemplatePlugin => p?.constructor.name === 'LynxTemplatePlugin' // @ts-expect-error private field
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      )?.options?.filename,
    ).toMatchInlineSnapshot('"main.web.bundle"')
    expect(
      lynxConfig?.plugins?.find((
        p,
      ): p is LynxTemplatePlugin => p?.constructor.name === 'LynxTemplatePlugin' // @ts-expect-error private field
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      )?.options?.filename,
    ).toMatchInlineSnapshot('"main.lynx.bundle"')
  })

  test('plugins with multiple environments', async () => {
    rstest.stubEnv('NODE_ENV', 'development')
    const { pluginReactLynx } = await import('../src/index.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        environments: {
          lynx: {
            plugins: [
              pluginReactLynx(),
            ],
          },
          web: {
            plugins: [
              pluginReactLynx(),
            ],
          },
        },
      },
      // eslint-disable-next-line n/no-unsupported-features/node-builtins
      cwd: import.meta.dirname,
    })

    const [lynxConfig, webConfig] = await rsbuild.initConfigs()

    if (!lynxConfig?.resolve?.alias) {
      expect.fail('lynxConfig should have config.resolve.alias')
    }

    if (!webConfig?.resolve?.alias) {
      expect.fail('webConfig should have config.resolve.alias')
    }

    expect(lynxConfig.resolve.alias).toHaveProperty(
      '@lynx-js/react$',
      expect.stringContaining(
        '/packages/react/runtime/lib/index.js'.replaceAll('/', path.sep),
      ),
    )

    expect(webConfig.resolve.alias).toHaveProperty(
      '@lynx-js/react/internal$',
      expect.stringContaining(
        '/packages/react/runtime/lib/internal.js'.replaceAll('/', path.sep),
      ),
    )
  })

  test('the bundle filename can differ per environment', async () => {
    rstest.stubEnv('NODE_ENV', 'development')
    const { pluginReactLynx } = await import('../src/index.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        environments: { lynx: {}, web: {} },
        plugins: [
          ...pluginLynx({
            output: {
              filename: {
                bundle: ({ entryName, platform }) =>
                  `${entryName ?? '[name]'}.for-${platform}.bundle`,
              },
            },
          }),
          pluginReactLynx(),
        ],
      },
      // eslint-disable-next-line n/no-unsupported-features/node-builtins
      cwd: import.meta.dirname,
    })

    const [lynxConfig, webConfig] = await rsbuild.initConfigs()

    expect(
      lynxConfig?.plugins?.find((
        p,
      ): p is LynxTemplatePlugin => p?.constructor.name === 'LynxTemplatePlugin' // @ts-expect-error private field
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      )?.options?.filename,
    ).toMatchInlineSnapshot(`"main.for-lynx.bundle"`)
    expect(
      webConfig?.plugins?.find((
        p,
      ): p is LynxTemplatePlugin => p?.constructor.name === 'LynxTemplatePlugin' // @ts-expect-error private field
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      )?.options?.filename,
    ).toMatchInlineSnapshot(`"main.for-web.bundle"`)
  })

  test('keeps the engine options of a `pluginLynx` an environment registers', async () => {
    rstest.stubEnv('NODE_ENV', 'development')
    const { pluginReactLynx } = await import('../src/index.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        environments: {
          lynx: {
            plugins: [
              ...pluginLynx({
                output: { filename: { bundle: '[name].configured.bundle' } },
              }),
              pluginReactLynx(),
            ],
          },
        },
      },
      // eslint-disable-next-line n/no-unsupported-features/node-builtins
      cwd: import.meta.dirname,
    })

    const [config] = await rsbuild.initConfigs()

    expect(
      config?.plugins?.find((
        p,
      ): p is LynxTemplatePlugin => p?.constructor.name === 'LynxTemplatePlugin' // @ts-expect-error private field
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      )?.options?.filename,
    ).toMatchInlineSnapshot(`"main.configured.bundle"`)
  })

  // TODO: stack overflow, should be fixed in the later PRs
  test.skip('alias with plugins + environments', async () => {
    rstest.stubEnv('NODE_ENV', 'development')
    const { pluginReactLynx } = await import('../src/index.js')

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        environments: {
          lynx: {
            plugins: [
              pluginReactLynx(),
            ],
          },
          web: {},
        },
        plugins: [
          pluginReactLynx(),
        ],
      },
      // eslint-disable-next-line n/no-unsupported-features/node-builtins
      cwd: import.meta.dirname,
    })

    const [lynxConfig, webConfig] = await rsbuild.initConfigs()

    if (!lynxConfig?.resolve?.alias) {
      expect.fail('lynxConfig should have config.resolve.alias')
    }

    if (!webConfig?.resolve?.alias) {
      expect.fail('webConfig should have config.resolve.alias')
    }

    expect(lynxConfig.resolve.alias).toHaveProperty(
      '@lynx-js/react$',
      expect.stringContaining(
        '/packages/react/runtime/lib/index.js'.replaceAll('/', path.sep),
      ),
    )

    expect(webConfig.resolve.alias).toHaveProperty(
      '@lynx-js/react$',
      expect.stringContaining(
        '/packages/react/runtime/lib/index.js'.replaceAll('/', path.sep),
      ),
    )
  })
})
