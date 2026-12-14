// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createRslib } from '@rslib/core'
import type { RslibInstance } from '@rslib/core'
import { expect, it, onTestFinished, rstest } from '@rstest/core'

import { pluginLynx } from '@lynx-js/rsbuild-plugin'

import { decodeTemplate } from './utils.js'
import { defineExternalBundleRslibConfig } from '../src/index.js'

async function createBundle(
  entries: Record<
    string,
    'js' | { version?: string, config?: Record<string, unknown> }
  >,
  target: 'lynx' | 'web' = 'lynx',
) {
  const root = await mkdtemp(path.join(tmpdir(), 'lynxml-entry-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const entry: Record<string, string> = {}
  for (const [name, options] of Object.entries(entries)) {
    if (options === 'js') {
      const file = path.join(root, `${name}.js`)
      await writeFile(file, 'module.exports = {};')
      entry[name] = file
      continue
    }
    const { version = '3.9', config } = options
    const file = path.join(root, `${name}.lynxml`)
    const attribute = config ? ` config='${JSON.stringify(config)}'` : ''
    await writeFile(
      file,
      `<lynx engine-version="${version}"${attribute}><script thread="main">module.exports = {};</script></lynx>`,
    )
    entry[name] = file
  }

  const dist = path.join(root, 'dist')
  const rslib = await createRslib({
    config: defineExternalBundleRslibConfig({
      id: 'resources',
      source: { entry },
      plugins: [pluginLynx()],
      performance: { buildCache: false },
      output: { distPath: { root: dist } },
    }, { target, engineVersion: '3.5', enableJsBytecode: false }),
  })
  return { rslib, bundle: path.join(dist, `resources.${target}.bundle`) }
}

it('prefers the shared LynXML entry version over the configured target', async () => {
  const { rslib, bundle } = await createBundle({ first: {}, second: {} })
  const result = await rslib.build()
  await result.close()
  const decoded = await decodeTemplate(bundle)
  expect(decoded['engine-version']).toBe('3.9')
  expect(JSON.parse(decoded['page-config'])).toMatchObject({ enableA11y: true })
})

it('applies a single LynXML entry config over native page defaults', async () => {
  const { rslib, bundle } = await createBundle({
    card: { config: { enableA11y: false, longPressDuration: 500 } },
  })
  const result = await rslib.build()
  await result.close()
  const decoded = await decodeTemplate(bundle)
  expect(JSON.parse(decoded['page-config'])).toMatchObject({
    enableA11y: false,
    longPressDuration: 500,
    enableNativeList: true,
  })
})

it('passes LynXML entry config to the web pageConfig', async () => {
  rstest.stubEnv('EXPERIMENTAL_USE_WEB_BINARY_TEMPLATE', 'false')
  onTestFinished(() => {
    rstest.unstubAllEnvs()
  })
  const { rslib, bundle } = await createBundle({
    card: { config: { defaultDisplayLinear: false, enableNewGesture: true } },
  }, 'web')
  const result = await rslib.build()
  await result.close()
  expect(JSON.parse(await readFile(bundle, 'utf8'))).toMatchObject({
    pageConfig: {
      defaultDisplayLinear: false,
      enableNewGesture: true,
      enableNativeList: true,
      targetSdkVersion: '3.9',
    },
  })
})

async function getBuildErrors(rslib: RslibInstance) {
  const errors: string[] = []
  // Rslib rejects with a generic build error. Capture the original diagnostics.
  rslib.onAfterCreateRsbuild(({ rsbuild }) => {
    rsbuild.onAfterEnvironmentCompile(({ stats }) => {
      for (const error of stats?.compilation.errors ?? []) {
        errors.push(error.message)
      }
    })
  })
  await expect(rslib.build()).rejects.toThrow()
  return errors.join('\n')
}

it('rejects conflicting LynXML entry versions in one bundle', async () => {
  const { rslib } = await createBundle({
    first: {},
    second: { version: '3.5' },
  })
  expect(await getBuildErrors(rslib)).toContain(
    'resources.lynx.bundle: LynXML entries must declare the same engine-version',
  )
})

it.each(['lynxml', 'js'] as const)(
  'directs bundles with an additional %s entry to the build config',
  async type => {
    const { rslib } = await createBundle({
      first: type === 'js' ? 'js' : {},
      second: { config: { enableA11y: false } },
    })
    const errors = await getBuildErrors(rslib)
    expect(errors).toContain(
      'resources.lynx.bundle: Multiple entries share one pageConfig',
    )
    expect(errors).toContain('second.lynxml')
    expect(errors).toContain(
      'pluginLynxConfig() from @lynx-js/config-rsbuild-plugin',
    )
  },
)
