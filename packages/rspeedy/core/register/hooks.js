// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

// Copyright 2024 Bloomberg Finance L.P.
// Distributed under the terms of the Apache 2.0 license.

// @ts-check

import nodeModule from 'node:module'
import { URL } from 'node:url'

/**
 * @typedef {import('./data').Options} Options
 */

/**
 * @type {{ transpileModule: (source: string, options: { compilerOptions: { module: number; target: number }; fileName: string }) => { outputText: string } } | null}
 */
let typescript7 = null

/**
 * @type {{ active: boolean; port: import('worker_threads').MessagePort | null; options: Options | null }}
 */
const state = {
  active: true,
  port: null,
  options: null,
}

/**
 * @typedef {import('./data').Data} Data
 */

/**
 * The `initialize` hook provides a way to define a custom function that runs in the hooks thread
 * when the hooks module is initialized. Initialization happens when the hooks module is registered via `register`.
 *
 * This hook can receive data from a `register` invocation, including ports and other transferable objects.
 * The return value of `initialize` can be a `Promise`, in which case it will be awaited before the main application thread execution resumes.
 *
 * @type {import('module').InitializeHook<Data>}
 */
export const initialize = function initialize(
  data,
) {
  state.options = data.options ?? { resolve: true, load: true }
  state.port = data.port
  data.port.on('message', onMessage)
}

/**
 * The `resolve` hook chain is responsible for resolving file URL for a given module specifier and parent URL, and optionally its format (such as `'module'`) as a hint to the `load` hook.
 * If a format is specified, the load hook is ultimately responsible for providing the final `format` value (and it is free to ignore the hint provided by `resolve`);
 * if `resolve` provides a format, a custom `load` hook is required even if only to pass the value to the Node.js default `load` hook.
 *
 * @type {import('module').ResolveHook}
 */
export const resolve = async function resolve(
  specifier,
  context,
  nextResolve,
) {
  if (!state.options?.resolve) {
    return nextResolve(specifier, context)
  }

  try {
    return await nextResolve(specifier, context)
  } catch (err) {
    const url = parseURL(err?.url)
    if (
      state.active && url?.pathname.endsWith('.js')
    ) {
      try {
        return await nextResolve(
          // Try `.ts` when resolve failed.
          url.pathname.slice(0, -'.js'.length) + '.ts',
          context,
        )
      } catch {
        // Can't not resolve `.ts`, too.
        // Throw the original error.
        throw err
      }
    }
    throw err
  }
}

/**
 * The `load` hook provides a way to define a custom method of determining how a URL should be interpreted, retrieved, and parsed.
 * It is also in charge of validating the import assertion.
 *
 * @type {import('module').LoadHook}
 */
export const load = async function load(url, context, nextLoad) {
  if (!state.options?.load) {
    return nextLoad(url, context)
  }

  const fullURL = parseURL(url)

  if (!fullURL) {
    return nextLoad(url, context)
  }

  const { pathname } = fullURL

  const isCts = pathname.endsWith('.cts')

  if (
    !(pathname.endsWith('.ts')
      || pathname.endsWith('.mts')
      || isCts)
    || !state.active
  ) {
    return nextLoad(url, context)
  }

  const result = await nextLoad(url, { ...context, format: 'module' })
  const transformedSource = await transformTypeScript(
    // @ts-expect-error result.source should not be `undefined`
    result.source.toString(),
    pathname,
  )

  return {
    format: isCts ? 'commonjs' : 'module',
    shortCircuit: true,
    source: transformedSource + '\n//# sourceURL=' + url,
  }
}

/**
 * Transform a TypeScript source file to JavaScript.
 *
 * Node.js ships a built-in type stripper since v22.13. For older Node.js
 * versions, TypeScript 5 and 6 keep the legacy compiler API at the package
 * root and use `ts-blank-space`. TypeScript 7 removed that API, so projects on
 * TypeScript 7 use the new synchronous compiler API under `typescript/sync`.
 *
 * @param {string} source - The TypeScript source.
 * @param {string} fileName - The file name of the source.
 * @returns {Promise<string>} The transformed JavaScript source.
 */
async function transformTypeScript(source, fileName) {
  // eslint-disable-next-line n/no-unsupported-features/node-builtins
  const stripTypeScriptTypes = nodeModule.stripTypeScriptTypes
  if (typeof stripTypeScriptTypes === 'function') {
    return stripTypeScriptTypes(source, { mode: 'strip' })
  }

  const typescript = await import('typescript')
  if (typeof typescript.default?.createSourceFile === 'function') {
    const { default: tsBlankSpace } = await import('ts-blank-space')
    return tsBlankSpace(source)
  }

  const compiler = await getTypeScript7()
  if (typeof compiler.transpileModule !== 'function') {
    throw new Error(
      'Loading TypeScript config files with TypeScript 7.0 requires Node.js >= 22.13',
    )
  }
  return compiler.transpileModule(source, {
    compilerOptions: {
      // ModuleKind.ESNext and ScriptTarget.ESNext
      module: 99,
      target: 99,
    },
    fileName,
  }).outputText
}

/**
 * Load the TypeScript 7 synchronous compiler API.
 *
 * TypeScript 7.1 exports it as `typescript/sync`; TypeScript 7.0 exported it
 * as `typescript/unstable/sync`.
 *
 * @returns {Promise<NonNullable<typeof typescript7>>} The TypeScript 7 compiler.
 */
async function getTypeScript7() {
  if (typescript7) {
    return typescript7
  }

  // Keep the subpaths in variables so the TypeScript version used to typecheck
  // this file does not need to know about the TypeScript 7-only modules.
  for (const specifier of ['typescript/sync', 'typescript/unstable/sync']) {
    try {
      const { API } = await import(specifier)
      typescript7 = new API({ cwd: process.cwd() })
      return typescript7
    } catch (error) {
      if (
        error?.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED'
        && error?.code !== 'ERR_MODULE_NOT_FOUND'
      ) {
        throw error
      }
    }
  }

  throw new Error('Cannot find the TypeScript 7 synchronous compiler API')
}

/**
 * The callback of the `onmessage` of worker_thread.
 *
 * @param {string} message - The posted message from main-thread
 */
function onMessage(message) {
  if (message === 'deactivate') {
    state.active = false
  }
  state.port?.off('message', onMessage)
}

/**
 * Similar with `URL.parse(url, 'file://')`.
 *
 * We are doing this since `URL.parse` is only supported in NodeJS 22.
 *
 * @param {string | undefined | null} url - The url string.
 * @returns {URL | null} The URL parsed by `new URL`
 */
function parseURL(url) {
  if (url === null || url === undefined) {
    return null
  }

  try {
    return new URL(url, 'file://')
  } catch {
    return null
  }
}
