// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import type { RsbuildPlugin } from '@rsbuild/core'
import { pluginLess } from '@rsbuild/plugin-less'
import { pluginSass } from '@rsbuild/plugin-sass'
import { describe, expect, test } from '@rstest/core'

import { createStubRspeedy as createRspeedy } from './createRspeedy.js'
import { pluginReactLynx } from '../src/pluginReactLynx.js'

const require = createRequire(import.meta.url)

interface SassLikeImplementation {
  info: string
  compileStringAsync: (
    source: string,
    options?: { url?: URL, [key: string]: unknown },
  ) => Promise<unknown>
  initAsyncCompiler: () => Promise<{
    compileStringAsync: (
      source: string,
      options?: { url?: URL, [key: string]: unknown },
    ) => Promise<unknown>
    dispose: () => Promise<void>
  }>
}

interface LessLikeImplementation {
  render: (
    input: string,
    options?: { filename?: string, [key: string]: unknown },
  ) => Promise<unknown>
  [key: string]: unknown
}

function createCountingSassImplementation(): {
  implementation: SassLikeImplementation
  countFor: (filePath: string) => number
} {
  const realSass = require(
    require.resolve('sass-embedded', {
      paths: [path.dirname(require.resolve('@rsbuild/plugin-sass'))],
    }),
  ) as SassLikeImplementation
  const calls: string[] = []
  const record = (options?: { url?: URL }): void => {
    if (options?.url?.protocol === 'file:') {
      calls.push(path.normalize(fileURLToPath(options.url)))
    }
  }

  return {
    implementation: {
      info: realSass.info,
      compileStringAsync(source, options) {
        record(options)
        return realSass.compileStringAsync(source, options)
      },
      async initAsyncCompiler() {
        const compiler = await realSass.initAsyncCompiler()
        return {
          compileStringAsync(source, options) {
            record(options)
            return compiler.compileStringAsync(source, options)
          },
          dispose: () => compiler.dispose(),
        }
      },
    },
    countFor(filePath: string) {
      const target = path.normalize(filePath)
      return calls.filter(item => item === target).length
    },
  }
}

function createCountingLessImplementation(): {
  implementation: LessLikeImplementation
  countFor: (filePath: string) => number
} {
  const realLess = require(
    require.resolve('less', {
      paths: [path.dirname(require.resolve('@rsbuild/plugin-less'))],
    }),
  ) as LessLikeImplementation
  const calls: string[] = []
  const implementation = Object.assign(
    Object.create(realLess) as LessLikeImplementation,
    {
      render(
        input: string,
        options?: { filename?: string, [key: string]: unknown },
      ) {
        if (options?.filename) {
          calls.push(path.normalize(options.filename))
        }
        return realLess.render(input, options)
      },
    },
  )

  return {
    implementation,
    countFor(filePath: string) {
      const target = path.normalize(filePath)
      return calls.filter(item => item === target).length
    },
  }
}

function pluginFixIgnoreCssLoaderTsForTests(): RsbuildPlugin {
  return {
    name: 'test:fix-ignore-css-loader-ts',
    pre: ['lynx:react'],
    setup(api) {
      api.modifyBundlerChain((chain, { CHAIN_ID }) => {
        for (
          const ruleName of [
            'css:react:main-thread',
            'sass:react:main-thread',
            'less:react:main-thread',
          ]
        ) {
          const use = chain.module.rules.get(ruleName)?.uses.get(
            CHAIN_ID.USE.IGNORE_CSS,
          )
          const loaderPath = use?.get('loader')
          if (
            loaderPath
            && !loaderPath.endsWith('.js')
            && !loaderPath.endsWith('.ts')
          ) {
            use.loader(`${loaderPath}.ts`)
          }
        }
      })
    },
  }
}

async function writeFiles(
  root: string,
  files: Record<string, string>,
): Promise<void> {
  await Promise.all(
    Object.entries(files).map(async ([rel, content]) => {
      const fullPath = path.join(root, rel)
      await mkdir(path.dirname(fullPath), { recursive: true })
      await writeFile(fullPath, content, 'utf8')
    }),
  )
}

describe('CSS preprocessor cache', () => {
  test(
    'reuses Sass and Less compilation across main-thread, background, and scoped cssId queries',
    async () => {
      const root = await realpath(
        await mkdtemp(path.join(tmpdir(), 'rspeedy-preproc-cache-')),
      )
      const dist = path.join(root, 'dist')
      const sassCounter = createCountingSassImplementation()
      const lessCounter = createCountingLessImplementation()

      try {
        await writeFiles(root, {
          'src/_tokens.scss': '$accent: #112233;\n',
          'src/_vars.scss': '@forward "./tokens";\n',
          'src/App.module.scss': [
            '@use "./vars" as v;',
            '.title { color: v.$accent; }',
          ].join('\n'),
          'src/global.scss': [
            '@import "./vars";',
            '.root { background-color: $accent; }',
          ].join('\n'),
          'src/less-vars.less': '@lessColor: #223344;\n',
          'src/Card.module.less': [
            '@import "./less-vars.less";',
            '.card { border-color: @lessColor; }',
          ].join('\n'),
          'src/CompA.jsx': [
            'import styles from "./App.module.scss";',
            'import card from "./Card.module.less";',
            'import "./global.scss";',
            'export function CompA() { return <view className={`${styles.title} ${card.card}`} />; }',
          ].join('\n'),
          'src/CompB.jsx': [
            'import styles from "./App.module.scss";',
            'import card from "./Card.module.less";',
            'export function CompB() { return <view className={`${styles.title} ${card.card}`} />; }',
          ].join('\n'),
          'src/index.jsx': [
            'import { root } from "@lynx-js/react";',
            'import { CompA } from "./CompA.jsx";',
            'import { CompB } from "./CompB.jsx";',
            'root.render(<view><CompA /><CompB /></view>);',
          ].join('\n'),
        })

        const rsbuild = await createRspeedy({
          rspeedyConfig: {
            source: { entry: { main: path.join(root, 'src/index.jsx') } },
            output: { distPath: { root: dist }, filenameHash: false },
            plugins: [
              pluginReactLynx({ enableRemoveCSSScope: false }),
              pluginSass({
                sassLoaderOptions: {
                  implementation: sassCounter.implementation,
                },
              }),
              pluginLess({
                lessLoaderOptions: {
                  implementation: lessCounter.implementation,
                },
              }),
              pluginFixIgnoreCssLoaderTsForTests(),
            ],
          },
        })

        await rsbuild.build()

        // Without caching: module files run 4 times (2 layers x 2 cssIds)
        // and global.scss runs 2 times (2 layers).
        expect(
          sassCounter.countFor(path.join(root, 'src/App.module.scss')),
        ).toBe(1)
        expect(sassCounter.countFor(path.join(root, 'src/global.scss'))).toBe(1)
        expect(
          lessCounter.countFor(path.join(root, 'src/Card.module.less')),
        ).toBe(1)

        const mainThreadJs = await readFile(
          path.join(dist, '.lynx/main/main-thread.js'),
          'utf8',
        )
        const backgroundJs = await readFile(
          path.join(dist, '.lynx/main/background.js'),
          'utf8',
        )
        const css = await readFile(
          path.join(dist, '.lynx/main/main.css'),
          'utf8',
        )

        expect(mainThreadJs).toContain('title')
        expect(mainThreadJs).toContain('card')
        expect(backgroundJs).toContain('title')
        expect(backgroundJs).toContain('card')
        expect(css).toContain('#112233')
        expect(css).toContain('#223344')
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    },
    60_000,
  )

  test(
    'isolates cache entries when query-dependent additionalData differs',
    async () => {
      const root = await realpath(
        await mkdtemp(path.join(tmpdir(), 'rspeedy-preproc-opts-')),
      )
      const dist = path.join(root, 'dist')
      const sassCounter = createCountingSassImplementation()

      try {
        await writeFiles(root, {
          'src/card.module.scss': '.card { background-color: $injected; }\n',
          'src/index.jsx': [
            'import { root } from "@lynx-js/react";',
            'import light from "./card.module.scss?variant=light";',
            'import dark from "./card.module.scss?variant=dark";',
            'root.render(<view className={`${light.card} ${dark.card}`} />);',
          ].join('\n'),
        })

        const rsbuild = await createRspeedy({
          rspeedyConfig: {
            source: { entry: { main: path.join(root, 'src/index.jsx') } },
            output: { distPath: { root: dist }, filenameHash: false },
            plugins: [
              pluginReactLynx(),
              pluginSass({
                sassLoaderOptions: {
                  implementation: sassCounter.implementation,
                  additionalData(content, loaderContext) {
                    const bg = loaderContext.resourceQuery.includes('dark')
                      ? '#101010'
                      : '#f0f0f0'
                    const source = typeof content === 'string'
                      ? content
                      : content.toString('utf8')
                    return `$injected: ${bg};\n${source}`
                  },
                },
              }),
              pluginFixIgnoreCssLoaderTsForTests(),
            ],
          },
        })

        await rsbuild.build()

        // 2 variants across 2 layers (4 executions) -> 2 unique compilations.
        expect(
          sassCounter.countFor(path.join(root, 'src/card.module.scss')),
        ).toBe(2)

        const css = await readFile(
          path.join(dist, '.lynx/main/main.css'),
          'utf8',
        )
        expect(css).toContain('#101010')
        expect(css).toContain('#f0f0f0')
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    },
    60_000,
  )

  test(
    'updates both layers on HMR when shared Sass or Less variables change',
    async () => {
      const root = await realpath(
        await mkdtemp(path.join(tmpdir(), 'rspeedy-preproc-hmr-')),
      )
      const dist = path.join(root, 'dist')
      const sassCounter = createCountingSassImplementation()
      const lessCounter = createCountingLessImplementation()

      await writeFiles(root, {
        'src/_tokens.scss': '$fg: #112233;\n$cls: alpha;\n',
        'src/_vars.scss': '@forward "./tokens";\n',
        'src/_mixins.scss': '@mixin bg { background-color: #445566; }\n',
        'src/App.module.scss': [
          '@use "./vars" as v;',
          '@import "./mixins";',
          '.#{v.$cls} {',
          '  color: v.$fg;',
          '  @include bg;',
          '}',
        ].join('\n'),
        'src/theme.less': '@accent: #334455;\n@name: panelA;\n',
        'src/Panel.module.less': [
          '@import "./theme.less";',
          '.@{name} { border-color: @accent; }',
        ].join('\n'),
        'src/index.jsx': [
          'import { root } from "@lynx-js/react";',
          'import styles from "./App.module.scss";',
          'import panel from "./Panel.module.less";',
          'root.render(<view className={`${Object.values(styles).join(" ")} ${Object.values(panel).join(" ")}`} />);',
        ].join('\n'),
      })

      const rsbuild = await createRspeedy({
        rspeedyConfig: {
          mode: 'development',
          source: { entry: { main: path.join(root, 'src/index.jsx') } },
          output: { distPath: { root: dist }, filenameHash: false },
          tools: {
            rspack: {
              // Rsbuild defaults `aggregateTimeout` to 0, which lets split FS
              // events from a single `writeFile` land after `lastWatcherStartTime`
              // and trigger a duplicate rebuild via Watchpack's outdated-on-attach.
              watchOptions: { aggregateTimeout: 200 },
            },
          },
          plugins: [
            pluginReactLynx(),
            pluginSass({
              sassLoaderOptions: { implementation: sassCounter.implementation },
            }),
            pluginLess({
              lessLoaderOptions: { implementation: lessCounter.implementation },
            }),
            pluginFixIgnoreCssLoaderTsForTests(),
          ],
        },
      })

      const waiters: Array<{
        match: (isFirst: boolean, modified: Set<string>) => boolean
        resolve: () => void
      }> = []

      rsbuild.onDevCompileDone(({ isFirstCompile, stats }) => {
        const list = 'stats' in stats ? stats.stats : [stats]
        const modified = new Set<string>()
        for (const item of list) {
          for (const file of item.compilation.compiler.modifiedFiles ?? []) {
            modified.add(path.normalize(file))
          }
        }
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (waiters[i]!.match(isFirstCompile, modified)) {
            waiters.splice(i, 1)[0]!.resolve()
          }
        }
      })

      const waitForCompile = (
        match: (isFirst: boolean, modified: Set<string>) => boolean,
        label: string,
      ): Promise<void> =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error(`Timed out waiting for ${label}`)),
            60_000,
          )
          waiters.push({
            match,
            resolve: () => {
              clearTimeout(timer)
              // Yield past Rspack's `process.nextTick(() => this.watch(...))`
              // inside `Watching._done` so the watcher is re-armed before the
              // next edit writes to disk.
              setImmediate(resolve)
            },
          })
        })

      const editAndWait = async (
        relPath: string,
        content: string,
      ): Promise<void> => {
        const fullPath = path.normalize(path.join(root, relPath))
        const done = waitForCompile(
          (_isFirst, modified) => modified.has(fullPath),
          relPath,
        )
        await writeFile(fullPath, content, 'utf8')
        await done
      }

      const appScssPath = path.join(root, 'src/App.module.scss')
      const panelLessPath = path.join(root, 'src/Panel.module.less')
      const cssPath = path.join(dist, '.lynx/main/main.css')
      const mainThreadPath = path.join(dist, '.lynx/main/main-thread.js')
      const backgroundPath = path.join(dist, '.lynx/main/background.js')
      const firstCompile = waitForCompile(
        isFirst => isFirst,
        'initial compile',
      )
      const server = await rsbuild.createDevServer()

      try {
        await firstCompile
        expect(sassCounter.countFor(appScssPath)).toBe(1)
        expect(lessCounter.countFor(panelLessPath)).toBe(1)

        const initialCss = await readFile(cssPath, 'utf8')
        expect(initialCss).toContain('#112233')
        expect(initialCss).toContain('#334455')
        for (const bundlePath of [mainThreadPath, backgroundPath]) {
          const js = await readFile(bundlePath, 'utf8')
          expect(js).toContain('alpha')
          expect(js).not.toContain('beta')
          expect(js).toContain('panelA')
          expect(js).not.toContain('panelB')
        }

        // 1. Modify Sass @use/@forward variable file -> CSS & both layers update
        await editAndWait(
          'src/_tokens.scss',
          '$fg: #abcdef;\n$cls: beta;\n',
        )

        expect(sassCounter.countFor(appScssPath)).toBe(2)
        expect(lessCounter.countFor(panelLessPath)).toBe(1)
        const afterSassUseCss = await readFile(cssPath, 'utf8')
        expect(afterSassUseCss).toContain('#abcdef')
        expect(afterSassUseCss).not.toContain('#112233')
        for (const bundlePath of [mainThreadPath, backgroundPath]) {
          const js = await readFile(bundlePath, 'utf8')
          expect(js).toContain('beta')
          expect(js).not.toContain('alpha')
        }

        // 2. Modify Sass @import mixin file
        await editAndWait(
          'src/_mixins.scss',
          '@mixin bg { background-color: #998877; }\n',
        )

        expect(sassCounter.countFor(appScssPath)).toBe(3)
        expect(await readFile(cssPath, 'utf8')).toContain('#998877')

        // 3. Modify Less @import variable file -> CSS & both layers update
        await editAndWait(
          'src/theme.less',
          '@accent: #778899;\n@name: panelB;\n',
        )

        expect(lessCounter.countFor(panelLessPath)).toBe(2)
        expect(sassCounter.countFor(appScssPath)).toBe(3)
        const afterLessCss = await readFile(cssPath, 'utf8')
        expect(afterLessCss).toContain('#778899')
        expect(afterLessCss).not.toContain('#334455')
        for (const bundlePath of [mainThreadPath, backgroundPath]) {
          const js = await readFile(bundlePath, 'utf8')
          expect(js).toContain('panelB')
          expect(js).not.toContain('panelA')
        }

        // 4. Syntax error in shared variable file, then recover
        await editAndWait(
          'src/_tokens.scss',
          '$fg: ;\n$cls: beta;\n',
        )

        await editAndWait(
          'src/_tokens.scss',
          '$fg: #556677;\n$cls: beta;\n',
        )

        expect(await readFile(cssPath, 'utf8')).toContain('#556677')
      } finally {
        await server.close()
        await rm(root, { recursive: true, force: true })
      }
    },
    180_000,
  )
})
