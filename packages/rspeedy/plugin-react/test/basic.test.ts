// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path, { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { Rspack } from '@rsbuild/core'
import { describe, expect, rstest, test } from '@rstest/core'

import { createStubRspeedy as createRspeedy } from './createRspeedy.js'
import { pluginStubRspeedyAPI } from './stub-rspeedy-api.plugin.js'

rstest
  .stubEnv('USE_RSPACK', 'true')
  .stubEnv('NODE_ENV', 'development')

function createChunkResourceCollector() {
  const mainThreadResources = new Set<string>()
  const backgroundResources = new Set<string>()
  const plugin: Rspack.RspackPluginInstance = {
    name: 'collectChunkResources',
    apply(compiler) {
      compiler.hooks.thisCompilation.tap(
        'collectChunkResources',
        (compilation) => {
          compilation.hooks.processAssets.tap(
            'collectChunkResources',
            () => {
              const visit = (mod: unknown, target: Set<string>) => {
                if (!mod || typeof mod !== 'object') {
                  return
                }
                const record = mod as {
                  resource?: string
                  nameForCondition?: () => string | null | undefined
                  modules?: Iterable<unknown>
                }
                const resource = record.resource
                  ?? record.nameForCondition?.()
                if (resource) {
                  target.add(resource.replaceAll(path.sep, '/'))
                }
                if (record.modules) {
                  for (const nested of record.modules) {
                    visit(nested, target)
                  }
                }
              }

              for (const chunk of compilation.chunks) {
                const target = chunk.name?.includes('main-thread')
                  ? mainThreadResources
                  : backgroundResources
                for (
                  const mod of compilation.chunkGraph.getChunkModulesIterable(
                    chunk,
                  )
                ) {
                  visit(mod, target)
                }
              }
            },
          )
        },
      )
    },
  }
  return { mainThreadResources, backgroundResources, plugin }
}

describe('ReactLynx rsbuild', () => {
  test('basic usage', async () => {
    // TODO(react-refresh): support refresh
    rstest.stubEnv('NODE_ENV', 'production')
    const { pluginReactLynx } = await import('../src/index.js')

    const tmp = await mkdtemp(path.join(tmpdir(), 'rspeedy-react-test-basic-'))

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
          rspack: {
            context: dirname(fileURLToPath(import.meta.url)),
            resolve: {
              extensionAlias: {
                '.js': ['.ts', '.js'],
                '.jsx': ['.tsx', '.jsx'],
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

    await rsbuild.build()

    const intermediateDir = path.join(tmp, '.lynx/main')
    const mainThreadJs = await readFile(
      path.join(intermediateDir, 'main-thread.js'),
      'utf8',
    )
    const intermediateFiles = await readdir(intermediateDir)
    const backgroundFile = intermediateFiles.find((name) =>
      /^background(?:\.[^.]+)?\.js$/.test(name)
    )
    expect(backgroundFile).toBeDefined()
    const backgroundJs = await readFile(
      path.join(intermediateDir, backgroundFile!),
      'utf8',
    )
    expect(backgroundJs).toContain('BackgroundSnapshot not found:')
    expect(backgroundJs).toContain('Invalid ctx format:')
    expect(mainThreadJs).not.toContain('BackgroundSnapshot not found:')
    expect(mainThreadJs).not.toContain('Invalid ctx format:')
  })

  test.each([
    { profile: false },
    { profile: true },
  ])(
    'basic usage with Element Template enabled (profile=$profile)',
    async ({ profile }) => {
      rstest.stubEnv('NODE_ENV', 'production')
      const { pluginReactLynx } = await import('../src/index.js')

      const tmp = await mkdtemp(
        path.join(tmpdir(), 'rspeedy-react-test-element-template-'),
      )
      const {
        mainThreadResources,
        backgroundResources,
        plugin: collectChunkResources,
      } = createChunkResourceCollector()

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          source: {
            entry: {
              main: fileURLToPath(
                new URL(
                  './fixtures/run-on-main-thread.tsx',
                  import.meta.url,
                ),
              ),
            },
          },
          output: {
            // Isolate the dist root so this build cannot race other tests in
            // this package writing to the default `test/dist/` directory.
            distPath: { root: tmp },
          },
          performance: {
            profile,
          },
          tools: {
            rspack: {
              context: dirname(fileURLToPath(import.meta.url)),
              resolve: {
                extensionAlias: {
                  '.js': ['.ts', '.js'],
                  '.jsx': ['.tsx', '.jsx'],
                },
              },
              plugins: [collectChunkResources],
            },
          },
          plugins: [
            pluginReactLynx({
              experimental_useElementTemplate: true,
            }),
            pluginStubRspeedyAPI(),
          ],
        },
      })

      await rsbuild.build()

      const mainThread = [...mainThreadResources]
      const background = [...backgroundResources]

      expect(
        mainThread.some(resource =>
          resource.endsWith(
            '/packages/react/runtime/lib/element-template/native/index.js',
          )
        ),
      ).toBe(true)
      expect(
        background.some(resource =>
          resource.endsWith(
            '/packages/react/runtime/lib/element-template/background/instance.js',
          )
        ),
      ).toBe(true)

      for (
        const forbiddenSuffix of [
          '/packages/react/runtime/lib/element-template/background/instance.js',
          '/packages/react/runtime/lib/element-template/background/commit-hook.js',
          '/packages/react/runtime/lib/element-template/background/render-scope.js',
          '/packages/react/runtime/lib/element-template/background/manager.js',
          '/packages/react/runtime/lib/element-template/background/attr-slots.js',
        ]
      ) {
        expect(
          mainThread.some(resource => resource.endsWith(forbiddenSuffix)),
        ).toBe(false)
      }
    },
  )

  test('Snapshot main-thread runOnMainThread module drops backgroundSnapshot dependency', async () => {
    rstest.stubEnv('NODE_ENV', 'production')
    const { pluginReactLynx } = await import('../src/index.js')

    const tmp = await mkdtemp(
      path.join(tmpdir(), 'rspeedy-react-test-snapshot-run-on-mt-'),
    )
    let sawMainThreadRunOnMainThread = false
    const mainThreadRunOnMainThreadDeps = new Set<string>()
    const backgroundRunOnMainThreadDeps = new Set<string>()

    const inspectRunOnMainThreadDeps: Rspack.RspackPluginInstance = {
      name: 'inspectRunOnMainThreadDeps',
      apply(compiler) {
        compiler.hooks.thisCompilation.tap(
          'inspectRunOnMainThreadDeps',
          (compilation) => {
            compilation.hooks.finishModules.tap(
              'inspectRunOnMainThreadDeps',
              (modules) => {
                for (const mod of modules) {
                  const record = mod as {
                    resource?: string
                    layer?: string | null
                  }
                  const resource = record.resource?.replaceAll(path.sep, '/')
                  if (
                    !resource?.endsWith(
                      '/packages/react/runtime/lib/snapshot/worklet/call/runOnMainThread.js',
                    )
                  ) {
                    continue
                  }
                  const isMainThread = record.layer?.includes('main-thread')
                  if (isMainThread) {
                    sawMainThreadRunOnMainThread = true
                  }
                  const target = isMainThread
                    ? mainThreadRunOnMainThreadDeps
                    : backgroundRunOnMainThreadDeps
                  for (
                    const conn of compilation.moduleGraph
                      .getOutgoingConnections(mod)
                  ) {
                    const depResource = (conn.module as {
                      resource?: string
                    } | null)?.resource?.replaceAll(path.sep, '/')
                    if (depResource) {
                      target.add(depResource)
                    }
                  }
                }
              },
            )
          },
        )
      },
    }

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        source: {
          entry: {
            main: fileURLToPath(
              new URL(
                './fixtures/run-on-main-thread.tsx',
                import.meta.url,
              ),
            ),
          },
        },
        output: {
          distPath: { root: tmp },
        },
        tools: {
          rspack: {
            context: dirname(fileURLToPath(import.meta.url)),
            resolve: {
              extensionAlias: {
                '.js': ['.ts', '.js'],
                '.jsx': ['.tsx', '.jsx'],
              },
            },
            plugins: [inspectRunOnMainThreadDeps],
          },
        },
        plugins: [
          pluginReactLynx(),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    await rsbuild.build()

    expect(sawMainThreadRunOnMainThread).toBe(true)
    expect(
      [...backgroundRunOnMainThreadDeps].some(dep =>
        dep.endsWith(
          '/packages/react/runtime/lib/snapshot/snapshot/backgroundSnapshot.js',
        )
      ),
    ).toBe(true)
    expect(
      [...mainThreadRunOnMainThreadDeps].some(dep =>
        dep.endsWith(
          '/packages/react/runtime/lib/snapshot/snapshot/backgroundSnapshot.js',
        )
      ),
    ).toBe(false)
    expect(
      [...mainThreadRunOnMainThreadDeps].some(dep =>
        dep.endsWith(
          '/packages/react/runtime/lib/snapshot/lifecycle/isRendering.js',
        )
      ),
    ).toBe(false)
  })

  test('Element Template dynamic import build resolves the ET lazy import entry', async () => {
    rstest.stubEnv('NODE_ENV', 'production')
    const { pluginReactLynx } = await import('../src/index.js')

    const tmp = await mkdtemp(
      path.join(tmpdir(), 'rspeedy-react-test-et-dynamic-import-'),
    )
    const resolvedResources = new Set<string>()

    const collectResolvedResources: Rspack.RspackPluginInstance = {
      name: 'collectResolvedResources',
      apply(compiler) {
        compiler.hooks.compilation.tap(
          'collectResolvedResources',
          (compilation) => {
            compilation.hooks.finishModules.tap(
              'collectResolvedResources',
              (modules) => {
                for (const module of modules) {
                  const resource = (module as {
                    resource?: string
                    nameForCondition?: () => string | null | undefined
                  }).resource
                    ?? (module as {
                      nameForCondition?: () => string | null | undefined
                    }).nameForCondition?.()
                  if (resource) {
                    resolvedResources.add(resource.replaceAll(path.sep, '/'))
                  }
                }
              },
            )
          },
        )
      },
    }

    const rsbuild = await createRspeedy({
      rspeedyConfig: {
        source: {
          entry: {
            main: fileURLToPath(
              new URL(
                './fixtures/element-template-dynamic-import.tsx',
                import.meta.url,
              ),
            ),
          },
        },
        output: {
          distPath: { root: tmp },
        },
        tools: {
          rspack: {
            context: dirname(fileURLToPath(import.meta.url)),
            resolve: {
              extensionAlias: {
                '.js': ['.ts', '.js'],
                '.jsx': ['.tsx', '.jsx'],
              },
            },
            plugins: [collectResolvedResources],
          },
        },
        plugins: [
          pluginReactLynx({
            experimental_useElementTemplate: true,
          }),
          pluginStubRspeedyAPI(),
        ],
      },
    })

    await rsbuild.build()

    const resolved = [...resolvedResources]
    expect(
      resolved.some(resource =>
        resource.endsWith(
          '/packages/react/runtime/lazy/element-template-import.js',
        )
      ),
    ).toBe(true)
    expect(
      resolved.some(resource =>
        resource.endsWith('/packages/react/runtime/lazy/import.js')
      ),
    ).toBe(false)
  })

  test('special var name', async () => {
    const { pluginReactLynx } = await import('../src/index.js')
    rstest.stubEnv('NODE_ENV', 'production')

    const tmp = await mkdtemp(path.join(tmpdir(), 'rspeedy-react-test'))

    const rspeedy = await createRspeedy({
      rspeedyConfig: {
        source: {
          entry: {
            main: fileURLToPath(
              new URL(
                './fixtures/special-var-name/index.jsx',
                import.meta.url,
              ),
            ),
          },
        },
        output: {
          distPath: {
            root: tmp,
          },
          filenameHash: false,
        },
        plugins: [
          pluginReactLynx(),
        ],
      },
    })

    const result = await rspeedy.build()

    await result.close()

    const backgroundJSPath = path.resolve(tmp, '.lynx/main/background.js')
    expect(existsSync(backgroundJSPath)).toBe(true)

    const define = rstest.fn()

    Object.assign(globalThis, {
      tt: {
        define,
        require: rstest.fn(),
      },
    })
    await expect(import(backgroundJSPath)).resolves.not.toThrow()
    expect(define).toHaveBeenCalledWith('background.js', expect.any(Function))
  })
})
