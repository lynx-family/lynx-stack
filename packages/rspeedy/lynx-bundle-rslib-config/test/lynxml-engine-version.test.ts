// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createRslib } from '@rslib/core'
import { expect, it, onTestFinished } from '@rstest/core'

import { pluginLynx } from '@lynx-js/rsbuild-plugin'

import { decodeTemplate } from './utils.js'
import { defineExternalBundleRslibConfig } from '../src/index.js'

async function createBundle(versions: Record<string, string>) {
  const root = await mkdtemp(path.join(tmpdir(), 'lynxml-versions-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const entry: Record<string, string> = {}
  for (const [name, version] of Object.entries(versions)) {
    const file = path.join(root, `${name}.lynxml`)
    await writeFile(
      file,
      `<lynx engine-version="${version}"><script thread="main">module.exports = {};</script></lynx>`,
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
    }, { engineVersion: '3.5', enableJsBytecode: false }),
  })
  return { rslib, bundle: path.join(dist, 'resources.lynx.bundle') }
}

it('prefers the shared LynXML entry version over the configured target', async () => {
  const { rslib, bundle } = await createBundle({ first: '3.9', second: '3.9' })
  const result = await rslib.build()
  await result.close()
  const decoded = await decodeTemplate(bundle)
  expect(decoded['engine-version']).toBe('3.9')
})

it('rejects conflicting LynXML entry versions in one bundle', async () => {
  const { rslib } = await createBundle({ first: '3.9', second: '3.5' })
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
  expect(errors.join('\n')).toContain(
    'resources.lynx.bundle: LynXML entries must declare the same engine-version',
  )
})
