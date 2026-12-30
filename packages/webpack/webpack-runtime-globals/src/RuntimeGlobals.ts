// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * All the runtime requirements that Lynx uses.
 *
 * @public
 */
export const RuntimeGlobals = {
  /**
   * Coordinates main-thread and background-thread hot updates.
   */
  lynxHMR: '__webpack_require__.lynxHMR',

  /**
   * Loads HMR manifests and update chunks through the runtime's host adapter.
   */
  lynxHMRLoad: '__webpack_require__.lynxHMRLoad',

  /**
   * A map from async `chunk.id` to the lazy-bundle URL it loads from.
   */
  lynxAsyncChunkIds: '__webpack_require__.lynx_aci',

  /**
   * A map from `chunk.id` to the lazy-bundle loading mode (`'sync'` | `'async'`)
   * derived from the `import(..., { with: { mode } })` import attribute.
   * Only async chunks carrying a `mode` attribute appear here.
   */
  lynxAsyncChunkMode: '__webpack_require__.lynx_acm',

  /**
   * The current card's shared JavaScript sections and their lazy bundle dependencies.
   */
  lynxCommonChunks: '__webpack_require__.lynx_cc',

  /**
   * A map from `chunk.id` to entryName of the chunk.
   */
  lynxChunkEntries: 'lynx.__chunk_entries__',

  /**
   * Runtime-readable build configuration.
   */
  lynxRuntimeConfig: 'lynx.__runtime_configs__',

  /**
   * A function to process the eval result of a lazy bundle.
   *
   * @deprecated Unreliable when multiple lazy bundles load — each overwrites it.
   * Prefer {@link RuntimeGlobals.lynxProcessEvalResultByHost}.
   */
  lynxProcessEvalResult: 'globalThis.processEvalResult',

  /**
   * A map from a lazy bundle's own url to the function that processes its eval
   * result, closing over that bundle's `__webpack_require__`.
   */
  lynxProcessEvalResultByHost: 'globalThis.processEvalResultByHost',

  /** Indicates that application startup can wait for external namespaces. */
  lynxStartupPreload: '__webpack_require__.lynx_preload',

  /**
   * A list of functions to setup the cache layer.
   */
  lynxCacheEventsSetupList: '__webpack_require__.lynx_ce.setupList',
  /**
   * A cache layer to cache the events until the chunk is fully loaded.
   */
  lynxCacheEvents: '__webpack_require__.lynx_ce',
} as const;
