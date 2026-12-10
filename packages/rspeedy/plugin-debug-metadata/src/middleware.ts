// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { URL } from 'node:url'
import type { URLSearchParams } from 'node:url'

import type { Rspack } from '@rsbuild/core'

import { knownFields, resolveField } from '@lynx-js/debug-metadata'
import type { DebugMetadataAsset, QueryParams } from '@lynx-js/debug-metadata'

import {
  attachBytecodeDebugInfo,
  getLazyDebugInfo,
  parseDebugInfoUnits,
} from './collectors/bytecode-debug-info.js'
import type { LazyDebugInfoMap } from './collectors/bytecode-debug-info.js'
import { DEBUG_METADATA_ASSET_NAME } from './constants.js'

/**
 * Connect-style middleware. Loosely typed so it can plug into rsbuild,
 * vite, or a bare node HTTP server without taking a hard dependency on
 * `connect`'s types.
 */
type Middleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next: (err?: unknown) => void,
) => void

/**
 * Lazily-acquired compiler reference. The rsbuild plugin's
 * `setupMiddlewares` callback runs before `onAfterCreateCompiler`, so
 * the compiler may be `null` at middleware-construction time; we
 * dereference at request time.
 */
export interface CompilerHandle {
  compiler: Rspack.Compiler | Rspack.MultiCompiler | null
}

/** @internal */
export interface MiddlewareOptions {
  compilerHandle: CompilerHandle
  lazyDebugInfo?: LazyDebugInfoMap
}

const FIELDS_REQUIRING_BYTECODE_DEBUG_INFO = new Set([
  'bytecode-debug-info',
  'artifact',
  'artifacts',
])

/**
 * Build the connect-style middleware that backs the
 * `debug-metadata.json` dev-server endpoints.
 *
 * Schema-agnostic: all the lookup logic lives in
 * `@lynx-js/debug-metadata`'s `FIELDS` registry. Adding a new
 * queryable field only needs a one-line change in the protocol
 * library — no edits here.
 *
 * Handles `?field=<name>` queries against `debug-metadata.json`,
 * dispatched through `resolveField()`. The resolver's `payload` hook
 * (when present) is applied automatically — e.g. `?field=source-map`
 * returns the raw Source Map v3, not the `SourceMapDebugSource`
 * wrapper.
 *
 * @internal
 */
export function createDebugMetadataMiddleware(
  options: MiddlewareOptions,
): Middleware {
  return (req, res, next) => {
    if (!req.url) return next()

    let url: URL
    try {
      url = new URL(req.url, 'http://localhost')
    } catch {
      return next()
    }

    if (!url.pathname.endsWith(`/${DEBUG_METADATA_ASSET_NAME}`)) return next()
    if (url.search === '') return next()

    const field = url.searchParams.get('field')
    if (field === null) return next()

    if (!knownFields().includes(field)) {
      respondJSON(res, 400, {
        error: 'invalid_field',
        message: `Unknown field=${JSON.stringify(field)}.`,
        allowed: knownFields(),
      })
      return
    }

    handleQuery({
      metadataDir: dirnameOf(url.pathname),
      field,
      params: paramsFromSearch(url.searchParams),
      url,
      options,
      res,
    }).catch((err: unknown) => {
      respondJSON(res, 500, {
        error: 'metadata_read_error',
        message: (err as Error)?.message ?? 'unknown error',
      })
    })
  }
}

async function handleQuery(args: {
  metadataDir: string
  field: string
  params: QueryParams
  url: URL
  options: MiddlewareOptions
  res: ServerResponse
}): Promise<void> {
  const { metadataDir, field, params, url, options, res } = args
  const metadataPath = `${metadataDir}/${DEBUG_METADATA_ASSET_NAME}`

  const matched = await readMetadataAsset(metadataPath, options)
  if (matched === undefined) {
    respondJSON(res, 404, {
      error: 'metadata_not_found',
      message: `No \`${DEBUG_METADATA_ASSET_NAME}\` adjacent to `
        + `\`${url.pathname}\`. Ensure pluginLynxDebugMetadata is active.`,
    })
    return
  }

  let metadata: DebugMetadataAsset
  try {
    metadata = JSON.parse(matched.json) as DebugMetadataAsset
  } catch (err: unknown) {
    respondJSON(res, 500, {
      error: 'metadata_parse_error',
      message: (err as Error)?.message ?? 'unknown parse error',
    })
    return
  }

  if (
    FIELDS_REQUIRING_BYTECODE_DEBUG_INFO.has(field) && options.lazyDebugInfo
  ) {
    const entry = getLazyDebugInfo(
      options.lazyDebugInfo,
      matched.compiler,
      matched.relPath,
    )
    if (entry) {
      if (!entry.parsed) {
        entry.units = parseDebugInfoUnits(entry.raw)
        entry.parsed = true
      }
      if (entry.units) {
        attachBytecodeDebugInfo(metadata.artifacts, new Map(entry.units))
      }
    }
  }

  const result = resolveField(metadata, field, params)
  if (result === undefined) {
    respondJSON(res, 400, {
      error: 'invalid_field',
      message: `Field \`${field}\` is not registered.`,
      allowed: knownFields(),
    })
    return
  }
  if (!result.found) {
    respondJSON(res, 404, {
      error: 'not_found',
      field,
      query: Object.fromEntries(url.searchParams),
    })
    return
  }
  respondJSON(res, 200, result.payload)
}

function paramsFromSearch(search: URLSearchParams): QueryParams {
  const params: QueryParams = {}
  const path = search.get('path')
  const filename = search.get('filename')
  const key = search.get('key')
  if (path !== null) params.path = path
  if (filename !== null) params.filename = filename
  if (key !== null) params.key = key
  return params
}

function dirnameOf(pathname: string): string {
  const idx = pathname.lastIndexOf('/')
  return idx <= 0 ? '' : pathname.substring(0, idx)
}

/**
 * Read the in-memory `debug-metadata.json` for the given URL pathname
 * using the compiler's `outputFileSystem` (webpack-dev-middleware's
 * memfs in dev, real fs in prod). Returns `undefined` when the asset
 * does not exist (e.g. wrong entry name). Walks every child of a
 * MultiCompiler in turn so multi-env setups (`web` + `lynx`) work.
 */
interface MatchedMetadataAsset {
  json: string
  compiler: Rspack.Compiler
  relPath: string
}

async function readMetadataAsset(
  pathname: string,
  options: MiddlewareOptions,
): Promise<MatchedMetadataAsset | undefined> {
  const handle = options.compilerHandle.compiler
  if (!handle) return undefined
  const compilers = isMultiCompiler(handle) ? handle.compilers : [handle]
  const candidates: {
    compiler: Rspack.Compiler
    relPath: string
    absPath: string
    hasLazyDebugInfo: boolean
  }[] = []
  for (const compiler of compilers) {
    if (!compiler.outputFileSystem) continue
    const resolved = resolveCompilerAssetPath(pathname, compiler)
    if (!resolved) continue
    candidates.push({
      compiler,
      ...resolved,
      hasLazyDebugInfo: options.lazyDebugInfo
        ? getLazyDebugInfo(options.lazyDebugInfo, compiler, resolved.relPath)
          !== undefined
        : false,
    })
  }
  // Prefer compilers that recorded lazy bytecode debug info for this asset
  // before falling back to other compilers. In multi-env builds (e.g. `web` +
  // `lynx` or multiple `lynx-*` envs) sharing an `outputPath` and
  // `outputFileSystem`, an earlier compiler (such as `web`) can read the same
  // `debug-metadata.json` file even though a later `lynx` compiler produced it
  // and owns its `lazyDebugInfo` entry.
  candidates.sort(
    (a, b) => Number(b.hasLazyDebugInfo) - Number(a.hasLazyDebugInfo),
  )
  for (const candidate of candidates) {
    const json = await readAssetFromFs(candidate.absPath, candidate.compiler)
    if (json !== undefined) {
      return {
        json,
        compiler: candidate.compiler,
        relPath: candidate.relPath,
      }
    }
  }
  return undefined
}

function isMultiCompiler(
  c: Rspack.Compiler | Rspack.MultiCompiler,
): c is Rspack.MultiCompiler {
  return Array.isArray((c as Rspack.MultiCompiler).compilers)
}

function resolveCompilerAssetPath(
  pathname: string,
  compiler: Rspack.Compiler,
): { relPath: string, absPath: string } | undefined {
  const outputPath = compiler.outputPath
    ?? compiler.options?.output?.path
    ?? ''
  const publicPathPrefix = extractPublicPathPrefix(
    compiler.options?.output?.publicPath,
  )
  let stripped = pathname
  if (
    publicPathPrefix
    && (stripped === publicPathPrefix
      || stripped.startsWith(`${publicPathPrefix}/`))
  ) {
    stripped = stripped.slice(publicPathPrefix.length)
  }
  const relPath = stripped.replace(/^\/+/, '')
  const absPath = joinOutputPath(outputPath, relPath)
  if (absPath === undefined) {
    return undefined
  }
  return { relPath, absPath }
}

function readAssetFromFs(
  absPath: string,
  compiler: Rspack.Compiler,
): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    if (!compiler.outputFileSystem) {
      resolve(undefined)
      return
    }
    compiler.outputFileSystem.readFile(absPath, (err, data) => {
      if (err) {
        if (err.code === 'ENOENT') {
          resolve(undefined)
          return
        }
        reject(err)
        return
      }
      if (data === undefined) {
        resolve(undefined)
        return
      }
      resolve(typeof data === 'string' ? data : data.toString('utf8'))
    })
  })
}

/**
 * Join `rel` onto `outputPath`, rejecting any path that escapes
 * `outputPath` via `..` traversal. Returns `undefined` for unsafe
 * inputs so the caller can respond with 404 instead of leaking
 * arbitrary filesystem reads.
 */
function joinOutputPath(
  outputPath: string,
  rel: string,
): string | undefined {
  const normalizedRel = rel.replace(/\\/g, '/')
  if (normalizedRel === '' || normalizedRel === '.' || normalizedRel === '..') {
    return undefined
  }
  if (outputPath === '') {
    const safeRel = path.posix.normalize(normalizedRel)
    if (safeRel === '..' || safeRel.startsWith('../')) return undefined
    return safeRel
  }
  const root = path.resolve(outputPath)
  const abs = path.resolve(root, normalizedRel)
  const relToRoot = path.relative(root, abs)
  if (relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) {
    return undefined
  }
  return abs
}

/**
 * Reduce `output.publicPath` to the path-only prefix that lives at the
 * front of incoming request URLs, so the middleware can strip it before
 * mapping the URL to `outputFileSystem`. Returns `''` when there is no
 * prefix to strip (root publicPath, `'auto'`, missing, or a function
 * that throws / returns a non-string when invoked with empty pathData).
 *
 * The returned prefix always has a leading slash (request pathnames do
 * too), so a relative `publicPath` like `'assets/'` still matches.
 *
 * - `'http://host:port/assets/'`               → `'/assets'`
 * - `'//cdn.example.com/assets/'`              → `'/assets'`
 * - `'/assets/'`                               → `'/assets'`
 * - `'assets/'`                                → `'/assets'`
 * - `() => '/build/'`                          → `'/build'`
 * - `'/'` / `'auto'` / `undefined`             → `''`
 * - `({ chunk }) => '/build/' + chunk.hash`    → `''` (function
 *   threw because we passed an empty pathData; a publicPath that
 *   depends on per-chunk data cannot be statically resolved for the
 *   middleware's request-time strip).
 */
function extractPublicPathPrefix(
  publicPath: Rspack.PublicPath | undefined,
): string {
  let resolved: string | undefined
  if (typeof publicPath === 'string') {
    resolved = publicPath
  } else if (typeof publicPath === 'function') {
    try {
      const out = (publicPath as (...args: unknown[]) => string)({})
      resolved = typeof out === 'string' ? out : undefined
    } catch {
      resolved = undefined
    }
  }
  if (resolved === undefined) return ''
  if (resolved === 'auto' || resolved === '/' || resolved === '') return ''
  let pathPart = resolved
  if (/^https?:\/\//.test(resolved)) {
    try {
      pathPart = new URL(resolved).pathname
    } catch {
      return ''
    }
  } else if (resolved.startsWith('//')) {
    try {
      pathPart = new URL(`https:${resolved}`).pathname
    } catch {
      return ''
    }
  }
  const trimmed = pathPart.replace(/\/+$/, '')
  if (trimmed === '') return ''
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`
}

function respondJSON(
  res: ServerResponse,
  status: number,
  body: unknown,
): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}
