// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import type * as TS from 'typescript';

export type ScriptThread = 'main' | 'background';

export type IssueCode =
  | 'envelope-error'
  | 'page-error'
  | 'style-error'
  | 'syntax-error'
  | 'unsupported-syntax'
  | 'forbidden-api'
  | 'wrong-thread-global'
  | 'undeclared-global'
  | 'type-error';

export interface CheckIssue {
  line: number;
  column: number;
  code: IssueCode;
  message: string;
  thread?: ScriptThread;
  symbol?: string;
  hint?: string;
}

export interface TypeCheckSection {
  content: string;
  toDocumentOffset: (localOffset: number) => number;
  runtimeAvailableFrom?: number | undefined;
  hasThreadRuntime: boolean;
}

export interface TypeCheckOutcome {
  ran: boolean;
  warning?: string;
}

// Formal parameter list from lynx::runtime::js::AddAppServiceWrapForJsContent
// in core/runtime/js/js_bundle.cc.
export const BACKGROUND_WRAPPER_PARAMS = [
  'require',
  'module',
  'exports',
  'Card',
  'setTimeout',
  'setInterval',
  'clearInterval',
  'clearTimeout',
  'NativeModules',
  'tt',
  'console',
  'Component',
  'TaroLynx',
  'nativeAppId',
  'Behavior',
  'LynxJSBI',
  'lynx',
  'window',
  'document',
  'frames',
  'self',
  'location',
  'navigator',
  'localStorage',
  'history',
  'Caches',
  'screen',
  'alert',
  'confirm',
  'prompt',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'webkit',
  'Reporter',
  'print',
  'global',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

export const BACKGROUND_WRAPPER_PARAM_SET: ReadonlySet<string> = new Set<
  string
>(BACKGROUND_WRAPPER_PARAMS);

const ALLOWED_BACKGROUND_WRAPPER_PARAMS = new Set<string>([
  'NativeModules',
  'cancelAnimationFrame',
  'clearInterval',
  'clearTimeout',
  'console',
  'fetch',
  'lynx',
  'requestAnimationFrame',
  'setInterval',
  'setTimeout',
]);

const RESTRICTED_BACKGROUND_WRAPPER_PARAMS = new Set<string>(
  BACKGROUND_WRAPPER_PARAMS.filter(
    (name) => !ALLOWED_BACKGROUND_WRAPPER_PARAMS.has(name),
  ),
);

const BACKGROUND_GLOBAL_THIS_EXTRAS = new Set<string>([
  'SystemInfo',
  'console',
]);

const BACKGROUND_ONLY_IDENTIFIERS = new Set<string>([
  'NativeModules',
  'fetch',
]);

const COMMONJS_SPECIAL_GLOBALS = new Set<string>([
  'exports',
  'module',
  'require',
]);

// Compiler-only or legacy main-thread APIs disallowed by references/element-papi.md.
const FORBIDDEN_MAIN_THREAD_APIS = new Set<string>([
  '__AddEvent',
  '__CreateFor',
  '__CreateIf',
  '__CreateStyleObject',
  '__SetLepusInitData',
  '__SetStyleObject',
  '__UpdateForChildCount',
  '__UpdateIfNodeIndex',
  '__UpdateStyleObject',
]);

// Standard ECMAScript built-ins present in TS lib.es2022*.d.ts (or newer) that
// are not built into Lynx QuickJS/PrimJS runtimes by default.
const UNSUPPORTED_PRIMJS_GLOBALS = new Set<string>([
  'Atomics',
  'Float16Array',
  'Intl',
  'Iterator',
  'SharedArrayBuffer',
]);

const TIMING_PIPELINE_GLOBAL_HINT =
  'Timing pipeline helpers are mounted on `lynx.performance` (for example `lynx.performance._generatePipelineOptions()`), not as bare `__*` globals.';

const GLOBAL_HINTS: Record<string, string> = {
  Atomics:
    '`Atomics` and `SharedArrayBuffer` are not built into Lynx runtimes by default.',
  Buffer:
    'Node.js `Buffer` does not exist in Lynx. Use `Uint8Array`, `ArrayBuffer`, or `DataView`.',
  Float16Array:
    '`Float16Array` is not built into Lynx QuickJS/PrimJS runtimes; use `Float32Array` or `Float64Array`.',
  Image:
    'Browser `Image` constructor does not exist in Lynx. Use `__CreateImage(pageId)` on the main thread.',
  Intl:
    'Lynx does not build in `Intl` by default; format numbers/dates in JS or load an explicit helper.',
  Iterator:
    'Global `Iterator` helpers are not built into Lynx QuickJS/PrimJS runtimes; iterate with standard loops or `Array.from(...)`.',
  LynxJSBI:
    '`LynxJSBI` is an internal runtime wrapper helper, not a supported `.lynxml` global; use standard `BigInt`.',
  React:
    'ReactLynx is not available in Vanilla Lynx `.lynxml` artifacts; use Element PAPI directly.',
  SharedArrayBuffer:
    '`SharedArrayBuffer` and `Atomics` are not built into Lynx runtimes by default.',
  TextCodecHelper:
    '`TextCodecHelper` is not part of the portable `.lynxml` global allowlist; pass strings directly or handle UTF-8 bytes in JS (`Uint8Array`) or host `NativeModules`.',
  TextDecoder:
    '`TextDecoder` is not a supported Lynx global in `.lynxml` scripts; decode text via `fetch` response `.text()` / `.json()`, plain JS (`Uint8Array`), or host `NativeModules`.',
  TextEncoder:
    '`TextEncoder` is not a supported Lynx global in `.lynxml` scripts; pass strings directly or encode UTF-8 bytes in JS (`Uint8Array`) or host `NativeModules`.',
  WebSocket:
    '`WebSocket` is undefined in Lynx; use `fetch` or host `NativeModules` in `<script thread="background">`.',
  XMLHttpRequest:
    '`XMLHttpRequest` is undefined in Lynx; use `fetch` in `<script thread="background">`.',
  __AddTimingListener: TIMING_PIPELINE_GLOBAL_HINT,
  __BindPipelineIDWithTimingFlag: TIMING_PIPELINE_GLOBAL_HINT,
  __CreateGestureDetector:
    '`__CreateGestureDetector` is a legacy Radon global not registered on the Fiber main thread; use `__SetGestureDetector` / `__RemoveGestureDetector`.',
  __GeneratePipelineOptions: TIMING_PIPELINE_GLOBAL_HINT,
  __MarkTiming: TIMING_PIPELINE_GLOBAL_HINT,
  __OnPipelineStart: TIMING_PIPELINE_GLOBAL_HINT,
  __SetStaticStyle:
    '`__SetStaticStyle` is a legacy Radon global not registered on the Fiber main thread; use `__AddInlineStyle` or `__SetInlineStyles`.',
  __globalProps:
    'Bare `__globalProps` is not a Fiber global; read initial host GlobalProps with `LynxRuntime.getGlobalProps()` and subscribe to updates via `LynxRuntime.onGlobalPropsChanged()`.',
  document:
    '`document` is undefined in Lynx. Declare initial UI in `<page>` and query or mutate UI nodes in `<script thread="main">` with Element PAPI (`__GetPageElement`, `__QuerySelector`, `__CreateView`, `__CreateText`, etc.).',
  exports:
    'CommonJS `exports` is not part of raw `.lynxml` scripts; load external bundles with `lynx.fetchBundle()` and `lynx.loadScript()`.',
  getElementById:
    'Bare `getElementById` is not installed as a global; use `lynx.getElementById(id)` on `<script thread="background">` or Element PAPI handles on `<script thread="main">`.',
  getNapiLoader:
    'Bare `getNapiLoader` is not available in isolated page contexts; use `lynx.getNapiLoader()` on `<script thread="background">`.',
  global: '`global` is undefined in Lynx; use `globalThis` for global scope.',
  localStorage:
    '`localStorage` is undefined in Lynx; use `lynx.setSessionStorageItem` / `lynx.getSessionStorageItem` or host `NativeModules`.',
  module:
    'CommonJS `module` is not part of raw `.lynxml` scripts; load external bundles with `lynx.fetchBundle()` and `lynx.loadScript()`.',
  navigator:
    '`navigator` is undefined in Lynx; read platform/device metadata from `LynxRuntime.getSystemInfo()` on the main thread, or `page.getSystemInfo()` / global `SystemInfo` on the background thread.',
  performance:
    '`performance` is not a Lynx global. Use either `Date.now()` or the `requestAnimationFrame` callback timestamp consistently (without mixing the two), or `lynx.performance` for trace/timing observation (it has no `.now()`).',
  process: 'Node.js `process` is not a Lynx global.',
  processData:
    'Register a data processor with `LynxRuntime.setDataProcessor()` in `<script thread="main">` instead of calling a bare `processData` global.',
  queueMicrotask:
    'Global `queueMicrotask` is not defined across Lynx runtimes; use `Promise.resolve().then(...)` (or `lynx.queueMicrotask(...)` on the background thread).',
  require:
    'CommonJS `require` is not supported in `.lynxml` scripts; load external background bundles with `lynx.fetchBundle()` and `lynx.loadScript()`.',
  self: '`self` is undefined in Lynx; use `globalThis`.',
  SystemInfo:
    'Bare `SystemInfo` is not a main-thread global; use `LynxRuntime.getSystemInfo()` in `<script thread="main">`, or `page.getSystemInfo()` / global `SystemInfo` in `<script thread="background">`.',
  updateGlobalProps:
    '`updateGlobalProps` is not a Lynx runtime global; read initial values with `LynxRuntime.getGlobalProps()` and subscribe to updates via `LynxRuntime.onGlobalPropsChanged()`.',
  window: '`window` is undefined in Lynx; use `globalThis` for global scope.',
};

const BTS_TYPED_WRAPPER_HEAD = [
  '/**',
  ' * @this {import("../types/bts-ambient.js").BTSApp}',
  ' * @param {import("../types/bts-ambient.js").LynxTimerFn} setTimeout',
  ' * @param {import("../types/bts-ambient.js").LynxTimerFn} setInterval',
  ' * @param {import("../types/bts-ambient.js").LynxClearTimerFn} clearInterval',
  ' * @param {import("../types/bts-ambient.js").LynxClearTimerFn} clearTimeout',
  ' * @param {import("../types/bts-ambient.js").INativeModules} NativeModules',
  ' * @param {import("../types/bts-ambient.js").LynxConsole} console',
  ' * @param {import("../types/bts-ambient.js").BackgroundLynx} lynx',
  ' * @param {import("../types/bts-ambient.js").LynxFetchFn} fetch',
  ' * @param {import("../types/bts-ambient.js").LynxRAFFn} requestAnimationFrame',
  ' * @param {import("../types/bts-ambient.js").LynxCancelRAFFn} cancelAnimationFrame',
  ' */',
  `function __lynx_bts_wrapper__(${BACKGROUND_WRAPPER_PARAMS.join(', ')}){\n`,
].join('\n');
// Mirrors `dist/iife/bts.js`, which declares `var LynxRuntime;` inside the
// `app-service.js` factory function rather than attaching to `globalThis`.
const BTS_RUNTIME_VAR_DECL =
  '/** @type {typeof import("../types/lynx-runtime/bts.js")} */\nvar LynxRuntime;\n';
const BTS_TYPED_WRAPPER_SUFFIX = '\n}\n';

const MTS_RUNTIME_GLOBAL_DTS =
  'declare global {\n  var LynxRuntime: typeof import("./lynx-runtime/mts.js");\n}\nexport {};\n';

interface PlatformTypeMetadata {
  elementPapiGlobals: Set<string>;
  mtsLynxMembers: Set<string>;
  btsLynxMembers: Set<string>;
  mtsRuntimeExports: Set<string>;
  btsRuntimeExports: Set<string>;
}

interface LoadedTypeEnv {
  available: true;
  ts: typeof TS;
  staticFiles: Map<string, string>;
  staticSourceFiles: Map<string, TS.SourceFile>;
  meta: PlatformTypeMetadata;
}

interface UnavailableTypeEnv {
  available: false;
  warning: string;
}

type TypeEnvState = LoadedTypeEnv | UnavailableTypeEnv;

// Process-scoped cache keyed by cwd + LYNX_CHECK_TYPESCRIPT_PATH.
let cachedEnvKey: string | undefined;
let cachedEnv: TypeEnvState | undefined;

function toPosixPath(pathStr: string): string {
  return sep === '\\' ? pathStr.split('\\').join('/') : pathStr;
}

function normalizeVirtualPath(fileName: string): string {
  const posixPath = toPosixPath(fileName);
  return posixPath.startsWith('/') ? posixPath : `/${posixPath}`;
}

function findPackageDir(entryPath: string): string | null {
  let current = dirname(entryPath);
  for (;;) {
    if (existsSync(resolve(current, 'package.json'))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function isCompatibleTypeScriptApi(candidate: unknown): candidate is typeof TS {
  if (typeof candidate !== 'object' || candidate === null) {
    return false;
  }
  const mod = candidate as Partial<typeof TS>;
  return (
    typeof mod.createProgram === 'function'
    && typeof mod.createSourceFile === 'function'
    && typeof mod.flattenDiagnosticMessageText === 'function'
    && typeof mod.ScriptTarget === 'object'
    && typeof mod.ScriptKind === 'object'
    && typeof mod.ModuleKind === 'object'
    && typeof mod.ModuleResolutionKind === 'object'
    && typeof mod.ModuleDetectionKind === 'object'
    && typeof mod.SyntaxKind === 'object'
    && typeof mod.SymbolFlags === 'object'
    && typeof mod.NodeFlags === 'object'
    && typeof mod.TypeFlags === 'object'
  );
}

function tryLoadTypeScriptFrom(
  req: NodeJS.Require,
  specifier: string,
): { ts: typeof TS; libDir: string } | null {
  try {
    const resolved = req.resolve(specifier);
    const pkgDir = findPackageDir(resolved);
    if (pkgDir === null) {
      return null;
    }
    const libDir = resolve(pkgDir, 'lib');
    if (!existsSync(resolve(libDir, 'lib.es2022.d.ts'))) {
      return null;
    }
    const mod = req(resolved) as Partial<typeof TS> & {
      default?: Partial<typeof TS>;
    };
    const candidate = typeof mod.createProgram === 'function'
      ? mod
      : mod.default;
    if (!isCompatibleTypeScriptApi(candidate)) {
      return null;
    }
    return { ts: candidate, libDir };
  } catch {
    return null;
  }
}

function resolveTypeScript():
  | { ts: typeof TS; libDir: string }
  | { warning: string }
{
  const override = process.env['LYNX_CHECK_TYPESCRIPT_PATH'];
  if (override !== undefined) {
    const trimmed = override.trim();
    if (trimmed === 'disabled' || trimmed === 'none' || trimmed === '0') {
      return {
        warning:
          'TypeScript type-driven validation is disabled via LYNX_CHECK_TYPESCRIPT_PATH; running XML, syntax, and wrapper checks only.',
      };
    }
    if (trimmed.length > 0) {
      const localReq = createRequire(import.meta.url);
      const loaded = tryLoadTypeScriptFrom(localReq, resolve(trimmed));
      if (loaded !== null) {
        return loaded;
      }
      return {
        warning:
          `Could not load a compatible TypeScript 5.x/6.x Compiler API from LYNX_CHECK_TYPESCRIPT_PATH="${trimmed}"; falling back to XML, syntax, and wrapper checks only.`,
      };
    }
  }

  const cwdReq = createRequire(resolve(process.cwd(), '__lynx_check__.cjs'));
  const fromCwd = tryLoadTypeScriptFrom(cwdReq, 'typescript');
  if (fromCwd !== null) {
    return fromCwd;
  }

  const localReq = createRequire(import.meta.url);
  const fromLocal = tryLoadTypeScriptFrom(localReq, 'typescript');
  if (fromLocal !== null) {
    return fromLocal;
  }

  return {
    warning:
      'TypeScript 5.x/6.x (with `createProgram`) was not found in the current environment; falling back to XML, syntax, and wrapper checks only. Install `typescript@5` or `typescript@6` to enable type-driven Lynx API and thread-global validation.',
  };
}

function loadEs2022LibFiles(
  libDir: string,
  out: Map<string, string>,
): { ok: true } | { ok: false; missing: string } {
  const queue = ['lib.es2022.d.ts'];
  const visited = new Set<string>();
  const refPattern = /^\/\/\/\s*<reference\s+lib="([^"]+)"\s*\/>/gmu;

  while (queue.length > 0) {
    const fileName = queue.shift()!;
    if (visited.has(fileName)) {
      continue;
    }
    visited.add(fileName);
    const fullPath = resolve(libDir, fileName);
    let content: string;
    try {
      content = readFileSync(fullPath, 'utf8');
    } catch {
      return { ok: false, missing: fileName };
    }
    out.set(`/lib/${fileName}`, content);

    for (const match of content.matchAll(refPattern)) {
      const refName = match[1]?.toLowerCase();
      if (refName !== undefined) {
        const nextFile = `lib.${refName}.d.ts`;
        if (!visited.has(nextFile)) {
          queue.push(nextFile);
        }
      }
    }
  }

  return { ok: true };
}

function loadBundledTypeFiles(
  out: Map<string, string>,
): { ok: true } | { ok: false; reason: string } {
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(moduleDir, 'types'),
    resolve(moduleDir, '../scripts/types'),
  ];
  const typesDir = candidates.find((dir) =>
    existsSync(resolve(dir, 'mts-ambient.d.ts'))
  );
  if (typesDir === undefined) {
    return {
      ok: false,
      reason: 'Bundled Lynx type definitions (`scripts/types/`) were not found',
    };
  }

  try {
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const fullPath = resolve(dir, entry.name);
        if (entry.isDirectory()) {
          walk(fullPath);
        } else if (entry.isFile() && entry.name.endsWith('.d.ts')) {
          const rel = toPosixPath(relative(typesDir, fullPath));
          out.set(`/types/${rel}`, readFileSync(fullPath, 'utf8'));
        }
      }
    };
    walk(typesDir);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      reason: `Failed to read bundled Lynx type definitions: ${detail}`,
    };
  }

  const required = [
    '/types/mts-ambient.d.ts',
    '/types/bts-ambient.d.ts',
    '/types/element-papi.d.ts',
    '/types/lynx-runtime/mts.d.ts',
    '/types/lynx-runtime/bts.d.ts',
  ];
  for (const reqPath of required) {
    if (!out.has(reqPath)) {
      return {
        ok: false,
        reason: `Bundled Lynx type definition \`${reqPath}\` is missing`,
      };
    }
  }

  // Verify every relative import inside bundled `/types/lynx-runtime/` resolves
  // within the mounted virtual tree so partial installs degrade cleanly.
  const relImportPattern = /\bfrom\s+['"](\.[^'"]+)['"]/gu;
  for (const [virtualPath, content] of out) {
    if (!virtualPath.startsWith('/types/lynx-runtime/')) {
      continue;
    }
    for (const match of content.matchAll(relImportPattern)) {
      const spec = match[1]!;
      const resolved = posix.normalize(
        posix.join(posix.dirname(virtualPath), spec),
      );
      let dtsTarget: string;
      if (resolved.endsWith('.js')) {
        dtsTarget = `${resolved.slice(0, -3)}.d.ts`;
      } else if (resolved.endsWith('.d.ts')) {
        dtsTarget = resolved;
      } else {
        dtsTarget = `${resolved}.d.ts`;
      }
      if (!out.has(dtsTarget)) {
        return {
          ok: false,
          reason:
            `Bundled Lynx runtime declaration \`${dtsTarget}\` (referenced from \`${virtualPath}\`) is missing`,
        };
      }
    }
  }

  return { ok: true };
}

function extractInterfaceMembers(
  ts: typeof TS,
  sf: TS.SourceFile,
  interfaceName: string,
): Set<string> {
  const members = new Set<string>();
  const visit = (node: TS.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === interfaceName) {
      for (const member of node.members) {
        if (
          member.name !== undefined
          && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name))
        ) {
          members.add(member.name.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return members;
}

function extractDeclaredGlobalFunctions(
  ts: typeof TS,
  sf: TS.SourceFile,
): Set<string> {
  const names = new Set<string>();
  const visit = (node: TS.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name !== undefined) {
      names.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names;
}

function extractModuleExports(
  ts: typeof TS,
  sf: TS.SourceFile,
): Set<string> {
  const names = new Set<string>();
  for (const stmt of sf.statements) {
    if (
      ts.isExportDeclaration(stmt)
      && !stmt.isTypeOnly
      && stmt.exportClause !== undefined
      && ts.isNamedExports(stmt.exportClause)
    ) {
      for (const spec of stmt.exportClause.elements) {
        if (!spec.isTypeOnly) {
          names.add(spec.name.text);
        }
      }
    } else if (
      ts.isFunctionDeclaration(stmt)
      && stmt.name !== undefined
      && stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      names.add(stmt.name.text);
    }
  }
  return names;
}

function getTypeEnv(): TypeEnvState {
  const key = `${process.cwd()}\0${
    process.env['LYNX_CHECK_TYPESCRIPT_PATH'] ?? ''
  }`;
  if (cachedEnv !== undefined && cachedEnvKey === key) {
    return cachedEnv;
  }

  const tsResult = resolveTypeScript();
  if ('warning' in tsResult) {
    cachedEnvKey = key;
    cachedEnv = { available: false, warning: tsResult.warning };
    return cachedEnv;
  }

  const { ts, libDir } = tsResult;
  const staticFiles = new Map<string, string>();
  const libStatus = loadEs2022LibFiles(libDir, staticFiles);
  if (!libStatus.ok) {
    cachedEnvKey = key;
    cachedEnv = {
      available: false,
      warning:
        `TypeScript standard library file \`${libStatus.missing}\` is missing or unreadable; falling back to XML, syntax, and wrapper checks only.`,
    };
    return cachedEnv;
  }

  const typesStatus = loadBundledTypeFiles(staticFiles);
  if (!typesStatus.ok) {
    cachedEnvKey = key;
    cachedEnv = {
      available: false,
      warning:
        `${typesStatus.reason}; falling back to XML, syntax, and wrapper checks only.`,
    };
    return cachedEnv;
  }

  staticFiles.set(
    '/types/lynx-runtime-mts-global.d.ts',
    MTS_RUNTIME_GLOBAL_DTS,
  );

  const staticSourceFiles = new Map<string, TS.SourceFile>();
  for (const [path, content] of staticFiles) {
    staticSourceFiles.set(
      path,
      ts.createSourceFile(
        path,
        content,
        ts.ScriptTarget.ES2022,
        true,
        ts.ScriptKind.TS,
      ),
    );
  }

  const meta: PlatformTypeMetadata = {
    elementPapiGlobals: extractDeclaredGlobalFunctions(
      ts,
      staticSourceFiles.get('/types/element-papi.d.ts')!,
    ),
    mtsLynxMembers: extractInterfaceMembers(
      ts,
      staticSourceFiles.get('/types/mts-ambient.d.ts')!,
      'MainThreadLynx',
    ),
    btsLynxMembers: extractInterfaceMembers(
      ts,
      staticSourceFiles.get('/types/bts-ambient.d.ts')!,
      'BackgroundLynx',
    ),
    mtsRuntimeExports: extractModuleExports(
      ts,
      staticSourceFiles.get('/types/lynx-runtime/mts.d.ts')!,
    ),
    btsRuntimeExports: extractModuleExports(
      ts,
      staticSourceFiles.get('/types/lynx-runtime/bts.d.ts')!,
    ),
  };

  cachedEnvKey = key;
  cachedEnv = {
    available: true,
    ts,
    staticFiles,
    staticSourceFiles,
    meta,
  };
  return cachedEnv;
}

function classifyDisallowedGlobal(
  name: string,
  thread: ScriptThread,
  viaGlobalThis: boolean,
  meta: PlatformTypeMetadata,
): { code: IssueCode; message: string; hint?: string } {
  const displaySymbol = viaGlobalThis ? `globalThis.${name}` : name;

  if (FORBIDDEN_MAIN_THREAD_APIS.has(name)) {
    if (thread === 'main') {
      return {
        code: 'forbidden-api',
        message:
          `\`${displaySymbol}\` is a compiler-only or legacy Element PAPI global and must not be used in Vanilla Lynx.`,
        hint:
          'Use `__AddEventListener`, `__SetInlineStyles`, and imperative JS loops/conditionals with `__ReplaceElements` instead.',
      };
    }
    return {
      code: 'wrong-thread-global',
      message:
        `\`${displaySymbol}\` is a main-thread-only API (and compiler-only/legacy) and cannot be used in \`<script thread="background">\`.`,
      hint:
        'Keep UI tree creation and mutation in `<script thread="main">`, and send serializable patches from the background thread.',
    };
  }

  if (thread === 'background' && meta.elementPapiGlobals.has(name)) {
    return {
      code: 'wrong-thread-global',
      message:
        `\`${displaySymbol}\` is a main-thread Element PAPI global and cannot be called in \`<script thread="background">\`.`,
      hint:
        'Bind the page with `const page = LynxRuntime.bindPage()` and send a serializable patch via `page.sendMessage(...)`, then apply Element PAPI mutations in `<script thread="main">`.',
    };
  }

  if (thread === 'main' && BACKGROUND_ONLY_IDENTIFIERS.has(name)) {
    return {
      code: 'wrong-thread-global',
      message:
        `\`${displaySymbol}\` is only available in \`<script thread="background">\`, not \`<script thread="main">\`.`,
      hint:
        'Move async requests, `fetch`, and `NativeModules` calls to `<script thread="background">` and pass serializable results to the main thread.',
    };
  }

  if (
    thread === 'background'
    && viaGlobalThis
    && ((ALLOWED_BACKGROUND_WRAPPER_PARAMS.has(name)
      && !BACKGROUND_GLOBAL_THIS_EXTRAS.has(name))
      || name === 'LynxRuntime')
  ) {
    return {
      code: 'undeclared-global',
      message:
        `\`${displaySymbol}\` is not defined on \`<script thread="background">\`; \`${name}\` is scoped to the \`app-service.js\` wrapper rather than a \`globalThis\` property.`,
      hint:
        `Reference \`${name}\` directly as a bare identifier in \`<script thread="background">\`.`,
    };
  }

  const hint = thread === 'background'
      && (name === '__globalProps' || name === 'updateGlobalProps')
    ? 'Bind the page with `const page = LynxRuntime.bindPage()` at startup, then read initial values via `page.getGlobalProps()` and subscribe via `page.onGlobalPropsChanged()`.'
    : GLOBAL_HINTS[name];
  const result: { code: IssueCode; message: string; hint?: string } = {
    code: 'undeclared-global',
    message:
      `\`${displaySymbol}\` is not a declared identifier or supported Lynx global in \`<script thread="${thread}">\`.`,
  };
  if (hint !== undefined) {
    result.hint = hint;
  }
  return result;
}

function findNodeMatchingSpan(
  ts: typeof TS,
  sf: TS.SourceFile,
  start: number,
  end: number,
): TS.Node {
  const effectiveEnd = Math.max(start, end);
  let current: TS.Node = sf;
  for (;;) {
    let next: TS.Node | undefined;
    ts.forEachChild(current, (child) => {
      if (next !== undefined) {
        return;
      }
      const childStart = child.getStart(sf);
      const childEnd = child.getEnd();
      if (
        childStart <= start
        && (effectiveEnd === start
          ? start < childEnd
          : effectiveEnd <= childEnd)
      ) {
        next = child;
      }
    });
    if (next === undefined) {
      return current;
    }
    current = next;
  }
}

function isOffsetInsideJSDoc(
  ts: typeof TS,
  sf: TS.SourceFile,
  offset: number,
): boolean {
  let found = false;
  const visit = (node: TS.Node): void => {
    if (found) {
      return;
    }
    const jsDocs = (node as { jsDoc?: readonly TS.JSDoc[] }).jsDoc;
    if (jsDocs !== undefined) {
      for (const doc of jsDocs) {
        if (offset >= doc.pos && offset < doc.end) {
          found = true;
          return;
        }
      }
    }
    if (offset >= node.pos && offset < node.end) {
      ts.forEachChild(node, visit);
    }
  };
  visit(sf);
  return found;
}

function isGlobalThisType(
  type: TS.Type,
  checker: TS.TypeChecker,
): boolean {
  if (type.getSymbol()?.name === 'globalThis') {
    return true;
  }
  return checker.typeToString(type) === 'typeof globalThis';
}

function getPlatformTypeSource(
  ts: typeof TS,
  type: TS.Type,
  checker: TS.TypeChecker,
  seen = new Set<TS.Type>(),
):
  | { kind: 'globalThis' }
  | { kind: 'platform'; typeName: string; fileName: string }
  | null
{
  if (seen.has(type)) {
    return null;
  }
  seen.add(type);

  if (isGlobalThisType(type, checker)) {
    return { kind: 'globalThis' };
  }

  if (type.isUnionOrIntersection()) {
    for (const part of type.types) {
      const origin = getPlatformTypeSource(ts, part, checker, seen);
      if (origin !== null) {
        return origin;
      }
    }
    return null;
  }

  const symbol = type.getSymbol() ?? type.aliasSymbol;
  if (symbol !== undefined) {
    const decls = symbol.getDeclarations() ?? [];
    for (const decl of decls) {
      const fileName = normalizeVirtualPath(decl.getSourceFile().fileName);
      if (fileName.startsWith('/types/')) {
        return {
          kind: 'platform',
          typeName: symbol.name,
          fileName,
        };
      }
    }
  }
  return null;
}

function unwrapParens(ts: typeof TS, expr: TS.Expression): TS.Expression {
  let current = expr;
  while (ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }
  return current;
}

/**
 * Resolve a static string key from a value expression (computed index
 * `obj[expr]` or computed property name `{ [expr]: x }`). Never treats an
 * arbitrary identifier `k` as the property name `"k"`; instead queries
 * TypeScript for string-literal types (e.g. `const k = "fetch"`).
 */
function extractStaticKeyFromExpression(
  ts: typeof TS,
  expr: TS.Expression | undefined,
  checker: TS.TypeChecker,
): string | null {
  if (expr === undefined) {
    return null;
  }
  const unwrapped = unwrapParens(ts, expr);
  if (
    ts.isStringLiteral(unwrapped)
    || ts.isNoSubstitutionTemplateLiteral(unwrapped)
  ) {
    return unwrapped.text;
  }
  const exprType = checker.getTypeAtLocation(unwrapped);
  if (exprType.isStringLiteral()) {
    return exprType.value;
  }
  return null;
}

function extractStaticPropertyName(
  ts: typeof TS,
  name: TS.PropertyName | undefined,
  checker: TS.TypeChecker,
): string | null {
  if (name === undefined) {
    return null;
  }
  if (
    ts.isIdentifier(name)
    || ts.isStringLiteral(name)
    || ts.isNoSubstitutionTemplateLiteral(name)
  ) {
    return name.text;
  }
  if (ts.isComputedPropertyName(name)) {
    return extractStaticKeyFromExpression(ts, name.expression, checker);
  }
  return null;
}

interface PropertyAccessTarget {
  receiverNode: TS.Node;
  propName: string | null;
  reportNode: TS.Node;
}

function resolvePropertyAccessTarget(
  ts: typeof TS,
  node: TS.Node,
  checker: TS.TypeChecker,
): PropertyAccessTarget | null {
  let current: TS.Node | undefined = node;
  while (current !== undefined) {
    if (ts.isPropertyAccessExpression(current)) {
      return {
        receiverNode: current.expression,
        propName: current.name.text,
        reportNode: current,
      };
    }
    if (ts.isElementAccessExpression(current)) {
      return {
        receiverNode: current.expression,
        propName: extractStaticKeyFromExpression(
          ts,
          current.argumentExpression,
          checker,
        ),
        reportNode: current,
      };
    }
    if (
      ts.isBindingElement(current)
      && ts.isObjectBindingPattern(current.parent)
    ) {
      const pattern = current.parent;
      const patternParent = pattern.parent;
      const propName = extractStaticPropertyName(
        ts,
        current.propertyName
          ?? (ts.isIdentifier(current.name) ? current.name : undefined),
        checker,
      );
      if (
        ts.isVariableDeclaration(patternParent)
        && patternParent.initializer !== undefined
      ) {
        return {
          receiverNode: patternParent.initializer,
          propName,
          reportNode: current,
        };
      }
      return {
        receiverNode: pattern,
        propName,
        reportNode: current,
      };
    }
    if (
      (ts.isShorthandPropertyAssignment(current)
        || ts.isPropertyAssignment(current))
      && ts.isObjectLiteralExpression(current.parent)
      && ts.isBinaryExpression(current.parent.parent)
      && current.parent.parent.left === current.parent
      && current.parent.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      return {
        receiverNode: current.parent.parent.right,
        propName: extractStaticPropertyName(ts, current.name, checker),
        reportNode: current,
      };
    }
    current = current.parent;
  }
  return null;
}

function isInsideCallArguments(
  node: TS.Node,
  call: TS.CallLikeExpression,
  ts: typeof TS,
): boolean {
  if (!ts.isCallExpression(call) && !ts.isNewExpression(call)) {
    return false;
  }
  const args = call.arguments;
  if (args === undefined) {
    return false;
  }
  for (const arg of args) {
    let cur: TS.Node | undefined = node;
    while (cur !== undefined && cur !== call) {
      if (cur === arg) {
        return true;
      }
      cur = cur.parent;
    }
  }
  return false;
}

function getMinRequiredParams(
  ts: typeof TS,
  sig: TS.Signature,
): number {
  const decl = sig.getDeclaration();
  if (decl === undefined || !('parameters' in decl)) {
    return 0;
  }
  const params = decl.parameters as TS.NodeArray<TS.ParameterDeclaration>;
  let required = 0;
  for (let i = 0; i < params.length; i += 1) {
    const param = params[i]!;
    if (i === 0 && ts.isIdentifier(param.name) && param.name.text === 'this') {
      continue;
    }
    if (
      param.questionToken !== undefined
      || param.initializer !== undefined
      || param.dotDotDotToken !== undefined
    ) {
      break;
    }
    required += 1;
  }
  return required;
}

function callHasTooFewArguments(
  ts: typeof TS,
  call: TS.CallExpression | TS.NewExpression,
  checker: TS.TypeChecker,
): boolean {
  const provided = call.arguments?.length ?? 0;
  const calleeType = checker.getTypeAtLocation(call.expression);
  const sigs = ts.isNewExpression(call)
    ? calleeType.getConstructSignatures()
    : calleeType.getCallSignatures();
  if (sigs.length === 0) {
    const resolved = checker.getResolvedSignature(call);
    return resolved !== undefined
      && provided < getMinRequiredParams(ts, resolved);
  }
  return sigs.every((sig) => provided < getMinRequiredParams(ts, sig));
}

/**
 * Find the exact CallLikeExpression that owns a call/argument diagnostic.
 * Prevents inner-call confusion in both directions (including equal arity):
 * - `__CreateView(String(1))` / `__GetPageElement(Number(1))`: belongs to outer call.
 * - `f(__GetPageElement())` / `f(__CreateView(1))`: belongs to `f`.
 * - `f(__AddEventListener(page, "tap", fn))`: belongs to `__AddEventListener`.
 * Stops at function/class boundaries so callback-body errors are never
 * misattributed to an enclosing platform call.
 */
function findOwningCallForDiagnostic(
  ts: typeof TS,
  spanNode: TS.Node,
  diag: TS.Diagnostic,
  checker: TS.TypeChecker,
): TS.CallLikeExpression | null {
  const isArgOnlyCode = diag.code === 2345
    || diag.code === 2559
    || diag.code === 2322
    || diag.code === 2353
    || diag.code === 2561;

  if (
    !isArgOnlyCode
    && (ts.isCallExpression(spanNode) || ts.isNewExpression(spanNode))
  ) {
    if (diag.code === 2554 || diag.code === 2555) {
      // TS locates "too many args" on the extra argument expression and "too few
      // args" on the call itself. Only attribute to `spanNode` when `spanNode`
      // itself has too few arguments (or is not an argument of an outer call).
      const parentIsOuterCallArg = spanNode.parent !== undefined
        && (ts.isCallExpression(spanNode.parent)
          || ts.isNewExpression(spanNode.parent))
        && isInsideCallArguments(spanNode, spanNode.parent, ts);
      if (
        !parentIsOuterCallArg
        || callHasTooFewArguments(ts, spanNode, checker)
      ) {
        return spanNode;
      }
    } else {
      return spanNode;
    }
  }

  let current: TS.Node | undefined = isArgOnlyCode
    ? spanNode.parent
    : spanNode;
  if (
    !isArgOnlyCode
    && (ts.isCallExpression(spanNode) || ts.isNewExpression(spanNode))
  ) {
    current = spanNode.parent;
  }

  while (current !== undefined) {
    if (ts.isFunctionLike(current) || ts.isClassLike(current)) {
      return null;
    }
    if (ts.isCallExpression(current) || ts.isNewExpression(current)) {
      if (isArgOnlyCode) {
        if (isInsideCallArguments(spanNode, current, ts)) {
          return current;
        }
      } else {
        return current;
      }
    }
    current = current.parent;
  }
  return null;
}

function isPlatformCall(
  ts: typeof TS,
  call: TS.CallLikeExpression,
  checker: TS.TypeChecker,
): boolean {
  const sig = checker.getResolvedSignature(call);
  const sigDecl = sig?.getDeclaration();
  if (
    sigDecl !== undefined
    && normalizeVirtualPath(sigDecl.getSourceFile().fileName).startsWith(
      '/types/',
    )
  ) {
    return true;
  }
  if (ts.isCallExpression(call) || ts.isNewExpression(call)) {
    const calleeType = checker.getTypeAtLocation(call.expression);
    const sigs = ts.isNewExpression(call)
      ? calleeType.getConstructSignatures()
      : calleeType.getCallSignatures();
    for (const candidate of sigs) {
      const decl = candidate.getDeclaration();
      if (
        decl !== undefined
        && normalizeVirtualPath(decl.getSourceFile().fileName).startsWith(
          '/types/',
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

function isUnknownTypedArgNode(
  ts: typeof TS,
  node: TS.Node,
  checker: TS.TypeChecker,
): boolean {
  let exprNode: TS.Node = node;
  if (ts.isPropertyAssignment(node)) {
    exprNode = node.initializer;
  } else if (ts.isShorthandPropertyAssignment(node)) {
    exprNode = node.name;
  }
  const type = checker.getTypeAtLocation(exprNode);
  return (type.flags & ts.TypeFlags.Unknown) !== 0;
}

function isIdentifierValueRead(ts: typeof TS, node: TS.Identifier): boolean {
  const parent = node.parent;
  if (parent === undefined) {
    return false;
  }
  if (ts.isShorthandPropertyAssignment(parent) && parent.name === node) {
    // Inside destructuring assignment `({ a } = obj)`, `a` is a write target.
    const grandparent = parent.parent;
    if (
      ts.isObjectLiteralExpression(grandparent)
      && ts.isBinaryExpression(grandparent.parent)
      && grandparent.parent.left === grandparent
      && grandparent.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      return false;
    }
    return true;
  }
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
    return false;
  }
  if (
    (ts.isPropertyAssignment(parent)
      || ts.isMethodDeclaration(parent)
      || ts.isPropertyDeclaration(parent)
      || ts.isGetAccessorDeclaration(parent)
      || ts.isSetAccessorDeclaration(parent))
    && parent.name === node
  ) {
    return false;
  }
  if (
    ts.isBindingElement(parent)
    && (parent.name === node || parent.propertyName === node)
  ) {
    return false;
  }
  if (
    (ts.isVariableDeclaration(parent)
      || ts.isFunctionDeclaration(parent)
      || ts.isFunctionExpression(parent)
      || ts.isClassDeclaration(parent)
      || ts.isClassExpression(parent)
      || ts.isParameter(parent))
    && parent.name === node
  ) {
    return false;
  }
  if (
    (ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent))
    && parent.label === node
  ) {
    return false;
  }
  if (
    ts.isBinaryExpression(parent)
    && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    && parent.left === node
  ) {
    return false;
  }
  return true;
}

function getReadIdentifierSymbol(
  ts: typeof TS,
  node: TS.Identifier,
  checker: TS.TypeChecker,
): TS.Symbol | undefined {
  if (
    ts.isShorthandPropertyAssignment(node.parent)
    && node.parent.name === node
  ) {
    return checker.getShorthandAssignmentValueSymbol(node.parent);
  }
  return checker.getSymbolAtLocation(node);
}

function findEnclosingFunction(
  ts: typeof TS,
  node: TS.Node,
  fallbackRoot: TS.Node,
): TS.Node {
  let current: TS.Node | undefined = node.parent;
  while (current !== undefined) {
    if (ts.isFunctionLike(current)) {
      return current;
    }
    current = current.parent;
  }
  return fallbackRoot;
}

function isEagerlyInside(
  ts: typeof TS,
  node: TS.Node,
  ancestor: TS.Node | undefined,
): boolean {
  if (ancestor === undefined) {
    return false;
  }
  let current: TS.Node | undefined = node;
  while (current !== undefined) {
    if (current === ancestor) {
      return true;
    }
    if (ts.isFunctionLike(current)) {
      return false;
    }
    current = current.parent;
  }
  return false;
}

function isNestedFunctionInside(
  innerFn: TS.Node,
  outerFn: TS.Node,
): boolean {
  if (innerFn === outerFn) {
    return false;
  }
  let current: TS.Node | undefined = innerFn.parent;
  while (current !== undefined) {
    if (current === outerFn) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

interface ParamInitRecord {
  pos: number;
  enclosingFn: TS.Node;
  rhsGuard?: TS.Node;
}

function collectBindingIdentifiers(
  ts: typeof TS,
  name: TS.BindingName,
  out: TS.Identifier[],
): void {
  if (ts.isIdentifier(name)) {
    out.push(name);
    return;
  }
  for (const el of name.elements) {
    if (!ts.isOmittedExpression(el)) {
      collectBindingIdentifiers(ts, el.name, out);
    }
  }
}

function collectAssignmentTargetIdentifiers(
  ts: typeof TS,
  expr: TS.Expression,
  out: TS.Identifier[],
): void {
  const unwrapped = unwrapParens(ts, expr);
  if (ts.isIdentifier(unwrapped)) {
    out.push(unwrapped);
  } else if (ts.isArrayLiteralExpression(unwrapped)) {
    for (const el of unwrapped.elements) {
      if (ts.isSpreadElement(el)) {
        collectAssignmentTargetIdentifiers(ts, el.expression, out);
      } else if (ts.isBinaryExpression(el)) {
        collectAssignmentTargetIdentifiers(ts, el.left, out);
      } else if (!ts.isOmittedExpression(el)) {
        collectAssignmentTargetIdentifiers(ts, el, out);
      }
    }
  } else if (ts.isObjectLiteralExpression(unwrapped)) {
    for (const prop of unwrapped.properties) {
      if (ts.isShorthandPropertyAssignment(prop)) {
        out.push(prop.name);
      } else if (ts.isPropertyAssignment(prop)) {
        collectAssignmentTargetIdentifiers(ts, prop.initializer, out);
      } else if (ts.isSpreadAssignment(prop)) {
        collectAssignmentTargetIdentifiers(ts, prop.expression, out);
      }
    }
  }
}

/**
 * Single O(N) pre-pass over BTS user code to collect all initializations/writes
 * of restricted wrapper parameters (handles `var`, destructuring `var { window }`,
 * `for..of`, function declarations, and `=` assignments).
 */
function collectRestrictedParamInits(
  ts: typeof TS,
  btsWrapperFn: TS.FunctionDeclaration,
  restrictedSymbols: ReadonlyMap<TS.Symbol, string>,
  userStart: number,
  userEnd: number,
  inputSf: TS.SourceFile,
  checker: TS.TypeChecker,
): Map<TS.Symbol, ParamInitRecord[]> {
  const inits = new Map<TS.Symbol, ParamInitRecord[]>();
  const addInit = (sym: TS.Symbol | undefined, record: ParamInitRecord) => {
    if (sym === undefined || !restrictedSymbols.has(sym)) {
      return;
    }
    let list = inits.get(sym);
    if (list === undefined) {
      list = [];
      inits.set(sym, list);
    }
    list.push(record);
  };

  const scan = (node: TS.Node): void => {
    const start = node.getStart(inputSf);
    if (start >= userStart && node.getEnd() <= userEnd) {
      if (ts.isFunctionDeclaration(node) && node.name !== undefined) {
        addInit(checker.getSymbolAtLocation(node.name), {
          pos: -1,
          enclosingFn: findEnclosingFunction(ts, node, btsWrapperFn),
        });
      } else if (ts.isVariableDeclaration(node)) {
        const list = node.parent;
        const loopStmt = list?.parent;
        const isLoopInit = loopStmt !== undefined
          && (ts.isForInStatement(loopStmt) || ts.isForOfStatement(loopStmt))
          && loopStmt.initializer === list;
        if (node.initializer !== undefined || isLoopInit) {
          const ids: TS.Identifier[] = [];
          collectBindingIdentifiers(ts, node.name, ids);
          const enclosingFn = findEnclosingFunction(ts, node, btsWrapperFn);
          const rhsGuard = isLoopInit ? loopStmt.expression : node.initializer;
          for (const id of ids) {
            const record: ParamInitRecord = {
              pos: start,
              enclosingFn,
            };
            if (rhsGuard !== undefined) {
              record.rhsGuard = rhsGuard;
            }
            addInit(checker.getSymbolAtLocation(id), record);
          }
        }
      } else if (
        ts.isBinaryExpression(node)
        && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ) {
        const ids: TS.Identifier[] = [];
        collectAssignmentTargetIdentifiers(ts, node.left, ids);
        const enclosingFn = findEnclosingFunction(ts, node, btsWrapperFn);
        for (const id of ids) {
          addInit(checker.getSymbolAtLocation(id), {
            pos: start,
            enclosingFn,
            rhsGuard: node.right,
          });
        }
      }
    }
    ts.forEachChild(node, scan);
  };

  if (btsWrapperFn.body !== undefined) {
    scan(btsWrapperFn.body);
  }
  return inits;
}

function isRestrictedParamInitializedForRead(
  ts: typeof TS,
  readNode: TS.Node,
  records: readonly ParamInitRecord[] | undefined,
  btsWrapperFn: TS.FunctionDeclaration,
  inputSf: TS.SourceFile,
): boolean {
  if (records === undefined || records.length === 0) {
    return false;
  }
  const readPos = readNode.getStart(inputSf);
  const readFn = findEnclosingFunction(ts, readNode, btsWrapperFn);
  for (const record of records) {
    if (isEagerlyInside(ts, readNode, record.rhsGuard)) {
      continue;
    }
    if (record.enclosingFn === readFn && record.pos < readPos) {
      return true;
    }
    if (isNestedFunctionInside(readFn, record.enclosingFn)) {
      return true;
    }
  }
  return false;
}

function isSymbolOnlyFromLib(symbol: TS.Symbol | undefined): boolean {
  if (symbol === undefined) {
    return false;
  }
  const decls = symbol.getDeclarations();
  if (decls === undefined || decls.length === 0) {
    return false;
  }
  return decls.every((decl) =>
    normalizeVirtualPath(decl.getSourceFile().fileName).startsWith('/lib/')
  );
}

function hasUserDeclaration(
  ts: typeof TS,
  symbol: TS.Symbol | undefined,
  inputSf: TS.SourceFile,
  userStart: number,
  userEnd: number,
): boolean {
  if (symbol === undefined) {
    return false;
  }
  const decls = symbol.getDeclarations();
  if (decls === undefined) {
    return false;
  }
  return decls.some(
    (decl) =>
      decl.getSourceFile() === inputSf
      && decl.getStart(inputSf) >= userStart
      && decl.getEnd() <= userEnd
      && (ts.isVariableDeclaration(decl)
        || ts.isFunctionDeclaration(decl)
        || ts.isParameter(decl)
        || ts.isClassDeclaration(decl)
        || ts.isBindingElement(decl)),
  );
}

function isSymbolFromRuntimeBinding(
  symbol: TS.Symbol | undefined,
  inputSf: TS.SourceFile,
  userStart: number,
): boolean {
  if (symbol === undefined) {
    return false;
  }
  const decls = symbol.getDeclarations();
  if (decls === undefined || decls.length === 0) {
    return false;
  }
  return decls.some((decl) => {
    const sf = decl.getSourceFile();
    if (sf === inputSf && decl.getStart(inputSf) < userStart) {
      return true;
    }
    return (
      normalizeVirtualPath(sf.fileName)
        === '/types/lynx-runtime-mts-global.d.ts'
    );
  });
}

function extractMissingNameFromDiagnostic(
  ts: typeof TS,
  diag: TS.Diagnostic,
  sf: TS.SourceFile,
): string | null {
  const text = ts.flattenDiagnosticMessageText(diag.messageText, '\n');
  const match =
    /Cannot find name '([^']+)'|'([^']+)' only refers to a type|No value exists in scope for the shorthand property '([^']+)'/u
      .exec(text);
  const extracted = match?.[1] ?? match?.[2] ?? match?.[3];
  if (extracted !== undefined) {
    return extracted;
  }
  if (diag.start !== undefined) {
    const node = findNodeMatchingSpan(
      ts,
      sf,
      diag.start,
      diag.start + (diag.length ?? 0),
    );
    if (ts.isIdentifier(node)) {
      return node.text;
    }
  }
  return null;
}

function classifyPlatformPropertyIssue(
  origin: { typeName: string; fileName: string },
  propName: string | null,
  thread: ScriptThread,
  rawMessage: string,
  meta: PlatformTypeMetadata,
): { code: IssueCode; message: string; symbol?: string; hint?: string } {
  if (
    propName === 'SystemInfo'
    && (origin.typeName === 'MainThreadLynx'
      || origin.typeName === 'BackgroundLynx')
  ) {
    if (thread === 'main') {
      return {
        code: 'type-error',
        symbol: 'lynx.SystemInfo',
        message:
          '`lynx.SystemInfo` is an internal host detail and is not exposed on `<script thread="main">`.',
        hint:
          'Use `LynxRuntime.getSystemInfo()` on the main thread (or `page.getSystemInfo()` / global `SystemInfo` on the background thread).',
      };
    }
    return {
      code: 'type-error',
      symbol: 'lynx.SystemInfo',
      message:
        '`lynx.SystemInfo` is not available on the background-thread `lynx` object.',
      hint:
        'Read `page.getSystemInfo()` (via `LynxRuntime.bindPage()`) or global `SystemInfo` in `<script thread="background">`; use `LynxRuntime.getSystemInfo()` in `<script thread="main">`.',
    };
  }

  if (
    origin.typeName === 'MainThreadLynx'
    && propName !== null
    && meta.btsLynxMembers.has(propName)
    && !meta.mtsLynxMembers.has(propName)
  ) {
    return {
      code: 'wrong-thread-global',
      symbol: `lynx.${propName}`,
      message:
        `\`lynx.${propName}\` is only available on \`<script thread="background">\`, not \`<script thread="main">\`.`,
      hint:
        'Move background-only `lynx` calls to `<script thread="background">` and send serializable results to the main thread.',
    };
  }

  if (
    origin.typeName === 'BackgroundLynx'
    && propName !== null
    && meta.mtsLynxMembers.has(propName)
    && !meta.btsLynxMembers.has(propName)
  ) {
    return {
      code: 'wrong-thread-global',
      symbol: `lynx.${propName}`,
      message:
        `\`lynx.${propName}\` is only available on \`<script thread="main">\`, not \`<script thread="background">\`.`,
    };
  }

  if (origin.fileName === '/types/lynx-runtime/mts.d.ts' && propName !== null) {
    if (
      meta.btsRuntimeExports.has(propName)
      && !meta.mtsRuntimeExports.has(propName)
    ) {
      return {
        code: 'wrong-thread-global',
        symbol: `LynxRuntime.${propName}`,
        message:
          `\`LynxRuntime.${propName}\` is only available on \`<script thread="background">\`, not \`<script thread="main">\`.`,
        hint:
          'Use main-thread `LynxRuntime` APIs (`onRenderPage`, `onMessage`, `sendMessage`, `getSystemInfo`, etc.) in `<script thread="main">`.',
      };
    }
    return {
      code: 'type-error',
      symbol: `LynxRuntime.${propName}`,
      message: rawMessage,
    };
  }

  if (origin.fileName === '/types/lynx-runtime/bts.d.ts' && propName !== null) {
    if (
      meta.mtsRuntimeExports.has(propName)
      && !meta.btsRuntimeExports.has(propName)
    ) {
      return {
        code: 'wrong-thread-global',
        symbol: `LynxRuntime.${propName}`,
        message:
          `\`LynxRuntime.${propName}\` is a main-thread API; in \`<script thread="background">\`, bind the page with \`const page = LynxRuntime.bindPage()\` and call methods on \`page\`.`,
        hint:
          'Use `const page = LynxRuntime.bindPage()` and call `page.onMessage(...)`, `page.sendMessage(...)`, `page.getSystemInfo()`, etc.',
      };
    }
    return {
      code: 'type-error',
      symbol: `LynxRuntime.${propName}`,
      message: rawMessage,
    };
  }

  let symbol: string | undefined;
  if (propName !== null) {
    symbol = origin.typeName === 'MainThreadLynx'
        || origin.typeName === 'BackgroundLynx'
      ? `lynx.${propName}`
      : propName;
  }
  const result: {
    code: IssueCode;
    message: string;
    symbol?: string;
    hint?: string;
  } = {
    code: 'type-error',
    message: rawMessage,
  };
  if (symbol !== undefined) {
    result.symbol = symbol;
  }
  return result;
}

export function runTypeDrivenChecks(
  section: TypeCheckSection,
  thread: ScriptThread,
  toLineColumn: (docOffset: number) => { line: number; column: number },
  issues: CheckIssue[],
): TypeCheckOutcome {
  const env = getTypeEnv();
  if (!env.available) {
    return { ran: false, warning: env.warning };
  }

  const { ts, staticFiles, staticSourceFiles, meta } = env;
  const inputPath = thread === 'main'
    ? '/input/main.js'
    : '/input/background.js';
  const btsPrefix = section.hasThreadRuntime
    ? `${BTS_TYPED_WRAPPER_HEAD}${BTS_RUNTIME_VAR_DECL}`
    : BTS_TYPED_WRAPPER_HEAD;
  const inputText = thread === 'background'
    ? `${btsPrefix}${section.content}${BTS_TYPED_WRAPPER_SUFFIX}`
    : section.content;
  const userStart = thread === 'background' ? btsPrefix.length : 0;
  const userEnd = userStart + section.content.length;

  const inputSourceFile = ts.createSourceFile(
    inputPath,
    inputText,
    ts.ScriptTarget.ES2022,
    true,
    ts.ScriptKind.JS,
  );

  const rootNames = thread === 'main'
    ? [
      '/types/mts-ambient.d.ts',
      '/types/element-papi.d.ts',
      ...(section.hasThreadRuntime
        ? ['/types/lynx-runtime-mts-global.d.ts']
        : []),
      inputPath,
    ]
    : ['/types/bts-ambient.d.ts', inputPath];

  const mountedPaths = new Set<string>(rootNames);
  for (const key of staticFiles.keys()) {
    if (
      key.startsWith('/lib/')
      || (section.hasThreadRuntime && key.startsWith('/types/lynx-runtime/'))
    ) {
      mountedPaths.add(key);
    }
  }

  const host: TS.CompilerHost = {
    getSourceFile(fileName) {
      const normalized = normalizeVirtualPath(fileName);
      if (normalized === inputPath) {
        return inputSourceFile;
      }
      if (!mountedPaths.has(normalized)) {
        return undefined;
      }
      return staticSourceFiles.get(normalized);
    },
    getDefaultLibFileName: () => '/lib/lib.es2022.d.ts',
    getDefaultLibLocation: () => '/lib',
    writeFile: () => {
      // Closed in-memory host (`noEmit: true`).
    },
    getCurrentDirectory: () => '/',
    getCanonicalFileName: normalizeVirtualPath,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists(fileName) {
      return mountedPaths.has(normalizeVirtualPath(fileName));
    },
    readFile(fileName) {
      const normalized = normalizeVirtualPath(fileName);
      if (normalized === inputPath) {
        return inputText;
      }
      if (!mountedPaths.has(normalized)) {
        return undefined;
      }
      return staticFiles.get(normalized);
    },
    directoryExists(dirName) {
      const normalized = normalizeVirtualPath(dirName).replace(/\/+$/u, '');
      const prefix = normalized === '' ? '/' : `${normalized}/`;
      for (const file of mountedPaths) {
        if (file.startsWith(prefix)) {
          return true;
        }
      }
      return false;
    },
    getDirectories(dirName) {
      const normalized = normalizeVirtualPath(dirName).replace(/\/+$/u, '');
      const prefix = normalized === '' ? '/' : `${normalized}/`;
      const dirs = new Set<string>();
      for (const file of mountedPaths) {
        if (file.startsWith(prefix)) {
          const rest = file.slice(prefix.length);
          const slash = rest.indexOf('/');
          if (slash !== -1) {
            dirs.add(rest.slice(0, slash));
          }
        }
      }
      return [...dirs];
    },
  };

  const compilerOptions: TS.CompilerOptions = {
    allowJs: true,
    checkJs: true,
    noEmit: true,
    strict: false,
    strictNullChecks: false,
    noImplicitAny: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    moduleDetection: ts.ModuleDetectionKind.Legacy,
    lib: ['lib.es2022.d.ts'],
    types: [],
    skipLibCheck: true,
  };

  const program = ts.createProgram(rootNames, compilerOptions, host);
  const checker = program.getTypeChecker();

  const seenKeys = new Set<string>();
  const addIssueAtOffset = (
    tsOffset: number,
    code: IssueCode,
    message: string,
    symbol?: string,
    hint?: string,
  ): void => {
    const localOffset = Math.max(
      0,
      Math.min(tsOffset - userStart, section.content.length),
    );
    const { line, column } = toLineColumn(
      section.toDocumentOffset(localOffset),
    );
    const dedupeKey = `${line}:${column}:${code}:${symbol ?? message}`;
    if (seenKeys.has(dedupeKey)) {
      return;
    }
    seenKeys.add(dedupeKey);
    const issue: CheckIssue = {
      line,
      column,
      code,
      thread,
      message,
    };
    if (symbol !== undefined) {
      issue.symbol = symbol;
    }
    if (hint !== undefined) {
      issue.hint = hint;
    }
    issues.push(issue);
  };

  // 1. Filter TypeScript semantic diagnostics down to undeclared globals and
  //    closed platform-type errors (zero false positives on dynamic JS objects).
  const diagnostics = program.getSemanticDiagnostics(inputSourceFile);
  for (const diag of diagnostics) {
    if (
      diag.start === undefined
      || diag.start < userStart
      || diag.start > userEnd
    ) {
      continue;
    }
    const diagEnd = diag.start + (diag.length ?? 0);
    const spanNode = findNodeMatchingSpan(
      ts,
      inputSourceFile,
      diag.start,
      diagEnd,
    );

    switch (diag.code) {
      case 2304:
      case 2552:
      case 2584:
      case 2591:
      case 2592:
      case 2593:
      case 2693:
      case 2868:
      case 18004: {
        if (isOffsetInsideJSDoc(ts, inputSourceFile, diag.start)) {
          break;
        }
        const name = extractMissingNameFromDiagnostic(
          ts,
          diag,
          inputSourceFile,
        );
        if (name === null) {
          break;
        }
        const classification = classifyDisallowedGlobal(
          name,
          thread,
          false,
          meta,
        );
        addIssueAtOffset(
          diag.start,
          classification.code,
          classification.message,
          name,
          classification.hint,
        );
        break;
      }

      case 2451:
      case 2300: {
        if (
          section.hasThreadRuntime
          && ts.isIdentifier(spanNode)
          && spanNode.text === 'LynxRuntime'
        ) {
          addIssueAtOffset(
            diag.start,
            'syntax-error',
            `Top-level lexical declaration \`LynxRuntime\` conflicts with the loaded \`@lynx-js/lynx-runtime\` script in \`<script thread="${thread}">\`.`,
            'LynxRuntime',
            'Use the loaded `LynxRuntime` binding directly or rename the local variable.',
          );
        }
        break;
      }

      case 2339:
      case 2551:
      case 7017:
      case 7053: {
        const target = resolvePropertyAccessTarget(ts, spanNode, checker);
        if (target === null) {
          break;
        }
        const receiverType = checker.getTypeAtLocation(target.receiverNode);
        const origin = getPlatformTypeSource(ts, receiverType, checker);
        if (origin === null) {
          break;
        }
        if (origin.kind === 'globalThis') {
          if (target.propName === null) {
            break;
          }
          const classification = classifyDisallowedGlobal(
            target.propName,
            thread,
            true,
            meta,
          );
          addIssueAtOffset(
            target.reportNode.getStart(inputSourceFile),
            classification.code,
            classification.message,
            target.propName,
            classification.hint,
          );
        } else {
          const rawMessage = ts.flattenDiagnosticMessageText(
            diag.messageText,
            '\n',
          );
          const classified = classifyPlatformPropertyIssue(
            origin,
            target.propName,
            thread,
            rawMessage,
            meta,
          );
          addIssueAtOffset(
            diag.start,
            classified.code,
            classified.message,
            classified.symbol,
            classified.hint,
          );
        }
        break;
      }

      case 2349: {
        const call = findOwningCallForDiagnostic(ts, spanNode, diag, checker);
        if (
          call === null
          || (!ts.isCallExpression(call) && !ts.isNewExpression(call))
        ) {
          break;
        }
        const calleeType = checker.getTypeAtLocation(call.expression);
        let isPlatformTarget =
          getPlatformTypeSource(ts, calleeType, checker) !== null;
        if (
          !isPlatformTarget
          && (ts.isPropertyAccessExpression(call.expression)
            || ts.isElementAccessExpression(call.expression))
        ) {
          const receiverType = checker.getTypeAtLocation(
            call.expression.expression,
          );
          isPlatformTarget =
            getPlatformTypeSource(ts, receiverType, checker) !== null;
        }
        if (isPlatformTarget) {
          addIssueAtOffset(
            diag.start,
            'type-error',
            ts.flattenDiagnosticMessageText(diag.messageText, '\n'),
          );
        }
        break;
      }

      case 2554:
      case 2555:
      case 2345:
      case 2769:
      case 2353:
      case 2561:
      case 2322:
      case 2559: {
        const call = findOwningCallForDiagnostic(ts, spanNode, diag, checker);
        if (call === null || !isPlatformCall(ts, call, checker)) {
          break;
        }
        if (
          (diag.code === 2345 || diag.code === 2322)
          && isUnknownTypedArgNode(ts, spanNode, checker)
        ) {
          break;
        }
        addIssueAtOffset(
          diag.start,
          'type-error',
          ts.flattenDiagnosticMessageText(diag.messageText, '\n'),
        );
        break;
      }

      default:
        break;
    }
  }

  // 2. Collect BTS wrapper restricted parameter symbols + single-pass init map.
  const restrictedParamSymbols = new Map<TS.Symbol, string>();
  let btsWrapperFn: TS.FunctionDeclaration | undefined;
  let restrictedParamInits = new Map<TS.Symbol, ParamInitRecord[]>();
  if (thread === 'background') {
    const firstStmt = inputSourceFile.statements[0];
    if (firstStmt !== undefined && ts.isFunctionDeclaration(firstStmt)) {
      btsWrapperFn = firstStmt;
      for (const param of firstStmt.parameters) {
        if (
          ts.isIdentifier(param.name)
          && RESTRICTED_BACKGROUND_WRAPPER_PARAMS.has(param.name.text)
        ) {
          const sym = checker.getSymbolAtLocation(param.name);
          if (sym !== undefined) {
            restrictedParamSymbols.set(sym, param.name.text);
          }
        }
      }
      restrictedParamInits = collectRestrictedParamInits(
        ts,
        btsWrapperFn,
        restrictedParamSymbols,
        userStart,
        userEnd,
        inputSourceFile,
        checker,
      );
    }
  }

  // 3. Disallow top-level `var` (including inside nested blocks) and top-level
  //    `function` declarations of forbidden Element PAPI names.
  const rootScopeNode: TS.Node = btsWrapperFn ?? inputSourceFile;
  const topStatements = thread === 'background'
    ? (btsWrapperFn?.body?.statements ?? [])
    : inputSourceFile.statements;
  for (const stmt of topStatements) {
    if (stmt.getStart(inputSourceFile) < userStart) {
      continue;
    }
    if (
      ts.isFunctionDeclaration(stmt)
      && stmt.name !== undefined
      && FORBIDDEN_MAIN_THREAD_APIS.has(stmt.name.text)
    ) {
      const classification = classifyDisallowedGlobal(
        stmt.name.text,
        thread,
        false,
        meta,
      );
      addIssueAtOffset(
        stmt.name.getStart(inputSourceFile),
        classification.code,
        classification.message,
        stmt.name.text,
        classification.hint,
      );
    }
  }

  // 4. Targeted TypeChecker symbol checks over user AST nodes:
  //    (a) Unsupported PrimJS ES globals declared in TS lib.es2022*.d.ts
  //    (b) Restricted BTS wrapper placeholder parameters (`window`, `document`, etc.)
  //    (c) `LynxRuntime` referenced before its `<script src>`
  //    (d) CommonJS special names (`require`/`module`/`exports`) on MTS
  //    (e) `globalThis.<forbiddenApi> = ...` writes
  const checkEarlyRuntime = section.hasThreadRuntime
    && (section.runtimeAvailableFrom === undefined
      || section.runtimeAvailableFrom > 0);
  const runtimeAvailableTsOffset = section.runtimeAvailableFrom === undefined
    ? userEnd + 1
    : userStart + section.runtimeAvailableFrom;

  const checkGlobalThisStaticProp = (
    propName: string | null,
    receiverNode: TS.Node,
    reportOffset: number,
  ): void => {
    if (propName === null) {
      return;
    }
    const isForbidden = FORBIDDEN_MAIN_THREAD_APIS.has(propName);
    const isUnsupported = UNSUPPORTED_PRIMJS_GLOBALS.has(propName);
    const isEarlyRuntime = checkEarlyRuntime
      && propName === 'LynxRuntime'
      && reportOffset < runtimeAvailableTsOffset;
    if (!isForbidden && !isUnsupported && !isEarlyRuntime) {
      return;
    }
    const receiverType = checker.getTypeAtLocation(receiverNode);
    if (isGlobalThisType(receiverType, checker)) {
      const classification = classifyDisallowedGlobal(
        propName,
        thread,
        true,
        meta,
      );
      addIssueAtOffset(
        reportOffset,
        classification.code,
        classification.message,
        propName,
        classification.hint,
      );
    }
  };

  const visitUserNode = (node: TS.Node): void => {
    const nodeStart = node.getStart(inputSourceFile);
    const inUserRange = nodeStart >= userStart && node.getEnd() <= userEnd;

    if (inUserRange) {
      if (ts.isIdentifier(node) && isIdentifierValueRead(ts, node)) {
        const name = node.text;
        const symbol = getReadIdentifierSymbol(ts, node, checker);

        if (
          UNSUPPORTED_PRIMJS_GLOBALS.has(name)
          && isSymbolOnlyFromLib(symbol)
        ) {
          const classification = classifyDisallowedGlobal(
            name,
            thread,
            false,
            meta,
          );
          addIssueAtOffset(
            nodeStart,
            classification.code,
            classification.message,
            name,
            classification.hint,
          );
        } else if (COMMONJS_SPECIAL_GLOBALS.has(name)) {
          const scopeSym = checker
            .getSymbolsInScope(node, ts.SymbolFlags.Value)
            .find((candidate) => candidate.name === name);
          const effectiveSym = scopeSym ?? symbol;
          const isUserDeclared = hasUserDeclaration(
            ts,
            effectiveSym,
            inputSourceFile,
            userStart,
            userEnd,
          );
          const isInitializedBtsParam = btsWrapperFn !== undefined
            && effectiveSym !== undefined
            && isRestrictedParamInitializedForRead(
              ts,
              node,
              restrictedParamInits.get(effectiveSym),
              btsWrapperFn,
              inputSourceFile,
            );
          if (!isUserDeclared && !isInitializedBtsParam) {
            const classification = classifyDisallowedGlobal(
              name,
              thread,
              false,
              meta,
            );
            addIssueAtOffset(
              nodeStart,
              classification.code,
              classification.message,
              name,
              classification.hint,
            );
          }
        } else if (
          btsWrapperFn !== undefined
          && symbol !== undefined
          && restrictedParamSymbols.has(symbol)
          && !isRestrictedParamInitializedForRead(
            ts,
            node,
            restrictedParamInits.get(symbol),
            btsWrapperFn,
            inputSourceFile,
          )
        ) {
          const classification = classifyDisallowedGlobal(
            name,
            thread,
            false,
            meta,
          );
          addIssueAtOffset(
            nodeStart,
            classification.code,
            classification.message,
            name,
            classification.hint,
          );
        } else if (
          checkEarlyRuntime
          && name === 'LynxRuntime'
          && nodeStart < runtimeAvailableTsOffset
          && isSymbolFromRuntimeBinding(symbol, inputSourceFile, userStart)
        ) {
          const classification = classifyDisallowedGlobal(
            name,
            thread,
            false,
            meta,
          );
          addIssueAtOffset(
            nodeStart,
            classification.code,
            classification.message,
            name,
            classification.hint,
          );
        }
      } else if (
        ts.isVariableDeclarationList(node)
        && (node.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) === 0
        && findEnclosingFunction(ts, node, rootScopeNode) === rootScopeNode
      ) {
        for (const decl of node.declarations) {
          const ids: TS.Identifier[] = [];
          collectBindingIdentifiers(ts, decl.name, ids);
          for (const id of ids) {
            if (FORBIDDEN_MAIN_THREAD_APIS.has(id.text)) {
              const classification = classifyDisallowedGlobal(
                id.text,
                thread,
                false,
                meta,
              );
              addIssueAtOffset(
                id.getStart(inputSourceFile),
                classification.code,
                classification.message,
                id.text,
                classification.hint,
              );
            }
          }
        }
      } else if (
        ts.isCallExpression(node)
        && ts.isPropertyAccessExpression(node.expression)
        && ts.isIdentifier(node.expression.expression)
        && node.expression.expression.text === 'Object'
        && node.expression.name.text === 'defineProperty'
        && node.arguments.length >= 2
      ) {
        const propName = extractStaticKeyFromExpression(
          ts,
          node.arguments[1],
          checker,
        );
        if (propName !== null && FORBIDDEN_MAIN_THREAD_APIS.has(propName)) {
          checkGlobalThisStaticProp(propName, node.arguments[0]!, nodeStart);
        }
      } else if (ts.isPropertyAccessExpression(node)) {
        checkGlobalThisStaticProp(node.name.text, node.expression, nodeStart);
      } else if (ts.isElementAccessExpression(node)) {
        const propName = extractStaticKeyFromExpression(
          ts,
          node.argumentExpression,
          checker,
        );
        checkGlobalThisStaticProp(propName, node.expression, nodeStart);
      } else if (
        ts.isBindingElement(node)
        && ts.isObjectBindingPattern(node.parent)
      ) {
        const target = resolvePropertyAccessTarget(ts, node, checker);
        if (target !== null) {
          checkGlobalThisStaticProp(
            target.propName,
            target.receiverNode,
            nodeStart,
          );
        }
      } else if (
        (ts.isShorthandPropertyAssignment(node)
          || ts.isPropertyAssignment(node))
        && ts.isObjectLiteralExpression(node.parent)
        && ts.isBinaryExpression(node.parent.parent)
        && node.parent.parent.left === node.parent
        && node.parent.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ) {
        const propName = extractStaticPropertyName(ts, node.name, checker);
        checkGlobalThisStaticProp(
          propName,
          node.parent.parent.right,
          nodeStart,
        );
      }
    }

    ts.forEachChild(node, visitUserNode);
  };
  visitUserNode(inputSourceFile);

  return { ran: true };
}
