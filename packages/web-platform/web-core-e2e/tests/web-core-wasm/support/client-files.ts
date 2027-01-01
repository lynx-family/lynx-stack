// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The files of the production bundle of `web-core-wasm` that a spec names. The
// Workers' scripts have the names `ts/runtime/engine-worker.ts`,
// `ts/runtime/background-worker.ts` and `ts/runtime/resource-loader.ts` of that
// package give their chunks.

/**
 * The page's module of the bundle. An import of it in a page that runs the runtime
 * gives the module the page runs.
 */
export const CLIENT =
  '/node_modules/@lynx-js/web-core-wasm/dist/client_prod/static/js/client.js';

/** The URL of the engine's Worker. */
export const ENGINE_WORKER = /\/web-core-wasm-engine-worker[^/]*\.js$/;

/** The URL of the Worker the background scripts run in. */
export const BACKGROUND_WORKER = /\/web-core-wasm-background-worker[^/]*\.js$/;

/** The URL of the decode worker. */
export const DECODE_WORKER = /\/web-core-wasm-decode-worker[^/]*\.js$/;
