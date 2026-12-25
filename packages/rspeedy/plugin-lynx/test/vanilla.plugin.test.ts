// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createRsbuild, loadConfig } from '@rsbuild/core'
import type { RsbuildConfig, RsbuildPlugin, Rspack } from '@rsbuild/core'
import {
  afterAll,
  beforeEach,
  describe,
  expect,
  rstest,
  test,
} from '@rstest/core'

import { parseLynxXMLResources } from '@lynx-js/lynx-xml/parser'
import { LynxTemplatePlugin } from '@lynx-js/template-webpack-plugin'
import type { TemplateHooks } from '@lynx-js/template-webpack-plugin'

import { pluginLynx } from '../src/index.js'
import lynxmlLoader, {
  getLynxmlDocument,
} from '../src/loaders/lynxml-loader.js'

rstest.mock('@lynx-js/lynx-xml/parser', { spy: true })

const vanillaExample = new URL('../../../../examples/vanilla/', import.meta.url)
const source = (name: string) =>
  fileURLToPath(new URL(`src/${name}`, vanillaExample))
const outputDirs: string[] = []

afterAll(async () => {
  await Promise.all(
    outputDirs.map(dir => rm(dir, { recursive: true, force: true })),
  )
})

const xml = (version: string) =>
  `<lynx engine-version="${version}"><style>.card {}</style><script thread="main">render()</script><script thread="background">listen()</script></lynx>`

function compilationWith(
  readFile?: (
    file: string,
    callback: (err: Error | null, data?: Buffer) => void,
  ) => void,
) {
  return {
    fileDependencies: new Set<string>(),
    inputFileSystem: readFile ? { readFile } : null,
  } as unknown as Rspack.Compilation
}

function sectionContext(
  compilation: Rspack.Compilation,
  file: string,
  section: 'main' | 'background' | 'style',
): ThisParameterType<typeof lynxmlLoader> {
  return {
    _compilation: compilation,
    resourcePath: file,
    resource: file,
    loaders: [{ path: 'lynxml-loader.js' }],
    loaderIndex: 0,
    getOptions: () => ({ section }),
  } as ThisParameterType<typeof lynxmlLoader>
}

describe('LynXML loader', () => {
  const file = 'card.lynxml'

  beforeEach(() => {
    rstest.mocked(parseLynxXMLResources).mockClear()
  })

  test('shares declarations between inline and external scripts in document order', async () => {
    const compilation = compilationWith()
    const first = '"use strict"; const value = 1; // end'
    const second = '(function () { module.exports = getValue() })()'
    const source = `<lynx engine-version="4.2">
      <base href="https://example.org/app/"/>
      <script thread="main">${first}</script>
      <script thread="background">listen()</script>
      <script thread="main" src="./init.js?x=1&amp;y=2"/>
      <script thread="main">${second}</script>
    </lynx>`
    const context = sectionContext(compilation, file, 'main')
    const external = 'function getValue() { return value }'
    const read = rstest.fn(async () => external)
    Object.assign(context, { importModule: read })
    const entry = await lynxmlLoader.call(context, source)
    const url = 'https://example.org/app/init.js?x=1&y=2'
    const doc = await getLynxmlDocument(compilation, file)
    expect(doc.resources).toEqual([
      { kind: 'main', content: first },
      { kind: 'background', content: 'listen()' },
      { kind: 'main', src: url, async: false },
      { kind: 'main', content: second },
    ])
    expect(doc.mainThreadScript).toBeUndefined()
    expect(doc.backgroundThreadScript).toBe('listen()')
    expect(read).toHaveBeenCalledWith(
      `${file}.webpack[asset/source]!=!!!${url}`,
    )
    expect(entry).toBe([first, external, second].join('\n;\n'))
    const load = (index: number) =>
      lynxmlLoader.call(
        Object.assign({}, context, {
          getOptions: () => ({ section: 'main', index }),
        }),
        source,
      )
    await expect(load(0)).resolves.toBe(first)
    await expect(load(2)).resolves.toBe(second)
    await expect(load(1)).rejects.toThrow('invalid inline main index')
    expect(parseLynxXMLResources).toHaveBeenCalledTimes(1)
  })

  test('retains async metadata and rejects synchronous bundling of async scripts', async () => {
    const compilation = compilationWith()
    const source = `<lynx engine-version="4.2">
      <script thread="main" src="https://example.org/async.js" async/>
    </lynx>`
    const doc = await getLynxmlDocument(compilation, file, source)
    expect(doc.resources[0]).toMatchObject({ async: true })
    await expect(
      lynxmlLoader.call(sectionContext(compilation, file, 'main'), source),
    )
      .rejects.toThrow('async script src')
  })

  test('requests each style in cascade order from the owning thread only', async () => {
    const compilation = compilationWith()
    const source = `<lynx engine-version="4.2">
      <style>.title { color: red; }</style>
      <script thread="main">render()</script>
      <style src="https://example.org/theme.css"/>
      <style>.title { color: blue; }</style>
    </lynx>`
    const load = (section: 'main' | 'background' | 'style', index?: number) =>
      lynxmlLoader.call(
        Object.assign(sectionContext(compilation, file, section), {
          getOptions: () => ({
            section,
            includeStyle: section === 'background',
            index,
          }),
        }),
        source,
      )
    await expect(load('main')).resolves.toBe('render()')
    const output = await load('background')
    const requests = output.trim().split('\n')
    expect(requests).toHaveLength(3)
    expect(requests[0]).toContain('card.lynxml.css!=!')
    expect(requests[1]).toBe('require("https://example.org/theme.css");')
    expect(requests[2]).toContain('card.lynxml.css!=!')
    await expect(load('style', 0)).resolves.toBe('.title { color: red; }')
    await expect(load('style', 2)).resolves.toBe('.title { color: blue; }')
    expect(parseLynxXMLResources).toHaveBeenCalledTimes(1)
  })

  test('rejects unclaimed pages without changing style or background extraction', async () => {
    const compilation = compilationWith()
    const source = `<lynx engine-version="4.2"><page/><style>.card {}</style>
      <script thread="main">module.exports.create = makeRenderer</script>
      <script thread="background">listen()</script></lynx>`
    await expect(
      lynxmlLoader.call(sectionContext(compilation, file, 'main'), source),
    )
      .rejects.toThrow('card.lynxml: <page> requires a LynXML page transform')
    await expect(
      lynxmlLoader.call(
        sectionContext(compilation, file, 'background'),
        source,
      ),
    )
      .resolves.toBe('listen()')
    await expect(
      lynxmlLoader.call(sectionContext(compilation, file, 'style'), source),
    )
      .resolves.toBe('.card {}')
    expect(parseLynxXMLResources).toHaveBeenCalledTimes(1)
  })

  test('scopes a page transform to requests using its loader in the same compilation', async () => {
    const transform = rstest.fn(() => 'compiled()')
    const compilation = compilationWith()
    const source = '<lynx engine-version="4.2"><page/></lynx>'
    const load = (path: string) =>
      lynxmlLoader.call(
        Object.assign(sectionContext(compilation, file, 'main'), {
          lynxmlPage: { loader: 'consumer.js', transform },
          loaders: [{ path }, { path: 'lynxml-loader.js' }],
          loaderIndex: 1,
        }),
        source,
      )
    await expect(load('consumer.js')).resolves.toBe('compiled()')
    await expect(load('other.js')).rejects.toThrow(
      '<page> requires a LynXML page transform',
    )
    expect(transform).toHaveBeenCalledTimes(1)
    expect(parseLynxXMLResources).toHaveBeenCalledTimes(1)
  })

  test('selects resources and transforms merged scripts independently', async () => {
    const source = `<lynx engine-version="4.2"><page/>
      <script thread="background" src="https://example.org/runtime.js"/>
      <script thread="background" src="file:///app/helpers/setup.js"/>
      <script thread="background">listen(value)</script>
      <style>.card {}</style>
    </lynx>`
    const compilation = compilationWith()
    const doc = await getLynxmlDocument(compilation, file, source)
    const transformResources = rstest.fn(() => doc.sections.background.slice(1))
    const transformScript = rstest.fn((body: string) =>
      `setup(function () {\n${body}\n})`
    )
    const read = rstest.fn(async (request: string) =>
      request.endsWith('setup.js') ? 'const value = 42' : 'init()'
    )
    const load = (
      hooks: {
        transformResources?: typeof transformResources
        transformScript?: typeof transformScript
      },
      path = 'consumer.js',
    ) =>
      lynxmlLoader.call(
        Object.assign(sectionContext(compilation, file, 'background'), {
          lynxmlPage: {
            loader: 'consumer.js',
            transform: rstest.fn(),
            ...hooks,
          },
          loaders: [{ path }, { path: 'lynxml-loader.js' }],
          loaderIndex: 1,
          getOptions: () => ({ section: 'background', includeStyle: true }),
          importModule: read,
        }),
        source,
      )

    const business = 'const value = 42\n;\nlisten(value)'
    const original = 'init()\n;\n' + business
    const hooks = { transformResources, transformScript }
    expect(await load(hooks, 'other.js')).toContain(original)
    expect(transformResources).not.toHaveBeenCalled()
    expect(transformScript).not.toHaveBeenCalled()

    read.mockClear()
    const output = await load(hooks)
    expect(transformResources).toHaveBeenCalledExactlyOnceWith(
      doc.sections.background,
      'background',
      file,
    )
    expect(read).toHaveBeenCalledExactlyOnceWith(
      `${file}.webpack[asset/source]!=!!!file:///app/helpers/setup.js`,
    )
    expect(transformScript).toHaveBeenCalledExactlyOnceWith(
      business,
      'background',
      doc.sections,
      file,
    )
    expect(output).toContain('setup(')
    expect(output).toContain('card.lynxml.css!=!')
    expect(await load({ transformResources })).toMatch(/^const value = 42/)
    expect(await load({ transformScript })).toContain(
      'setup(function () {\n' + original,
    )
  })

  test('parses once for both thread scripts, style and metadata without reading the file', async () => {
    const compilation = compilationWith()
    const source = xml('4.2')
    const sections = ['style', 'main', 'background'] as const
    const outputs = sections.map(section =>
      lynxmlLoader.call(sectionContext(compilation, file, section), source)
    )
    const document = getLynxmlDocument(compilation, file)
    await expect(Promise.all(outputs)).resolves.toEqual([
      '.card {}',
      'render()',
      'listen()',
    ])
    await expect(document).resolves.toMatchObject({ engineVersion: '4.2' })
    expect(parseLynxXMLResources).toHaveBeenCalledTimes(1)
  })

  test('shares an in-flight filesystem parse with loaders but not with a new compilation', async () => {
    let reads = 0
    const readFile = (
      _file: string,
      callback: (err: Error | null, data?: Buffer) => void,
    ) => {
      reads++
      const source = xml(reads === 1 ? '3.9' : '4.2')
      queueMicrotask(() => callback(null, Buffer.from(source)))
    }
    const compilation = compilationWith(readFile)
    const first = getLynxmlDocument(compilation, file)
    const main = lynxmlLoader.call(
      sectionContext(compilation, file, 'main'),
      xml('3.9'),
    )
    expect(getLynxmlDocument(compilation, file)).toBe(first)
    await expect(main).resolves.toBe('render()')
    await expect(first).resolves.toMatchObject({ engineVersion: '3.9' })
    expect(parseLynxXMLResources).toHaveBeenCalledTimes(1)
    expect(compilation.fileDependencies.has(file)).toBe(true)
    await expect(getLynxmlDocument(compilationWith(readFile), file)).resolves
      .toMatchObject({ engineVersion: '4.2' })
    expect(reads).toBe(2)
    expect(parseLynxXMLResources).toHaveBeenCalledTimes(2)
  })

  test('shares parse failures without affecting another file in the same compilation', async () => {
    const compilation = compilationWith()
    const invalid = lynxmlLoader.call(
      sectionContext(compilation, file, 'main'),
      '',
    )
    await expect(invalid).rejects.toThrow(
      'card.lynxml: invalid TemplateBundle XML',
    )
    await expect(getLynxmlDocument(compilation, file)).rejects.toThrow(
      'card.lynxml: invalid TemplateBundle XML',
    )
    expect(parseLynxXMLResources).toHaveBeenCalledTimes(1)
    await expect(
      lynxmlLoader.call(
        sectionContext(compilation, 'other.lynxml', 'main'),
        xml('4.2'),
      ),
    ).resolves.toBe('render()')
    expect(parseLynxXMLResources).toHaveBeenCalledTimes(2)
  })

  test('reports missing, unreadable and malformed metadata inputs', async () => {
    await expect(getLynxmlDocument(compilationWith(), file)).rejects.toThrow(
      'missing input filesystem',
    )
    await expect(
      getLynxmlDocument(
        compilationWith((_file, done) => done(new Error('read failed'))),
        file,
      ),
    ).rejects.toThrow('read failed')
    await expect(
      getLynxmlDocument(compilationWith((_file, done) => done(null)), file),
    ).rejects.toThrow('no content')
    await expect(
      getLynxmlDocument(
        compilationWith((_file, done) => done(null, Buffer.from('<broken/>'))),
        file,
      ),
    ).rejects.toThrow('card.lynxml: invalid TemplateBundle XML')
  })
})

describe('Vanilla source entries', () => {
  test('builds standalone Lynx and Web bundles in named environments', async () => {
    const nativeEnvironment = 'lynx-preview'
    const webEnvironment = 'web-preview'
    const output = await mkdtemp(path.join(tmpdir(), 'lynx-entries-'))
    outputDirs.push(output)
    const encoded: Parameters<
      Parameters<TemplateHooks['beforeEncode']['tap']>[1]
    >[0][] = []
    const observe: RsbuildPlugin = {
      name: 'test:observe-entries',
      setup(api) {
        api.modifyBundlerChain(chain => {
          chain.plugin('test:observe-entries').use({
            apply(compiler: Rspack.Compiler) {
              compiler.hooks.thisCompilation.tap(
                'test:observe-entries',
                compilation => {
                  LynxTemplatePlugin.getLynxTemplatePluginHooks(compilation)
                    .beforeEncode.tap('test:observe-entries', args => {
                      encoded.push(args)
                      return args
                    })
                },
              )
            },
          })
        })
      },
    }
    const rsbuild = await createRsbuild({
      rsbuildConfig: {
        mode: 'production',
        environments: { [nativeEnvironment]: {}, [webEnvironment]: {} },
        splitChunks: false,
        source: {
          entry: {
            counter: 'counter-main',
            'counter.background': source('index.ts'),
          },
        },
        resolve: { alias: { 'counter-main': source('index.ts') } },
        output: { distPath: { root: output } },
        plugins: [pluginLynx(), observe],
      },
    })
    const configs = await rsbuild.initConfigs()
    for (const config of configs) {
      const isNative = config.name === nativeEnvironment
      expect(config.plugins?.map(plugin => plugin?.constructor.name))
        .toContain(isNative ? 'LynxEncodePlugin' : 'WebEncodePlugin')
      const wrappers = config.plugins?.filter(plugin =>
        plugin?.constructor.name === 'RuntimeWrapperWebpackPlugin'
      )
      expect(wrappers).toMatchObject(
        isNative
          ? [{
            options: {
              test: [
                '.lynx/counter/background.js',
                '.lynx/counter.background/background.js',
              ],
            },
          }]
          : [],
      )
    }
    await rsbuild.build()
    for (const platform of [nativeEnvironment, webEnvironment]) {
      for (const name of ['counter', 'counter.background']) {
        expect(existsSync(path.join(output, `${name}.${platform}.bundle`)))
          .toBe(true)
      }
    }
    expect(encoded).toHaveLength(4)
    for (const { encodeData } of encoded) {
      expect(encodeData.sourceContent.config).not.toHaveProperty(
        'enableEventHandleRefactor',
      )
      const main = encodeData.lepusCode.root?.name
      assert(main)
      expect(main).toMatch(/main-thread\.js$/)
      // Native encoding prefixes manifest paths with '/', Web keeps them relative.
      const manifest = Object.keys(encodeData.manifest).map(name =>
        name.replace(/^\//, '')
      )
      expect(manifest).toContain(
        path.posix.join(path.posix.dirname(main), 'background.js'),
      )
    }
  })

  test.each(['lynx', 'web'])(
    'compiles the single-entry Vanilla example for %s',
    async environment => {
      const cwd = fileURLToPath(vanillaExample)
      const { content } = await loadConfig({ cwd })
      const root = await mkdtemp(path.join(tmpdir(), 'lynx-entries-'))
      outputDirs.push(root)
      const output = path.join(root, 'dist')
      const preEntry = path.join(root, 'pre-entry.js')
      await writeFile(
        path.join(root, 'register.js'),
        'console.log("VANILLA_SIDE_EFFECT");',
      )
      await writeFile(
        preEntry,
        [
          'import "./register.js";',
          'if (__MAIN_THREAD__) console.log("MAIN_MACRO");',
          'if (__BACKGROUND__) console.log("BACKGROUND_MACRO");',
        ].join('\n'),
      )

      const rsbuild = await createRsbuild({
        cwd,
        environment: [environment],
        config: {
          ...content,
          mode: 'development',
          source: { ...content.source, preEntry },
          output: { distPath: { root: output } },
        },
      })
      await rsbuild.build()

      const template = await readFile(
        path.join(output, '.lynx/main/tasm.json'),
        'utf8',
      )
      const data = JSON.parse(template) as {
        lepusCode: { root: string }
        manifest: Record<string, string>
      }
      expect(data).toMatchObject({
        sourceContent: { config: { enableEventHandleRefactor: true } },
      })
      expect(data.lepusCode.root).toContain('__CreatePage')
      expect(data.lepusCode.root).not.toContain('getCoreContext')
      expect(data.lepusCode.root).toContain('MAIN_MACRO')
      expect(data.lepusCode.root).not.toContain('BACKGROUND_MACRO')
      const background = Object.values(data.manifest).join('\n')
      expect(data.lepusCode.root).toContain('VANILLA_SIDE_EFFECT')
      expect(background).toContain('VANILLA_SIDE_EFFECT')
      expect(background).toContain('getCoreContext')
      expect(background).not.toContain('__CreatePage')
      expect(background).toContain('BACKGROUND_MACRO')
      expect(background).not.toContain('MAIN_MACRO')
      expect(existsSync(path.join(output, '.lynx/main/main.css'))).toBe(true)
      expect(
        existsSync(
          path.join(output, '.lynx/main.background/main.background.css'),
        ),
      ).toBe(false)
      const { printUrls } = rsbuild.getNormalizedConfig().server
      assert(typeof printUrls === 'function')
      const urls = printUrls({
        port: 3000,
        urls: [],
        routes: [],
        protocol: 'http',
      })
      expect(urls).toHaveLength(environment === 'web' ? 2 : 1)
      expect(urls?.[0]).toHaveProperty(
        'url',
        expect.stringContaining(`/main.${environment}.bundle`),
      )
    },
  )

  test.each([
    { callerName: 'rstest', environment: 'lynx' },
    { callerName: 'rsbuild', environment: 'node' },
  ])('skips app assembly for $callerName in $environment', async ({
    callerName,
    environment,
  }) => {
    const rsbuild = await createRsbuild({
      callerName,
      rsbuildConfig: {
        environments: { [environment]: {} },
        source: { entry: { main: source('main-thread.ts') } },
        plugins: [pluginLynx()],
      },
    })
    const [config] = await rsbuild.initConfigs()
    expect(config?.plugins?.map(plugin => plugin?.constructor.name))
      .not.toContain('LynxTemplatePlugin')
  })

  test('leaves entries with DSL layers and their HMR configuration untouched', async () => {
    const rsbuild = await createRsbuild({
      rsbuildConfig: {
        mode: 'development',
        source: {
          entry: {
            main: {
              import: source('main-thread.ts'),
              layer: 'custom:main-thread',
            },
          },
        },
        plugins: [pluginLynx()],
      },
    })
    const [config] = await rsbuild.initConfigs()
    expect(config?.entry).toMatchObject({
      main: { layer: 'custom:main-thread' },
    })
    const names = config?.plugins?.map(plugin => plugin?.constructor.name)
    expect(names).not.toContain('LynxTemplatePlugin')
    expect(names).toContain('HotModuleReplacementPlugin')
  })

  test('rejects Vanilla and DSL layers mixed in one environment', async () => {
    const rsbuild = await createRsbuild({
      rsbuildConfig: {
        source: {
          entry: {
            vanilla: source('main-thread.ts'),
            managed: {
              import: source('main-thread.ts'),
              layer: 'custom:main-thread',
            },
          },
        },
        plugins: [pluginLynx()],
      },
    })
    await expect(rsbuild.initConfigs()).rejects.toThrow(
      'Configure them in separate environments',
    )
  })

  test('keeps preEntry and environment-specific entry descriptions', async () => {
    const rsbuild = await createRsbuild({
      rsbuildConfig: {
        source: { preEntry: './bootstrap.ts' },
        environments: {
          lynx: {
            source: {
              entry: {
                native: { import: source('main-thread.ts'), runtime: false },
              },
            },
          },
          web: { source: { entry: { browser: source('main-thread.ts') } } },
        },
        plugins: [pluginLynx()],
      },
    })
    const configs = await rsbuild.initConfigs()
    for (const config of configs) {
      const name = config.name === 'lynx' ? 'native' : 'browser'
      expect(Object.keys(config.entry ?? {})).toEqual([
        name,
        `${name}.background`,
      ])
      expect(config.entry).toMatchObject({
        [name]: {
          import: ['./bootstrap.ts', source('main-thread.ts')],
          layer: 'vanilla:main-thread',
          ...(config.name === 'lynx' ? { runtime: false } : {}),
        },
        [`${name}.background`]: {
          import: ['./bootstrap.ts', source('main-thread.ts')],
          layer: 'vanilla:background',
        },
      })
    }
  })

  test.each(['lynx', 'web'])(
    'rejects unsupported chunk layouts in %s',
    async environment => {
      const root = await mkdtemp(path.join(tmpdir(), 'lynx-chunk-boundary-'))
      outputDirs.push(root)
      await writeFile(
        path.join(root, 'async-main.js'),
        'if (__MAIN_THREAD__) import("./lazy.js").then(console.log)',
      )
      await writeFile(
        path.join(root, 'async-background.js'),
        'if (__BACKGROUND__) import("./lazy.js").then(console.log)',
      )
      await writeFile(path.join(root, 'lazy.js'), 'export const value = 42')
      const cases: RsbuildConfig[] = [
        {
          source: { entry: { main: source('main-thread.ts') } },
          tools: { rspack: { optimization: { runtimeChunk: 'single' } } },
        },
        {
          source: {
            entry: {
              shared: source('events.ts'),
              main: { import: source('main-thread.ts'), dependOn: 'shared' },
            },
          },
        },
        { source: { entry: { main: path.join(root, 'async-main.js') } } },
        { source: { entry: { main: path.join(root, 'async-background.js') } } },
      ]
      for (const config of cases) {
        const rsbuild = await createRsbuild({
          rsbuildConfig: {
            ...config,
            mode: 'production',
            environments: { [environment]: {} },
            output: { distPath: { root: path.join(root, 'dist') } },
            plugins: [pluginLynx()],
          },
        })
        await expect(rsbuild.build()).rejects.toThrow(
          'must emit a single JavaScript asset',
        )
      }
    },
  )
})
