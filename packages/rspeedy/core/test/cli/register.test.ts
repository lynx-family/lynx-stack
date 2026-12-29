// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { execFile } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import { describe, expect, test } from '@rstest/core'

describe('register - hooks', () => {
  const registerPath = pathToFileURL(
    path.resolve(__dirname, './fixtures/register.js'),
  ).toString()

  const execFileAsync = promisify(execFile)
  function runWithRegister(script: string) {
    return execFileAsync(process.execPath, ['--import', registerPath, script])
  }

  describe('load', () => {
    test('load with query', async () => {
      const { stdout } = await runWithRegister(
        path.resolve(__dirname, './fixtures/register/with-query.ts'),
      )

      expect(stdout).toMatchInlineSnapshot(`
        "42
        42
        "
      `)
    })
  })

  test('load .ts config when the project uses TypeScript 7', async () => {
    const packageRoot = path.resolve(__dirname, '../..')
    const consumerDir = await mkdtemp(
      path.join(tmpdir(), 'rspeedy-register-ts7-'),
    )
    try {
      const packageDir = path.join(
        consumerDir,
        'node_modules/@lynx-js/rspeedy',
      )
      const distDir = path.join(packageDir, 'dist')
      await mkdir(distDir, { recursive: true })
      await writeFile(
        path.join(packageDir, 'package.json'),
        JSON.stringify({
          name: '@lynx-js/rspeedy',
          type: 'module',
          exports: {
            '.': './dist/index.js',
            './dist/register/index.js': './dist/register/index.js',
          },
        }),
      )

      // Build the register hook from the real rslib config into the consumer's
      // node_modules so it resolves packages the same way as a published install.
      await execFileAsync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          [
            `import { createRslib, loadConfig } from '@rslib/core'`,
            `const cwd = process.env['RSLIB_ROOT']`,
            `const { content } = await loadConfig({ cwd })`,
            `const registerLib = content.lib.find((lib) =>`,
            `  lib.source?.entry &&`,
            `  Object.keys(lib.source.entry).some((name) => name.startsWith('register/'))`,
            `)`,
            `registerLib.output = {`,
            `  ...registerLib.output,`,
            `  distPath: { root: process.env['RSLIB_DIST'] },`,
            `}`,
            `const rslib = await createRslib({`,
            `  cwd,`,
            `  config: { ...content, lib: [registerLib], plugins: [] },`,
            `})`,
            `await rslib.build()`,
          ].join('\n'),
        ],
        {
          cwd: packageRoot,
          env: { ...process.env, RSLIB_ROOT: packageRoot, RSLIB_DIST: distDir },
        },
      )

      // Use the workspace's TypeScript 7 package as the consumer's TypeScript.
      await symlink(
        await realpath(
          path.resolve(packageRoot, '../../../node_modules/@typescript/native'),
        ),
        path.join(consumerDir, 'node_modules/typescript'),
        'junction',
      )

      await writeFile(
        path.join(consumerDir, 'package.json'),
        JSON.stringify({ name: 'consumer', type: 'module', private: true }),
      )
      await writeFile(
        path.join(consumerDir, 'config.ts'),
        'const value: number = 42\nexport default { value }\n',
      )
      await writeFile(
        path.join(consumerDir, 'run.mjs'),
        [
          `import { register } from '@lynx-js/rspeedy/dist/register/index.js'`,
          `const unregister = register({ load: true, resolve: true })`,
          'try {',
          `  const mod = await import('./config.ts')`,
          `  console.log(JSON.stringify(mod.default))`,
          '} finally {',
          '  unregister()',
          '}',
          '',
        ].join('\n'),
      )

      const { stdout } = await execFileAsync(
        process.execPath,
        [path.join(consumerDir, 'run.mjs')],
        { cwd: consumerDir },
      )

      expect(stdout.trim()).toBe('{"value":42}')
    } finally {
      await rm(consumerDir, { recursive: true, force: true })
    }
  }, 30_000)

  describe('Error cases', () => {
    test('resolve non exist package', async () => {
      await expect(() =>
        runWithRegister(
          path.resolve(__dirname, './fixtures/invalid-config/resolve-error.ts'),
        )
      ).rejects.toThrowError(`Cannot find package 'non-exist-pkg'`)
    })

    test('resolve non exist module', async () => {
      await expect(() =>
        runWithRegister(
          path.resolve(
            __dirname,
            './fixtures/invalid-config/resolve-error-2.ts',
          ),
        )
      ).rejects.toThrowError(
        `Cannot find module '${
          path.resolve(
            __dirname,
            './fixtures/invalid-config/non-exist-module.js',
          )
        }'`,
      )
    })
  })
})
