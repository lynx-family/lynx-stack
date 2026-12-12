// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { createHash } from 'node:crypto';
import path from 'node:path';

import type {
  Asset,
  Chunk,
  ChunkGroup,
  Compilation,
  Compiler,
} from '@rspack/core';
import {
  AsyncSeriesBailHook,
  AsyncSeriesWaterfallHook,
  SyncWaterfallHook,
} from '@rspack/lite-tapable';
import groupBy from 'object.groupby';

import type * as CSS from '@lynx-js/css-serializer';
import { cssChunksToMap } from '@lynx-js/css-serializer';
import { RuntimeGlobals } from '@lynx-js/webpack-runtime-globals';

import { createLynxAsyncChunksRuntimeModule } from './LynxAsyncChunksRuntimeModule.js';

export type OriginManifest = Record<string, {
  content: string;
  size: number;
}>;

/**
 * The options for encoding a Lynx bundle.
 *
 * @public
 */
export interface EncodeOptions {
  manifest?: Record<string, string | undefined> | undefined;
  compilerOptions: Record<string, string | boolean>;
  lepusCode: {
    root: string | undefined;
    lepusChunk: Record<string, string>;
    filename: string | undefined;
  } | undefined;
  // `customSections` option only takes effect on Lynx >= 2.16.
  customSections: Record<string, {
    type?: 'lazy';
    encoding?: 'JsBytecode' | 'CSS';
    content: string | Record<string, unknown> | undefined;
  }>;
  /**
   * Element template data used by encoders that support element template output.
   */
  elementTemplate?: Record<string, unknown>;
  [k: string]: unknown;
}

// Use `Symbol.for` so duplicate copies of this module (e.g. from an npm hoist
// conflict that nests two copies under node_modules) share the same hooks slot.
const LYNX_TEMPLATE_HOOKS_KEY: unique symbol = Symbol.for(
  '@lynx-js/template-webpack-plugin/hooks',
) as never;

/**
 * To allow other plugins to alter the Template, this plugin executes
 * {@link https://github.com/webpack/tapable | tapable} hooks.
 *
 * @example
 * ```js
 * class MyPlugin {
 *   apply(compiler) {
 *     compiler.hooks.compilation.tap("MyPlugin", (compilation) => {
 *       console.log("The compiler is starting a new compilation...");
 *
 *       LynxTemplatePlugin.getLynxTemplatePluginHooks(compilation).beforeEmit.tapAsync(
 *         "MyPlugin", // <-- Set a meaningful name here for stacktraces
 *         (data, cb) => {
 *           // Manipulate the content
 *           modifyTemplate(data.template)
 *           // Tell webpack to move on
 *           cb(null, data);
 *         },
 *       );
 *     });
 *   }
 * }
 * ```
 *
 * @public
 */
export interface TemplateHooks {
  /**
   * Get the real name of an async chunk. The files with the same `asyncChunkName` will be placed in the same template.
   *
   * @alpha
   */
  asyncChunkName: SyncWaterfallHook<string>;

  /**
   * Called before the encode process. Can be used to modify the encode options.
   *
   * @alpha
   */
  beforeEncode: AsyncSeriesWaterfallHook<{
    encodeData: EncodeRawData;
    filenameTemplate: string;
    /**
     * The chunk groups covered by this template.
     */
    chunkGroups: ChunkGroup[];
    intermediate: string;
    intermediateAssets: string[];
  }>;

  /**
   * Call the encode process.
   *
   * @alpha
   */
  encode: AsyncSeriesBailHook<
    {
      encodeOptions: EncodeOptions;
      intermediate?: string;
    },
    { buffer: Buffer; debugInfo: string; cssDiagnostics?: string }
  >;

  /**
   * Called before the template is emitted. Can be used to modify the template.
   *
   * @alpha
   */
  beforeEmit: AsyncSeriesWaterfallHook<{
    finalEncodeOptions: EncodeOptions;
    debugInfo: string;
    cssDiagnostics?: string;
    template: Buffer;
    outputName: string;
    mainThreadAssets: Asset[];
    cssChunks: Asset[];
    /**
     * The chunk groups covered by this template.
     */
    chunkGroups: ChunkGroup[];
  }>;

  /**
   * Called after the template is emitted.
   *
   * @alpha
   */
  afterEmit: AsyncSeriesWaterfallHook<{
    outputName: string;
  }>;
}

/**
 * Add hooks to the webpack compilation object to allow foreign plugins to
 * extend the LynxTemplatePlugin
 */
function createLynxTemplatePluginHooks(): TemplateHooks {
  return {
    asyncChunkName: new SyncWaterfallHook(['pluginArgs']),
    beforeEncode: new AsyncSeriesWaterfallHook(['pluginArgs']),
    encode: new AsyncSeriesBailHook(['pluginArgs']),
    beforeEmit: new AsyncSeriesWaterfallHook(['pluginArgs']),
    afterEmit: new AsyncSeriesWaterfallHook(['pluginArgs']),
  };
}

/**
 * The options for LynxTemplatePlugin
 *
 * @public
 */
export interface LynxTemplatePluginOptions {
  /**
   * The file to write the template to.
   * Supports subdirectories eg: `assets/template.js`.
   * [name] will be replaced by the entry name.
   * Supports a function to generate the name.
   *
   * @defaultValue `'[name].bundle'`
   */
  filename?: string | ((entryName: string) => string);

  /**
   * The filename of the lazy bundle.
   *
   * @defaultValue `'lazy-bundle/[name].[fullhash].bundle'`
   */
  lazyBundleFilename?: string;

  /**
   * The directory of the intermediate files of a bundle.
   *
   * @defaultValue `'.lynx'`
   */
  intermediate?: string;

  /**
   * List all entries which should be injected
   *
   * @defaultValue `'all'`
   */
  chunks?: 'all' | string[];

  /**
   * List all entries which should not be injected
   *
   * @defaultValue `[]`
   */
  excludeChunks?: string[];

  /**
   * {@inheritDoc @lynx-js/react-rsbuild-plugin#PluginReactLynxOptions.customCSSInheritanceList}
   *
   * @example
   *
   * By setting `customCSSInheritanceList: ['direction', 'overflow']`, only the `direction` and `overflow` properties are inheritable.
   *
   * ```js
   * import { defineConfig } from '@lynx-js/rspeedy'
   *
   * export default defineConfig({
   *  plugins: [
   *    pluginReactLynx({
   *      enableCSSInheritance: true,
   *      customCSSInheritanceList: ['direction', 'overflow']
   *    }),
   *  ],
   * })
   * ```
   */
  customCSSInheritanceList: string[] | undefined;

  /**
   * {@inheritDoc @lynx-js/react-rsbuild-plugin#PluginReactLynxOptions.debugInfoOutside}
   */
  debugInfoOutside: boolean;

  /**
   * {@inheritDoc @lynx-js/react-rsbuild-plugin#PluginReactLynxOptions.defaultDisplayLinear}
   */
  defaultDisplayLinear: boolean;

  /**
   * Declare the current dsl to the encoder.
   *
   * @public
   */
  dsl?: 'tt' | 'react' | 'react_nodiff';

  /**
   * {@inheritDoc @lynx-js/react-rsbuild-plugin#PluginReactLynxOptions.enableAccessibilityElement}
   */
  enableAccessibilityElement: boolean;

  /**
   * Use Android View level APIs and system implementations.
   */
  enableA11y: boolean;

  /**
   * {@inheritDoc @lynx-js/react-rsbuild-plugin#PluginReactLynxOptions.enableCSSInheritance}
   */
  enableCSSInheritance: boolean;

  /**
   * {@inheritDoc @lynx-js/react-rsbuild-plugin#PluginReactLynxOptions.enableCSSInvalidation}
   */
  enableCSSInvalidation: boolean;

  /**
   * {@inheritDoc @lynx-js/react-rsbuild-plugin#PluginReactLynxOptions.enableCSSSelector}
   */
  enableCSSSelector: boolean;

  /**
   * {@inheritDoc @lynx-js/react-rsbuild-plugin#PluginReactLynxOptions.enableNewGesture}
   */
  enableNewGesture: boolean;

  /**
   * {@inheritDoc @lynx-js/react-rsbuild-plugin#PluginReactLynxOptions.enableRemoveCSSScope}
   */
  enableRemoveCSSScope: boolean;

  /**
   * {@inheritDoc @lynx-js/react-rsbuild-plugin#PluginReactLynxOptions.removeDescendantSelectorScope}
   */
  removeDescendantSelectorScope: boolean;

  /**
   * {@inheritDoc @lynx-js/react-rsbuild-plugin#PluginReactLynxOptions.targetSdkVersion}
   */
  targetSdkVersion: string;

  /**
   * When enabled, the default overflow CSS property for views and components will be `'visible'`. Otherwise, it will be `'hidden'`.
   *
   * @defaultValue `true`
   */
  defaultOverflowVisible?: boolean;

  /**
   * {@inheritDoc @lynx-js/react-rsbuild-plugin#PluginReactLynxOptions.experimental_isLazyBundle}
   *
   * @alpha
   */
  experimental_isLazyBundle?: boolean;

  /**
   * Resolved lazy-bundle fetcher mode. Decided by the caller (e.g.
   * `pluginReactLynx`) from the host engine version and any
   * `REACT_LAZY_BUNDLE_FETCHER` env override.
   *
   * @public
   */
  lazyBundleFetcher?: 'FetchBundle' | 'QueryComponent';

  /**
   * Assemble every chunk into a custom section, named by this strategy.
   *
   * @remarks
   *
   * A bundle assembled this way carries no `lepusCode`, and only the chunks
   * left unnamed stay in the manifest. A `FetchBundle` lazy bundle is assembled
   * this way by default, under the three section names its runtime resolves.
   */
  customSectionNaming?:
    | ((compilation: Compilation) => CustomSectionNaming)
    | undefined;

  /**
   * The kind of bundle to encode.
   *
   * @defaultValue `'DynamicComponent'` for a lazy bundle, `'card'` otherwise.
   */
  appType?: 'card' | 'DynamicComponent' | undefined;

  /**
   * Whether to compile the main thread sections to `JsBytecode`.
   *
   * @defaultValue Enabled outside of development and debug builds, which keeps
   * the sections readable while debugging.
   */
  enableSectionBytecode?: boolean | undefined;

  /**
   * plugins passed to parser
   */
  cssPlugins: CSS.Plugin[];

  enableReuseLoadScriptExports?: boolean | undefined;
}

interface EncodeRawData {
  compilerOptions: {
    enableCSSSelector: boolean;
    targetSdkVersion: string;
    [k: string]: string | boolean;
  };
  /**
   * main-thread
   */
  lepusCode: {
    root: Asset | undefined;
    chunks: Asset[];
    filename: string | undefined;
  };
  /**
   * background thread
   */
  manifest: Record<string, string>;
  css: {
    chunks: Asset[];
  } & ReturnType<typeof cssChunksToMap>;
  // `customSections` option only takes effect on Lynx >= 2.16.
  customSections: Record<string, {
    type?: 'lazy';
    encoding?: 'JsBytecode' | 'CSS';
    content: string | Record<string, unknown>;
  }>;
  sourceContent: {
    dsl: string;
    appType: string;
    config: Record<string, unknown>;
  };
  elementTemplate?: Record<string, unknown>;
  [k: string]: unknown;
}

/**
 * LynxTemplatePlugin
 *
 * @public
 */
export class LynxTemplatePlugin {
  constructor(private options?: LynxTemplatePluginOptions | undefined) {}

  /**
   * Returns all public hooks of the Lynx template webpack plugin for the given compilation
   */
  static getLynxTemplatePluginHooks(compilation: Compilation): TemplateHooks {
    const stash = compilation as unknown as {
      [LYNX_TEMPLATE_HOOKS_KEY]?: TemplateHooks;
    };
    let hooks = stash[LYNX_TEMPLATE_HOOKS_KEY];
    // Setup the hooks only once
    if (hooks === undefined) {
      hooks = createLynxTemplatePluginHooks();
      stash[LYNX_TEMPLATE_HOOKS_KEY] = hooks;
    }
    return hooks;
  }

  /**
   * Map an async chunk id to `<lazy bundle name>/<layer>`, used to route a lazy
   * bundle's intermediate js/css/hmr outputs into a single per-bundle directory.
   * Returns undefined for non-lazy chunks.
   */
  static getAsyncChunkLayoutName(
    compilation: Compilation,
    chunkId: string | number,
  ): string | undefined {
    return LynxTemplatePluginImpl.getAsyncChunkLayoutName(compilation, chunkId);
  }

  /**
   * `defaultOptions` is the default options that the {@link LynxTemplatePlugin} uses.
   *
   * @example
   * `defaultOptions` can be used to change part of the option and keep others as the default value.
   *
   * ```js
   * // webpack.config.js
   * import { LynxTemplatePlugin } from '@lynx-js/template-webpack-plugin'
   * export default {
   *   plugins: [
   *     new LynxTemplatePlugin({
   *       ...LynxTemplatePlugin.defaultOptions,
   *       enableRemoveCSSScope: true,
   *     }),
   *   ],
   * }
   * ```
   *
   * @public
   */
  static defaultOptions: Readonly<Required<LynxTemplatePluginOptions>> = Object
    .freeze<Required<LynxTemplatePluginOptions>>({
      filename: '[name].bundle',
      customSectionNaming: undefined,
      appType: undefined,
      enableSectionBytecode: undefined,
      lazyBundleFilename: 'lazy-bundle/[name].[fullhash].bundle',
      intermediate: '.lynx',
      chunks: 'all',
      excludeChunks: [],

      // lynx-specific
      customCSSInheritanceList: undefined,
      debugInfoOutside: true,
      enableA11y: true,
      enableAccessibilityElement: false,
      enableCSSInheritance: false,
      enableCSSInvalidation: false,
      enableCSSSelector: true,
      enableNewGesture: false,
      defaultDisplayLinear: true,
      enableRemoveCSSScope: false,
      targetSdkVersion: '3.2',
      defaultOverflowVisible: true,
      removeDescendantSelectorScope: false,
      dsl: 'react_nodiff',

      experimental_isLazyBundle: false,
      lazyBundleFetcher: 'QueryComponent',
      cssPlugins: [],
      enableReuseLoadScriptExports: false,
    });

  /**
   * Convert the css chunks to css map.
   *
   * @param cssChunks - The CSS chunks content.
   * @param plugins - The CSS plugins passed to the parser.
   * @param enableCSSSelector - Whether to enable the CSS selector.
   * @returns The CSS map and css source.
   *
   * @remarks
   *
   * This helper currently forwards to `cssChunksToMap`.
   *
   * The returned `cssSource` is keyed by `cssId` and uses the synthetic
   * filename format `/cssId/<id>.css`.
   *
   * This helper does not remap generated `loc` fields to original source
   * coordinates.
   *
   * @example
   * ```
   * (console.log(LynxTemplatePlugin.convertCSSChunksToMap(
   *   ['.red { color: red; }'],
   *   [],
   *   true,
   * )));
   * ```
   */
  static convertCSSChunksToMap(
    cssChunks: Array<
      string | {
        content: string;
      }
    >,
    plugins: CSS.Plugin[],
    enableCSSSelector: boolean,
  ): {
    cssMap: Record<string, CSS.LynxStyleNode[]>;
    cssSource: Record<string, string>;
  } {
    return cssChunksToMap(cssChunks, plugins, enableCSSSelector);
  }

  /**
   * The entry point of a webpack plugin.
   * @param compiler - the webpack compiler
   */
  apply(compiler: Compiler): void {
    new LynxTemplatePluginImpl(
      compiler,
      Object.assign({}, LynxTemplatePlugin.defaultOptions, this.options),
    );
  }
}

const SECTION_MAIN_THREAD = 'main-thread';
const SECTION_BACKGROUND = 'background';

interface AsyncChunkLayout {
  name: string;
  layer: string;
}

function shortLayerName(layer: string): string {
  return layer.split(':').pop()!;
}

function getEntryFilenameOfLayer(
  entry: Compiler['options']['entry'],
  layer: string,
): string | undefined {
  if (typeof entry === 'function') {
    return undefined;
  }
  for (const description of Object.values(entry)) {
    if (
      description.layer === layer
      && typeof description.filename === 'string'
    ) {
      return description.filename.replace(/\\/g, '/');
    }
  }
  return undefined;
}
const SECTION_CSS = 'CSS';

/**
 * One custom section of a Lynx bundle.
 *
 * @public
 */
export interface CustomSectionEntry {
  type?: 'lazy';
  encoding?: 'JsBytecode' | 'CSS';
  content: string | Record<string, unknown>;
}

/**
 * Names the custom section a chunk is emitted as.
 *
 * @remarks
 *
 * Returning `undefined` keeps a chunk out of the custom sections. A background
 * chunk left out stays in the manifest, which is where the runtime looks for
 * it.
 *
 * @public
 */
export interface CustomSectionNaming {
  mainThread(assetName: string, index: number): string | undefined;
  /**
   * @param manifestKey - The key the chunk has in the manifest. A lazy bundle
   * keys it by path (`/.rspeedy/lazy-bundle/…/background.js`), an external
   * bundle by asset name.
   */
  background(manifestKey: string, index: number): string | undefined;
  css(assetName: string, index: number): string | undefined;
}

/**
 * Assemble the custom sections of a Lynx bundle.
 *
 * @param options - The chunks to assemble and how to name them.
 *
 * @returns The sections, and the manifest entries left unnamed.
 *
 * @public
 */
export function buildCustomSections(
  {
    mainThreadAssets,
    manifest,
    cssAssets,
    enableBytecode,
    naming,
    cssPlugins,
    enableCSSSelector,
  }: {
    mainThreadAssets: Asset[];
    manifest: Record<string, string>;
    cssAssets: Asset[];
    enableBytecode: boolean;
    naming: CustomSectionNaming;
    cssPlugins: CSS.Plugin[];
    enableCSSSelector: boolean;
  },
): {
  sections: Record<string, CustomSectionEntry>;
  remainingManifest: Record<string, string>;
  // The asset each section was assembled from, so its recorded location can
  // follow it out of `lepusCode` / `manifest`.
  sectionByAsset: Map<string, string>;
} {
  const sections: Record<string, CustomSectionEntry> = {};
  const sectionByAsset = new Map<string, string>();

  mainThreadAssets.forEach((asset, index) => {
    const name = naming.mainThread(asset.name, index);
    if (name === undefined) {
      return;
    }
    sectionByAsset.set(asset.name, name);
    sections[name] = {
      ...(enableBytecode ? { encoding: 'JsBytecode' as const } : {}),
      content: asset.source.source().toString(),
    };
  });

  const remainingManifest: Record<string, string> = {};
  let backgroundIndex = 0;
  for (const [manifestKey, content] of Object.entries(manifest)) {
    // The AMD wrapper entry is provided by the runtime, never by a section.
    if (manifestKey === '/app-service.js') {
      continue;
    }
    const name = naming.background(manifestKey, backgroundIndex++);
    if (name === undefined) {
      remainingManifest[manifestKey] = content;
      continue;
    }
    sectionByAsset.set(manifestKey.replace(/^\//, ''), name);
    sections[name] = { content };
  }

  cssAssets.forEach((asset, index) => {
    const name = naming.css(asset.name, index);
    if (name === undefined) {
      return;
    }
    sectionByAsset.set(asset.name, name);
    const ruleList = cssChunksToMap(
      [asset.source.source().toString()],
      cssPlugins,
      enableCSSSelector,
    ).cssMap[0] ?? [];
    sections[name] = {
      encoding: 'CSS',
      content: { ruleList },
    };
  });

  return { sections, remainingManifest, sectionByAsset };
}

// A lazy bundle is a single component: the runtime resolves these three
// sections by name, and any other background chunk stays in the manifest.
const LAZY_BUNDLE_SECTION_NAMING: CustomSectionNaming = {
  mainThread: (_assetName, index) =>
    index === 0 ? SECTION_MAIN_THREAD : undefined,
  background: (_manifestKey, index) =>
    index === 0 ? SECTION_BACKGROUND : undefined,
  css: (_assetName, index) => index === 0 ? SECTION_CSS : undefined,
};

class LynxTemplatePluginImpl {
  name = 'LynxTemplatePlugin';

  static #taskQueue: Array<() => Promise<void>> | null = null;

  // Static so it spans the one-instance-per-entry plugins, whose serial
  // same-stage taps would otherwise feed the encode pool one template at a time.
  static #templateQueues: WeakMap<Compilation, Promise<void>[]> = new WeakMap();

  static #asyncLayoutInstalled = new WeakSet<Compiler>();

  /**
   * Route a lazy bundle's intermediate JS chunk to
   * `<intermediateRoot>/lazy-bundle/<name>/<layer>.js`, co-located with the bundle's
   * other intermediate outputs (mirroring `<intermediateRoot>/main/`).
   * Non-lazy chunks keep the default `output.chunkFilename`. Installed once
   * per compiler — the plugin is instantiated once per entry.
   */
  static #installAsyncChunkLayout(
    compiler: Compiler,
    intermediateRoot: string,
  ): void {
    if (LynxTemplatePluginImpl.#asyncLayoutInstalled.has(compiler)) {
      return;
    }
    LynxTemplatePluginImpl.#asyncLayoutInstalled.add(compiler);

    const prefix = intermediateRoot === '.' ? '' : `${intermediateRoot}/`;
    let compilation: Compilation | undefined;
    compiler.hooks.thisCompilation.tap(this.name, c => {
      compilation = c;
    });

    // `environment` fires after `applyRspackOptionsDefaults`, so the default
    // `output.chunkFilename` is resolved and can serve as the fallback.
    compiler.hooks.environment.tap(this.name, () => {
      const original = compiler.options.output.chunkFilename;

      compiler.options.output.chunkFilename = (pathData, assetInfo) => {
        const id = pathData.chunk?.id;
        if (compilation !== undefined && id !== undefined && id !== null) {
          const layout = LynxTemplatePluginImpl.#getAsyncChunkLayout(
            compilation,
            id,
          );
          if (layout !== undefined) {
            const { name, layer } = layout;
            // A lazy bundle's chunk in a layer mirrors the entry of that layer:
            // `<root>/main/background.[contenthash:8].js` becomes
            // `<root>/lazy-bundle/<name>/background.[contenthash:8].js`, so it
            // follows the same `output.filenameHash` and stays in the same
            // output root as the entry (a non-Lynx entry is not intermediate).
            const entryFilename = getEntryFilenameOfLayer(
              compiler.options.entry,
              layer,
            );
            if (entryFilename === undefined) {
              return `${prefix}lazy-bundle/${name}/${shortLayerName(layer)}.js`;
            }
            const root = path.posix.dirname(path.posix.dirname(entryFilename));
            return `${root === '.' ? '' : `${root}/`}lazy-bundle/${name}/${
              path.posix.basename(entryFilename)
            }`;
          }
        }
        return typeof original === 'function'
          ? original(pathData, assetInfo)
          : original ?? '[id].js';
      };
    });
  }

  constructor(
    compiler: Compiler,
    options: Required<LynxTemplatePluginOptions>,
  ) {
    this.#options = options;

    LynxTemplatePluginImpl.#installAsyncChunkLayout(
      compiler,
      path.dirname(options.intermediate).replace(/\\/g, '/'),
    );

    // entryName to fileName conversion function
    const userOptionFilename = this.#options.filename;

    const filenameFunction = typeof userOptionFilename === 'function'
      ? userOptionFilename
      // Replace '[name]' with entry name
      : (entryName: string) =>
        userOptionFilename.replace(/\[name\]/g, entryName);

    /** output filenames for the given entry names */
    const entryNames = Object.keys(compiler.options.entry);
    const outputFileNames = new Set(
      (entryNames.length > 0 ? entryNames : ['main']).map((name) =>
        filenameFunction(name)
      ),
    );

    // convert absolute filenames into relative ones so that webpack can
    // generate them at the correct location
    const filenames = [...outputFileNames].map((outputFileName) => {
      if (path.resolve(outputFileName) === path.normalize(outputFileName)) {
        /** Once initialized the path is always a string */
        return path.relative(compiler.options.output.path!, outputFileName);
      }
      return outputFileName;
    });

    compiler.hooks.thisCompilation.tap(this.name, (compilation) => {
      const templateQueue = LynxTemplatePluginImpl.#templateQueue(
        compilation,
        compiler,
      );

      for (const filename of filenames) {
        compilation.hooks.processAssets.tap(
          {
            name: this.name,
            stage:
              /**
               * Generate the html after minification and dev tooling is done
               * and source-map is generated
               */
              compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_OPTIMIZE_HASH,
          },
          // Don't await here — the coordinator awaits the whole queue, so
          // sibling entries' encodes reach the pool concurrently.
          () => {
            templateQueue.push(
              this.#generateTemplate(compiler, compilation, filename),
            );
          },
        );
      }
    });

    compiler.hooks.thisCompilation.tap(this.name, compilation => {
      const onceForChunkSet = new WeakSet<Chunk>();
      const LynxAsyncChunksRuntimeModule = createLynxAsyncChunksRuntimeModule(
        compiler.webpack,
      );

      compilation.hooks.runtimeRequirementInTree.for(
        RuntimeGlobals.lynxAsyncChunkIds,
      ).tap(this.name, (chunk, set) => {
        if (onceForChunkSet.has(chunk)) {
          return;
        }
        onceForChunkSet.add(chunk);

        // TODO: only add `getFullHash` when using fullhash
        set.add(compiler.webpack.RuntimeGlobals.getFullHash);

        compilation.addRuntimeModule(
          chunk,
          new LynxAsyncChunksRuntimeModule((asyncChunk) => {
            const filename = LynxTemplatePluginImpl.#getLazyBundleOf(
              compilation,
              chunk,
              asyncChunk,
            );

            if (filename === undefined) {
              return undefined;
            }

            return this.#getAsyncFilenameTemplate(filename);
          }),
        );
      });

      compilation.hooks.processAssets.tapPromise({
        name: this.name,
        stage:
          /**
           * Generate the html after minification and dev tooling is done
           * and source-map is generated
           * and real content hash is generated
           */
          compiler.webpack.Compilation
            .PROCESS_ASSETS_STAGE_OPTIMIZE_HASH,
      }, async () => {
        await this.#generateAsyncTemplate(compilation);
      });
    });

    // There are multiple `LynxTemplatePlugin`s registered in one compiler.
    // We only want to tap `hooks.done` on one of them.
    if (LynxTemplatePluginImpl.#taskQueue === null) {
      LynxTemplatePluginImpl.#taskQueue = [];

      compiler.hooks.done.tap(this.name, () => {
        const queue = LynxTemplatePluginImpl.#taskQueue;
        LynxTemplatePluginImpl.#taskQueue = [];
        if (queue) {
          Promise.all(queue.map(fn => fn()))
            .catch((error) => {
              compiler.getInfrastructureLogger('LynxTemplatePlugin').error(
                error,
              );
            });
        }
      });
    }
  }

  // Returns the compilation's template-build queue, lazily creating it and
  // registering the coordinator tap (one stage later) that awaits the queue.
  static #templateQueue(
    compilation: Compilation,
    compiler: Compiler,
  ): Promise<void>[] {
    const existing = LynxTemplatePluginImpl.#templateQueues.get(compilation);
    if (existing) {
      return existing;
    }

    const queue: Promise<void>[] = [];
    LynxTemplatePluginImpl.#templateQueues.set(compilation, queue);
    compilation.hooks.processAssets.tapPromise({
      name: 'LynxTemplatePlugin:await-templates',
      stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_OPTIMIZE_HASH
        + 1,
    }, async () => {
      // allSettled (not all): every encode was started eagerly, so wait for all
      // of them to finish before the phase unwinds — otherwise a single
      // rejection would let webpack move on while siblings still emit assets.
      const results = await Promise.allSettled(queue.splice(0));
      for (const result of results) {
        if (result.status === 'rejected') {
          compilation.errors.push(result.reason as Error);
        }
      }
    });
    return queue;
  }

  async #generateTemplate(
    _compiler: Compiler,
    compilation: Compilation,
    filenameTemplate: string,
  ) {
    // Get all entry point names for this template file
    const entryNames = Array.from(compilation.entrypoints.keys());
    const filteredEntryNames = this.#filterEntryChunks(
      entryNames,
      this.#options.chunks,
      this.#options.excludeChunks,
    );

    const assetsInfoByGroups = this.#getAssetsInformationByGroups(
      compilation,
      filteredEntryNames,
    );

    await this.#encodeByAssetsInformation(
      compilation,
      assetsInfoByGroups,
      filteredEntryNames
        .map(name =>
          compilation.namedChunkGroups.get(name)
            ?? compilation.entrypoints.get(name)
        )
        .filter((cg): cg is ChunkGroup => cg !== undefined),
      filenameTemplate,
      this.#options.intermediate,
      /** isAsync */ this.#options.experimental_isLazyBundle,
    );
  }

  static #asyncChunkGroups = new WeakMap<
    Compilation,
    Record<string, ChunkGroup[]>
  >();

  static #getAsyncChunkGroups(compilation: Compilation) {
    let asyncChunkGroups = LynxTemplatePluginImpl.#asyncChunkGroups.get(
      compilation,
    );

    if (asyncChunkGroups) {
      return asyncChunkGroups;
    }

    const hooks = LynxTemplatePlugin.getLynxTemplatePluginHooks(compilation);

    const resources = collectChunkGroupResources(compilation);
    const context = compilation.compiler.context;

    asyncChunkGroups = groupBy(
      // A statically imported module goes to the initial chunk, leaving its
      // async chunk empty; `RemoveEmptyChunksPlugin` drops that chunk but
      // keeps the group, which would otherwise emit an empty lazy bundle.
      compilation.chunkGroups.filter(cg =>
        !cg.isInitial() && cg.chunks.length > 0 && resources.has(cg)
      ),
      cg => {
        // A `webpackChunkName` is user-provided (the react transform no longer
        // injects one) — group by it, after the `asyncChunkName` hook. Unnamed
        // chunk groups are grouped by the resolved modules of their dynamic
        // imports so that the same file imported via different paths (relative
        // or alias) produces a single lazy bundle.
        // See https://github.com/lynx-family/lynx-stack/issues/455
        if (cg.name !== null && cg.name !== undefined) {
          // import(/* webpackChunkName: 'a' */ './PageA.js') uses the hook's
          // name for both thread layers. Named context imports do too, even
          // when they have no resolved resource path.
          return hooks.asyncChunkName.call(cg.name);
        }
        const chunkGroupResources = resources.get(cg);
        if (chunkGroupResources) {
          return resourcesToLazyBundleName(chunkGroupResources, context);
        }
        return '';
      },
    );

    asyncChunkGroups = LynxTemplatePluginImpl.#splitLazyBundles(
      compilation,
      asyncChunkGroups,
    );

    LynxTemplatePluginImpl.#asyncChunkGroups.set(compilation, asyncChunkGroups);

    return asyncChunkGroups;
  }

  /** The lazy bundle that a lazy bundle was split from, by name. */
  static #lazyBundleBases = new WeakMap<Compilation, Map<string, string>>();

  /**
   * An unnamed `import()` creates one chunk group per importing module, and
   * the chunks of these groups differ when their entries do not contain the
   * same modules. A lazy bundle holds one chunk per layer, so such groups
   * cannot make up one lazy bundle: emit one lazy bundle per set of chunks
   * instead, the way a web build emits one file per chunk.
   */
  static #splitLazyBundles(
    compilation: Compilation,
    asyncChunkGroups: Record<string, ChunkGroup[]>,
  ): Record<string, ChunkGroup[]> {
    const bases = new Map<string, string>();
    LynxTemplatePluginImpl.#lazyBundleBases.set(compilation, bases);
    let importers: Map<ChunkGroup, string[]> | undefined;

    const result = Object.create(null) as Record<string, ChunkGroup[]>;
    for (const [name, chunkGroups] of Object.entries(asyncChunkGroups)) {
      result[name] = chunkGroups;
      if (name === '' || chunkGroups.some(group => group.name != null)) {
        continue;
      }

      // Only a lazy bundle that would hold several chunks of its own in one
      // layer is split.
      const groups = new Set(chunkGroups);
      const chunksOfLayer = new Map<string, number>();
      let conflicting = false;
      for (const chunk of new Set(chunkGroups.flatMap(group => group.chunks))) {
        if (![...chunk.groupsIterable].every(group => groups.has(group))) {
          continue;
        }
        // A build without layers has one chunk per lazy bundle.
        const layer = getChunkLayer(compilation, chunk) ?? '';
        const count = (chunksOfLayer.get(layer) ?? 0) + 1;
        chunksOfLayer.set(layer, count);
        conflicting ||= count > 1;
      }
      if (!conflicting) {
        continue;
      }

      // The groups of one importing module belong together: its main-thread
      // and its background import. Importing modules that end up with the
      // same chunks share a lazy bundle.
      importers ??= collectChunkGroupImporters(compilation);
      const chunksOfImporter = new Map<string, Set<Chunk>>();
      for (const group of chunkGroups) {
        const importer = JSON.stringify(importers.get(group) ?? []);
        let chunks = chunksOfImporter.get(importer);
        if (!chunks) {
          chunks = new Set();
          chunksOfImporter.set(importer, chunks);
        }
        for (const chunk of group.chunks) {
          chunks.add(chunk);
        }
      }
      const chunkIndex = new Map<Chunk, number>();
      const variantOfImporter = new Map<string, string>();
      const importersOfVariant = new Map<string, string[]>();
      for (const [importer, chunks] of chunksOfImporter) {
        const variant = Array.from(chunks, chunk => {
          if (!chunkIndex.has(chunk)) {
            chunkIndex.set(chunk, chunkIndex.size);
          }
          return chunkIndex.get(chunk)!;
        }).sort((a, b) => a - b).join(',');
        variantOfImporter.set(importer, variant);
        importersOfVariant.set(variant, [
          ...(importersOfVariant.get(variant) ?? []),
          importer,
        ]);
      }
      if (importersOfVariant.size < 2) {
        continue;
      }

      delete result[name];
      for (const group of chunkGroups) {
        const variant = variantOfImporter.get(
          JSON.stringify(importers.get(group) ?? []),
        )!;
        const digest = createHash('sha256')
          .update(
            [name, ...importersOfVariant.get(variant)!.sort()].join('\n'),
          )
          .digest('hex')
          .slice(0, 8);
        const variantName = `${
          name.slice(0, LAZY_BUNDLE_NAME_LIMIT - digest.length - 1)
        }-${digest}`;
        bases.set(variantName, name);
        (result[variantName] ??= []).push(group);
      }
    }

    return result;
  }

  /**
   * Return the lazy bundle that the runtime of `runtimeChunk` loads for an
   * async chunk. A chunk can be part of several lazy bundles that were split
   * from one: take the one that an import of this runtime creates.
   */
  static #getLazyBundleOf(
    compilation: Compilation,
    runtimeChunk: Chunk,
    asyncChunk: Chunk,
  ): string | undefined {
    const owner = LynxTemplatePluginImpl.#getLazyBundleOwner(
      compilation,
      asyncChunk.id!,
    );
    const bases = LynxTemplatePluginImpl.#lazyBundleBases.get(compilation);
    const base = owner === undefined ? undefined : bases?.get(owner);
    if (base === undefined) {
      return owner;
    }
    let reachable = LynxTemplatePluginImpl.#reachableChunkGroups.get(
      runtimeChunk,
    );
    if (!reachable) {
      reachable = new Set(runtimeChunk.groupsIterable);
      for (const group of reachable) {
        for (const child of group.childrenIterable) {
          reachable.add(child);
        }
      }
      LynxTemplatePluginImpl.#reachableChunkGroups.set(runtimeChunk, reachable);
    }
    for (
      const [name, chunkGroups] of Object.entries(
        LynxTemplatePluginImpl.#getAsyncChunkGroups(compilation),
      )
    ) {
      if (
        bases!.get(name) === base
        && chunkGroups.some(group =>
          reachable.has(group) && group.chunks.includes(asyncChunk)
        )
      ) {
        return name;
      }
    }
    return owner;
  }

  /** The chunk groups that the runtime of a chunk can load, with its own. */
  static #reachableChunkGroups = new WeakMap<Chunk, Set<ChunkGroup>>();

  static #lazyBundleOwners = new WeakMap<
    Compilation,
    Map<string | number, string>
  >();

  /** Return the owning lazy bundle, or undefined for ordinary/shared chunks. */
  static #getLazyBundleOwner(
    compilation: Compilation,
    chunkId: string | number,
  ): string | undefined {
    let owners = LynxTemplatePluginImpl.#lazyBundleOwners.get(compilation);
    if (!owners) {
      owners = new Map<string | number, string>();
      // import('./PageA.js') and import('@/PageA.js') can create different
      // groups but resolve to the same file. Their resource keys match, so
      // sharing a chunk between these groups still counts as one owner.
      const resourceKeys = new Map(
        [...collectChunkGroupResources(compilation)]
          .filter(([, paths]) => paths.length > 0)
          .map(([group, paths]) => [group, JSON.stringify(paths)]),
      );

      for (
        const [name, chunkGroups] of Object.entries(
          LynxTemplatePluginImpl.#getAsyncChunkGroups(compilation),
        )
      ) {
        // import(`./x/${y}`) has no single resolved resource, so its unnamed
        // context group gets name ''. Leave it without a lazy bundle owner:
        // filename generation and runtime loading then use their defaults.
        // A named context group already went through asyncChunkName above
        // and, like a named ordinary import, can own a lazy bundle.
        if (name === '') {
          continue;
        }
        const groups = new Set(chunkGroups);
        const resources = new Set(
          chunkGroups.map(group => resourceKeys.get(group))
            .filter(key => key !== undefined),
        );
        // import('./PageA.js')                          => derived: true
        //   name is inferred from the file, e.g. 'src_PageA.js'.
        // import(/* webpackChunkName: 'a' */ './PageA.js') => derived: false
        //   name comes from the explicit chunk group name 'a'.
        const derived = chunkGroups.every(group => group.name == null);

        for (
          const chunk of new Set(chunkGroups.flatMap(group => group.chunks))
        ) {
          if (chunk.id == null) {
            continue;
          }
          // When checking PageA:
          //   chunk used by [PageA background]              => owned: true
          //   chunk used by [PageA, alias resolving to PageA] => owned: true
          //   shared chunk used by [PageA, PageB]            => owned: false
          //   chunk used by [initial entry, PageA]           => owned: false
          const owned = [...chunk.groupsIterable].every(group =>
            groups.has(group)
            || (!group.isInitial() && resources.has(resourceKeys.get(group)!))
          );
          // For an owned chunk, preserve the existing naming priority:
          //   no owner yet + explicit name 'a'       => record 'a'
          //   owner 'a' + derived 'src_PageA.js'     => replace with 'src_PageA.js'
          //   owner 'src_PageA.js' + explicit 'a'    => keep 'src_PageA.js'
          //   owner 'a' + another explicit name 'b' => keep the first name 'a'
          if (owned && (derived || !owners.has(chunk.id))) {
            owners.set(chunk.id, name);
          }
        }
      }
      LynxTemplatePluginImpl.#lazyBundleOwners.set(compilation, owners);
    }
    return owners.get(chunkId);
  }

  static #asyncChunkLayouts = new WeakMap<
    Compilation,
    Map<string | number, AsyncChunkLayout>
  >();

  /**
   * Map an async chunk id to `<lazy bundle name>/<layer>` (e.g.
   * `src/Foo.tsx/main-thread`), so intermediate js/css/hmr outputs can be
   * co-located per lazy bundle. Returns undefined for non-lazy chunks.
   */
  static getAsyncChunkLayoutName(
    compilation: Compilation,
    chunkId: string | number,
  ): string | undefined {
    const layout = LynxTemplatePluginImpl.#getAsyncChunkLayout(
      compilation,
      chunkId,
    );
    if (layout === undefined) {
      return undefined;
    }
    const { name, layer } = layout;
    return `${name}/${shortLayerName(layer)}`;
  }

  static #getAsyncChunkLayout(
    compilation: Compilation,
    chunkId: string | number,
  ): AsyncChunkLayout | undefined {
    let layouts = LynxTemplatePluginImpl.#asyncChunkLayouts.get(compilation);

    if (!layouts) {
      layouts = new Map<string | number, AsyncChunkLayout>();
      for (
        const [name, chunkGroups] of Object.entries(
          LynxTemplatePluginImpl.#getAsyncChunkGroups(compilation),
        )
      ) {
        for (
          const chunk of new Set(chunkGroups.flatMap(group => group.chunks))
        ) {
          if (
            chunk.id == null
            || LynxTemplatePluginImpl.#getLazyBundleOwner(compilation, chunk.id)
              === undefined
          ) {
            continue;
          }
          // import('./page.js') and import(/* webpackChunkName: 'page' */
          // './page.js') can share an owned chunk. Keep the existing layout
          // order: the later 'page' group places it under lazy-bundle/page/,
          // even if the runtime map prefers the resource-derived bundle URL.
          // Without a layer, keep the default chunk filename.
          for (
            const module of compilation.chunkGraph.getChunkModulesIterable(
              chunk,
            )
          ) {
            if (module.layer) {
              layouts.set(chunk.id, { name, layer: String(module.layer) });
              break;
            }
          }
        }
      }
      LynxTemplatePluginImpl.#asyncChunkLayouts.set(compilation, layouts);
    }

    return layouts.get(chunkId);
  }

  #getAsyncFilenameTemplate(filename: string) {
    return this.#options.lazyBundleFilename.replace(
      /\[name\]/g,
      () => filename,
    );
  }

  static #encodedTemplate = new WeakMap<Compilation, Set<string>>();

  async #generateAsyncTemplate(compilation: Compilation) {
    const asyncChunkGroups = LynxTemplatePluginImpl.#getAsyncChunkGroups(
      compilation,
    );

    const intermediateRoot = path.dirname(this.#options.intermediate);

    // We cache the encoded template so that it will not be encoded twice
    if (!LynxTemplatePluginImpl.#encodedTemplate.has(compilation)) {
      LynxTemplatePluginImpl.#encodedTemplate.set(compilation, new Set());
    }

    const encodedTemplate = LynxTemplatePluginImpl.#encodedTemplate.get(
      compilation,
    )!;

    await Promise.all(
      Object.entries(asyncChunkGroups).map(
        ([filename, chunkGroups]): Promise<void> => {
          // If no filename is found, avoid generating async template
          if (!filename) {
            return Promise.resolve();
          }

          const filenameTemplate = this.#getAsyncFilenameTemplate(filename);

          // Ignore the encoded templates
          if (encodedTemplate.has(filenameTemplate)) {
            return Promise.resolve();
          }

          encodedTemplate.add(filenameTemplate);

          const asyncAssetsInfoByGroups = this.#getAssetsInformationByFilenames(
            compilation,
            // Shared JS loads separately; shared CSS is needed by each template.
            Array.from(
              new Set(
                chunkGroups.flatMap(group =>
                  group.chunks.flatMap(chunk => {
                    const owner = chunk.id == null
                      ? undefined
                      : LynxTemplatePluginImpl.#getLazyBundleOwner(
                        compilation,
                        chunk.id,
                      );
                    const bases = LynxTemplatePluginImpl.#lazyBundleBases
                      .get(compilation);
                    // A chunk can be part of several lazy bundles that were
                    // split from one.
                    const owned = owner === filename || (
                      owner !== undefined
                      && bases?.get(filename) !== undefined
                      && bases.get(owner) === bases.get(filename)
                    );
                    return [...chunk.files].filter(file =>
                      owned || file.endsWith('.css')
                    );
                  })
                ),
              ),
            ).filter(chunkFile =>
              predicateNonHotModuleReplacementAsset(chunkFile, compilation)
            ),
          );

          return this.#encodeByAssetsInformation(
            compilation,
            asyncAssetsInfoByGroups,
            chunkGroups,
            filenameTemplate,
            path.join(intermediateRoot, 'lazy-bundle', filename),
            /** isAsync */ true,
          );
        },
      ),
    );
  }

  async #encodeByAssetsInformation(
    compilation: Compilation,
    assetsInfoByGroups: AssetsInformationByGroups,
    chunkGroups: ChunkGroup[],
    filenameTemplate: string,
    intermediate: string,
    isAsync: boolean,
  ): Promise<void> {
    const compiler = compilation.compiler;

    const {
      customCSSInheritanceList,
      debugInfoOutside,
      defaultDisplayLinear,
      enableA11y,
      enableAccessibilityElement,
      enableCSSInheritance,
      enableCSSInvalidation,
      enableCSSSelector,
      enableNewGesture,
      enableRemoveCSSScope,
      removeDescendantSelectorScope,
      targetSdkVersion,
      defaultOverflowVisible,
      dsl,
      cssPlugins,
      enableReuseLoadScriptExports,
    } = this.#options;

    const isDev = process.env['NODE_ENV'] === 'development'
      || compiler.options.mode === 'development';

    const initialCSS = cssChunksToMap(
      assetsInfoByGroups.css
        .map(chunk => compilation.getAsset(chunk.name))
        .filter((v): v is Asset => !!v)
        .map(asset => asset.source.source().toString()),
      cssPlugins,
      enableCSSSelector,
    );

    const intermediatePosix = intermediate.replace(/\\/g, '/');

    const encodeRawData: EncodeRawData = {
      compilerOptions: {
        enableFiberArch: true,
        useLepusNG: true,
        enableReuseContext: true,
        bundleModuleMode: 'ReturnByFunction',
        // Will be filled later in `@lynx-js/debug-metadata-rsbuild-plugin`
        templateDebugUrl: '',

        debugInfoOutside,
        defaultDisplayLinear,
        enableCSSInvalidation,
        enableCSSSelector,
        enableLepusDebug: isDev,
        enableRemoveCSSScope,
        targetSdkVersion,
        defaultOverflowVisible,
      },
      sourceContent: {
        dsl,
        appType: this.#options.appType
          ?? (isAsync ? 'DynamicComponent' : 'card'),
        config: {
          lepusStrict: true,
          useNewSwiper: true,
          enableNewIntersectionObserver: true,
          enableNativeList: true,
          enableNewSticky: true,
          enableFlexBasisZeroPercent: true,
          enableGridPlacementShorthands: true,
          syncXElementRegistry: true,
          enableA11y,
          enableAccessibilityElement,
          customCSSInheritanceList,
          enableCSSInheritance,
          enableNewGesture,
          removeDescendantSelectorScope,
          // Will be filled later in `@lynx-js/debug-metadata-rsbuild-plugin`
          debugMetadataUrl: '',
          ...(enableReuseLoadScriptExports
            ? {
              // Avoid extra loadScript; reuse the `init` function.
              enableReuseLoadScriptExports: true,
            }
            : {}),
        },
      },
      css: {
        ...initialCSS,
        chunks: assetsInfoByGroups.css,
      },
      lepusCode: {
        // TODO: support multiple lepus chunks
        root: assetsInfoByGroups.mainThread[0],
        chunks: [],
        filename: (() => {
          const name = assetsInfoByGroups.mainThread[0]?.name;
          if (name) {
            return path.basename(name);
          }
          return undefined;
        })(),
      },
      manifest: Object.fromEntries(
        assetsInfoByGroups.backgroundThread.map(asset => {
          return [asset.name, asset.source.source().toString()];
        }),
      ),
      customSections: {},
    };
    const hooks = LynxTemplatePlugin.getLynxTemplatePluginHooks(
      compilation,
    );

    const isFetchBundleLazy = isAsync
      && this.#options.lazyBundleFetcher === 'FetchBundle';
    const naming = this.#options.customSectionNaming
      ?? (isFetchBundleLazy ? () => LAZY_BUNDLE_SECTION_NAMING : undefined);

    const { encodeData } = await hooks.beforeEncode.promise({
      encodeData: encodeRawData,
      filenameTemplate,
      chunkGroups,
      intermediate,
      intermediateAssets: naming
        ? assetsInfoByGroups.mainThread.map(asset => asset.name)
        : [],
    });

    const { lepusCode, css } = encodeData;

    const lepusChunk = Object.fromEntries(
      lepusCode.chunks.map(asset => {
        return [asset.name, asset.source.source().toString()];
      }),
    );
    // Default to bytecode for the main-thread sections. Skip in dev or when
    // DEBUG matches rspeedy so the source stays debuggable.
    const enableSectionBytecode = this.#options.enableSectionBytecode
      ?? (!isDev && !isDebug());
    const customSectionSplit = naming
      ? buildCustomSections({
        mainThreadAssets: assetsInfoByGroups.mainThread,
        manifest: encodeData.manifest,
        cssAssets: encodeData.css.chunks,
        enableBytecode: enableSectionBytecode,
        naming: naming(compilation),
        cssPlugins: this.#options.cssPlugins,
        enableCSSSelector: this.#options.enableCSSSelector,
      })
      : null;

    // `LynxEncodePlugin` records where each asset sits in `tasm.json` before
    // the split runs, so the ones that move into a section are restamped here.
    if (customSectionSplit) {
      for (const [assetName, section] of customSectionSplit.sectionByAsset) {
        const asset = compilation.getAsset(assetName);
        if (!asset) continue;
        compilation.updateAsset(asset.name, asset.source, {
          ...asset.info,
          'lynx:tasm-section': ['customSections', section],
        });
      }
    }

    const resolvedEncodeOptions: EncodeOptions = {
      ...encodeData,
      css: {
        ...css,
        cssMap: customSectionSplit ? {} : css.cssMap,
        cssSource: customSectionSplit ? {} : css.cssSource,
        chunks: undefined,
        contentMap: undefined,
      },
      lepusCode: customSectionSplit ? undefined : {
        // TODO: support multiple lepus chunks
        root: lepusCode.root?.source.source().toString(),
        lepusChunk,
        filename: lepusCode.filename,
      },
      manifest: customSectionSplit
        ? customSectionSplit.remainingManifest
        : encodeData.manifest,
      customSections: {
        ...encodeData.customSections,
        ...(customSectionSplit ? customSectionSplit.sections : {}),
      },
    };

    const { RawSource } = compiler.webpack.sources;

    if (isDebug() || isDev) {
      compilation.emitAsset(
        path.posix.format({
          dir: intermediatePosix,
          base: 'tasm.json',
        }),
        new RawSource(
          JSON.stringify(resolvedEncodeOptions, null, 2),
        ),
      );
      Object.entries(lepusChunk).forEach(
        ([name, content]) => {
          compilation.emitAsset(
            path.posix.format({
              dir: intermediatePosix,
              name,
              ext: '.js',
            }),
            new RawSource(content),
          );
        },
      );
    }

    try {
      const { buffer, debugInfo, cssDiagnostics } = await hooks.encode.promise({
        encodeOptions: resolvedEncodeOptions,
        intermediate,
      });

      const filename = compilation.getPath(filenameTemplate, {
        chunk: {},
        // Fresh hash per buffer: builds run concurrently, so a shared instance
        // hash would interleave updates across entries.
        contentHash: compiler.webpack.util
          .createHash(compiler.options.output.hashFunction ?? 'xxhash64')
          .update(buffer)
          .digest('hex')
          .toString(),
      });

      const { template } = await hooks.beforeEmit.promise({
        finalEncodeOptions: resolvedEncodeOptions,
        debugInfo,
        ...(cssDiagnostics === undefined ? {} : { cssDiagnostics }),
        template: buffer,
        outputName: filename,
        mainThreadAssets: customSectionSplit
          ? assetsInfoByGroups.mainThread
          : [lepusCode.root, ...encodeData.lepusCode.chunks]
            .filter(i => i !== undefined),
        cssChunks: assetsInfoByGroups.css,
        chunkGroups,
      });

      compilation.emitAsset(filename, new RawSource(template, false));

      await hooks.afterEmit.promise({ outputName: filename });
    } catch (error) {
      if (error && typeof error === 'object' && 'error_msg' in error) {
        compilation.errors.push(
          // TODO: use more human-readable error message(i.e.: using sourcemap to get source code)
          //       or give webpack/rspack with location of bundle
          new compiler.webpack.WebpackError(error.error_msg as string),
        );
      } else {
        compilation.errors.push(error as Error);
      }
    }
  }

  /**
   * Return all chunks from the compilation result which match the exclude and include filters
   */
  #filterEntryChunks(
    chunks: string[],
    includedChunks: string[] | 'all',
    excludedChunks: string[],
  ) {
    return chunks.filter((chunkName) => {
      // Skip if the chunks should be filtered and the given chunk was not added explicitly
      if (
        Array.isArray(includedChunks) && !includedChunks.includes(chunkName)
      ) {
        return false;
      }

      // Skip if the chunks should be filtered and the given chunk was excluded explicitly
      if (excludedChunks.includes(chunkName)) {
        return false;
      }

      // Add otherwise
      return true;
    });
  }

  /**
   * The getAssetsInformationByGroups extracts the asset information of a webpack compilation for all given entry names.
   */
  #getAssetsInformationByGroups(
    compilation: Compilation,
    entryNames: string[],
  ): AssetsInformationByGroups {
    const filenames = entryNames.flatMap(entryName => {
      /** entryPointUnfilteredFiles - also includes hot module update files */
      const entryPointUnfilteredFiles = compilation.entrypoints.get(entryName)!
        .getFiles();
      return entryPointUnfilteredFiles.filter((chunkFile) =>
        predicateNonHotModuleReplacementAsset(chunkFile, compilation)
      );
    });

    return this.#getAssetsInformationByFilenames(compilation, filenames);
  }

  #getAssetsInformationByFilenames(
    compilation: Compilation,
    filenames: string[],
  ): AssetsInformationByGroups {
    const assets: AssetsInformationByGroups = {
      // Will contain all js and mjs files
      backgroundThread: [],
      // Will contain all css files
      css: [],
      // Will contain all lepus files
      mainThread: [],
    };

    // Extract paths to .js, .lepus and .css files from the current compilation
    const entryPointPublicPathMap: Record<string, boolean> = {};
    const extensionRegexp = /\.(css|js)(?:\?|$)/;

    filenames.forEach((filename) => {
      const extMatch = extensionRegexp.exec(filename);

      // Skip if the public path is not a .css, .mjs or .js file
      if (!extMatch) {
        return;
      }

      // Skip if this file is already known
      // (e.g. because of common chunk optimizations)
      if (entryPointPublicPathMap[filename]) {
        return;
      }

      const asset = compilation.getAsset(filename)!;

      if (asset.info['lynx:main-thread']) {
        assets.mainThread.push(asset);
        return;
      }

      entryPointPublicPathMap[filename] = true;

      // ext will contain .js or .css, because .mjs recognizes as .js
      const ext = (extMatch[1] === 'mjs' ? 'js' : extMatch[1]) as 'js' | 'css';

      assets[ext === 'js' ? 'backgroundThread' : 'css'].push(asset);
    });

    return assets;
  }

  #options: Required<LynxTemplatePluginOptions>;
}

interface AssetsInformationByGroups {
  backgroundThread: Asset[];
  css: Asset[];
  mainThread: Asset[];
}

export function isDebug(): boolean {
  if (!process.env['DEBUG']) {
    return false;
  }

  const values = process.env['DEBUG'].toLocaleLowerCase().split(',');
  return [
    'lynx',
    'lynx:*',
    'lynx:template',
    'rspeedy',
    '*',
    'rspeedy:*',
    'rspeedy:template',
  ].some((key) => values.includes(key));
}

export function isRsdoctor(): boolean {
  return process.env['RSDOCTOR'] === 'true';
}

/**
 * Collect the resolved module paths of the dynamic imports that create each
 * chunk group, by traversing the `AsyncDependenciesBlock`s of all modules.
 */
function collectChunkGroupResources(
  compilation: Compilation,
): Map<ChunkGroup, string[]> {
  const { chunkGraph, moduleGraph } = compilation;
  const resources = new Map<ChunkGroup, Set<string>>();

  for (const module of compilation.modules) {
    for (const block of module.blocks) {
      const chunkGroup = chunkGraph.getBlockChunkGroup(block);
      if (!chunkGroup) {
        continue;
      }
      // Record import groups even when context imports have no resource path.
      let chunkGroupResources = resources.get(chunkGroup);
      if (!chunkGroupResources) {
        chunkGroupResources = new Set();
        resources.set(chunkGroup, chunkGroupResources);
      }
      for (const dependency of block.dependencies) {
        // `nameForCondition()` is the resource path of a `NormalModule`. It is
        // `undefined` for `ContextModule`(e.g. `import(`./locales/${lang}`)`),
        // which keeps context imports on the default chunk loading.
        const resource = moduleGraph.getResolvedModule(dependency)
          ?.nameForCondition();
        if (!resource) {
          continue;
        }
        chunkGroupResources.add(resource);
      }
    }
  }

  return new Map(
    Array.from(
      resources,
      ([chunkGroup, chunkGroupResources]) => [
        chunkGroup,
        Array.from(chunkGroupResources).sort(),
      ],
    ),
  );
}

/** The layer of a chunk: the one of its first module that has a layer. */
function getChunkLayer(
  compilation: Compilation,
  chunk: Chunk,
): string | undefined {
  for (const module of compilation.chunkGraph.getChunkModulesIterable(chunk)) {
    if (module.layer) {
      return String(module.layer);
    }
  }
  return undefined;
}

/**
 * Collect the modules whose dynamic imports create each chunk group, by their
 * resource path, which is the same in every layer.
 */
function collectChunkGroupImporters(
  compilation: Compilation,
): Map<ChunkGroup, string[]> {
  const importers = new Map<ChunkGroup, Set<string>>();
  for (const module of compilation.modules) {
    // A concatenated module repeats the imports of the modules it holds,
    // and the layers do not have to concatenate the same modules.
    if ('rootModule' in module) {
      continue;
    }
    for (const block of module.blocks) {
      const chunkGroup = compilation.chunkGraph.getBlockChunkGroup(block);
      if (!chunkGroup) {
        continue;
      }
      let chunkGroupImporters = importers.get(chunkGroup);
      if (!chunkGroupImporters) {
        chunkGroupImporters = new Set();
        importers.set(chunkGroup, chunkGroupImporters);
      }
      chunkGroupImporters.add(
        path.relative(
          compilation.compiler.context,
          module.nameForCondition() ?? module.identifier(),
        ).split(path.sep).join('/'),
      );
    }
  }
  return new Map(
    Array.from(
      importers,
      ([chunkGroup, chunkGroupImporters]) => [
        chunkGroup,
        Array.from(chunkGroupImporters).sort(),
      ],
    ),
  );
}

const LAZY_BUNDLE_NAME_LIMIT = 100;

function shortenLazyBundleName(name: string): string {
  const digest = createHash('sha256').update(name).digest('hex').slice(0, 16);
  const budget = LAZY_BUNDLE_NAME_LIMIT - digest.length - 1;
  const segments = name.split('/');
  let tail = segments.at(-1)!;
  for (let index = segments.length - 2; index >= 0; index--) {
    const longerTail = `${segments[index]!}/${tail}`;
    if (longerTail.length > budget) {
      break;
    }
    tail = longerTail;
  }
  return `${tail.replace(/\//g, '_')}-${digest}`;
}

/**
 * Derive a lazy bundle name from the resolved module paths. The name is
 * relative to the compiler context with `..` segments replaced, so the
 * bundle never escapes the `lazy-bundle/` output directory.
 */
export function resourcesToLazyBundleName(
  resources: string[],
  context: string,
): string {
  const name = resources
    .map(resource =>
      path.relative(context, resource)
        .split(path.sep)
        .map(segment => segment === '..' ? '__' : segment)
        .join('/')
    )
    .join('_');

  return name.length > LAZY_BUNDLE_NAME_LIMIT
    ? shortenLazyBundleName(name)
    : name.replace(/\//g, '_');
}

export function predicateNonHotModuleReplacementAsset(
  chunkFile: string,
  compilation: Compilation,
): boolean {
  const asset = compilation.getAsset(chunkFile);

  // Prevent hot-module files from being included:
  const assetMetaInformation = asset?.info ?? {};

  return !(
    assetMetaInformation.hotModuleReplacement
      ?? assetMetaInformation.development
  );
}
