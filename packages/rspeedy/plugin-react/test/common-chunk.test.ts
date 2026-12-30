// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { expect, onTestFinished, test } from '@rstest/core'

import { createStubRspeedy as createRspeedy } from './createRspeedy.js'

interface Template {
  customSections: {
    __lynxCommonChunks?: {
      content: {
        chunks: Record<string, [string, string?, boolean?]>
        dependencies: Record<string, string[]>
      }
    }
    [section: string]: { content: unknown } | undefined
  }
  lepusCode: { root: string }
  manifest: Record<string, string>
}

function fixture(name: string) {
  return fileURLToPath(
    new URL(`./fixtures/lazy-shared-split/${name}.tsx`, import.meta.url),
  )
}

async function build(
  targetSdkVersion: string,
  { inlineScripts = false, lazyPages = 0 } = {},
) {
  const { pluginReactLynx } = await import('../src/pluginReactLynx.js')
  const root = await mkdtemp(path.join(tmpdir(), 'rspeedy-react-common-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))

  // The same two pages import shared.ts from background code and a worklet.
  // Build them either as separate entries or behind dynamic imports.
  const entry: Record<string, string> = lazyPages
    ? { main: fixture('index') }
    : { a: fixture('PageA'), b: fixture('PageB') }
  const rspeedy = await createRspeedy({
    rspeedyConfig: {
      mode: 'development',
      dev: { hmr: false, liveReload: false },
      source: { entry },
      // Both imports resolve to the same lazy page in the single-consumer case.
      ...(lazyPages === 1
        ? { resolve: { alias: { './PageB.js$': fixture('PageA') } } }
        : {}),
      output: {
        distPath: { root },
        ...(inlineScripts ? { inlineScripts } : {}),
      },
      splitChunks: {
        preset: 'none',
        cacheGroups: {
          default: false,
          defaultVendors: false,
          shared: {
            test: /[\\/]shared\.ts$/,
            name: 'shared',
            minChunks: lazyPages === 1 ? 1 : 2,
            enforce: true,
          },
        },
      },
      tools: { rspack: { optimization: { chunkIds: 'named' } } },
      plugins: [pluginReactLynx({ targetSdkVersion })],
    },
  })
  const result = await rspeedy.build()
  await result.close()

  async function template(name: string): Promise<Template> {
    return JSON.parse(
      await readFile(path.join(root, '.lynx', name, 'tasm.json'), 'utf8'),
    ) as Template
  }
  return { root, template }
}

test('3.6 shares a separate fetchBundle chunk per thread across entries', async () => {
  const { root, template } = await build('3.6')
  const a = await template('a')
  const b = await template('b')
  const { chunks } = a.customSections.__lynxCommonChunks!.content
  expect(b.customSections.__lynxCommonChunks?.content.chunks).toEqual(chunks)
  expect(Object.keys(chunks).sort()).toEqual(['shared', 'shared__main-thread'])
  expect(chunks['shared']![1]).not.toBe(chunks['shared__main-thread']![1])
  for (const [id, [section, file]] of Object.entries(chunks)) {
    expect(file).toMatch(/\.bundle$/)
    const bundle = await readFile(path.join(root, file!))
    expect(bundle.includes(section)).toBe(true)
    expect(
      bundle.includes(
        id === 'shared' ? 'SHARED_MODULE_BODY' : 'SHARED_MAIN_THREAD',
      ),
    ).toBe(true)
  }

  for (const card of [a, b]) {
    expect(card.lepusCode.root).toContain('__lynxCommonChunks')
    expect(card.lepusCode.root).toContain('return next();')
    expect(card.lepusCode.root).not.toContain('SHARED_MAIN_THREAD')
    expect(card.manifest['/app-service.js']).not.toContain(
      'requireModuleAsync',
    )
    const background = Object.values(card.manifest).join('')
    expect(background).toContain('__lynxCommonChunks')
    expect(background).not.toContain('SHARED_MODULE_BODY')
  }
})

test('inlineScripts keeps both common chunks in the card on 3.6', async () => {
  const { template } = await build('3.6', { inlineScripts: true })
  const a = await template('a')
  const { chunks } = a.customSections.__lynxCommonChunks!.content
  expect(Object.keys(chunks).sort()).toEqual(['shared', 'shared__main-thread'])
  for (const [section, file] of Object.values(chunks)) {
    expect(file).toBeUndefined()
    expect(a.customSections[section]?.content).toContain('SHARED_')
  }
})

test('3.5 keeps the main-thread module inline and loads background JS directly', async () => {
  const { template } = await build('3.5')
  for (const entry of ['a', 'b']) {
    const card = await template(entry)
    expect(card.customSections.__lynxCommonChunks).toBeUndefined()
    expect(card.lepusCode.root).toContain('SHARED_MAIN_THREAD')
    expect(card.manifest['/app-service.js']).toContain(
      'lynx.requireModuleAsync(',
    )
    expect(card.manifest['/app-service.js']).toContain('shared.js')
  }
})

test.each([1, 2])(
  '3.9 maps %d lazy page(s) to a forced split chunk per thread',
  async lazyPages => {
    const { template } = await build('3.9', { lazyPages })
    const card = await template('main')
    const { chunks, dependencies } =
      card.customSections.__lynxCommonChunks!.content
    expect(Object.keys(chunks).sort()).toEqual([
      'shared',
      'shared__main-thread',
    ])
    expect(chunks['shared__main-thread']![2]).toBe(true)
    expect(chunks['shared']![2]).toBeUndefined()
    for (
      const [id, source] of [
        ['shared', Object.values(card.manifest).join('')],
        ['shared__main-thread', card.lepusCode.root],
      ] as const
    ) {
      expect(source).toContain('__lynxCommonChunks')
      // The generated URLs contain runtime fullhash expressions. Read only
      // the IDs from the mapping, which are emitted as string literals.
      const mapping = /__webpack_require__\.lynx_aci = \{([^}]*)\}/.exec(source)
      const lazyIds = Array.from(
        mapping![1]!.matchAll(/"([^"]+)":/g),
        match => match[1]!,
      )
      expect(lazyIds).toHaveLength(lazyPages)
      for (const lazyId of lazyIds) {
        expect(dependencies[lazyId]).toEqual([id])
      }
    }
  },
)
