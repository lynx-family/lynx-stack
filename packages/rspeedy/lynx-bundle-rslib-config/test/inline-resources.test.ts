// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { rsbuild } from '@rslib/core'
import { expect, it, onTestFinished, rstest } from '@rstest/core'

import { pluginLynx } from '@lynx-js/rsbuild-plugin'

import { decodeTemplate } from './utils.js'
import { pluginInlineResources } from '../src/index.js'

it('inlines scripts and optional CSS only in the host that owns the entries', async () => {
  rstest.stubEnv('DEBUG', 'lynx:template')
  onTestFinished(() => rstest.unstubAllEnvs())
  const cwd = fileURLToPath(new URL('../', import.meta.url))
  const output = await mkdtemp(path.join(tmpdir(), 'lynx-inline-host-'))
  onTestFinished(() => rm(output, { recursive: true, force: true }))
  const build = await rsbuild.createRsbuild({
    cwd,
    rsbuildConfig: {
      environments: { lynx: {} },
      source: {
        entry: {
          first: './test/fixtures/plain-lib/index.ts',
          second: './test/fixtures/plain-lib/index.ts',
        },
      },
      plugins: [
        pluginLynx(),
        pluginInlineResources({
          first: {
            card: './test/fixtures/inline.lynxml',
            plain: './test/fixtures/plain-lib/index.ts',
          },
        }, [pluginLynx()]),
      ],
      output: { distPath: { root: output } },
    },
  })
  const result = await build.build()
  try {
    const first = await decodeTemplate(path.join(output, 'first.lynx.bundle'))
    const second = await decodeTemplate(path.join(output, 'second.lynx.bundle'))
    expect(Object.keys(first['custom-sections']).sort()).toEqual([
      'card',
      'card:CSS',
      'card__main-thread',
      'plain',
      'plain__main-thread',
    ])
    expect(second['custom-sections'] ?? {}).toEqual({})
    // This host imports no CSS of its own. Native adoption still needs a root
    // stylesheet, and TASM requires a source entry for each CSS id.
    const template = await readFile(
      path.join(output, '.lynx/first/tasm.json'),
      'utf8',
    )
    expect(JSON.parse(template) as unknown).toMatchObject({
      css: { cssMap: { 0: [] }, cssSource: { 0: '/cssId/0.css' } },
    })
    const files = await readdir(output)
    expect(files.filter(name => name.endsWith('.bundle')).sort()).toEqual([
      'first.lynx.bundle',
      'second.lynx.bundle',
    ])
  } finally {
    await result.close()
  }
})
