// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { IncomingMessage, ServerResponse } from 'node:http'

import type { RsbuildPlugin, Rspack } from '@rsbuild/core'
import { afterEach, describe, expect, test, vi } from 'vitest'

import type {
  DebugMetadataAsset,
  LepusNGDebugInfoBody,
} from '@lynx-js/debug-metadata'
import type { LynxTemplatePlugin as LynxTemplatePluginClass } from '@lynx-js/template-webpack-plugin'

import * as bytecodeDebugInfo from '../src/collectors/bytecode-debug-info.js'
import type { LazyDebugInfoMap } from '../src/collectors/bytecode-debug-info.js'
import { LynxDebugMetadataPlugin } from '../src/LynxDebugMetadataPlugin.js'
import type { LynxDebugMetadataPluginOptions } from '../src/LynxDebugMetadataPlugin.js'
import { createDebugMetadataMiddleware } from '../src/middleware.js'
import { pluginLynxDebugMetadata } from '../src/pluginLynxDebugMetadata.js'

const makeBody = (name: string): LepusNGDebugInfoBody => ({
  function_source: `function ${name}(){}`,
  function_number: 1,
  end_line_num: 1,
  function_info: [{
    function_id: 0,
    function_name: name,
    file_name: 'main-thread.js',
    line_number: 1,
    column_number: 0,
    pc2line_len: 0,
    pc2line_buf: [],
    line_col: [],
    pc2caller_info: {},
  }],
})

function setup(isDev: boolean, lazyDebugInfo?: LazyDebugInfoMap) {
  const assets = new Map<
    string,
    { source: string, info?: Record<string, unknown> }
  >([
    ['.rspeedy/main/main-thread.js', {
      source: 'console.log(1)\n//# sourceMappingURL=main-thread.js.map',
      info: {
        'lynx:main-thread': true,
        'lynx:tasm-section': ['lepusCode', 'root'],
      },
    }],
    ['.rspeedy/main/main-thread.js.map', {
      source:
        '{"version":3,"sources":["src/index.tsx"],"names":[],"mappings":"AAAA"}',
    }],
  ])
  let onCompile: ((c: unknown) => void) | undefined
  let onBeforeEncode: ((a: unknown) => unknown) | undefined
  let onBeforeEmit: ((a: unknown) => unknown) | undefined
  class Raw {
    constructor(private v: string) {}
    source() {
      return this.v
    }
  }
  const compiler = {
    context: '/repo',
    outputPath: '/out',
    options: {
      mode: isDev ? 'development' : 'production',
      output: { path: '/out' },
    },
    webpack: {
      Compilation: { PROCESS_ASSETS_STAGE_ADDITIONS: 100 },
      sources: { ConcatSource: Raw, RawSource: Raw },
    },
    outputFileSystem: {
      readFile(
        file: string,
        cb: (err: NodeJS.ErrnoException | null, data?: string) => void,
      ) {
        const rel = file.replace(/\\/g, '/').replace(/^[A-Z]:/i, '').replace(
          /^\/out\//,
          '',
        )
        const entry = assets.get(rel)
        cb(
          entry ? null : Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
          entry?.source,
        )
      },
    },
    hooks: {
      thisCompilation: {
        tap: (_: string, cb: (c: unknown) => void) => {
          onCompile = cb
        },
      },
    },
  } as unknown as Rspack.Compiler

  const emitAsset = vi.fn((name: string, src: { source: () => string }) => {
    assets.set(name, { source: src.source() })
  })
  const updateAsset = vi.fn(
    (
      name: string,
      src: { source: () => string },
      info?: Record<string, unknown>,
    ) => {
      assets.set(name, { source: src.source(), info })
    },
  )

  new LynxDebugMetadataPlugin({
    LynxTemplatePlugin: {
      getLynxTemplatePluginHooks: () => ({
        beforeEncode: {
          tap: (_: string, cb: (a: unknown) => unknown) => {
            onBeforeEncode = cb
          },
        },
        beforeEmit: {
          tap: (_: string, cb: (a: unknown) => unknown) => {
            onBeforeEmit = cb
          },
        },
      }),
    } as unknown as typeof LynxTemplatePluginClass,
    isDev,
    lazyDebugInfo,
  }).apply(compiler)
  onCompile?.({
    compiler,
    chunks: [],
    chunkGraph: {
      getChunkModules: () => [],
      getChunkModulesIterable: () => [],
      getChunkEntryDependentChunksIterable: () => [],
    },
    hooks: { processAssets: { tap: vi.fn() } },
    getAsset: (name: string) => {
      const e = assets.get(name)
      return e
        ? { name, info: e.info ?? {}, source: { source: () => e.source } }
        : undefined
    },
    emitAsset,
    updateAsset,
  })

  const runRound = (debugInfo: string) => {
    const sourceContent = { config: {} }
    const encodeData = {
      sourceContent,
      compilerOptions: {},
      lepusCode: { root: { name: '.rspeedy/main/main-thread.js' }, chunks: [] },
      manifest: {},
      css: { chunks: [] },
    }
    onBeforeEncode?.({
      chunkGroups: [{
        name: 'main',
        chunks: [{
          files: new Set(['.rspeedy/main/main-thread.js']),
          getAllAsyncChunks: () => new Set(),
        }],
        origins: [],
      }],
      filenameTemplate: 'main/template.js',
      intermediate: '.rspeedy/main',
      intermediateAssets: [],
      encodeData,
    })
    onBeforeEmit?.({
      finalEncodeOptions: { ...encodeData, sourceContent },
      debugInfo,
    })
  }

  return { compiler, assets, emitAsset, updateAsset, runRound }
}

const request = (
  mw: ReturnType<typeof createDebugMetadataMiddleware>,
  url: string,
) =>
  new Promise<{ status: number, body: unknown } | null>((resolve) => {
    let status = 200
    mw({ url } as IncomingMessage, {
      get statusCode() {
        return status
      },
      set statusCode(v: number) {
        status = v
      },
      setHeader: () => undefined,
      end: (payload: string) => resolve({ status, body: JSON.parse(payload) }),
    } as unknown as ServerResponse, () => resolve(null))
  })

describe('LynxDebugMetadataPlugin single serialization and dev lazy debugInfo', () => {
  test('emits debug-metadata.json once in beforeEmit without double serialization', () => {
    const { assets, emitAsset, updateAsset, runRound } = setup(false)
    runRound(JSON.stringify({ lepusNG_debug_info: makeBody('prodFn') }))

    expect(
      emitAsset.mock.calls.filter(([n]) =>
        n === '.rspeedy/main/debug-metadata.json'
      ),
    ).toHaveLength(1)
    expect(
      updateAsset.mock.calls.filter(([n]) =>
        n === '.rspeedy/main/debug-metadata.json'
      ),
    ).toHaveLength(0)
    const emitted = JSON.parse(
      assets.get('.rspeedy/main/debug-metadata.json')!.source,
    ) as DebugMetadataAsset
    expect(emitted.artifacts[0]?.debugSources.map(d => d.kind)).toEqual([
      'bytecode-debug-info',
      'source-map',
    ])
  })

  test('defers parseDebugInfoUnits in dev until requested and invalidates on rebuild', async () => {
    const parseSpy = vi.spyOn(bytecodeDebugInfo, 'parseDebugInfoUnits')
    const lazyDebugInfo: LazyDebugInfoMap = new WeakMap()
    const { compiler, runRound } = setup(true, lazyDebugInfo)
    const mw = createDebugMetadataMiddleware({
      compilerHandle: { compiler },
      lazyDebugInfo,
    })

    runRound(JSON.stringify({ lepusNG_debug_info: makeBody('v1') }))
    expect(parseSpy).not.toHaveBeenCalled()

    const r1 = await request(
      mw,
      '/.rspeedy/main/debug-metadata.json?field=bytecode-debug-info&filename=main-thread.js',
    )
    expect(r1?.body).toEqual({ lepusNG_debug_info: makeBody('v1') })
    expect(parseSpy).toHaveBeenCalledTimes(1)

    const r1Cached = await request(
      mw,
      '/.rspeedy/main/debug-metadata.json?field=artifact&filename=main-thread.js',
    )
    expect(r1Cached?.status).toBe(200)
    expect(parseSpy).toHaveBeenCalledTimes(1)

    runRound(JSON.stringify({ lepusNG_debug_info: makeBody('v2') }))
    const r2 = await request(
      mw,
      '/.rspeedy/main/debug-metadata.json?field=bytecode-debug-info&filename=main-thread.js',
    )
    expect(r2?.body).toEqual({ lepusNG_debug_info: makeBody('v2') })
    expect(parseSpy).toHaveBeenCalledTimes(2)
    parseSpy.mockRestore()
  })

  test('resolves lazy bytecode-debug-info in a MultiCompiler when an earlier compiler shares outputPath and outputFileSystem', async () => {
    const lazyDebugInfo: LazyDebugInfoMap = new WeakMap()
    const { compiler: lynxCompiler, runRound } = setup(true, lazyDebugInfo)

    // Mirrors multi-env configs such as `environments: { web: {}, lynx: {} }`
    // where Rsbuild assigns the same `outputPath` and `outputFileSystem` to
    // every child compiler, while `LynxDebugMetadataPlugin` only attaches to
    // the `lynx` compiler.
    const webCompiler = {
      outputPath: lynxCompiler.outputPath,
      options: { output: { path: lynxCompiler.outputPath } },
      outputFileSystem: lynxCompiler.outputFileSystem,
    } as unknown as Rspack.Compiler

    const mw = createDebugMetadataMiddleware({
      compilerHandle: {
        compiler: {
          compilers: [webCompiler, lynxCompiler],
        } as unknown as Rspack.MultiCompiler,
      },
      lazyDebugInfo,
    })

    runRound(JSON.stringify({ lepusNG_debug_info: makeBody('multiEnvFn') }))

    const bytecodeRes = await request(
      mw,
      '/.rspeedy/main/debug-metadata.json?field=bytecode-debug-info&filename=main-thread.js',
    )
    expect(bytecodeRes?.status).toBe(200)
    expect(bytecodeRes?.body).toEqual({
      lepusNG_debug_info: makeBody('multiEnvFn'),
    })

    const artifactRes = await request(
      mw,
      '/.rspeedy/main/debug-metadata.json?field=artifact&filename=main-thread.js',
    )
    expect(artifactRes?.status).toBe(200)
    expect(
      (artifactRes?.body as { debugSources: { kind: string }[] }).debugSources
        .map(d => d.kind),
    ).toEqual(['bytecode-debug-info', 'source-map'])
  })

  test('resolves the owning lynx compiler among multiple lynx compilers sharing outputPath and outputFileSystem', async () => {
    const lazyDebugInfo: LazyDebugInfoMap = new WeakMap()
    const { compiler: lynxA, assets: assetsA, runRound: runA } = setup(
      true,
      lazyDebugInfo,
    )
    const { compiler: lynxB, assets: assetsB, runRound: runB } = setup(
      true,
      lazyDebugInfo,
    )

    // Share one filesystem across both compilers, with lynxB emitting a
    // distinct entry path `.lynx/secondary/debug-metadata.json`.
    const sharedFs = {
      readFile(
        file: string,
        cb: (err: NodeJS.ErrnoException | null, data?: string) => void,
      ) {
        const rel = file.replace(/\\/g, '/').replace(/^[A-Z]:/i, '').replace(
          /^\/out\//,
          '',
        )
        const entry = rel === '.lynx/secondary/debug-metadata.json'
          ? assetsB.get('.rspeedy/main/debug-metadata.json')
          : assetsA.get(rel)
        cb(
          entry ? null : Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
          entry?.source,
        )
      },
    }
    ;(lynxA as unknown as { outputFileSystem: unknown }).outputFileSystem =
      sharedFs
    ;(lynxB as unknown as { outputFileSystem: unknown }).outputFileSystem =
      sharedFs

    runA(JSON.stringify({ lepusNG_debug_info: makeBody('entryAFn') }))
    runB(JSON.stringify({ lepusNG_debug_info: makeBody('entryBFn') }))
    bytecodeDebugInfo.setLazyDebugInfo(
      lazyDebugInfo,
      lynxB,
      './.lynx/secondary/debug-metadata.json',
      JSON.stringify({ lepusNG_debug_info: makeBody('entryBFn') }),
    )

    const mw = createDebugMetadataMiddleware({
      compilerHandle: {
        compiler: {
          compilers: [lynxA, lynxB],
        } as unknown as Rspack.MultiCompiler,
      },
      lazyDebugInfo,
    })

    const resA = await request(
      mw,
      '/.rspeedy/main/debug-metadata.json?field=bytecode-debug-info&filename=main-thread.js',
    )
    expect(resA?.status).toBe(200)
    expect(resA?.body).toEqual({ lepusNG_debug_info: makeBody('entryAFn') })

    const resB = await request(
      mw,
      '/.lynx/secondary/debug-metadata.json?field=bytecode-debug-info&filename=main-thread.js',
    )
    expect(resB?.status).toBe(200)
    expect(resB?.body).toEqual({ lepusNG_debug_info: makeBody('entryBFn') })
  })
})

function captureDevOptions(): LynxDebugMetadataPluginOptions | undefined {
  let captured: LynxDebugMetadataPluginOptions | undefined
  const chain = {
    plugin() {
      return {
        use: (_Plugin: unknown, args: [LynxDebugMetadataPluginOptions]) => {
          captured = args[0]
        },
      }
    },
  }
  const api = {
    onAfterCreateCompiler: () => undefined,
    onBeforeStartDevServer: () => undefined,
    useExposed: () => ({ LynxTemplatePlugin: class {} }),
    getNormalizedConfig: () => ({ dev: { assetPrefix: '' } }),
    context: {},
    modifyBundlerChain: (
      callback: (
        chain: unknown,
        utils: {
          environment: { name: string, entry: unknown }
          isProd: boolean
        },
      ) => void,
    ) => {
      callback(chain, {
        environment: { name: 'lynx', entry: {} },
        isProd: false,
      })
    },
  } as unknown as Parameters<RsbuildPlugin['setup']>[0]

  void pluginLynxDebugMetadata().setup(api)
  return captured
}

describe('pluginLynxDebugMetadata dev lazyDebugInfo under DEBUG', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  test('passes lazyDebugInfo in dev when DEBUG is unset', () => {
    vi.stubEnv('DEBUG', '')

    const options = captureDevOptions()
    expect(options?.isDev).toBe(true)
    expect(options?.lazyDebugInfo).toBeDefined()
  })

  test('disables lazyDebugInfo in dev when DEBUG is set so bytecode-debug-info is emitted eagerly', () => {
    vi.stubEnv('DEBUG', 'lynx,rslib,rsbuild')

    const options = captureDevOptions()
    expect(options?.isDev).toBe(true)
    expect(options?.lazyDebugInfo).toBeUndefined()

    const { assets, runRound } = setup(true, options?.lazyDebugInfo)
    runRound(JSON.stringify({ lepusNG_debug_info: makeBody('debugDevFn') }))

    const emitted = JSON.parse(
      assets.get('.rspeedy/main/debug-metadata.json')!.source,
    ) as DebugMetadataAsset
    expect(emitted.artifacts[0]?.debugSources.map(d => d.kind)).toEqual([
      'bytecode-debug-info',
      'source-map',
    ])
  })
})
