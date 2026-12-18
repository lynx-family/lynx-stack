// Copyright 2025 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * @packageDocumentation
 *
 * A webpack plugin to load externals in Lynx. Use `lynx.fetchBundle()` and `lynx.loadScript()` API to load and parse the externals.
 *
 * @remarks
 * Requires Lynx version 3.5 or later.
 */

import { compileFunction } from 'node:vm';

import type {
  Chunk,
  Compiler,
  ExternalItemFunctionData,
  ExternalItemValue,
  ExternalsType,
} from '@rspack/core';

import { RuntimeGlobals as LynxRuntimeGlobals } from '@lynx-js/webpack-runtime-globals';

/**
 * The options of the `ExternalsLoadingPlugin`.
 *
 * @public
 */
export interface ExternalsLoadingPluginOptions {
  /**
   * The name of the main thread layer.
   */
  mainThreadLayer: string;

  /**
   * The name of the background layer.
   */
  backgroundLayer: string;

  /**
   * Specify the externals to be loaded. The externals should be Lynx Bundles.
   *
   * @example
   *
   * Load `lodash` library in background layer and `main-thread` layer.
   *
   * ```js
   * module.exports = {
   *  plugins: [
   *    new ExternalsLoadingPlugin({
   *      mainThreadLayer: 'main-thread',
   *      backgroundLayer: 'background',
   *      externals: {
   *        lodash: {
   *          url: 'http://lodash.lynx.bundle',
   *          background: { sectionPath: 'background' },
   *          mainThread: { sectionPath: 'mainThread' },
   *        },
   *      },
   *    }),
   *  ],
   * };
   * ```
   *
   * @example
   *
   * Load `lodash` library only in background layer.
   *
   * ```js
   * module.exports = {
   *  plugins: [
   *    new ExternalsLoadingPlugin({
   *      mainThreadLayer: 'main-thread',
   *      backgroundLayer: 'background',
   *      externals: {
   *        lodash: {
   *          url: 'http://lodash.lynx.bundle',
   *          background: { sectionPath: 'background' }
   *        },
   *      },
   *    }),
   *  ],
   * };
   * ```
   */
  externals: Record<
    string,
    ExternalValue
  >;
  /**
   * This option indicates what global object will be used to mount the library.
   *
   * In Lynx, the library will be mounted to `lynx[Symbol.for("__LYNX_EXTERNAL_GLOBAL__")]` by default.
   *
   * If you have enabled share js context and want to reuse the library by mounting to the global object, you can set this option to `'globalThis'`.
   *
   * @default 'lynx'
   */
  globalObject?: 'lynx' | 'globalThis' | undefined;

  /**
   * The timeout in milliseconds for loading the externals.
   *
   * @defaultValue 5000
   */
  timeout?: number | undefined;

  /**
   * The number of additional attempts when fetching the external bundle times out (`response.code === -2`).
   *
   * @defaultValue 0
   */
  retries?: number | undefined;
}

/**
 * The value item of the externals.
 *
 * @public
 */
export interface ExternalValue {
  /**
   * A bundle URL or a standalone resolver evaluated on first import.
   *
   * Resolvers must not capture build-time variables. A string result preserves
   * synchronous loading; a Promise result requires asynchronous loading.
   *
   * Use this when the external bundle is hosted outside the current build
   * output, such as on a CDN. If both `url` and `bundlePath` are provided,
   * `url` takes precedence because it is already the fully resolved address.
   */
  url?: string | (() => string | Promise<string>);

  /**
   * The bundle path resolved against the runtime public path.
   *
   * Prefer this over `url` when the bundle should follow the active
   * `publicPath`. The runtime will load it with `publicPath + bundlePath`,
   * which keeps external bundle resolution aligned with the current build
   * output without hard-coding an absolute URL into the generated runtime code.
   */
  bundlePath?: string;

  /**
   * The name of the library. Same as https://webpack.js.org/configuration/externals/#string.
   *
   * By default, the library name is the same as the externals key. For example:
   *
   * The config
   *
   * ```js
   * ExternalsLoadingPlugin({
   *   externals: {
   *     lodash: {
   *       url: '……',
   *     }
   *   }
   * })
   * ```
   *
   * Will generate the following webpack externals config:
   *
   * ```js
   * externals: {
   *   lodash: 'lynx[Symbol.for("__LYNX_EXTERNAL_GLOBAL__")].lodash',
   * }
   * ```
   *
   * If one external bundle contains multiple modules, should set the same library name to ensure it's loaded only once. For example:
   *
   * ```js
   * ExternalsLoadingPlugin({
   *   externals: {
   *     lodash: {
   *       libraryName: 'Lodash',
   *       url: '……',
   *     },
   *     'lodash-es': {
   *       libraryName: 'Lodash',
   *       url: '……',
   *     }
   *   }
   * })
   * ```
   * Will generate the following webpack externals config:
   *
   * ```js
   * externals: {
   *   lodash: 'lynx[Symbol.for("__LYNX_EXTERNAL_GLOBAL__")].Lodash',
   *   'lodash-es': 'lynx[Symbol.for("__LYNX_EXTERNAL_GLOBAL__")].Lodash',
   * }
   * ```
   *
   * You can pass an array to specify subpath of the external. Same as https://webpack.js.org/configuration/externals/#string-1. For example:
   *
   * ```js
   * ExternalsLoadingPlugin({
   *   externals: {
   *     preact: {
   *       libraryName: ['ReactLynx', 'Preact'],
   *       url: '……',
   *       async: false,
   *     },
   *   }
   * })
   * ```
   *
   * Will generate the following webpack externals config:
   *
   * ```js
   * externals: {
   *   preact: 'lynx[Symbol.for("__LYNX_EXTERNAL_GLOBAL__")].ReactLynx.Preact',
   * }
   * ```
   *
   * With the default `async: true`, a `promise` external is generated instead,
   * which picks the subpath after the library promise resolves:
   *
   * ```js
   * externals: {
   *   preact: 'promise Promise.resolve(lynx[Symbol.for("__LYNX_EXTERNAL_GLOBAL__")]["ReactLynx"]).then(function (m) { return m["Preact"]; })',
   * }
   * ```
   *
   * Pass `{ expr }` to evaluate a JavaScript expression at runtime. The
   * expression must evaluate synchronously to a library name, subpath array,
   * or `null`/`undefined` (to fall back to the request key).
   *
   * @defaultValue `undefined`
   *
   * @example `Lodash`
   */
  libraryName?: string | string[] | { expr: string };

  /**
   * Mount this external before application entry evaluation so imports stay synchronous.
   * Use the same setting for every subpath of a namespace.
   * @defaultValue false
   * @example
   * `{ startupPreload: true, async: true }`
   */
  startupPreload?: boolean;

  /**
   * Whether the source should be loaded asynchronously.
   *
   * A callback is serialized into the bundle and evaluated at runtime with
   * `SystemInfo` (falling back to `lynx.SystemInfo`). It must be a standalone
   * arrow or function expression without closures, and must return a boolean
   * synchronously. Without startupPreload, callback externals use promise module semantics,
   * including when the callback selects synchronous loading.
   *
   * @example
   * ```js
   * async: ({ systemInfo }) => ['Harmony', 'web'].includes(String(systemInfo['platform']))
   * ```
   *
   * @defaultValue `true`
   */
  async?:
    | boolean
    | ((context: { systemInfo: Record<string, unknown> }) => boolean);

  /**
   * The options of the background layer.
   *
   * @defaultValue `undefined`
   */
  background?: LayerOptions;

  /**
   * The options of the main-thread layer.
   *
   * @defaultValue `undefined`
   */
  mainThread?: LayerOptions;

  /**
   * The wait time in milliseconds.
   *
   * @defaultValue `5000`
   */
  timeout?: number;

  /**
   * The number of additional attempts when fetching the external bundle times out (`response.code === -2`).
   *
   * @defaultValue `0`
   */
  retries?: number;
}

/**
 * The options of the background or main-thread layer.
 *
 * @public
 */
export interface LayerOptions {
  /**
   * The path in `customSections`.
   */
  sectionPath: string;
}

function serializeUrlResolver(
  resolver: () => string | Promise<string>,
): string {
  const source = resolver.toString();
  try {
    compileFunction(`return (${source});`);
    return source;
  } catch {
    const expression = `Object.values({${source}})[0]`;
    compileFunction(`return (${expression});`);
    return expression;
  }
}

function isLibraryNameExpr(
  libraryName: ExternalValue['libraryName'],
): libraryName is { expr: string } {
  return (
    typeof libraryName === 'object'
    && libraryName !== null
    && !Array.isArray(libraryName)
  );
}

function getLibraryName(
  request: string | string[],
  name: ExternalValue['libraryName'],
): string {
  const library = isLibraryNameExpr(name) ? request : (name ?? request);
  return Array.isArray(library) ? library[0]! : library;
}

function getLynxExternalGlobal(globalObject?: string) {
  return `${globalObject ?? 'lynx'}[Symbol.for('__LYNX_EXTERNAL_GLOBAL__')]`;
}

function checkPreload(
  namespaces: Map<string, boolean>,
  name: string,
  external: ExternalValue,
  globalObject = 'lynx',
) {
  const key = globalObject + ':' + name;
  const preload = external.startupPreload ?? false;
  if (namespaces.has(key) && namespaces.get(key) !== preload) {
    throw new Error(`Inconsistent startupPreload for namespace ${name}`);
  }
  namespaces.set(key, preload);
}

function validateExternals(externals: Record<string, ExternalValue>): void {
  const namespaces = new Map<string, boolean>();
  for (const [request, external] of Object.entries(externals)) {
    const name = external.libraryName ?? request;
    if (isLibraryNameExpr(name)) {
      if (external.startupPreload) {
        throw new Error('startupPreload requires a static libraryName');
      }
    } else {
      const root = typeof name === 'string' ? name : name[0]!;
      checkPreload(namespaces, root, external);
    }
    if (isLibraryNameExpr(external.libraryName)) {
      const { expr } = external.libraryName;
      if (typeof expr !== 'string' || !expr.trim()) {
        throw new Error(
          `ExternalsLoadingPlugin requires a non-empty \`libraryName.expr\` for external "${request}".`,
        );
      }
      // Parse the expression as a parenthesized call argument, as emitted below.
      compileFunction(`return select((\n${expr}\n));`);
      continue;
    }

    if (external.url || external.bundlePath) {
      continue;
    }

    throw new Error(
      `ExternalsLoadingPlugin requires \`url\` or \`bundlePath\` for external "${request}".`,
    );
  }
}

const registryKey = Symbol.for('@lynx-js/externals-loading:options');

interface LayerExternal {
  name: string;
  external: ExternalValue;
  thread: 'background' | 'mainThread';
  globalObject: 'lynx' | 'globalThis';
  sectionPath: string;
}

type LayerRegistry = Map<string, Map<string, LayerExternal>>;

// Both import resolution and runtime generation must select the same registration.
// A later request only replaces the earlier one on layers it actually targets.
function collectExternals(
  registrations: ExternalsLoadingPluginOptions[],
): LayerRegistry {
  const layers: LayerRegistry = new Map();
  for (const options of registrations) {
    for (const [request, external] of Object.entries(options.externals)) {
      for (const thread of ['background', 'mainThread'] as const) {
        const section = external[thread];
        if (!section) continue;
        const layer = thread === 'background'
          ? options.backgroundLayer
          : options.mainThreadLayer;
        let requests = layers.get(layer);
        if (!requests) {
          requests = new Map();
          layers.set(layer, requests);
        }
        requests.set(request, {
          name: getLibraryName(request, external.libraryName),
          thread,
          globalObject: options.globalObject ?? 'lynx',
          sectionPath: section.sectionPath,
          external: {
            ...external,
            timeout: external.timeout ?? options.timeout ?? 5000,
            retries: external.retries ?? options.retries ?? 0,
          },
        });
      }
    }
  }
  return layers;
}

/**
 * The webpack plugin to load lynx external bundles.
 *
 * @example
 * ```js
 * // webpack.config.js
 * import { ExternalsLoadingPlugin } from '@lynx-js/externals-loading-webpack-plugin';
 *
 * export default {
 *   plugins: [
 *     new ExternalsLoadingPlugin({
 *       mainThreadLayer: 'main-thread',
 *       backgroundLayer: 'background',
 *       externals: {
 *        'lodash': {
 *          url: 'http://lodash.lynx.bundle',
 *          async: true,
 *          background: {
 *            sectionPath: 'background',
 *          },
 *          mainThread: {
 *            sectionPath: 'mainThread',
 *          },
 *        },
 *       }
 *     })
 *   ]
 * }
 * ```
 *
 * @public
 */
export class ExternalsLoadingPlugin {
  constructor(private options: ExternalsLoadingPluginOptions) {
    validateExternals(this.options.externals);
  }

  apply(compiler: Compiler): void {
    // Rspack deduplicates runtime modules by name. Install one loader after
    // every plugin (including other package copies) has registered its options.
    const target = compiler as Compiler & {
      [registryKey]?: ExternalsLoadingPluginOptions[];
    };
    const registrations = target[registryKey] ??= [];
    registrations.push(this.options);
    if (registrations.length > 1) return;

    compiler.hooks.environment.tap(ExternalsLoadingPlugin.name, () => {
      this.#install(compiler, collectExternals(registrations));
    });
  }

  #install(
    compiler: Compiler,
    layers: LayerRegistry,
  ): void {
    const asyncPreloadLayers = new Set<string>();
    const key = Symbol.for('@lynx-js/externals-loading:paired-libraries');
    const target = compiler as Compiler & { [key]?: Map<string, string> };
    const libraries = target[key] ??= new Map<string, string>();
    for (const [layer, requests] of layers) {
      const namespaces = new Map<string, boolean>();
      for (const [request, { name, external, globalObject }] of requests) {
        if (
          external.background?.sectionPath && external.mainThread?.sectionPath
        ) {
          libraries.set(request, name);
        }
        if (!isLibraryNameExpr(external.libraryName)) {
          checkPreload(namespaces, name, external, globalObject);
        }
        if (external.startupPreload && external.async !== false) {
          asyncPreloadLayers.add(layer);
        }
      }
    }
    // An extracted runtime has no entry layer to install the async startup wrapper.
    if (
      asyncPreloadLayers.size > 0 && compiler.options.optimization.runtimeChunk
    ) {
      throw new Error(
        'Async startupPreload requires optimization.runtimeChunk to be false.',
      );
    }

    const { RuntimeModule } = compiler.webpack;

    class ExternalsLoadingRuntimeModule extends RuntimeModule {
      constructor(
        public runtimeRequirements: Set<string>,
        private options: { layer: string },
      ) {
        super(
          'externals-loading-runtime',
          // Install the preload wrapper inside the cache-events startup wrapper.
          asyncPreloadLayers.has(options.layer)
            ? RuntimeModule.STAGE_ATTACH + 1
            : RuntimeModule.STAGE_TRIGGER,
        );
        this.runtimeRequirements = runtimeRequirements;
      }

      override generate() {
        if (!this.chunk?.name) {
          return '';
        }
        return this.#genExternalsLoadingCode(this.options.layer);
      }

      #genExternalsLoadingCode(
        chunkLayer: string,
      ): string {
        const url2fetchCode: Map<string, string> = new Map();
        const url2retries: Map<string, number> = new Map();
        const preloads = new Map<string, string>();
        const loadCode = new Set<string>();
        const requests = layers.get(chunkLayer);
        if (!requests) return '';

        // Mounts with the same name on different global objects are independent.
        const mounts = new Map<string, LayerExternal>();
        for (const entry of requests.values()) {
          const { name, external, globalObject } = entry;
          if (!external.url && !external.bundlePath) continue;
          const mount = globalObject + ':' + name;
          // Synchronous imports read the namespace immediately. Async imports
          // can await a plain value, so prefer a sync loader in either order.
          const existing = mounts.get(mount);
          if (
            existing && external.async !== false
            && (existing.external.async === false
              || Array.isArray(external.libraryName))
          ) {
            continue;
          }
          mounts.set(mount, entry);
        }
        if (mounts.size === 0) return '';
        const globals = new Set<string>();
        for (const { globalObject } of mounts.values()) {
          globals.add(getLynxExternalGlobal(globalObject));
        }
        const runtimeGlobalsInit = [...globals].map(global =>
          `${global} = ${global} === undefined ? {} : ${global};`
        );
        const singleGlobal = globals.size === 1
          ? globals.values().next().value
          : undefined;
        const deferArgs = singleGlobal ? 'name, load' : 'name, load, globals';
        const globalsDeclaration = singleGlobal
          ? `const globals = ${singleGlobal};`
          : '';
        const loadExternalFunc = `
function deferExternal(${deferArgs}) {
  ${globalsDeclaration}
  const descriptor = Object.getOwnPropertyDescriptor(globals, name);
  if ((descriptor && descriptor.get) || globals[name] !== undefined) return;
  function mount(value) {
    Object.defineProperty(globals, name, {
      value, writable: true, enumerable: true, configurable: true
    });
    return value;
  }
  Object.defineProperty(globals, name, {
    configurable: true,
    enumerable: true,
    get() { return mount(load()); },
    set: mount
  });
}

function createRetryingHandler(fetchBundle, retries) {
  let cachedResponse = null
  let asyncPromise = null
  let currentHandler = null
  let attemptsUsed = 0
  return {
    then(onFulfilled, onRejected) {
      if (asyncPromise === null) {
        asyncPromise = new Promise((resolve, reject) => {
          const tryNext = (response) => {
            if (cachedResponse !== null) {
              resolve(cachedResponse)
              return
            }
            if (response.code === -2 && attemptsUsed < retries) {
              attemptsUsed++
              try {
                currentHandler = fetchBundle()
                currentHandler.then(tryNext, reject)
              } catch (error) {
                reject(error)
              }
            } else {
              if (response.code !== -2) cachedResponse = response
              resolve(response)
            }
          }
          if (currentHandler === null) currentHandler = fetchBundle()
          currentHandler.then(tryNext, reject)
        })
      }
      return asyncPromise.then(onFulfilled, onRejected)
    },
    wait(timeout) {
      if (cachedResponse !== null) return cachedResponse
      if (currentHandler === null) currentHandler = fetchBundle()
      if (typeof currentHandler.wait !== 'function') {
        throw new Error('Synchronous external loading requires a synchronous URL resolver and a fetchBundle handler with wait(). Use async: true for asynchronous loading.')
      }
      let response = currentHandler.wait(timeout)
      while (response.code === -2 && attemptsUsed < retries) {
        attemptsUsed++
        currentHandler = fetchBundle()
        response = currentHandler.wait(timeout)
      }
      if (response.code !== -2) cachedResponse = response
      return response
    }
  }
}

const sectionMapCache = Object.create(null);
function loadSection(sectionPath, url, mainThread) {
  if (!mainThread) {
    if (!(url in sectionMapCache)) {
      sectionMapCache[url] = lynx.getCustomSectionSync('__sectionMap', url);
    }
    sectionPath = sectionMapCache[url]?.[sectionPath] ?? sectionPath;
  }
  const result = lynx.loadScript(sectionPath, { bundleName: url });
  if (mainThread) {
    if (typeof __LoadStyleSheet === 'function') {
      const styleSheet = __LoadStyleSheet(sectionPath.replace('__main-thread', '') + ':CSS', url);
      if (styleSheet !== null) {
        __AdoptStyleSheet(styleSheet);
        __FlushElementTree();
      }
    } else {
      console.warn('__LoadStyleSheet is not defined. Failed to load CSS for ' + sectionPath + ' in ' + url + '. __LoadStyleSheet is only available in LynxSDK >= 3.7');
    }
  }
  return result;
}

function createLoadExternalAsync(handler, sectionPath, mainThread) {
  return new Promise((resolve, reject) => {
    handler.then((response) => {
      if (response.code === 0) {
        try {
          resolve(loadSection(sectionPath, response.url, mainThread))
        } catch (error) {
          console.error(error)
          reject(new Error('Failed to load script ' + sectionPath + ' in ' + response.url, { cause: error }))
        }
      } else {
        reject(new Error('Failed to fetch external source ' + response.url + ' . The response is ' + JSON.stringify(response), { cause: response }));
      }
    }, reject)
  })
}

function createLoadExternalSync(handler, sectionPath, timeout, mainThread) {
  const response = handler.wait(timeout)
  if (response.code === 0) {
    try  {
      return loadSection(sectionPath, response.url, mainThread)
    } catch (error) {
      console.error(error)
      throw new Error('Failed to load script ' + sectionPath + ' in ' + response.url, { cause: error })
    }
  } else {
    throw new Error('Failed to fetch external source ' + response.url + ' . The response is ' + JSON.stringify(response), { cause: response })
  }
}
`;

        // Share fetches by URL, but never alias a host-injected value across mounts.
        const sectionLoadTracker = new Map<string, string>();

        for (
          const { name, external, globalObject, thread, sectionPath: path }
            of mounts.values()
        ) {
          const {
            url,
            bundlePath,
            async = true,
            timeout: timeoutInMs = 5000,
            retries = 0,
          } = external;
          const timeout = timeoutInMs / 1000;
          const externalName = JSON.stringify(name);
          const global = getLynxExternalGlobal(globalObject);
          const mountVar = `${global}[${externalName}]`;
          const globalArg = singleGlobal ? '' : `, ${global}`;
          const threadArg = thread === 'mainThread' ? ', true' : '';
          if (external.startupPreload) {
            preloads.set(mountVar, `[${global}, ${externalName}]`);
          }

          const normalizedExternal = bundlePath
            ? {
              ...external,
              bundlePath: bundlePath.replace(/^\/+/, ''),
            }
            : external;
          const resolver = typeof url === 'function'
            ? serializeUrlResolver(url)
            : undefined;
          const urlKey = typeof url === 'function'
            ? `resolver:${resolver}`
            : url ?? `bundlePath:${normalizedExternal.bundlePath}`;
          const fetchExpr = normalizedExternal.url
            ? JSON.stringify(normalizedExternal.url)
            : `${compiler.webpack.RuntimeGlobals.publicPath} + ${
              JSON.stringify(normalizedExternal.bundlePath)
            }`;
          const fetchCode = resolver
            ? `() => { const url = (${resolver})(); return typeof url === "string" ? lynx.fetchBundle(url, {}) : url.then(url => lynx.fetchBundle(url, {})); }`
            : `() => lynx.fetchBundle(${fetchExpr}, {})`;
          url2fetchCode.set(urlKey, fetchCode);
          url2retries.set(
            urlKey,
            Math.max(url2retries.get(urlKey) ?? 0, retries),
          );

          const sectionKey = JSON.stringify([
            globalObject,
            thread,
            urlKey,
            path,
            String(async),
          ]);
          const existingMountVar = sectionLoadTracker.get(sectionKey);
          if (existingMountVar !== undefined) {
            // Preserve any value the host may have pre-populated for this global,
            // matching the same === undefined guard used on the primary load path.
            const alias =
              `deferExternal(${externalName}, () => ${existingMountVar}${globalArg});`;
            loadCode.add(alias);
            continue;
          }
          sectionLoadTracker.set(sectionKey, mountVar);

          const handlerIndex = [...url2fetchCode.keys()].indexOf(urlKey);
          const sectionPath = JSON.stringify(path);
          if (typeof async === 'function') {
            const predicate =
              `(${async.toString()})({ systemInfo: typeof SystemInfo !== "undefined" ? SystemInfo : (lynx.SystemInfo ?? {}) })`;
            const loadAsync =
              `createLoadExternalAsync(handler${handlerIndex}, ${sectionPath}${threadArg})`;
            const loadSync = external.startupPreload
              ? `createLoadExternalSync(handler${handlerIndex}, ${sectionPath}, ${timeout}${threadArg})`
              : `new Promise(resolve => resolve(createLoadExternalSync(handler${handlerIndex}, ${sectionPath}, ${timeout}${threadArg})))`;
            const load =
              `deferExternal(${externalName}, () => ${predicate} ? ${loadAsync} : ${loadSync}${globalArg});`;
            loadCode.add(load);
            continue;
          }
          const loader = async
            ? 'createLoadExternalAsync'
            : 'createLoadExternalSync';
          const timeoutArgument = async ? '' : `, ${timeout}`;
          const load =
            `deferExternal(${externalName}, () => ${loader}(handler${handlerIndex}, ${sectionPath}${timeoutArgument}${threadArg})${globalArg});`;
          loadCode.add(load);
        }

        const code = [
          ...runtimeGlobalsInit,
          loadExternalFunc,
          ...[...url2fetchCode.entries()].map(([urlKey, fetchCode], index) =>
            `const handler${index} = createRetryingHandler(${fetchCode}, ${
              url2retries.get(urlKey) ?? 0
            });`
          ),
          ...loadCode,
        ];
        if (preloads.size > 0 && this.chunk?.hasRuntime()) {
          if (asyncPreloadLayers.has(chunkLayer)) {
            code.push(`
const startEntry = ${compiler.webpack.RuntimeGlobals.startup};
${compiler.webpack.RuntimeGlobals.startup} = () => {
  const pending = [];
  try {
    for (const [globals, name] of [${[...preloads.values()].join(', ')}]) {
      const value = globals[name];
      if (typeof value?.then === 'function') {
        pending.push(value.then(namespace => { globals[name] = namespace; }));
      }
    }
  } catch (error) {
    // A synchronous load can throw after earlier async loads have started.
    if (pending.length) Promise.all(pending).catch(() => {});
    throw error;
  }
  return pending.length ? Promise.all(pending).then(() => startEntry()) : startEntry();
};`);
          } else {
            // Read the deferred getters before entry without forcing startup and its cache.
            for (const mount of preloads.keys()) {
              code.push(`void ${mount};`);
            }
          }
        }
        return code.join('\n');
      }
    }

    compiler.options.externals = [
      ...(Array.isArray(compiler.options.externals)
        ? compiler.options.externals
        : (typeof compiler.options.externals === 'undefined'
          ? []
          : [compiler.options.externals])),
      this.#genExternalsConfig(layers),
    ];

    compiler.hooks.compilation.tap(
      ExternalsLoadingRuntimeModule.name,
      compilation => {
        const asyncPreloadEntries = new WeakSet<Chunk>();
        // Rspack only preserves built-in requirements across the native boundary.
        // Publish the custom marker during JS runtime requirement resolution.
        compilation.hooks.runtimeRequirementInTree.for(
          compiler.webpack.RuntimeGlobals.startup,
        )
          .tap(ExternalsLoadingRuntimeModule.name, (chunk, requirements) => {
            if (asyncPreloadEntries.has(chunk)) {
              requirements.add(LynxRuntimeGlobals.lynxStartupPreload);
            }
          });
        compilation.hooks.additionalTreeRuntimeRequirements
          .tap(
            ExternalsLoadingRuntimeModule.name,
            (chunk, runtimeRequirements) => {
              const modules = compilation.chunkGraph.getChunkModulesIterable(
                chunk,
              );
              let layer: string | undefined;
              for (const module of modules) {
                if (module.layer) {
                  layer = module.layer;
                  break;
                }
              }
              if (!layer) {
                // Skip chunks without a layer
                return;
              }
              if (chunk.hasRuntime() && asyncPreloadLayers.has(layer)) {
                runtimeRequirements.add(
                  compiler.webpack.RuntimeGlobals.startup,
                );
                asyncPreloadEntries.add(chunk);
              }
              runtimeRequirements.add(
                compiler.webpack.RuntimeGlobals.publicPath,
              );
              compilation.addRuntimeModule(
                chunk,
                new ExternalsLoadingRuntimeModule(runtimeRequirements, {
                  layer,
                }),
              );
            },
          );
      },
    );
  }

  /**
   * If the external is async, use `promise` external type; otherwise, use `var` external type.
   */
  #genExternalsConfig(
    layers: LayerRegistry,
  ): (
    data: ExternalItemFunctionData,
    callback: (
      err?: Error,
      result?: ExternalItemValue,
      type?: ExternalsType,
    ) => void,
  ) => void {
    return ({ request, contextInfo }, callback) => {
      const layer = contextInfo?.issuerLayer;
      const entry = layer && request && layers.get(layer)?.get(request);
      if (entry && request) {
        const { external, globalObject } = entry;
        const isAsync = !external.startupPreload && (external.async ?? true);
        const libraryName = external.libraryName ?? request;
        if (isLibraryNameExpr(libraryName)) {
          const globals = getLynxExternalGlobal(globalObject);
          const expr = `((target) => {
  const names = Array.isArray(target) ? target : [target ?? ${
            JSON.stringify(request)
          }];
  const library = ${globals}?.[names[0]];
  const pick = value => {
    if (value === undefined) throw new Error('External library "' + names[0] + '" is not available.');
    return names.slice(1).reduce((v, key) => v[key], value);
  };
  return ${isAsync ? 'Promise.resolve(library).then(pick)' : 'pick(library)'};
})((\n${libraryName.expr}\n))`;
          return callback(undefined, expr, isAsync ? 'promise' : 'var');
        }
        const names = Array.isArray(libraryName) ? libraryName : [libraryName];
        if (isAsync) {
          // A `promise` external must be a single expression evaluating to a
          // promise whose resolved value becomes the module exports. The
          // runtime module mounts one promise per library that resolves to
          // the whole namespace, so subpaths have to be picked after that
          // promise resolves — an array request would apply the property
          // access synchronously on the pending promise and yield undefined.
          const mount = `${getLynxExternalGlobal(globalObject)}[${
            JSON.stringify(names[0])
          }]`;
          const accessor = names.slice(1).map((name) =>
            `[${JSON.stringify(name)}]`
          ).join('');
          return callback(
            undefined,
            accessor
              ? `Promise.resolve(${mount}).then(function (m) { return m${accessor}; })`
              : `Promise.resolve(${mount})`,
            'promise',
          );
        }
        return callback(
          undefined,
          [getLynxExternalGlobal(globalObject), ...names],
          external.startupPreload ? 'var' : undefined,
        );
      }
      // Continue without externalizing the import
      callback();
    };
  }
}
