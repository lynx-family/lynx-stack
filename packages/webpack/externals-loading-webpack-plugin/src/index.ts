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

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';

import type {
  Compiler,
  ExternalItemFunctionData,
  ExternalItemValue,
  ExternalsType,
  NormalModule,
} from '@rspack/core';

/**
 * The request passed to an external bundle loader.
 *
 * @public
 */
export interface ExternalLoadRequest {
  /**
   * The bundle URL resolved from `url`, or `publicPath + bundlePath`.
   */
  readonly url: string;
}

/**
 * An external bundle loader, which returns the URL to fetch the external bundle from.
 *
 * @remarks
 * A synchronous external requires a string. An asynchronous external may return a `Promise` of it.
 *
 * @public
 */
export type ExternalLoader = (
  req: ExternalLoadRequest,
) => string | Promise<string>;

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

  /**
   * The path of a custom loader module, relative to `compiler.context`.
   *
   * The module default-exports an `ExternalLoader`, which is called before
   * each external bundle is fetched, including every retry, and returns the
   * URL to fetch it from. It is bundled into the app, so it may import other
   * modules and capture build-time configuration.
   *
   * @example
   * Load externals from another host:
   *
   * ```js
   * // external-loader.js
   * export default function loader(req) {
   *   return req.url.replace('cdn-a.example', 'cdn-b.example');
   * }
   * ```
   *
   * ```js
   * new ExternalsLoadingPlugin({
   *   // ...
   *   loader: './external-loader.js',
   * });
   * ```
   *
   * @defaultValue `undefined`
   */
  loader?: string | undefined;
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
   * or `undefined` (to fall back to the request key).
   *
   * @defaultValue `undefined`
   *
   * @example `Lodash`
   */
  libraryName?: string | string[] | { expr: string };

  /**
   * Whether the source should be loaded asynchronously.
   *
   * A callback is serialized into the bundle and evaluated at runtime with
   * `SystemInfo` (falling back to `lynx.SystemInfo`). It must be a standalone
   * arrow or function expression without closures, and must return a boolean
   * synchronously. Callback externals always use promise module semantics,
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

const LOADER_PROXY_PATH = (() => {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  // Tests import the sources directly, while the proxy is only built into `lib`.
  return path.join(
    path.basename(dir) === 'src' ? path.resolve(dir, '../lib') : dir,
    'loader-proxy.cjs',
  );
})();
// Required by the loader proxy and aliased to the configured loader.
const LOADER_ALIAS = '__lynx_external_loader__';

function getLynxExternalGlobal(globalObject?: string) {
  return `${globalObject ?? 'lynx'}[Symbol.for('__LYNX_EXTERNAL_GLOBAL__')]`;
}

function validateExternals(externals: Record<string, ExternalValue>): void {
  for (const [request, external] of Object.entries(externals)) {
    if (isLibraryNameExpr(external.libraryName)) {
      const expr = external.libraryName.expr.trim();
      if (!expr) {
        throw new Error(
          `ExternalsLoadingPlugin requires a non-empty \`libraryName.expr\` for external "${request}".`,
        );
      }
      compileFunction(`return (${expr});`);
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
    const { RuntimeModule } = compiler.webpack;

    const externalsLoadingPluginOptions = this.options;
    const externals = externalsLoadingPluginOptions.externals ?? {};

    class ExternalsLoadingRuntimeModule extends RuntimeModule {
      constructor(
        public runtimeRequirements: Set<string>,
        private options: { layer: string },
      ) {
        super(
          'externals-loading-runtime',
          RuntimeModule.STAGE_TRIGGER,
        );
        this.runtimeRequirements = runtimeRequirements;
      }

      override generate() {
        if (!this.chunk?.name || !externals) {
          return '';
        }
        return this.#genExternalsLoadingCode(this.options.layer);
      }

      // The custom loader returns the URL to fetch, and runs again on every retry.
      #genFetchWithLoader(): string {
        const { compilation, chunk } = this;
        let loaderId: string | number | null = null;
        for (const module of compilation?.modules ?? []) {
          if (
            (module as NormalModule).resource === LOADER_PROXY_PATH
            && module.layer === this.options.layer
          ) {
            loaderId = compilation!.chunkGraph.getModuleId(module);
            break;
          }
        }
        if (loaderId === null) {
          throw new Error(
            `ExternalsLoadingPlugin: the external loader module is missing from the chunk ${chunk?.name}.`,
          );
        }
        return `
function fetchWithLoader(url) {
  const fetchUrl = (url) => {
    const next = ${compiler.webpack.RuntimeGlobals.require}(${
          JSON.stringify(loaderId)
        })({ url });
    return typeof next === 'string' ? lynx.fetchBundle(next, {}) : next.then(url => lynx.fetchBundle(url, {}));
  };
  return typeof url === 'string' ? fetchUrl(url) : url.then(fetchUrl);
}`;
      }

      #genExternalsLoadingCode(
        chunkLayer: string,
      ): string {
        const url2fetchCode: Map<string, string> = new Map();
        const url2retries: Map<string, number> = new Map();
        const loadCode: Set<string> = new Set();
        // filter duplicate externals by libraryName or package name to avoid loading the same external multiple times. We keep the last one.
        const externalsMap = new Map<
          string | string[],
          ExternalsLoadingPluginOptions['externals'][string]
        >();
        let layer: 'background' | 'mainThread';
        if (chunkLayer === externalsLoadingPluginOptions.backgroundLayer) {
          layer = 'background';
        } else if (
          chunkLayer === externalsLoadingPluginOptions.mainThreadLayer
        ) {
          layer = 'mainThread';
        } else {
          return '';
        }
        const isMainThreadLayer = layer === 'mainThread';
        for (
          const [pkgName, external] of Object.entries(
            externals,
          )
        ) {
          if (isLibraryNameExpr(external.libraryName)) {
            if (external.url || external.bundlePath) {
              externalsMap.set(pkgName, external);
            }
            continue;
          }
          externalsMap.set(external.libraryName ?? pkgName, external);
        }
        const finalExternals = Array.from(externalsMap.entries());

        if (finalExternals.length === 0) {
          return '';
        }
        const lynxExternalGlobal = getLynxExternalGlobal(
          externalsLoadingPluginOptions.globalObject,
        );
        const runtimeGlobalsInit =
          `${lynxExternalGlobal} = ${lynxExternalGlobal} === undefined ? {} : ${lynxExternalGlobal};`;
        const loadExternalFunc = `
function deferExternal(name, load) {
  const globals = ${lynxExternalGlobal};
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

${
          isMainThreadLayer
            ? ''
            : `
const sectionMapCache = Object.create(null);
function resolveSectionPath(sectionPath, bundleName) {
  if (!(bundleName in sectionMapCache)) {
    sectionMapCache[bundleName] = lynx.getCustomSectionSync('__sectionMap', bundleName);
  }
  return sectionMapCache[bundleName]?.[sectionPath] ?? sectionPath;
}
`
        }
function createLoadExternalAsync(handler, sectionPath) {
  return new Promise((resolve, reject) => {
    handler.then((response) => {
      if (response.code === 0) {
        try {
          ${
          isMainThreadLayer
            ? ''
            : 'sectionPath = resolveSectionPath(sectionPath, response.url);'
        }
          const result = lynx.loadScript(sectionPath, { bundleName: response.url });
          ${
          isMainThreadLayer
            ? `
          // TODO: Use configured layer suffix instead of hard-coded __main-thread for CSS section lookup.
          if (typeof __LoadStyleSheet === 'function') {
            const styleSheet = __LoadStyleSheet(sectionPath.replace('__main-thread', '') + ':CSS', response.url);
            if (styleSheet !== null) {
              __AdoptStyleSheet(styleSheet);
              __FlushElementTree();
            }
          } else {
            console.warn('__LoadStyleSheet is not defined. Failed to load CSS for ' + sectionPath + ' in ' + response.url + '. __LoadStyleSheet is only available in LynxSDK >= 3.7');
          }
            `
            : ''
        }
          resolve(result)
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

function createLoadExternalSync(handler, sectionPath, timeout) {
  const response = handler.wait(timeout)
  if (response.code === 0) {
    try  {
      ${
          isMainThreadLayer
            ? ''
            : 'sectionPath = resolveSectionPath(sectionPath, response.url);'
        }
      const result = lynx.loadScript(sectionPath, { bundleName: response.url });
      ${
          isMainThreadLayer
            ? `
      // TODO: Use configured layer suffix instead of hard-coded __main-thread for CSS section lookup.
      if (typeof __LoadStyleSheet === 'function') {
        const styleSheet = __LoadStyleSheet(sectionPath.replace('__main-thread', '') + ':CSS', response.url);
        if (styleSheet !== null) {
          __AdoptStyleSheet(styleSheet);
          __FlushElementTree();
        }
      } else {
        console.warn('__LoadStyleSheet is not defined. Failed to load CSS for ' + sectionPath + ' in ' + response.url + '. __LoadStyleSheet is only available in LynxSDK >= 3.7');
      }
          `
            : ''
        }
      return result
    } catch (error) {
      console.error(error)
      throw new Error('Failed to load script ' + sectionPath + ' in ' + response.url, { cause: error })
    }
  } else {
    throw new Error('Failed to fetch external source ' + response.url + ' . The response is ' + JSON.stringify(response), { cause: response })
  }
}
`;

        const hasUrlLibraryNamePairInjected = new Set();
        // Track which (urlKey, sectionPath) pairs have already generated a loadScript call.
        // Maps to the mountVar of the first external that triggered the load, so subsequent
        // externals sharing the same section can reuse the result without calling loadScript again.
        const sectionLoadTracker = new Map<string, string>();

        for (const [pkgName, external] of finalExternals) {
          const {
            libraryName,
            url,
            bundlePath,
            async = true,
            timeout: timeoutInMs = externalsLoadingPluginOptions.timeout
              ?? 5000,
            retries = externalsLoadingPluginOptions.retries ?? 0,
          } = external;
          const layerOptions = external[layer];
          // Lynx fetchBundle timeout is in seconds
          const timeout = timeoutInMs / 1000;

          if (!layerOptions?.sectionPath) {
            continue;
          }

          const libraryNameWithDefault = isLibraryNameExpr(libraryName)
            ? pkgName
            : (libraryName ?? pkgName);
          const libraryNameStr = Array.isArray(libraryNameWithDefault)
            ? libraryNameWithDefault[0]
            : libraryNameWithDefault;
          const externalName = JSON.stringify(libraryNameStr);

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
          const hash = `${urlKey}-${libraryNameStr}`;
          if (hasUrlLibraryNamePairInjected.has(hash)) {
            continue;
          }
          hasUrlLibraryNamePairInjected.add(hash);

          const fetchExpr = normalizedExternal.url
            ? JSON.stringify(normalizedExternal.url)
            : `${compiler.webpack.RuntimeGlobals.publicPath} + ${
              JSON.stringify(normalizedExternal.bundlePath)
            }`;
          const fetchCode = externalsLoadingPluginOptions.loader
            ? `() => fetchWithLoader(${
              resolver ? `(${resolver})()` : fetchExpr
            })`
            : (resolver
              ? `() => { const url = (${resolver})(); return typeof url === "string" ? lynx.fetchBundle(url, {}) : url.then(url => lynx.fetchBundle(url, {})); }`
              : `() => lynx.fetchBundle(${fetchExpr}, {})`);
          url2fetchCode.set(urlKey, fetchCode);
          url2retries.set(
            urlKey,
            Math.max(url2retries.get(urlKey) ?? 0, retries),
          );

          const mountVar = `${
            getLynxExternalGlobal(
              externalsLoadingPluginOptions.globalObject,
            )
          }[${externalName}]`;

          // If another external already generated a loadScript call for this exact
          // (bundle, section, async) triple, reuse its result instead of calling
          // loadScript again. async is included in the key because sync and async
          // externals resolve to different runtime shapes (plain value vs Promise),
          // so they must not be merged even when they share the same section.
          const sectionKey = `${urlKey}||${layerOptions.sectionPath}||${
            String(async)
          }`;
          const existingMountVar = sectionLoadTracker.get(sectionKey);
          if (existingMountVar !== undefined) {
            // Preserve any value the host may have pre-populated for this global,
            // matching the same === undefined guard used on the primary load path.
            const alias =
              `deferExternal(${externalName}, () => ${existingMountVar});`;
            loadCode.add(alias);
            continue;
          }
          sectionLoadTracker.set(sectionKey, mountVar);

          const handlerIndex = [...url2fetchCode.keys()].indexOf(urlKey);
          const sectionPath = JSON.stringify(layerOptions.sectionPath);
          if (typeof async === 'function') {
            const predicate =
              `(${async.toString()})({ systemInfo: typeof SystemInfo !== "undefined" ? SystemInfo : (lynx.SystemInfo ?? {}) })`;
            const loadAsync =
              `createLoadExternalAsync(handler${handlerIndex}, ${sectionPath})`;
            const loadSync =
              `new Promise(resolve => resolve(createLoadExternalSync(handler${handlerIndex}, ${sectionPath}, ${timeout})))`;
            const load =
              `deferExternal(${externalName}, () => ${predicate} ? ${loadAsync} : ${loadSync});`;
            loadCode.add(load);
            continue;
          }
          const loader = async
            ? 'createLoadExternalAsync'
            : 'createLoadExternalSync';
          const timeoutArgument = async ? '' : `, ${timeout}`;
          const load =
            `deferExternal(${externalName}, () => ${loader}(handler${handlerIndex}, ${sectionPath}${timeoutArgument}));`;
          loadCode.add(load);
        }

        return [
          runtimeGlobalsInit,
          loadExternalFunc,
          ...(externalsLoadingPluginOptions.loader
            ? [this.#genFetchWithLoader()]
            : []),
          ...[...url2fetchCode.entries()].map(([urlKey, fetchCode], index) =>
            `const handler${index} = createRetryingHandler(${fetchCode}, ${
              url2retries.get(urlKey) ?? 0
            });`
          ),
          ...loadCode,
        ].join('\n');
      }
    }

    compiler.hooks.environment.tap(ExternalsLoadingPlugin.name, () => {
      compiler.options.externals = [
        ...(Array.isArray(compiler.options.externals)
          ? compiler.options.externals
          : (typeof compiler.options.externals === 'undefined'
            ? []
            : [compiler.options.externals])),
        this.#genExternalsConfig(externalsLoadingPluginOptions.globalObject),
      ];
      if (externalsLoadingPluginOptions.loader) {
        const resolve = compiler.options.resolve;
        resolve.alias = {
          ...resolve.alias,
          [LOADER_ALIAS]: path.resolve(
            compiler.context,
            externalsLoadingPluginOptions.loader,
          ),
        };
      }
    });

    // The custom loader is included in every layered entry, without being
    // executed. The runtime module requires it before the first fetch.
    compiler.hooks.finishMake.tapPromise(
      ExternalsLoadingPlugin.name,
      async (compilation) => {
        if (!externalsLoadingPluginOptions.loader) return;
        const layers = [
          externalsLoadingPluginOptions.backgroundLayer,
          externalsLoadingPluginOptions.mainThreadLayer,
        ];
        const tasks: Promise<void>[] = [];
        for (const [name, data] of compilation.entries) {
          let layer = data.options.layer ?? null;
          for (const dependency of layer ? [] : data.dependencies) {
            layer = compilation.moduleGraph.getModule(dependency)?.layer
              ?? null;
            if (layer) break;
          }
          if (!layer || !layers.includes(layer)) continue;
          const dependency = compiler.webpack.EntryPlugin.createDependency(
            LOADER_PROXY_PATH,
          );
          tasks.push(
            new Promise<void>((resolve, reject) =>
              compilation.addInclude(
                compiler.context,
                dependency,
                { name, layer },
                (error) => error ? reject(error) : resolve(),
              )
            ),
          );
        }
        await Promise.all(tasks);
      },
    );

    compiler.hooks.compilation.tap(
      ExternalsLoadingRuntimeModule.name,
      compilation => {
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
              runtimeRequirements.add(
                compiler.webpack.RuntimeGlobals.publicPath,
              );
              if (externalsLoadingPluginOptions.loader) {
                runtimeRequirements.add(
                  compiler.webpack.RuntimeGlobals.require,
                );
              }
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
    globalObject: ExternalsLoadingPluginOptions['globalObject'],
  ): (
    data: ExternalItemFunctionData,
    callback: (
      err?: Error,
      result?: ExternalItemValue,
      type?: ExternalsType,
    ) => void,
  ) => void {
    const { externals, backgroundLayer, mainThreadLayer } = this.options;
    const externalDeps = new Set(Object.keys(externals));

    return ({ request, contextInfo }, callback) => {
      const currentLayer = contextInfo?.issuerLayer === mainThreadLayer
        ? 'mainThread'
        : (contextInfo?.issuerLayer === backgroundLayer
          ? 'background'
          : undefined);
      if (
        request
        && externalDeps.has(request)
        && currentLayer
        && externals[request]?.[currentLayer]
      ) {
        const isAsync = externals[request]?.async ?? true;
        const libraryName = externals[request]?.libraryName ?? request;
        if (isLibraryNameExpr(libraryName)) {
          const globals = getLynxExternalGlobal(globalObject);
          const expr =
            `(() => { const r = (${libraryName.expr}); const t = r == null ? ${
              JSON.stringify(request)
            } : r; const n = Array.isArray(t) ? t : [t]; const lib = ${globals}[n[0]]; const pick = (m) => n.slice(1).reduce((v, k) => v[k], m); return ${
              isAsync ? 'Promise.resolve(lib).then(pick)' : 'pick(lib)'
            }; })()`;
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
              : (typeof isAsync === 'function'
                ? `Promise.resolve(${mount})`
                : mount),
            'promise',
          );
        }
        return callback(
          undefined,
          [getLynxExternalGlobal(globalObject), ...names],
          undefined,
        );
      }
      // Continue without externalizing the import
      callback();
    };
  }
}
