// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { runInNewContext } from 'node:vm'

import { createRsbuild } from '@rsbuild/core'
import { expect, test } from 'vitest'

import { pluginStubLayers } from './stub-layers.plugin.js'
import { pluginExternalBundle } from '../src/index.js'

test('an app can add its own bundle alongside the framework bundle', async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'lynx-app-'))
  try {
    writeFileSync(
      path.join(cwd, 'index.js'),
      `
      import { formatPrice } from '@framework/utils'
      import { product } from '@shop/catalog'

      globalThis.label = product.name + ' ' + formatPrice(product.price)
    `,
    )

    const rsbuild = await createRsbuild({
      cwd,
      rsbuildConfig: {
        environments: { lynx: {} },
        source: {
          entry: { main: { import: './index.js', layer: 'BACKGROUND_LAYER' } },
        },
        output: { filename: { js: 'main.js' }, assetPrefix: '/' },
        plugins: [
          pluginStubLayers(),
          pluginExternalBundle({
            externals: {
              '@framework/utils': {
                url: 'https://example.com/framework.bundle',
                background: { sectionPath: 'utils' },
                async: false,
              },
            },
          }),
          pluginExternalBundle({
            externals: {
              '@shop/catalog': {
                url: 'https://example.com/shop.bundle',
                background: { sectionPath: 'catalog' },
                async: false,
              },
            },
          }),
        ],
      },
    })
    await rsbuild.build()

    const app = {
      label: '',
      lynx: {
        fetchBundle: (url: string) => ({ wait: () => ({ code: 0, url }) }),
        getCustomSectionSync: () => undefined,
        loadScript(section: string, { bundleName }: { bundleName: string }) {
          if (
            bundleName === 'https://example.com/framework.bundle'
            && section === 'utils'
          ) {
            return { formatPrice: (price: number) => '$' + price }
          }
          if (
            bundleName === 'https://example.com/shop.bundle'
            && section === 'catalog'
          ) {
            return { product: { name: 'Coffee', price: 5 } }
          }
          throw new Error(`Unexpected section ${section} in ${bundleName}`)
        },
      },
    }
    runInNewContext(
      readFileSync(path.join(cwd, 'dist/static/js/main.js'), 'utf8'),
      app,
    )
    expect(app.label).toBe('Coffee $5')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
