// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { expect, rstest, test } from '@rstest/core'

// Use the built entry so the plugin's loaders resolve to compiled `.js`
// files. A CSS-importing fixture in dev mode exercises the CSS HMR path,
// which cannot resolve the `.ts` loaders when running from source.
import { pluginReactLynx } from '@lynx-js/react-rsbuild-plugin'

import { createStubRspeedy as createRspeedy } from './createRspeedy.js'

test('embeds a CSS section only in the importing entry and keeps ordinary CSS separate', async () => {
  const tmp = await fs.mkdtemp(path.join(tmpdir(), 'rspeedy-page-sheets-'))
  rstest.stubEnv('NODE_ENV', 'development')
  try {
    const rspeedy = await createRspeedy({
      rspeedyConfig: {
        mode: 'development',
        source: {
          entry: {
            main: fileURLToPath(
              new URL('./fixtures/page-sheets/index.jsx', import.meta.url),
            ),
            other: fileURLToPath(
              new URL('./fixtures/basic.tsx', import.meta.url),
            ),
          },
        },
        output: { distPath: { root: tmp } },
        plugins: [pluginReactLynx()],
      },
    })
    const result = await rspeedy.build()
    await result.close()
    async function read(entry: string) {
      return JSON.parse(
        await fs.readFile(path.join(tmp, '.lynx', entry, 'tasm.json'), 'utf-8'),
      ) as {
        css: { cssMap: unknown }
        customSections: Record<string, { encoding: string, content: unknown }>
      }
    }
    const main = await read('main')
    const keys = Object.keys(main.customSections).filter(key =>
      key.endsWith('.lynx-sheet')
    )
    expect(keys).toHaveLength(1)
    const section = main.customSections[keys[0]!]!
    expect(section.encoding).toBe('CSS')
    expect(JSON.stringify(section.content)).toContain('.private-card')
    expect(JSON.stringify(main.css.cssMap)).toContain('.document-card')
    expect(JSON.stringify(main.css.cssMap)).not.toContain('.private-card')
    expect(JSON.stringify(await read('other'))).not.toContain('.lynx-sheet')
    const files = await fs.readdir(tmp)
    expect(files.some(file => file.endsWith('.lynx-sheet'))).toBe(false)
  } finally {
    rstest.unstubAllEnvs()
    await fs.rm(tmp, { recursive: true, force: true })
  }
})
