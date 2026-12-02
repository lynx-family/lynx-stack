// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'

import type { Rspack } from '@rsbuild/core'

export interface CachedPreprocessorLoaderOptions {
  loader: string
  options?: Record<string, unknown> | undefined
}

type LoaderCallback = ReturnType<Rspack.LoaderContext['async']>

interface CachedResult {
  css?: string | Buffer | undefined
  map?: Parameters<LoaderCallback>[2]
  error?: Error | undefined
  cacheable: boolean
  fileDependencies: string[]
  contextDependencies: string[]
  missingDependencies: string[]
  warnings: Error[]
  errors: Error[]
}

type PreprocessorLoaderFn = (
  this: Rspack.LoaderContext,
  content: string,
  map?: unknown,
  meta?: unknown,
) => Promise<void> | void

const compilationCaches = new WeakMap<
  object,
  Map<string, Promise<CachedResult>>
>()
const loaderCache = new Map<string, Promise<PreprocessorLoaderFn>>()
const refIds = new WeakMap<object, number>()
let nextRefId = 1

function stripCssId(query: string): string {
  if (!query || !query.includes('cssId')) {
    return query
  }
  const params = new URLSearchParams(query)
  params.delete('cssId')
  const rest = params.toString()
  return rest ? `?${rest}` : ''
}

function getRefId(value: object): string {
  let id = refIds.get(value)
  if (id === undefined) {
    id = nextRefId++
    refIds.set(value, id)
  }
  return `__ref:${id}`
}

function serializeKey(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (
      typeof v === 'function'
      || (typeof v === 'object'
        && v !== null
        && !Array.isArray(v)
        && Object.getPrototypeOf(v) !== Object.prototype)
    ) {
      return getRefId(v)
    }
    return v
  })
}

function loadPreprocessorLoader(
  loader: string,
): Promise<PreprocessorLoaderFn> {
  let pending = loaderCache.get(loader)
  if (!pending) {
    pending = import(pathToFileURL(loader).href).then((mod: {
      default: PreprocessorLoaderFn | { default: PreprocessorLoaderFn }
    }) => (typeof mod.default === 'function'
      ? mod.default
      : mod.default.default)
    )
    loaderCache.set(loader, pending)
  }
  return pending
}

function runPreprocessorLoader(
  ctx: Rspack.LoaderContext,
  loaderFn: PreprocessorLoaderFn,
  source: string,
  inputMap: unknown,
  inputMeta: unknown,
  options: Record<string, unknown>,
): Promise<CachedResult> {
  let cacheable = true
  const warnings: Error[] = []
  const errors: Error[] = []

  return new Promise<CachedResult>((resolve) => {
    const done: LoaderCallback = (error, css, map) => {
      resolve({
        ...(error ? { error } : { css, map }),
        cacheable,
        fileDependencies: ctx.getDependencies(),
        contextDependencies: ctx.getContextDependencies(),
        missingDependencies: ctx.getMissingDependencies(),
        warnings,
        errors,
      })
    }

    const proxy = Object.create(ctx, {
      query: { configurable: true, value: options },
      getOptions: { configurable: true, value: () => options },
      async: { configurable: true, value: () => done },
      cacheable: {
        configurable: true,
        value: (flag = true) => {
          cacheable = flag
          ctx.cacheable(flag)
        },
      },
      emitWarning: {
        configurable: true,
        value: (warning: Error) => {
          warnings.push(warning)
          ctx.emitWarning(warning)
        },
      },
      emitError: {
        configurable: true,
        value: (error: Error) => {
          errors.push(error)
          ctx.emitError(error)
        },
      },
    }) as Rspack.LoaderContext

    void loaderFn.call(proxy, source, inputMap, inputMeta)
  })
}

export default async function cachedPreprocessorLoader(
  this: Rspack.LoaderContext<CachedPreprocessorLoaderOptions>,
  source: string,
  inputMap?: unknown,
  inputMeta?: unknown,
): Promise<void> {
  const callback = this.async()
  try {
    const { loader, options = {} } = this.getOptions()
    const loaderFn = await loadPreprocessorLoader(loader)

    const compilation = this._compilation as object
    let cache = compilationCaches.get(compilation)
    if (!cache) {
      cache = new Map()
      compilationCaches.set(compilation, cache)
    }

    const key = createHash('sha256')
      .update(
        serializeKey({
          loader,
          options,
          resourcePath: this.resourcePath,
          resourceQuery: stripCssId(this.resourceQuery),
          source,
          inputMap,
          sourceMap: this.sourceMap,
          mode: this.mode,
          rootContext: this.rootContext,
        }),
      )
      .digest('hex')

    let compiledHere = false
    let task = cache.get(key)
    if (!task) {
      compiledHere = true
      task = runPreprocessorLoader(
        this,
        loaderFn,
        source,
        inputMap,
        inputMeta,
        options,
      )
      cache.set(key, task)
    }

    const result = await task

    if (!compiledHere) {
      if (!result.cacheable) {
        this.cacheable(false)
      }
      for (const file of result.fileDependencies) this.addDependency(file)
      for (const dir of result.contextDependencies) {
        this.addContextDependency(dir)
      }
      for (const missing of result.missingDependencies) {
        this.addMissingDependency(missing)
      }
      for (const warning of result.warnings) this.emitWarning(warning)
      for (const error of result.errors) this.emitError(error)
    }

    if (result.error) {
      callback(result.error)
      return
    }

    callback(null, result.css!, result.map)
  } catch (err) {
    callback(err as Error)
  }
}
