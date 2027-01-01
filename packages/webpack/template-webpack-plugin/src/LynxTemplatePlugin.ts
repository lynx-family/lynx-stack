// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/// <reference types="node" preserve="true" />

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

import type * as CSS from '@lynx-js/css-serializer';
import { cssChunksToMap } from '@lynx-js/css-serializer';
import { RuntimeGlobals } from '@lynx-js/webpack-runtime-globals';

import {
  collectCommonChunks,
  isCommonChunk,
  supportsCommonChunks,
} from './CommonChunks.js';
import { LazyBundleGraph } from './LazyBundleGraph.js';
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
    const layout = getAsyncChunkLayout(compilation, chunkId);
    return layout && `${layout.name}/${shortLayerName(layout.layer)}`;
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
const SECTION_MAP_KEY = '__sectionMap';
const SECTION_HASH_LENGTH = 8;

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

const lazyBundleGraphs = new WeakMap<Compilation, LazyBundleGraph>();
const commonChunkCompilations = new WeakSet<Compilation>();

function getAsyncChunkLayout(
  compilation: Compilation,
  chunkId: string | number,
) {
  // Other plugins can query the layout during optimization. Avoid caching
  // a partial graph before Rspack has assigned all chunk ids.
  if (!lazyBundleGraphs.has(compilation)) {
    const chunks = compilation.chunks;
    if (chunks.size === 0) return undefined;
    for (const chunk of chunks) {
      if (chunk.id == null) return undefined;
    }
  }
  return getLazyBundleGraph(compilation).getChunkLayout(chunkId);
}

// Build lazily once Rspack has assigned chunk ids, across all entry plugins.
function getLazyBundleGraph(compilation: Compilation): LazyBundleGraph {
  let graph = lazyBundleGraphs.get(compilation);
  if (!graph) {
    const hooks = LynxTemplatePlugin.getLynxTemplatePluginHooks(compilation);
    graph = new LazyBundleGraph(
      compilation,
      name => hooks.asyncChunkName.call(name),
      commonChunkCompilations.has(compilation),
    );
    lazyBundleGraphs.set(compilation, graph);
  }
  return graph;
}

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
          const layout = getAsyncChunkLayout(compilation, id);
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
      if (this.#supportsCommonChunks(compiler)) {
        commonChunkCompilations.add(compilation);
      }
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

        // Rspack only keeps custom requirements within the JS
        // runtimeRequirementInTree pass. The native bridge drops them from
        // additionalTreeRuntimeRequirements before plugin runtimes see them.
        if (
          this.#supportsCommonChunks(compiler) && chunk.name
          && this.#filterEntryChunks(
              [chunk.name],
              options.chunks,
              options.excludeChunks,
            ).length > 0
        ) {
          const graph = getLazyBundleGraph(compilation);
          if (
            chunk.getAllReferencedChunks().some(dep =>
              isCommonChunk(chunk, dep, graph)
              && compilation.chunkGraph.getChunkModulesIterableBySourceType(
                  dep,
                  'javascript',
                ).length > 0
            )
          ) {
            set.add(RuntimeGlobals.lynxCommonChunks);
          }
        }

        // TODO: only add `getFullHash` when using fullhash
        set.add(compiler.webpack.RuntimeGlobals.getFullHash);

        compilation.addRuntimeModule(
          chunk,
          new LynxAsyncChunksRuntimeModule((asyncChunk) => {
            const filename = getLazyBundleGraph(compilation).getBundleName(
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

  #supportsCommonChunks(compiler: Compiler) {
    return !this.#options.experimental_isLazyBundle
      && !this.#options.customSectionNaming
      && supportsCommonChunks(compiler, this.#options.targetSdkVersion);
  }

  async #generateTemplate(
    compiler: Compiler,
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

    let commonAssets: ReturnType<typeof collectCommonChunks> | undefined;
    if (this.#supportsCommonChunks(compiler)) {
      const common = collectCommonChunks(
        compilation,
        filteredEntryNames.map(name =>
          compilation.entrypoints.get(name)!.getRuntimeChunk()!
        ),
        getLazyBundleGraph(compilation),
        this.#enableSectionBytecode(compiler),
      );
      commonAssets = common;
      // Keep the actual entry as the lepus root, regardless of Rspack's
      // dependency order. Shared CSS still belongs to each consuming template.
      for (const thread of ['mainThread', 'backgroundThread'] as const) {
        assetsInfoByGroups[thread] = assetsInfoByGroups[thread].filter(asset =>
          !common.assets.has(asset.name)
        );
      }
      const emitted = LynxTemplatePluginImpl.#getEncodedTemplates(compilation);
      await Promise.all(
        common.external.map(
          async ({ section, path: filename, asset, mainThread }) => {
            if (emitted.has(filename)) return;
            emitted.add(filename);
            await this.#encodeByAssetsInformation(
              compilation,
              {
                mainThread: mainThread ? [asset] : [],
                backgroundThread: mainThread ? [] : [asset],
                css: [],
              },
              [],
              filename,
              path.join(
                path.dirname(this.#options.intermediate),
                'common',
                filename,
              ),
              true,
              undefined,
              section,
            );
          },
        ),
      );
    }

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
      commonAssets,
    );
  }

  #getAsyncFilenameTemplate(filename: string) {
    return this.#options.lazyBundleFilename.replace(
      /\[name\]/g,
      () => filename,
    );
  }

  static #encodedTemplate = new WeakMap<Compilation, Set<string>>();

  static #getEncodedTemplates(compilation: Compilation) {
    let encoded = this.#encodedTemplate.get(compilation);
    if (!encoded) this.#encodedTemplate.set(compilation, encoded = new Set());
    return encoded;
  }

  #enableSectionBytecode(compiler: Compiler) {
    return this.#options.enableSectionBytecode
      ?? (process.env['NODE_ENV'] !== 'development'
        && compiler.options.mode !== 'development' && !isDebug());
  }

  async #generateAsyncTemplate(compilation: Compilation) {
    const graph = getLazyBundleGraph(compilation);
    const intermediateRoot = path.dirname(this.#options.intermediate);

    // Validate before any async encode starts. A fixed path works only
    // for a single bundle. The unnamed context group emits no template.
    const pattern = this.#options.lazyBundleFilename;
    if (
      !pattern.includes('[name]')
      && [...graph.bundles.keys()].filter(Boolean).length > 1
    ) {
      throw new Error(
        `lazyBundleFilename "${pattern}" maps multiple bundles to the same file. Include [name] in the pattern.`,
      );
    }

    // We cache the encoded template so that it will not be encoded twice
    const encodedTemplate = LynxTemplatePluginImpl.#getEncodedTemplates(
      compilation,
    );

    await Promise.all(
      [...graph.bundles].map(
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
                    const owned = graph.owns(filename, chunk);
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
    commonAssets?: ReturnType<typeof collectCommonChunks>,
    commonSectionName?: string,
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
      customSections: commonAssets?.sections ?? {},
    };
    const hooks = LynxTemplatePlugin.getLynxTemplatePluginHooks(
      compilation,
    );

    const isFetchBundleLazy = isAsync && !commonSectionName
      && this.#options.lazyBundleFetcher === 'FetchBundle';
    const naming = commonSectionName
      ? () => ({
        mainThread: () => commonSectionName,
        background: () => commonSectionName,
        css: () => undefined,
      })
      : this.#options.customSectionNaming
        ?? (isFetchBundleLazy ? () => LAZY_BUNDLE_SECTION_NAMING : undefined);

    const { encodeData } = await hooks.beforeEncode.promise({
      encodeData: encodeRawData,
      filenameTemplate,
      chunkGroups,
      intermediate,
      intermediateAssets: naming
        ? assetsInfoByGroups.mainThread.map(asset => asset.name)
        : [...(commonAssets?.assets ?? [])],
    });

    const { lepusCode, css } = encodeData;

    const lepusChunk = Object.fromEntries(
      lepusCode.chunks.map(asset => {
        return [asset.name, asset.source.source().toString()];
      }),
    );
    // Default to bytecode for the main-thread sections. Skip in dev or when
    // DEBUG matches rspeedy so the source stays debuggable.
    const enableSectionBytecode = this.#enableSectionBytecode(compiler);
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

    if (
      isFetchBundleLazy
      && customSectionSplit
      && !encodeData.customSections[SECTION_MAIN_THREAD]
      && !customSectionSplit.sections[SECTION_MAIN_THREAD]
    ) {
      // Background-only dynamic `import()` emits no main-thread chunk, so
      // `lynx.loadScript('main-thread', ...)` in FetchBundle's MTS prepare
      // would otherwise call `RenderFatal(111101)` (which aborts when DevTool
      // is enabled without LogBox). Emit a no-op factory matching the
      // `(entry) => unknown` contract expected by `prepareLazyBundleMTS`.
      customSectionSplit.sections[SECTION_MAIN_THREAD] = {
        ...(enableSectionBytecode ? { encoding: 'JsBytecode' as const } : {}),
        content: '(function () {})',
      };
    }

    if (
      isFetchBundleLazy
      && customSectionSplit
      && !this.#options.customSectionNaming
      && customSectionSplit.sections[SECTION_BACKGROUND]
      && !encodeData.customSections[SECTION_MAP_KEY]
    ) {
      // Content-hash the lazy bundle's background section and publish the
      // mapping in `__sectionMap` so LynxGroup-scoped `loadScript` / bytecode
      // caches do not serve a stale background section after an in-place
      // bundle update at the same URL.
      const bgSection = customSectionSplit.sections[SECTION_BACKGROUND];
      if (typeof bgSection.content === 'string') {
        const hash = createHash('sha256')
          .update(bgSection.content)
          .digest('hex')
          .slice(0, SECTION_HASH_LENGTH);
        const hashedBgSection = `${SECTION_BACKGROUND}.${hash}`;
        customSectionSplit.sections[hashedBgSection] = bgSection;
        delete customSectionSplit.sections[SECTION_BACKGROUND];
        customSectionSplit.sections[SECTION_MAP_KEY] = {
          content: {
            [SECTION_BACKGROUND]: hashedBgSection,
          },
        };
        for (const [assetName, section] of customSectionSplit.sectionByAsset) {
          if (section === SECTION_BACKGROUND) {
            customSectionSplit.sectionByAsset.set(assetName, hashedBgSection);
          }
        }
      }
    }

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
